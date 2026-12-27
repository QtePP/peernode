// Synthetic intervals and callback-only authority. This suite opens no
// report corpus, transport, process or inference provider.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { createSharedOrderRuntime, submissionDecision } from '../lib/adaptive-orders.mjs'
import { fingerprint as hash } from '../lib/organization-policy.mjs'
import { reportContractId, reduceReports } from '../lib/organization-reports.mjs'
import { openOrderDesk } from '../lib/order-desk.mjs'
import { createIdentity, publicIdentity, seal, unseal } from '../web/identity.js'

const clock = () => 1_800_000_000_000
const serverId = randomUUID(), expert = 'n_' + 'a'.repeat(43)
const contract = hash('synthetic-order-contract')
const implementation = reportContractId
const block = (patch = {}) => ({ first: 1, last: 4, passed: 2, failed: 1, skipped: 1, slowest: 3, ns: 600, ...patch })
const intervals = [
  block(),
  block({ first: 5, last: 6, passed: 0, failed: 0, skipped: 2, slowest: null, ns: null }),
  block({ first: 7, last: 8, passed: 1, failed: 1, skipped: 0, slowest: 8 }),
]
const expected = { passed: 3, failed: 2, skipped: 3, slowest: 3 }
const work = () => ({ serverId, expert, key: randomUUID(), messageId: randomUUID(), effectId: randomUUID(),
  worker: 'synthetic', orderId: 'fixture', revision: 1, text: JSON.stringify(intervals), assertCurrent: () => true })

function options(patch = {}) {
  const log = { stages: [], inputs: [], receipts: [] }
  const driver = { serverId, expert, implementation, contract, clock, timeoutMs: 2000,
    authorize({ stage }) { log.stages.push(stage); return true },
    async evaluate({ text, guard, pin }) {
      log.inputs.push(pin)
      await guard('reduce')
      const reply = JSON.stringify(reduceReports(JSON.parse(text)))
      await guard('grade')
      return { verified: true, implementation, reply }
    },
    record: event => log.receipts.push(event),
    ...patch,
  }
  return { driver, log }
}

test('a complete shared reduction has one host receipt and zero model usage', async () => {
  const { driver, log } = options()
  const runtime = createSharedOrderRuntime(driver)
  assert.equal(runtime.once, true)
  assert.deepEqual(runtime.needs, ['contract:local'])
  assert.equal(await runtime.readQuota(), null)
  const order = work()
  const output = await runtime.run(order)
  assert.equal(output.model, null)
  assert.deepEqual(output.usage, { input_tokens: 0, output_tokens: 0 })
  assert.deepEqual(JSON.parse(output.reply), expected)
  assert.deepEqual(log.stages, ['verify', 'reduce', 'grade', 'submit'])
  assert.equal(log.inputs.length, 1)
  assert.ok(Object.isFrozen(log.inputs[0]))
  assert.equal(log.receipts.length, 1)
  assert.equal(log.receipts[0].decision.mode, 'shared')
  assert.equal(log.receipts[0].decision.tokens, 0)
  assert.equal(log.receipts[0].decision.roles, 0)
  assert.ok(!JSON.stringify(log.receipts).includes(order.text))
  assert.equal(submissionDecision({ ...output }, order), null)
  assert.deepEqual(submissionDecision(output, order), log.receipts[0].decision)
  assert.equal(submissionDecision(output, order), null)
})

test('a denied verification must not read any report material', async () => {
  let reads = 0
  const { driver, log } = options({ authorize: () => false })
  const order = work()
  Object.defineProperty(order, 'text', { get() { reads++; return JSON.stringify(intervals) } })
  await assert.rejects(createSharedOrderRuntime(driver).run(order))
  assert.equal(reads, 0)
  assert.deepEqual(log.inputs, [])
  assert.deepEqual(log.receipts, [])
})

test('a callback cannot claim verification while skipping reduction or independent grading', async () => {
  for (const steps of [[], ['reduce'], ['grade'], ['grade', 'reduce'], ['reduce', 'reduce', 'grade']]) {
    const { driver, log } = options({ async evaluate({ guard }) {
      for (const stage of steps) await guard(stage)
      return { verified: true, implementation, reply: 'synthetic' }
    } })
    await assert.rejects(createSharedOrderRuntime(driver).run(work()))
    assert.deepEqual(log.receipts, [])
  }
})

test('a swallowed authorization failure cannot be reported as a successful reduction', async () => {
  const { driver, log } = options({ authorize: ({ stage }) => stage !== 'grade',
    async evaluate({ guard }) {
      await guard('reduce')
      await guard('grade').catch(() => {})
      return { verified: true, implementation, reply: 'synthetic' }
    } })
  await assert.rejects(createSharedOrderRuntime(driver).run(work()))
  assert.deepEqual(log.receipts, [])
})

