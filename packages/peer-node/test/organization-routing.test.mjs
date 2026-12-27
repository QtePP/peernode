// Synthetic policy-boundary tests only. No production tasks, held-out
// reports, credentials, model, provider or private work history are loaded.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fingerprint as hash } from '../lib/organization-policy.mjs'
import { fitRoutes, openRouteBook, recommendRoute, routeFeatures, routeOptions, routingLimits } from '../lib/organization-routing.mjs'

const scope = hash('synthetic host study')
const skill = hash('synthetic typed extraction')
const contract = hash('synthetic reducer')
const available = ['shared', 'team', 'solo']
const feature = (patch = {}) => routeFeatures({ skill, workUnits: 1, independent: false, ...patch })
const single = feature()
const parallel = feature({ workUnits: 4, independent: true })
const linked = feature({ workUnits: 2 })
const shared = feature({ sharedContract: contract })
const mandatory = feature({ requiredReview: true, sharedContract: contract })

// The callback substitutes only for trusted, independently graded
// measurements. The router, version fingerprints and SQLite log are real.
function measurements(features, vary = () => ({}), n = 8, source = 'fixture') {
  return Array.from({ length: n }, (_, i) => {
    const caseRef = hash([source, features, i])
    return routeOptions(features).map(route => {
      const patch = vary(route, i)
      const pass = patch.pass ?? true
      return {
        scope, caseRef, features, route, verified: true, independentGrade: true, duplicates: 0,
        failedStop: false, evidence: hash([caseRef, route]), calls: { solo: 1, team: 2, shared: 0 }[route],
        total: 4, correct: pass ? 4 : 3, pass, ms: 100, tokens: route === 'shared' ? 0 : 100,
        ...patch,
      }
    })
  }).flat()
}
const teamWin = route => route === 'team' ? { ms: 80 } : {}
const fit = records => fitRoutes({ scope, records })
const advice = (policy, features, roles = available) => recommendRoute({
  scope, features, policy, requiredVersion: policy?.id, available: roles,
})
const rejected = fn => assert.throws(fn, /ROUTING_/)
function memory(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, book: openRouteBook(db, { scope }) }
}
const request = (version, features = single) => ({ version, features, available })

test('unseen work stays solo even when a team and a reducer are available', () => {
  const trained = fit(measurements(parallel, teamWin))
  assert.equal(advice(trained, parallel).route, 'team')
  for (const features of [single, linked, shared, feature({ workUnits: 4, independent: true, skill: hash('unrelated') })]) {
    for (const policy of [null, trained]) {
      const x = advice(policy, features)
      assert.equal(x.route, 'solo')
      assert.equal(x.why, 'unseen-profile')
      assert.equal(x.support, 0)
      assert.deepEqual(x.cases, [])
      assert.equal(x.grantsExecution, false)
    }
  }
  assert.throws(() => advice(trained, single, ['team', 'shared']), /REVIEW_REQUIRED/)
})

test('the host review constraint cannot be weakened by old evidence or capability fallback', () => {
  const policy = fit(measurements(shared))
  assert.equal(advice(policy, shared).route, 'shared')
  assert.deepEqual(routeOptions(mandatory), ['team'])
  for (const p of [null, policy, fit(measurements(mandatory))]) {
    const choice = advice(p, mandatory)
    assert.equal(choice.route, 'team')
    assert.equal(choice.why, 'mandatory-review')
    assert.equal(choice.grantsExecution, false)
    assert.throws(() => advice(p, mandatory, ['solo', 'shared']), /REVIEW_REQUIRED/)
  }
  assert.throws(() => advice(policy, shared, ['solo', 'team']), /REVIEW_REQUIRED/)
  const team = fit(measurements(parallel, teamWin))
  assert.throws(() => advice(team, parallel, ['solo']), /REVIEW_REQUIRED/)
  for (const roles of [[], ['team', 'team'], ['unknown'], null]) rejected(() => advice(team, parallel, roles))
})

