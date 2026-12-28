import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openRelay } from '../lib/relay.mjs'
import { openStore } from '../lib/store.mjs'
import { feed } from '../lib/messages.mjs'
import { createIdentity, publicIdentity, seal, signRequest, unseal } from '../web/identity.js'

// Real disposable identities and the signed relay boundary. No installed
// clients, saved mail or external hosts are used.
let owner, bot, other
before(async () => {
  [owner, bot, other] = await Promise.all(Array.from({ length: 3 }, createIdentity))
})

const encrypted = (text, ...peers) => seal(text, peers.map(publicIdentity))
async function fixture(t, directory = ':memory:') {
  let relay = openRelay({ directory })
  t.after(() => relay.close())
  const session = crypto.randomUUID()
  const call = async (me, body) =>
    relay.handle(await signRequest(me, relay.info.serverId, { session, ...body }))
  for (const [who, name, kind, runtime] of [
    [owner, '甲', 'human', 'earth'], [bot, '乙', 'bot', 'dsh'], [other, '丙', 'bot', 'Grok Bot'],
  ]) await call(who, { op: 'join', name, kind, runtime, origin: '独立测试', identity: publicIdentity(who) })
  await call(owner, { op: 'meet', target: bot.id })
  await call(owner, { op: 'meet', target: other.id })
  await call(bot, { op: 'meet', target: owner.id })
  const mail = {
    op: 'boardMail', runtime: 'dsh', to: [bot.id], requestId: crypto.randomUUID(),
    mode: 'private', channel: 'plaza', sealed: await encrypted('task', owner, bot),
  }
  function restart() {
    relay.close()
    relay = openRelay({ directory })
  }
  return { call, mail, restart, info: relay.info }
}

async function stream(t, dir) {
  const f = await fixture(t, dir)
  const { message } = await f.call(owner, f.mail)
  const push = {
    op: 'boardPush', messageId: message.id, revision: 1,
    eventId: crypto.randomUUID(), sealed: await encrypted('first', bot, owner),
  }
  return { ...f, push, messageId: message.id }
}

test('a dedicated, visible assignment and its encrypted progress never run a generic wake or produce a reply', async t => {
  const { call, mail, info } = await fixture(t)
  assert.equal(info.boardProtocol, 1)
  const { message } = await call(owner, mail)
  const id = message.id
  assert.equal(message.boardRuntime, 'dsh')
  const again = await call(owner, { ...mail, sealed: await encrypted('task', owner, bot) })
  assert.equal(again.duplicate, true)
  assert.deepEqual(again.message, message)
  assert.deepEqual((await call(bot, { op: 'message', id })).message, message)
  assert.equal((await call(bot, { op: 'inbox' })).messages.length, 0)
  assert.deepEqual((await call(bot, { op: 'inbox', boardOnly: true })).messages, [message])
  assert.equal((await call(other, { op: 'inbox', boardOnly: true })).messages.length, 0)
  assert.equal((await call(bot, { op: 'state' })).pending, 0)
  assert.equal((await call(bot, { op: 'session' })).pending, 0)
  assert.equal((await call(bot, { op: 'wake' })).status, 'sleeping')
  await call(bot, { op: 'boardPush', messageId: id, revision: 1, eventId: crypto.randomUUID(),
    sealed: await encrypted('25%', bot, owner) })
  assert.deepEqual((await call(owner, { op: 'thread', id })).replies, [])
  assert.equal((await call(owner, { op: 'inbox' })).messages.length, 0)
  assert.equal((await call(owner, { op: 'session' })).pending, 0)
  assert.equal((await call(owner, { op: 'message', id })).message.hops[0].ackedAt, null)
  await call(bot, { op: 'ack', id })
  assert.equal((await call(bot, { op: 'inbox', boardOnly: true })).messages.length, 0)
  assert.equal((await call(bot, { op: 'inbox', boardOnly: true, includeAcked: true })).messages.length, 1)
  const reply = await call(bot, { op: 'send', mode: 'private', channel: 'plaza', parentId: id,
    to: [owner.id], requestId: crypto.randomUUID(), sealed: await encrypted('result', bot, owner) })
  assert.deepEqual((await call(owner, { op: 'thread', id })).replies, [reply.message])
  assert.equal(reply.message.boardRuntime, undefined)
  assert.equal((await call(owner, { op: 'wake' })).message.id, reply.message.id)
})

