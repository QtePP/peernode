// Policy and transaction coverage only. All orders, activations, approvals,
// evidence, flow statistics and assessments are synthetic. No corpus, model,
// mailbox, live agent or provider configuration is used by this suite.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openOrganizationProgram, orderActivity } from '../lib/organization-program.mjs'
import { fingerprint, initialPolicy } from '../lib/organization-policy.mjs'

const root = fingerprint(initialPolicy)
const contract = fingerprint('synthetic contract')
const scope = fingerprint('synthetic scope')
const serverId = randomUUID()
const expert = 'n_' + 'a'.repeat(43)
const model = 'synthetic-local', provider = 'synthetic-provider'
const digest = fingerprint(model)
const clock = () => 1_800_000_000_000
const sentinel = 'synthetic-not-a-lesson-' + randomUUID()
const item = (id, module, dependsOn = []) => ({ id, module, dependsOn, requires: ['classify'], tools: ['read'] })
const task = (items = [item('a', 'left')]) => ({ domain: 'synthetic', goal: 'fixture', acceptance: 'review', items })
const linked = () => task([item('a', 'left'), item('b', 'right', ['a'])])
const createOrder = () => ({
  serverId, expert, key: randomUUID(), messageId: randomUUID(), effectId: randomUUID(),
  orderId: 'synthetic', revision: 1, worker: 'fixture-worker', text: sentinel, assertCurrent: () => true,
})
const snapshot = order => ({ ...order, contract })

function evidence(stage, i, mode, pass, policyId = root, shape = 'local') {
  return { contract, policyId, shape, mode, model: digest, verified: true, duplicateCount: 0,
    pass, correct: pass ? 2 : 1, total: 2, failStop: false, elapsedMs: 50, tokens: 30,
    evidence: fingerprint([stage, i, mode]), comparison: fingerprint(['sample', i]) }
}
function training() {
  return Array.from({ length: 12 }, (_, i) => [
    evidence('fit', i, 'solo', i > 1), evidence('fit', i, 'review', true),
  ]).flat()
}
function groups(version) {
  const pairs = (kind, n) => Array.from({ length: n }, (_, i) => {
    const key = kind === 'blind' ? 'synthetic-unseen-' + i : i
    return { before: evidence(kind, key, 'solo', i > 1), after: evidence(kind, key, 'review', true, version) }
  })
  return { replay: pairs('replay', 12), blind: pairs('blind', 9),
    stability: { source: fingerprint('synthetic flow'), n: 48, passed: 42, missing: 0, allStable: true, passStable: true } }
}
function assessment(pin, version, patch = {}) {
  return { ...evidence('pilot', orderActivity(pin), 'review', true, version),
    independent: true, activity: orderActivity(pin), ...patch }
}
function fixture(t, options = {}) {
  const opened = new Set()
  t.after(() => { for (const db of opened) if (db.isOpen) db.close() })
  const cfg = { expert, serverId, scope, contract,
    authorizePilot: () => true, verifyAssessment: ({ assessment }) => assessment, ...options }
  function open(file = ':memory:', override = {}) {
    const db = new DatabaseSync(file)
    try {
      const program = openOrganizationProgram(db, { ...cfg, ...override })
      opened.add(db)
      return { db, program }
    } catch (error) {
      db.close()
      throw error
    }
  }
  return { open, ...open() }
}
function approve(program) {
  const candidate = program.propose(training())
  const gate = program.publish(groups(candidate.id))
  assert.equal(gate.eligible, true)
  assert.equal(program.status().stage, 'canary')
  return candidate
}
function driver(patch = {}) {
  const trace = { turns: [], decisions: [], plans: [], stages: [], reads: [] }
  const recipe = (id, capabilities) => ({ id, revision: 3, domains: ['synthetic'], verified: true,
    available: true, tools: ['read'], capabilities })
  const options = {
    serverId, expert, contract, model, provider, clock, capacity: 2, roleLimit: 2,
    timeoutMs: 3000, taskTokens: 32, allowedTools: ['read'],
    recipes: [recipe('second-opinion', ['classify', 'review']), recipe('first-pass', ['classify'])],
    readQuota: () => ({ scope: 'inference:dsh', status: 'known', provider, model, remaining: 5,
      source: 'synthetic', measuredAt: clock(), expiresAt: clock() + 30000 }),
    readStep: () => ({ status: 'local', provider, scope: 'current-step', visibleCount: 0, omittedCount: 0,
      observation: { model, transport: 'DSH', observedAt: clock(), toolCount: 0, tools: [] } }),
    authorize(event) { trace.stages.push(event.stage); return true },
    resolveGoal: () => task(),
    readEvidence({ slot, item }) { trace.reads.push([slot, item]); return { test: true } },
    async execute({ blueprint, read, invoke, beforeMessage }) {
      trace.plans.push(blueprint)
      for (const role of blueprint.roles) {
        await beforeMessage('source', role.id)
        for (const id of role.assigned) await read(role.id, 'read', id)
        await invoke(role.id, 16, () => {
          trace.turns.push(role.template)
          return { model, sessionId: randomUUID(), runId: randomUUID(), text: 'synthetic result',
            inferenceCalls: 1, toolCalls: 0, stopReason: 'completed', truncated: false,
            inputTokens: 6, outputTokens: 4 }
        })
      }
      return 'synthetic review'
    },
    record: record => trace.decisions.push(record.decision),
    ...patch,
  }
  return { options, trace }
}

