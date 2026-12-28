import { appendSessionExchange, defaultResolveSession, getSessionMessages } from '../session-store.mjs'
import { defineBotAdapter } from '../adapter-contract.mjs'

function sanitizeSegment(value) {
  return String(value || 'default').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80)
}

/**
 * DSH (DeepSeek Harness / 肥鱼 AgentLoop) Bot Adapter Template
 * - Bot: peerId + 肥鱼 Persona / plugins / shared memory
 * - Session: isolated DSH session_id + per-session tool state
 * - Turn: DSH plugin triggers one AgentLoop turn with 3 standard PeerNode tools
 */
export function createDshBotAdapter(options = {}) {
  const model = options.model || process.env.DSH_MODEL || 'dsh-agent-loop'

  return defineBotAdapter({
    acceptsTaskTools: typeof (options.agentLoop || options.onTurn || options.runner) === 'function',
    name: options.name || 'dsh',
    runtime: options.runtime || 'dsh',

    resolveSession(envelope, store, ctx) {
      return defaultResolveSession(envelope, store, {
        ...ctx,
        createSession(sessionKey, _env, route) {
          const safe = sanitizeSegment(sessionKey)
          return {
            sessionId: `dsh_sess_${safe}`,
            threadId: `dsh_loop_${safe}`,
            meta: { runtime: 'dsh', routeKind: route.kind, toolState: {} },
          }
        },
      })
    },

    async runTurn(session, envelope, ctx) {
      const prompt = String(envelope?.text || '').trim()
      if (!prompt) throw new Error('DshBotAdapter requires non-empty envelope.text')

      const systemPrompt = [
        ctx.humanContextPrompt,
        ctx.bot.persona || '你是常驻在 PeerNode 上的 DSH（肥鱼）Bot 公民。',
        ctx.bot.longTermMemory ? `## 公共记忆库\n${ctx.bot.longTermMemory}` : '',
        session.checkpoint?.summary ? `## 上轮会话摘要\n${session.checkpoint.summary}` : '',
      ].filter(Boolean).join('\n\n')

      const turnHandler = options.agentLoop || options.onTurn || options.runner
      if (typeof turnHandler !== 'function') {
        throw new Error('DshBotAdapter requires options.agentLoop (or options.onTurn / options.runner)')
      }

      const toolState = session.meta?.toolState || {}
      const result = await turnHandler({
        sessionId: session.sessionId,
        sessionKey: session.sessionKey,
        prompt,
        systemPrompt,
        history: getSessionMessages(session),
        toolState,
        tools: ctx.tools,
        boardTask: ctx.boardTask,
        session,
        envelope,
        bot: ctx.bot,
        human: ctx.human,
        signal: ctx.signal,
      })

      const reply = typeof result === 'string'
        ? result.trim()
        : String(result?.reply ?? result?.summary ?? '').trim()
      appendSessionExchange(session, prompt, reply)

      if (result && typeof result === 'object' && result.toolState) {
        session.meta = { ...(session.meta || {}), toolState: result.toolState }
      }

      return typeof result === 'string'
        ? { status: 'completed', reply, summary: reply, model, meta: { sessionId: session.sessionId } }
        : { status: 'completed', model, ...result, reply, summary: result.summary || reply }
    },

    async health() {
      return {
        ok: typeof (options.agentLoop || options.onTurn || options.runner) === 'function',
        adapter: 'dsh',
        runtime: options.runtime || 'dsh',
        model,
      }
    },
  })
}

/**
 * Helper for DSH plugins to mount a PeerBot and wake AgentLoop on inbound 3889 envelopes.
 */
export function createDshPluginBridge({ bot, logger = () => {} } = {}) {
  if (!bot || typeof bot.start !== 'function' || typeof bot.handleEnvelope !== 'function') {
    throw new Error('createDshPluginBridge requires a PeerBot instance')
  }
  return {
    name: 'peernode-dsh-plugin-bridge',
    async onPluginReady() {
      const info = await bot.init()
      logger('peernode-dsh-ready', { peerId: info.peerId, ownerPeerId: info.human?.peerId || null })
      await bot.start()
      return info
    },
    async onInboundEnvelope(envelope) {
      return bot.handleEnvelope(envelope)
    },
    async onPluginDispose() {
      await bot.stop()
    },
  }
}
