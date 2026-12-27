import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {dshCreation} from '../dsh-creation.mjs'
import {zstdCompressSync} from 'node:zlib'

const workspace=process.platform==='win32'?'C:\\example':'/example'
const input={workspace,sessionId:'child',parentSessionId:'parent'}
const born=1700000000200
const conflict=/DSH_CREATION_CONFLICT/

function fixture(t,{provider='spawn',nested=false,mutate=()=>{}}={}) {
  const db=new DatabaseSync(':memory:',{allowExtension:false})
  t.after(()=>db.close())
  db.exec(`
    CREATE TABLE sessions(session_id TEXT PRIMARY KEY,head_segment_id INTEGER,inherited_count INTEGER,header TEXT);
    CREATE TABLE events(segment_id INTEGER,seq INTEGER,time INTEGER,type TEXT,codec INTEGER,data TEXT,
      PRIMARY KEY(segment_id,seq));
    CREATE TABLE tool_calls(segment_id INTEGER,seq INTEGER,time INTEGER,tool TEXT,turn INTEGER,step INTEGER);
    CREATE TABLE tool_results(segment_id INTEGER,seq INTEGER,time INTEGER,call_seq INTEGER,is_error INTEGER);
  `)
  const name='analyst', label='fixture-task', callId='unique-test-call'
  const tool=provider==='fork'?'subagent_fork':'subagent'
  const parent={id:'parent',cwd:workspace,createdAt:born-100,delegationDepth:nested?1:0,
    ...(nested?{origin:'subagent',parentSession:'grandparent'}:{})}
  const child={id:'child',cwd:workspace,createdAt:born,delegationDepth:nested?2:1,
    origin:'subagent',parentSession:'parent'}
  const desc={version:3,mode:'continuable',provider,label}
  const catalog={version:3,childId:child.id,childCreatedAt:born,mode:'continuable',label,name}
  const call={turn:1,step:1,callId,name:tool,arguments:JSON.stringify({name,description:label})}
  const result={turn:1,step:1,message:{toolCallId:callId,isError:false},
    meta:{kind:'activation',name:nested?'first/'+name:name}}
  mutate({parent,child,desc,catalog,call,result})
  const insert=db.prepare('INSERT INTO sessions VALUES (?,?,0,?)')
  insert.run('parent',1,JSON.stringify(parent))
  insert.run('child',2,JSON.stringify(child))
  const event=(segment,seq,time,type,data)=>db.prepare('INSERT INTO events VALUES (?,?,?,?,0,?)')
    .run(segment,seq,time,type,JSON.stringify(data))
  event(2,0,born+1,'subagent/descriptor',desc)
  event(1,11,born-1,'tool/call',call)
  event(1,12,born+2,'subagent/catalog',catalog)
  event(1,13,born+3,'tool/result',result)
  db.prepare('INSERT INTO tool_calls VALUES (1,11,?,?,1,1)').run(born-1,tool)
  db.prepare('INSERT INTO tool_results VALUES (1,13,?,11,0)').run(born+3)
  return {db,event,call,result,read:(args=input)=>{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
    return dshCreation(db,args)
  }}
}

test('exact native call and activation receipt prove creation, without exporting labels, names or call ids',t=>{
  const {db,read}=fixture(t)
  const first=read()
  assert.match(first.evidenceRef,/^[a-f0-9]{64}$/)
  assert.deepEqual(first,{runtime:'dsh',...input,created:born,source:'dsh.subagent',evidenceRef:first.evidenceRef})
  assert.equal(db.isTransaction,false)
  db.exec('BEGIN')
  assert.deepEqual(read(),first)
  assert.equal(db.isTransaction,true)
  assert.equal(read({workspace,sessionId:'parent'}),null)
  assert.equal(read({...input,sessionId:'absent'}),null)
  db.exec('ROLLBACK')
})

test('a bounded compressed call must prove the same metadata without exporting payloads',t=>{
  const a=fixture(t),b=fixture(t),c=fixture(t)
  const put=(f,call)=>f.db.prepare("UPDATE events SET codec=1,data=? WHERE type='tool/call'")
    .run(zstdCompressSync(Buffer.from(JSON.stringify(call))))
  const args=JSON.parse(b.call.arguments)
  put(b,{...b.call,arguments:JSON.stringify({...args,prompt:'ignored-body'.repeat(800)})})
  assert.deepEqual(b.read(),a.read())
  assert(!JSON.stringify(b.read()).includes('ignored-body'))
  put(c,{...c.call,callId:'unrelated'})
  assert.throws(()=>c.read(),conflict)
})

