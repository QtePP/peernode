// Synthetic unit fixtures only. No relay, model, corpus or live acceptance run.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  fingerprint, initialPolicy, lesson, organize, proposePolicy, validatePolicy,
} from '../lib/organization-policy.mjs'
import { evaluate, limits, organizationHistory } from '../lib/organization-history.mjs'

const root = fingerprint(initialPolicy)
const scope = fingerprint('synthetic-organization-scope')
const contract = fingerprint('synthetic-task-contract')
const model = fingerprint('synthetic-model-label')
const boundary = { scope, contract }
const approved = { approvedCapabilities: ['classify'] }
const item = (id, module = 'one', dependsOn = []) => ({ id, module, dependsOn })
const task = (...items) => ({ domain: 'test', items })
const local = task(item('a'))
const independent = task(item('a'), item('b', 'two'))

function row(phase, input, mode, policyId = root, pass = true) {
  return {
    shape: 'local', mode, policyId, model, contract, verified: true, failStop: false,
    duplicateCount: 0, pass, correct: pass ? 4 : 3, total: 4, elapsedMs: 100, tokens: 100,
    evidence: fingerprint(['synthetic-result', phase, input, mode]),
    comparison: fingerprint(['synthetic-input', input]),
  }
}

function training(n = limits.samples.replay) {
  return Array.from({ length: n }, (_, i) => [
    row('train', i, 'solo', root, i >= 2), row('train', i, 'review'),
  ]).flat()
}

function comparisons(id) {
  const paired = (kind, n) => Array.from({ length: n }, (_, i) => {
    const input = kind === 'replay' ? i : 'synthetic-new-' + i
    return {
      before: row(kind, input, 'solo', root, i >= 2),
      after: row(kind, input, 'review', id),
    }
  })
  return { replay: paired('replay', limits.samples.replay), blind: paired('blind', limits.samples.blind) }
}

function trial(id, input) {
  const result = row('canary', input, 'review', id)
  return { request: fingerprint([scope, result.comparison]), result }
}

function isolated(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, history: organizationHistory(db, boundary) }
}

function canary(history) {
  const { id } = history.propose(training())
  assert.equal(history.publish(comparisons(id)).eligible, true)
  assert.equal(history.status().stage, 'canary')
  return id
}

test('only approved classification is planned, with no tools, grant or implicit review bypass', () => {
  assert.throws(() => organize(local), /CAPABILITY/)
  assert.throws(() => organize(local, { approvedCapabilities: ['other'] }), /CAPABILITY/)
  for (const option of [{ maxRoles: 3 }, { capacity: 0 }, { baseline: 'parallel' }, { requiredReview: 'yes' }]) {
    assert.throws(() => organize(local, { ...approved, ...option }), /BOUNDARY/)
  }
  assert.throws(() => organize(independent, { ...approved, maxRoles: 1 }), /ROLE_LIMIT/)
  assert.throws(() => organize(local, { ...approved, requiredReview: true, maxRoles: 1 }), /ROLE_LIMIT/)
  const solo = organize(local, approved)
  assert.equal(solo.mode, 'solo')
  assert.equal(solo.acceptance, 'external')
  assert.equal(solo.roles[0].requiredCapability, 'classify')
  assert.deepEqual(solo.roles[0].tools, [])
  assert.throws(() => solo.roles[0].tools.push('new-tool'), TypeError)
  const parallel = organize(independent, { ...approved, capacity: 1 })
  assert.equal(parallel.mode, 'parallel')
  assert.equal(parallel.maxInFlight, 1)
  assert.deepEqual(parallel.roles.map(r => r.assigned), [['a'], ['b']])
  assert.deepEqual(parallel.roles.map(r => r.depends), [[], []])
  const reviewed = organize(independent, { ...approved, baseline: 'solo', requiredReview: true })
  assert.equal(reviewed.mode, 'review')
  assert.deepEqual(reviewed.output, ['w2'])
  assert.deepEqual(reviewed.roles[1].input, ['a', 'b'])
  assert.deepEqual(reviewed.roles[1].depends, ['w1'])
  assert.deepEqual(reviewed.reuse, [])
  const fixed = organize(independent, { ...approved, baseline: 'review' })
  assert.deepEqual(fixed.roles, reviewed.roles)
  assert.notEqual(fixed.reason, reviewed.reason)
  assert.equal(fixed.requiredReview, false)
})

