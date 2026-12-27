// Synthetic only. The comparisons, verifier, model turn and local reducer are
// fixtures. No real task material, user files, provider, scheduler or network.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { fingerprint as hash, initialPolicy } from '../lib/organization-policy.mjs'
import { fitRoutes, recommendRoute, routeFeatures, routeOptions } from '../lib/organization-routing.mjs'
import { composeEvidence, measuredComposition } from '../lib/organization-composition.mjs'
import { reportContractId } from '../lib/organization-reports.mjs'
import { createAdaptiveOrderRuntime } from '../lib/adaptive-orders.mjs'

const scope = hash('synthetic measurement boundary')
const note = routeFeatures({ skill: hash('synthetic note'), workUnits: 1, independent: false })
const report = routeFeatures({ skill: hash('synthetic report'), workUnits: 3, independent: true,
  sharedContract: reportContractId })
const parts = [{ id: 'note', features: note, available: ['solo', 'team'] },
  { id: 'report', features: report, available: ['solo', 'shared'] }]
const choose = (book, items = parts, independent = true) => book.choose({ parts: items, independent })

function row(features, index, route, arm, pass = true) {
  const caseRef = hash([features, index, arm === 'training' ? 'fit' : 'unseen'])
  return { caseRef, route, arm, scope, features, evidence: hash([caseRef, arm, route]),
    verified: true, independentGrade: true, failedStop: false, duplicates: 0,
    calls: { solo: 1, team: 2, shared: 0 }[route], tokens: { solo: 48, team: 96, shared: 0 }[route],
    ms: route === 'shared' ? 35 : 100, pass, correct: pass ? 2 : 1, total: 2 }
}
function cohort({ profiles = [note, report], n = 6, m = 5, edit = () => {} } = {}) {
  const training = [], blind = []
  for (const f of profiles) {
    for (let i = 0; i < n; i++) for (const route of routeOptions(f)) {
      const r = row(f, i, route, 'training', f !== report || route === 'shared' || i > 1)
      edit(r, i)
      training.push(r)
    }
  }
  const policy = fitRoutes({ scope, records: training })
  for (const f of profiles) {
    const choice = recommendRoute({ policy, scope, features: f, available: routeOptions(f), requiredVersion: policy.id })
    for (let i = 0; i < m; i++) for (const arm of ['solo', 'routed']) {
      const route = arm === 'solo' ? 'solo' : choice.route
      const r = row(f, i, route, arm, f === report ? route === 'shared' || i >= 3 : i !== 0)
      if (arm === 'routed') r.choice = choice
      edit(r, i)
      blind.push(r)
    }
  }
  return { scope, training, blind, version: policy.id }
}
const mark = (r, pass) => Object.assign(r, { pass, correct: pass ? 2 : 1 })

test('complementary evidence yields only a frozen suggestion, never a transfer of execution authority', () => {
  const source = cohort(), book = composeEvidence(source)
  const suggestion = choose(book)
  assert.ok(measuredComposition(suggestion))
  assert.ok(!measuredComposition({ ...suggestion }))
  assert.ok(!measuredComposition(JSON.parse(JSON.stringify(suggestion))))
  assert.equal(suggestion.route, 'team')
  assert.equal(suggestion.grantsExecution, false)
  assert.equal(suggestion.version, book.edition.id)
  assert.deepEqual(suggestion.parts.map(p => [p.id, p.route, p.authority]), [
    ['note', 'solo', null], ['report', 'shared', reportContractId],
  ])
  assert.deepEqual(suggestion.weakestComponent, { baseline: 2 / 5, selected: 4 / 5 })
  for (const name of ['pass', 'passed', 'passRate', 'predictedPassRate', 'winner', 'execute', 'run', 'score'])
    assert.ok(!Object.hasOwn(suggestion, name))
  for (const part of suggestion.parts) {
    const accepted = source.blind.filter(r => r.arm === 'routed' && r.pass && r.choice.profile === part.profile)
    assert.deepEqual(part.examples, accepted.map(r => r.evidence).sort())
    assert.ok(Object.isFrozen(part) && Object.isFrozen(part.examples) && Object.isFrozen(part.measured))
  }
  assert.ok(Object.isFrozen(suggestion) && Object.isFrozen(book.edition.rules))
  assert.throws(() => suggestion.parts.reverse(), TypeError)
})

