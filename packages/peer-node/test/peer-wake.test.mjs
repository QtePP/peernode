// Exercise the SDK against an in-process relay. Only the wake journals are
// written to disk. Credentials live in memory and there is no HTTP listener.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openRelay } from '../lib/relay.mjs'
import { createWakeEndpoint, openWakeJournal, wakeBinding, requestPrefix, resultPrefix } from '../lib/peer-wake.mjs'
import { connect } from '../web/client.js'
import { createIdentity } from '../web/identity.js'

const hash = value => createHash('sha256').update(value).digest('hex')
const baseURL = 'https://wake.invalid'
const task = 'test-question-' + randomUUID()
const answer = 'test-answer-' + randomUUID()
const review = 'test-review-' + randomUUID()
const ref = 'synthetic.1'
const work = (target, name = ref) => ({ to: target.client.id, ref: name, text: task })
const rootHint = q => ({ id: q.requestId, seq: q.requestSeq, requestId: requestPrefix + q.ref })
const replyHint = r => ({ id: r.resultId, seq: r.resultSeq, requestId: resultPrefix + r.requestId })
const letter = async (node, id) => (await node.client.call({ op: 'message', id })).message
const ackTime = async (node, id) => (await letter(node, id)).hops[0].ackedAt
const children = async (node, id) => (await node.client.call({ op: 'thread', id })).replies
const body = async (node, id) => JSON.parse(await node.client.read(await letter(node, id)))

async function fixture(t) {
  let now = 1_800_000_000_000
  const clock = () => now
  t.mock.method(Date, 'now', clock)
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'peer-wake-test-'))
  const relay = openRelay({ directory: ':memory:', clock })
  const opened = new Set()
  const nodes = new Map()
  t.after(() => {
    try {
      for (const journal of opened) journal.close()
      relay.close()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === baseURL + '/v1/info') return Response.json(relay.info)
    assert.equal(url, baseURL + '/v1')
    assert.equal(init.headers['Content-Type'], 'application/jose')
    try {
      return Response.json(await relay.handle(init.body))
    } catch (error) {
      if (!error.status) throw error
      return Response.json({ error: error.message }, { status: error.status })
    }
  })

  async function add(runtime) {
    const client = await connect(baseURL, await createIdentity())
    const name = 'peer-' + nodes.size
    await client.join({ name, kind: 'bot', origin: 'fixture', runtime })
    for (const other of nodes.keys()) {
      await client.call({ op: 'meet', target: other })
      await nodes.get(other).client.call({ op: 'meet', target: client.id })
    }
    const node = {
      client, file: join(home, name + '.sqlite'), turns: [], sends: [], acks: [],
      binding: wakeBinding({ serverId: relay.info.serverId, address: client.id,
        sid: hash('session-' + name), runtime, revision: 1 }),
      policy: () => true,
      run: turn => ({ text: turn.phase === 'work' ? answer : review,
        proof: { sid: turn.self.sid, revision: turn.self.revision, resumed: true,
          completed: true, started: now, ended: now, turnId: randomUUID() } }),
    }
    nodes.set(client.id, node)
    node.open = () => {
      const journal = openWakeJournal(node.file, node.binding)
      opened.add(journal)
      const endpoint = createWakeEndpoint({
        journal, clock, current: () => node.binding,
        resolve: id => nodes.get(id)?.binding,
        authorize: rule => node.policy(rule),
        resume: (turn, signal) => {
          node.turns.push(turn)
          return node.run(turn, signal)
        },
        client: {
          ...client,
          async send(payload) {
            node.sends.push(payload.requestId)
            const sent = await client.send(payload)
            await node.afterSend?.(sent)
            return sent
          },
          async call(op) {
            if (op.op === 'ack') node.acks.push(op.id)
            const value = await client.call(op)
            await node.afterCall?.(op, value)
            return value
          },
        },
      })
      return { endpoint, close() { journal.close(); opened.delete(journal) } }
    }
    node.reopen = () => {
      node.handle?.close()
      node.handle = node.open()
      node.endpoint = node.handle.endpoint
    }
    node.reopen()
    return node
  }
  const a = await add('codex')
  const b = await add('dsh')
  return { a, b, add, home, advance(ms) { now += ms } }
}

