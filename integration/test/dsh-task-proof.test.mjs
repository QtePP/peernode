// Synthetic metadata only. All SQLite objects live in memory.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {dshTaskProof} from '../dsh-task-proof.mjs'

const workspace=process.platform==='win32'?'C:\\example':'/example'
const request={workspace,rootSessionId:'root',ownerSessionId:'child',taskId:'task-1',revision:3,at:1003}

function fixture(t,{nested=false}={}) {
  const db=new DatabaseSync(':memory:',{allowExtension:false})
  t.after(()=>db.close())
  db.exec(`
    CREATE TABLE sessions(session_id TEXT PRIMARY KEY,header TEXT,head_segment_id INTEGER,inherited_count INTEGER);
    CREATE TABLE segments(segment_id INTEGER PRIMARY KEY,parent_id INTEGER,base_seq INTEGER);
    CREATE TABLE events(segment_id INTEGER,seq INTEGER,time INTEGER,type TEXT,codec INTEGER,data TEXT);
  `)
  const session=(id,parent,segment,born=900)=>{
    db.prepare('INSERT INTO sessions VALUES (?,?,?,0)').run(id,JSON.stringify({
      id,cwd:workspace,createdAt:born,...(parent?{origin:'subagent',parentSession:parent}:{})
    }),segment)
    db.prepare('INSERT INTO segments VALUES (?,NULL,0)').run(segment)
  }
  session('root',null,1)
  session('child',nested?'middle':'root',2,1002)
  session('other',null,3)
  if(nested)session('middle','root',4,999)

  const event=(seq,revision,status,ownerId,fields={})=>{
    const {segment=1,codec=0,type='team/task',time=1000+seq,teamId='root',id='task-1',version=2}=fields
    const data=fields.data??JSON.stringify({version,teamId,task:{id,revision,status,ownerId}})
    db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?)').run(segment,seq,time,type,codec,data)
  }
  event(1,1,'pending')
  event(2,2,'in_progress','child')
  event(3,3,'completed','child')
  const read=(args={})=>{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
    return dshTaskProof(db,{...request,...args})
  }
  return {db,event,read}
}

test('root commit is tied to one native task, owner, time, revision and approved workspace',t=>{
  const {db,event,read}=fixture(t)
  event(4,1,'pending',undefined,{id:'task-2'})
  event(5,4,'deleted','child',{segment:3,teamId:'other'})
  event(6,4,'deleted','child',{type:'not-a-board-event',codec:1})
  const before=db.prepare('SELECT total_changes() AS n').get().n
  assert.equal(read(),true)
  assert.equal(db.isTransaction,false)
  for(const change of [
    {at:1002},{at:1004},{revision:2},{revision:4},{revision:'3'},{at:'1003'},
    {taskId:'task-2'},{taskId:'task-01'},{rootSessionId:'other'},{rootSessionId:'child'},
    {ownerSessionId:'unknown'},{ownerSessionId:'other'},{ownerSessionId:'root'},{workspace:workspace+'-other'},
  ])assert.equal(read(change),false)
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n,before)
  db.exec('BEGIN')
  assert.equal(read(),true)
  assert.equal(db.isTransaction,true)
  db.exec('ROLLBACK')
})

test('a later event defeats stale completion even with the same time, lower revision, or identical duplicate',t=>{
  for(const [revision,status,owner] of [
    [4,'pending'],[4,'in_progress','other'],[4,'deleted','child'],[4,'completed','child'],
    [3,'completed','other'],[3,'completed','child'],[3,'pending'],[2,'in_progress','child'],
  ]){
    const {event,read}=fixture(t)
    event(4,revision,status,owner,{time:1003})
    assert.equal(read(),false)
  }
})

test('only a fresh claim and completion after reopening can become reviewable',t=>{
  const {event,read}=fixture(t)
  event(4,4,'pending')
  event(5,5,'in_progress','child')
  event(6,6,'completed','child')
  assert.equal(read(),false)
  assert.equal(read({at:1006,revision:6}),true)
})

test('gaps, contradictory board identity, malformed metadata and compressed rows fail closed',t=>{
  for(const sql of [
    'DELETE FROM events WHERE seq=1','DELETE FROM events WHERE seq=2','DELETE FROM events WHERE seq=3',
    'DELETE FROM sessions WHERE session_id=\'child\'','DELETE FROM segments WHERE segment_id=1',
    "UPDATE events SET data=json_set(data,'$.teamId','other') WHERE seq=3",
    "UPDATE events SET data=json_set(data,'$.version',1) WHERE seq=2",
    "UPDATE events SET data=json_set(data,'$.task.ownerId','other') WHERE seq=2",
    "UPDATE events SET data=json_set(data,'$.task.status','pending') WHERE seq=2",
    "UPDATE events SET data=json_set(data,'$.task.id','task-3') WHERE seq=3",
    "UPDATE events SET data=json_set(data,'$.task.revision','3') WHERE seq=3",
    "UPDATE events SET data=json_set(data,'$.task.status','deleted') WHERE seq=2",
    'UPDATE events SET time=1004 WHERE seq=2','UPDATE events SET codec=1 WHERE seq=3',
    "UPDATE sessions SET header=json_set(header,'$.createdAt',1003) WHERE session_id='child'",
    'UPDATE sessions SET inherited_count=2 WHERE session_id=\'root\'',
  ]) {
    const {db,read}=fixture(t)
    db.exec(sql)
    assert.equal(read(),false,sql)
  }
  for(const fields of [
    {codec:1},{codec:2},{codec:1,data:new Uint8Array([1,2,3])},
    {data:'not-json'},{data:'{}'},{version:'2'},{teamId:'other'},
  ]) {
    const {event,read}=fixture(t)
    event(5,4,'pending',undefined,fields)
    assert.equal(read(),false)
  }
})

test('an indirect member needs a continuous chain to the board in the same workspace',t=>{
  assert.equal(fixture(t,{nested:true}).read(),true)
  for(const patch of [
    "header=json_set(header,'$.cwd','elsewhere')",
    "header=json_set(header,'$.origin','other')",
    "header=json_set(header,'$.parentSession','child')",
    "header=json_set(header,'$.parentSession','other')",
    "header=json_set(header,'$.createdAt',1010)",
    "header=json_set(header,'$.id','another')",
  ]){
    const {db,read}=fixture(t,{nested:true})
    db.exec("UPDATE sessions SET "+patch+" WHERE session_id='middle'")
    assert.equal(read(),false)
  }
})

test('native segment cuts preserve earlier task steps and ignore discarded branch tails',t=>{
  for(const stale of [false,true]){
    const {db,event,read}=fixture(t)
    db.exec(`
      INSERT INTO segments VALUES (10,1,3);
      UPDATE sessions SET head_segment_id=10 WHERE session_id='root';
      UPDATE events SET segment_id=10 WHERE seq=3;
    `)
    event(4,4,'deleted','child')
    if(stale)event(5,4,'pending',undefined,{segment:10})
    assert.equal(read(),!stale)
  }
  const {db,read}=fixture(t)
  db.exec('UPDATE segments SET parent_id=1, base_seq=1 WHERE segment_id=1')
  assert.equal(read(),false)
})
