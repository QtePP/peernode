import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openBotBoard} from '../board/store.mjs'
import {askLocal,chatCompletion,localRoster} from '../local.mjs'

const job={from:'codex',to:'dsh',title:'核对记录',ref:'LOC-01',text:'PRIVATE_TEXT'}
test('an explicit single assignment uses the designated native runner, checks the same identity on restart and keeps private text off Board',async t=>{
  const home=await mkdtemp(join(tmpdir(),'pn-host-runner-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const calls=[]
  const runner=async({kind,model,text,complete,onEvent,signal})=>{
    calls.push(kind)
    assert.equal(text,job.text)
    assert.equal(model,'test-model')
    await onEvent({type:'provider.request'})
    const result=await complete({text,model,signal})
    await onEvent({type:'provider.answer'})
    return {text:result.text,proof:{exitCode:0}}
  }
  const options={home,model:'test-model',complete:async()=>({text:'PRIVATE_ANSWER'}),runner}
  const roster=await localRoster({home,enroll:true})
  assert.deepEqual(await localRoster({home}),roster)
  const first=await askLocal({...options,job})
  assert.equal(first.reply,'PRIVATE_ANSWER')
  assert.equal(first.state,'review')
  assert.equal(first.requestAck && first.responseAck,true)
  const replay=await askLocal({...options,job})
  assert.equal(replay.replyId,first.replyId)
  assert.equal(replay.duplicate,true)
  assert.deepEqual(calls,['dsh'])
  for(const bad of [{to:job.from},{to:'unknown'},{from:'arbitrary'},{text:''}]) {
    await assert.rejects(askLocal({...options,job:{...job,...bad}}))
  }
  await assert.rejects(askLocal({...options,job:{...job,text:'changed'}}))
  const second=await askLocal({...options,job:{...job,to:'claude',ref:'LOC-02'},publish:true})
  assert.equal(second.state,'done')
  assert.deepEqual(calls,['dsh','claude'])
  const db=openBotBoard({directory:join(home,'board')})
  try{
    const {tasks}=db.snapshot()
    assert.equal(tasks.length,2)
    const hidden=tasks.find(t=>t.state==='review')
    assert.doesNotMatch(JSON.stringify(hidden),/PRIVATE_/)
    assert.equal(tasks.find(t=>t.state==='done').result,'PRIVATE_ANSWER')
    assert.deepEqual(hidden.history.map(s=>s.percent),[0,null,33,67,67])
  }finally{db.close()}
})

test('the host sends only an allowed text to one HTTPS completion endpoint and checks completion status',async t=>{
  const key='synthetic-test'
  let expected='ok',n=0
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    n++
    assert.equal(String(url),'https://gateway.invalid/v1/chat/completions')
    assert.equal(init.redirect,'error')
    assert.equal(init.headers.Authorization,'Bearer '+key)
    assert.deepEqual(JSON.parse(init.body),{model:'test-model',stream:false,messages:[{role:'user',content:'one'}]})
    if(expected==='http')return new Response(key,{status:429})
    if(expected==='invalid')return new Response('bad '+key)
    if(expected==='credential')return Response.json({choices:[{finish_reason:'stop',message:{content:key}}]})
    if(expected==='tool')return Response.json({choices:[{finish_reason:'tool_calls',message:{content:'x'}}]})
    return Response.json({model:'test-model',choices:[{finish_reason:'stop',message:{content:'two'}}],
      usage:{prompt_tokens:1,completion_tokens:2,total_tokens:3}})
  })
  const input={text:'one',model:'test-model'}
  const valid='https://gateway.invalid/v1/'
  for(const baseUrl of ['http://gateway.invalid/v1',valid+'?x=0','https://no-auth@example.org/v1','file:///tmp/local']){
    assert.throws(()=>chatCompletion({baseUrl,key}))
  }
  assert.equal(n,0)
  const complete=chatCompletion({baseUrl:valid,key})
  assert.deepEqual(await complete(input),{text:'two',model:'test-model',usage:{input:1,output:2,total:3}})
  for(expected of ['http','invalid','credential','tool']){
    await assert.rejects(complete(input),e=>!e.message.includes(key))
  }
  assert.equal(n,5)
})

test('asking through the command-facing API defaults to an already enrolled team',async t=>{
  const home=await mkdtemp(join(tmpdir(),'pn-only-existing-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  let runs=0
  await assert.rejects(askLocal({home,job,model:'test-model',runner:async()=>{runs++},complete:async()=>{}}),/已有/)
  assert.equal(runs,0)
})
