// Host-owned read-only bridge. A task, a signer, a model and a mailbox are
// deliberately absent. The caller supplies a previously verified native view.
import { createSelfTools, selfDefinitions, sessionBotId } from './peernode-local/session-bots/core.mjs'
import { observeDshTeam } from './peernode-local/session-bots/dsh-team.mjs'
import { cooperationSpec } from '../packages/peer-node/lib/participation.mjs'

const check = (ok, code) => { if (!ok) throw Error(code) }
const service = (ctx, name) => typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
const names = [...selfDefinitions().map(tool => tool.name),'peernode_cooperate']
const warn = ctx => ctx.logger?.warn?.('PeerNode 本人状态暂不可核实，本次不提供身份或工具。')

// Read-only Cordis entry. Never mix this mode with a standalone mailbox.
export function apply(ctx, config = {}) {
  const {identityHost} = config
  check(typeof identityHost?.attach === 'function' &&
    Object.keys(config).length === 1 && Object.hasOwn(config,'identityHost'), 'INVALID_IDENTITY_HOST')
  return identityHost.attach(ctx)
}

function checkAgent(ctx, agent, scopeOf) {
  const session = agent?.session
  check(agent?.id && agent.id === session?.id && session.header?.cwd &&
    (!session.header.id || session.header.id === agent.id) &&
    ctx.agents.get(agent.id) === agent && ctx.sessions.get(agent.id) === session &&
    (!scopeOf || scopeOf(agent.ctx) === agent), 'WRONG_DSH_AGENT')
  return session
}

function asDshTool(spec, agent, entry, tools, nativeStatus) {
  const definition = {
    name: spec.name, description: spec.description, parameters: spec.inputSchema,
    output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const checkStep = () => {
        check(exec?.agent === agent, 'WRONG_DSH_AGENT')
        exec.signal?.throwIfAborted()
        entry.verify(spec.name)
        check(entry.owns(definition), 'TOOL_PROVIDER_CHANGED')
        if (exec.toolStep) check(exec.toolStep.agent === agent &&
          exec.toolStep.declarations.includes(definition), 'TOOL_NOT_IN_STEP')
        if (exec.toolSet) check(exec.toolSet.view(agent).get(spec.name) === definition, 'TOOL_NOT_IN_STEP')
      }
      checkStep()
      await entry.beforeCall(exec.signal)
      checkStep()
      const cooperating=spec.name==='peernode_cooperate'
      const result = cooperating?await entry.cooperate(args,exec.signal):await tools.call(spec.name,args)
      checkStep()
      await entry.refreshBinding(exec.signal)
      checkStep()
      if(cooperating)return result
      const teams = !entry.allowed('peernode_team')
        ? { native: [], local: [], pending: 0, grantsExecution: false }
        : spec.name === 'peernode_self' ? result.teams : result
      const status = nativeStatus()
      const reported = { ...teams, native: status === 'verified' ? teams.native : [], nativeStatus: status }
      return spec.name === 'peernode_self' ? { ...result, teams: reported } : reported
    },
  }
  return definition
}

// This module can be loaded directly from a trusted Cordis entry point.
// resolve(agent) returns a fresh view per mount or null for an excluded agent.
export function createDshIdentityPlugin(options) {
  return Object.freeze({
    name: 'peernode-dsh-identity',
    inject: ['agents', 'sessions', 'tools', 'systemPrompt'],
    apply(ctx) { createDshIdentityHost(options).attach(ctx) },
  })
}

