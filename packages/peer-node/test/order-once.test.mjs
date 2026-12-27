import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { before } from 'node:test'
import { openOrderDesk } from '../lib/order-desk.mjs'
import { createIdentity, publicIdentity, seal, unseal } from '../web/identity.js'

// In-memory identities and a synthetic mailbox. Two real desks can contend
// for the same private SQLite file. No provider, network, or relay process.
const resource = 'inference:fixture'
const needs = [resource]
const worker = 'maker'
const once = (run) => ({ once: true, needs, readQuota: () => null, run })
const reply = 'private result ' + randomUUID()
const plain = 'private request ' + randomUUID()
let identity
before(async () => { identity = await createIdentity() })

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'order-once-'))
  const desks = new Set(), messages = new Map(), revoked = new Set()
  const serverId = randomUUID(), owner = identity.id
  let now = 1_800_000_000_000
  const client = {
    id: owner, info: { serverId },
    read: m => unseal(m.sealed, identity),
    call({ op, id }) {
      assert.ok(messages.has(id))
      if (op === 'message') return { message: messages.get(id) }
      assert.equal(op, 'ack')
      return { id, ackedAt: now }
    },
  }
  function open() {
    const desk = openOrderDesk({ directory, client, identity, clock: () => now, leaseMs: 120000,
      allow: ['alice', 'bob'], authorize: from => !revoked.has(from), limits: { [resource]: 1 } })
    desks.add(desk)
    return desk
  }
  function close(desk) {
    if (desks.delete(desk)) desk.close()
  }
  const desk = open()
  const db = new DatabaseSync(join(directory, 'orders.sqlite'))
  t.after(() => {
    for (const current of desks) close(current)
    db.close()
    rmSync(directory, { force: true, recursive: true })
  })
  async function offer(change = {}, from = 'alice', current = desk) {
    const id = randomUUID()
    const raw = JSON.stringify({ type: 'ORDER', action: 'create', orderId: 'same', text: plain, ...change })
    messages.set(id, { id, from, channel: 'fixture', mode: 'private', orderRequest: true, to: [owner],
      sealed: await seal(raw, [publicIdentity(identity)]) })
    return { ...(await current.intake(id)), id }
  }
  function effect(key, revision = 1) {
    return db.prepare('SELECT * FROM order_effects WHERE key=? AND revision=?').get(key, revision)
  }
  const status = key => db.prepare('SELECT * FROM orders WHERE key=?').get(key)
  return { desk, db, open, close, offer, owner, serverId, revoked, effect, status,
    advance(ms) { now += ms } }
}

test('trusted once payload uses the actual claim, with one sealed submission and independent review', async t => {
  const f = await fixture(t)
  const { order, id } = await f.offer()
  const { desk } = f
  const idle = desk.resources()
  let effectId
  const runtime = once(input => {
    const intent = f.effect(order.key)
    assert.equal(intent.step, 'runtime:once:v1')
    assert.equal(intent.state, 'pending')
    assert.equal(intent.attempt, 1)
    effectId = intent.id
    assert.equal(input.effectId, effectId)
    assert.equal(input.key, order.key) // no key supplied to execute
    assert.equal(input.worker, worker)
    assert.equal(input.expert, f.owner)
    assert.equal(input.serverId, f.serverId)
    assert.equal(input.orderId, order.orderId)
    assert.equal(input.revision, 1)
    assert.equal(input.messageId, id)
    assert.equal(input.text, plain)
    assert.equal(input.assertCurrent(), true)
    assert.equal(desk.resources()[resource].used, 1)
    assert.ok(!('leaseId' in input) && !('tools' in input) && !('identity' in input))
    return { reply, model: 'fixture', usage: { output_tokens: 7 } }
  })
  const result = await desk.execute({ worker, runtime })
  assert.equal(result.status, 'review')
  assert.equal(result.model, 'fixture')
  assert.equal(result.usage.output_tokens, 7)
  assert.deepEqual(desk.resources(), idle)
  assert.equal(f.effect(order.key).state, 'applied')
  const saved = f.status(order.key)
  assert.equal(saved.author, worker)
  assert.ok(saved.result && !saved.result.includes(reply))
  assert.equal(saved.reviewId, result.order.reviewId)
  assert.deepEqual(desk.events(order.key).map(e => e.action), ['create', 'claim', 'intent', 'applied', 'submit'])
  const projection = JSON.stringify(desk.snapshot())
  for (const value of [effectId, plain, reply, saved.reviewId]) assert.ok(!projection.includes(value))
  assert.equal((await desk.inspect(order.key)).reply, reply)
  assert.throws(() => desk.accept({ ...result.order, reviewer: worker }), { status: 409 })
  await assert.rejects(desk.deliver(order.key), { status: 409 })
  assert.equal(desk.accept({ ...result.order, reviewer: 'independent' }).state, 'ready')
})