test('host, policy and execution scope cannot be supplied by a letter or substituted driver', async t => {
  const { program, open } = fixture(t)
  for (const change of [{ verifyAssessment: null }, { expert: 'missing' }, { scope: 'unverified' },
    { contract: 'unverified' }, { requiredReview: false }, { authorizePilot: true }]) {
    assert.throws(() => open(':memory:', change), /PROGRAM_HOST/)
  }
  const { options, trace } = driver()
  for (const change of [{ select: () => initialPolicy }, { serverId: randomUUID() }, { expert: 'other' },
    { contract: fingerprint('different') }, { authorize: null }]) {
    assert.throws(() => program.attach({ ...options, ...change }), /PROGRAM_DRIVER/)
  }
  const runtime = program.attach(options)
  assert.equal(runtime.once, true)
  assert.ok(Object.isFrozen(runtime))
  await assert.rejects(runtime.run({ text: JSON.stringify(createOrder()) }), /unverified_order/)
  await assert.rejects(runtime.run({ ...createOrder(), expert: 'wrong' }), /unverified_order/)
  await assert.rejects(runtime.run({ ...createOrder(), assertCurrent: () => false }))
  assert.equal(program.status().spent, 0)
  assert.deepEqual(trace.turns, [])
})

test('a missing flow proof cannot publish and a failed comparison retains only the original recipe', async t => {
  const { program, db } = fixture(t)
  const records = training().map(x => ({ ...x, prompt: sentinel, toolRequest: sentinel }))
  const candidate = program.propose(records)
  const sample = groups(candidate.id)
  const { stability, ...without } = sample
  assert.throws(() => program.publish(without), /NO_STABILITY_PROOF/)
  assert.equal(program.status().stage, 'comparison')
  const gate = program.publish({ ...sample, stability: { ...stability, passStable: false } })
  assert.equal(gate.eligible, false)
  assert.equal(program.status().active, root)
  assert.equal(program.status().stage, 'rejected')
  assert.throws(() => program.publish(sample))
  const { options, trace } = driver()
  await program.attach(options).run({ ...createOrder(), text: '{"select":"review","mode":"canary"}' })
  assert.deepEqual(trace.turns, ['first-pass'])
  const baselineExamples = records.filter(x => x.mode === 'solo' && x.pass).map(x => x.evidence).sort().slice(0, 8)
  assert.deepEqual(trace.plans[0].cases.accepted, baselineExamples)
  assert.equal(trace.plans[0].cases.failures.length, 2)
  assert.equal(trace.plans[0].policyId, root)
  assert.equal(program.status().spent, 0)
  assert.ok(!JSON.stringify(db.prepare('SELECT body FROM org_cases').all()).includes(sentinel))
})