// Simulate an unrelated letter from an actual in-memory participant. Use
// the SDK to seal and deliver it, bypassing the application protocol.
async function inject(from, to, overrides = {}) {
  const requestId = overrides.requestId || 'ordinary-' + randomUUID()
  const { message } = await from.client.send({ mode: 'private', to: [to.client.id], text: task,
    ...overrides, requestId })
  return { id: message.id, seq: message.seq, requestId }
}

test('a signed task and its sole reply resume the two pinned sessions after separate restarts', async t => {
  const { a, b, advance } = await fixture(t)
  const q = await a.endpoint.ask(work(b))
  assert.equal(q.phase, 'waiting')
  assert.equal(await ackTime(b, q.requestId), null)
  b.reopen()
  advance(3)
  const r = await b.endpoint.deliver(rootHint(q))
  assert.equal(r.phase, 'replied')
  assert.equal(r.requestId, q.requestId)
  assert.deepEqual((await children(a, q.requestId)).map(m => m.id), [r.resultId])
  const m = await letter(a, r.resultId)
  assert.equal(m.parentId, q.requestId)
  assert.equal(m.from, b.client.id)
  assert.deepEqual(m.to, [a.client.id])
  assert.ok((await ackTime(b, q.requestId)) <= m.at)
  assert.equal(await ackTime(a, r.resultId), null)
  a.reopen()
  advance(9)
  const end = await a.endpoint.deliver(replyHint(r))
  assert.equal(end.phase, 'done')
  assert.equal(end.result, answer)
  assert.equal(end.review, review)
  assert.deepEqual(await children(b, r.resultId), [])
  assert.deepEqual(a.acks, [r.resultId])
  assert.deepEqual(b.acks, [q.requestId])
  assert.deepEqual(a.sends, [requestPrefix + ref])
  assert.deepEqual(b.sends, [resultPrefix + q.requestId])
  for (const [self, peer, phase] of [[a, b, 'resume'], [b, a, 'work']]) {
    assert.equal(self.turns.length, 1)
    const [turn] = self.turns
    assert.equal(turn.phase, phase)
    assert.equal(turn.task, task)
    assert.equal(turn.result, phase === 'work' ? undefined : answer)
    assert.deepEqual(turn.self, self.binding)
    assert.deepEqual(turn.peer, peer.binding)
    assert.equal(self.endpoint.inspect(ref)[0].proof.completed, true)
  }
  a.reopen()
  b.reopen()
  assert.equal((await a.endpoint.ask(work(b))).duplicate, true)
  assert.equal((await b.endpoint.deliver(rootHint(q))).duplicate, true)
  assert.equal((await a.endpoint.deliver(replyHint(r))).duplicate, true)
  for (const { turns, sends, acks } of [a, b]) assert.deepEqual([turns.length, sends.length, acks.length], [1, 1, 1])
})

test('sessions on the same runtime can swap roles and use the same reference in both directions', async t => {
  const { a, add } = await fixture(t)
  const other = await add('codex')
  assert.notEqual(a.binding.sid, other.binding.sid)
  for (const [caller, worker] of [[a, other], [other, a]]) {
    const q = await caller.endpoint.ask(work(worker))
    const r = await worker.endpoint.deliver(rootHint(q))
    assert.equal((await caller.endpoint.deliver(replyHint(r))).phase, 'done')
  }
  assert.deepEqual(a.turns.map(x => x.phase), ['resume', 'work'])
  assert.deepEqual(other.turns.map(x => x.phase), ['work', 'resume'])
  assert.deepEqual(a.endpoint.inspect(ref).map(x => x.kind).sort(), ['in', 'out'])
  await assert.rejects(a.endpoint.ask(work(a)), { code: 'SELF' })
})

test('a new session on another runtime cannot inherit an in-flight task or a journal', async t => {
  const { a, b, add } = await fixture(t)
  const q = await a.endpoint.ask(work(b))
  const old = b.binding
  for (const change of [{ sid: hash('different') }, { runtime: 'other' }, { revision: 2 }]) {
    b.binding = wakeBinding({ ...old, ...change })
    await assert.rejects(b.endpoint.deliver(rootHint(q)), { code: 'REBIND' })
    assert.throws(() => openWakeJournal(b.file, b.binding), { code: 'IDENTITY_CHANGED' })
    await assert.rejects(a.endpoint.ask(work(b)), { code: 'TASK_CONFLICT' })
  }
  b.binding = old
  const c = await add('runtime.plugin')
  await assert.rejects(a.endpoint.ask(work(c)), { code: 'TASK_CONFLICT' })
  const next = await a.endpoint.ask({ ...work(c, 'another'), type: 'custom.check' })
  const r = await c.endpoint.deliver(rootHint(next))
  assert.equal(c.turns[0].type, 'custom.check')
  assert.equal((await a.endpoint.deliver(replyHint(r))).phase, 'done')
  assert.equal(await ackTime(b, q.requestId), null)
  assert.equal(b.turns.length, 0)
})

