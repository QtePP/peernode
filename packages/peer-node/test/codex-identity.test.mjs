// Isolated transport and native ownership fixtures. No model or account.
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openSessionBots, sessionBotId } from 'peer-node/session-bots'
import { createCodexIdentityHandler } from 'peer-node/codex-identity'

const workspace = join(tmpdir(), 'sample-workspace')
const root = 'thr_root'
const child = 'thr_child'
const turn = 'unit_turn'
const address = character => 'n_' + character.repeat(43)

function params(thread = child, session = thread) {
  return {
    name: 'peernode_self', arguments: {}, _meta: {
      threadId: thread, sessionId: session, callId: 'sample-call', turnId: turn,
      'x-codex-turn-metadata': { thread_id: thread, session_id: session, turn_id: turn },
    },
  }
}

async function fixture(t, { agentNamespace, projection = 'project-snapshot', available } = {}) {
  const core = openSessionBots({ agentNamespace })
  t.after(() => core.close())
  const entries = new Map()
  function add(sessionId, letter, parentSessionId) {
    const native = { runtime: 'codex', workspace, sessionId }
    const row = core.record({ ...native, event: 'created', ...(parentSessionId ? { parentSessionId } : {}) })
    const binding = {
      ...native, kind: 'agent', source: 'session', sid: row.sid, serverId: 'unit',
      revision: row.revision, address: address(letter), restricted: true,
    }
    core.observeAddress(row.sid, binding)
    entries.set(sessionId, binding)
  }
  add(root, 'a')
  add(child, 'b', root)
  add('thr_sibling', 'c', root)
  add('thr_leaf', 'd', child)

  const state = { lookups: 0, opened: 0, disposed: 0, before: {}, after: {}, change: null }
  const host = {
    workspace, agentNamespace,
    server: () => 'unit',
    lookup({ thread }) {
      const { sid, address } = entries.get(thread)
      const patch = ++state.lookups === 1 ? state.before : state.after
      return { thread, sid, address, workspace, turn, active: true, ...patch }
    },
    open(id) {
      ++state.opened
      const entry = entries.get(id)
      const source = {
        sid: entry.sid, core, available,
        current() {
          return {
            runtime: 'codex', workspace, sessionId: id, serverId: 'unit', projection, agentNamespace,
            bindings: [entry], ...state.change,
          }
        },
      }
      return { source, dispose() { ++state.disposed } }
    },
  }
  const handler = createCodexIdentityHandler(host)
  const rpc = (method, params) => handler({ jsonrpc: '2.0', id: 1, method, params })
  const call = async input => (await rpc('tools/call', input ?? params())).result
  const init = await rpc('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  return { state, host, entries, core, rpc, call }
}

test('public entry requires explicit host and only exposes the read-only self call', async t => {
  assert.throws(() => createCodexIdentityHandler({ workspace }))
  const { host, rpc, state } = await fixture(t)
  const handler = createCodexIdentityHandler(host)
  const request = { jsonrpc: '2.0', method: 'tools/list' }
  assert.equal(await handler(request), undefined)
  assert.equal((await handler({ ...request, id: 2 })).error.code, -32002)
  assert.equal((await rpc('run/task')).error.code, -32601)
  const { tools } = (await rpc('tools/list')).result
  assert.deepEqual(tools.map(d => d.name), ['peernode_self'])
  assert.equal(tools[0].inputSchema.additionalProperties, false)
  assert.equal(tools[0].annotations.readOnlyHint, true)
  assert.equal(tools[0].annotations.openWorldHint, false)
  assert.equal(state.lookups, 0)
})

test('a bound, unassigned child receives only its own short identity and no execution rights', async t => {
  const { entries, core, call, state } = await fixture(t, { agentNamespace: 'scope' })
  const before = core.snapshot()
  const output = await call(params(child, root))
  const info = output.structuredContent
  assert.deepEqual(JSON.parse(output.content[0].text), info)
  assert.equal(info.sidPrefix, entries.get(child).sid.slice(0, 12))
  assert.equal(info.nativeParent, entries.get(root).sid.slice(0, 12))
  assert.equal(info.creator, null)
  assert.equal(info.directChildren, 1)
  assert.equal(info.role, null)
  assert.equal(info.roleSource, 'unassigned')
  assert.equal(info.confirmedTeams, null)
  assert.equal(info.pendingInvitations, null)
  assert.equal(info.nativeTeams, 0)
  assert.equal(info.grantsExecution, false)
  assert.equal(state.lookups, 2)
  assert.equal(state.disposed, 1)
  for (const s of [workspace, child, entries.get(child).sid, address('b')])
    assert.ok(!JSON.stringify(output).includes(s))
  assert.deepEqual(core.snapshot(), before)
})

test('multiple callers use their own binding; a claimed sibling cannot corroborate a child', async t => {
  const { entries, call } = await fixture(t)
  const [a, b] = await Promise.all([call(params(root)), call(params('thr_leaf', root))])
  assert.equal(a.structuredContent.sidPrefix, entries.get(root).sid.slice(0, 12))
  assert.equal(b.structuredContent.sidPrefix, entries.get('thr_leaf').sid.slice(0, 12))
  assert.equal(b.structuredContent.nativeParent, entries.get(child).sid.slice(0, 12))
  assert.equal((await call(params(child, 'thr_sibling'))).content[0].text, 'NOT_ANCESTOR')
})

test('selectors, mismatched native metadata and other tools cannot trigger lookup', async t => {
  const { call, state } = await fixture(t)
  const p = params(), m = p._meta
  for (const override of [
    { arguments: null }, { arguments: [] }, { arguments: { sid: root } },
    { name: 'peernode_team' }, { name: 'peernode_dispatch' }, { sid: child },
    { _meta: {} }, { _meta: { ...m, threadId: root } }, { _meta: { ...m, sessionId: root } },
    { _meta: { ...m, turnId: 'wrong' } }, { _meta: { ...m, callId: null } },
  ]) assert.equal((await call({ ...p, ...override })).isError, true)
  assert.equal(state.lookups, 0)
  assert.equal(state.opened, 0)
})

test('current turn, workspace, namespace, address and visibility are independently checked', async t => {
  const { call, state } = await fixture(t)
  for (const change of [
    { active: false }, { turn: 'stale' }, { thread: root }, { workspace: join(tmpdir(), 'other') },
    { sid: sessionBotId({ runtime: 'codex', sessionId: child, workspace }, { agentNamespace: 'other' }) },
    { address: address('a') },
  ]) {
    state.lookups = 0
    state.before = change
    assert.equal((await call()).isError, true)
    assert.equal(state.opened, state.disposed)
  }
  const restricted = await fixture(t, { available: () => false })
  assert.equal((await restricted.call()).isError, true)
  const unknown = await fixture(t, { projection: 'unavailable' })
  assert.equal((await unknown.call()).structuredContent.nativeTeams, null)
})

test('a change before response withholds data and closes the view even on a private error', async t => {
  const { state, call, entries } = await fixture(t)
  for (const change of [{ active: false }, { address: address('d') }, { turn: 'newer' }]) {
    state.lookups = 0
    state.after = change
    assert.equal((await call()).isError, true)
    assert.equal(state.opened, state.disposed)
  }
  state.after = {}
  const pending = call()
  entries.get(child).revision++
  const stale = await pending
  assert.equal(stale.isError, true)
  assert.equal(stale.content[0].text, 'SELF_UNAVAILABLE')
  entries.get(child).revision--
  state.change = { get archived() { throw Error('not for transport') } }
  const denied = await call()
  assert.equal(denied.isError, true)
  assert.ok(!JSON.stringify(denied).includes('not for transport'))
  assert.equal(state.opened, state.disposed)
})