test('neither untrusted fields nor text change the ordinary payload or failure behavior', async t => {
  const f = await fixture(t)
  for (const extra of [{ once: true }, { tools: ['run'] }, { effectId: 'forged' }, { worker: 'fake' }]) {
    await assert.rejects(f.offer(extra), /不支持的字段/)
  }
  const text = JSON.stringify({ once: true, tools: ['run'], key: 'fake' })
  const { order: { key } } = await f.offer({ text })
  const runtime = { ...once(payload => {
    assert.equal(payload.text, text)
    for (const name of ['once', 'effectId', 'worker', 'expert', 'serverId', 'key', 'tools']) {
      assert.ok(!Object.hasOwn(payload, name))
    }
    throw Error('ordinary failure')
  }), once: 'true' }
  await assert.rejects(f.desk.execute({ key, worker, runtime }), /ordinary failure/)
  assert.equal(f.status(key).state, 'queued')
  assert.equal(f.effect(key), undefined)
  const result = await f.desk.execute({ key, worker, runtime: { ...runtime, run: () => ({ reply }) } })
  assert.equal(f.desk.return({ ...result.order, reviewer: 'checker' }).state, 'queued')
  assert.equal(f.effect(key), undefined)
})

test('redelivery and concurrent hosts cannot repeat a running, submitted or rejected revision', async t => {
  const f = await fixture(t)
  const other = f.open()
  const { order: { key }, id } = await f.offer()
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  let calls = 0
  const runtime = once(() => { calls++; started.resolve(); return finish.promise })
  const running = f.desk.execute({ key, worker, runtime })
  await started.promise
  try {
    assert.equal((await other.intake(id)).duplicate, true)
    assert.equal((await f.offer({}, 'alice', other)).duplicate, true)
    assert.equal((await other.execute({ key, worker: 'contender', runtime })).status, 'idle')
    await assert.rejects(f.offer({ action: 'revise', revision: 1 }), { status: 409 })
  } finally { finish.resolve({ reply }) }
  const result = await running
  assert.equal((await other.execute({ key, worker, runtime })).status, 'idle')
  const review = { ...result.order, reviewer: 'checker' }
  assert.equal(other.return(review).state, 'blocked')
  assert.equal((await f.desk.inspect(key)).reply, reply)
  assert.throws(() => f.desk.accept(review), { status: 409 })
  f.close(other)
  const restarted = f.open()
  for (const mode of [true, false]) {
    const blocked = await restarted.execute({ key, worker, runtime: { ...runtime, once: mode,
      readQuota: () => assert.fail('blocked order should stop before provider access') } })
    assert.equal(blocked.status, 'blocked')
    assert.equal(blocked.order.key, key)
  }
  assert.equal(restarted.claim({ key, worker, needs }), null)
  assert.equal(calls, 1)
  assert.equal(f.effect(key).state, 'applied')
  const fresh = await f.offer({ action: 'revise', revision: 1, text: 'second scope' })
  assert.equal(fresh.order.revision, 2)
  assert.equal(fresh.order.key, key)
  const second = await restarted.execute({ key, worker, runtime: once(input => {
    calls++
    assert.equal(input.revision, 2)
    assert.equal(input.text, 'second scope')
    assert.notEqual(input.effectId, f.effect(key).id)
    return { reply: 'second answer' }
  }) })
  assert.notEqual(second.order.reviewId, review.reviewId)
  assert.equal(second.status, 'review')
  assert.equal(calls, 2)
  assert.equal(f.effect(key, 2).state, 'applied')
  assert.throws(() => restarted.accept(review), { status: 409 })
})

test('a committed external tool still fences amendments even after an opted-in turn', async t => {
  const f = await fixture(t)
  const { order } = await f.offer()
  const claim = f.desk.claim({ key: order.key, worker, needs })
  await assert.rejects(f.desk.effect(claim, 'runtime:once:v1', () => assert.fail('reserved step')))
  await f.desk.effect(claim, 'external-tool', () => true)
  f.desk.release(claim)
  const result = await f.desk.execute({ key: order.key, worker, runtime: once(() => ({ reply })) })
  f.desk.return({ ...result.order, reviewer: 'checker' })
  await assert.rejects(f.offer({ action: 'revise', revision: 1, text: 'other' }), { status: 409 })
  assert.equal(f.status(order.key).state, 'blocked')
})