test('ordinary, public, mentioned, multi-recipient and malformed deliveries never run a task', async t => {
  const { a, b, add } = await fixture(t)
  const c = await add('freehand')
  for (const options of [
    {}, { mode: 'public', to: [] }, { mode: 'public', text: '@peer-1 check this' },
    { mode: 'envelope', subject: 'topic' }, { to: [b.client.id, c.client.id] },
    { text: JSON.stringify({ type: 'ASK', task, ref }) },
    { requestId: requestPrefix + ref, text: JSON.stringify({ kind: 'request', text: task }) },
  ]) {
    const hint = await inject(a, b, options)
    await assert.rejects(b.endpoint.deliver(hint))
  }
  assert.deepEqual([b.turns, b.acks, b.sends], [[], [], []])
  assert.deepEqual(b.endpoint.inspect(ref), [])
})

test('a valid frame copied into an ordinary letter cannot wake by omitting the routing hint', async t => {
  const { a, b } = await fixture(t)
  const q = await a.endpoint.ask(work(b))
  const text = JSON.stringify(await body(a, q.requestId))
  const other = await inject(a, b, { text })
  await assert.rejects(b.endpoint.deliver(other), { code: 'UNVERIFIED_ROUTE' })
  await assert.rejects(b.endpoint.deliver({ id: other.id, seq: other.seq }))
  assert.deepEqual([b.turns, b.acks, b.sends], [[], [], []])
  assert.equal((await b.endpoint.deliver(rootHint(q))).phase, 'replied')
})

// Hold the first reader at the policy boundary until the second has also
// inspected the unclaimed delivery. No wall-clock sleeps or network timings.
function rendezvous(stage) {
  const ready = Promise.withResolvers()
  let calls = 0
  return async rule => {
    if (rule.stage === stage) {
      if (++calls === 2) ready.resolve()
      await ready.promise
    }
    return true
  }
}

test('two independent journal handles racing at all three boundaries cause exactly one effect each', async t => {
  const { a, b } = await fixture(t)
  const a2 = a.open().endpoint, b2 = b.open().endpoint
  a.policy = rendezvous('send')
  const asks = await Promise.all([a.endpoint.ask(work(b)), a2.ask(work(b))])
  assert.deepEqual(asks.map(x => x.duplicate).sort(), [false, true])
  const q = asks.find(x => !x.duplicate)
  b.policy = rendezvous('work')
  const jobs = await Promise.all([b.endpoint, b2].map(e => e.deliver(rootHint(q))))
  assert.deepEqual(jobs.map(x => x.duplicate).sort(), [false, true])
  const r = jobs.find(x => !x.duplicate)
  a.policy = rendezvous('resume')
  const results = await Promise.allSettled([a.endpoint, a2].map(e => e.deliver(replyHint(r))))
  assert.equal(results.filter(x => x.status === 'fulfilled' && !x.value.duplicate).length, 1)
  for (const item of results) {
    if (item.status === 'rejected') assert.equal(item.reason.code, 'ALREADY_CLAIMED')
  }
  assert.deepEqual((await children(a, q.requestId)).map(x => x.id), [r.resultId])
  for (const { turns, sends, acks } of [a, b]) assert.deepEqual([turns.length, sends.length, acks.length], [1, 1, 1])
  assert.equal(a.endpoint.inspect(ref)[0].phase, 'done')
  assert.equal(b.endpoint.inspect(ref)[0].phase, 'replied')
})

