import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { setImmediate as next } from 'node:timers/promises'
import { before, test } from 'node:test'
import { createIdentity, publicIdentity, signRequest, unseal, validateSealed } from '../web/identity.js'
import { createPaymentGoWorker } from './paymentgo-worker.mjs'

const audience = 'test-relay/paymentgo-worker/v1'
const poll = { op: 'paymentgo.poll' }
const task = { id: 'PG-251', title: '测试', next: '确认原型', stage: 'design', health: 'attention' }
const doc = { schema: 'peernode.paymentgo-input/1', runtime: 'paymentgo', synthetic: true,
  revision: 1, updatedAt: 1, items: [task] }
const expected = (prompt, input) => prompt + ' ' + input.revision
let vm, other
before(async () => { [vm, other] = await Promise.all([createIdentity(), createIdentity()]) })

// No ports, credentials, user configurations or installed relay are used.
function fixture(t, options = {}) {
  let at = 1700000000000
  const clock = () => at
  const queue = createPaymentGoWorker({
    worker: publicIdentity(vm), serverId: audience, readInput: () => doc, expectedReply: expected, clock, ...options,
  })
  t.after(queue.close)
  function request(signed, extra = {}) {
    const req = Object.assign(Readable.from([Buffer.from(signed)]), {
      url: '/v1/runtime/paymentgo', method: 'POST', headers: { 'content-type': 'application/jose' }, ...extra,
    })
    const res = new EventEmitter()
    const result = new Promise(resolve => {
      res.writeHead = (status, headers) => {
        res.status = status
        assert.equal(headers['Cache-Control'], 'private, no-store')
        assert.equal(headers['Access-Control-Allow-Origin'], undefined)
      }
      res.end = body => {
        res.writableEnded = true
        resolve({ status: res.status, body: JSON.parse(body) })
      }
    })
    const done = queue.serve(req, res)
    return { result, res, done }
  }
  async function post(body) { return request(await signRequest(vm, audience, body, at)).result }
  async function waiting(signed) {
    const call = request(signed ?? await signRequest(vm, audience, poll, at))
    // Confirm the poll has authenticated before exercising an overlapping request.
    for (let i = 0; i < 10000 && !call.res.listenerCount('close'); i++) await next()
    assert.equal(call.res.listenerCount('close'), 1)
    assert.equal(queue.status().online, true)
    return call
  }
  return { queue, request, post, clock, waiting, advance: ms => { at += ms } }
}

async function decrypt(response) {
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.deepEqual(Object.keys(response.body).sort(), ['ok', 'sealed'])
  assert.equal(validateSealed(response.body.sealed, [vm.id]), true)
  return JSON.parse(await unseal(response.body.sealed, vm))
}

function report({ id, challenge, prompt, input }) {
  return { op: 'paymentgo.result', id, challenge, reply: expected(prompt, input), node: 'v24.24.0', platform: 'win32', pid: 42 }
}

test('only the approved public identity may sign for the dedicated audience', async t => {
  const { queue, request, post, clock } = fixture(t)
  for (const signed of [
    'invalid', await signRequest(other, audience, poll, clock()),
    await signRequest(vm, 'test-relay', poll, clock()),
    await signRequest(vm, audience, poll, clock() - 60001),
    await signRequest(vm, audience, poll, clock() + 60001),
    await signRequest(other, audience, { op: 'join', identity: publicIdentity(other) }, clock()),
  ]) assert.equal((await request(signed).result).status, 401)
  for (const body of [{ op: 'peers' }, { ...poll, session: 'other' }, { op: 'send' }, { op: 'join', identity: publicIdentity(vm) }]) {
    const response = await post(body)
    assert.equal(response.status, 400)
    assert.deepEqual(response.body, { ok: false, error: 'request_rejected' })
  }
  assert.deepEqual(queue.status(), { online: false, pending: 0, completed: 0, failed: 0, lastPollAt: 0 })
  assert.throws(() => createPaymentGoWorker({ worker: vm, serverId: audience, readInput: () => doc, expectedReply: expected }))
  assert.throws(() => createPaymentGoWorker({ worker: publicIdentity(vm), serverId: 'test-relay', readInput: () => doc, expectedReply: expected }))
})

test('only this POST endpoint accepts a compact application/jose request of at most 16 KiB', async t => {
  const { request, queue } = fixture(t)
  for (const url of ['/v1', '/mcp', '/v1/runtime/paymentgo?q=x', '/v1/runtime/paymentgo/']) {
    assert.equal((await request('', { url }).result).status, 404)
  }
  assert.equal((await request('', {method:'GET'}).result).status, 405)
  assert.equal((await request('', {headers:{'content-type':'application/json'}}).result).status, 415)
  assert.equal((await request('x'.repeat(16385)).result).status, 413)
  assert.equal((await request('', {headers:{'content-type':'application/jose','content-length':17000}}).result).status, 413)
  assert.equal(queue.status().online, false)
})

test('only a validated new poll can renew the machine lease', async t => {
  const observed=[]
  const { request, waiting, clock }=fixture(t,{onPoll:time=>observed.push(time)})
  const otherPoll=await signRequest(other,audience,poll,clock())
  assert.equal((await request(otherPoll).result).status,401)
  assert.equal(observed.length,0)
  const ticket=await signRequest(vm,audience,poll,clock())
  const held=await waiting(ticket)
  await next()
  assert.deepEqual(observed,[clock()])
  assert.equal((await request(ticket).result).status,409)
  assert.equal(observed.length,1)
  held.res.emit('close')
  await held.done
})

