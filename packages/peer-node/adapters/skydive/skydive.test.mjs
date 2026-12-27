import test from 'node:test'
import assert from 'node:assert/strict'
import { Controller, newLines, problem } from './controller.mjs'
import { Session } from './session.mjs'

const idle = { installed:true, running:true, composer:'text', screenRecording:true,
  accessibility:true, hasDraft:false, locked:false, activity:'idle' }
const args = { instruction:'synthetic', wait_seconds:0 }
const ignore = () => {}

test('Skydive preflight refuses to start or switch panels when state is ambiguous', async () => {
  for (const patch of [{composer:'hidden'}, {composer:'voice'}, {running:false}, {locked:true},
    {screenRecording:false}, {accessibility:false}, {hasDraft:true}, {activity:'working'},
    {activity:'unknown'}, {activity:'usage_paused'}, {hasDraft:undefined}]) {
    const log=[]
    const controller = new Controller(async action=>{
      log.push(action)
      return { state:{ ...idle, ...patch } }
    })
    await assert.rejects(controller.submit('run', args, undefined, ignore, ignore))
    assert.deepEqual(log,['status'])
  }
})

test('OCR differences retain new duplicates and discard old text across windows',()=>{
  assert.deepEqual(newLines([{lines:['a','b']},{lines:['a']}],
    [{lines:['b','a']},{lines:['a','a','中文']}]), ['a','中文'])
})

test('Missing OCR baseline prevents submission. Unconfirmed Return is never replayed',async()=>{
  for(const failAt of ['read','run']){
    const calls=[]
    const ctl = new Controller(async action=>{
      calls.push(action)
      if(action===failAt) throw problem('unconfirmed','fake')
      if(action==='read') return {overlays:[]}
      return {state:idle}
    })
    let dispatches=0
    await assert.rejects(ctl.submit('run',args,undefined,()=>dispatches++,assert.fail),
      {code:failAt==='read'?'no_baseline':'unconfirmed'})
    assert.equal(dispatches,failAt==='read'?0:1)
    assert.equal(calls.filter(x=>x==='run').length,dispatches)
  }
})

test('Usage pause never sends continue. Loss of process cannot be treated as completion',async()=>{
  for(const [patch,outcome] of [[{activity:'usage_paused'},'usage_paused'],[{running:false},'unknown']]){
    const calls=[]
    const ctl = new Controller(async action=>{
      calls.push(action)
      return {state:{...idle,...patch}}
    })
    ctl.last={id:'fake'}
    const r=await ctl.wait({run_id:'fake',wait_seconds:2})
    assert.equal(r.outcome,outcome)
    assert.deepEqual(calls,['status'])
  }
})

test('A mismatched run never acquires the native desktop lock',async()=>{
  const s=new Session(()=>assert.fail('native helper must stay closed'),assert.fail)
  await assert.rejects(s.perform('stop',{run_id:'unknown'},assert.fail),{code:'unknown_run'})
  await s.close()
})

test('Active desktop work is reserved across a cancelled foreground wait',async()=>{
  const events=[]
  const signal=new AbortController()
  let working=false
  const session=new Session(()=>({
    acquire(){events.push('acquire')},
    close(clean){events.push(clean?'clean':'abandon')},
    call(action){
      if(action==='read')return {overlays:[]}
      if(action==='run')working=true
      if(action==='stop')working=false
      if(action==='status'&&working)signal.abort()
      return {state:{...idle,activity:working?'working':'idle'}}
    },
  }),assert.fail)
  const first=await session.perform('run',args,()=>session.ctl.submit('run',args,undefined,ignore,ignore))
  const next={run_id:first.run_id,wait_seconds:1}
  await assert.rejects(session.perform('wait',next,()=>session.ctl.wait(next,signal.signal),signal.signal),{name:'AbortError'})
  await assert.rejects(session.perform('run',args,assert.fail),{code:'busy'})
  assert.deepEqual(events,['acquire'])
  await session.perform('stop',next,()=>session.ctl.stop())
  assert.deepEqual(events,['acquire','clean'])
  await session.close()
})