test('dependencies determine module order and only the referenced upstream outputs cross the edge', () => {
  const plan = organize(task(item('b', 'alpha', ['z']), item('z', 'zulu'), item('hidden', 'zulu'),
    item('c', 'alpha', ['z'])), approved)
  assert.equal(plan.mode, 'contract')
  assert.equal(plan.maxInFlight, 1)
  assert.deepEqual(plan.roles.map(r => r.module), ['zulu', 'alpha'])
  assert.deepEqual(plan.roles.map(r => r.assigned), [['z', 'hidden'], ['b', 'c']])
  assert.deepEqual(plan.roles.map(r => r.input), [[], ['z']])
  assert.deepEqual(plan.roles[1].depends, ['w1'])
  for (const invalid of [
    task(), task(item('a'), item('a', 'two')), task(item('a'), item('b', 'two'), item('c', 'three')),
    task(item('a', 'one', ['missing'])), task(item('a'), item('b', 'one', ['a'])),
    task(item('a'), item('b', 'two', ['a', 'a'])),
    task(item('a', 'one', ['b']), item('b', 'two', ['a'])),
    task(item('a'), item('b', 'two'), item('c', 'one', ['b']), item('d', 'two', ['a'])),
    task(...Array.from({ length: 65 }, (_, i) => item('x' + i))),
  ]) assert.throws(() => organize(invalid, approved), /ORGANIZATION_/)
})

test('learning projects bounded fields, accepts consistent totals and forbids capability-bearing rule edits', () => {
  const clean = lesson({ ...row('unit', 0, 'solo'), answer: 'omit', prompt: 'omit', sender: 'omit', tools: ['omit'] })
  assert.deepEqual(Object.keys(clean).sort(), [
    'comparison', 'correct', 'elapsedMs', 'evidence', 'mode', 'pass', 'shape', 'tokens', 'total',
  ])
  assert.ok(Object.isFrozen(clean))
  for (const edits of [
    { shape: 'other' }, { mode: 'contract' }, { total: 0 }, { correct: 3 }, { pass: false },
    { evidence: 'raw' }, { comparison: null }, { tokens: 0 }, { elapsedMs: 1.5 },
  ]) assert.throws(() => lesson({ ...clean, ...edits }), /INVALID_LESSON/)
  const { candidate } = proposePolicy(initialPolicy, training())
  const rule = candidate.rules[0]
  assert.throws(() => validatePolicy({ ...candidate, grants: ['new'] }), /BAD_POLICY/)
  assert.throws(() => validatePolicy({ ...candidate, parent: 'no-parent' }), /VERSION/)
  assert.throws(() => validatePolicy({ ...candidate, rules: [rule, rule] }), /BAD_RULE/)
  for (const edits of [
    { tools: ['new'] }, { prompt: 'raw' }, { mode: 'parallel' }, { examples: ['raw'] },
    { examples: [rule.examples[0], rule.examples[0]] }, { support: 2 }, { successes: rule.support + 1 },
  ]) {
    const policy = { ...candidate, rules: [{ ...rule, ...edits }] }
    assert.throws(() => organize(local, { ...approved, policy }), /BAD_RULE/)
  }
})

test('matched comparisons only, without duplicate evidence, repeated inputs, empty winners or partial pairs', () => {
  const propose = rows => proposePolicy(initialPolicy, rows)
  const set = (index, edits) => training(3).map((r, i) => i === index ? { ...r, ...edits } : r)
  assert.throws(() => propose([]), /SAMPLE/)
  assert.throws(() => propose(training(2)), /INSUFFICIENT_COMPARISONS/)
  assert.throws(() => propose(training().filter(r => r.mode === 'review')), /INSUFFICIENT_COMPARISONS/)
  assert.throws(() => propose(training(3).slice(0, -1)), /UNPAIRED/)
  assert.throws(() => propose(set(1, { total: 5, correct: 5 })), /UNPAIRED/)
  assert.throws(() => propose(set(1, { comparison: fingerprint('elsewhere') })), /UNPAIRED/)
  assert.throws(() => propose(set(1, { evidence: training(3)[0].evidence })), /DUPLICATE_EVIDENCE/)
  assert.throws(() => propose(set(2, { comparison: training(3)[0].comparison })), /DUPLICATE_COMPARISON/)
  assert.throws(() => propose(training(3).map(r => ({ ...r, pass: false, correct: 0 }))), /NO_ACCEPTED_CASE/)
})

