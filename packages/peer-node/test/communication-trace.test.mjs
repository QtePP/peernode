import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readCommunicationTrace } from '../lib/communication-trace.mjs'

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  // The schema deliberately lacks text, user names, sealed payloads and keys.
  db.exec(`CREATE TABLE settings(key,value); INSERT INTO settings VALUES('id','relay');
    CREATE TABLE messages(seq,id,at,parentId,channel,mode,sender,requestId);
    CREATE TABLE delivery(message,target,ackedAt);
    CREATE TABLE turns(node,peer,incoming,started,ended,status);`)
  const pin = { serverId:'relay',sender:'n_'+'a'.repeat(43),recipient:'n_'+'b'.repeat(43),requestId:'one' }
  const inspect = (extra={}) => readCommunicationTrace(db,{...pin,...extra})
  function insert(seq, id, at, parent, from, request, to, ack) {
    db.prepare("INSERT INTO messages VALUES(?,?,?,?,'plaza','private',?,?)").run(seq,id,at,parent,from,request)
    db.prepare('INSERT INTO delivery VALUES(?,?,?)').run(id,to,ack)
  }
  const send = () => insert(1,'root',100,null,pin.sender,'one',pin.recipient,null)
  const reply = () => insert(2,'answer',151,'root',pin.recipient,'two',pin.sender,155)
  return {db,pin,inspect,send,reply,insert}
}
test('not sent, unacknowledged, acknowledged, returned; a receipt is never model evidence', t => {
  const {db,inspect,send,reply} = fixture(t)
  assert.deepEqual(inspect(),{status:'not-sent'})
  assert.throws(()=>inspect({id:'missing'}),{code:'ORIGINAL_MISMATCH'})
  send()
  assert.equal(inspect().status,'delivered')
  reply()
  assert.equal(inspect().status,'root-unacknowledged')
  db.exec("UPDATE delivery SET ackedAt=154 WHERE message='root'")
  const s = inspect({id:'root'})
  assert.equal(s.status,'both-acknowledged')
  assert.deepEqual(s.reply.turns,[])
  assert.deepEqual(s.request.turns,[])
})
test('all attempts preserved, including a held attempt before recovery', t => {
  const {db,pin,inspect,send} = fixture(t)
  send()
  const turn = db.prepare("INSERT INTO turns VALUES(?,?,'root',?,?,?)")
  turn.run(pin.recipient,pin.sender,110,120,'blocked')
  turn.run(pin.recipient,pin.sender,130,160,'done')
  assert.deepEqual(inspect().request.turns.map(t=>t.status),['blocked','done'])
})
for (const [name,change] of [
  ['other relay', f=>f.inspect({serverId:'another'})],
  ['unrelated id', f=>f.inspect({id:'other'})],
  ['other target', f=>f.inspect({recipient:'n_'+'c'.repeat(43)})],
  ['extra recipient', f=>f.db.exec("INSERT INTO delivery VALUES('root','extra',NULL)")],
  ['bridged return', f=>f.db.exec("UPDATE messages SET requestId='plaza3888-m' WHERE seq=2")],
  ['order result', f=>f.db.exec("UPDATE messages SET requestId='pn32-result-x' WHERE seq=2")],
  ['channel changed', f=>f.db.exec("UPDATE messages SET channel='other' WHERE seq=2")],
  ['multiple results', f=>f.insert(3,'second',188,'root',f.pin.recipient,'more',f.pin.sender,null)],
  ['time reversal', f=>f.db.exec("UPDATE delivery SET ackedAt=12 WHERE message='answer'")],
  ['public original', f=>f.db.exec("UPDATE messages SET mode='public' WHERE seq=1")],
]) test('rejects '+name,t=>{
  const f=fixture(t)
  f.send(); f.reply()
  assert.throws(()=>{change(f);f.inspect()})
})