test('count failures, ignore skipped timings and prefer the earlier executed test on an exact tie', () => {
  assert.deepEqual(reduceReports(intervals), expected)
  assert.deepEqual(reduceReports([block({ first: 1, last: 2, passed: 0, failed: 0, skipped: 2,
    slowest: null, ns: null })]), { passed: 0, failed: 0, skipped: 2, slowest: null })
  const revised = structuredClone(intervals)
  revised[2].ns++
  assert.deepEqual(reduceReports(revised), { ...expected, slowest: 8 })
  assert.deepEqual(reduceReports([block({ passed: 0, failed: 4, skipped: 0 })]),
    { passed: 0, failed: 4, skipped: 0, slowest: 3 })
})

test('incomplete, overlapping, repeated and structurally invalid sections are rejected', () => {
  for (const invalid of [null, [], new Array(2), Array(257).fill(block()),
    [intervals[0], intervals[2]], [intervals[0], intervals[0]], [intervals[2], intervals[0]],
    [{ ...block(), unused: 'extra' }], [block({ last: 1e7 })], [block({ first: 0 })],
    [block({ passed: -1, failed: 4 })], [block({ skipped: null })], [block({ passed: 2.5 })],
    [block({ failed: '1' })], [block({ passed: 3 })], [block({ ns: 0 })], [block({ ns: null })],
    [block({ ns: 1.2 })], [block({ ns: Number.MAX_SAFE_INTEGER + 1 })],
    [block({ slowest: 0 })], [block({ slowest: 5 })], [block({ slowest: null })],
    [block({ passed: 0, failed: 0, skipped: 4 })],
  ]) assert.throws(() => reduceReports(invalid), /REPORT_/)
})

test('the verifier, evaluator, audit sink and a bounded timeout are mandatory host settings', async () => {
  const { driver, log } = options()
  for (const patch of [{ expert: 'unverified' }, { contract: null }, { implementation: 'foreign' },
    { timeoutMs: 0 }, { timeoutMs: 120001 }, { authorize: null }, { evaluate: true }, { record: 1 }]) {
    assert.throws(() => createSharedOrderRuntime({ ...driver, ...patch }), { code: 'invalid_shared_runtime' })
  }
  const runtime = createSharedOrderRuntime(driver)
  for (const patch of [{ expert: 'other' }, { serverId: randomUUID() }, { revision: 0 },
    { effectId: null }, { key: '' }, { worker: null }, { messageId: '' }, { assertCurrent: false },
    { assertCurrent: () => false }, { signal: AbortSignal.abort() }]) {
    await assert.rejects(runtime.run({ ...work(), ...patch }))
  }
  assert.deepEqual(log.inputs, [])
  assert.deepEqual(log.receipts, [])
})

test('a concurrent or repeated stage call poisons the attempt, even if its error was swallowed', async () => {
  const { driver, log } = options({ async evaluate({ guard }) {
    await Promise.allSettled([guard('reduce'), guard('grade')])
    await guard('grade').catch(() => {})
    return { verified: true, implementation, reply: 'synthetic' }
  } })
  await assert.rejects(createSharedOrderRuntime(driver).run(work()))
  assert.equal(log.receipts.length, 0)
})

test('only a matching verified method and route can produce a receipt', async () => {
  const choice = { route: 'shared', grantsExecution: false, version: hash('synthetic policy'), cases: [hash('fixture')] }
  for (const edit of [{ verified: false }, { implementation: hash('different implementation') },
    { reply: '' }, { reply: 'a'.repeat(1601) }, { choice: { ...choice, route: 'solo' } },
    { choice: { ...choice, grantsExecution: true } }, { choice: { ...choice, cases: ['unverified'] } },
    { choice: { ...choice, version: 'stale' } }]) {
    const { driver, log } = options({ async evaluate({ guard }) {
      await guard('reduce')
      await guard('grade')
      return { verified: true, implementation, reply: 'fixture', ...edit }
    } })
    await assert.rejects(createSharedOrderRuntime(driver).run(work()))
    assert.equal(log.receipts.length, 0)
  }
})

test('every authorization is required and stale order authority after a check cannot be reused', async () => {
  for (const denied of ['verify', 'reduce', 'grade', 'submit']) {
    let live = true
    const { driver, log } = options({ async authorize({ stage }) {
      if (stage === denied) live = false
      return true
    } })
    await assert.rejects(createSharedOrderRuntime(driver).run({ ...work(), assertCurrent: () => live }))
    assert.equal(live, false)
    assert.equal(log.receipts.length, 0)
  }
})

