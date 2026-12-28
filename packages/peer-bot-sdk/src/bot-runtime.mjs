import { botTaskHost } from './bot-cua.mjs'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { connect } from '../../peer-node/web/client.js'
import {
  buildHumanContextPrompt,
  ensureBotIdentity,
  getDefaultPeerNodeHome,
  loadHumanBinding,
} from './human-identity.mjs'
import {
  createFileSessionStore,
  createMemorySessionStore,
} from './session-store.mjs'
import { createStandardTools } from './standard-tools.mjs'
import { assignedTools, createBoardHost } from './board-host.mjs'
import { attachTaskBoard } from './task-board.mjs'
import {
  defineBotAdapter,
  isLoopOrReceiptMessage,
} from './adapter-contract.mjs'
import { createServerApiClient } from './gateway-client.mjs'

export const DEFAULT_RELAY_URL = 'http://127.0.0.1:3889'

async function loadLongTermMemory(profile) {
  const sections = []
  if (profile.memory && typeof profile.memory === 'string' && profile.memory.trim()) {
    sections.push(profile.memory.trim())
  }
  if (Array.isArray(profile.memoryFiles)) {
    for (const file of profile.memoryFiles) {
      const abs = resolve(file)
      if (!existsSync(abs)) continue
      try {
        const content = (await readFile(abs, 'utf8')).trim()
        if (content) sections.push(`<!-- memory:${file} -->\n${content}`)
      } catch {}
    }
  }
  return sections.join('\n\n')
}

function normalizeOutcome(raw, session, metrics) {
  if (typeof raw === 'string') {
    const reply = raw.trim()
    return {
      status: 'completed',
      summary: reply || 'completed',
      reply,
      artifacts: [],
      checkpoint: { summary: reply.slice(0, 1000) || 'completed', next: '' },
      sessionKey: session.sessionKey,
      sessionId: session.sessionId,
      threadId: session.threadId,
      at: new Date().toISOString(),
      metrics,
      duplicate: false,
    }
  }
  const reply = String(raw?.reply ?? raw?.summary ?? '').trim()
  const summary = String(raw?.summary ?? reply).trim() || 'completed'
  return {
    status: raw?.status || 'completed',
    summary,
    reply,
    artifacts: Array.isArray(raw?.artifacts) ? raw.artifacts : [],
    checkpoint: raw?.checkpoint || { summary: summary.slice(0, 1000), next: '' },
    model: raw?.model ?? null,
    usage: raw?.usage ?? null,
    sessionKey: session.sessionKey,
    sessionId: session.sessionId,
    threadId: session.threadId,
    at: new Date().toISOString(),
    metrics,
    meta: raw?.meta ?? null,
    duplicate: false,
  }
}

/**
 * Creates a long-lived PeerBot instance implementing:
 *   - 2-step binding: global human identity (~/.peernode/human.json) + persistent Bot identity
 *   - 3-layer runtime: Bot (persistent citizen) -> Session (isolated context) -> Turn (single wake)
 */
