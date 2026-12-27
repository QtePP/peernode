import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { before, test } from 'node:test'
import { setImmediate as next } from 'node:timers/promises'
import { createIdentity, publicIdentity, signRequest, unseal, verifyRequest } from '../web/identity.js'
import { paymentGoHost } from './paymentgo-host.mjs'

const skip = process.platform === 'win32'
const epoch = 1700000000000
const poll = { op:'paymentgo.poll' }
const task = {op:'run', prompt:'看板', revision:3, expected:'approved result'}
let vm, machine
before(async () => { [vm,machine] = await Promise.all([createIdentity(),createIdentity()]) })

// An isolated local socket, a mock clock and signed in-memory envelopes. No
// real relay, UI, profile or network endpoint is used.
async function fixture(t, { onOffline, config = {}, relay = false } = {}) {
  t.mock.timers.enable({ apis:['Date','setTimeout'], now:epoch })
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'pg-h-')))
  const dir = join(home, '.peernode')
  const binding = join(dir, 'paymentgo-worker.json')
  const socket = join(dir, 'paymentgo-worker.sock')
  const inputDir = join(home, 'integrations/peernode/input')
  const idDir = join(home, 'identities')
  for (const path of [dir,inputDir,idDir]) mkdirSync(path,{recursive:true,mode:0o700})
  const serverId = randomUUID()
  const audience = serverId + '/paymentgo-worker/v1'
  const relayKeyFile = join(idDir,'paymentgo-grokbuild.json')
  const ownerPeerId = 'n_'+'x'.repeat(43)
  const settings = {
    schema:'peernode.paymentgo-vm/1', serverId, worker:publicIdentity(vm), inputDir,
    autoRenew:true, ...(relay ? {relayPeerId:machine.id,relayKeyFile,ownerPeerId} : {}), ...config,
  }
  const write = patch => writeFileSync(binding, JSON.stringify({...settings,...patch}), {mode:0o600})
  write({})
  writeFileSync(join(inputDir,'paymentgo.json'),JSON.stringify({
    schema:'peernode.paymentgo-input/1',runtime:'paymentgo',synthetic:true,revision:3,updatedAt:epoch,items:[],
  }),{mode:0o600})
  const presences = [], checks = []
  const self = { id:machine.id,kind:'bot',env:'cloud',runtime:'paymentgo-grokbuild',ownerPeerId }
  if (relay) writeFileSync(relayKeyFile, JSON.stringify(machine), {mode:0o600})
  t.mock.method(globalThis,'fetch', async (url, init) => {
    assert(relay)
    const ok = obj => ({ok:true, json:async () => obj})
    if (url === 'http://127.0.0.1:3889/v1/info') return ok({protocol:'peer-node/1',serverId})
    assert.equal(url,'http://127.0.0.1:3889/v1')
    const req = await verifyRequest(init.body, serverId, () => publicIdentity(machine))
    if (req.body.op === 'self') {
      checks.push(Date.now())
      return ok({observations:[],node:self})
    }
    assert.equal(req.body.op,'presence')
    presences.push(req.body.status)
    return ok({online:true})
  })
  let host
  t.after(() => { host?.close(); rmSync(home,{recursive:true,force:true}) })
  host = await paymentGoHost(home,{onOffline})
  function local(body = {op:'status'}) {
    return new Promise((resolve,reject) => {
      const stream = createConnection(socket)
      let line = ''
      stream.on('error',reject)
      stream.on('connect', () => stream.write(JSON.stringify(body)+'\n'))
      stream.on('data', data => {line+=data})
      stream.on('end', () => {
        try { resolve(JSON.parse(line)) } catch (err) { reject(err) }
      })
    })
  }
  async function post(body = poll, key = vm) {
    const signed = await signRequest(key,audience,body)
    const req = Object.assign(Readable.from([Buffer.from(signed)]), {
      url:'/v1/runtime/paymentgo', method:'POST',headers:{'content-type':'application/jose'},
    })
    const res = new EventEmitter()
    const response = new Promise(resolve => {
      res.writeHead = status => {res.status=status}
      res.end = bytes => resolve({status:res.status, body:bytes ? JSON.parse(bytes) : null})
    })
    const done = host.serve(req,res)
    if (body === poll && key === vm) {
      for (let i=0; i<10000 && !res.status && !res.listenerCount('close'); ++i) await next()
      assert(res.status || res.listenerCount('close'))
    }
    return {res, response, done}
  }
  async function tick(ms) { t.mock.timers.tick(ms); await next() }
  async function until(fn) {
    for (let i=0;i<500;++i) {
      if (await fn()) return
      await next()
    }
    assert.fail('Missing expected asynchronous transition')
  }
  return {host, post, tick, local, write, binding, socket, self, presences, checks, until}
}