test('a single score, duplicated identity, missing control or mismatched result cannot stand in for a pair', () => {
  const source = cohort()
  const [first, routed] = source.blind
  for (const patch of [
    { blind: [] }, { training: [] }, { blind: [first] }, { blind: source.blind.slice(1) },
    { version: hash('different policy') }, { scope: hash('different host') },
    { blind: [...source.blind, first] },
    { blind: [...source.blind, { ...first, evidence: hash('duplicate arm') }] },
    { blind: [{ ...first, caseRef: source.training[0].caseRef }, ...source.blind.slice(1)] },
    { blind: [{ ...first, evidence: source.training[0].evidence }, ...source.blind.slice(1)] },
  ]) assert.throws(() => composeEvidence({ ...source, ...patch }))
  for (const patch of [
    { scope: hash('outside') }, { verified: false }, { independentGrade: false }, { duplicates: 1 },
    { failedStop: true }, { pass: 'yes' }, { ms: 0 }, { tokens: 0 }, { calls: 0 }, { total: 3 },
    { total: 0 }, { correct: 4 }, { caseRef: hash('other') }, { choice: null },
    { route: 'team', calls: 2 }, { arm: 'team' }, { features: report },
    { choice: { ...routed.choice, version: hash('old') } },
    { choice: { ...routed.choice, profile: hash('different source') } },
    { choice: { ...routed.choice, route: 'shared' } },
  ]) {
    assert.throws(() => composeEvidence({ ...source, blind: [first, { ...routed, ...patch }, ...source.blind.slice(2)] }))
  }
})

test('unavailable, linked, mandatory or unmeasured inputs cannot activate a mixed workflow', () => {
  const book = composeEvidence(cohort())
  const unmeasured = { ...parts[1], features: { ...report, sharedContract: hash('changed schema') } }
  const mandatory = { ...parts[0], features: { ...note, requiredReview: true } }
  for (const result of [
    choose(book, parts, false), choose(book, [parts[0], unmeasured]),
    choose(book, [mandatory, parts[1]]), choose(book, [parts[0], { ...parts[1], available: ['solo'] }]),
    choose(composeEvidence(cohort({ m: 4 }))), choose(composeEvidence(cohort({ n: 5 }))),
    choose(composeEvidence(cohort({ profiles: [report] }))),
  ]) {
    assert.equal(result.route, 'hold')
    assert.equal(result.grantsExecution, false)
    assert.equal(measuredComposition(result), false)
  }
  for (const entries of [[], [parts[0], parts[0]], [{ ...parts[0], id: '../x' }],
    [{ ...parts[0], available: ['solo', 'solo'] }]]) assert.throws(() => choose(book, entries))
  assert.throws(() => choose(book, parts, 1))
})

test('each component must preserve passing controls, meet its own quality floor and respect its timing budget', () => {
  for (const edit of [
    (r, i) => { if (r.features === note && r.arm === 'training' && i < 2) mark(r, false) },
    (r, i) => { if (r.features === report && r.arm === 'routed' && i === 0) mark(r, false) },
    (r, i) => { if (r.features === note && r.arm === 'routed' && i < 2) mark(r, i === 0) },
    r => { if (r.features === report && r.arm === 'routed') r.ms = 116 },
  ]) {
    const book = composeEvidence(cohort({ edit }))
    assert.equal(choose(book).route, 'hold')
  }
})

test('a repeated method is not evidence that extra agents helped', () => {
  const book = composeEvidence(cohort())
  for (const part of parts) {
    const single = choose(book, [part])
    const pair = choose(book, [part, { ...part, id: 'again' }])
    assert.equal(pair.route, single.route)
    assert.notEqual(pair.route, 'team')
    assert.equal(pair.grantsExecution, false)
  }
})

// The fixture supplies a model-shaped response, never a real model. Its two
// roles have disjoint input authority, established before the first read.
const expert = 'n_' + 'e'.repeat(43), serverId = randomUUID()
const contract = hash('synthetic mixed task')
const model = 'synthetic-local', provider = 'synthetic-adapter'
const clock = () => 1_800_000_000_000
const order = () => ({ serverId, expert, revision: 1, key: randomUUID(), worker: 'fixture',
  effectId: randomUUID(), messageId: randomUUID(), orderId: 'mix', text: 'synthetic',
  assertCurrent: () => true })
const item = (id, module, dependsOn = []) => ({ id, module, dependsOn, requires: ['classify'], tools: ['read'] })
const task = () => ({ domain: 'synthetic', goal: 'fixture', acceptance: 'independent',
  items: [item('note', 'left'), item('report', 'right')] })

