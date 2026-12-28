import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRelay } from '../lib/http.mjs'
import { connect } from '../web/client.js'
import { createIdentity } from '../web/identity.js'
import { openBotBoard } from '../board/store.mjs'
import { createLocalTeam } from '../board/local-team.mjs'

const aliases = ['codex', 'claude', 'dsh', 'antigravity']
const runtimes = ['Codex', 'Claude Code', 'DSH', 'Antigravity']
const request = (from = 'codex', to = 'claude', ref = from + '-to-' + to) =>
  ({ from, to, ref, title:'校验任务', text:'PRIVATE_QUESTION_' + ref })
const answer = ref => ({ summary:'核对完成', result:'校验通过', reply:'PRIVATE_REPLY_' + ref })
let identities
before(async () => { identities = await Promise.all(aliases.map(() => createIdentity())) })

async function setup(t, count = 2) {
  const root = await mkdtemp(join(tmpdir(), 'pn-local-team-'))
  const directory = join(root, 'board')
  const relay = await createRelay({ directory:':memory:', port:0 })
  const teams = [], calls = [], events = [], approvals = [], clients = {}
  t.after(async () => {
    await Promise.all(teams.map(team => team.close()))
    await relay.close()
    await rm(root, { recursive:true, force:true })
  })
  const members = aliases.slice(0, count).map((alias, index) => ({
    alias, identity:structuredClone(identities[index]), runtime:runtimes[index],
    async execute(turn) {
      calls.push(turn)
      await turn.report({ percent:50, summary:'核对中' })
      return answer(turn.ref)
    },
  }))
  for (const { alias, identity, runtime } of members) {
    const client = clients[alias] = await connect(relay.url, identity)
    await client.join({ name:alias, kind:'bot', origin:'test', runtime })
  }
  for (const client of Object.values(clients)) {
    for (const peer of Object.values(clients)) {
      if (client !== peer) await client.call({ op:'meet', target:peer.id })
    }
  }
  const options = {
    server:relay.url, directory, members,
    authorize:async input => { approvals.push(input); return true },
    onEvent:event => events.push(event),
  }
  async function start(overrides) {
    const team = await createLocalTeam({ ...options, ...overrides })
    teams.push(team)
    return team
  }
  function board() {
    const db = openBotBoard({ directory })
    try { return db.snapshot() } finally { db.close() }
  }
  return { start, members, options, clients, calls, events, approvals, board }
}

test('four registered local Bots sign, deliver and acknowledge all twelve directions on one board', async t => {
  const { start, clients, calls, events, approvals, board } = await setup(t, 4)
  const team = await start()
  const asks = aliases.flatMap(from => aliases.filter(to => from !== to).map(to => request(from, to)))
  const results = await Promise.all(asks.map(input => team.ask(input)))
  assert.equal(calls.length, 12)
  assert.equal(approvals.length, 12)
  assert.equal(new Set(results.flatMap(r => [r.messageId, r.replyId])).size, 24)
  const snapshot = board()
  assert.equal(snapshot.bots.length, 4)
  assert.equal(snapshot.tasks.length, 12)
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_/)
  assert.ok(events.length >= 12)
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_|n_[\w-]{43}|校验|核对|sealed|Private/)
  for (const [index, input] of asks.entries()) {
    const { from, to, ref, text } = input
    const result = results[index]
    const { messageId, replyId } = result
    const taskId = 'x-' + messageId
    assert.deepEqual(result, { from, to, ref, messageId, replyId, taskId, state:'done', revision:4,
      reply:answer(ref).reply, requestAck:true, responseAck:true, duplicate:false })
    const turn = calls.find(c => c.ref === ref)
    assert.equal(turn.from, from)
    assert.equal(turn.to, to)
    assert.equal(turn.text, text)
    assert.equal(turn.messageId, messageId)
    assert.equal(turn.runtime, runtimes[aliases.indexOf(to)])
    assert.equal(turn.boardTask.taskId, taskId)
    assert.ok(!('client' in turn || 'identity' in turn || 'directory' in turn))
    const task = snapshot.tasks.find(item => item.taskId === taskId)
    assert.equal(task.result, '校验通过')
    assert.equal(task.remote, undefined)
    const { message, replies } = await clients[from].call({ op:'thread', id:messageId })
    assert.equal(message.from, clients[from].id)
    assert.deepEqual(message.to, [clients[to].id])
    assert.equal(await clients[to].read(message), text)
    assert.equal(replies.length, 1)
    assert.equal(replies[0].id, replyId)
    assert.equal(replies[0].parentId, messageId)
    assert.equal(replies[0].from, clients[to].id)
    assert.equal(await clients[from].read(replies[0]), result.reply)
    assert.ok(message.hops[0].ackedAt && replies[0].hops[0].ackedAt)
    const outsider = aliases.find(a => a !== from && a !== to)
    await assert.rejects(clients[outsider].read(replies[0]))
  }
})