test('weak gains cannot pool across unrelated skills, layouts or versions of an aggregation contract', () => {
  const weak = (route, i) => ({ pass: route === 'team' || i !== 0 })
  const policy = fit([single, linked, parallel, feature({ skill: hash('second skill') })]
    .flatMap(features => measurements(features, weak, 20)))
  assert.equal(policy.rules.length, 4)
  for (const rule of policy.rules) {
    assert.equal(rule.route, 'solo')
    assert.equal(rule.scores[0].newWins, 1)
    assert.ok(rule.scores[0].reasons.includes('insufficient-gain'))
  }
  const contractFit = fit(measurements(shared))
  assert.equal(advice(contractFit, feature({ sharedContract: hash('updated contract') })).route, 'solo')
})

test('insufficient pairs never promote a route, even with a perfect zero-model contract', () => {
  assert.equal(routingLimits.minimumPairs, 6)
  for (const n of [1, 5]) {
    for (const features of [parallel, shared]) {
      const rule = fit(measurements(features, teamWin, n)).rules[0]
      assert.equal(rule.route, 'solo')
      assert.ok(rule.scores.every(s => s.reasons.includes('too-few-pairs')))
    }
  }
  assert.equal(fit(measurements(shared, teamWin, 6)).rules[0].route, 'shared')
  const none = fit(measurements(single, route => ({ pass: false, ms: route === 'solo' ? 100 : 1 })))
  assert.equal(none.rules[0].route, 'solo')
  assert.deepEqual(advice(none, single).cases, [])
})

test('one lost whole order vetoes better aggregate accuracy and much cheaper execution', () => {
  const policy = fit(measurements(single, (route, i) => route === 'solo'
    ? { pass: i < 3 } : { pass: i !== 0, ms: 10, tokens: 5 }))
  const [rule] = policy.rules, [team] = rule.scores
  assert.equal(rule.route, 'solo')
  assert.ok(team.pass > rule.baseline.pass && team.correct > rule.baseline.correct)
  assert.equal(team.losses, 1)
  assert.ok(team.reasons.includes('quality-regression'))
})

test('regression in individual checks also vetoes the same whole-order pass rate', () => {
  const policy = fit(measurements(single, (route, i) => i < 6 ? {} :
    { pass: false, correct: route === 'solo' ? 3 : 1, ms: route === 'solo' ? 100 : 1 }))
  assert.equal(policy.rules[0].route, 'solo')
  assert.ok(policy.rules[0].scores[0].reasons.includes('quality-regression'))
})

test('fitting amortizes all work including failures over accepted orders, with no automatic admission', t => {
  const { book } = memory(t)
  // Solo spends 800 tokens / 4 successes. Team spends 1,200 / 8.
  // This is an exploratory suggestion and does not pass the absolute
  // token ceiling that a separate release check must enforce.
  const rows = measurements(parallel, (route, i) => route === 'solo' ? { pass: i < 4 } : { ms: 110, tokens: 150 })
  const p = book.fit(rows), rule = p.rules[0]
  assert.equal(rule.route, 'team')
  assert.equal(rule.scores[0].tokens / rule.scores[0].pass, 150)
  assert.equal(rule.baseline.tokens / rule.baseline.pass, 200)
  assert.ok(rule.scores[0].tokens > rule.baseline.tokens * routingLimits.maxTokenRatio)
  assert.equal(advice(p, parallel).grantsExecution, false)
  rejected(() => book.suggest(request(p.id, parallel)))
  assert.deepEqual(book.history().map(x => x.action), ['fit'])
})

test('a slower team with excessive token cost per accepted order is not selected', () => {
  const row = fit(measurements(linked, (route, i) => route === 'solo' ? { pass: i < 4 }
    : { ms: 105, tokens: 215 })).rules[0]
  assert.equal(row.route, 'solo')
  assert.ok(row.scores[0].reasons.includes('token-cost'))
})