test('a confirmed absent attempt is the only retry path and keeps the same business effect ID', async t => {
  const f = await fixture(t)
  const { order } = await f.offer()
  const key = order.key
  let first, count = 0
  await assert.rejects(f.desk.execute({ key, worker, runtime: once(({ effectId }) => {
    count++
    first = effectId
    throw Error('transport lost')
  }) }), /transport lost/)
  assert.equal(f.effect(key).state, 'pending')
  assert.equal(f.status(key).state, 'blocked')
  assert.equal(f.desk.resources()[resource].used, 0)
  f.close(f.desk)
  const second = f.open()
  assert.equal((await second.execute({ key, worker, runtime: once(() => assert.fail('duplicate')) })).status, 'blocked')
  await assert.rejects(second.reconcile(order, () => 'unknown'), { status: 409 })
  assert.equal((await second.reconcile(order, (id, step) => {
    assert.equal(id, first)
    assert.equal(step, 'runtime:once:v1')
    return 'absent'
  })).state, 'queued')
  const retry = await second.execute({ key, worker, runtime: once(({ effectId }) => {
    count++
    assert.equal(effectId, first)
    return { reply }
  }) })
  assert.equal(retry.status, 'review')
  assert.equal(count, 2)
  assert.equal(f.effect(key).attempt, 2)
})

test('confirmed execution without a valid sealed result requires manual review or a new revision', async t => {
  const f = await fixture(t)
  const { order } = await f.offer()
  const key = order.key
  await assert.rejects(f.desk.execute({ worker, key, runtime: once(() => ({ reply: '' })) }))
  assert.equal((await f.desk.reconcile(order, () => 'applied')).state, 'blocked')
  assert.equal(f.effect(key).state, 'applied')
  await assert.rejects(f.desk.inspect(key), { status: 409 })
  assert.equal(f.desk.claim({ key, worker, needs }), null)
  assert.equal((await f.offer({ action: 'revise', revision: 1, text: 'changed' })).order.revision, 2)
})

test('an injected storage failure rolls back the applied marker, sealed result and review together', async t => {
  const f = await fixture(t)
  const { order: { key } } = await f.offer()
  f.db.exec(`CREATE TRIGGER fail_result BEFORE UPDATE OF result ON orders
    WHEN NEW.result IS NOT NULL BEGIN SELECT RAISE(ABORT, 'fixture storage failure'); END`)
  await assert.rejects(f.desk.execute({ key, worker, runtime: once(() => ({ reply })) }), /fixture storage failure/)
  assert.equal(f.effect(key).state, 'pending')
  assert.equal(f.status(key).state, 'blocked')
  assert.equal(f.status(key).result, null)
  assert.equal(f.status(key).author, null)
  assert.equal(f.status(key).reviewId, null)
  assert.equal(f.desk.resources()[resource].used, 0)
  assert.deepEqual(f.desk.events(key).map(e => e.action), ['create', 'claim', 'intent', 'uncertain'])
})

test('only the exact pending execution ID, revision and step can commit', async t => {
  const f = await fixture(t)
  for (const change of ["id='other'", 'revision=revision+1', "step='another-tool'", "state='absent'"]) {
    const { order: { key } } = await f.offer({ orderId: randomUUID() })
    await assert.rejects(f.desk.execute({ key, worker, runtime: once(() => {
      f.db.prepare('UPDATE order_effects SET ' + change + ' WHERE key=?').run(key)
      return { reply }
    }) }), { status: 409 })
    assert.equal(f.status(key).state, 'blocked')
    assert.equal(f.status(key).result, null)
    assert.equal(f.desk.resources()[resource].used, 0)
    assert.ok(!f.desk.events(key).some(x => x.action === 'submit'))
  }
})