export function createDshIdentityHost({ resolve, available, allowTeam, scopeOf } = {}) {
  check(typeof resolve === 'function' && [available, allowTeam, scopeOf].every(f =>
    f === undefined || typeof f === 'function'), 'IDENTITY_HOST_REQUIRED')
  let attached = false
  function attach(ctx) {
    check(!attached && ctx?.agents && ctx.sessions && ctx.tools && ctx.systemPrompt, 'INVALID_IDENTITY_HOST')
    attached = true
    const mounted = new Map()
    const undo = []
    let closed = false
    const release = agent => {
      const entry = mounted.get(agent)
      if (!entry) return
      mounted.delete(agent)
      entry.stop.abort()
      for (const fn of entry.undo.reverse()) {
        try { fn() } catch { warn(ctx) }
      }
    }
    const dispose = () => {
      if (closed) return
      closed = true
      for (const agent of mounted.keys()) release(agent)
      for (const fn of undo.reverse()) fn()
    }
    const enabled = (name, agent) => !available || available(name, agent) === true

    function bind(agent) {
      check(!closed, 'IDENTITY_HOST_CLOSED')
      const session = checkAgent(ctx, agent, scopeOf)
      const existing = mounted.get(agent)
      if (existing) {
        try { existing.verify(); return existing } catch { release(agent) }
      }
      const source = resolve(agent)
      if (source == null) return
      check(source.core && source.sid && typeof source.current === 'function' &&
        [source.refresh,source.valid,source.provisional].every(fn=>fn === undefined || typeof fn === 'function'), 'INVALID_IDENTITY_VIEW')
      const { core, sid } = source
      const entry = { undo: [], stop: new AbortController(), defs: new Map(), poll: 0,
        revoked: false, conflicts: new Set(), rendered: '', probing: false }
      if (source.dispose) entry.undo.push(() => source.dispose())
      mounted.set(agent, entry)
      try {
        const {cwd, origin, parentSession:parent} = session.header
        const child = origin === 'subagent'
        check(child ? typeof parent === 'string' && parent : !parent, 'WRONG_DSH_PARENT')
        const pinned = core.restore(sid)
        check(pinned.sessionId === agent.id && pinned.workspace === cwd && pinned.runtime === 'dsh',
          'WRONG_DSH_SOURCE')
        const expectedParent = child ? sessionBotId({runtime:'dsh', workspace:cwd, sessionId:parent},
          {agentNamespace:pinned.agentNamespace || undefined}) : null
        check(pinned.parentSid === expectedParent, 'WRONG_DSH_PARENT')
        function assertLive() {
          check(!entry.revoked && !closed && mounted.get(agent) === entry && !entry.stop.signal.aborted,
            'IDENTITY_SCOPE_CLOSED')
          check(checkAgent(ctx,agent,scopeOf) === session && session.id === pinned.sessionId &&
            session.header.cwd === cwd && session.header.origin === origin && session.header.parentSession === parent,
            'WRONG_DSH_SESSION')
          // Hosts that use a persistent core supply a pure in-memory
          // validity predicate. The fallback is for in-memory cores only.
          check(source.valid ? source.valid() === true : core.get(sid)?.revision === pinned.revision,
            'IDENTITY_REVOKED')
        }
        function readCurrent() {
          assertLive()
          const input = source.current()
          check(input?.runtime === 'dsh' && input.sessionId === agent.id &&
            input.workspace === cwd, 'WRONG_DSH_SOURCE')
          check(core.restore(sid).parentSid === expectedParent, 'WRONG_DSH_PARENT')
          return input
        }
        // The common self contract verifies its input repeatedly. Keep a
        // single validated sample per boundary instead of opening databases
        // during every synchronous registry lookup or prompt refresh.
        let sample = readCurrent()
        const current = () => { assertLive(); return sample }
        const registry = service(agent.ctx ?? ctx, 'tools')
        const occupied = names.filter(n => registry.get(n, agent) || registry.get(n))
        entry.owns = def => registry.get(def.name, agent) === def
        // Only query other providers at cold boundaries, never from get or
        // getAll. Suspend our own source during the lookup to prevent cycles.
        entry.checkConflicts = () => {
          if (!ctx.tools.include || entry.probing) return
          entry.probing = true
          try {
            for (const name of entry.defs.keys()) {
              try {
                if (registry.get(name,agent) || registry.get(name)) entry.conflicts.add(name)
              } catch { entry.conflicts.add(name) }
            }
          } finally { entry.probing = false }
        }
        const rootOf = team => team?.isEnabled ? service(ctx, 'subagents')?.rootOf?.(agent) :
          team?.membership?.(agent)?.root
        const nativeStatus = () => {
          try {
            if (!entry.allowed('peernode_team') || allowTeam?.(agent) !== true) return 'unavailable'
            const team = service(ctx, 'agentTeams')
            if (!team) return 'unavailable'
            if (team.isEnabled && !team.isEnabled(agent)) return 'disabled'
            // Cordis can return a new service proxy on every lookup. The
            // authenticated root Agent, not the proxy, identifies the team.
            if (entry.teamId && entry.root && entry.root === rootOf(team)) return 'verified'
            return source.live && !entry.failed ? 'pending' : 'unavailable'
          } catch { return 'unavailable' }
        }
        // Expose only a Team verified in this live native scope. A disabled,
        // pending or failed roster read cannot revive an old roster.
        const view = {
          resolveSelf: core.resolveSelf, get: core.get, lineage: core.lineage, reputation: core.reputation,
          teams(id) {
            const snapshot = core.teams(id)
            if (!entry.allowed('peernode_team')) return { native: [], local: [], offers: [] }
            const visible = nativeStatus() === 'verified'
            return { ...snapshot, native: visible ? snapshot.native.filter(t =>
              t.source === 'dsh' && t.teamId === entry.teamId) : [] }
          },
        }
        // Desktop can verify its on-disk binding on a bounded, asynchronous
        // read before the first step. Advertise only these static schemas
        // until then. Never promote an already constructed tool instance.
        const openTools = () => createSelfTools({ core: view, sid, current, participation:source.participation,registeredNames: occupied,
          available: name => enabled(name, agent) })
        check(!source.deferPin || typeof source.refresh === 'function', 'MISSING_IDENTITY_PREPARATION')
        let instance = source.deferPin ? null : openTools()
        const tools = {
          get definitions() { return instance?.definitions ?? selfDefinitions().filter(
            d => !occupied.includes(d.name) && enabled(d.name, agent)) },
          get names() { check(instance,'NO_INITIAL_PIN'); return instance.names },
          call(name,args) { check(instance,'NO_INITIAL_PIN'); return instance.call(name,args) },
          prompt() {
            if(instance)return instance.prompt()
            check(source.provisional?.()===true,'NO_INITIAL_PIN')
            // Never retain a query handle for a provisional native preview.
            const preview=openTools()
            try{return preview.prompt()}finally{preview.dispose()}
          },
        }
        entry.undo.push(() => instance?.dispose())
        entry.verify = name => {
          try { assertLive() } catch (error) { entry.revoked = true; throw error }
          if (name) check(!entry.probing && entry.defs.has(name) &&
            !entry.conflicts.has(name) && enabled(name,agent), 'TOOL_NOT_IN_STEP')
        }
        entry.allowed = name => {
          try { entry.verify(name); return true } catch { return false }
        }
        const cachePrompt = () => {
          entry.rendered = ''
          if (!entry.allowed('peernode_self')) return
          entry.withTeams = entry.allowed('peernode_team')
          entry.mode = nativeStatus()
          entry.rendered = (source.provisional ? 'DSH 本人只读视图 v2。' : '') +
            'DSH 本轮原生队籍状态为 ' + entry.mode +
            '，仅 verified 可确认成员，其余状态不推测队籍。\n' + tools.prompt() +
            (entry.allowed('peernode_cooperate')?'\n协作时先用原生 list_agents 和 team_task_list 核实队伍与任务。本人选择可领取任务，在原生任务板按当前版本 claim、完成后 complete。独立负责人复核实际成果后才可用 peernode_cooperate 的 review。缺少团队时可发起本机邀请，成员各自决定。':'')
        }
        entry.prompt = () => {
          if (!entry.rendered || !entry.allowed('peernode_self') ||
              (entry.withTeams && !entry.allowed('peernode_team')) ||
              (entry.mode === 'verified' && allowTeam?.(agent) !== true)) return ''
          return entry.rendered
        }
        entry.refreshBinding = async (signal,stage='verify') => {
          const combined = signal ? AbortSignal.any([signal,entry.stop.signal]) : entry.stop.signal
          try {
            combined.throwIfAborted()
            entry.verify()
            if (source.refresh) check(await source.refresh({agent,signal:combined,stage}) === true, 'IDENTITY_REFRESH_FAILED')
            combined.throwIfAborted()
            sample = readCurrent()
            if(source.provisional?.()===true){
              check(!instance && source.deferPin && stage==='preview' && sample.projection==='pending' &&
                sample.bindings?.length===0 && !core.restore(sid).peerRef,'INVALID_PROVISIONAL_SELF')
              return
            }
            if (!instance) instance=openTools()
            // Verify against initial sid, address and revision even without
            // a work assignment. Never promote a local-only handle in place.
            void tools.names
          } catch (error) {
            if (mounted.get(agent) === entry) release(agent)
            throw error
          }
        }
        entry.beforeCall = signal => !instance && source.provisional
          ? entry.observe(signal,'first-call') : entry.refreshBinding(signal)
        entry.observe = async (signal,stage='preview') => {
          entry.rendered = ''
          await entry.refreshBinding(signal,stage)
          entry.verify()
          entry.checkConflicts()
          const poll = ++entry.poll
          entry.teamId = null
          entry.failed = false
          if(!instance){
            cachePrompt()
            return {status:'pending'}
          }
          if (!source.live || !entry.allowed('peernode_team') || allowTeam?.(agent) !== true) {
            cachePrompt()
            return { status: 'unavailable' }
          }
          const combined = signal ? AbortSignal.any([signal, entry.stop.signal]) : entry.stop.signal
          const validate = () => {
            combined.throwIfAborted()
            entry.verify()
            check(entry.poll === poll, 'SUPERSEDED_TEAM_OBSERVATION')
            check(allowTeam(agent) === true && entry.allowed('peernode_team'), 'TEAM_PROJECTION_DENIED')
          }
          try {
            const live = source.live()
            check(live?.serverId && live.serverId === current().serverId, 'WRONG_TEAM_RELAY')
            const agentTeams = service(ctx, 'agentTeams')
            const result = await observeDshTeam({ core, live, agent, signal: combined, assertCurrent: validate,
              agentTeams, subagents: service(ctx, 'subagents') })
            validate()
            entry.teamId = result.teamId ?? null
            entry.root = entry.teamId ? rootOf(agentTeams) : null
            entry.failed = !entry.teamId
            cachePrompt()
            return result
          } catch (error) {
            if (entry.poll === poll) { entry.failed = true; cachePrompt() }
            throw error
          }
        }
        const specs=tools.definitions
        if(source.cooperate&&!occupied.includes('peernode_cooperate')&&enabled('peernode_cooperate',agent)){
          specs.push(cooperationSpec({review:true}))
          entry.cooperate=async(args,signal)=>{
            check(entry.allowed('peernode_team')&&entry.allowed('peernode_self')&&
              entry.allowed('peernode_cooperate')&&instance,'PARTICIPATION_NOT_AVAILABLE')
            const identity=core.resolveSelf(current())
            check(identity.bindingStatus==='bound','WAIT_FOR_REGISTRATION')
            const status=nativeStatus()
            if(['invite','review'].includes(args?.action))check(status!=='pending','TEAM_PENDING')
            if(args?.action==='review')check(status==='verified'&&entry.root===agent,'TEAM_LEAD_REQUIRED')
            return source.cooperate({args,team:view.teams(sid).native,expected:identity.peerRef,
              signal:signal?AbortSignal.any([entry.stop.signal,signal]):entry.stop.signal})
          }
        }
        for (const spec of specs) {
          const tool = asDshTool(spec, agent, entry, tools, nativeStatus)
          entry.defs.set(tool.name, tool)
          // Newer SDK exposes conditional registration instead of include.
          if (!ctx.tools.include) {
            check(typeof registry.resolve === 'function' && agent.ctx, 'NO_AGENT_SCOPING')
            const off = registry.register(tool, { when: step => step.agent === agent && entry.allowed(tool.name) })
            check(typeof off === 'function', 'MOUNT_UNCONFIRMED')
            entry.undo.push(off)
          }
          check(registry.get(tool.name, agent) === tool, 'MOUNT_UNCONFIRMED')
        }
        entry.verify()
        if (!source.refresh) cachePrompt()
        return entry
      } catch (error) {
        release(agent)
        throw error
      }
    }

    async function refresh(agent, signal) {
      signal?.throwIfAborted()
      const entry = bind(agent)
      return entry ? entry.observe(signal) : { status: 'unavailable' }
    }
    function renderContext(agent) {
      try { return mounted.get(agent)?.prompt() ?? '' } catch { return '' }
    }
    const activate = ({ agent }) => {
      try { bind(agent) } catch { warn(ctx) }
    }
    function save(fn) {
      check(typeof fn === 'function', 'MISSING_DISPOSER')
      undo.push(fn)
    }
    try {
      if (ctx.tools.include) {
        save(ctx.tools.include({
          get(name, agent) {
            const slot = mounted.get(agent)
            return slot?.defs.has(name) && slot.allowed(name) ? slot.defs.get(name) : undefined
          },
          getAll(agent) {
            const slot = mounted.get(agent)
            return slot ? [...slot.defs.values()].filter(tool => slot.allowed(tool.name)) : []
          },
        }))
        save(ctx.on('tools/change', () => {
          for (const entry of mounted.values()) entry.checkConflicts?.()
        }))
      }
      save(ctx.systemPrompt.context({
        name: 'peernode:identity', order: 125, interpolate: false,
        text({ agent, scope, session }) {
          if (!agent || (scope && scope !== agent) || (session && session !== agent.session)) return ''
          return renderContext(agent)
        },
      }))
      // Desktop captures ToolStep *before* agent/pre-step. Register on
      // creation/running; verify the identity and roster during pre-step.
      save(ctx.on('agent/created', activate))
      save(ctx.on('agent/status', event => {
        if (event.status === 'running') activate(event)
        if (event.status === 'idle') release(event.agent)
      }))
      save(ctx.on('agent/disposed', ({agent}) => release(agent)))
      // A native Team can be disabled between assembly and a request retry.
      // Invalidate without touching a roster, registry or session store.
      save(ctx.on('session/event', (session,event) => {
        if (event?.type !== 'team/mode') return
        for (const entry of mounted.values()) {
          if (entry.root?.session === session) {
            entry.teamId = null
            entry.rendered = ''
          }
        }
      }, {global:true}))
      save(ctx.on('agent/pre-step', async ({agent, signal}, next) => {
        const entry = mounted.get(agent)
        if (entry) {
          try { await entry.observe(signal) } catch { warn(ctx) }
        }
        return next()
      }))
      ctx.effect(() => dispose)
      return Object.freeze({ refresh, renderContext, dispose })
    } catch (error) {
      dispose()
      throw error
    }
  }
  return Object.freeze({ attach })
}