function setup() {
  const composition = choose(composeEvidence(cohort()))
  const log = { grants: [], reads: [], turns: [], reductions: [], receipts: [], goals: 0 }
  const state = { valid: true, authorized: true }
  const activate = () => {
    log.turns.push('synthetic')
    return { model, runId: randomUUID(), sessionId: randomUUID(), text: 'synthetic reply',
      inputTokens: 4, outputTokens: 3, stopReason: 'completed', truncated: false, inferenceCalls: 1, toolCalls: 0 }
  }
  const driver = {
    serverId, expert, contract, model, provider, clock, composition,
    roleLimit: 2, capacity: 2, timeoutMs: 2500, taskTokens: 32,
    allowedTools: ['read'], recipes: [{ id: 'synthetic', domains: ['synthetic'],
      capabilities: ['classify', 'review'], tools: ['read'], revision: 1, available: true, verified: true }],
    resolveGoal() { log.goals++; return task() },
    select: () => ({ policy: initialPolicy }),
    readQuota: () => ({ scope: 'inference:dsh', provider, model, source: 'fixture', status: 'known',
      remaining: 3, measuredAt: clock(), expiresAt: clock() + 30000 }),
    readStep: () => ({ provider, status: 'local', scope: 'current-step', visibleCount: 0, omittedCount: 0,
      observation: { model, transport: 'DSH', toolCount: 0, tools: [], observedAt: clock() } }),
    authorize({ stage }) { log.grants.push(stage); return state.authorized },
    verifyComponent({ pin, part, role }) {
      return state.valid && pin.expert === expert && part.id === role.assigned[0] &&
        (part.id === 'note' ? part.route === 'solo' : part.route === 'shared' && part.authority === reportContractId)
    },
    readEvidence({ slot, item }) {
      log.reads.push([slot, item])
      return { source: item, fact: 'fixture' }
    },
    async evaluateComponent({ facts, part }) {
      log.reductions.push(part.id)
      assert.equal(facts.source, 'report')
      return { implementation: part.authority, verified: true, value: { status: 'computed' } }
    },
    async execute({ blueprint, beforeMessage, read, invoke, compute }) {
      for (const r of blueprint.roles) {
        await beforeMessage('source', r.id)
        const name = r.assigned[0]
        const facts = await read(r.id, 'read', name)
        if (name === 'report') {
          const result = await compute(r.id, facts)
          assert.equal(result.status, 'computed')
        } else await invoke(r.id, 16, activate)
        await beforeMessage(r.id, 'judge')
      }
      await beforeMessage('judge', 'source')
      return 'synthetic result'
    },
    record(receipt) { log.receipts.push(receipt) },
  }
  return { driver, activate, log, state }
}

test('a specifically verified mixture consumes only one synthetic turn plus one authorized reduction', async () => {
  const { driver, log } = setup()
  const runtime = createAdaptiveOrderRuntime(driver)
  assert.deepEqual(runtime.needs, ['inference:dsh', 'contract:local'])
  const output = await runtime.run(order())
  assert.deepEqual(output.usage, { input_tokens: 4, output_tokens: 3 })
  assert.equal(log.receipts.length, 1)
  assert.deepEqual(log.reads, [['w1', 'note'], ['w2', 'report']])
  assert.deepEqual(log.turns, ['synthetic'])
  assert.deepEqual(log.reductions, ['report'])
  assert.equal(log.receipts[0].decision.roles, 2)
  assert.equal(log.receipts[0].decision.tokens, 7)
  assert.equal(log.receipts[0].decision.generation, 3)
})

test('a copied suggestion or an unavailable verifier cannot activate the mixed runtime', () => {
  const { driver } = setup()
  for (const patch of [{ composition: structuredClone(driver.composition) }, { composition: { route: 'team' } },
    { composition: choose(composeEvidence(cohort()), [parts[1]]) },
    { verifyComponent: undefined }, { evaluateComponent: undefined }]) {
    assert.throws(() => createAdaptiveOrderRuntime({ ...driver, ...patch }), { code: 'unverified_composition' })
  }
})

test('a host must verify the exact, independent input partition before the first source read', async () => {
  for (const mismatch of [
    { verifyComponent: () => false },
    { resolveGoal: () => ({ ...task(), items: [item('note', 'left'), item('report', 'right', ['note'])] }) },
    { resolveGoal: () => ({ ...task(), items: [item('other', 'left'), item('report', 'right')] }) },
    { select: () => ({ policy: initialPolicy, baseline: 'solo' }) },
    { select: () => ({ policy: initialPolicy, requiredReview: true }) },
  ]) {
    const { driver, log } = setup()
    await assert.rejects(createAdaptiveOrderRuntime({ ...driver, ...mismatch }).run(order()))
    assert.deepEqual([log.reads, log.turns, log.reductions, log.receipts], [[], [], [], []])
  }
  const { driver, state, log } = setup()
  state.authorized = false
  await assert.rejects(createAdaptiveOrderRuntime(driver).run(order()))
  assert.equal(log.goals, 0)
  assert.deepEqual([log.reads, log.turns, log.reductions, log.receipts], [[], [], [], []])
})

