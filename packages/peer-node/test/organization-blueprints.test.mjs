// Synthetic, in-memory planning tests only. No queue, model or real task data.
import assert from 'node:assert/strict'
import test from 'node:test'
import { formation, knowledgeForPolicy } from '../lib/organization-blueprints.mjs'
import { fingerprint, initialPolicy, proposePolicy } from '../lib/organization-policy.mjs'

const contract = fingerprint('synthetic-blueprint-contract')
const goalRef = fingerprint('synthetic-blueprint-goal')
const sentinel = 'private-test-payload-must-not-travel'
const item = (id, module, dependsOn = [], edits = {}) => ({
  id, module, dependsOn, requires: ['classify'], tools: [], text: sentinel, ...edits,
})
const recipe = (id, edits = {}) => ({
  id, revision: 2, domains: ['sorting'], capabilities: ['classify'], tools: [],
  verified: true, available: true, ...edits,
})
const worker = recipe('worker')
const reviewer = recipe('reviewer', { capabilities: ['classify', 'review'] })
const single = [item('x', 'one')]
const parallel = [item('x', 'one'), item('y', 'two')]
const independent = ['a', 'b', 'c', 'd'].map(id => item(id, id))
const options = (items, edits = {}) => ({
  task: { domain: 'sorting', items, prompt: sentinel }, goalRef, contract,
  recipes: [worker, reviewer], capacity: 4, roleLimit: 4, allowedTools: [], ...edits,
})
const plan = (items, edits) => formation(options(items, edits))
const source = (i, mode, pass, shape = 'local') => ({
  contract, shape, mode, pass, evidence: fingerprint(['synthetic-evidence', shape, mode, i]),
  comparison: fingerprint(['synthetic-input', shape, i]), correct: pass ? 2 : 1, total: 2,
  elapsedMs: 10, tokens: 25, verified: true, duplicateCount: 0, failStop: false,
  answer: sentinel, sender: sentinel, session: sentinel,
})
function localIndex() {
  const records = Array.from({ length: 21 }, (_, i) => [
    source(i, 'review', i < 11), source(i, 'solo', i < 3),
  ]).flat()
  const { candidate: policy } = proposePolicy(initialPolicy, records)
  records.push(source(0, 'review', false, 'independent'))
  const knowledge = knowledgeForPolicy({ contract, policy, records })
  const lookup = {
    policyId: fingerprint(policy), shape: 'local', mode: 'review', reuse: policy.rules[0].examples,
  }
  return { records, policy, knowledge, lookup }
}

test('every projection is immutable advice, never an execution grant or a transport identity', () => {
  for (const items of [single, parallel, independent]) {
    const p = plan(items, {
      grantsExecution: true, acceptance: 'self',
      recipes: [recipe('one', { grantsExecution: true, nativeId: sentinel })],
    })
    assert.equal(p.schema, 'peernode.formation/1')
    assert.equal(p.contract, contract)
    assert.equal(p.goalRef, goalRef)
    assert.equal(p.grantsExecution, false)
    assert.equal(p.acceptance, 'independent')
    assert.ok(p.roles.every(r => r.temporary && !('nativeId' in r) && !('grantsExecution' in r)))
    assert.equal(JSON.stringify(p).includes(sentinel), false)
    assert.throws(() => { p.grantsExecution = true }, TypeError)
    assert.throws(() => p.roles[0].tools.push('extra'), TypeError)
    assert.throws(() => p.output.pop(), TypeError)
  }
})

test('role selection prefers verified, available specialists and returns only the skills and tools required', () => {
  const items = [
    item('i', 'one', [], { requires: ['classify', 'extract'], tools: ['read'] }),
    item('j', 'one', [], { requires: ['extract'], tools: ['parse', 'read'] }),
  ]
  const common = { tools: ['read', 'parse'], capabilities: ['classify', 'extract'] }
  const catalog = [
    recipe('broad', { ...common, capabilities: ['extract', 'classify', 'publish'] }),
    recipe('extraTool', { ...common, tools: ['read', 'parse', 'write'] }),
    recipe('offline', { ...common, available: false }),
    recipe('a-unverified', { ...common, verified: false }),
    recipe('a-other', { ...common, domains: ['other'] }),
    recipe('z-fit', common), recipe('n-fit', { ...common, revision: 7 }),
  ]
  const settings = { recipes: catalog, allowedTools: ['read', 'parse', 'write'] }
  const result = plan(items, settings)
  assert.deepEqual(result, plan(items, { ...settings, recipes: [...catalog].reverse() }))
  assert.equal(result.roles[0].template, 'n-fit')
  assert.equal(result.roles[0].revision, 7)
  assert.deepEqual(result.roles[0].skills, ['classify', 'extract'])
  assert.deepEqual(result.roles[0].tools, ['parse', 'read'])
  const broad = plan(items, { ...settings, recipes: [catalog[0]] })
  assert.deepEqual(broad.roles[0].skills, ['classify', 'extract'])
  const extra = plan(items, { ...settings, recipes: [catalog[1]] })
  assert.deepEqual(extra.roles[0].tools, ['parse', 'read'])
  items[0].requires.push('new')
  assert.deepEqual(result.roles[0].skills, ['classify', 'extract'])
})

