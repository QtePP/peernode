import test from 'node:test'
import assert from 'node:assert/strict'
import {createBotTools,createSelfTools,openSessionBots,signedBotId,selfDefinitions} from 'peer-node/session-bots'
function fixture(t,{bound=true,parent=false}={}) {
  const core=openSessionBots()
  t.after(()=>core.close())
  const native={runtime:'codex',workspace:'/unit',sessionId:'main'}
  if(parent) core.record({...native,sessionId:'root',event:'created'})
  const {sid,revision}=core.record({...native,event:'created',...(parent?{parentSessionId:'root'}:{})})
  const serverId='unit', address='n_'+'x'.repeat(43)
  const entry={sid,serverId,address,kind:'agent',runtime:native.runtime,revision,source:'session'}
  const source={...native,serverId,bindings:bound?[entry]:[]}
  if(bound)core.observeAddress(sid,{address,serverId,issuerAddress:'n_'+'q'.repeat(43)})
  const create=(extra={})=>createSelfTools({core,sid,current:()=>source,...extra})
  return {core,create,source,sid,entry}
}
test('an unassigned bound Bot can see itself with no execution, templates, writes or task',async t=>{
  const {core,create,entry,sid}=fixture(t)
  const before=core.snapshot()
  const tools=create()
  const self=await tools.call('peernode_self',{})
  assert.equal(self.sid,sid)
  assert.equal(self.role,null)
  assert.equal(self.grantsExecution,false)
  assert.equal(self.reputation.status,'unrated')
  assert.deepEqual(self.teams,await tools.call('peernode_team',{action:'list'}))
  assert.deepEqual(tools.definitions,selfDefinitions())
  assert.ok(tools.prompt().includes(sid.slice(0,12)))
  for (const privateValue of [entry.address,'/unit','签名密钥','任务执行者']) assert.ok(!JSON.stringify(self).includes(privateValue))
  assert.throws(()=>createBotTools({core,...entry}))
  for(const name of ['peernode_dispatch','peernode_forward','peernode_create_bot','peernode_remember','peernode_recall']) await assert.rejects(tools.call(name))
  for(const args of [{sid}, {action:'invite'}, {taskId:'abc'}, {name:'who'}]) await assert.rejects(tools.call('peernode_self',args))
  await assert.rejects(tools.call('peernode_team',{action:'invite'}))
  assert.deepEqual(core.snapshot(),before)
})
test('native parent is not a proven creator or issuer; direct children stay separate',async t=>{
  const {core,source,sid,create}=fixture(t,{parent:true})
  const child=core.record({runtime:source.runtime,workspace:source.workspace,sessionId:'leaf',event:'created',parentSid:sid})
  const info=await create().call('peernode_self')
  assert.equal(info.lineage.nativeParentSid,core.get(sid).parentSid)
  assert.equal(info.lineage.creatorSid,null)
  assert.equal(info.lineage.origin,'native-parent')
  assert.deepEqual(info.lineage.children,[child.sid])
})
test('no silent downgrade on missing, wrong, shared or stale bindings',async t=>{
  const {core,source,sid,entry,create}=fixture(t)
  const tools=create()
  for(const bad of [{bindings:[]},{sessionId:'neighbor'},{workspace:'/other'},{agentNamespace:'other'},
    {archived:true},{bindings:[entry,entry]},{bindings:[{...entry,revision:7}]},
    {bindings:[{...entry,kind:'service'}]},{bindings:[{...entry,workspace:'/other'}]},
    {bindings:[{...entry,address:'n_'+'y'.repeat(43)}]}]) {
    const copy={...source}
    Object.assign(source,bad)
    await assert.rejects(tools.call('peernode_self'))
    for(const k in bad)delete source[k]
    Object.assign(source,copy)
  }
  core.assign(sid,{role:'reviewer',task:'P0'},1)
  await assert.rejects(tools.call('peernode_self'))
  assert.throws(()=>tools.prompt())
})
test('unbound native-only Bot cannot receive a foreign pin or silently upgrade',async t=>{
  const {core,sid,create,source,entry}=fixture(t,{bound:false})
  const tools=create()
  assert.equal((await tools.call('peernode_self')).bindingStatus,'local-only')
  assert.equal(core.get(sid).addressRecorded,false)
  source.bindings=[entry]
  assert.throws(()=>tools.prompt())
  core.observeAddress(sid,entry)
  assert.throws(()=>tools.prompt())
  assert.equal((await create().call('peernode_self')).bindingStatus,'bound')
})
test('a participant projection with a colliding display prefix cannot replace the original identity',async t=>{
  const {core,sid,source}=fixture(t)
  const extra={subjectSid:sid.slice(0,12)+'a'.repeat(52),subjectPeer:core.restore(sid).peerRef,
    sidPrefix:sid.slice(0,12),grantsExecution:false}
  const tools=createSelfTools({core,sid,current:()=>source,participation:()=>extra})
  await assert.rejects(tools.call('peernode_self'),{status:409})
  extra.subjectSid=sid
  extra.subjectPeer='b'.repeat(64)
  await assert.rejects(tools.call('peernode_self'),{status:409})
  tools.dispose()
})
test('step scope, name conflicts, revocation and disposal are checked on invocation',async t=>{
  const {create}=fixture(t)
  let allowed=true,existing=[]
  const tools=create({available:()=>allowed,registeredNames:()=>existing})
  existing=['peernode_self']
  assert.deepEqual(tools.names,['peernode_team'])
  await assert.rejects(tools.call('peernode_self'))
  existing=[];allowed=false
  await assert.rejects(tools.call('peernode_team',{action:'list'}))
  allowed=true;tools.dispose()
  await assert.rejects(tools.call('peernode_self'))
})
test('verified outcomes are idempotent; team and reputation do not confer execution',async t=>{
  const {core,sid,entry,create}=fixture(t)
  const peerRef=signedBotId(entry.serverId,entry.address)
  const outcome={source:'hive',worker:peerRef,reviewer:'a'.repeat(64),evidenceRef:'proof',passed:true,at:Date.now()}
  core.observeOutcome(outcome)
  assert.equal(core.observeOutcome(outcome).duplicate,true)
  core.observeTeam({source:'codex',teamId:'t1',members:[{sid,peerRef,role:'member'}],at:Date.now()})
  const self=await create().call('peernode_self')
  assert.equal(self.teams.native[0].role,'member')
  assert.equal(self.reputation.evidence[0].passed,1)
  assert.equal(self.grantsExecution,false)
})
