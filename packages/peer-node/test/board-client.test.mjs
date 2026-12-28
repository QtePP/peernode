import { before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRelay } from '../lib/http.mjs'
import { connect } from '../web/client.js'
import { createIdentity, publicIdentity, seal, signRequest, verifyRequest } from '../web/identity.js'

let sender, worker
before(async () => {
  [sender, worker] = await Promise.all([createIdentity(), createIdentity()])
})

const runtime = 'grok-bot'
const task = () => ({ to: worker.id, text: '按标题复核', requestId: crypto.randomUUID(), runtime })
const progress = (messageId, revision) => ({
  messageId, revision, eventId: crypto.randomUUID(),
  payload: { summary: '已核对标题', percent: 50, items: ['核对'], details: { ok: true } },
})

test('only a designated Bot can publish encrypted progress and the dispatcher can resume the same stream', async t => {
  const relay = await createRelay({ port: 0, directory: ':memory:' })
  t.after(() => relay.close())
  const owner = await connect(relay.url, sender)
  const agent = await connect(relay.url, worker)
  await owner.join({ name: '派单', origin: '本机', kind: 'bot', runtime: 'codex' })
  await agent.join({ name: '执行', origin: '工作站', kind: 'bot', runtime })
  await owner.call({ op: 'meet', target: worker.id })
  await agent.call({ op: 'meet', target: sender.id })
  const input = task()
  const { message } = await owner.board.send(input)
  const messageId = message.id
  assert.equal(message.boardRuntime, runtime)
  assert.equal(await agent.read(message), input.text)
  assert.equal((await owner.board.send(input)).message.id, messageId)
  await assert.rejects(owner.board.send({ ...input, text: '另一个任务' }))
  const first = progress(messageId, 1)
  await assert.rejects(owner.board.push(first))
  const info = await agent.board.info(messageId)
  assert.deepEqual(info, { messageId, sender: owner.id, target: agent.id, runtime, revision: 0, closed: false })
  assert.deepEqual((await owner.board.pull({ messageId })).events, [])
  const sent = await agent.board.push(first)
  assert.equal(sent.duplicate, false)
  const retried = await agent.board.push({ ...first, payload: { details: { ok: true }, ...first.payload } })
  assert.equal(retried.duplicate, true)
  await assert.rejects(agent.board.push({ ...first, payload: { summary: '不同进度' } }))
  const next = { ...progress(messageId, 2), payload: { summary: '等待确认', percent: null } }
  await agent.board.push(next)
  const raw = await owner.call({ op: 'boardPull', messageId, after: 0, limit: 2 })
  assert.ok(raw.events[0].sealed)
  assert.doesNotMatch(JSON.stringify(raw), /已核对标题|等待确认|按标题复核/)
  await assert.rejects(agent.board.pull({ messageId }))
  const page = await owner.board.pull({ messageId, limit: 1 })
  assert.equal(page.revision, 2)
  assert.deepEqual(page.events, [{
    eventId: first.eventId, revision: 1, at: raw.events[0].at, payload: first.payload,
  }])
  const resumed = await connect(relay.url, sender)
  assert.equal((await resumed.board.close(messageId)).closed, true)
  // The reply to the last write could have been lost before the owner closed it.
  assert.equal((await agent.board.push(next)).duplicate, true)
  await assert.rejects(agent.board.push({ ...next, eventId: crypto.randomUUID() }))
  await assert.rejects(agent.board.push(progress(messageId, 3)))
  const rest = await resumed.board.pull({ messageId, after: 1 })
  assert.equal(rest.closed, true)
  assert.deepEqual(rest.events.map(e => e.payload), [next.payload])
  assert.deepEqual((await owner.call({ op: 'thread', id: messageId })).replies, [])
})

test('unsupported relays, cancelled requests and invalid inputs fail before delivery', async t => {
  let supported = false
  let posts = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'POST') posts++
    return Response.json({ protocol: 'peer-node/1', serverId: crypto.randomUUID(), boardProtocol: supported ? 1 : undefined })
  })
  const legacy = await connect('https://example.invalid', sender)
  await assert.rejects(legacy.board.send(task()), /看板/)
  supported = true
  const { board } = await connect('https://example.invalid', sender)
  const id = crypto.randomUUID()
  const event = progress(id, 1)
  const cancelled = { signal: AbortSignal.abort() }
  await assert.rejects(board.send(task(), cancelled), { name: 'AbortError' })
  await assert.rejects(board.info(id, cancelled), { name: 'AbortError' })
  await assert.rejects(board.close(id, cancelled), { name: 'AbortError' })
  await assert.rejects(board.pull({ messageId: id }, cancelled), { name: 'AbortError' })
  await assert.rejects(board.push(event, cancelled), { name: 'AbortError' })
  for (const change of [{ to: sender.id }, { to: [worker.id] }, { requestId: undefined }, { requestId: 'pn32-order-a' },
    { text: ' ' }, { runtime: '' }, { channel: ' plaza ' }, { channel: {} }]) {
    await assert.rejects(board.send({ ...task(), ...change }))
  }
  for (const payload of [null, [], 'hi', { text: '中'.repeat(8000) }, { percent: NaN }, { title: undefined }]) {
    await assert.rejects(board.push({ ...event, payload }))
  }
  await assert.rejects(board.push({ ...event, revision: 0 }))
  await assert.rejects(board.push({ ...event, eventId: 'missing' }))
  await assert.rejects(board.pull({ messageId: id, limit: 51 }))
  await assert.rejects(board.pull({ messageId: id, after: -1 }))
  assert.equal(posts, 0)
})

test('offline progress is verified at publication and each event belongs to this exact assignment', async t => {
  const serverId = crypto.randomUUID()
  const messageId = crypto.randomUUID()
  const { payload, eventId, revision } = progress(messageId, 1)
  const binding = { sender: sender.id, target: worker.id, runtime, messageId }
  const at = Date.now() - 86_400_000
  const signed = await signRequest(worker, serverId, { op: 'boardEvent', ...binding, revision, eventId, payload }, at)
  const sealed = await seal(signed, [worker, sender].map(publicIdentity))
  const record = { revision, eventId, at, sealed }
  const distant = { ...binding, revision, closed: false, events: [record] }
  let response = distant
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method !== 'POST') return Response.json({ protocol: 'peer-node/1', serverId, boardProtocol: 1 })
    const { body, from } = await verifyRequest(init.body, serverId, () => sender)
    assert.equal(from, sender.id)
    if (body.op === 'directory') return Response.json({ nodes: [publicIdentity(worker)] })
    assert.equal(body.op, 'boardPull')
    return Response.json(response)
  })
  const { board } = await connect('https://example.invalid', sender)
  assert.deepEqual((await board.pull({ messageId })).events[0].payload, payload)
  for (const change of [
    { runtime: 'codex' }, { events: [] }, { messageId: crypto.randomUUID() },
    { events: [{ ...record, eventId: crypto.randomUUID() }] },
    { events: [{ ...record, at: at + 130_000 }] }, { events: [{ ...record, revision: 2 }] },
  ]) {
    response = { ...distant, ...change }
    await assert.rejects(board.pull({ messageId }))
  }
})