test('all shared observations require zero model calls, zero inference tokens and a perfect result', () => {
  for (const edit of [{ calls: 1 }, { tokens: 1 }, { calls: null }, { tokens: -1 }]) {
    const rows = measurements(shared, route => route === 'shared' ? edit : {})
    rejected(() => fit(rows))
  }
  // Failure on an already failing baseline item must still disqualify
  // the contract, without relying on the previously-correct-item check.
  const incomplete = fit(measurements(shared, (_, i) => ({ pass: i !== 2 })))
  const failed = incomplete.rules[0].scores.find(s => s.route === 'shared')
  assert.equal(failed.losses, 0)
  assert.ok(failed.reasons.includes('incomplete-contract'))
  assert.equal(incomplete.rules[0].route, 'solo')
  const eligible = fit(measurements(shared))
  const result = advice(eligible, shared)
  assert.equal(result.route, 'shared')
  assert.equal(result.why, 'verified-contract')
  assert.equal(result.grantsExecution, false)
})

test('malformed or empty records, a missing arm, duplicate evidence and cross-profile cases are rejected', () => {
  const valid = measurements(shared)
  for (const edit of [{ caseRef: 'case' }, { scope: hash('other study') }, { evidence: 'not-a-digest' },
    { independentGrade: false }, { verified: false }, { failedStop: true }, { duplicates: 1 },
    { ms: 0 }, { ms: 0.4 }, { calls: 0 }, { total: 0 }, { correct: 5 }, { tokens: 0 },
    { tokens: -1 }, { correct: 3, pass: true }, { pass: 1 }, { route: 'remote' },
    { features: { ...shared, worker: 'outside' } }]) {
    rejected(() => fit([{ ...valid[0], ...edit }, ...valid.slice(1)]))
  }
  rejected(() => fit([]))
  rejected(() => fit(valid.slice(1)))
  rejected(() => fit([...valid, valid[0]]))
  rejected(() => fit([...valid, { ...valid[0], evidence: hash('new evidence, same arm') }]))
  rejected(() => fit([{ ...valid[0], evidence: valid[2].evidence }, ...valid.slice(1)]))
  rejected(() => fit([{ ...valid[0], total: 5, correct: 5 }, ...valid.slice(1)]))
  rejected(() => fit([{ ...valid[0], features: linked }, ...valid.slice(1)]))
  rejected(() => fit(valid.map(r => ({ ...r, features: single }))))
  rejected(() => fit(valid.map(r => ({ ...r, features: mandatory }))))
  rejected(() => fitRoutes({ scope, records: valid, parent: 'draft' }))
})

test('only host-declared features participate, and pairing is independent of sample order', () => {
  for (const patch of [{ skill: 'raw name' }, { workUnits: 0 }, { workUnits: 65 }, { workUnits: 1.5 },
    { independent: 'yes' }, { independent: true }, { requiredReview: 1 }, { sharedContract: 'unverified' }]) {
    rejected(() => feature(patch))
  }
  const records = [...measurements(single), ...measurements(shared), ...measurements(parallel, teamWin)]
  const policy = fit(records)
  assert.deepEqual(fit([...records].reverse()), policy)
  assert.deepEqual(fit(records.map(r => ({ ...r, prompt: 'not host policy', override: 'shared' }))), policy)
  assert.ok(Object.isFrozen(policy) && Object.isFrozen(policy.rules[0].features))
  for (const [features, expected] of [[single, 'solo'], [parallel, 'team'], [shared, 'shared']]) {
    const suggestion = advice(policy, features)
    const accepted = records.filter(x => x.features === features && x.route === expected && x.pass)
    assert.equal(suggestion.route, expected)
    assert.equal(suggestion.support, 8)
    assert.ok(Object.isFrozen(suggestion) && Object.isFrozen(suggestion.cases))
    assert.equal(suggestion.cases.length, 8)
    assert.ok(suggestion.cases.every(id => accepted.some(x => x.evidence === id)))
  }
})