test('reject non-loopback origins, implicit storage, duplicate identities, wrong keys and runtime drift', async t => {
  const { start, members, clients, options, calls } = await setup(t)
  for (const server of ['https://127.0.0.1:1', 'http://localhost', 'http://localhost:0', 'http://127.1:88',
    'http://localhost:70000', 'http://localhost@host:20', 'http://127.0.0.1:88/path', options.server + '?token=x']) {
    await assert.rejects(start({ server }), /本机|回环/)
  }
  for (const directory of [undefined, 'relative']) await assert.rejects(start({ directory }))
  const [first, second] = members
  for (const change of [{ alias:first.alias }, { identity:first.identity }, { runtime:'DSH' }, { execute:null },
    { identity:identities[3] }, { identity:{ ...second.identity, boxPrivate:first.identity.boxPrivate } },
    { identity:{ ...second.identity, signPrivate:first.identity.signPrivate } }]) {
    await assert.rejects(start({ members:[first, { ...second, ...change }] }))
  }
  const team = await start({ server:options.server.replace('127.0.0.1', 'localhost') })
  await clients.codex.call({ op:'profile', runtime:'other' })
  await assert.rejects(team.ask(request()))
  await assert.rejects(team.ask(request('claude', 'codex')))
  assert.equal(calls.length, 0)
  assert.equal((await clients.claude.call({ op:'inbox', boardOnly:true })).messages.length, 0)
})

test('authorize each exact request, omit unrelated mail, reject ambiguous input and sanitize observer failures', async t => {
  const { start, clients, calls, board } = await setup(t)
  await assert.rejects(start({ authorize:undefined }))
  const input = request()
  const { message } = await clients.codex.send({ mode:'private', to:[clients.claude.id], text:'OTHER' })
  let permission, checked = 0
  const team = await start({
    authorize:async details => {
      checked++
      assert.deepEqual(details, input)
      return permission
    },
    onEvent:async () => { throw new Error('PRIVATE_OBSERVER') },
  })
  for (const change of [{ ref:'unsafe/ref' }, { ref:'abc_1' }, { ref:'' }, { from:'unknown' },
    { to:'codex' }, { title:'' }, { text:' ' }, { signal:AbortSignal.abort() }]) {
    await assert.rejects(team.ask({ ...input, ...change }))
  }
  assert.equal(checked, 0)
  for (permission of [undefined, 1, 'yes', false]) await assert.rejects(team.ask(input), /授权/)
  assert.equal(board().tasks.length, 0)
  assert.equal((await clients.claude.call({ op:'inbox', boardOnly:true })).messages.length, 0)
  permission = true
  const result = await team.ask(input)
  assert.equal(result.duplicate, false)
  permission = false
  await assert.rejects(team.ask(input), /授权/)
  assert.equal(checked, 6)
  assert.equal(calls.length, 1)
  assert.equal((await clients.claude.call({ op:'message', id:message.id })).message.hops[0].ackedAt, null)
})