test('an approved candidate recalls only scoped examples and expires after two independently assessed trials', async t => {
  const { program } = fixture(t)
  const { id, candidate } = approve(program)
  const { options, trace } = driver()
  const runtime = program.attach(options)
  for (let i = 0; i < 2; i++) {
    const pin = snapshot(createOrder())
    const result = await runtime.run(pin)
    assert.equal(result.reply, 'synthetic review')
    const bp = trace.plans[i]
    assert.deepEqual(bp.cases.accepted, candidate.rules[0].examples)
    assert.equal(bp.policyId, id)
    assert.equal(bp.grantsExecution, false)
    assert.deepEqual(bp.roles.map(r => r.template), ['first-pass', 'second-opinion'])
    assert.deepEqual(bp.roles[1].depends, ['w1'])
    assert.equal(trace.decisions[i].reason, 'reuse')
    assert.ok(program.status().pending)
    assert.equal(program.status().spent, i + 1)
    await assert.rejects(runtime.run(createOrder()))
    assert.equal(program.status().spent, i + 1)
    assert.equal(await program.settle(runtime, pin, assessment(pin, id)), true)
    assert.equal(program.status().pending, null)
  }
  assert.equal(program.status().active, root)
  assert.equal(program.status().stage, 'rolled-back')
  assert.equal(program.audit().at(-1).code, 'budget-closed')
  await runtime.run(createOrder())
  assert.equal(trace.plans.at(-1).policyId, root)
  assert.equal(trace.plans.at(-1).mode, 'solo')
  assert.equal(program.status().spent, 2)
})

test('duplicate execution of an already pending pin cannot clear another call’s lease', async t => {
  const { program } = fixture(t)
  const { id } = approve(program)
  const { options, trace } = driver()
  const runtime = program.attach(options)
  const pin = snapshot(createOrder())
  await runtime.run(pin)
  const before = program.status()
  await assert.rejects(runtime.run(pin))
  assert.deepEqual(program.status(), before)
  assert.equal(trace.plans.length, 1)
  assert.equal(await program.settle(runtime, pin, assessment(pin, id)), true)
})

test('an independently attached handle cannot approve the first handle’s outstanding turn', async t => {
  const { program } = fixture(t)
  const { id } = approve(program)
  const active = program.attach(driver().options)
  const other = program.attach(driver().options)
  const pin = snapshot(createOrder())
  await active.run(pin)
  const before = program.status()
  await assert.rejects(program.settle(other, pin, assessment(pin, id)))
  assert.deepEqual(program.status(), before)
  assert.equal(await program.settle(active, pin, assessment(pin, id)), true)
})

test('operator rollback at the invocation gate cannot execute a role from the retired candidate', async t => {
  const { program } = fixture(t)
  approve(program)
  let stopped = false
  const { options, trace } = driver({ authorize(event) {
    if (event.stage === 'invoke' && !stopped) {
      stopped = true
      program.rollback(fingerprint('synthetic operator stop'))
    }
    return true
  } })
  await assert.rejects(program.attach(options).run(createOrder()))
  assert.equal(stopped, true)
  assert.equal(program.status().stage, 'rolled-back')
  assert.deepEqual(trace.turns, [])
  assert.deepEqual(trace.decisions, [])
})

test('an asynchronous last-step check cannot start an activation after a host stop', async t => {
  const { program } = fixture(t)
  approve(program)
  const { options, trace } = driver()
  const originalStep = options.readStep
  let revoked = false
  options.readStep = async () => {
    if (!revoked && trace.stages.includes('invoke')) {
      revoked = true
      program.rollback(fingerprint('synthetic stop during step'))
    }
    return originalStep()
  }
  await assert.rejects(program.attach(options).run(createOrder()))
  assert.equal(revoked, true)
  assert.equal(program.status().stage, 'rolled-back')
  assert.deepEqual(trace.turns, [])
})