test('an inherited or missing event, without a complete pair, is insufficient',t=>{
  for(const sql of [
    'DELETE FROM events', "DELETE FROM sessions WHERE session_id='parent'",
    "DELETE FROM events WHERE type='subagent/descriptor'", "DELETE FROM events WHERE type='subagent/catalog'",
    "DELETE FROM events WHERE type='tool/call'", "DELETE FROM events WHERE type='tool/result'",
    'DELETE FROM tool_calls','DELETE FROM tool_results',
    'UPDATE sessions SET inherited_count=1 WHERE head_segment_id=2',
    'UPDATE sessions SET inherited_count=12 WHERE head_segment_id=1',
    "UPDATE events SET codec=1,data='not-json' WHERE type='tool/call'",
    "UPDATE events SET codec=1,data='not-json' WHERE type='tool/result'",
  ]){
    const {db,read}=fixture(t)
    db.exec(sql)
    assert.equal(read(),null,sql)
  }
})

test('wrong workspace, claimed parent, depth, timestamp or descriptor cannot be attributed',t=>{
  for(const mutate of [
    ({parent})=>parent.cwd='/another',
    ({child})=>child.id='different',
    ({child})=>child.parentSession='other',
    ({child})=>child.origin='root',
    ({child})=>child.delegationDepth=4,
    ({parent})=>parent.createdAt=born+20,
    ({catalog})=>catalog.childCreatedAt++,
    ({desc})=>desc.label='changed',
    ({desc})=>desc.provider='fork',
  ]){
    const {db,read}=fixture(t,{mutate})
    assert.throws(()=>read(),conflict)
    assert.equal(db.isTransaction,false)
  }
  const {read}=fixture(t)
  assert.throws(()=>read({...input,parentSessionId:'unexpected'}),conflict)
})

test('call/result swaps, wrong steps, mismatched task and unsuccessful calls are conflicts',t=>{
  for(const mutate of [
    ({result})=>result.message.toolCallId='other',
    ({result})=>result.message.isError=true,
    ({result})=>result.step++,
    ({call})=>call.turn++,
    ({call})=>call.arguments=JSON.stringify({name:'analyst',description:'different'}),
    ({result})=>result.meta.kind='other',
  ])assert.throws(()=>fixture(t,{mutate}).read(),conflict)
  for(const sql of [
    'UPDATE tool_results SET is_error=1','UPDATE tool_calls SET time=time+5',
    "UPDATE events SET time=time+5 WHERE type='subagent/catalog'",
    'INSERT INTO events SELECT segment_id,seq+100,time,type,codec,data FROM events WHERE type IN (\'subagent/descriptor\',\'subagent/catalog\')',
    'INSERT INTO tool_calls SELECT * FROM tool_calls',
  ]){
    const {db,read}=fixture(t)
    db.exec(sql)
    assert.throws(()=>read(),conflict,sql)
  }
})

test('unknown providers and non-matching catalog records are not evidence',t=>{
  for(const mutate of [
    ({desc})=>desc.provider='external',
    ({desc})=>desc.version=2,
    ({desc})=>desc.mode='one-shot',
    ({catalog})=>catalog.childId='sibling',
    ({result})=>result.meta.name='sibling',
    ({call})=>call.arguments='invalid-json',
  ])assert.equal(fixture(t,{mutate}).read(),null)
})

test('a concurrent sibling call is not selected, and a second valid witness is rejected',t=>{
  for(const name of ['sibling','analyst']){
    const {db,event,call,result,read}=fixture(t)
    const callId='concurrent'
    event(1,10,born-2,'tool/call',{...call,callId})
    event(1,14,born+4,'tool/result',{...result,message:{...result.message,toolCallId:callId},
      meta:{...result.meta,name}})
    db.prepare("INSERT INTO tool_calls VALUES (1,10,?,'subagent',1,1)").run(born-2)
    db.prepare('INSERT INTO tool_results VALUES (1,14,?,10,0)').run(born+4)
    if(name==='analyst')assert.throws(()=>read(),conflict)
    else assert.equal(read().created,born)
  }
})

test('nested paths and the built-in fork tool are matched independently of the parent display name',t=>{
  const {read}=fixture(t,{nested:true,provider:'fork'})
  const proof=read()
  assert.equal(proof.parentSessionId,'parent')
  assert.notEqual(proof.evidenceRef,fixture(t).read().evidenceRef)
  assert.equal(fixture(t,{nested:true,mutate:({result})=>result.meta.name='first/second/analyst'}).read(),null)
})