test('unknown recipes, split capabilities and missing host tool approval fail closed', () => {
  const items = [item('x', 'one', [], { tools: ['read'] })]
  const reader = recipe('reader', { tools: ['read'] })
  assert.throws(() => plan(items, { recipes: [reader] }), /UNAUTHORIZED_TOOL/)
  for (const recipes of [
    [worker], [{ ...reader, verified: false }],
    [{ ...reader, available: false }], [{ ...reader, domains: ['other'] }],
    [worker, { ...reader, capabilities: ['extract'] }],
  ]) {
    assert.throws(() => plan(items, { recipes, allowedTools: ['read'] }), /NO_AUTHORIZED_RECIPE/)
  }
  for (const recipes of [
    [worker, worker], [{ ...worker, id: 'bad id' }], [{ ...worker, revision: 0 }],
    [{ ...worker, capabilities: ['classify', 'classify'] }], [{ ...worker, available: 'yes' }],
  ]) assert.throws(() => plan(single, { recipes }), /BLUEPRINT_RECIPE/)
})

test('input bounds, unique IDs, explicit skills and acyclic dependencies are checked before planning', () => {
  for (const edits of [
    { goalRef: 'none' }, { contract: '' }, { capacity: 0 }, { capacity: 3.5 }, { roleLimit: 65 },
    { requiredReview: 1 }, { recipes: [] }, { allowedTools: ['duplicate', 'duplicate'] },
  ]) assert.throws(() => plan(single, edits), /BLUEPRINT_BOUNDARY/)
  assert.throws(() => plan([]), /BLUEPRINT_SCOPE/)
  assert.throws(() => plan(Array.from({ length: 65 }, (_, i) => item('x' + i, 'one'))), /BLUEPRINT_SCOPE/)
  assert.throws(() => plan([item('x', 'one'), item('x', 'two')]), /DUPLICATE_ITEM/)
  for (const edits of [
    { module: 'bad module' }, { requires: [] }, { requires: ['a', 'a'] }, { requires: Array(1) },
    { tools: ['bad tool'] }, { tools: Array(1) }, { dependsOn: ['a', 'a'] }, { dependsOn: Array(1) },
  ]) assert.throws(() => plan([item('x', 'one', [], edits)]), /BLUEPRINT_ITEM/)
  assert.throws(() => plan([item('x', 'one', ['x'])]), /ABSENT_INPUT/)
  assert.throws(() => plan([item('x', 'one', ['unknown'])]), /ABSENT_INPUT/)
  assert.throws(() => plan([item('a', 'one', ['b']), item('b', 'one', ['a'])]), /BLUEPRINT_CYCLE/)
  // Item DAG is valid, but a single role per module would create a circular wait.
  assert.throws(() => plan([item('a', 'one'), item('b', 'two', ['a']), item('c', 'one', ['b'])]), /INTERLEAVED_MODULES/)
})

test('two modules stay parallel when independent, and pass only referenced keys when ordered', () => {
  const concurrent = plan(parallel)
  assert.equal(concurrent.mode, 'parallel')
  assert.equal(concurrent.maxInFlight, 2)
  assert.deepEqual(concurrent.edges, [])
  const p = plan([
    item('down', 'alpha', ['z']), item('other', 'alpha', ['z']),
    item('z', 'zulu'), item('unrelated', 'zulu'),
  ])
  assert.equal(p.shape, 'dependent')
  assert.equal(p.mode, 'contract')
  assert.equal(p.maxInFlight, 1)
  assert.deepEqual(p.roles.map(r => r.assigned), [['z', 'unrelated'], ['down', 'other']])
  assert.deepEqual(p.edges, [{ from: 'w1', to: 'w2', keys: ['z'] }])
  assert.deepEqual(p.roles[1].input, ['z'])
  assert.deepEqual(p.roles[1].depends, ['w1'])
})