test('fixed mode still ends at its deadline and never asks to wake a VM', {skip}, async t => {
  let calls=0
  const f = await fixture(t,{ config:{autoRenew:false,expiresAt:epoch+65000}, onOffline:()=>calls++ })
  assert.equal((await f.local()).expiresAt,epoch+65000)
  await f.tick(60000)
  assert.equal(calls,0)
  await f.tick(5000)
  assert.equal((await (await f.post()).response).status,410)
  assert.equal(existsSync(f.socket),false)
})

test('only explicit autoRenew can survive eight hours; private binding must be enabled', {skip}, async t => {
  const f=await fixture(t,{config:{autoRenew:undefined,expiresAt:epoch+20*3600000}})
  assert.equal((await f.local()).expiresAt,epoch+8*3600000)
  await f.tick(8*3600000)
  assert.equal((await (await f.post()).response).status,410)
  f.write({autoRenew:'true'})
  await assert.rejects(paymentGoHost(join(f.binding,'../..')),/policy/)
  f.write({autoRenew:true,enabled:false})
  assert.equal(await paymentGoHost(join(f.binding,'../..')),null)
})

test('cold startup, recovery after long sleep and bounded wake retries never renew the relay by themselves', {skip}, async t => {
  const events=[]
  const f=await fixture(t,{ relay:true, config:{expiresAt:epoch+100},
    onOffline:event=>{events.push(event); return 'opened'} })
  await f.tick(59999)
  assert.equal(events.length,0)
  await f.tick(5000)
  assert.equal(events.length,1)
  assert.equal(events[0].reason,'startup')
  assert.equal(events[0].attempt,1)
  assert.equal(events[0].lastPollAt,0)
  assert.equal((await f.local()).online,false)
  assert.equal((await f.local()).lastWakeResult,'opened')
  await f.tick(115000)
  assert.equal(events.length,1)
  await f.tick(5000)
  assert.equal(events[1].attempt,2)
  assert.equal(f.presences.length,0)
  await f.tick(12*3600000)
  const {res} = await f.post()
  await f.until(()=>f.presences.length===1)
  res.emit('close')
  const s=await f.local()
  assert(s.online && s.autoRenew && s.relayAt===s.lastPollAt)
  assert.equal(s.expiresAt,null)
  const n=events.length
  await f.tick(30000)
  assert.equal(events.length,n)
  await f.tick(5000)
  assert.equal(events.length,n+1)
  assert.equal(events.at(-1).reason,'disconnected')
  assert.equal(events.at(-1).attempt,1)
  assert.equal(events.at(-1).lastPollAt,s.lastPollAt)
  assert.equal((await f.local()).online,false)
  assert.deepEqual(f.presences,['online'])
})

test('wake is single-flight, cancelled on signed return, and cannot leak UI text into status', {skip}, async t => {
  const events=[]
  const f=await fixture(t,{onOffline:e=>{
    events.push(e)
    if (events.length===1) return new Promise(resolve=>e.signal.addEventListener('abort',()=>resolve('private text')))
    throw Error('private text')
  }})
  await f.tick(60000)
  assert.equal((await f.local()).wakeInFlight,true)
  await f.tick(900000)
  assert.equal(events.length,1)
  assert.equal((await (await f.post(poll,machine)).response).status,401)
  assert.equal(events[0].signal.aborted,false)
  const {res}=await f.post()
  res.emit('close')
  assert(events[0].signal.aborted)
  assert.equal((await f.local()).lastWakeResult,'unknown')
  await f.tick(35000)
  const s=await f.local()
  assert.equal(s.lastWakeResult,'failed')
  assert.equal(s.wakeInFlight,false)
  assert(!JSON.stringify(s).includes('private text'))
  f.host.close()
  await f.tick(900000)
  assert.equal(events.length,2)
})

