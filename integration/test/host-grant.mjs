// Test-only grant. The host pins exactly one sender,
// recipient, order and version, with no execution, forwarding or group scope.
import assert from 'node:assert/strict'
import { apply } from '../../packages/dsh-peernode-bots/index.js'
import { createDshSessionHost } from '../dsh-host.mjs'

export function singleOrderGrant() {
  let handle, intent
  const stages = []
  const config = {
    requireAuthorization: true,
    roleRouteFor(id) {
      assert.ok(handle, 'No verified host binding')
      return handle.roleRouteFor(id)
    },
    authorize(q) {
      return !!intent && q.action === 'peernode_role_order' && q.stage === 'route' &&
        q.botId === intent.sender && q.to === intent.recipient &&
        q.toSid === intent.to.sid && q.toRevision === intent.to.revision &&
        q.taskId === intent.taskId && q.role === intent.to.role && q.task === intent.task
    },
  }

  function bind(t, {core, ctx, client, desk, members, input}) {
    assert.ok(!handle)
    const serverId = client.info.serverId
    const actors = members.slice(0, 2).map(p => {
      const row = core.restore(p.sid)
      const agent = ctx.agents.get(row.sessionId)
      assert.ok(agent && agent.session === ctx.sessions.get(row.sessionId))
      assert.equal(agent.session.header.cwd, row.workspace)
      return Object.freeze({...p, parentSid:row.parentSid, machineId:row.machineId})
    })
    const [from,to] = actors
    assert.equal(from.address, client.id)
    assert.equal(to.sid, input.toSid)
    assert.equal(to.role, input.role)
    const source = p => core.restore(p.sid)
    const current = sid => {
      const p = actors.find(row => row.sid === sid)
      if (!p) return null
      const row = source(p)
      const agent = ctx.agents.get(row.sessionId)
      if (!agent || agent.id !== row.sessionId || ctx.sessions.get(row.sessionId) !== agent.session ||
          agent.session.header.cwd !== row.workspace) return null
      core.resolveTarget(p)
      return p
    }
    const currentLive = () => ({serverId, native:new Map(actors.map(p => {
      const { sessionId, workspace, runtime } = source(p)
      return [p.sid, {sessionId, workspace, runtime, address:p.address, archived:false}]
    }))})
    const { taskId, task } = input
    intent = Object.freeze({ sender:source(from).sessionId, recipient:source(to).sessionId, to, taskId, task })
    const sessionHost = createDshSessionHost({core, serverId, client, desk, participants:actors,
      current, currentLive,
      authorize(q) {
        stages.push(q.action + '/' + q.stage)
        if (q.action === 'discover' && q.stage === 'list') return q.viewer.sid === from.sid
        return q.action === 'dispatch' && q.stage === 'send' &&
          q.from.sid === from.sid && q.from.address === from.address &&
          q.to.sid === to.sid && q.to.address === to.address && q.to.revision === to.revision &&
          q.taskId === taskId && q.task === task && q.role === to.role
      },
    })
    handle = apply(ctx, {sessionHost})
    t.after(() => handle.dispose())
    return handle
  }
  function verified(sent) {
    assert.deepEqual(stages, ['discover/list','dispatch/send'])
    assert.equal(sent.delegation, 'recorded')
    assert.equal(sent.toSid, intent.to.sid)
    assert.equal(sent.toRevision, intent.to.revision)
    assert.equal(sent.executionConfirmed, false)
  }
  return { config, bind, verified }
}