test('four-module fork and join preserve topological order, exact contracts and role budget', () => {
  const items = [
    item('final', 'join', ['a2', 'b1']), item('a2', 'left', ['a1']),
    item('a1', 'left', ['raw']), item('ignored', 'start'), item('raw', 'start'),
    item('b1', 'right', ['raw']),
  ]
  const p = plan(items, { capacity: 2 })
  assert.equal(p.shape, 'dag')
  assert.equal(p.mode, 'modules')
  assert.equal(p.recommendationOnly, true)
  assert.equal(p.maxInFlight, 2)
  const owner = key => p.roles.find(r => r.assigned.includes(key))
  assert.deepEqual(owner('a1').assigned, ['a1', 'a2'])
  assert.deepEqual(owner('final').input, ['a2', 'b1'])
  assert.deepEqual(p.roles.flatMap(r => r.assigned).sort(), items.map(i => i.id).sort())
  assert.deepEqual(p.output, p.roles.map(r => r.id))
  const edges = p.edges.map(e => [e.from, e.to, e.keys]).sort()
  assert.deepEqual(edges, [
    [owner('raw').id, owner('a1').id, ['raw']], [owner('raw').id, owner('b1').id, ['raw']],
    [owner('a2').id, owner('final').id, ['a2']], [owner('b1').id, owner('final').id, ['b1']],
  ].sort())
  assert.throws(() => plan(items, { roleLimit: 3 }), /ROLE_BUDGET/)
  assert.throws(() => plan(items, { requiredReview: true }), /UNVALIDATED_SHAPE/)
  assert.throws(() => plan(items, { baseline: 'solo' }), /UNVALIDATED_SHAPE/)
  assert.throws(() => plan(items, { baseline: 'review' }), /UNVALIDATED_SHAPE/)
})

test('three module specialists receive only their own tool subset, including on a transitive join', () => {
  const items = [
    item('answer', 'output', ['count', 'check'], { requires: ['assemble'], tools: ['compose'] }),
    item('check', 'quality', ['count'], { requires: ['validate'], tools: ['inspect'] }),
    item('count', 'input', [], { requires: ['aggregate'], tools: ['sum'] }),
  ]
  const recipes = items.map(i => recipe(i.module, { tools: [...i.tools, 'extra'], capabilities: i.requires }))
  const allowedTools = ['compose', 'inspect', 'sum', 'extra']
  const p = plan(items, { recipes, allowedTools })
  assert.equal(p.roles.length, 3)
  for (const i of items) {
    const role = p.roles.find(r => r.assigned.includes(i.id))
    assert.equal(role.template, i.module)
    assert.deepEqual(role.skills, i.requires)
    assert.deepEqual(role.tools, i.tools)
    assert.deepEqual(role.input, [...i.dependsOn].sort())
    assert.deepEqual(p.edges.filter(edge => edge.to === role.id).flatMap(edge => edge.keys).sort(), role.input)
  }
  assert.throws(() => plan(items, { recipes, allowedTools: ['compose', 'sum'] }), /UNAUTHORIZED_TOOL/)
  assert.throws(() => plan(items, { recipes: recipes.slice(1), allowedTools }), /NO_AUTHORIZED_RECIPE/)
})

test('the maximum supported graph keeps all 64 roles distinct even with one reusable template', () => {
  const items = Array.from({ length: 64 }, (_, i) => item('a' + i, 'module' + i, i ? ['a' + (i - 1)] : []))
  const p = plan([...items].reverse(), { recipes: [worker], capacity: 1, roleLimit: 64 })
  assert.equal(new Set(p.roles.map(r => r.id)).size, 64)
  assert.equal(p.edges.length, 63)
  assert.equal(p.maxInFlight, 1)
  assert.equal(p.grantsExecution, false)
  assert.ok(p.roles.every(r => r.template === worker.id && r.temporary))
  assert.throws(() => plan(items, { roleLimit: 63 }), /ROLE_BUDGET/)
})