// Real order ledger and sealed inputs, with an in-memory identity and fake
// inbox. Invoked adapters cannot access a real order or send a reply.
async function deskCase(t, patch = {}) {
  const identity = await createIdentity()
  const id = randomUUID(), mail = { type: 'ORDER', action: 'create', orderId: 'case', text: JSON.stringify(intervals) }
  const sealed = await seal(JSON.stringify(mail), [publicIdentity(identity)])
  const fake = { id, mode: 'private', orderRequest: true, channel: 'fixture', to: [identity.id],
    from: 'synthetic-sender', sealed }
  const client = { id: identity.id, info: { serverId }, read: m => unseal(m.sealed, identity),
    call(cmd) {
      assert.equal(cmd.id, id)
      if (cmd.op === 'message') return { message: fake }
      assert.equal(cmd.op, 'ack')
      return { id, ackedAt: clock() }
    } }
  const desk = openOrderDesk({ client, identity, directory: ':memory:', clock,
    allow: ['synthetic-sender'], limits: { 'contract:local': 1 } })
  t.after(() => desk.close())
  const { order } = await desk.intake(id)
  const { driver, log } = options({ ...patch, expert: identity.id })
  const runtime = createSharedOrderRuntime(driver)
  const run = () => desk.execute({ worker: 'fixture', key: order.key, runtime })
  return { desk, order, run, log, id }
}

test('the sealed result stays in independent review and the desk never repeats a rejected revision', async t => {
  const { desk, run, log, id } = await deskCase(t)
  const result = await run()
  assert.equal(result.status, 'review')
  assert.equal(result.model, null)
  assert.deepEqual(result.usage, { input_tokens: 0, output_tokens: 0 })
  assert.equal(log.receipts.length, 1)
  assert.throws(() => desk.accept({ ...result.order, reviewer: 'fixture' }), { status: 409 })
  assert.equal(desk.return({ ...result.order, reviewer: 'other' }).state, 'blocked')
  assert.equal((await desk.intake(id)).duplicate, true)
  assert.equal((await run()).status, 'blocked')
  assert.equal(log.inputs.length, 1)
  assert.equal(desk.resources()['contract:local'].used, 0)
})

test('an unconfirmed local evaluation blocks the order and releases its only resource without a replay', async t => {
  let calls = 0
  const { desk, order, run, log, id } = await deskCase(t, { async evaluate({ guard }) {
    await guard('reduce')
    calls++
    throw Error('synthetic failure')
  } })
  await assert.rejects(run(), { code: 'contract_stopped' })
  assert.equal((await desk.intake(id)).duplicate, true)
  assert.equal((await run()).status, 'blocked')
  assert.equal(calls, 1)
  assert.equal(log.receipts.length, 0)
  assert.deepEqual(desk.events(order.key).map(e => e.action), ['create', 'claim', 'intent', 'uncertain'])
  assert.equal(desk.resources()['contract:local'].used, 0)
})

test('timeout fences late completion and cannot leak capacity or produce a second result', async t => {
  const started = Promise.withResolvers(), pending = Promise.withResolvers()
  let calls = 0
  const { desk, run, log } = await deskCase(t, { timeoutMs: 20, async evaluate({ guard, signal }) {
    await guard('reduce')
    calls++
    started.resolve(signal)
    await pending.promise
    await guard('grade')
    return { verified: true, implementation, reply: 'late fixture' }
  } })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const rejected = assert.rejects(run(), { code: 'contract_stopped' })
  const signal = await started.promise
  assert.equal(desk.resources()['contract:local'].used, 1)
  t.mock.timers.tick(20)
  await rejected
  assert.equal(signal.aborted, true)
  pending.resolve()
  assert.equal((await run()).status, 'blocked')
  assert.equal(calls, 1)
  assert.equal(log.receipts.length, 0)
  assert.equal(desk.resources()['contract:local'].used, 0)
})

test('the host checks complete source identity and length before reading or reducing a well-formed prefix', async () => {
  // A contiguous prefix is a valid smaller report on its own. Its last
  // ordinal does not authenticate the size or the origin of the real task.
  const approved = work()
  const expectedDigest = hash(approved.text)
  let reductions = 0
  const { driver, log } = options({
    authorize: ({ pin }) => pin.messageId === approved.messageId && pin.effectId === approved.effectId,
    async evaluate({ text, guard }) {
      const rows = JSON.parse(text)
      if (hash(text) !== expectedDigest || rows.at(-1).last !== intervals.at(-1).last) throw Error('changed source')
      await guard('reduce')
      reductions++
      const reply = JSON.stringify(reduceReports(rows))
      await guard('grade')
      return { reply, verified: true, implementation }
    },
  })
  const runtime = createSharedOrderRuntime(driver)
  let reads = 0
  const unrelated = { ...approved, messageId: randomUUID(), get text() { reads++; return approved.text } }
  await assert.rejects(runtime.run(unrelated))
  assert.equal(reads, 0)
  await assert.rejects(runtime.run({ ...approved, text: JSON.stringify(intervals.slice(0, 2)) }))
  assert.equal(reductions, 0)
  assert.deepEqual(log.receipts, [])
})
