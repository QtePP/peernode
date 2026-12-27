// Synthetic task metadata only. No DSH registration, network or native sessions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { installBotContext } from '../lib/bot-context.mjs'
import { collaboration, installCollaboration } from '../lib/bot-collaboration.mjs'
import { nativeTasks, installNativeTasks } from '../lib/native-tasks.mjs'
import { openSessionBots } from 'peer-node/session-bots'

const id = n => n.toString(16).padStart(64,'0')
const [root,a,b,grand,other,outsider] = [1,2,3,4,5,6].map(id)
const clock = () => 10_000

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE bots(sid TEXT PRIMARY KEY,peerRef TEXT,revision INTEGER NOT NULL,
      runtime TEXT,workspace TEXT,machineId TEXT,agentNamespace TEXT,parentSid TEXT,role TEXT) STRICT;`)
  const insert = db.prepare("INSERT INTO bots VALUES (?,?,1,'dsh','/test','fixture','',?,NULL)")
  for (const [sid,parent] of [[root,null],[a,root],[b,root],[grand,a],[other,null],[outsider,other]]) {
    insert.run(sid,id(parseInt(sid,16)+100),parent)
  }
  installBotContext(db)
  installCollaboration(db)
  const own = sid => db.prepare('SELECT * FROM bots WHERE sid=?').get(sid)
  const core = collaboration({db,own,clock})
  const before = db.prepare('PRAGMA user_version').get().user_version
  const reopen = (observeOutcome=core.observeOutcome) => {
    installNativeTasks(db)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,before)
    return nativeTasks({db,own,clock,observeOutcome})
  }
  const api = reopen()
  const apply = (action,revision,actorSid,ownerSid,status,extra={}) =>
    api.observeNativeTask({boardSid:root,taskId:'task-1',revision,previousRevision:revision-1,
      actorSid,ownerSid,action,status,at:revision,...extra})
  const claim = (actor=a,rev=2,patch) => apply('claim',rev,actor,actor,'in_progress',patch)
  const finish = (actor=a,rev=3,patch) => apply('complete',rev,actor,actor,'completed',patch)
  const input = {boardSid:root,taskId:'task-1',revision:3,passed:true,evidenceRef:'proof-1'}
  const review = (patch,who=root) => api.reviewNativeTask(who,{...input,...patch})
  const outcomes = () => db.prepare('SELECT * FROM bot_outcomes').all()
  const mutate = (sid,key,value) => db.prepare('UPDATE bots SET '+key+'=? WHERE sid=?').run(value,sid)
  return {db,core,own,api,apply,claim,finish,input,review,outcomes,mutate,reopen}
}

test('a nested DSH worker claims and completes; only a separate lead review changes reputation',t=>{
  const f=fixture(t)
  const {nativeTasksFor:list}=f.api
  assert.equal(f.claim(grand).reviewable,false)
  assert.equal(f.claim(grand).duplicate,true)
  assert.equal(list(root)[0].claimed,true)
  assert.equal(list(root)[0].reviewable,false)
  assert.equal(f.finish(grand).reviewable,true)
  assert.equal(f.finish(grand).duplicate,true)
  assert.equal(list(root)[0].canReview,true)
  assert.equal(list(grand)[0].canReview,false)
  assert.equal(list(grand)[0].reviewable,true)
  assert.equal(list(grand)[0].grantsExecution,false)
  for(const unrelated of [a,b,other,outsider])assert.deepEqual(list(unrelated),[])
  assert.equal(f.core.reputation(grand).status,'unrated')
  assert.throws(()=>f.review({},grand),{status:403})
  assert.throws(()=>f.review({},a),{status:403})
  assert.throws(()=>f.review({},other),{status:403})
  assert.deepEqual(f.outcomes(),[])
  const result=f.review()
  assert.equal(result.duplicate,false)
  assert.equal(result.grantsExecution,false)
  assert.equal(result.workerSid,grand)
  const out=f.outcomes()
  assert.equal(out.length,1)
  assert.equal(out[0].worker,f.own(grand).peerRef)
  assert.equal(out[0].reviewer,f.own(root).peerRef)
  assert.equal(out[0].source,'dsh')
  assert.equal(out[0].passed,1)
  assert.equal(f.core.reputation(grand).evidence[0].passed,1)
  assert.equal(f.core.reputation(root).status,'unrated')
  const second=f.reopen()
  assert.equal(second.reviewNativeTask(root,f.input).duplicate,true)
  assert.equal(second.nativeTasksFor(grand)[0].passed,true)
  assert.equal(second.nativeTasksFor(root)[0].reviewable,false)
  assert.equal(f.finish(grand).reviewable,false)
  assert.throws(()=>f.review({passed:false}),{status:409})
  assert.throws(()=>f.review({evidenceRef:'changed'}),{status:409})
  assert.deepEqual(f.outcomes(),out)
})

test('a rejection stays distinct from a pass and cannot be replaced by reopening the task',t=>{
  const f=fixture(t)
  f.claim()
  f.finish()
  const denied={passed:false}
  assert.equal(f.review(denied).duplicate,false)
  assert.equal(f.review(denied).duplicate,true)
  assert.equal(f.core.reputation(a).evidence[0].total,1)
  assert.equal(f.core.reputation(a).evidence[0].passed,0)
  assert.equal(f.api.nativeTasksFor(a)[0].passed,false)
  f.apply('reopen',4,root,null,'pending')
  f.claim(b,5)
  assert.equal(f.finish(b,6).reviewable,false)
  assert.throws(()=>f.review({revision:6}),{status:409})
  assert.throws(()=>f.review(denied),{status:409})
  assert.equal(f.api.nativeTasksFor(b)[0].passed,null)
  assert.equal(f.api.nativeTasksFor(b)[0].reviewed,false)
  assert.deepEqual(f.api.nativeTasksFor(a),[])
  assert.equal(f.outcomes().length,1)
})

test('a missing claim, a lead completing for the owner or a lead doing the work earns nothing',t=>{
  for(const scenario of ['missing','complete-for-owner','self','reassigned','gap','same-reassignment']){
    const f=fixture(t)
    let event, revision=3
    if(scenario==='missing')event=f.finish()
    if(scenario==='complete-for-owner'){
      f.claim()
      event=f.apply('complete',3,root,a,'completed')
    }
    if(scenario==='self'){
      f.claim(root)
      event=f.finish(root)
    }
    if(scenario==='reassigned'){
      f.apply('reassign',2,root,b,'in_progress')
      event=f.finish(b)
    }
    if(scenario==='same-reassignment'){
      f.claim()
      f.apply('reassign',3,root,a,'in_progress')
      event=f.finish(a,++revision)
    }
    if(scenario==='gap'){
      f.claim()
      event=f.finish(a,++revision)
      assert.throws(()=>f.apply('edit',3,a,a,'in_progress'),{status:409})
    }
    assert.equal(event.reviewable,false,scenario)
    assert.equal(f.api.nativeTasksFor(root)[0].canReview,false)
    assert.throws(()=>f.review({revision}),{status:409})
    assert.deepEqual(f.outcomes(),[])
  }
})

test('continuous metadata edits preserve the worker but post-completion mutations invalidate review',t=>{
  const f=fixture(t)
  f.claim()
  f.apply('edit',3,a,a,'in_progress')
  f.apply('set_dependencies',4,root,a,'in_progress')
  assert.equal(f.finish(a,5).reviewable,true)
  assert.throws(()=>f.review(),{status:409})
  assert.equal(f.apply('edit',6,root,a,'completed').reviewable,false)
  assert.throws(()=>f.review({revision:5}),{status:409})
  assert.throws(()=>f.review({revision:6}),{status:409})
  assert.equal(f.finish(a,5).reviewable,false)
  f.apply('reopen',7,a,null,'pending')
  f.claim(b,8)
  f.apply('release',9,b,null,'pending')
  f.claim(a,10)
  assert.equal(f.finish(a,11).reviewable,true)
  f.apply('delete',12,root,a,'deleted')
  assert.throws(()=>f.review({revision:11}),{status:409})
  assert.throws(()=>f.claim(b,13),{status:409})
  assert.deepEqual(f.outcomes(),[])
})

test('only stable signing and role versions bind the worker and reviewer for the whole claim',t=>{
  for(const who of [root,a])for(const field of ['peerRef','revision'])for(const timing of ['during','after']){
    const f=fixture(t)
    f.claim()
    if(timing==='after')f.finish()
    f.mutate(who,field,field==='peerRef'?id(777):2)
    if(timing==='during')assert.equal(f.finish().reviewable,false)
    assert.equal(f.api.nativeTasksFor(who===root?a:root)[0]?.reviewable,false)
    assert.throws(()=>f.review(),{status:409})
    assert.deepEqual(f.outcomes(),[])
  }
})

test('no cross-root, unresolved, cyclic, unsigned, cross-profile or cross-workspace ancestry',t=>{
  for(const [who,key,value] of [[a,'workspace','/other'],[a,'runtime','codex'],[a,'machineId','elsewhere'],
    [a,'agentNamespace','other'],[a,'parentSid',id(99)],[a,'parentSid',grand],[a,'peerRef',null],
    [grand,'peerRef',id(101)],[root,'peerRef',null]]){
    const f=fixture(t)
    f.mutate(who,key,value)
    assert.throws(()=>f.claim(grand))
  }
  const f=fixture(t)
  assert.throws(()=>f.claim(outsider),{status:403})
  assert.throws(()=>f.claim(grand,2,{boardSid:a}),{status:403})
  assert.throws(()=>f.apply('reassign',2,root,outsider,'in_progress'),{status:403})
  assert.throws(()=>f.claim(a,2,{actorSid:root}),{status:409})
})

test('failed writes roll back both review and outcome and are safe to retry',t=>{
  const f=fixture(t)
  f.claim()
  f.finish()
  const broken=f.reopen(row=>{
    f.core.observeOutcome(row)
    throw Error('injected failure')
  })
  assert.throws(()=>broken.reviewNativeTask(root,f.input),/injected failure/)
  assert.deepEqual(f.outcomes(),[])
  assert.equal(f.api.nativeTasksFor(root)[0].canReview,true)
  assert.equal(f.review().duplicate,false)
  assert.equal(f.outcomes().length,1)
})

test('malformed events, conflicting retries and foreign metadata never overwrite valid evidence',t=>{
  const f=fixture(t)
  for(const patch of [{revision:1},{previousRevision:2},{subject:'private'},{ownerSid:null},
    {taskId:'other'},{taskId:'task-0'},{action:'invite'},{status:'queued'},{at:0},{at:50_000}]){
    assert.throws(()=>f.claim(a,2,patch))
  }
  f.claim()
  assert.throws(()=>f.claim(b),{status:409})
  assert.throws(()=>f.finish(b),{status:409})
  assert.throws(()=>f.claim(a,3),{status:409})
  assert.throws(()=>f.apply('release',3,b,null,'pending'),{status:409})
  assert.throws(()=>f.apply('reassign',3,b,b,'in_progress'),{status:409})
  f.finish()
  for(const patch of [{passed:1},{evidenceRef:''},{evidenceRef:'/private'},{text:'private'},
    {taskId:'other'},{reviewerSid:a}])assert.throws(()=>f.review(patch))
  assert.equal(f.api.nativeTasksFor(root)[0].canReview,true)
  assert.deepEqual(f.outcomes(),[])
})

test('only the latest fifty relevant tasks are returned and board-local task numbers stay distinct',t=>{
  const f=fixture(t)
  for(let i=1;i<=51;i++)f.claim(a,2,{taskId:'task-'+i})
  assert.equal(f.api.nativeTasksFor(a).length,50)
  assert.equal(f.api.nativeTasksFor(a)[0].taskId,'task-51')
  assert.deepEqual(f.api.nativeTasksFor(b),[])
  f.finish()
  f.review()
  const patch={boardSid:other}
  f.claim(outsider,2,patch)
  f.finish(outsider,3,patch)
  f.review(patch,other)
  const outcomes=f.outcomes()
  assert.equal(outcomes.length,2)
  assert.notEqual(outcomes[0].evidenceRef,outcomes[1].evidenceRef)
})

test('one exact task remains visible beyond the latest fifty with the same ownership and review scope',t=>{
  const f=fixture(t)
  const key={boardSid:root,taskId:'task-1',revision:3}
  const read=(who=root,patch)=>f.api.nativeTaskFor(who,{...key,...patch})
  assert.equal(read(),null)
  f.claim()
  f.finish()
  const leadView=f.api.nativeTasksFor(root)[0]
  const ownerView=f.api.nativeTasksFor(a)[0]
  assert.equal(leadView.canReview,true)
  assert.equal(ownerView.canReview,false)
  for(let i=2;i<=56;i++)f.claim(a,2,{taskId:'task-'+i,at:i+10})
  assert.equal(f.api.nativeTasksFor(root).some(t=>t.taskId===key.taskId),false)
  assert.deepEqual(read(),leadView)
  assert.deepEqual(read(a),ownerView)
  assert.equal(read(b),null)
  assert.equal(read(other),null)
  assert.equal(read(root,{revision:2}),null)
  assert.equal(read(root,{revision:4}),null)
  assert.throws(()=>read(root,{revision:0}))
  assert.throws(()=>read(root,{ownerSid:a}))
  assert.throws(()=>read(root,{taskId:'wrong'}))
  assert.equal(f.review().duplicate,false)
  assert.equal(read().canReview,false)
  assert.equal(read(a).reviewed,true)
  f.apply('reopen',4,root,null,'pending')
  f.claim(b,5)
  assert.equal(read(),null)
  assert.equal(read(a),null)
  assert.equal(read(a,{revision:5}),null)
  assert.equal(read(b,{revision:5}).ownerSid,b)
  f.mutate(b,'peerRef',id(999))
  assert.equal(read(b,{revision:5}),null)
})

test('review verifies native completion synchronously in the transaction, before either write',t=>{
  const f=fixture(t)
  f.claim()
  f.finish()
  const count=()=>f.db.prepare('SELECT COUNT(*) AS n FROM bot_dsh_reviews').get().n
  const invoke=verify=>f.api.reviewNativeTask(root,f.input,verify)
  for(const verify of [null, ()=>false, ()=>1, ()=>undefined, ()=>Promise.resolve(true),
    ()=>{throw Error('board unavailable')}, ()=>{f.mutate(a,'revision',2);return true}]){
    assert.throws(()=>invoke(verify))
    assert.equal(f.db.isTransaction,false)
    assert.equal(count(),0)
    assert.deepEqual(f.outcomes(),[])
    assert.equal(f.own(a).revision,1)
  }
  let checks=0
  const verify=state=>{
    checks++
    assert.equal(f.db.isTransaction,true)
    assert.equal(count(),0)
    assert.deepEqual(f.outcomes(),[])
    assert.equal(Object.isFrozen(state),true)
    assert.deepEqual(state,{boardSid:root,ownerSid:a,taskId:'task-1',revision:3,at:3})
    return true
  }
  assert.equal(invoke(verify).duplicate,false)
  assert.equal(invoke(verify).duplicate,true)
  assert.equal(checks,1)
  assert.equal(count(),1)
  assert.equal(f.outcomes().length,1)
})

test('a real in-memory session core can account for a native task without assigning execution',t=>{
  const core=openSessionBots({now:clock})
  t.after(()=>core.close())
  const source={runtime:'dsh',workspace:'/test',event:'created'}
  const lead=core.record({...source,sessionId:'leader'})
  const worker=core.record({...source,sessionId:'worker',parentSessionId:'leader'})
  const serverId='test', address='n_'+'w'.repeat(43)
  core.observeAddress(lead.sid,{serverId,address:'n_'+'c'.repeat(43)})
  core.observeAddress(worker.sid,{serverId,address})
  const event={boardSid:lead.sid,taskId:'task-1',ownerSid:worker.sid,actorSid:worker.sid,at:clock()}
  core.observeNativeTask({...event,action:'claim',previousRevision:1,revision:2,status:'in_progress'})
  core.observeNativeTask({...event,action:'complete',previousRevision:2,revision:3,status:'completed'})
  assert.equal(core.nativeTasksFor(lead.sid)[0].canReview,true)
  assert.equal(core.nativeTaskFor(lead.sid,{boardSid:lead.sid,taskId:'task-1',revision:3}).canReview,true)
  assert.equal(core.reputation(worker.sid).status,'unrated')
  const decision={boardSid:lead.sid,taskId:'task-1',revision:3,evidenceRef:'sample',passed:true}
  assert.throws(()=>core.reviewNativeTask(lead.sid,decision,()=>false),{status:409})
  assert.equal(core.reputation(worker.sid).status,'unrated')
  assert.equal(core.reviewNativeTask(lead.sid,decision).duplicate,false)
  assert.equal(core.reviewNativeTask(lead.sid,decision).duplicate,true)
  assert.equal(core.reputation(worker.sid).status,'reviewed')
  assert.equal(core.reputation(worker.sid).evidence[0].total,1)
  assert.equal(core.reputation(lead.sid).status,'unrated')
  assert.throws(()=>core.resolveTarget({sid:worker.sid,revision:worker.revision,serverId,address}),{status:409})
})