test('one sender cannot reuse a reference for new content, but another sender can use its own copy', async t => {
  const { a, b, add } = await fixture(t)
  const c = await add('codex')
  const q = await a.endpoint.ask(work(b))
  for (const changed of [{ text: 'changed' }, { type: 'audit' }]) {
    await assert.rejects(a.endpoint.ask({ ...work(b), ...changed }), { code: 'TASK_CONFLICT' })
  }
  const other = await c.endpoint.ask({ ...work(b), text: 'two' })
  await b.endpoint.deliver(rootHint(q))
  await b.endpoint.deliver(rootHint(other))
  assert.deepEqual(b.turns.map(x => [x.peer.sid, x.task]), [[a.binding.sid, task], [c.binding.sid, 'two']])
  assert.equal(b.endpoint.inspect(ref).length, 2)
})

test('authorization must be explicit for send, work and return, including after a restart', async t => {
  const { a, b } = await fixture(t)
  a.policy = () => ({ approved: true })
  await assert.rejects(a.endpoint.ask(work(b)), { code: 'DENIED_OR_EXPIRED' })
  assert.deepEqual(a.sends, [])
  assert.deepEqual(a.endpoint.inspect(ref), [])
  a.policy = () => true
  const q = await a.endpoint.ask(work(b))
  b.policy = rule => rule.stage !== 'work'
  b.reopen()
  await assert.rejects(b.endpoint.deliver(rootHint(q)), { code: 'DENIED_OR_EXPIRED' })
  assert.deepEqual([b.turns, b.acks, b.sends], [[], [], []])
  b.policy = () => true
  const r = await b.endpoint.deliver(rootHint(q))
  a.policy = rule => rule.stage !== 'resume'
  a.reopen()
  await assert.rejects(a.endpoint.deliver(replyHint(r)), { code: 'DENIED_OR_EXPIRED' })
  assert.deepEqual([a.turns, a.acks], [[], []])
  assert.equal(await ackTime(a, r.resultId), null)
})

test('expired roots, expired results and forged sequence hints are inert after reopening the journal', async t => {
  const { a, b, advance } = await fixture(t)
  for (const ttlMs of [-1, 0, 600001]) {
    await assert.rejects(a.endpoint.ask({ ...work(b), ttlMs }), { code: 'INVALID_TASK' })
  }
  const q = await a.endpoint.ask({ ...work(b), ttlMs: 6000 })
  await assert.rejects(b.endpoint.deliver({ ...rootHint(q), seq: q.requestSeq + 1 }), { code: 'HINT_MISMATCH' })
  advance(6000)
  b.reopen()
  await assert.rejects(b.endpoint.deliver(rootHint(q)), { code: 'STALE_OR_MISMATCHED' })
  assert.deepEqual([b.turns, b.acks, b.sends], [[], [], []])
  const next = await a.endpoint.ask({ ...work(b, 'late-result'), ttlMs: 9000 })
  const r = await b.endpoint.deliver(rootHint(next))
  advance(9000)
  a.reopen()
  await assert.rejects(a.endpoint.deliver(replyHint(r)), { code: 'UNEXPECTED_REPLY' })
  assert.equal(await ackTime(a, r.resultId), null)
  assert.deepEqual([a.turns, a.acks], [[], []])
})

for (const change of ['revoke work', 'switch session', 'cancel']) {
  test('final delivery read cannot outlive its grant: ' + change, async t => {
    const { a, b } = await fixture(t)
    const q = await a.endpoint.ask(work(b))
    const controller = new AbortController()
    let reads = 0
    b.afterCall = op => {
      if (op.op !== 'message' || ++reads !== 2) return
      if (change === 'revoke work') b.policy = () => false
      if (change === 'switch session') b.binding = wakeBinding({ ...b.binding, sid: hash('replacement') })
      if (change === 'cancel') controller.abort()
    }
    await assert.rejects(b.endpoint.deliver(rootHint(q), controller.signal))
    assert.equal(reads, 2)
    assert.deepEqual([b.turns, b.acks, b.sends], [[], [], []])
    assert.equal(await ackTime(b, q.requestId), null)
  })
}

test('revocation after model completion prevents the ACK or the reply according to its stage', async t => {
  const { a, b } = await fixture(t)
  for (const stage of ['ack', 'reply']) {
    const q = await a.endpoint.ask(work(b, 'deny-' + stage))
    b.policy = rule => rule.stage !== stage
    await assert.rejects(b.endpoint.deliver(rootHint(q)), { code: 'HELD', stage })
    const recorded = b.endpoint.inspect(q.ref)[0]
    assert.equal(recorded.phase, 'held')
    assert.equal(recorded.holdStage, stage)
    assert.equal((await ackTime(b, q.requestId)) !== null, stage === 'reply')
    assert.deepEqual(await children(a, q.requestId), [])
    b.reopen()
    b.policy = () => true
    assert.equal((await b.endpoint.deliver(rootHint(q))).duplicate, true)
  }
  assert.equal(b.turns.length, 2)
  assert.equal(b.acks.length, 1)
  assert.deepEqual(b.sends, [])
})