export function createPeerBot(options = {}) {
  if (!options || typeof options !== 'object') {
    throw new Error('createPeerBot requires options')
  }
  const adapter = defineBotAdapter(options.adapter)
  const rawProfile = options.profile || {}
  const profile = {
    ...rawProfile,
    runtime: rawProfile.runtime || adapter.runtime,
    slug: rawProfile.slug || String(rawProfile.name || adapter.name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
  }

  let client = options.client || null
  let human = options.human || null
  let store = options.sessionStore || null
  let peerId = client?.id || null
  let beginBoard = null
  const boardHost = createBoardHost({ profile, adapter, directory:options.boardDirectory, turn:handleTurn })
  // The dedicated entry uses an existing host client and explicit Bot binding.
  // It must never call init(), which may create a new signing identity.
  const desktop = botTaskHost({ adapter, client, profile, human, policy:options.cua })
  let initialized = false
  let pollTimer = null
  let running = false

  const serverApi = options.serverApi || (
    options.reportUrl || options.dispatchUrl
      ? createServerApiClient({
          reportUrl: options.reportUrl,
          dispatchUrl: options.dispatchUrl,
          reportToken: options.reportToken,
          dispatchToken: options.dispatchToken,
          fetchImpl: options.fetchImpl,
        })
      : null
  )

  async function init() {
    if (initialized) {
      return { peerId, human, registration: { peerId, reused: true } }
    }

    const boardSignal = boardHost.begin()

    // Step 1: Load global human node identity binding (if not explicitly supplied)
    if (!human) {
      human = await loadHumanBinding(options.humanBindingFile)
    }
    if (options.requireHumanBinding && !human) {
      throw new Error(
        'Human node identity is not bound yet. Run bindHumanIdentity() to bind ~/.peernode/human.json first.'
      )
    }
    if (human && !profile.ownerPeerId) {
      profile.ownerPeerId = human.peerId
    }

    // Session store initialization (in-memory or file-backed)
    if (!store) {
      store = options.sessionStoreFile
        ? await createFileSessionStore(options.sessionStoreFile)
        : createMemorySessionStore()
    }

    // Step 2: Ensure persistent Bot identity & connect to 3889 relay
    if (!client) {
      const identityFile = options.identityFile ||
        join(getDefaultPeerNodeHome(), 'bots', `${profile.slug}.json`)
      const identity = await ensureBotIdentity(identityFile)
      const relayUrl = options.relayUrl || human?.relayUrl || process.env.PEERNODE_RELAY_URL || DEFAULT_RELAY_URL
      const connectFn = options.connectImpl || connect
      client = await connectFn(relayUrl, identity)
    }

    peerId = client.id
    const registration = await adapter.registerBot(profile, { client, human })
    peerId = registration?.peerId || client.id

    // Optional server-side reporting registration (3892 /v1/register)
    if (serverApi && options.autoReport !== false) {
      try {
        await serverApi.registerNode({
          slug: profile.slug,
          peerId,
          name: profile.name,
          runtime: profile.runtime,
          role: profile.office || `${profile.runtime} bot`,
          humanSlug: options.humanSlug || undefined,
          createOnPlaza: true,
        })
      } catch {}
    }

    if (boardSignal.aborted) return { peerId, human, registration }
    const board = await attachTaskBoard(client, profile, registration, options.boardDirectory)
    if (boardSignal.aborted) return { peerId, human, registration }
    beginBoard = board.begin
    if (beginBoard) boardHost.bind(client, registration)
    initialized = true
    return { peerId, human, registration: board.registration }
  }

  function handleEnvelope(envelope, settings) {
    return handleTurn(envelope, settings)
  }

  async function handleTurn(envelope, { emitReceipt = true, signal } = {}, assignment) {
    if (!assignment && (envelope?.boardRuntime !== undefined || String(envelope?.id).startsWith('board:x-'))) {
      return {
        session:null,
        outcome:{ status:'skipped_loop', skipped:true, reason:'reserved_board',
          summary:'Dedicated Board message', reply:'', artifacts:[] },
        receipt:null,
      }
    }
    if (!initialized) await init()
    if (!initialized) throw new Error('PeerBot stopped before the turn')
    if (!envelope || !envelope.id) {
      throw new Error('handleEnvelope requires an envelope with id')
    }

    // DM-only wake guard unless channel wake is explicitly enabled
    if (envelope.mode === 'public' && !options.allowChannelWake) {
      const skippedOutcome = {
        status: 'skipped_loop',
        skipped: true,
        reason: 'dm_only_wake',
        summary: 'Skipped public channel message (DM-only wake)',
        reply: '',
        artifacts: [],
      }
      return { session: null, outcome: skippedOutcome, receipt: null }
    }

    // Loop & receipt protection
    if (isLoopOrReceiptMessage(envelope, peerId)) {
      const skippedOutcome = {
        status: 'skipped_loop',
        skipped: true,
        reason: 'receipt_or_self_message',
        summary: 'Skipped receipt or self-authored message',
        reply: '',
        artifacts: [],
      }
      return { session: null, outcome: skippedOutcome, receipt: null }
    }

    // Layer 2: Resolve isolated Session (issue:<id> | dm:<peerId> | channel:<id>)
    const session = adapter.resolveSession(envelope, store, {
      botId: peerId,
      runtime: profile.runtime,
      allowChannel: Boolean(options.allowChannelWake),
      ...(assignment && { boardTask:assignment.boardTask }),
    })

    const dedupeKeys = assignment ? ['board:' + assignment.taskId] : [
      envelope.id,
      ...(envelope.requestId ? [`req:${envelope.requestId}`] : []),
    ]

    // Layer 3: Execute Turn inside per-session mutex lock
    const outcome = await store.withLock(session.sessionKey, async () => {
      for (const key of dedupeKeys) {
        if (store.hasProcessed(key)) {
          return { ...store.getProcessed(key), duplicate: true }
        }
      }

      const startedAt = Date.now()
      let toolCalls = 0
      const tools = !assignment && client ? createStandardTools(client, envelope, () => { toolCalls += 1 }) : {}
      const longTermMemory = await loadLongTermMemory(profile)
      const humanContextPrompt = buildHumanContextPrompt(human)

      const board = await beginBoard?.(envelope, !assignment && session.kind === 'issue' ? 'issue' : null,
        () => { toolCalls += 1 }, signal, session.issueId, assignment?.taskId)
      if (assignment) Object.assign(tools, assignedTools(board, assignment))
      else if (board) Object.assign(tools, board.tools)
      const context = {
        bot: {
          peerId,
          profile,
          persona: String(profile.persona || '').trim(),
          longTermMemory,
        },
        human,
        humanContextPrompt: assignment
          ? [humanContextPrompt, '当前派单已有卡片 ' + assignment.taskId +
            '。可用 peernode_board_get 读取版本，用 peernode_board_update 更新进度。只写允许派单方看到的内容，明确交付时提交 100% 和结果。'].filter(Boolean).join('\n')
          : humanContextPrompt,
        tools,
        boardTask: assignment?.boardTask ?? board?.boardTask,
        client: assignment ? null : client,
        signal,
      }
      let raw
      try {
        raw = await adapter.runTurn(session, envelope, context)
      } finally {
        const status = raw == null ? 'failed' : raw.status || 'completed'
        await board?.finish(signal?.aborted ? 'cancelled' : status)
      }

      const durationMs = Math.max(0, Date.now() - startedAt)
      const metrics = {
        durationMs,
        toolCalls,
        mountedToolCount: Object.keys(tools).length,
        ...(raw?.usage ? { usage: raw.usage } : {}),
      }
      const normalized = normalizeOutcome(raw, session, metrics)

      session.turns = (session.turns || 0) + 1
      session.lastActiveAt = Date.now()
      if (normalized.checkpoint) session.checkpoint = normalized.checkpoint
      session.history = session.history || []
      session.history.push({
        envelopeId: envelope.id,
        seq: envelope.seq ?? null,
        at: Date.now(),
        status: normalized.status,
      })
      store.set(session.sessionKey, session)

      for (const key of dedupeKeys) {
        store.markProcessed(key, normalized)
      }
      return normalized
    })

    let receipt = null
    if (emitReceipt && !outcome.duplicate && !outcome.skipped) {
      receipt = await adapter.emitReceipt(envelope, outcome, {
        client,
        bridge: options.bridge || null,
      })
    }

    // Optional server-side turn report (3892 /v1/report-turn -> 3889 + 3888 mirror)
    let turnReport = null
    if (!assignment && serverApi && options.autoReport !== false && !outcome.duplicate && !outcome.skipped) {
      try {
        turnReport = await serverApi.reportTurn({
          humanSlug: options.humanSlug || undefined,
          botSlug: profile.slug,
          fromNode: envelope.from || envelope.senderPeerId || human?.peerId || undefined,
          toNode: peerId,
          direction: 'roundtrip',
          channel: envelope.channel || 'direct',
          userMessage: String(envelope.text || ''),
          botReply: outcome.reply || outcome.summary,
          summary: outcome.summary,
          turnId: `turn-${profile.slug}-${envelope.id}`,
          sessionId: session.sessionId,
          observerSlug: profile.slug,
          observerPeerId: peerId,
          observerType: 'agent_observed',
        })
      } catch (err) {
        turnReport = { ok: false, error: err.message }
      }
    }

    return { session, outcome, receipt, turnReport }
  }

  /**
   * Executes one wake-turn-sleep cycle against the 3889 relay.
   */
  async function pollOnce() {
    if (!initialized) await init()
    if (!initialized || !client || typeof client.wake !== 'function') {
      return { status: 'idle', processed: false }
    }
    const woke = await client.wake()
    if (!woke || woke.status !== 'active' || !woke.message) {
      return { status: woke?.status || 'idle', processed: false }
    }

    if (woke.message.boardRuntime !== undefined) return { status:'reserved_board', processed:false }

    const envelope = {
      ...woke.message,
      senderPeerId: woke.message.from,
    }
    try {
      const result = await handleEnvelope(envelope, { emitReceipt: true })
      if (woke.token && typeof client.sleep === 'function') {
        await client.sleep({
          token: woke.token,
          checkpoint: result.outcome.checkpoint || {
            summary: result.outcome.summary.slice(0, 1200) || 'completed',
            next: '',
          },
          ...(result.outcome.reply ? { reply: result.outcome.reply.slice(0, 1600) } : {}),
          ...(result.outcome.usage ? { usage: result.outcome.usage } : {}),
        })
      }
      return { status: 'active', processed: true, result }
    } catch (err) {
      if (woke.token && typeof client.defer === 'function') {
        try {
          await client.defer(woke.token, 'turn_failed')
        } catch {}
      }
      throw err
    }
  }

  async function start() {
    if (running) return
    await init()
    if (!initialized || running) return
    running = true
    const intervalMs = Math.max(200, Number(options.pollIntervalMs || 1500))
    const tick = async () => {
      if (!running) return
      try {
        await pollOnce()
      } catch {}
      if (running) {
        pollTimer = setTimeout(tick, intervalMs)
      }
    }
    pollTimer = setTimeout(tick, intervalMs)
  }

  async function stop() {
    desktop?.close()
    running = false
    initialized = false
    await boardHost.close()
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
    if (client && typeof client.call === 'function') {
      try {
        await client.call({ op: 'presence', status: 'offline' })
      } catch {}
    }
    if (store?.flush) await store.flush()
    await adapter.close()
  }

  return {
    ...(desktop && { runCuaTask: async task => {
      if (peerId !== client?.id) throw Object.assign(new Error('cua_unbound'), { code:'cua_unbound' })
      return desktop.run(task)
    } }),
    get peerId() { return peerId },
    get runtime() { return profile.runtime },
    get profile() { return profile },
    get human() { return human },
    get store() { return store },
    get adapter() { return adapter },
    init,
    ...boardHost.methods,
    handleEnvelope,
    pollOnce,
    start,
    stop,
  }
}
