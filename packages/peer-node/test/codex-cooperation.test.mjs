// Synthetic native sessions, private temporary ledger, no account or transport.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSessionBots } from 'peer-node/session-bots'
import { createCodexCooperationHandler, createCodexIdentityHandler } from 'peer-node/codex-identity'

const a = 'thr_a', b = 'thr_b', c = 'thr_c'
const name = 'peernode_cooperate'
async function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'codex-members-')))
  const file = join(workspace, 'participants.sqlite')
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const runtime = 'codex', serverId = 'fixture', agentNamespace = 'local'
  const scoped = openSessionBots({ agentNamespace })
  t.after(() => scoped.close())
  const bindings = new Map()
  const members = [a, b, c].map((id, i) => {
    const address = 'n_' + String(i).repeat(43)
    const parent = id === a ? undefined : a
    const native = { workspace, runtime, sessionId: id }
    const { sid, revision } = scoped.record({ ...native, event: 'created', parentSessionId: parent })
    const binding = { ...native, sid, address, serverId, revision, kind: 'agent', source: 'session' }
    scoped.observeAddress(sid, binding)
    bindings.set(id, binding)
    return { id, address, parent }
  })
  const state = { active: true, closed: 0, approvals: [], approve: () => true, roster: members }
  const host = {
    workspace, agentNamespace, file, server: () => serverId,
    lookup({ thread }) {
      const { sid, address } = bindings.get(thread)
      return { thread, workspace, sid, address, turn: 't', active: state.active }
    },
    open(sessionId) {
      const entry = bindings.get(sessionId)
      return {
        sid: entry.sid, core: scoped,
        current: () => ({ runtime, workspace, agentNamespace, sessionId, serverId, bindings: [entry] }),
        cooperationContext: () => ({ workspace, runtime, sessionId, serverId, agentNamespace, members: state.roster }),
        dispose() { state.closed++ },
      }
    },
    authorize(request) {
      state.approvals.push(request)
      return state.approve(request)
    },
  }
  async function connect(factory) {
    const handler = factory(host)
    const rpc = async (method, params) => (await handler({ id: 1, jsonrpc: '2.0', method, params })).result
    await rpc('initialize')
    return {
      list: async () => (await rpc('tools/list')).tools,
      call: (thread, args, session = a, tool = name) => rpc('tools/call', {
        name: tool, arguments: args,
        _meta: { threadId: thread, sessionId: session, callId: 'call',
          'x-codex-turn-metadata': { thread_id: thread, session_id: session, turn_id: 't' } },
      }),
    }
  }
  return { ...await connect(createCodexCooperationHandler), state, host, connect, members, bindings, file }
}

test('separate handlers never offer each other’s tools or a review route', async t => {
  const f = await fixture(t)
  const self = await f.connect(createCodexIdentityHandler)
  assert.deepEqual((await self.list()).map(d => d.name), ['peernode_self'])
  const tools = await f.list()
  assert.deepEqual(tools.map(d => d.name), [name])
  assert.deepEqual(tools[0].inputSchema.properties.action.enum,
    ['list', 'invite', 'accept', 'decline', 'withdraw', 'leave', 'available', 'hide'])
  assert.throws(() => createCodexCooperationHandler({ ...f.host, authorize: undefined }))
  assert.equal((await self.call(a, { action: 'list' })).isError, true)
  assert.equal((await f.call(a, {}, a, 'peernode_self')).isError, true)
  assert.equal((await f.call(b, { action: 'review' })).isError, true)
  assert.equal((await f.call(b, { action: 'list', sid: a })).isError, true)
  assert.equal((await f.call(b, { action: 'list' }, c)).isError, true)
  assert.equal(existsSync(f.file), false)
})

test('other sessions decide for themselves; consent survives reconnect without any execution grant', async t => {
  const f = await fixture(t)
  const roster = (await f.call(a, { action: 'list' })).structuredContent
  assert.equal(roster.candidates.length, 2)
  const memberRef = roster.candidates.find(r => r.sidPrefix === f.bindings.get(b).sid.slice(0, 12)).memberRef
  const invite = { action: 'invite', requestId: 'offer', teamId: 'test', memberRef }
  const offer = (await f.call(a, invite)).structuredContent
  assert.equal(offer.status, 'invited')
  const accept = { action: 'accept', invitationId: offer.id }
  assert.equal((await f.call(c, accept)).isError, true)
  assert.equal((await f.call(a, accept)).isError, true)
  const member = await f.connect(createCodexCooperationHandler)
  const joined = (await member.call(b, accept)).structuredContent
  assert.equal(joined.status, 'joined')
  assert.equal(joined.grantsChannel, false)
  assert.equal(joined.grantsExecution, false)
  assert.equal(f.state.approvals.at(-1).sid, f.bindings.get(b).sid)
  assert.equal((await member.call(b, { action: 'leave', invitationId: offer.id })).structuredContent.status, 'left')
  assert.deepEqual((await f.call(a, { action: 'list' })).structuredContent.local, [])
})

test('a stale or replaced binding, reduced scope and revoked consent fail closed', async t => {
  const f = await fixture(t)
  const query = () => f.call(b, { action: 'list' })
  f.state.roster = [{ ...f.members[1], parent: c }]
  assert.equal((await query()).isError, true)
  f.state.roster = [{ ...f.members[1], address: f.members[0].address }]
  assert.equal((await query()).isError, true)
  f.state.roster = f.members
  f.state.approve = () => false
  assert.equal((await query()).isError, true)
  f.state.approve = () => { f.state.roster = [f.members[1]]; return true }
  assert.equal((await query()).isError, true)
  f.state.approve = () => { f.state.active = false; return true }
  assert.equal((await query()).isError, true)
  assert.equal(f.state.closed, 5)
  assert.equal(existsSync(f.file), false)
})

test('refusal or revocation during an invitation cannot leave an accepted membership or a live invitation', async t => {
  const f = await fixture(t)
  const list = async id => (await f.call(id, { action: 'list' })).structuredContent
  const memberRef = (await list(a)).candidates.find(r => r.sidPrefix === f.bindings.get(b).sid.slice(0, 12)).memberRef
  const invite = { action: 'invite', requestId: 'one', teamId: 'scope', memberRef }
  f.state.approve = ({ action }) => action === 'list'
  assert.equal((await f.call(a, invite)).isError, true)
  assert.deepEqual((await list(b)).invitations, [])
  f.state.approve = () => { f.state.active = false; return true }
  assert.equal((await f.call(a, invite)).isError, true)
  f.state.active = true
  f.state.approve = () => true
  assert.deepEqual((await list(b)).invitations, [])
  const { id } = (await f.call(a, invite)).structuredContent
  f.state.approve = ({ action }) => action !== 'accept'
  assert.equal((await f.call(b, { action: 'accept', invitationId: id })).isError, true)
  assert.deepEqual((await list(a)).local, [])
  assert.equal((await list(b)).invitations[0].status, 'invited')
  assert.equal((await f.call(a, { action: 'withdraw', invitationId: id })).structuredContent.status, 'withdrawn')
})