test('revocation while the pre-ACK read is outstanding prevents settlement', async t => {
  const { a, b } = await fixture(t)
  const q = await a.endpoint.ask(work(b))
  let checkingAck = false
  b.policy = rule => {
    if (rule.stage === 'ack') checkingAck = true
    return true
  }
  b.afterCall = op => {
    if (op.op === 'message' && checkingAck) b.policy = () => false
  }
  await assert.rejects(b.endpoint.deliver(rootHint(q)), { code: 'HELD', stage: 'ack' })
  assert.equal(b.turns.length, 1)
  assert.deepEqual([b.acks, b.sends], [[], []])
  assert.equal(await ackTime(a, q.requestId), null)
})

test('unsolicited replies, public mentions, ordinary replies and results with no parent are not new jobs', async t => {
  const { a, b } = await fixture(t)
  const q = await a.endpoint.ask(work(b))
  const stray = await inject(a, b)
  const original = await body(b, q.requestId)
  const result = { ...original, kind: 'result', from: original.to, to: original.from, text: answer, parent: q.requestId }
  const reply = { parentId: q.requestId, text: JSON.stringify(result) }
  for (const options of [
    { ...reply, parentId: stray.id, requestId: resultPrefix + stray.id },
    { ...reply, parentId: null, requestId: requestPrefix + q.ref },
    { ...reply, text: 'ordinary response' },
    reply,
    { mode: 'public', text: '@peer-0 ' + answer },
    { mode: 'public', to: [], text: JSON.stringify(result) },
  ]) {
    const hint = await inject(b, a, options)
    await assert.rejects(a.endpoint.deliver(hint))
  }
  assert.deepEqual([a.turns, a.acks], [[], []])
  assert.equal(a.endpoint.inspect(ref)[0].phase, 'waiting')
})

test('a well-shaped result must match the original nonce, parent, task, chronology and transport', async t => {
  const { a, b, advance } = await fixture(t)
  for (const problem of ['unacked', 'acked late', 'wrong parent', 'new nonce', 'wrong task', 'new deadline',
    'duplicate field', 'extra instruction', 'new issuer', 'wrong namespace']) {
    const q = await a.endpoint.ask(work(b, problem.replaceAll(' ', '-')))
    const src = await body(b, q.requestId)
    const result = { ...src, kind: 'result', from: src.to, to: src.from, text: answer, parent: q.requestId }
    if (problem === 'wrong parent') result.parent = randomUUID()
    if (problem === 'new nonce') result.nonce = randomUUID()
    if (problem === 'wrong task') result.ref += '-unrelated'
    if (problem === 'new deadline') result.until -= 1
    if (problem === 'new issuer') result.from = hash('another-session')
    if (problem === 'extra instruction') result.execute = true
    let text = JSON.stringify(result)
    if (problem === 'duplicate field') text = text.replace('{"protocol"', '{"kind":"request","protocol"')
    if (problem !== 'unacked' && problem !== 'acked late') await b.client.call({ op: 'ack', id: q.requestId })
    advance(2)
    const hint = await inject(b, a, { parentId: q.requestId, text,
      requestId: resultPrefix + (problem === 'wrong namespace' ? randomUUID() : q.requestId) })
    if (problem === 'acked late') {
      advance(1)
      await b.client.call({ op: 'ack', id: q.requestId })
    }
    await assert.rejects(a.endpoint.deliver(hint), { code: /^(UNRELATED_RESULT|NON_CANONICAL|STALE_OR_MISMATCHED|PARENT_UNCONFIRMED|UNVERIFIED_ROUTE)$/ })
    assert.equal(await ackTime(a, hint.id), null, problem)
    assert.equal(a.endpoint.inspect(q.ref)[0].phase, 'waiting', problem)
  }
  assert.deepEqual([a.turns, a.acks], [[], []])
})