test('tail latency and accepted throughput remain separate from mean savings', () => {
  const slowerTail = measurements(parallel, (route, i) => route === 'team' ?
    { ms: i ? 50 : 116, tokens: 75 } : {})
  const tail = fit(slowerTail).rules[0]
  assert.equal(tail.route, 'solo')
  assert.deepEqual(tail.scores[0].reasons, ['tail-cost'])
  const expensive = measurements(parallel, route => route === 'team' ? { ms: 110, tokens: 20 } : {})
  const yieldRule = fit(expensive).rules[0]
  assert.equal(yieldRule.route, 'solo')
  assert.ok(yieldRule.scores[0].reasons.includes('lower-yield'))
})

test('digest, scope and caller-pinned version all have to agree before a recommendation', () => {
  const policy = fit(measurements(parallel, teamWin))
  const opts = { scope, features: parallel, policy, available, requiredVersion: policy.id }
  rejected(() => recommendRoute({ ...opts, scope: hash('other workspace') }))
  rejected(() => recommendRoute({ ...opts, requiredVersion: hash('stale version') }))
  rejected(() => recommendRoute({ ...opts, policy: null }))
  rejected(() => recommendRoute({ ...opts, available: [] }))
  const copied = structuredClone(policy)
  copied.rules[0].route = 'solo'
  rejected(() => recommendRoute({ ...opts, policy: copied }))
  assert.equal(recommendRoute(opts).route, 'team')
})

test('stored measurements omit extraneous text and retain only the capped evidence for the selected route', t => {
  const { db, book } = memory(t)
  const marker = 'synthetic-private-text'
  const records = measurements(parallel, teamWin, 14).map(r => ({ ...r, answer: marker, nativeId: marker }))
  const policy = book.fit(records)
  assert.equal(policy.rules[0].evidence.length, 8)
  assert.equal(policy.rules[0].baseline.n, 14)
  for (const name of ['route_editions', 'route_measurements', 'route_decisions']) {
    const rows = db.prepare('SELECT * FROM ' + name).all()
    assert.ok(rows.length > 0)
    assert.ok(!JSON.stringify(rows).includes(marker))
    assert.throws(() => db.exec('DELETE FROM ' + name), /read only/)
  }
  const prior = book.history()
  rejected(() => book.fit([...records].reverse()))
  assert.deepEqual(book.history(), prior)
  assert.deepEqual(book.read(policy.id), policy)
})

