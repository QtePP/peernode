// One trusted, host-owned Codex stdio connection. No default profile,
// registration, private key, signed mailbox, task runner or network service.
import { isAbsolute } from 'node:path'
import { createSelfTools, sessionBotId, signedBotId } from '../../lib/session-bots.mjs'

export { codexDeclarations, codexDeclarationSnapshot } from './identity-index.mjs'

const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const name = 'peernode_self'
const plain = value => value && Object.getPrototypeOf(value) === Object.prototype
const threadId = value => typeof value === 'string' &&
  /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|thr_[a-zA-Z0-9_-]{1,120})$/.test(value)
const token = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value)
const short = sid => sid?.slice(0, 12) ?? null
class Denied extends Error {}
function requireFact(ok, code) {
  if (!ok) throw new Denied(code)
}

function spec() {
  return {
    name,
    description: 'Read the current Codex participant only. No task required; accepts no identity selector.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }
}

function caller(params, workspace) {
  requireFact(plain(params) && params.name === name &&
    Object.keys(params).every(key => ['name', 'arguments', '_meta'].includes(key)), 'BAD_REQUEST')
  const args = Object.hasOwn(params, 'arguments') ? params.arguments : {}
  requireFact(plain(args) && !Object.keys(args).length, 'EMPTY_ARGUMENTS_REQUIRED')
  const m = params._meta, turn = m?.['x-codex-turn-metadata']
  requireFact(plain(m) && plain(turn) && threadId(m.threadId) && threadId(m.sessionId) &&
    token(m.callId) && token(turn.turn_id), 'NO_CODEX_CONTEXT')
  requireFact(m.threadId === turn.thread_id && m.sessionId === turn.session_id &&
    (m.turnId === undefined || m.turnId === turn.turn_id), 'CONTEXT_CONFLICT')
  return Object.freeze({
    workspace, thread: m.threadId, session: m.sessionId, turn: turn.turn_id, callId: m.callId,
  })
}

function project(me) {
  const { lineage, teams, projection } = me
  return {
    sidPrefix: short(me.sid), runtime: me.runtime, bindingStatus: me.bindingStatus,
    role: me.role, roleSource: me.roleSource, roleRevision: me.roleRevision, viewRevision: me.revision,
    nativeParent: short(lineage.nativeParentSid), creator: short(lineage.creatorSid),
    parentStatus: lineage.parentStatus, directChildren: projection === 'pending' ? null : lineage.children.length,
    projection, nativeTeams: teams.visible && ['core', 'project-snapshot'].includes(projection)
      ? teams.native.length : null,
    confirmedTeams: teams.localLoaded ? teams.local.length : null,
    pendingInvitations: teams.localLoaded ? teams.pending : null,
    rating: me.reputation.status, grantsExecution: false,
  }
}

/**
 * Return a JSON-RPC handler for one private stdio transport. The embedder
 * authenticates the connection and supplies synchronous callbacks:
 *
 * - lookup(ctx) checks the current native request against live turn evidence
 *   (including the most recent active event). Return the verified
 *   {workspace, thread, turn, active:true, sid, address}. Never echo _meta.
 * - server() returns the current relay ID from the verified local binding.
 * - open(thread) returns a scoped {core, sid, current, dispose} source or a
 *   {source, dispose} wrapper; current() must recheck native ownership, the
 *   workspace, archival, roster, address and role revision on every read.
 *
 * No user-supplied thread selector, static process ID or automatic grant.
 */
export function createCodexIdentityHandler({ workspace, agentNamespace, lookup, server, open }) {
  requireFact(typeof workspace === 'string' && isAbsolute(workspace) &&
    [lookup, server, open].every(fn => typeof fn === 'function'), 'HOST_REQUIRED')
  const sidFor = sessionId => sessionBotId({ runtime: 'codex', workspace, sessionId }, { agentNamespace })
  async function invoke(params) {
    const ctx = caller(params, workspace)
    const sid = sidFor(ctx.thread)
    function live() {
      const row = lookup(ctx)
      requireFact(row?.active === true && row.sid === sid && row.workspace === workspace &&
        row.thread === ctx.thread && row.turn === ctx.turn, 'NO_LIVE_TURN')
      return signedBotId(server(), row.address)
    }
    const peer = live()
    const view = open(ctx.thread)
    let tools
    try {
      const source = view.source ?? view
      requireFact(!source.transient && source.sid === sid && typeof view.dispose === 'function', 'NOT_VERIFIED')
      const { core } = source
      function current() {
        const input = source.current()
        requireFact(input.runtime === 'codex' && input.sessionId === ctx.thread &&
          input.workspace === workspace && !input.archived, 'NOT_VERIFIED')
        // A child may carry the root session ID. It is never the subject.
        if (ctx.thread !== ctx.session) {
          const root = sidFor(ctx.session)
          requireFact(core.lineage(sid).ancestors.some(a => a.resolved && a.sid === root), 'NOT_ANCESTOR')
        }
        return input
      }
      tools = createSelfTools({ ...source, core, sid, current })
      const me = await tools.call(name, {})
      requireFact(me.sid === sid && me.peerRef === peer && me.runtime === 'codex' &&
        me.bindingStatus === 'bound' && me.restricted === true && me.grantsExecution === false, 'NOT_VERIFIED')
      const after = core.resolveSelf(current())
      requireFact(live() === peer && after.sid === sid && after.peerRef === peer &&
        after.revision === me.revision && after.roleRevision === me.roleRevision &&
        after.grantsExecution === false, 'STALE_CALL')
      return project(me)
    } finally {
      tools?.dispose()
      view?.dispose?.()
    }
  }

  let ready = false
  return async message => {
    if (!plain(message) || message.jsonrpc !== '2.0' || message.id == null) return
    const { id, method, params } = message
    const result = data => ({ jsonrpc: '2.0', id, result: data })
    const error = (code, text) => ({ jsonrpc: '2.0', id, error: { code, message: text } })
    if (method === 'initialize') {
      ready = true
      return result({
        protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
        serverInfo: { name: 'peernode', version: '1.0.0' }, capabilities: { tools: {} },
      })
    }
    if (method === 'ping') return result({})
    if (!ready) return error(-32002, 'Not initialized')
    if (method === 'tools/list') return result({ tools: [spec()] })
    if (method !== 'tools/call') return error(-32601, 'Method not found')
    try {
      const data = await invoke(params)
      return result({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data })
    } catch (e) {
      const text = e instanceof Denied ? e.message : 'SELF_UNAVAILABLE'
      return result({ isError: true, content: [{ type: 'text', text }] })
    }
  }
}