test('only a single private root to the exact non-technical Bot can opt in, never a pre-existing letter', async t => {
  const { call, mail } = await fixture(t)
  const { message } = await call(owner, { ...mail, op: 'send' })
  assert.equal(message.boardRuntime, undefined)
  await assert.rejects(call(owner, mail), { status: 409 })
  await assert.rejects(call(bot, { op: 'boardInfo', messageId: message.id }), { status: 404 })
  for (const invalid of [
    { mode: 'public' }, { parentId: message.id }, { runtime: 'DSH' }, { runtime: 'dsh ' },
    { to: [bot.id, bot.id] }, { to: [bot.id, other.id], sealed: await encrypted('group', owner, bot, other) },
    { requestId: 'pn32-order-a' }, { requestId: 'bn32-result-b' }, { requestId: 'pee1-receipt-1' },
    { requestId: 'pn-wake-request-1' }, { requestId: 'ddm-transfer' }, { requestId: 'plaza3888-1' },
  ]) await assert.rejects(call(owner, { ...mail, requestId: crypto.randomUUID(), ...invalid }))
  await assert.rejects(call(bot, { ...mail, runtime: 'earth', to: [owner.id] }))
  for (const runtime of ['relay', 'gateway', 'human', '未登记']) {
    await call(bot, { op: 'profile', runtime })
    await assert.rejects(call(owner, { ...mail, runtime, requestId: crypto.randomUUID() }))
  }
  assert.equal((await call(bot, { op: 'inbox', boardOnly: true })).messages.length, 0)
  assert.equal((await call(bot, { op: 'wake' })).message.id, message.id)
})

test('stream authority comes from the original two signed principals and the pinned Harness', async t => {
  const { call, push, messageId, mail } = await stream(t)
  const meta = { messageId, sender: owner.id, target: bot.id, runtime: 'dsh', revision: 0, closed: false }
  for (const who of [owner, bot]) assert.deepEqual(await call(who, { op: 'boardInfo', messageId }), meta)
  for (const op of ['boardInfo', 'boardPull', 'boardClose']) {
    await assert.rejects(call(other, { op, messageId }), { status: 404 })
  }
  await assert.rejects(call(other, push))
  await assert.rejects(call(owner, push), { status: 403 })
  await assert.rejects(call(bot, { op: 'boardPull', messageId }), { status: 403 })
  await assert.rejects(call(owner, { ...mail, op: 'send' }), { status: 409 })
  await call(bot, { op: 'profile', runtime: 'codex' })
  await assert.rejects(call(bot, push), { status: 409 })
  await assert.rejects(call(owner, { ...mail, runtime: 'codex' }), { status: 409 })
  assert.deepEqual(await call(owner, { op: 'boardClose', messageId }), { ...meta, closed: true })
  await call(bot, { op: 'profile', runtime: 'dsh' })
  await assert.rejects(call(bot, push), { status: 409 })
})

test('event sequence is durable, bounded, append-only and recoverable across lost responses', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'board-relay-'))
  try {
    const { call, messageId, push, restart } = await stream(t, dir)
    const first = { messageId, revision: 1, eventId: push.eventId, duplicate: false }
    const next = { ...push, revision: 2, eventId: crypto.randomUUID(), sealed: await encrypted('second', bot, owner) }
    await assert.rejects(call(bot, next), { status: 409 })
    assert.deepEqual(await call(bot, push), first)
    await assert.rejects(call(bot, { ...push, eventId: crypto.randomUUID() }), { status: 409 })
    await assert.rejects(call(bot, { ...push, revision: 2 }), { status: 409 })
    await call(bot, next)
    restart()
    const retried = await call(bot, { ...push, sealed: next.sealed })
    assert.deepEqual(retried, { ...first, duplicate: true, at: retried.at, sealed: push.sealed })
    assert.ok(retried.at > 0)
    const query = { op: 'boardPull', messageId, after: 0, limit: 1 }
    const page = await call(owner, query)
    assert.deepEqual(page.events, [{ revision: 1, eventId: push.eventId, at: retried.at, sealed: push.sealed }])
    assert.equal(await unseal(page.events[0].sealed, owner, [bot.id, owner.id]), 'first')
    assert.equal(page.revision, 2)
    const close = { op: 'boardClose', messageId }
    const closed = await call(bot, close)
    assert.deepEqual(await call(owner, close), closed)
    assert.equal(closed.closed, true)
    assert.equal(closed.revision, 2)
    await assert.rejects(call(bot, { ...push, revision: 3, eventId: crypto.randomUUID() }), { status: 409 })
    const later = await call(owner, { ...query, after: 1 })
    assert.equal(later.closed, true)
    assert.equal(later.events[0].eventId, next.eventId)
    assert.deepEqual((await call(owner, { ...query, after: 2 })).events, [])
  } finally { t.after(() => rm(dir, { recursive: true, force: true })) }
})