test('recording a fit is not admission, and rejection remains effective after reopening the database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'route-rejection-'))
  let db
  try {
    const file = join(dir, 'book.sqlite')
    db = new DatabaseSync(file)
    const book = openRouteBook(db, { scope })
    const policy = book.fit(measurements(single, teamWin))
    const q = request(policy.id)
    assert.equal(advice(policy, single).route, 'team')
    rejected(() => book.suggest(q))
    rejected(() => book.mark(policy.id, 'rollback', hash('not admitted')))
    rejected(() => book.mark(policy.id, 'admit-lab', 'yes'))
    rejected(() => book.mark(policy.id, 'production', hash('not a lab')))
    book.mark(policy.id, 'reject', hash('synthetic failed absolute gate'))
    rejected(() => book.suggest(q))
    const frozen = book.history()
    assert.deepEqual(frozen.map(x => x.action), ['fit', 'reject'])
    db.close()
    db = new DatabaseSync(file)
    const reopened = openRouteBook(db, { scope })
    assert.deepEqual(reopened.history(), frozen)
    assert.deepEqual(reopened.read(policy.id), policy)
    rejected(() => reopened.suggest(q))
    rejected(() => reopened.mark(policy.id, 'admit-lab', hash('late decision')))
    assert.deepEqual(reopened.history(), frozen)
  } finally {
    if (db?.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('admission follows the exact version and scope, rollback survives another connection and restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'route-rollback-'))
  const handles = []
  function open() {
    const db = new DatabaseSync(join(dir, 'book.sqlite'))
    handles.push(db)
    return openRouteBook(db, { scope })
  }
  try {
    const a = open(), other = open()
    const foreign = openRouteBook(handles[1], { scope: hash('foreign host') })
    const first = a.fit(measurements(shared))
    assert.deepEqual(foreign.history(), [])
    rejected(() => foreign.read(first.id))
    rejected(() => foreign.mark(first.id, 'admit-lab', hash('unauthorized')))
    rejected(() => foreign.suggest(request(first.id, shared)))
    a.mark(first.id, 'admit-lab', hash('synthetic admission'))
    const suggestion = other.suggest(request(first.id, shared))
    assert.equal(suggestion.route, 'shared')
    assert.equal(suggestion.grantsExecution, false)
    rejected(() => other.suggest({ ...request(first.id, shared), available: ['solo', 'team'] }))
    rejected(() => other.mark(first.id, 'admit-lab', hash('duplicate')))
    other.mark(first.id, 'rollback', hash('synthetic budget close'))
    rejected(() => a.suggest(request(first.id, shared)))
    const old = a.history()
    handles.forEach(db => db.close())
    const reopened = open()
    assert.deepEqual(reopened.history(), old)
    rejected(() => reopened.suggest(request(first.id, shared)))
    rejected(() => reopened.mark(first.id, 'admit-lab', hash('replay')))
    const second = reopened.fit(measurements(parallel, teamWin, 9, 'different cohort'))
    assert.notEqual(first.id, second.id)
    assert.equal(second.parent, first.id)
    rejected(() => reopened.suggest(request(second.id, parallel)))
    rejected(() => reopened.mark(first.id, 'reject', hash('stale decision')))
    reopened.mark(second.id, 'admit-lab', hash('second approval'))
    rejected(() => reopened.suggest(request(first.id, shared)))
    assert.equal(reopened.suggest(request(second.id, parallel)).route, 'team')
    assert.deepEqual(reopened.history().map(x => x.action), ['fit', 'admit-lab', 'rollback', 'fit', 'admit-lab'])
  } finally {
    for (const db of handles) if (db.isOpen) db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('with no accepted baseline a lone success is not proof of lower cost per success', () => {
  const records = measurements(single, (route, i) => ({
    pass: route === 'team' && i === 0,
    ms: 100,
    tokens: 100,
  }))
  const [rule] = fit(records).rules
  assert.equal(rule.baseline.pass, 0)
  assert.equal(rule.scores[0].pass, 1)
  assert.equal(rule.route, 'solo')
})

test('an admitted version cannot lose the ability to roll back because a new fit was attempted', t => {
  const { book } = memory(t)
  const first = book.fit(measurements(shared))
  book.mark(first.id, 'admit-lab', hash('explicit admission'))
  const current = book.history()
  const next = measurements(linked, teamWin, 8, 'pending new study')
  rejected(() => book.fit(next))
  assert.deepEqual(book.history(), current)
  assert.equal(book.suggest(request(first.id, shared)).route, 'shared')
  book.mark(first.id, 'rollback', hash('stop current trial first'))
  assert.equal(book.fit(next).parent, first.id)
})

test('cost-only selection requires the full ten percent reduction at equal quality', () => {
  for (const measure of ['ms', 'tokens']) {
    const choose = cost => fit(measurements(single, route => route === 'team' ? { [measure]: cost } : {}))
    assert.equal(advice(choose(91), single).route, 'solo')
    assert.equal(advice(choose(90), single).route, 'team')
  }
})

test('an incomplete second pair cannot partially overwrite the previously reviewed history', t => {
  const { db, book } = memory(t)
  const first = book.fit(measurements(single, teamWin))
  book.mark(first.id, 'reject', hash('synthetic decline'))
  const before = book.history()
  const invalid = measurements(linked, teamWin, 8, 'synthetic next')
  invalid.pop()
  rejected(() => book.fit(invalid))
  assert.deepEqual(book.history(), before)
  assert.deepEqual(book.read(first.id), first)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM route_editions').get().n, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM route_measurements').get().n, 16)
})