test('wrong role, wrong source or trying to switch methods never reaches the affected handler', async () => {
  for (const op of ['read', 'invoke', 'compute']) {
    const { driver, log, activate } = setup()
    driver.execute = async ({ read, invoke, compute }) => {
      if (op === 'read') await read('w1', 'read', 'report')
      if (op === 'invoke') await invoke('w2', 16, activate)
      if (op === 'compute') await compute('w1', { source: 'note' })
      return 'unreachable'
    }
    await assert.rejects(createAdaptiveOrderRuntime(driver).run(order()))
    assert.deepEqual([log.reads, log.turns, log.reductions, log.receipts], [[], [], [], []])
  }
})

test('component revocation is rechecked after asynchronous authorization and before the source read', async () => {
  const { driver, state, log } = setup()
  driver.authorize = async ({ stage }) => {
    if (stage === 'read') state.valid = false
    return true
  }
  await assert.rejects(createAdaptiveOrderRuntime(driver).run(order()))
  assert.equal(state.valid, false)
  assert.deepEqual([log.reads, log.turns, log.reductions, log.receipts], [[], [], [], []])
})

test('a revoked last-step observation or changed component during the read prevents activation', async () => {
  for (const stage of ['readEvidence', 'readStep']) {
    const { driver, state, log } = setup()
    const original = driver[stage]
    driver[stage] = async event => {
      const answer = await original(event)
      if (stage === 'readEvidence' || log.grants.includes('invoke')) state.valid = false
      return answer
    }
    await assert.rejects(createAdaptiveOrderRuntime(driver).run(order()))
    assert.equal(state.valid, false)
    assert.deepEqual([log.turns, log.reductions, log.receipts], [[], [], []])
  }
})

test('revoked or mismatched component outputs cannot become a successful submission', async () => {
  for (const failure of ['wrong-implementation', 'unverified', 'revoked', 'late']) {
    const { driver, state, log } = setup()
    const evaluate = driver.evaluateComponent, authorize = driver.authorize
    driver.evaluateComponent = async input => {
      const result = await evaluate(input)
      if (failure === 'wrong-implementation') result.implementation = hash('not the pinned reducer')
      if (failure === 'unverified') result.verified = false
      if (failure === 'revoked') state.valid = false
      return result
    }
    driver.authorize = async event => {
      const allowed = await authorize(event)
      if (failure === 'late' && event.stage === 'submit') state.valid = false
      return allowed
    }
    await assert.rejects(createAdaptiveOrderRuntime(driver).run(order()))
    assert.equal(log.turns.length, 1)
    assert.equal(log.reductions.length, 1)
    assert.equal(log.receipts.length, 0)
  }
})

for (const source of ['never read', 'different slot', 'altered after read', 'read still pending']) {
  test('compute must reject before dispatch when its facts are ' + source, async () => {
    const { driver, log } = setup()
    const entered = Promise.withResolvers(), release = Promise.withResolvers()
    const originalRead = driver.readEvidence
    driver.readEvidence = async event => {
      const facts = originalRead(event)
      if (source === 'read still pending') {
        entered.resolve()
        await release.promise
      }
      return facts
    }
    driver.execute = async ({ read, compute }) => {
      let pending
      let facts = { source: 'report', fact: 'fixture' }
      if (source === 'different slot') {
        facts = await read('w1', 'read', 'note')
        await read('w2', 'read', 'report')
      }
      if (source === 'altered after read') {
        facts = structuredClone(await read('w2', 'read', 'report'))
        facts.fact = 'substituted'
      }
      if (source === 'read still pending') {
        pending = read('w2', 'read', 'report').catch(() => {})
        await entered.promise
      }
      try {
        await compute('w2', facts)
      } finally {
        release.resolve()
        await pending
      }
      return 'not a valid result'
    }
    await assert.rejects(createAdaptiveOrderRuntime(driver).run(order()))
    // A rejection for an incomplete unrelated role would be too late.
    assert.deepEqual(log.reductions, [])
    assert.deepEqual(log.turns, [])
    assert.deepEqual(log.receipts, [])
  })
}
