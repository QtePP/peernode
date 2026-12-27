import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { openRelay } from '../lib/relay.mjs'
import { createIdentity, publicIdentity, signRequest } from '../web/identity.js'
import { createRuntimeDaemon } from './daemon.mjs'

// No files, sockets, real identities, inbox items or model calls.
const node = slug => ({ slug, identity: { id: 'test-' + slug }, replayExisting: true })
function fixture(t, { leaseMs = 75_000, onPresence, onJoin } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  const calls = []
  const events = []
  const expires = new Map()
  const config = {
    http: false, autoPoll: false, reportUrl: '', relayUrl: 'mock://unused',
    logger: (event, fields) => events.push({ event, ...fields }),
    registry: { create: () => ({ createExecutor: () => () => assert.fail('unexpected model call') }) },
    connectImpl: async (_url, { id }) => ({
      id, info: { leaseMs },
      async join() {
        await onJoin?.(id)
        return { created: true, node: { id, online: true } }
      },
      async call(body, options) {
        if (body.op === 'inbox') return { messages: [] }
        assert.equal(body.op, 'presence')
        const call = { id, status: body.status, at: Date.now(), signal: options?.signal }
        calls.push(call)
        const override = await onPresence?.(call)
        if (override) return override
        if (body.status === 'online') expires.set(id, Date.now() + leaseMs)
        else expires.delete(id)
        return { at: Date.now(), online: body.status === 'online' }
      },
    }),
    nodes: [node('a')],
  }
  async function advance(ms) {
    t.mock.timers.tick(ms)
    await flush()
  }
  return { config, calls, events, expires, advance }
}

test('leases renew independently of polling for initial and newly activated nodes', async t => {
  const { config, calls, expires, advance } = fixture(t)
  const daemon = await createRuntimeDaemon(config)
  t.after(() => daemon.close())
  await daemon.activateNode(node('b'))
  await daemon.activateNode({ ...node('local'), connectToRelay: false })
  for (let i = 0; i < 35; i++) {
    await advance(5_000)
    for (const id of ['test-a', 'test-b']) assert.ok(expires.get(id) > Date.now())
  }
  assert.deepEqual(daemon.snapshotNodes().map(n => n.online), [true, true, false])
  assert.ok(calls.filter(c => c.signal).length >= 6)
  await Promise.all([daemon.close(), daemon.close()])
  assert.equal(expires.size, 0)
  assert.deepEqual(calls.filter(c => c.status === 'offline').map(c => c.id).sort(), ['test-a', 'test-b'])
  const count = calls.length
  await advance(150_000)
  assert.equal(calls.length, count)
  assert.ok(daemon.snapshotNodes().every(n => !n.online))
  await assert.rejects(daemon.activateNode(node('late')), /closed/i)
})

test('renewal failure, expiry and recovery are visible without leaking relay error bodies', async t => {
  let failure = true
  const { config, events, advance } = fixture(t, {
    leaseMs: 9_000,
    onPresence({ status, signal }) {
      if (signal && status === 'online' && failure) throw Object.assign(new Error('private-error-body'), { status: 503 })
    },
  })
  const daemon = await createRuntimeDaemon(config)
  t.after(() => daemon.close())
  const state = () => daemon.snapshotNodes()[0]
  await advance(4_000)
  assert.equal(state().online, false)
  assert.equal(state().presence.state, 'degraded')
  assert.equal(state().presence.totalFailures, 1)
  await daemon.pollOnce()
  assert.equal(state().online, false)
  await advance(5_000)
  assert.equal(state().presence.state, 'expired')
  assert.doesNotMatch(JSON.stringify([state(), events]), /private-error-body/)
  failure = false
  await advance(2_000)
  assert.equal(state().online, true)
  assert.equal(state().presence.consecutiveFailures, 0)
  assert.ok(state().presence.leaseExpiresAt > Date.now())
})

