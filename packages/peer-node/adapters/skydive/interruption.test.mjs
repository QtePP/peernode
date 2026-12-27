import test from 'node:test'
import assert from 'node:assert/strict'
import { createNodeCua } from './index.mjs'
import { Controller, problem } from './controller.mjs'
import { Session } from './session.mjs'
import { runTurn } from '../bot-adapter/index.mjs'

const idle = { installed:true,running:true,composer:'text',screenRecording:true,accessibility:true,hasDraft:false,locked:false,activity:'idle' }
const working = { ...idle, activity:'working' }
const peer = value => 'n_'+value.repeat(43)
const local = id => ({id,info:{serverId:'test-relay'},call:async input=>{
  assert.equal(input.op,'self')
  return {node:{id,kind:'bot',env:'local',runtime:'fixture'}}
}})
const demo = client => createNodeCua(client,{mode:'demo',nodeId:client.id})
const submit = {requestId:'demo-1',instruction:'inert test',waitSeconds:0}

test('a matching stop preempts an active 25 second wait without duplicate writes or polling the desktop',async t=>{
  const host=local(peer('s')),cua=await demo(host)
  t.after(()=>cua.close())
  const {runId}=await cua.call('node_cua_run',submit)
  const waiting=cua.call('node_cua_wait',{runId,waitSeconds:25})
  await new Promise(resolve=>setImmediate(resolve))
  await assert.rejects(cua.call('node_cua_stop',{runId},{scope:'someone else'}),{code:'unknown_run'})
  const stop=cua.call('node_cua_stop',{runId})
  const duplicate=cua.call('node_cua_stop',{runId})
  await assert.rejects(duplicate,e=>['busy','unknown_run'].includes(e.code))
  const [wait,end]=await Promise.all([waiting,stop])
  assert.equal(wait.outcome,'stop_requested')
  assert.equal(end.outcome,'stop_checked')
  assert.equal(end.verified,false)
  await assert.rejects(cua.call('node_cua_stop',{runId}),{code:'unknown_run'})
})

test('run and wait are scoped to one client, not a label or an identically named Bot',async t=>{
  const one=await demo(local(peer('s'))),two=await demo(local(peer('t')))
  t.after(async()=>{await one.close();await two.close()})
  const {runId}=await one.call('node_cua_run',submit)
  for(const action of ['wait','stop','steer']){
    await assert.rejects(two.call('node_cua_'+action,action==='steer'?{...submit,runId}:{runId}),{code:'unknown_run'})
  }
  await assert.rejects(two.call('node_cua_run',submit),{code:'busy'})
  await one.call('node_cua_stop',{runId})
  const second=await two.call('node_cua_run',submit)
  assert.notEqual(second.runId,runId)
  await two.call('node_cua_stop',{runId:second.runId})
})

test('a changed panel, new draft, lost access or a changed native process never reuses an old overlay',async()=>{
  for (const patch of [{hasDraft:true},{hasDraft:undefined},{composer:'hidden'},{composer:'voice'},{activity:'unknown'},
    {locked:true},{running:false},{screenRecording:false},{accessibility:false},null]) {
    let reads=0
    const c=new Controller(async action=>{
      if(action==='read')reads++
      if(!patch)throw problem('interrupted','new process')
      return {state:{...idle,...patch}}
    })
    c.last={id:'fixture',before:{overlays:[{lines:['old']}]}}
    const result=await c.wait({run_id:'fixture',wait_seconds:1})
    assert.equal(result.interrupted,true)
    assert.equal(result.stoppedConfirmed,false)
    assert.equal(reads,0)
    assert.equal(result.new_overlay_text,undefined)
    assert.deepEqual(c.last.before,{})
    assert.equal(result,await c.wait({run_id:'fixture',wait_seconds:1}))
  }
})

test('input during OCR discards both text and screenshots before tool return',async()=>{
  let time=0,read=false
  const ctl=new Controller(async action=>{
    if (action==='read') {read=true;return {overlays:[{lines:['unrelated private text']}]}}
    return {state:read?{...idle,hasDraft:true}:idle}
  },{now:()=>time,delay:async ms=>{time+=ms}})
  ctl.last={id:'r',before:{overlays:[]}}
  const end=await ctl.wait({run_id:'r',wait_seconds:3})
  assert.equal(end.outcome,'interrupted')
  assert(!JSON.stringify(end).includes('private text'))
  assert.equal(end.new_overlay_text,undefined)
})