test('successful examples are bounded, deterministic and recalled only for the same shape outside forced baselines', () => {
  const rows = training()
  const { candidate, changes } = proposePolicy(initialPolicy, rows)
  assert.deepEqual(candidate, proposePolicy(initialPolicy, [...rows].reverse()).candidate)
  assert.equal(candidate.generation, 1)
  assert.equal(candidate.parent, root)
  assert.equal(changes[0].prior, 'solo')
  assert.equal(changes[0].next, 'review')
  assert.deepEqual(candidate.rules[0].examples, rows.filter(r => r.mode === 'review').map(r => r.evidence).sort().slice(0, 8))
  assert.throws(() => candidate.rules[0].examples.pop(), TypeError)
  const options = { ...approved, policy: candidate }
  assert.deepEqual(organize(local, options).reuse, candidate.rules[0].examples)
  assert.equal(organize(local, options).mode, 'review')
  assert.deepEqual(organize(local, { ...options, baseline: 'solo' }).reuse, [])
  assert.deepEqual(organize(local, { ...options, requiredReview: true }).reuse, [])
  assert.deepEqual(organize(independent, options).reuse, [])
  assert.equal(organize(independent, options).mode, 'parallel')
  assert.equal(fingerprint(initialPolicy), root)
})

test('a second policy generation preserves untouched rules and ranks quality ahead of cost, then tail latency', () => {
  const first = proposePolicy(initialPolicy, training(3).map(r => ({
    ...r, tokens: r.mode === 'solo' ? 1 : 200,
  }))).candidate
  assert.equal(first.rules[0].mode, 'review')
  const rows = Array.from({ length: 3 }, (_, i) => ['parallel', 'solo', 'review'].map(mode => ({
    ...row('next', 'independent-' + i, mode, fingerprint(first)),
    shape: 'independent', elapsedMs: mode === 'solo' ? 80 : 100, tokens: mode === 'review' ? 110 : 100,
  }))).flat()
  const { candidate, changes } = proposePolicy(first, rows)
  assert.equal(candidate.generation, 2)
  assert.equal(candidate.parent, fingerprint(first))
  assert.deepEqual(candidate.rules[0], first.rules[0])
  assert.equal(first.rules.length, 1)
  assert.equal(changes[0].prior, 'parallel')
  assert.deepEqual(changes[0].scores.map(r => r.mode), ['solo', 'parallel', 'review'])
  assert.equal(organize(independent, { ...approved, policy: candidate }).mode, 'solo')
  assert.equal(organize(independent, { ...approved, policy: candidate, requiredReview: true }).mode, 'review')
  // Re-learning this shape must now include the learned solo arm, not just the original parallel arm.
  assert.throws(() => proposePolicy(candidate, rows.filter(r => r.mode !== 'solo')), /INSUFFICIENT_COMPARISONS/)
  assert.equal(proposePolicy(candidate, rows).changes[0].prior, 'solo')
})

test('both evaluation groups need complete, distinct, verified and comparable pairs', () => {
  const id = fingerprint('synthetic-candidate')
  for (const change of [
    g => g.replay.pop(), g => g.blind.pop(), g => g.blind.push(g.blind[0]),
    g => { g.replay[0].after.policyId = root },
    g => { g.replay[0].after.verified = false },
    g => { g.replay[0].before.duplicateCount = 1 },
    g => { g.blind[0].after.failStop = true },
    g => { g.blind[0].after.elapsedMs = limits.maxTaskMs + 1 },
    g => { g.blind[0].before.tokens = limits.maxTaskTokens + 1 },
    g => { g.blind[0].after.model = fingerprint('other') },
    g => { g.blind[0].before.contract = fingerprint('other') },
    g => { g.blind[0].after.comparison = g.replay[0].after.comparison },
    g => { g.blind[0].after.evidence = g.replay[0].before.evidence },
    g => { g.blind[0].after.shape = 'independent' },
    g => { Object.assign(g.blind[0].after, { total: 5, correct: 5 }) },
    g => { g.blind[0].before.comparison = g.blind[0].after.comparison = g.replay[0].before.comparison },
  ]) {
    const groups = comparisons(id)
    change(groups)
    assert.throws(() => evaluate(groups, root, id), /HISTORY_|ORGANIZATION_/)
  }
})