test('close drains an in-flight pulse before releasing this session, even when another is online', async t => {
  const waiting = Promise.withResolvers()
  const { config, calls, advance } = fixture(t, {
    leaseMs: 9_000,
    onPresence({ status, signal }) {
      if (status === 'offline') return { online: true, at: Date.now() }
      if (signal) return waiting.promise
    },
  })
  const daemon = await createRuntimeDaemon(config)
  await advance(4_000)
  await advance(6_000)
  assert.equal(daemon.nodes.get('a').online, false)
  const closing = daemon.close()
  await flush()
  assert.deepEqual(calls.map(c => c.status), ['online', 'online'])
  waiting.resolve({ online: true, at: Date.now() })
  await closing
  await advance(20_000)
  assert.deepEqual(calls.map(c => c.status), ['online', 'online', 'offline'])
  assert.equal(daemon.snapshotNodes()[0].presence.state, 'offline')
})

test('negative presence acknowledgements and failed release do not claim online or clean shutdown', async t => {
  const { config, events, advance } = fixture(t, {
    leaseMs: 9_000,
    onPresence({ status, signal }) {
      if (status === 'offline') throw new Error('private-error-body')
      if (signal) return { online: false }
    },
  })
  const daemon = await createRuntimeDaemon(config)
  await advance(4_000)
  assert.equal(daemon.snapshotNodes()[0].online, false)
  await daemon.close()
  assert.equal(daemon.snapshotNodes()[0].presence.state, 'release_failed')
  assert.ok(events.some(e => e.event === 'presence_release_failed'))
  assert.doesNotMatch(JSON.stringify(events), /private-error-body/)
})

test('partial startup failure does not leave leases or timers behind', async t => {
  const { config, expires, calls, advance } = fixture(t, {
    async onJoin(id) {
      if (id === 'test-bad') {
        await flush()
        throw new Error('join denied')
      }
    },
  })
  config.nodes.push(node('bad'))
  await assert.rejects(createRuntimeDaemon(config), /join denied/)
  assert.equal(expires.size, 0)
  const count = calls.length
  await advance(150_000)
  assert.equal(calls.length, count)
})

test('a pending activation cannot be duplicated or outlive a concurrent shutdown', async t => {
  const joining = Promise.withResolvers()
  const { config, expires, calls, advance } = fixture(t, {
    onJoin: id => id === 'test-b' ? joining.promise : undefined,
  })
  const daemon = await createRuntimeDaemon(config)
  const activation = assert.rejects(daemon.activateNode(node('b')), /closed/i)
  await flush()
  await assert.rejects(daemon.activateNode(node('b')), /already active/)
  const closing = daemon.close()
  joining.resolve()
  await Promise.all([activation, closing])
  assert.equal(expires.size, 0)
  assert.equal(calls.filter(c => c.id === 'test-b' && c.status === 'offline').length, 1)
  const count = calls.length
  await advance(150_000)
  assert.equal(calls.length, count)
})

test('in-memory relay keeps uninterrupted uptime across two leases and releases only the daemon session', async t => {
  const { config, advance } = fixture(t)
  const identity = await createIdentity()
  const relay = openRelay({ directory: ':memory:', clock: () => Date.now() })
  const send = async (body, session = 'daemon') => relay.handle(
    await signRequest(identity, relay.info.serverId, { ...body, session }, Date.now()),
  )
  let lastCall
  const client = {
    id: identity.id, info: relay.info,
    join: profile => send({ ...profile, op: 'join', identity: publicIdentity(identity) }),
    call: body => (lastCall = send(body)),
  }
  const daemon = await createRuntimeDaemon({
    ...config, nodes: [{ ...node('a'), identity }], connectImpl: async () => client,
  })
  t.after(async () => { await daemon.close(); relay.close() })
  const readNode = async () => (await send({ op: 'state' })).nodes[0]
  for (let i = 0; i < 17; i++) {
    await advance(10_000)
    await lastCall
    await flush()
  }
  assert.equal((await readNode()).uptimeMs, 170_000)
  await send({ op: 'presence', status: 'online' }, 'other')
  await daemon.close()
  assert.equal(daemon.snapshotNodes()[0].presence.state, 'offline')
  assert.equal((await readNode()).online, true)
  await send({ op: 'presence', status: 'offline' }, 'other')
  assert.equal((await readNode()).online, false)
})