test('required review keeps separate roles, full first-pass input and independent external acceptance', () => {
  const p = plan(parallel, { requiredReview: true, baseline: 'solo' })
  assert.equal(p.mode, 'review')
  assert.equal(p.maxInFlight, 1)
  assert.deepEqual(p.roles.map(r => r.template), ['worker', 'reviewer'])
  assert.deepEqual(p.roles.map(r => r.skills), [['classify'], ['classify', 'review']])
  assert.deepEqual(p.roles.map(r => r.assigned), [['x', 'y'], ['x', 'y']])
  assert.deepEqual(p.edges, [{ from: 'w1', to: 'w2', keys: ['x', 'y'] }])
  assert.deepEqual(p.output, ['w2'])
  assert.equal(p.acceptance, 'independent')
  assert.equal(p.grantsExecution, false)
  const explicit = plan([item('x', 'one', [], { requires: ['review'] })], { requiredReview: true })
  assert.deepEqual(explicit.roles[1].skills, ['review'])
  assert.throws(() => plan(parallel, { roleLimit: 1, requiredReview: true }), /ROLE_LIMIT/)
  assert.throws(() => plan(parallel, { requiredReview: true, recipes: [worker] }), /NO_AUTHORIZED_RECIPE/)
})

test('private local recall exposes only selected accepted evidence and bounded same-shape failure references', () => {
  const { records, policy, knowledge, lookup } = localIndex()
  const failures = records.filter(r => !r.pass && r.shape === 'local' && r.mode === 'review')
    .map(r => r.evidence).sort().slice(0, 8)
  const expected = { accepted: policy.rules[0].examples, failures }
  assert.equal(expected.accepted.length, 8)
  assert.equal(failures.length, 8)
  assert.deepEqual(knowledge.recall(lookup), expected)
  const reversed = knowledgeForPolicy({ contract, policy, records: [...records].reverse() })
  assert.deepEqual(reversed.recall(lookup), expected)
  const reduced = knowledgeForPolicy({ contract, policy, records: records.filter(r => r.pass) })
  assert.deepEqual(reduced.recall(lookup), { accepted: expected.accepted, failures: [] })
  records.length = 0
  const p = plan(single, { policy, knowledge })
  assert.equal(p.mode, 'review')
  assert.equal(p.policyId, lookup.policyId)
  assert.deepEqual(p.cases, expected)
  assert.equal(JSON.stringify(p).includes(sentinel), false)
  assert.throws(() => p.cases.failures.pop(), TypeError)
  assert.throws(() => p.cases.accepted.push('unverified'), TypeError)
  assert.deepEqual(plan(single, { policy, knowledge, requiredReview: true }).cases.accepted, [])
  assert.deepEqual(plan(single, { policy, knowledge, baseline: 'solo' }).cases.accepted, [])
  const unsupported = plan(independent, { policy, knowledge })
  assert.deepEqual(unsupported.cases, { accepted: [], failures: [] })
  assert.equal(unsupported.policyId, fingerprint(initialPolicy))
  assert.equal(unsupported.recommendationOnly, true)
})

test('records require a matching contract, independent verification and a successful matching example', () => {
  const { records, policy, lookup } = localIndex()
  const build = sourceRecords => knowledgeForPolicy({ contract, policy, records: sourceRecords })
  assert.throws(() => build(Array(10001)), /BLUEPRINT_SOURCE/)
  assert.throws(() => build([...records, records[0]]))
  for (const edit of [
    { contract: fingerprint('other') }, { verified: false }, { failStop: true },
    { failStop: undefined }, { duplicateCount: 1 },
  ]) assert.throws(() => build([{ ...records[0], ...edit }, ...records.slice(1)]), /BLUEPRINT_SOURCE/)
  const example = lookup.reuse[0]
  assert.throws(() => build(records.filter(r => r.evidence !== example)), /UNVERIFIED_RECALL/)
  for (const edit of [{ mode: 'solo' }, { pass: false, correct: 1 }, { shape: 'independent' }]) {
    assert.throws(() => build(records.map(r => r.evidence === example ? { ...r, ...edit } : r)), /UNVERIFIED_RECALL/)
  }
})