test('a different peer revision or return session cannot resume the original sender', async t => {
  const { a, b } = await fixture(t)
  const q = await a.endpoint.ask(work(b))
  const r = await b.endpoint.deliver(rootHint(q))
  const orig = b.binding
  b.binding = wakeBinding({ ...orig, revision: 2 })
  await assert.rejects(a.endpoint.deliver(replyHint(r)), { code: 'UNEXPECTED_REPLY' })
  b.binding = orig
  a.binding = wakeBinding({ ...a.binding, sid: hash('other-owner') })
  await assert.rejects(a.endpoint.deliver(replyHint(r)), { code: 'REBIND' })
  assert.equal(await ackTime(b, r.resultId), null)
  assert.deepEqual([a.turns, a.acks], [[], []])
})

test('an existing or racing receipt never permits an extra run or a reply', async t => {
  const { a, b } = await fixture(t)
  const prior = await a.endpoint.ask(work(b, 'settled'))
  await b.client.call({ op: 'ack', id: prior.requestId })
  await assert.rejects(b.endpoint.deliver(rootHint(prior)), { code: 'ALREADY_RECEIVED' })
  assert.equal(b.turns.length, 0)
  const race = await a.endpoint.ask(work(b))
  const run = b.run
  b.run = async turn => {
    await b.client.call({ op: 'ack', id: turn.id })
    return run(turn)
  }
  await assert.rejects(b.endpoint.deliver(rootHint(race)), { code: 'HELD', stage: 'ack' })
  assert.equal(b.turns.length, 1)
  assert.deepEqual([b.sends, b.acks], [[], []])
  assert.deepEqual(await children(a, race.requestId), [])
})

test('runtime failure or an unproven turn stays held across duplicate hints and process restarts', async t => {
  const { a, b } = await fixture(t)
  const run = b.run
  for (const problem of ['exception', 'session', 'revision', 'unfinished', 'timestamp', 'blank']) {
    b.run = turn => {
      const out = run(turn)
      if (problem === 'exception') throw Error('runtime lost after starting')
      if (problem === 'session') out.proof.sid = a.binding.sid
      if (problem === 'revision') out.proof.revision++
      if (problem === 'unfinished') out.proof.completed = false
      if (problem === 'timestamp') out.proof.ended++
      if (problem === 'blank') out.text = ' '
      return out
    }
    const q = await a.endpoint.ask(work(b, problem))
    await assert.rejects(b.endpoint.deliver(rootHint(q)), { code: 'HELD', stage: 'work' })
    b.reopen()
    const duplicate = await b.endpoint.deliver(rootHint(q))
    assert.equal(duplicate.phase, 'held')
    assert.equal(duplicate.duplicate, true)
    assert.equal(b.turns.filter(x => x.ref === problem).length, 1)
    assert.equal(await ackTime(b, q.requestId), null)
    assert.deepEqual(await children(a, q.requestId), [])
  }
  assert.deepEqual([b.sends, b.acks], [[], []])
})

test('losing the return runtime cannot trigger a second review or another reply', async t => {
  const { a, b } = await fixture(t)
  const q = await a.endpoint.ask(work(b))
  const r = await b.endpoint.deliver(rootHint(q))
  a.run = () => { throw Error('result may already have been reviewed') }
  await assert.rejects(a.endpoint.deliver(replyHint(r)), { code: 'HELD', stage: 'resume' })
  a.reopen()
  const next = await a.endpoint.deliver(replyHint(r))
  assert.equal(next.duplicate, true)
  assert.equal(next.phase, 'held')
  assert.equal(a.turns.length, 1)
  assert.equal(await ackTime(b, r.resultId), null)
  assert.deepEqual(await children(b, r.resultId), [])
})

test('out-of-order results resume the correct jobs without consuming unrelated pending mail', async t => {
  const { a, b, advance } = await fixture(t)
  const ordinary = await inject(a, b)
  const old = await a.endpoint.ask(work(b, 'earlier'))
  advance(7)
  const newer = await a.endpoint.ask({ ...work(b, 'later'), text: '复核第二项\n🙂' })
  const run = b.run
  b.run = turn => ({ ...run(turn), text: '回信 ' + turn.ref })
  const olderReply = await b.endpoint.deliver(rootHint(old))
  const newerReply = await b.endpoint.deliver(rootHint(newer))
  a.reopen()
  for (const r of [newerReply, olderReply]) assert.equal((await a.endpoint.deliver(replyHint(r))).phase, 'done')
  assert.deepEqual(a.turns.map(x => [x.ref, x.parentId, x.task, x.result]), [
    ['later', newer.requestId, '复核第二项\n🙂', '回信 later'],
    ['earlier', old.requestId, task, '回信 earlier'],
  ])
  assert.equal(await ackTime(a, ordinary.id), null)
})

