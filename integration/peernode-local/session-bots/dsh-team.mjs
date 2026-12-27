import { signedBotId } from './core.mjs'
const check = ok => { if (!ok) throw Error('TEAM_BINDING_MISMATCH') }

// Adapter contract for an already mounted DSH Team service. Use the exact
// active agent, not a name search. Keep task-board operations in DSH.
export async function observeDshTeam({ core, live, agentTeams, subagents, agent, signal, assertCurrent }) {
  if (!agentTeams || !agent) return { status:'unavailable' }
  signal?.throwIfAborted()
  let membership, roster
  if (agentTeams.isEnabled && subagents?.rootOf && subagents?.listDescendants) {
    // Desktop 0.3.0-rc.5 separates Team mode from the continuable child
    // catalog. Never toggle Team mode or equate all descendants with members.
    if (!agentTeams.isEnabled(agent)) return { status:'disabled' }
    const root = subagents.rootOf(agent)
    const entries = await subagents.listDescendants(root.id,signal)
    signal?.throwIfAborted()
    check(subagents.rootOf(agent) === root && agentTeams.isEnabled(agent))
    membership = { id:root.id, root, role:root === agent ? 'lead' : 'teammate' }
    roster = [{ id:root.id, role:'lead' }]
    for (const e of entries) {
      if (e.kind === 'child' && e.mode === 'continuable' && ['inactive','running'].includes(e.activity)) {
        roster.push({ id:e.id, parentId:e.parentId, role:'teammate' })
      }
    }
  } else if (agentTeams.membership && agentTeams.listMembers) {
    // Experimental checkout exposes its own roster instead.
    membership = agentTeams.membership(agent)
    roster = agentTeams.listMembers(agent).filter(m => ['running','inactive'].includes(m.status))
  } else return { status:'unavailable' }
  check(membership?.id === membership.root?.id && Array.isArray(roster))
  assertCurrent()
  const byNative = new Map()
  for (const [sid, row] of live.native) {
    if (row.runtime !== 'dsh' || row.archived) continue
    check((!row.sid || row.sid === sid) && !byNative.has(row.sessionId))
    byNative.set(row.sessionId, { ...row, sid })
  }
  const members = []
  for (const member of roster) {
    const row = byNative.get(member.id)
    if (!row) continue
    if (member.parentId && row.parentSessionId !== member.parentId) continue
    const local = core.restore(row.sid)
    const peerRef = signedBotId(live.serverId, row.address)
    check(local.runtime === 'dsh' && local.workspace === row.workspace && local.sessionId === member.id &&
      local.peerRef === peerRef && (member.role === 'lead') === (member.id === membership.id))
    members.push({ sid:row.sid, peerRef, role:member.role })
  }
  const me = byNative.get(agent.id)
  check(me && members.some(m => m.sid === me.sid && m.role === membership.role))
  const leads = members.filter(m => m.role === 'lead')
  check(leads.length === 1)
  return core.observeTeam({ source:'dsh', teamId:'dsh.'+leads[0].peerRef, at:Date.now(), members })
}