test('quality, tail latency, cost, accepted throughput, retention and material benefit each gate promotion', () => {
  const id = fingerprint('synthetic-candidate')
  const lose = r => Object.assign(r, { pass: false, correct: 3 })
  for (const [gate, change] of [
    ['quality', rows => rows.slice(0, 3).forEach(r => lose(r.after))],
    ['latency', rows => { rows[0].after.elapsedMs = 116 }],
    ['cost', rows => rows.forEach(r => { r.after.tokens = 106 })],
    ['accepted', rows => rows.forEach(r => {
      Object.assign(r.before, { pass: true, correct: 4 })
      Object.assign(r.after, { elapsedMs: 110, tokens: 90 })
    })],
    ['retained', rows => lose(rows[3].after)],
    ['benefit', rows => rows.forEach(r => Object.assign(r.before, { pass: true, correct: 4 }))],
  ]) {
    const groups = comparisons(id)
    change(groups.blind)
    const result = evaluate(groups, root, id)
    assert.equal(result.comparisons[0].passed, true, gate)
    assert.equal(result.comparisons[1].checks[gate], false, gate)
    assert.equal(result.eligible, false, gate)
  }
})

test('shape is a scalar vocabulary entry in both the learned lesson and the stored rule', () => {
  assert.throws(() => lesson({ ...training()[0], shape: ['local'] }), /INVALID_LESSON/)
  const policy = structuredClone(proposePolicy(initialPolicy, training()).candidate)
  policy.rules[0].shape = ['local']
  assert.throws(() => validatePolicy(policy), /BAD_RULE/)
})

test('exact 15% p95 and 5% mean cost increases stay within the inclusive limits', () => {
  const id = fingerprint('synthetic-candidate')
  const groups = comparisons(id)
  groups.replay[0].after.elapsedMs = 115
  // Non-integral means (700/9 and 735/9) must not move a boundary by rounding.
  for (const [i, pair] of groups.blind.entries()) {
    pair.before.tokens = i === 0 ? 60 : 80
    pair.after.tokens = i === 0 ? 63 : 84
  }
  const result = evaluate(groups, root, id)
  assert.equal(result.comparisons[0].checks.latency, true)
  assert.equal(result.comparisons[1].checks.cost, true)
  assert.equal(result.eligible, true)
})

test('exactly 95% throughput is sufficient, but exactly 5% improvement alone is insufficient', () => {
  const id = fingerprint('synthetic-candidate')
  const groups = comparisons(id)
  for (const { before, after } of groups.replay) {
    Object.assign(before, { elapsedMs: 1805, pass: true, correct: 4 })
    Object.assign(after, { elapsedMs: 1900, tokens: 90 })
  }
  for (const { before, after } of groups.blind) {
    Object.assign(before, { elapsedMs: 231, pass: true, correct: 4 })
    Object.assign(after, { elapsedMs: 220, tokens: 95 })
  }
  const result = evaluate(groups, root, id)
  assert.equal(result.comparisons[0].checks.accepted, true)
  assert.equal(result.comparisons[0].passed, true)
  assert.equal(result.comparisons[1].checks.benefit, false)
  assert.equal(result.eligible, false)
})

