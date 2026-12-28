import test from 'node:test'
import assert from 'node:assert/strict'
import { existingAcpExecutor } from '../board/existing.mjs'

const binding={alias:'reviewer',runtime:'Codex',agent:'codex',cwd:process.cwd(),sessionKey:'code-review',
  acpxRecordId:'local-full-id',backendSessionId:'provider-full-id',agentSessionId:'original'}
const task={messageId:crypto.randomUUID(),to:'reviewer',runtime:'Codex',text:'合成核对任务',
  report:async()=>{},signal:new AbortController().signal}
function setup(changes={}) {
  const handle={...binding,backend:'acpx-shared',runtimeSessionName:binding.acpxRecordId}
  const calls=[]
  const runtime={
    async ensureSession(){assert.fail('Never enroll or create on send')},
    async close(){assert.fail('The caller owns the original session')},
    async findSession(query){
      assert.deepEqual(query,{agent:binding.agent,cwd:binding.cwd,sessionKey:binding.sessionKey})
      return {...handle}
    },
    async getStatus(){return {...handle,lastRequestId:calls.at(-1)?.requestId,details:{closed:false,cwd:binding.cwd}}},
    startTurn(input){
      calls.push(input)
      return {promptStarted:Promise.resolve(),requestId:input.requestId,
        events:(async function*(){
          yield {type:'text_delta',stream:'thought',tag:'agent_thought_chunk',text:'PRIVATE'}
          yield {type:'text_delta',stream:'output',tag:'agent_message_chunk',text:'已'}
          yield {type:'text_delta',stream:'output',tag:'agent_message_chunk',text:'复核'}
        })(),
        result:Promise.resolve({status:'completed',stopReason:'end_turn'})}
    },
    ...changes,
  }
  return {runtime,handle,calls}
}

test('the existing acpx record, provider id, agent, session key and workspace must all match',async()=>{
  const {runtime, calls}=setup()
  const exec=existingAcpExecutor({runtime,binding})
  const result=await exec(task)
  assert.equal(result.reply,'已复核')
  assert.equal(result.result,undefined)
  assert.equal(calls.length,1)
  assert.equal(calls[0].requestId,task.messageId)
  assert.equal(calls[0].mode,'prompt')
  assert.equal(calls[0].handle.backendSessionId,binding.backendSessionId)
  assert.equal(calls[0].text,task.text)
  assert.ok(!JSON.stringify(result).includes('PRIVATE'))
})

test('wrong chat and closed, missing, shortened, different or replaced handles never trigger a new turn',async()=>{
  const {runtime,handle,calls}=setup()
  for(const patch of [{to:'wrong'},{runtime:'DSH'},{signal:AbortSignal.abort()}]){
    await assert.rejects(existingAcpExecutor({runtime,binding})({...task,...patch}))
  }
  for(const patch of [null,{acpxRecordId:'id'},{backendSessionId:'bad'},{agentSessionId:'different'},
    {sessionKey:'other'},{backend:'new'},{cwd:'/other'}]){
    runtime.findSession=async()=>patch&&({...handle,...patch})
    await assert.rejects(existingAcpExecutor({runtime,binding})(task))
  }
  runtime.findSession=async()=>({...handle})
  runtime.getStatus=async()=>({...handle,details:{closed:true,cwd:binding.cwd}})
  await assert.rejects(existingAcpExecutor({runtime,binding})(task))
  assert.equal(calls.length,0)
})

test('a completed message from a changed session is not attributed to the original Bot',async()=>{
  const {runtime,handle,calls}=setup()
  runtime.findSession=async()=>({...handle,backendSessionId:calls.length?'changed':binding.backendSessionId})
  await assert.rejects(existingAcpExecutor({runtime,binding})(task))
  assert.equal(calls.length,1)
})

test('a late receipt for another prompt must not be accepted, and no prompt is retried',async()=>{
  const {runtime,handle,calls}=setup()
  runtime.getStatus=async()=>({...handle,details:{cwd:binding.cwd,closed:false},lastRequestId:'different'})
  await assert.rejects(existingAcpExecutor({runtime,binding})(task))
  assert.equal(calls.length,1)
})
test('a failed or cancelled original turn never reports an answer',async()=>{
  for(const result of [{status:'failed'},{status:'cancelled'},{status:'completed',stopReason:'max_tokens'}]){
    const {runtime,calls}=setup()
    const start=runtime.startTurn
    runtime.startTurn=input=>({...start(input),result:Promise.resolve(result)})
    await assert.rejects(existingAcpExecutor({runtime,binding})(task))
    assert.equal(calls.length,1)
  }
})

test('end-to-end existing-only handoff pins both signed aliases and routes through the original native handle once',async t=>{
  const {mkdtemp,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {openLocalService}=await import('../board/local-service.mjs')
  const {askExistingAcp}=await import('../board/existing.mjs')
  const home=await mkdtemp(join(tmpdir(),'pn-existing-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const noop=async()=>assert.fail()
  const host=await openLocalService({home,adapters:[
    {alias:'lead',name:'原发起方',runtime:'DSH',execute:noop},
    {alias:'reviewer',name:'原执行方',runtime:'Codex',execute:noop},
  ],authorize:()=>false})
  const [sender,recipient]=host.roster
  await host.close()
  const {runtime,calls}=setup()
  const input={home,runtime,sender,recipient,binding,authorize:()=>true,job:{
    from:'lead',to:'reviewer',ref:'CHECK-01',title:'验收',text:'合成核对任务',
  }}
  await assert.rejects(askExistingAcp({...input,recipient:{...recipient,id:sender.id}}))
  await assert.rejects(askExistingAcp({...input,authorize:()=>false}))
  assert.equal(calls.length,0)
  const response=await askExistingAcp(input)
  assert.equal(response.reply,'已复核')
  assert.ok(response.requestAck && response.responseAck)
  assert.equal(response.state,'review')
  assert.equal((await askExistingAcp(input)).duplicate,true)
  assert.equal(calls.length,1)
})