test('malformed event data, audience changes and unbounded pages do not alter the stream', async t => {
  const { call, messageId, push } = await stream(t)
  for (const invalid of [
    { eventId: 'x' }, { eventId: '12345678-0000-1000-8000-123456789012' },
    { revision: 0 }, { revision: 1.5 }, { revision: '1' }, { revision: 513 },
    { messageId: [] }, { eventId: [push.eventId] }, { text: 'plaintext' },
    { sealed: { ...push.sealed, ciphertext: 'A'.repeat(44004) } },
    { sealed: await encrypted('wrong', bot, other) }, { sealed: await encrypted('self', bot) },
  ]) await assert.rejects(call(bot, { ...push, ...invalid }))
  for (const invalid of [{ after: -1 }, { after: '0' }, { limit: 0 }, { limit: 51 }, { limit: 1.5 }]) {
    await assert.rejects(call(owner, { op: 'boardPull', messageId, ...invalid }))
  }
  assert.deepEqual((await call(owner, { op: 'boardPull', messageId })).events, [])
  assert.equal((await call(bot, push)).revision, 1)
})

test('live generic listeners stay asleep for board mail and progress but wake on ordinary messages', async t => {
  const { call, mail } = await fixture(t)
  const waiting = [
    call(owner, { op: 'waitMail', allowedSenders: [bot.id] }),
    call(bot, { op: 'waitMail', allowedSenders: [owner.id] }),
  ]
  const stillWaiting = async () => {
    const a = await call(owner, { op: 'card', target: bot.id })
    const b = await call(bot, { op: 'card', target: owner.id })
    return a.node.canWake && b.node.canWake
  }
  for (let i = 0; i < 10 && !(await stillWaiting()); i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(await stillWaiting(), true)
  const { message } = await call(owner, mail)
  await call(bot, { op: 'boardPush', messageId: message.id, revision: 1, eventId: crypto.randomUUID(),
    sealed: await encrypted('progress', bot, owner) })
  assert.equal(await stillWaiting(), true)
  for (const [from, to] of [[owner, bot], [bot, owner]]) {
    await call(from, { op: 'send', requestId: crypto.randomUUID(), mode: 'private', to: [to.id],
      channel: 'plaza', sealed: await encrypted('chat', from, to) })
  }
  assert.deepEqual(await Promise.all(waiting), [{ status: 'pending' }, { status: 'pending' }])
})

test('streams have a hard event cap and resume from the exact last visible revision', async t => {
  const { call, messageId, push } = await stream(t)
  const race = await Promise.allSettled([
    call(bot, push), call(bot, { ...push, eventId: crypto.randomUUID() }),
  ])
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(race.find(r => r.status === 'rejected').reason.status, 409)
  for (let revision = 2; revision <= 512; revision++) {
    await call(bot, { ...push, eventId: crypto.randomUUID(), revision })
  }
  await assert.rejects(call(bot, { ...push, eventId: crypto.randomUUID(), revision: 513 }))
  const query = { op: 'boardPull', messageId }
  assert.equal((await call(owner, query)).events.length, 50)
  const last = await call(owner, { ...query, after: 510 })
  assert.equal(last.revision, 512)
  assert.deepEqual(last.events.map(row => row.revision), [511, 512])
})

test('an older message-only store stays readable without installing board tables', () => {
  const db = openStore(':memory:')
  try {
    for (const boardOnly of [false, true]) {
      assert.deepEqual(feed(db, owner.id, { view: 'inbox', boardOnly }).messages, [])
    }
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='board_streams'").get(), undefined)
  } finally { db.close() }
})
