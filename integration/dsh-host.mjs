// One explicitly bound DSH participant per host handle. Dependencies are
// capabilities owned by the embedding process, never read from a profile.
import { observeDshTeam } from './peernode-local/session-bots/dsh-team.mjs'
import { scopedMailbox, runBotOrder } from './peernode-local/session-bots/core-runner.mjs'
import { signedBotId } from './peernode-local/session-bots/core.mjs'
import { validateParticipants, resolveWakeTarget } from './peernode-local/task-agent-adapter/routing.mjs'
import { assertActiveTool } from './peernode-local/task-agent-adapter/turn-tools.mjs'
import { nativeRunner } from './peernode-local/task-agent-adapter/worker.mjs'
import { dshTurnTools } from '../packages/dsh-peernode-bots/src/role-contract.mjs'

const check = (ok,code) => { if (!ok) throw Error(code) }

export function createDshSessionHost(options) {
  const {core,client,serverId,desk,participants,current,currentLive,authorize,readVisible,
    capabilities={},resolveNative,readQuota,needs,templates,lookupResult,native} = options
  check(core && client && Array.isArray(participants) && typeof current==='function' &&
    typeof currentLive==='function' && typeof authorize==='function','HOST_REQUIRED')
  const pins=Object.freeze(participants.map(p=>Object.freeze({...p})))
  const me=pins.find(p=>p.address===client.id)
  check(me?.runtime==='dsh' && me.source==='session','DSH_BINDING_REQUIRED')
  const scope=new AbortController()
  let attached=false
  function active() {
    scope.signal.throwIfAborted()
    validateParticipants(serverId,pins,current)
    const live=currentLive()
    const target=resolveWakeTarget({live,core,participant:me})
    const {runtime,workspace,sessionId}=target.context
    const resolved=core.resolveExisting({runtime,workspace,sessionId,serverId,bindings:pins,client})
    check(!resolved.restricted && resolved.sid===me.sid && resolved.revision===me.revision,
      'WRONG_DSH_IDENTITY')
    return target
  }
  const initial=active()
  function attach(ctx) {
    check(!attached && ctx?.agents && ctx.sessions,'HOST_ALREADY_ATTACHED_OR_MISSING_REGISTRY')
    attached=true
    function dispose() {
      if(!scope.signal.aborted) scope.abort(Error('HOST_CLOSED'))
    }
    ctx.effect?.(()=>dispose)
    const approve=async request=>{
      assertActiveTool()
      active()
      const granted=await authorize(request)
      assertActiveTool()
      active()
      return granted===true
    }
    const mailbox=scopedMailbox({serverId,client,desk,core,participants:pins,
      current:sid=>{active();return current(sid)},authorize:approve,readVisible})
    const route=Object.freeze({
      mailbox, from:me, participants:pins, sessionId:initial.context.sessionId,
      assertCurrent:active, nativeIdFor(p) {
        if (p.source!=='session' || p.runtime!=='dsh') return undefined
        const row=currentLive().native.get(p.sid)
        return row && !row.archived && row.address===p.address &&
          row.workspace===initial.context.workspace ? row.sessionId : undefined
      },
    })
    function checkAgent(agent) {
      const target=active()
      const {sessionId, workspace}=target.context
      check(agent && agent.id===sessionId && agent.session?.id===sessionId &&
        agent.session.header?.cwd===workspace && ctx.agents.get(sessionId)===agent &&
        ctx.sessions.get(sessionId)===agent.session,'WRONG_DSH_AGENT')
      return agent
    }
    async function observeTeam() {
      const sessionId=active().context.sessionId
      const agent=checkAgent(ctx.agents.get(sessionId))
      check(await approve({action:'team',stage:'observe',sid:me.sid,revision:me.revision}),
        'TEAM_PROJECTION_DENIED')
      const verify=()=>{ checkAgent(agent); active() }
      verify()
      return observeDshTeam({core,live:currentLive(),agentTeams:ctx.agentTeams,subagents:ctx.subagents,
        agent,signal:scope.signal,assertCurrent:verify})
    }
    async function run(received, signal) {
      const ticket=Object.freeze({...received,order:Object.freeze({...received?.order})})
      active()
      check(ticket?.toSid===me.sid && ticket.toRevision===me.revision && ticket.role===me.role &&
        ticket.delegation==='recorded' && pins.some(p=>p.sid===ticket.fromSid && p.sid!==me.sid),
        'INVALID_TICKET')
      const sender=pins.find(p=>p.sid===ticket.fromSid)
      core.verifyIntake(me.sid,ticket,signedBotId(serverId,sender.address))
      check(desk?.binding?.address===me.address && desk.binding.serverId===serverId &&
        typeof native?.resolveAgent==='function' && typeof native?.scopeOf==='function' &&
        typeof capabilities.available==='function','BOUND_HOST_REQUIRED')
      const abort=signal ? AbortSignal.any([scope.signal,signal]) : scope.signal
      const available=name=>!abort.aborted && capabilities.available(name)===true
      const runNative=nativeRunner({...native,
        resolveAgent:async (...args)=>checkAgent(await native.resolveAgent(...args))})
      return runBotOrder({
        core,participant:me,ticket,desk,currentLive:()=>{active();return currentLive()},resolveNative,readQuota,needs,templates,
        lookupResult,signal:abort,authorize:approve,run:runNative,
        capabilities:{...capabilities,available,mailbox,coreToolOwnership:'core',
          authorize:async request=>{
            active()
            if (!available(request.action) || !capabilities.authorize) return false
            const ok=await capabilities.authorize(request)
            assertActiveTool()
            active()
            return ok===true && available(request.action)
          }},
        turnTools:primary=>dshTurnTools(route,primary,available),
      })
    }
    return Object.freeze({binding:mailbox.binding,mailbox,run,dispose,observeTeam,
      roleRouteFor(id) {
        active()
        check(id===route.sessionId,'WRONG_ROLE_SENDER')
        return route
      }})
  }
  return Object.freeze({attach})
}