test('a stop waits for an in-flight helper read to drain, and never reaches a changed process',async()=>{
  const during=Promise.withResolvers(), finish=Promise.withResolvers()
  let stopped=0,reads=0
  const session=new Session(()=>({acquire(){},close(){},async call(action){
    if(action==='stop'){stopped++; return {state:idle}}
    if(action==='status'){
      reads++
      during.resolve()
      await finish.promise
      throw problem('interrupted','different process')
    }
    assert.fail(action)
  }}),assert.fail)
  session.ctl.last={id:'owned',before:{overlays:[]}}
  const args={run_id:'owned',wait_seconds:25}
  const wait=session.perform('wait',args,signal=>session.ctl.wait(args,signal))
  await during.promise
  const stop=session.perform('stop',args,()=>session.ctl.stop())
  assert.equal(stopped,0)
  finish.resolve()
  assert.equal((await wait).outcome,'interrupted')
  await assert.rejects(stop,{code:'unknown_run'})
  assert.equal(stopped,0)
  assert.equal(reads,1)
  await session.close()
})

test('a missing or non-agent signer cannot become a Skydive executor by declaring kind=bot',async()=>{
  for(const runtime of ['Grok Bot · Mac 签名端','Den Den Mushi · 电话虫','agent-transport','paymentgo-grokbuild','paymentgo','memosea','relay']){
    const id=peer('m')
    const client={id,call:async()=>({node:{id,kind:'bot',env:'local',runtime}})}
    await assert.rejects(demo(client),{code:'unbound'})
  }
})

test('desktop-enabled adapter deduplicates within its Bot, sender and session without reusing another outcome',async()=>{
  const processed=new Map()
  const store={hasProcessed:k=>processed.has(k),getProcessed:k=>processed.get(k),markProcessed:(k,v)=>processed.set(k,v)}
  let n=0
  const exec=async (client,from,key='job')=>{
    const cua=await demo(client)
    const envelope={id:'message',requestId:'shared',from,to:[client.id],mode:'private'}
    try{return await runTurn({sessionKey:key},envelope,{client,cua,authorizeCua:async()=>true,store,
      executor:async({tools})=>{
        await tools.node_cua_status()
        return {summary:'independent '+(++n)}
      }})}
    finally{await cua.close()}
  }
  const a=local(peer('a')),b=local(peer('b'))
  const original=await exec(a,peer('x'))
  assert.equal((await exec(a,peer('x'))).duplicate,true)
  for(const next of [await exec(b,peer('x')),await exec(a,peer('y')),await exec(a,peer('x'),'other')]){
    assert.notEqual(next.summary,original.summary)
    assert.equal(next.duplicate,false)
  }
  assert.equal(n,4)
})

test('legacy cache ambiguity blocks both replay and release of the prior result',async t=>{
  const client=local(peer('f')),cua=await demo(client)
  t.after(()=>cua.close())
  const store={hasProcessed:k=>k==='req:shared',getProcessed:assert.fail}
  const result=await runTurn({sessionKey:'fixture'},{mode:'private',id:'msg',requestId:'shared',from:peer('x'),to:[client.id]},
    {client,store,cua,authorizeCua:async()=>true,executor:assert.fail})
  assert.equal(result.status,'unconfirmed')
  assert.equal(result.reason,'unscoped_prior_request')
  assert.equal(result.reply,undefined)
})

test('an empty response after tool use does not create a successful receipt',async t=>{
  const client=local(peer('f')),cua=await demo(client)
  t.after(()=>cua.close())
  const r=await runTurn({sessionKey:'fixture'},{mode:'private',id:'msg',from:peer('x'),to:[client.id]},
    {client,cua,authorizeCua:async()=>true,executor:async({tools})=>{await tools.node_cua_status()}})
  assert.equal(r.status,'unconfirmed')
  assert.notEqual(r.summary,'completed')
})