test('lost transport responses stay held and never resubmit a possibly committed effect', async t => {
  const { a, b } = await fixture(t)
  const lost = () => { throw Error('transport disconnected after commit') }
  a.afterSend = lost
  await assert.rejects(a.endpoint.ask(work(b)), { code: 'HELD', stage: 'send' })
  a.reopen()
  a.afterSend = null
  assert.equal((await a.endpoint.ask(work(b))).duplicate, true)
  assert.equal(a.sends.length, 1)
  assert.equal((await b.client.call({ op: 'inbox' })).messages.length, 1)
  for (const stage of ['ack', 'reply']) {
    const q = await a.endpoint.ask(work(b, 'lost-' + stage))
    b.afterCall = op => { if (stage === 'ack' && op.op === 'ack') lost() }
    b.afterSend = stage === 'reply' ? lost : null
    await assert.rejects(b.endpoint.deliver(rootHint(q)), { code: 'HELD', stage })
    b.reopen()
    const again = await b.endpoint.deliver(rootHint(q))
    assert.equal(again.phase, 'held')
    assert.equal(again.duplicate, true)
    assert.equal(b.turns.filter(x => x.id === q.requestId).length, 1)
    assert.equal(b.acks.filter(id => id === q.requestId).length, 1)
    assert.equal((await children(a, q.requestId)).length, stage === 'ack' ? 0 : 1)
  }
  assert.equal(b.sends.length, 1)
})

test('a late runtime or revoked return receipt cannot settle an otherwise valid result', async t => {
  const { a, b, advance } = await fixture(t)
  for (const late of [true, false]) {
    const q = await a.endpoint.ask({ ...work(b, late ? 'expired' : 'revoked'), ttlMs: 30000 })
    const r = await b.endpoint.deliver(rootHint(q))
    const run = a.run
    a.run = turn => {
      const result = run(turn)
      if (late) advance(30000)
      else a.policy = rule => rule.stage !== 'ack'
      return result
    }
    await assert.rejects(a.endpoint.deliver(replyHint(r)), { code: 'HELD', stage: 'ack' })
    a.run = run
    assert.equal(await ackTime(a, r.resultId), null)
    assert.equal((await a.endpoint.deliver(replyHint(r))).duplicate, true)
  }
  assert.equal(a.turns.length, 2)
  assert.deepEqual(a.acks, [])
})

test('journal files, inspection and proofs retain hashes but no plaintext, capability or raw turn id', async t => {
  const { a, b, home } = await fixture(t)
  const turnId = randomUUID()
  const capability = 'fake-runtime-capability-' + randomUUID()
  for (const n of [a, b]) {
    const run = n.run
    n.run = turn => {
      const output = run(turn)
      Object.assign(output.proof, { turnId, capability, raw: turn.task, inputTokens: 17 })
      return output
    }
  }
  const q = await a.endpoint.ask(work(b))
  const nonce = (await body(b, q.requestId)).nonce
  const r = await b.endpoint.deliver(rootHint(q))
  assert.equal((await a.endpoint.deliver(replyHint(r))).phase, 'done')
  const samples = []
  for (const node of [a, b]) {
    node.reopen()
    const [row] = node.endpoint.inspect(ref)
    assert.equal(row.bodyHash, hash(task))
    assert.equal(row.answerHash, hash(answer))
    assert.equal(row.proof.turnFingerprint, hash(turnId))
    assert.equal(row.proof.inputTokens, 17)
    samples.push(Buffer.from(JSON.stringify(row)))
    node.handle.close()
  }
  const files = readdirSync(home)
  assert.ok(files.length >= 2)
  for (const name of files) samples.push(readFileSync(join(home, name)))
  for (const sample of samples) {
    for (const forbidden of [task, answer, review, nonce, capability, turnId]) {
      assert.ok(!sample.includes(forbidden), 'unexpected plaintext or sensitive metadata in wake journal')
    }
  }
})