test('each pilot requires fresh explicit permission, with no implicit fallback to a cheaper role', async t => {
  for (const authorizePilot of [undefined, () => false, () => 'yes', () => ({ allowed: true })]) {
    const { program } = fixture(t, { authorizePilot })
    const { options, trace } = driver()
    const { id } = approve(program)
    await assert.rejects(program.attach(options).run(createOrder()))
    assert.equal(program.status().active, id)
    assert.equal(program.status().spent, 0)
    assert.equal(program.status().pending, null)
    assert.deepEqual(trace.turns, [])
    assert.deepEqual(trace.reads, [])
    assert.deepEqual(trace.decisions, [])
  }
})

test('a denied plan cannot spend a lease, while a later denied stage retires only its own pilot', async t => {
  for (const denied of ['plan', 'formation', 'read', 'invoke', 'submit']) {
    const { program } = fixture(t)
    approve(program)
    const { options, trace } = driver({ authorize: event => event.stage !== denied })
    await assert.rejects(program.attach(options).run(createOrder()))
    const state = program.status()
    assert.equal(state.spent, denied === 'plan' ? 0 : 1)
    assert.equal(state.stage, denied === 'plan' ? 'canary' : 'rolled-back')
    assert.equal(state.pending, null)
    assert.equal(trace.turns.length, denied === 'submit' ? 2 : 0)
    assert.equal(trace.decisions.length, 0)
  }
})

test('approval revoked after selection stops the candidate before the first role starts', async t => {
  let allowed = true
  const { program } = fixture(t, { authorizePilot: () => allowed })
  approve(program)
  const { options, trace } = driver({ authorize(event) {
    if (event.stage === 'formation') allowed = false
    return true
  } })
  await assert.rejects(program.attach(options).run(createOrder()))
  assert.equal(program.status().stage, 'rolled-back')
  assert.equal(program.audit().at(-1).code, 'degraded-or-unknown')
  assert.deepEqual(trace.turns, [])
})

test('host-directed review, dependency protection and observed pressure select different transient roles', async t => {
  let review = false, current = task(), pressure = null
  const { program } = fixture(t, { requiredReview: () => review, readPressure: () => pressure })
  const { options, trace } = driver({ resolveGoal: () => current })
  const runtime = program.attach(options)
  await runtime.run(createOrder())
  assert.deepEqual(trace.turns, ['first-pass'])
  review = true
  await runtime.run(createOrder())
  assert.equal(trace.decisions.at(-1).reason, 'guard')
  assert.deepEqual(trace.turns.slice(-2), ['first-pass', 'second-opinion'])
  review = false
  current = linked()
  await runtime.run(createOrder())
  assert.equal(trace.decisions.at(-1).reason, 'protected')
  assert.deepEqual(trace.plans.at(-1).edges, [{ from: 'w1', to: 'w2', keys: ['a'] }])
  assert.deepEqual(trace.reads.slice(-2), [['w1', 'a'], ['w2', 'b']])
  current = task([item('a', 'left'), item('b', 'right')])
  await runtime.run(createOrder())
  assert.equal(trace.plans.at(-1).maxInFlight, 2)
  pressure = { stable: true, saturated: true, qualityStable: true, observed: 36, queueGrowthWindows: 2,
    evidence: fingerprint('synthetic pressure') }
  await runtime.run(createOrder())
  assert.equal(trace.plans.at(-1).maxInFlight, 1)
  assert.equal(trace.plans.at(-1).pressureEvidence, pressure.evidence)
  assert.equal(program.status().stage, 'reference')
})

test('failure of retention alone rejects a candidate despite an aggregate improvement', t => {
  const { program } = fixture(t)
  const { id } = program.propose(training())
  const sample = groups(id)
  Object.assign(sample.blind[3].after, { pass: false, correct: 1 })
  const gate = program.publish(sample)
  assert.deepEqual(gate.comparisons[1].checks, {
    quality: true, latency: true, cost: true, accepted: true, retained: false, benefit: true,
  })
  assert.equal(gate.eligible, false)
  assert.equal(program.status().stage, 'rejected')
  assert.equal(program.status().active, root)
})