test('local knowledge is scoped to the policy, contract, shape and mode, with no implicit fallback', () => {
  const { knowledge, policy, lookup, records } = localIndex()
  assert.throws(() => plan(single, { policy }), /MISSING_RECALL/)
  assert.throws(() => plan(single, { knowledge }), /CONTRACT_MISMATCH/)
  assert.throws(() => plan(single, { policy, knowledge, contract: fingerprint('elsewhere') }), /CONTRACT_MISMATCH/)
  assert.throws(() => knowledge.recall({ ...lookup, policyId: fingerprint('elsewhere') }), /POLICY/)
  assert.throws(() => knowledge.recall({ ...lookup, reuse: [sentinel] }), /POLICY/)
  const failed = records.find(r => r.mode === 'review' && !r.pass)
  for (const edit of [
    { reuse: [failed.evidence] }, { reuse: [fingerprint('unknown')] }, { shape: 'independent' }, { mode: 'solo' },
  ]) assert.throws(() => knowledge.recall({ ...lookup, ...edit }), /MISSING_CASE|POLICY/)
  const empty = knowledgeForPolicy({ contract, policy: initialPolicy, records: [] })
  assert.deepEqual(plan(single, { knowledge: empty }).cases, { accepted: [], failures: [] })
})

test('a lookalike provider cannot introduce unreviewed text, even with matching contract and policy references', () => {
  const { policy, knowledge } = localIndex()
  let called = false
  const lookalike = Object.freeze({
    contract: knowledge.contract, policyId: knowledge.policyId,
    recall: () => { called = true; return { accepted: [sentinel], failures: [] } },
  })
  assert.throws(() => plan(single, { policy, knowledge: lookalike }), /CONTRACT_MISMATCH/)
  assert.equal(called, false)
  assert.equal(Object.isFrozen(knowledge), true)
})

test('a recall is pinned to at most eight distinct, dense references from the policy snapshot', () => {
  const { policy, records, lookup } = localIndex()
  const mutable = structuredClone(policy)
  const knowledge = knowledgeForPolicy({ contract, policy: mutable, records })
  const additional = records.find(r => r.mode === 'review' && r.pass && !lookup.reuse.includes(r.evidence))
  assert.ok(additional)
  const first = lookup.reuse[0]
  const read = reuse => knowledge.recall({ ...lookup, reuse })
  assert.throws(() => read(Array(1)), /BLUEPRINT_POLICY/)
  assert.throws(() => read([first, first]), /BLUEPRINT_POLICY/)
  assert.throws(() => read([...lookup.reuse, additional.evidence]), /BLUEPRINT_POLICY/)
  assert.throws(() => read([additional.evidence]), /MISSING_CASE/)
  // Changes in the caller's original object cannot widen a previously built local index.
  mutable.rules[0].examples[0] = additional.evidence
  assert.throws(() => read([additional.evidence]), /MISSING_CASE/)
  assert.deepEqual(read([first]).accepted, [first])
  assert.deepEqual(read([]), { accepted: [], failures: read(lookup.reuse).failures })
  assert.equal(read([]).failures.length, 8)
})

const pressure = {
  stable: true, saturated: true, qualityStable: true, queueGrowthWindows: 2,
  observed: 30, evidence: fingerprint('synthetic-pressure'),
}

test('only stable saturated queues and stable quality can lower WIP once, never raise it or weaken review', () => {
  for (const signal of [
    null, { utilization: 1, queueGrowthWindows: 8, observed: 200 },
    ...[{ stable: false }, { saturated: false }, { qualityStable: false }, { qualityStable: undefined },
      { observed: 29 }, { observed: '30' }, { observed: Infinity }, { observed: 30.5 },
      { queueGrowthWindows: 1 }, { queueGrowthWindows: '2' }, { queueGrowthWindows: 2.5 },
      { evidence: 'missing' }].map(edit => ({ ...pressure, ...edit })),
  ]) {
    const p = plan(independent, { pressure: signal })
    assert.equal(p.maxInFlight, 4)
    assert.equal(p.pressureEvidence, null)
  }
  const once = plan(independent, { pressure: { ...pressure, queueGrowthWindows: 20, observed: 300 } })
  assert.equal(once.maxInFlight, 3)
  assert.equal(once.pressureEvidence, pressure.evidence)
  assert.equal(plan(independent, { pressure, capacity: 2 }).maxInFlight, 1)
  assert.equal(plan(parallel, { pressure }).maxInFlight, 1)
  const fixed = plan(parallel, { pressure, requiredReview: true })
  assert.equal(fixed.maxInFlight, 1)
  assert.equal(fixed.pressureEvidence, null)
  assert.equal(fixed.mode, 'review')
  assert.equal(fixed.grantsExecution, false)
})
