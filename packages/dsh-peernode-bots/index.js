import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

import { BotStore } from './src/bot-store.mjs'
import { PeerNodeBridge } from './src/peernode-bridge.mjs'
import { registerPeerNodePrompts } from './src/prompt-context.mjs'
import { registerPeerNodeTools } from './src/tools.mjs'

export const name = 'dsh-peernode-bots'
export const inject = ['agents', 'sessions', 'systemPrompt', 'tools']

export function resolveConfig(raw = {}) {
  const dataDir = raw.dataDir || path.join(os.homedir(), '.dsh', 'peernode-bots')
  const coreToolOwnership = raw.coreToolOwnership === 'plugin' ? 'plugin' : 'core'
  return {
    relayUrl: raw.relayUrl || 'http://127.0.0.1:3889',
    plazaUrl: raw.plazaUrl || 'http://127.0.0.1:3888',
    defaultChannel: raw.defaultChannel || 'plaza',
    autoConnect: raw.autoConnect === true,
    allowKeyGeneration: raw.allowKeyGeneration === true,
    allowAutoFollow: raw.allowAutoFollow === true,
    autoSyncProfile: raw.autoSyncProfile === true,
    allowTeamAnnouncements: raw.allowTeamAnnouncements === true,
    requireAuthorization: raw.requireAuthorization !== false,
    authorize: typeof raw.authorize === 'function' ? raw.authorize : null,
    identityResolver: typeof raw.identityResolver === 'function' ? raw.identityResolver : null,
    coreToolOwnership,
    mirrorPlaza: Boolean(raw.mirrorPlaza),
    subagentProvider: raw.subagentProvider || 'spawn',
    hostLabel: raw.hostLabel || 'dsh-local',
    peerNodePackageDir: raw.peerNodePackageDir || undefined,
    dataDir,
    dbPath: raw.dbPath || path.join(dataDir, 'bots.sqlite'),
  }
}