test('pending settlement binds the exact server, expert, order revision, message, effect and handle', async t => {
  let checks = 0
  const { program } = fixture(t, { verifyAssessment: ({ assessment }) => { checks++; return assessment } })
  const { id } = approve(program)
  const runtime = program.attach(driver().options)
  const pin = snapshot(createOrder())
  await runtime.run(pin)
  const before = program.status()
  const valid = assessment(pin, id)
  for (const patch of [{ serverId: 'alien' }, { expert: 'n_' + 'b'.repeat(43) }, { contract: fingerprint('another') },
    { key: randomUUID() }, { revision: 2 }, { messageId: randomUUID() }, { effectId: randomUUID() }]) {
    await assert.rejects(program.settle(runtime, { ...pin, ...patch }, valid))
    assert.deepEqual(program.status(), before)
  }
  await assert.rejects(program.settle({ ...runtime }, pin, valid), /UNKNOWN_DRIVER/)
  assert.equal(checks, 0)
  assert.equal(await program.settle(runtime, pin, valid), true)
  await assert.rejects(program.settle(runtime, pin, valid))
  assert.equal(checks, 1)
})

test('a reopened pending lease is neither transferred nor automatically replayed or approved', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'organization-program-'))
  try {
    const file = join(directory, 'study.sqlite')
    const { open } = fixture(t)
    const first = open(file)
    const { id } = approve(first.program)
    const runtime = first.program.attach(driver().options)
    const pin = snapshot(createOrder())
    await runtime.run(pin)
    const before = first.program.status()
    assert.ok(before.pending)
    first.db.close()
    for (const change of [{ expert: 'n_' + 'b'.repeat(43) }, { serverId: randomUUID() },
      { scope: fingerprint('another host') }, { contract: fingerprint('another contract') },
      { protectDependencies: false }]) {
      assert.throws(() => open(file, change), /WRONG_SCOPE/)
    }
    const next = open(file)
    const { options, trace } = driver()
    const fresh = next.program.attach(options)
    assert.deepEqual(next.program.status(), before)
    for (const handle of [runtime, fresh]) {
      await assert.rejects(next.program.settle(handle, pin, assessment(pin, id)))
      assert.deepEqual(next.program.status(), before)
    }
    await assert.rejects(fresh.run(pin))
    await assert.rejects(fresh.run(createOrder()))
    assert.deepEqual(trace.turns, [])
    assert.deepEqual(next.program.status(), before)
    next.program.rollback(fingerprint('synthetic operator reconciliation'))
    next.db.close()
    const third = open(file)
    assert.equal(third.program.status().stage, 'rolled-back')
    assert.equal(third.program.status().active, root)
    assert.equal(third.program.status().pending, null)
    assert.equal(third.program.status().spent, 1)
    assert.throws(() => third.program.publish(groups(id)))
    assert.throws(() => third.program.propose(training()))
    third.db.close()
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('a failed or missing independent verdict rolls back and cannot be replaced by a late success', async t => {
  for (const edit of [
    { pass: false, correct: 1 }, { independent: false }, { verified: false }, { activity: fingerprint('other') },
    { duplicateCount: 1 }, { failStop: true }, { model: fingerprint('different-model') },
    { evidence: training()[0].evidence }, { tokens: 3073 }, { elapsedMs: 60001 }, { policyId: root },
    { contract: fingerprint('wrong contract') },
  ]) {
    const { program } = fixture(t)
    const { id } = approve(program)
    const runtime = program.attach(driver().options)
    const pin = snapshot(createOrder())
    await runtime.run(pin)
    assert.equal(await program.settle(runtime, pin, assessment(pin, id, edit)), false)
    const after = program.status()
    assert.equal(after.stage, 'rolled-back')
    assert.equal(after.active, root)
    assert.equal(after.pending, null)
    assert.equal(after.spent, 1)
    assert.equal(program.audit().at(-1).code, 'degraded-or-unknown')
    await assert.rejects(program.settle(runtime, pin, assessment(pin, id)))
    assert.throws(() => program.publish(groups(id)))
    assert.deepEqual(program.status(), after)
  }
})

test('independent review timeout aborts the checker, rolls back and ignores its eventual success', async t => {
  const late = Promise.withResolvers()
  let observed
  const f = fixture(t, { assessmentTimeoutMs: 25, verifyAssessment({ signal }) {
    observed = signal
    return late.promise
  } })
  for (const value of [0, -1, 1.5, 60001, Infinity]) {
    assert.throws(() => f.open(':memory:', { assessmentTimeoutMs: value }), /PROGRAM_HOST/)
  }
  for (const value of [1, 60000]) {
    assert.equal(f.open(':memory:', { assessmentTimeoutMs: value }).program.status().stage, 'reference')
  }
  const { program } = f
  const { id } = approve(program)
  const runtime = program.attach(driver().options), pin = snapshot(createOrder())
  await runtime.run(pin)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const checking = program.settle(runtime, pin, assessment(pin, id))
  t.mock.timers.tick(24)
  assert.equal(observed.aborted, false)
  assert.ok(program.status().pending)
  t.mock.timers.tick(1)
  assert.equal(await checking, false)
  assert.equal(observed.aborted, true)
  assert.equal(program.status().stage, 'rolled-back')
  assert.equal(program.status().active, root)
  const terminal = program.audit()
  late.resolve(assessment(pin, id))
  await late.promise
  await assert.rejects(program.settle(runtime, pin, assessment(pin, id)))
  assert.deepEqual(program.audit(), terminal)
})

test('a verifier error or empty response is a failed pilot and cannot leave an open slot', async t => {
  for (const verifyAssessment of [() => undefined, () => null, async () => { throw Error(sentinel) }]) {
    const { program } = fixture(t, { verifyAssessment })
    const { id } = approve(program)
    const runtime = program.attach(driver().options), pin = snapshot(createOrder())
    await runtime.run(pin)
    assert.equal(await program.settle(runtime, pin, assessment(pin, id)), false)
    assert.equal(program.status().stage, 'rolled-back')
    assert.equal(program.status().pending, null)
    assert.ok(!JSON.stringify(program.audit()).includes(sentinel))
  }
})

test('only one checker may settle a turn, and an operator stop wins over an in-flight verdict', async t => {
  const response = Promise.withResolvers()
  let checks = 0
  const { program } = fixture(t, { verifyAssessment() { checks++; return response.promise } })
  const { id } = approve(program)
  const runtime = program.attach(driver().options), pin = snapshot(createOrder())
  await runtime.run(pin)
  const pass = assessment(pin, id)
  const verifying = program.settle(runtime, pin, pass)
  await assert.rejects(program.settle(runtime, pin, pass), /NOT_CURRENT/)
  assert.equal(checks, 1)
  const rejected = assert.rejects(verifying)
  program.rollback(fingerprint('operator stop during independent review'))
  const terminal = program.audit()
  response.resolve(pass)
  await rejected
  assert.equal(program.status().active, root)
  assert.equal(program.status().pending, null)
  assert.equal(program.audit().at(-1).code, 'operator-stop')
  assert.deepEqual(program.audit(), terminal)
})

test('an interrupted driver cannot be scored early or publish a delayed result after rollback', async t => {
  const entered = Promise.withResolvers(), late = Promise.withResolvers()
  const { program } = fixture(t)
  const { id } = approve(program)
  const { options, trace } = driver({ async execute({ signal }) {
    entered.resolve(signal)
    return late.promise
  } })
  const runtime = program.attach(options), pin = snapshot(createOrder())
  const running = runtime.run(pin)
  const signal = await entered.promise
  await assert.rejects(program.settle(runtime, pin, assessment(pin, id)), /NOT_CURRENT/)
  const rejected = assert.rejects(running)
  program.rollback(fingerprint('operator stop before delivery'))
  assert.equal(signal.aborted, true)
  late.resolve('late synthetic reply')
  await rejected
  assert.equal(program.status().stage, 'rolled-back')
  assert.equal(program.status().active, root)
  assert.equal(program.audit().filter(x => x.action === 'rollback').length, 1)
  assert.deepEqual(trace.decisions, [])
})

test('one accepted activity cannot consume another slot or sign off a different order', async t => {
  const { program } = fixture(t)
  const { id } = approve(program)
  const { options, trace } = driver()
  const runtime = program.attach(options)
  const first = snapshot(createOrder()), second = snapshot(createOrder())
  await runtime.run(first)
  assert.equal(await program.settle(runtime, first, assessment(first, id)), true)
  await assert.rejects(runtime.run(first))
  assert.equal(program.status().spent, 1)
  assert.equal(trace.plans.length, 1)
  await runtime.run(second)
  const waiting = program.status()
  await assert.rejects(program.settle(runtime, first, assessment(first, id)))
  assert.deepEqual(program.status(), waiting)
  assert.equal(await program.settle(runtime, second, assessment(first, id)), false)
  assert.equal(program.audit().at(-1).code, 'degraded-or-unknown')
  assert.equal(program.status().stage, 'rolled-back')
})

test('reference retained by the protected upstream role cannot be removed by faster synthetic training', async t => {
  const { program } = fixture(t)
  const records = Array.from({ length: 12 }, (_, i) => [
    evidence('fit', i, 'contract', i > 1, root, 'dependent'),
    { ...evidence('fit', i, 'solo', true, root, 'dependent'), tokens: 1 },
  ]).flat()
  const { candidate, changes } = program.propose(records)
  assert.equal(candidate.rules[0].shape, 'dependent')
  assert.equal(candidate.rules[0].mode, 'contract')
  assert.ok(changes[0].excluded.includes('solo'))
  const { options, trace } = driver({ resolveGoal: linked })
  await program.attach(options).run(createOrder())
  assert.equal(trace.plans[0].policyId, root)
  assert.equal(trace.plans[0].mode, 'contract')
  assert.deepEqual(trace.plans[0].roles[1].input, ['a'])
  assert.ok(trace.plans[0].cases.accepted.every(id =>
    records.some(r => r.mode === 'contract' && r.pass && r.evidence === id)))
  assert.equal(program.status().spent, 0)
})

test('revoking the pilot grant during the final asynchronous step prevents the next activation', async t => {
  let allowed = true
  const { program } = fixture(t, { authorizePilot: () => allowed })
  approve(program)
  const { options, trace } = driver()
  const step = options.readStep
  options.readStep = async () => {
    if (trace.stages.includes('invoke')) allowed = false
    return step()
  }
  await assert.rejects(program.attach(options).run(createOrder()))
  assert.equal(allowed, false)
  assert.equal(program.status().stage, 'rolled-back')
  assert.equal(program.status().pending, null)
  assert.deepEqual(trace.turns, [])
})

test('a second open can stop a pending pilot but cannot approve or continue the original host turn', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'organization-program-peer-'))
  const { open } = fixture(t)
  const path = join(directory, 'study.sqlite')
  const first = open(path), second = open(path)
  const paused = Promise.withResolvers(), release = Promise.withResolvers()
  try {
    const { id } = approve(first.program)
    const { options, trace } = driver({ async readEvidence() {
      paused.resolve()
      await release.promise
      return { test: true }
    } })
    const pin = snapshot(createOrder())
    const active = first.program.attach(options)
    const running = active.run(pin)
    await paused.promise
    const other = second.program.attach(driver().options)
    await assert.rejects(second.program.settle(other, pin, assessment(pin, id)))
    assert.equal(second.program.status().pending, first.program.status().pending)
    second.program.rollback(fingerprint('synthetic stop in another host'))
    release.resolve()
    await assert.rejects(running)
    assert.deepEqual(trace.turns, [])
    assert.equal(first.program.status().active, root)
    assert.equal(first.program.status().stage, 'rolled-back')
    assert.equal(first.program.audit().filter(x => x.action === 'rollback').length, 1)
  } finally {
    release.resolve()
    first.db.close()
    second.db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a tampered policy head never reopens spent pilot capacity', async t => {
  const { db, program } = fixture(t)
  const { id } = approve(program)
  const { options, trace } = driver()
  const runtime = program.attach(options)
  const pin = snapshot(createOrder())
  await runtime.run(pin)
  assert.equal(await program.settle(runtime, pin, assessment(pin, id)), true)
  db.exec('UPDATE org_head SET spent=0')
  assert.throws(() => program.status(), /CORRUPT_HEAD/)
  await assert.rejects(runtime.run(createOrder()))
  assert.equal(trace.plans.length, 1)
})
