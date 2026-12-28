import {test} from 'node:test'
import assert from 'node:assert/strict'
import {taskMailbox} from './routing.mjs'
import {scopedMailbox} from '../session-bots/core-runner.mjs'

// Only inert metadata and literal test strings. No real mailbox client, signer,
// credentials, listener, private content or network.
const id='10000000-0000-4000-8000-000000000001'
const serverId='isolated'
const participant=c=>({sid:c.repeat(64),address:'n_'+c.repeat(43),role:'复核',kind:'agent',
  source:'session',runtime:'codex',restricted:false,revision:2,serverId})
function setup({deny,reader,withReader=true,create=scopedMailbox}={}) {
  const me=participant('a'),other=participant('b'),participants=[me,other]
  const grants=new Map(participants.map(p=>[p.sid,p]))
  const m={id,from:other.address,to:[me.address],seq:3,at:5,channel:'plaza',mode:'private',
    sealed:true,hops:[{target:me.address,ackedAt:8}]}
  const ops=[],stages=[],reads=[]
  const client={id:me.address,info:{serverId,orderProtocol:1},async call(request){
    ops.push(request.op)
    if(request.op==='feed')return {messages:[m,{...m,seq:4,to:[me.address,other.address]}],more:false}
    if(request.op==='message')return {message:m}
    throw Error('UNEXPECTED_CLIENT_OP')
  }}
  const revoke=()=>grants.set(other.sid,{...other,revision:3})
  const mailbox=create({participants,client,serverId,current:s=>grants.get(s),
    authorize:q=>{stages.push(q.stage);return q.action==='flow'&&q.stage!==deny},
    readVisible:withReader?async q=>{
      reads.push(q.messageId)
      return reader?reader(q,revoke):{messageId:id,text:'已脱敏',redacted:true}
    }:undefined})
  return {mailbox,ops,stages,reads,revoke}
}
test('flow explicitly authorizes metadata and never fetches the body or marks it read',async()=>{
  const {mailbox,ops,stages,reads}=setup()
  const page=await mailbox.flow()
  assert.equal(page.entries.length,1)
  assert.equal(page.entries[0].messageId,id)
  assert.equal(page.after,4)
  assert.ok(page.entries[0].acked)
  assert.ok(!('text' in page.entries[0])&&!('sealed' in page.entries[0]))
  assert.deepEqual([ops,stages,reads],[['feed'],['index','metadata'],[]])
})
test('flowBody preserves redaction and core authorization order',async()=>{
  const {mailbox,ops,stages,reads}=setup()
  assert.deepEqual(await mailbox.flowBody(id),{messageId:id,text:'已脱敏',redacted:true})
  assert.deepEqual([ops,stages,reads],[['message'],['select','body','display'],[id]])
})
test('without a trusted reader there is no fallback decryption',async()=>{
  const {mailbox,ops}=setup({withReader:false})
  await assert.rejects(()=>mailbox.flowBody(id),{status:403})
  assert.deepEqual(ops,[])
})
test('denied body read or display never yields a body',async()=>{
  for(const deny of ['select','body','display']){
    const {mailbox,reads}=setup({deny})
    await assert.rejects(()=>mailbox.flowBody(id),{status:403})
    assert.equal(reads.length,deny==='display'?1:0)
  }
})
test('revision drift during or before read closes access, including missing results',async()=>{
  for(const missing of [true,false]) {
    const {mailbox}=setup({reader:(q,revoke)=>{revoke();return missing?null:{messageId:id,text:'private'}}})
    await assert.rejects(()=>mailbox.flowBody(id),/STALE_PARTICIPANT/)
  }
})
test('standalone adapter exposes the exact signed binding and only the approved result',async()=>{
  const {mailbox}=setup({create:taskMailbox,reader:()=>({messageId:id,text:JSON.stringify({
    type:'ORDER_RESULT',orderId:'T-1',text:'完成'})})})
  assert.equal(mailbox.binding.sid,participant('a').sid)
  assert.equal((await mailbox.flowBody(id)).text,'工单结果内容 T-1\n完成')
})
test('a denied index or metadata stage never opens content',async()=>{
  const blocked=setup({deny:'index'})
  await assert.rejects(()=>blocked.mailbox.flow(),{status:403})
  assert.deepEqual(blocked.ops,[])
  const filtered=setup({deny:'metadata'})
  assert.deepEqual((await filtered.mailbox.flow()).entries,[])
  assert.deepEqual(filtered.reads,[])
})
test('post-revocation reads fail before any client operation',async()=>{
  const {mailbox,ops,revoke}=setup()
  revoke()
  await assert.rejects(()=>mailbox.flowBody(id),/STALE_PARTICIPANT/)
  await assert.rejects(()=>mailbox.flow(),/STALE_PARTICIPANT/)
  assert.deepEqual(ops,[])
})