test('lease renewals come from valid machine polls and are throttled', {skip}, async t => {
  const f=await fixture(t,{relay:true})
  assert.equal((await (await f.post(poll,machine)).response).status,401)
  assert.deepEqual(f.presences,[])
  const first=await f.post()
  first.res.emit('close')
  await f.until(()=>f.presences.length===1)
  await f.tick(8000)
  const early=await f.post()
  early.res.emit('close')
  assert.equal(f.presences.length,1)
  await f.tick(20000)
  const second=await f.post()
  second.res.emit('close')
  await f.until(()=>f.presences.length===2)
  assert.deepEqual(f.presences,['online','online'])
})

test('a different relay owner cannot acquire presence even after an accepted poll', {skip}, async t => {
  const f=await fixture(t,{relay:true})
  f.self.ownerPeerId='other'
  const {res}=await f.post()
  res.emit('close')
  await f.until(()=>f.checks.length===1)
  assert.deepEqual(f.presences,[])
  assert.equal((await f.local()).relayAt,0)
})

test('a cached client must re-check the bound human on the next renewal', {skip}, async t => {
  const f=await fixture(t,{relay:true})
  const first=await f.post()
  first.res.emit('close')
  await f.until(()=>f.presences.length===1)
  const original=(await f.local()).relayAt
  f.self.ownerPeerId='reassigned'
  await f.tick(30000)
  const second=await f.post()
  second.res.emit('close')
  await f.until(()=>f.checks.length===2)
  assert.deepEqual(f.presences,['online'])
  assert.equal((await f.local()).relayAt,original)
})

test('deleting, disabling, repinning or exposing the binding cancels recovery and closes access', {skip}, async t => {
  for (const mode of ['deleted','disabled','changed','replaced','permissions']) await t.test(mode,async sub=>{
    let signal
    const f=await fixture(sub,{onOffline:e=>{signal=e.signal; return new Promise(resolve=>signal.addEventListener('abort',resolve))}})
    await f.tick(60000)
    assert(signal && !signal.aborted)
    if (mode==='deleted') unlinkSync(f.binding)
    if (mode==='disabled') f.write({enabled:false})
    if (mode==='changed') f.write({autoRenew:false})
    if (mode==='replaced') f.write({worker:publicIdentity(machine)})
    if (mode==='permissions') chmodSync(f.binding,0o644)
    await f.tick(5000)
    assert(signal.aborted)
    assert.equal((await (await f.post()).response).status,410)
    assert.equal(existsSync(f.socket),false)
  })
})

test('local job waits briefly for the first real poll and receives exactly one result', {skip}, async t => {
  const f=await fixture(t)
  const turn=f.local(task)
  await f.until(async()=> (await f.local()).waitingForPoll===1)
  await f.tick(4000)
  const call=await f.post()
  const {body}=await call.response
  const job=JSON.parse(await unseal(body.sealed,vm))
  assert.equal(job.prompt,task.prompt)
  const packet={op:'paymentgo.result',id:job.id,challenge:job.challenge,reply:task.expected,node:'v24.24.0',platform:'win32',pid:319}
  assert.equal((await (await f.post(packet)).response).status,200)
  assert.equal((await turn).id,job.id)
  assert.equal((await (await f.post(packet)).response).status,409)
  const s=await f.local()
  assert.equal(s.pending,0)
  assert.equal(s.completed,1)
})

test('offline waits obey queue capacity and expire without delivering a late task', {skip}, async t => {
  const f=await fixture(t)
  const jobs=Array.from({length:4},()=>f.local(task))
  await f.until(async()=> (await f.local()).waitingForPoll===4)
  assert.equal((await f.local(task)).ok,false)
  await f.tick(6000)
  for(const result of await Promise.all(jobs)) assert.equal(result.ok,false)
  const call=await f.post()
  assert.equal((await f.local()).pending,0)
  await f.tick(8000)
  assert.equal((await call.response).body.sealed,null)
})

test('the reconnect wait is subtracted from the same 15-second job budget', {skip}, async t => {
  const f=await fixture(t)
  const turn=f.local(task)
  await f.until(async()=> (await f.local()).waitingForPoll===1)
  await f.tick(5000)
  const call=await f.post()
  assert((await call.response).body.sealed)
  await f.tick(9999)
  assert.equal((await f.local()).pending,1)
  await f.tick(1)
  assert.equal((await turn).ok,false)
  const s=await f.local()
  assert.equal(s.pending,0)
  assert.equal(s.failed,1)
})