test('proposal verification and inserts are atomic, and only projected lessons enter append-only storage', t => {
  const { db, history } = isolated(t)
  const count = () => db.prepare('SELECT count(*) AS n FROM org_cases').get().n
  const original = history.status()
  for (const edits of [
    { verified: false }, { failStop: true }, { failStop: undefined }, { duplicateCount: 1 },
    { contract: fingerprint('other') }, { policyId: fingerprint('other') }, { model: fingerprint('other') },
    { tokens: limits.maxTaskTokens + 1 }, { elapsedMs: limits.maxTaskMs + 1 },
  ]) {
    const rows = training()
    Object.assign(rows.at(-1), edits)
    assert.throws(() => history.propose(rows), undefined, JSON.stringify(edits))
    assert.deepEqual(history.status(), original)
    assert.equal(count(), 0)
  }
  const rows = training()
  assert.throws(() => history.propose([...rows, rows[0]]))
  assert.throws(() => history.propose(rows.slice(0, -1)))
  assert.equal(count(), 0)
  assert.deepEqual(history.audit().map(x => x.action), ['baseline'])
  const sentinel = 'synthetic-omit-this-body'
  const proposed = history.propose(rows.map(r => ({ ...r, answer: sentinel, prompt: sentinel, sender: sentinel })))
  assert.equal(history.status().active, root)
  assert.equal(history.status().stage, 'comparison')
  assert.deepEqual(history.version(proposed.id), proposed.candidate)
  assert.equal(count(), rows.length)
  for (const table of ['org_cases', 'org_versions', 'org_log', 'org_verified']) {
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM ' + table).all()).includes(sentinel), false)
    assert.throws(() => db.exec('DELETE FROM ' + table), /append only/)
    assert.throws(() => db.exec('UPDATE ' + table + ' SET rowid=rowid'), /append only/)
  }
  assert.throws(() => history.propose(rows), /NOT_READY/)
  assert.throws(() => history.lease(fingerprint('too-early')), /STOP_AND_REVIEW/)
})

test('replay must use the learned input set and fresh evidence, and the blind set must remain disjoint', t => {
  const { history } = isolated(t)
  const { id } = history.propose(training())
  const state = history.status()
  for (const change of [
    g => { g.replay[0].before.comparison = g.replay[0].after.comparison = fingerprint('not-trained') },
    g => { g.blind[1].before.comparison = g.blind[1].after.comparison = g.replay[1].before.comparison },
    g => { g.replay[0].before.evidence = training()[0].evidence },
    g => { for (const pair of [...g.replay, ...g.blind]) pair.before.model = pair.after.model = fingerprint('another-model') },
  ]) {
    const groups = comparisons(id)
    change(groups)
    assert.throws(() => history.publish(groups))
    assert.deepEqual(history.status(), state)
    assert.deepEqual(history.audit().map(r => r.action), ['baseline', 'proposed'])
  }
})

test('a failed blind retention check rejects the candidate without activating it or reopening the same trial', t => {
  const { history } = isolated(t)
  const { id } = history.propose(training())
  const groups = comparisons(id)
  Object.assign(groups.blind.at(-1).after, { pass: false, correct: 3 })
  const result = history.publish(groups)
  assert.equal(result.eligible, false)
  assert.equal(result.comparisons[1].checks.retained, false)
  assert.equal(history.status().stage, 'rejected')
  assert.equal(history.status().active, root)
  assert.equal(history.audit().at(-1).action, 'rejected')
  assert.throws(() => history.publish(comparisons(id)))
  assert.throws(() => history.lease(trial(id, 3).request))
  assert.throws(() => history.propose(training()))
})

test('accepted canaries are single-use, serialized and automatically close at the fixed budget', t => {
  const { history } = isolated(t)
  const id = canary(history)
  const a = trial(id, 3), b = trial(id, 4)
  assert.throws(() => history.publish(comparisons(id)))
  assert.equal(fingerprint(history.lease(a.request)), id)
  assert.throws(() => history.lease(a.request))
  assert.throws(() => history.lease(b.request))
  assert.throws(() => history.observe(b.request, b.result), /UNEXPECTED_RESULT/)
  assert.equal(history.status().pending, a.request)
  assert.equal(history.observe(a.request, a.result), true)
  assert.throws(() => history.observe(a.request, a.result))
  assert.throws(() => history.lease(a.request))
  history.lease(b.request)
  assert.equal(history.observe(b.request, b.result), true)
  const state = history.status()
  assert.equal(state.stage, 'rolled-back')
  assert.equal(state.active, root)
  assert.equal(state.spent, limits.maxCanary)
  assert.equal(state.pending, null)
  assert.equal(history.audit().at(-1).code, 'budget-closed')
  assert.deepEqual(history.audit().map(r => r.action),
    ['baseline', 'proposed', 'canary', 'lease', 'accepted', 'lease', 'accepted', 'rollback'])
  assert.throws(() => history.lease(trial(id, 5).request))
})