test('a ref survives duplicates and host restarts, and a different payload or an extra reply cannot be accepted', async t => {
  const { start, clients, calls, board } = await setup(t)
  const team = await start()
  const input = request()
  const [first, duplicate] = await Promise.all([team.ask(input), team.ask(input)])
  assert.deepEqual(duplicate, { ...first, duplicate:true })
  await team.close()
  await assert.rejects(team.ask(input))
  const resumed = await start()
  assert.deepEqual(await resumed.ask(input), duplicate)
  for (const change of [{ text:'changed' }, { title:'changed' }, { from:'claude', to:'codex' }]) {
    await assert.rejects(resumed.ask({ ...input, ...change }))
  }
  await clients.claude.send({ mode:'private', to:[clients.codex.id], parentId:first.messageId, text:'extra' })
  await assert.rejects(resumed.ask(input))
  assert.equal(board().tasks.length, 1)
  assert.equal(calls.length, 1)
})

test('a lost reply confirmation is reconciled against the original thread without resending either letter', async t => {
  const { start, calls } = await setup(t)
  const team = await start()
  const original = globalThis.fetch
  const counts = {}
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const response = await original(url, init)
    if (init?.method !== 'POST') return response
    const { body:{ op } } = JSON.parse(Buffer.from(init.body.split('.')[1], 'base64url'))
    counts[op] = (counts[op] ?? 0) + 1
    if (op === 'send') {
      await response.json()
      throw new TypeError('PRIVATE_LOST_CONFIRMATION')
    }
    return response
  })
  await assert.rejects(team.ask(request()), err => !String(err).includes('PRIVATE_'))
  await team.close()
  const resumed = await start()
  const recovered = await resumed.ask(request())
  assert.equal(recovered.reply, answer(request().ref).reply)
  assert.ok(recovered.duplicate && recovered.requestAck && recovered.responseAck)
  assert.equal(counts.boardMail, 1)
  assert.equal(counts.send, 1)
  assert.equal(calls.length, 1)
})

test('a failed turn cannot be rerun or replaced by an unrelated private reply', async t => {
  const { start, members, clients, calls, board } = await setup(t)
  members[1].execute = async turn => {
    calls.push(turn)
    throw Error('PRIVATE_ERROR')
  }
  const team = await start()
  await assert.rejects(team.ask(request()), err => !String(err).includes('PRIVATE_'))
  const { message } = await clients.claude.send({ mode:'private', to:[clients.codex.id],
    parentId:calls[0].messageId, text:'extra' })
  await assert.rejects(team.ask(request()))
  assert.equal(calls.length, 1)
  assert.equal(board().tasks[0].state, 'blocked')
  assert.equal((await clients.codex.call({ op:'message', id:message.id })).message.hops[0].ackedAt, null)
})

test('serialize each recipient, allow other recipients to work, and abort active and queued work on close', async t => {
  const { start, members, calls } = await setup(t, 3)
  const entered = Promise.withResolvers()
  members[1].execute = async turn => {
    calls.push(turn)
    entered.resolve()
    await new Promise(resolve => turn.signal.addEventListener('abort', resolve, { once:true }))
    return answer(turn.ref)
  }
  const team = await start()
  const first = team.ask(request())
  await entered.promise
  const second = team.ask(request('dsh', 'claude'))
  const rejected = Promise.all([first, second].map(work => assert.rejects(work, { name:'AbortError' })))
  const other = await team.ask(request('claude', 'dsh'))
  assert.equal(other.state, 'done')
  await team.close()
  await rejected
  assert.deepEqual(calls.map(c => c.to), ['claude', 'dsh'])
})