test('an abort or authority loss during a turn never releases the same revision to another worker', async t => {
  const f = await fixture(t)
  for (const kind of ['abort', 'revoke']) {
    const { order: { key } } = await f.offer({ orderId: kind })
    const controller = new AbortController()
    const runtime = once(() => {
      if (kind === 'abort') controller.abort()
      else f.revoked.add('alice')
      return { reply }
    })
    await assert.rejects(f.desk.execute({ key, worker, runtime, signal: controller.signal }),
      kind === 'abort' ? { name: 'AbortError' } : { status: 403 })
    f.revoked.clear()
    assert.equal(f.effect(key).state, 'pending')
    assert.equal(f.status(key).state, 'blocked')
    assert.equal(f.desk.resources()[resource].used, 0)
    assert.equal(f.desk.claim({ key, worker: 'replacement', needs }), null)
  }
})

test('an expired execution is durably blocked even when the stale callback returns first', async t => {
  const f = await fixture(t)
  const { order: { key } } = await f.offer()
  const runtime = once(() => { f.advance(120000); return { reply } })
  await assert.rejects(f.desk.execute({ key, worker, runtime }), { status: 409 })
  assert.equal(f.status(key).state, 'blocked')
  assert.equal(f.effect(key).state, 'pending')
  assert.equal(f.status(key).result, null)
})

test('an interrupted process leaves its intent across reopen and a stale callback cannot take successor capacity', async t => {
  const f = await fixture(t)
  const { order: { key } } = await f.offer()
  const other = (await f.offer({}, 'bob')).order
  assert.notEqual(other.key, key)
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  const runtime = once(() => { started.resolve(); return finish.promise })
  const pending = f.desk.execute({ key, worker, runtime })
  await started.promise
  const restarted = f.open()
  let next
  try {
    assert.equal((await restarted.execute({ key: other.key, worker, runtime })).status, 'limited')
    assert.equal(f.effect(other.key), undefined)
    f.advance(120000)
    const held = await restarted.execute({ key, worker, runtime: once(() => assert.fail('stale execution')) })
    assert.equal(held.status, 'blocked')
    assert.equal(f.effect(key).state, 'pending')
    next = restarted.claim({ key: other.key, worker, needs })
    assert.ok(next)
  } finally {
    finish.resolve({ reply })
    await assert.rejects(pending, { status: 409 })
  }
  assert.equal(restarted.resources()[resource].used, 1)
  assert.equal(f.status(key).result, null)
  restarted.release(next)
  assert.equal(restarted.resources()[resource].used, 0)
})

test('a late absent lookup cannot clear the next pending attempt on the same business effect', async t => {
  const f = await fixture(t)
  const { order } = await f.offer()
  const key = order.key
  const other = f.open()
  const runtime = once(() => { throw Error('unconfirmed execution') })
  await assert.rejects(f.desk.execute({ key, worker, runtime }), /unconfirmed execution/)
  await assert.rejects(f.desk.reconcile(order, async id => {
    await other.reconcile(order, () => 'absent')
    await assert.rejects(other.execute({ key, worker, runtime }), /unconfirmed execution/)
    assert.equal(f.effect(key).id, id)
    return 'absent'
  }), { status: 409 })
  assert.equal(f.effect(key).attempt, 2)
  assert.equal(f.effect(key).state, 'pending')
  assert.equal(f.status(key).state, 'blocked')
})

test('disappearing capacity fences completion even before the heartbeat would renew it', async t => {
  const f = await fixture(t)
  const { order: { key } } = await f.offer()
  const runtime = once(() => {
    f.db.prepare('DELETE FROM order_resource_holds WHERE leaseId=?').run(f.status(key).leaseId)
    return { reply }
  })
  await assert.rejects(f.desk.execute({ key, worker, runtime }), { status: 409 })
  assert.equal(f.status(key).state, 'blocked')
  assert.equal(f.effect(key).state, 'pending')
  assert.equal(f.status(key).result, null)
})

test('equal customer references have separate effect IDs and do not share a manual hold', async t => {
  const f = await fixture(t)
  const alice = (await f.offer()).order
  const bob = (await f.offer({}, 'bob')).order
  const seen = []
  const runtime = once(ctx => {
    seen.push(ctx.effectId)
    if (ctx.key === alice.key) throw Error('lost callback')
    assert.equal(ctx.key, bob.key)
    return { reply }
  })
  await assert.rejects(f.desk.execute({ worker, key: alice.key, runtime }), /lost callback/)
  assert.equal((await f.desk.execute({ worker, runtime })).status, 'review')
  assert.notEqual(seen[0], seen[1])
  assert.equal(f.status(alice.key).state, 'blocked')
  assert.equal(f.status(bob.key).state, 'review')
})