test('degradation or missing proof triggers immediate rollback instead of accepting or retrying the result', t => {
  for (const edits of [
    null, { verified: false }, { failStop: true }, { failStop: undefined }, { duplicateCount: 1 },
    { pass: false, correct: 3 }, { correct: 3 }, { elapsedMs: limits.maxTaskMs + 1 },
    { tokens: limits.maxTaskTokens + 1 }, { policyId: root }, { contract: fingerprint('other') },
    { model: fingerprint('other') }, { comparison: fingerprint('other') }, { evidence: 'invalid' },
    { evidence: undefined }, { evidence: training()[0].evidence }, { evidence: row('replay', 3, 'review').evidence },
  ]) {
    const { history } = isolated(t)
    const id = canary(history)
    const { request, result } = trial(id, 3)
    history.lease(request)
    assert.equal(history.observe(request, edits ? { ...result, ...edits } : null), false, JSON.stringify(edits))
    assert.equal(history.status().active, root)
    assert.equal(history.status().stage, 'rolled-back')
    assert.equal(history.status().pending, null)
    assert.equal(history.audit().at(-1).code, 'degraded-or-unknown')
    assert.throws(() => history.observe(request, result))
    assert.throws(() => history.lease(trial(id, 4).request))
  }
})

test('a receipt already consumed by another request cannot validate a second execution', t => {
  const { history } = isolated(t)
  const id = canary(history)
  const a = trial(id, 3), b = trial(id, 4)
  history.lease(a.request)
  assert.equal(history.observe(a.request, a.result), true)
  history.lease(b.request)
  assert.equal(history.observe(b.request, { ...b.result, evidence: a.result.evidence }), false)
  assert.equal(history.audit().filter(r => r.action === 'accepted').length, 1)
  assert.equal(history.audit().at(-1).code, 'degraded-or-unknown')
})

test('reopening a temporary ledger preserves proposals, pending work, audit and operator rollback within scope', t => {
  const directory = mkdtempSync(join(tmpdir(), 'peer-node-org-unit-'))
  let db
  t.after(() => {
    db?.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const reopen = () => {
    db?.close()
    db = new DatabaseSync(join(directory, 'synthetic.sqlite'))
    return organizationHistory(db, boundary)
  }
  let history = reopen()
  assert.throws(() => organizationHistory(db, { scope: 'invalid', contract }), /BOUNDARY/)
  assert.throws(() => history.version(fingerprint('unrecorded-version')), /CORRUPT_POLICY/)
  const { id, candidate } = history.propose(training())
  history = reopen()
  assert.deepEqual(history.version(id), candidate)
  assert.equal(history.status().stage, 'comparison')
  assert.throws(() => organizationHistory(db, { scope: fingerprint('other'), contract }), /WRONG_SCOPE/)
  assert.throws(() => organizationHistory(db, { scope, contract: fingerprint('other') }), /WRONG_SCOPE/)
  assert.equal(history.publish(comparisons(id)).eligible, true)
  const { request, result } = trial(id, 3)
  history.lease(request)
  const log = history.audit()
  history = reopen()
  assert.deepEqual(history.audit(), log)
  assert.equal(history.status().pending, request)
  assert.throws(() => history.lease(request))
  assert.equal(history.observe(request, result), true)
  history = reopen()
  assert.throws(() => history.lease(request))
  const next = trial(id, 4)
  history.lease(next.request)
  history.rollback(fingerprint('synthetic-operator-stop'))
  history = reopen()
  assert.equal(history.status().active, root)
  assert.equal(history.status().pending, null)
  assert.equal(history.audit().at(-1).code, 'operator-stop')
  assert.throws(() => history.observe(next.request, next.result))
  assert.throws(() => history.rollback(fingerprint('repeat')))
})