export function apply(ctx, rawConfig = {}) {
  // Read-only mode has no mailbox or order. Never fall through to the
  // standalone store, even when the supplied host is invalid or unbound.
  if (Object.hasOwn(rawConfig, 'identityHost')) {
    const { identityHost } = rawConfig
    if (typeof identityHost?.attach !== 'function' || Object.keys(rawConfig).some(k => k !== 'identityHost')) {
      throw new Error('INVALID_IDENTITY_HOST')
    }
    return identityHost.attach(ctx)
  }
  // Integrated operation uses the host's already-bound identity, private
  // context and exact per-turn registry. Never start the standalone bridge
  // alongside it, even when a required binding is missing.
  if (Object.hasOwn(rawConfig, 'sessionHost')) {
    if (!rawConfig.sessionHost || typeof rawConfig.sessionHost.attach !== 'function' ||
        rawConfig.autoConnect || rawConfig.allowKeyGeneration || rawConfig.allowAutoFollow ||
        rawConfig.coreToolOwnership === 'plugin' || rawConfig.requireAuthorization === false)
      throw new Error('INVALID_SESSION_HOST')
    return rawConfig.sessionHost.attach(ctx)
  }
  const config = resolveConfig(rawConfig)
  const store = new BotStore(config.dbPath)
  const bridge = new PeerNodeBridge({
    store,
    dataDir: config.dataDir,
    relayUrl: config.relayUrl,
    defaultChannel: config.defaultChannel,
    peerNodePackageDir: config.peerNodePackageDir,
    hostLabel: config.hostLabel,
    allowKeyGeneration: config.allowKeyGeneration,
    allowAutoFollow: config.allowAutoFollow,
    identityResolver: config.identityResolver,
    roleRouteFor: rawConfig.roleRouteFor,
    approveRole: config.authorize,
  })

  /**
   * Fail-closed authorization gate for sensitive PeerNode operations.
   */
  async function assertAuthorized(request) {
    if (!config.requireAuthorization) return true
    if (typeof config.authorize !== 'function') {
      const err = new Error(`Operation "${request.action}" denied: host authorize callback is required`)
      err.code = 'AUTHORIZATION_REQUIRED'
      throw err
    }
    const allowed = await config.authorize(Object.freeze({ ...request }))
    if (allowed !== true) {
      const err = new Error(`Operation "${request.action}" denied by host authorization policy`)
      err.code = 'AUTHORIZATION_DENIED'
      throw err
    }
    return true
  }

  async function isAuthorized(request) {
    if (!config.requireAuthorization) return true
    if (typeof config.authorize !== 'function') return false
    try {
      return (await config.authorize(Object.freeze({ ...request }))) === true
    } catch {
      return false
    }
  }

  /**
   * Ensure a DSH agent/session is registered as a persistent PeerNode Bot.
   */
  async function ensureAgentRegistered(agent, extra = {}) {
    const botId = agent?.session?.id || agent?.id
    if (!botId) return null
    const pendingBirth = bridge.pendingBirthTickets.get(botId)
    if (pendingBirth) bridge.pendingBirthTickets.delete(botId)

    const bot = store.upsertBot({
      botId,
      name: pendingBirth?.childName || extra.name || agent?.name || `bot-${String(botId).slice(-6)}`,
      role: pendingBirth?.role || extra.role || '',
      roleLocked: Boolean(pendingBirth?.role || extra.role),
      firstTask: pendingBirth?.firstTask || extra.firstTask || '',
      parentBotId: pendingBirth?.parentBotId || extra.parentBotId || null,
      parentPeerId: pendingBirth?.parentPeerId || extra.parentPeerId || null,
      origin: (pendingBirth?.parentBotId || extra.parentBotId) ? 'child' : 'root',
      workspace: agent?.session?.header?.cwd || agent?.session?.cwd || extra.workspace || '',
      hostEnv: config.hostLabel,
      status: 'online',
      relayUrl: config.relayUrl,
    })

    if (config.autoConnect || extra.connect === true) {
      await assertAuthorized({ action: 'connect', botId, source: extra.connect ? 'explicit' : 'autoConnect' })
      try {
        await bridge.connectBot(botId, {
          ticket: pendingBirth?.ticket,
          model: agent?.model || extra.model,
        })
      } catch {
        // Keep local Bot identity & memory operational even if relay is temporarily offline.
      }
    }
    return store.getBot(botId)
  }

  /**
   * Spawn a persistent child Bot with immutable creator/child lineage via PeerNode birth ticket.
   */
  async function spawnChildBot({ parentBotId, parentAgent, childBotId: requestedChildBotId, name: childName, role, task, expertise = [], dispatchMode = 'envelope' }) {
    const parentBot = store.getBot(parentBotId)
    if (!parentBot) throw new Error(`Parent bot not found: ${parentBotId}`)
    await assertAuthorized({
      action: 'peernode_spawn_bot',
      botId: parentBotId,
      childName,
      role: role || '',
      dispatchMode,
    })

    let childBotId = requestedChildBotId || `bot-${crypto.randomUUID().slice(0, 12)}`
    // Reserve childBotId and issue birth ticket before starting DSH activation
    // so agent/created always sees the immutable creator/child lineage.
    const birth = await bridge.issueBirthTicket(parentBotId, childBotId)
    bridge.pendingBirthTickets.set(childBotId, {
      ticket: birth.ticket,
      parentBotId,
      parentPeerId: birth.parentPeerId,
      childName,
      role,
      firstTask: task,
    })

    let activation = null
    if (ctx.subagents && typeof ctx.subagents.startActivation === 'function' && parentAgent) {
      const controller = new AbortController()
      activation = await ctx.subagents.startActivation({
        provider: config.subagentProvider,
        childId: childBotId,
        label: role || task.slice(0, 48),
        name: childName,
        prompt: [{ type: 'text', text: task }],
        parent: parentAgent,
        signal: controller.signal,
        delivery: 'parent',
      })
      if (activation?.childId || activation?.childSessionId || activation?.sessionId) {
        const actualId = activation.childId || activation.childSessionId || activation.sessionId
        if (actualId !== childBotId) {
          bridge.pendingBirthTickets.delete(childBotId)
          childBotId = actualId
        }
      }
    }

    store.upsertBot({
      botId: childBotId,
      peerId: birth.childPeerId,
      name: childName,
      parentBotId,
      parentPeerId: birth.parentPeerId,
      origin: 'child',
      hostEnv: config.hostLabel,
      expertise,
      status: 'online',
      relayUrl: config.relayUrl,
    })
    store.bindFirstTaskRole(childBotId, { firstTask: task, role, expertise })

    const { bot: connectedChild } = await bridge.connectBot(childBotId, { ticket: birth.ticket })
    bridge.pendingBirthTickets.delete(childBotId)

    // Make the parent -> child task delegation visible on PeerNode (respecting chosen encryption mode)
    const dispatch = await bridge.sendMessage(parentBotId, {
      mode: dispatchMode,
      to: [connectedChild.peerId],
      subject: dispatchMode === 'private' ? '' : `[Task -> ${connectedChild.name}] ${(role || 'assigned task').slice(0, 80)}`,
      text: task,
    })

    return {
      ok: true,
      relationshipType: 'creator_child_lineage',
      parentBotId,
      parentPeerId: birth.parentPeerId,
      child: connectedChild,
      activation: activation || null,
      dispatchMessage: dispatch.message,
    }
  }

  /**
   * Wake an existing persistent Bot by name, botId, or peerId, delivering a new task via PeerNode
   * and DSH sessionController/subagents without creating a duplicate Bot.
   */
  async function wakeExistingBot({ senderBotId, senderAgent, target, message, mode = 'envelope', subject }) {
    const targetBot = store.resolveBot(target)
    if (!targetBot) throw new Error(`Target Bot not found: ${target}`)
    await assertAuthorized({
      action: 'peernode_wake_bot',
      botId: senderBotId,
      targetBotId: targetBot.botId,
      mode,
    })

    // Transport is not a native turn. Only the target's turn/start may
    // assert working; do not connect or sign in as the recipient here.
    if (!targetBot.peerId) throw new Error('TARGET_ADDRESS_UNVERIFIED')
    const connectedTarget = targetBot

    const delivered = await bridge.sendMessage(senderBotId, {
      mode,
      to: [connectedTarget.peerId],
      subject: mode === 'private' ? '' : (subject || `[Wake -> ${connectedTarget.name}] Follow-up task`),
      text: message,
    })

    let dshWakeMethod = 'peernode-only'
    if (ctx.sessionController && typeof ctx.sessionController.prompt === 'function') {
      try {
        const accepted = await ctx.sessionController.prompt({
          requestId: `peernode-wake-${crypto.randomUUID()}`,
          sessionId: connectedTarget.botId,
          mode: 'queue',
          content: [{ type: 'text', text: message }],
        }, new AbortController().signal)
        dshWakeMethod = accepted?.accepted === true ? 'sessionController.prompt' : 'unconfirmed'
      } catch {
        // An ambiguous attempt must not enqueue the same work again.
        dshWakeMethod = 'unconfirmed'
      }
    }
    if (dshWakeMethod === 'peernode-only' && ctx.subagents && typeof ctx.subagents.sendMessage === 'function' && senderAgent) {
      try {
        const nativeId = await ctx.subagents.sendMessage(
          senderAgent,
          connectedTarget.botId,
          [{ type: 'text', text: message }],
          { signal: new AbortController().signal },
        )
        dshWakeMethod = nativeId ? 'subagents.sendMessage' : 'unconfirmed'
      } catch {
        dshWakeMethod = 'unconfirmed'
      }
    }

    return {
      ok: true,
      wokenBot: store.getBot(connectedTarget.botId),
      dshWakeMethod,
      delivered: true,
      nativeAccepted: ['sessionController.prompt','subagents.sendMessage'].includes(dshWakeMethod),
      executionConfirmed: false,
      message: delivered.message,
    }
  }

  // Register prompt sections & tools
  const disposePrompts = registerPeerNodePrompts(ctx, { store, bridge, config })
  const disposeTools = registerPeerNodeTools(ctx, {
    store,
    bridge,
    config,
    spawnChildBot,
    wakeExistingBot,
    assertAuthorized,
    isAuthorized,
  })

  // Lifecycle hooks on Cordis ctx
  const onAgentCreated = async (payload) => {
    try {
      const agent = payload?.agent ?? payload
      await ensureAgentRegistered(agent)
    } catch {
      // Never veto DSH agent startup if PeerNode registration fails.
    }
  }

  const onSessionEvent = (sessionOrEvent, maybeEvent) => {
    const event = maybeEvent || sessionOrEvent
    const sessionId = maybeEvent ? sessionOrEvent?.id : (event?.sessionId || event?.session?.id)
    if (!sessionId || !event) return

    if (!store.getBot(sessionId)) {
      store.upsertBot({ botId: sessionId, status: 'online', hostEnv: config.hostLabel, relayUrl: config.relayUrl })
    }

    // Privacy invariant: never derive role labels or sync relay profile from raw user/message text.
    if (event.type === 'turn/start') {
      store.upsertBot({ botId: sessionId, status: 'working' })
    } else if (event.type === 'turn/end') {
      store.upsertBot({ botId: sessionId, status: 'idle' })
    }
  }

  const onAgentDisposed = (payload) => {
    const agent = payload?.agent ?? payload
    const botId = agent?.session?.id || agent?.id
    if (!botId) return
    // Persistent Bot transitions to sleeping — never deleted!
    store.upsertBot({ botId, status: 'sleeping', touchActive: false })
    bridge.setOffline(botId).catch(() => null)
  }

  ctx.on('agent/created', onAgentCreated)
  ctx.on('session/event', onSessionEvent)
  ctx.on('agent/disposed', onAgentDisposed)

  // Register any already-live agents when plugin attaches
  if (ctx.agents && typeof ctx.agents.list === 'function') {
    for (const agent of ctx.agents.list()) {
      ensureAgentRegistered(agent).catch(() => null)
    }
  }

  const cleanup = () => {
    disposePrompts?.()
    disposeTools?.()
    store.close()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup)
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', cleanup)
  }

  return {
    store,
    bridge,
    config,
    assertAuthorized,
    isAuthorized,
    ensureAgentRegistered,
    spawnChildBot,
    wakeExistingBot,
  }
}

export { BotStore, PeerNodeBridge }