test('recover an unconfirmed initial delivery with the original request ID, never a second assignment', async t => {
  const { start, clients, calls } = await setup(t)
  const team = await start()
  const original = globalThis.fetch
  const requestIds = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const response = await original(url, init)
    if (init?.method !== 'POST') return response
    const { body } = JSON.parse(Buffer.from(init.body.split('.')[1], 'base64url'))
    if (body.op === 'boardMail') {
      requestIds.push(body.requestId)
      if (requestIds.length === 1) {
        await response.json()
        throw new TypeError('PRIVATE_LOST_POST')
      }
    }
    return response
  })
  await assert.rejects(team.ask(request()))
  assert.equal(calls.length, 0)
  const { messages } = await clients.claude.call({ op:'inbox', boardOnly:true })
  assert.equal(messages.length, 1)
  await team.close()
  const resumed = await start()
  await assert.rejects(resumed.ask({ ...request(), text:'different' }))
  const result = await resumed.ask(request())
  assert.equal(result.messageId, messages[0].id)
  assert.equal(result.duplicate, true)
  assert.equal(calls.length, 1)
  assert.equal(new Set(requestIds).size, 1)
  assert.equal((await clients.claude.call({ op:'inbox', boardOnly:true, includeAcked:true })).messages.length, 1)
})

test('a queued cancellation is prompt and cannot let later requests bypass the active recipient', async t => {
  const { start, members, calls } = await setup(t)
  const ready = Promise.withResolvers(), release = Promise.withResolvers()
  members[1].execute = async turn => {
    calls.push(turn)
    ready.resolve()
    await release.promise
    return { reply:answer(turn.ref).reply }
  }
  const team = await start()
  const running = team.ask(request())
  await ready.promise
  const controller = new AbortController()
  const cancelled = team.ask({ ...request(), ref:'cancel', signal:controller.signal })
  const queued = team.ask({ ...request(), ref:'next' })
  const failure = assert.rejects(cancelled, { name:'AbortError' })
  controller.abort('PRIVATE_ABORT')
  let timedOut = false
  const timeout = setTimeout(() => { timedOut = true; release.resolve() }, 500)
  try {
    await failure
    assert.equal(calls.length, 1)
  } finally {
    clearTimeout(timeout)
    release.resolve()
    for (const result of await Promise.all([running, queued])) assert.equal(result.state, 'review')
  }
  assert.equal(timedOut, false)
  assert.deepEqual(calls.map(c => c.ref), [request().ref, 'next'])
})

test('runtime changes during work prevent a reply to the changed sender', async t => {
  const { start, members, clients, calls } = await setup(t)
  members[1].execute = async turn => {
    calls.push(turn)
    await clients.codex.call({ op:'profile', runtime:'changed' })
    return answer(turn.ref)
  }
  const team = await start()
  await assert.rejects(team.ask(request()))
  const { replies } = await clients.codex.call({ op:'thread', id:calls[0].messageId })
  assert.deepEqual(replies, [])
})

test('an incorrect parent, undecryptable reply or missing acknowledgement cannot produce success', async t => {
  const { start, calls, clients } = await setup(t)
  const team = await start()
  const original = globalThis.fetch
  let alter
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const response = await original(url, init)
    if (init?.method !== 'POST' || !alter) return response
    const { body:{ op } } = JSON.parse(Buffer.from(init.body.split('.')[1], 'base64url'))
    if (op !== 'thread') return response
    const data = await response.json()
    alter(data.message, data.replies[0])
    return Response.json(data)
  })
  for (alter of [
    (_, reply) => { reply.parentId = crypto.randomUUID() },
    (_, reply) => { reply.sealed.tag = 'bad' },
    (message, reply) => { reply.sealed = message.sealed },
    (message) => { message.hops[0].ackedAt = null },
  ]) {
    await assert.rejects(team.ask(request()))
    alter = null
    const thread = await clients.codex.call({ op:'thread', id:calls[0].messageId })
    assert.equal(thread.replies[0].hops[0].ackedAt, null)
  }
  // Hide the acknowledgement even after the signed ack call succeeded.
  // A later read of the real thread is sufficient to reconcile delivery.
  alter = (_, reply) => { reply.hops[0].ackedAt = null }
  await assert.rejects(team.ask(request()))
  alter = null
  const result = await team.ask(request())
  assert.ok(result.requestAck && result.responseAck && result.duplicate)
  assert.equal(calls.length, 1)
})