test('poll, encrypted assignment and verified result bind a frozen revision to exactly one worker', async t => {
  const input = structuredClone(doc)
  const worker = publicIdentity(vm)
  const { queue, waiting, request, clock } = fixture(t, {worker, readInput: () => input})
  worker.id = other.id
  await assert.rejects(queue.run('看板'), /offline/)
  const call = await waiting()
  const job = queue.run('查询需求 PG-251')
  input.revision = 99
  const response = await call.result
  await assert.rejects(unseal(response.body.sealed, other))
  const assignment = await decrypt(response)
  assert.deepEqual(assignment.input, doc)
  assert.notEqual(assignment.id, assignment.challenge)
  const packet = report(assignment)
  const signed = await signRequest(vm, audience, packet, clock())
  assert.deepEqual(await request(signed).result, {status:200,body:{ok:true}})
  assert.equal((await request(signed).result).status, 409)
  assert.equal((await request(await signRequest(vm,audience,packet,clock())).result).status, 409)
  const { op, ...reported } = packet
  assert.deepEqual(await job, {...reported, revision: 1, workerId:vm.id})
  assert.deepEqual(queue.status(), { online: true, pending: 0, completed: 1, failed: 0, lastPollAt: clock() })
})

test('disallowed prompts and extra fields in the local source never reach the VM', async t => {
  let input = doc, reads = 0
  const { queue, waiting, post } = fixture(t, {
    readInput: () => { reads++; return input },
    expectedReply(prompt) { if (prompt.endsWith('999')) throw Error('unknown'); return 'ok' },
  })
  const call = await waiting()
  for (const text of [null, 42, '帮助\n', '查看看板', '查询需求 PG-001', '查询需求 PG-251 附加',
    '任意正文', '读取演练\n写入演练', '写入演练', '查询账号', '看板\u0000']) {
    await assert.rejects(queue.run(text), /Unsupported/)
  }
  assert.equal(reads, 0)
  for (input of [{...doc, synthetic:false}, {...doc, notes:'secret'}, {...doc, items:[task,task]},
    {...doc, items:[{...task,owner:'m'}]}, {...doc,items:[{...task,next:'\n'}]}, {...doc,revision:0}]) {
    await assert.rejects(queue.run('汇报进度'), /Invalid PaymentGo task input/)
  }
  input = doc
  await assert.rejects(queue.run('查询需求 PG-999'), /unknown/)
  assert.equal((await post(poll)).status, 409)
  queue.close()
  assert.equal((await call.result).status, 503)
  await assert.rejects(queue.run('帮助'), /offline/)
  assert.equal((await post(poll)).status, 503)
})

test('bad metadata or another challenge cannot finish a task; unexpected stdout fails closed', async t => {
  const {queue, waiting, post} = fixture(t)
  const call = await waiting()
  const run = queue.run('看板')
  const assignment = await decrypt(await call.result)
  const packet = report(assignment)
  for (const fields of [{pid:0},{node:'garbage'},{platform:'linux'},{platform:'win32',user:'other'},
    {challenge:''},{reply:null},{pid:1.3}]) {
    assert.equal((await post({...packet,...fields})).status, 400)
  }
  for (const fields of [{challenge:randomUUID()},{id:randomUUID()}]) {
    assert.equal((await post({...packet,...fields})).status, 409)
  }
  assert.equal(queue.status().pending, 1)
  const failed = assert.rejects(run, /mismatch/)
  assert.equal((await post({...packet,reply:'different'})).status, 422)
  await failed
  assert.equal(queue.status().failed, 1)
  assert.equal(queue.status().completed, 0)
})

test('sequential delivery, bounded queue, nonce rejection, deadline and lease expiration', async t => {
  const {queue, waiting, post, request, advance, clock} = fixture(t)
  const call = await waiting()
  const prompts = ['帮助','汇报进度','我的待办','查询最近流水线 PG-252']
  const runs = prompts.map(p => queue.run(p))
  const settled = Promise.allSettled(runs)
  await assert.rejects(queue.run('读取演练'), /busy/)
  const first = await decrypt(await call.result)
  assert.equal(first.prompt, prompts[0])
  const signed = await signRequest(vm, audience, poll, clock())
  const second = await waiting(signed)
  assert.equal((await request(signed).result).status, 409)
  assert.equal((await post(report(first))).status, 200)
  const secondJob = await decrypt(await second.result)
  assert.equal(secondJob.prompt, prompts[1])
  advance(15001)
  assert.equal(queue.status().pending, 0)
  assert.equal((await post(report(secondJob))).status, 409)
  assert.deepEqual((await settled).map(outcome => outcome.status), ['fulfilled','rejected','rejected','rejected'])
  advance(165000)
  assert.equal(queue.status().online, false)
  await assert.rejects(queue.run('看板'), /offline/)
})

test('aborted polls release their slot; closing the queue rejects work and ends a held poll', async t => {
  const {queue, waiting, post} = fixture(t)
  const abandoned = await waiting()
  abandoned.res.destroyed = true
  abandoned.res.emit('close')
  await abandoned.done
  const second = await waiting()
  const job = queue.run('读取演练')
  await decrypt(await second.result)
  const held = await waiting()
  const rejected = assert.rejects(job, /closed/)
  queue.close()
  queue.close()
  await rejected
  assert.equal((await held.result).status, 503)
  assert.equal((await post(poll)).status, 503)
  assert.equal(queue.status().online, false)
})

test('an idle worker gets an empty signed-in poll, never a synthetic task', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {waiting} = fixture(t)
  const call = await waiting()
  t.mock.timers.tick(8000)
  assert.deepEqual(await call.result,{status:200,body:{ok:true,sealed:null}})
})
