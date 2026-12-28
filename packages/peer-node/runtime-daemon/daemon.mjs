#!/usr/bin/env node
// PeerNode Multi-Runtime, Multi-Node Parallel Local Agent Adapter Daemon.
// Inspired by Multica (local multi-CLI daemon), T3 Code (unified Agent Server + Adapters/ + ACP),
// and Orca (parallel multi-CLI fleet orchestration).
//
// Features:
//   - Activates multiple independent PeerNode agent nodes simultaneously (each with own identity & isolated session store)
//   - Non-blocking parallel envelope dispatch across nodes with configurable concurrency pool
//   - Reuses PeerNode's 4-interface Universal Bot Adapter (registerBot / resolveSession / runTurn / emitReceipt)
//   - Local HTTP control plane on 127.0.0.1:3893 (/health, /nodes, POST /nodes, POST /dispatch)
import http from 'node:http'
import crypto from 'node:crypto'
import { mkdir, readFile, rename, writeFile as fsWriteFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connect } from '../web/client.js'
import { createIdentity } from '../web/identity.js'
import { loadIdentity } from '../lib/key-file.mjs'
import { AdaptiveHeartbeatManager, DEFAULT_RELAY_LEASE_MS } from '../registry-heartbeat/heartbeat.mjs'
import {
  DEFAULT_GEMINI_MODEL,
  createMemorySessionStore,
  emitReceipt,
  isLoopOrReceiptMessage,
  registerBot,
  resolveSession,
  runTurn,
} from './contract.mjs'
import { createDefaultAdapterRegistry } from './adapters/index.mjs'
import { restoreSignedWorker, signedWorkerSpec } from './signed-worker.mjs'
import { getSharedBackendLimiter, LOCAL_BACKEND_DEFAULTS } from './adapters/hybrid-local-adapter.mjs'

export const DEFAULT_DAEMON_PORT = 3893
export const DEFAULT_RELAY_URL = 'http://127.0.0.1:3889'
export const DEFAULT_REPORT_URL = 'http://127.0.0.1:3892'

// Each connect() owns a distinct relay session. Inbox traffic does not extend
// its lease. Renew on that same client even while polling or a turn is blocked.
function createRelayPresence(client, slug, logger) {
  const leaseMs = client.info?.leaseMs ?? DEFAULT_RELAY_LEASE_MS
  const registrationStartedAt = Date.now()
  let initialAt = null
  let lastFailureAt = null
  let releaseState = null
  const heartbeat = new AdaptiveHeartbeatManager({
    leaseMs,
    baseBackoffMs: Math.max(1, Math.min(5_000, Math.floor(leaseMs / 6))),
    sendHeartbeat: async () => {
      // A local request start is a conservative bound, independent of relay clock skew.
      const at = Date.now()
      const ack = await client.call({ op: 'presence', status: 'online' }, {
        signal: AbortSignal.timeout(Math.max(1, Math.min(5_000, Math.floor(leaseMs / 4)))),
      })
      if (ack?.ok === false || ack?.online !== true) throw new Error('Relay did not confirm presence')
      if (heartbeat.consecutiveFailures) logger('presence_recovered', { slug })
      return { at }
    },
    onError(error) {
      lastFailureAt = Date.now()
      // Never log arbitrary relay response bodies or credentials.
      if (heartbeat.consecutiveFailures === 1) {
        logger('presence_failed', { slug, status: Number.isInteger(error?.status) ? error.status : null })
      }
    },
    sendOffline: async () => {
      try {
        const ack = await client.call({ op: 'presence', status: 'offline' }, { signal: AbortSignal.timeout(3_000) })
        // online can remain true if the same identity has another active session.
        if (ack?.ok === false || (typeof ack?.online !== 'boolean' && ack?.ok !== true)) {
          throw new Error('Missing release acknowledgement')
        }
        releaseState = 'offline'
      } catch {
        releaseState = 'release_failed'
        logger('presence_release_failed', { slug })
      }
    },
  })
  return {
    start(registration) {
      // registerBot already joins and announces presence. Do not double-send
      // unless the initial lease is uncertain or registration itself was slow.
      if (registration?.node?.online === true) initialAt = registrationStartedAt
      heartbeat.start({ immediate: initialAt === null || Date.now() - initialAt >= leaseMs / 2 })
    },
    snapshot() {
      const leaseExpiresAt = heartbeat.leaseExpiresAt ?? (initialAt === null ? null : initialAt + leaseMs)
      let state = heartbeat.state
      if (releaseState) state = releaseState
      else if (leaseExpiresAt !== null && Date.now() >= leaseExpiresAt) state = 'expired'
      else if (leaseExpiresAt === null && state === 'online') state = 'pending'
      return {
        state, leaseMs, leaseExpiresAt,
        lastSuccessAt: heartbeat.lastSuccessAt ?? initialAt,
        lastFailureAt,
        consecutiveFailures: heartbeat.consecutiveFailures,
        totalFailures: heartbeat.totalFailures,
      }
    },
    stop() {
      releaseState = 'releasing'
      return heartbeat.stop()
    },
  }
}

function createSemaphore(limit, { maxQueue = Infinity } = {}) {
  let active = 0
  let maxObserved = 0
  let rejected = 0
  const queue = []
  return {
    get limit() { return limit },
    get active() { return active },
    get queued() { return queue.length },
    get rejected() { return rejected },
    get maxObserved() { return maxObserved },
    async run(fn) {
      if (active >= limit) {
        if (queue.length >= maxQueue) {
          rejected += 1
          const err = new Error(`concurrency queue full (limit ${limit}, maxQueue ${maxQueue})`)
          err.code = 'QUEUE_FULL'
          throw err
        }
        await new Promise(r => queue.push(r))
      }
      active += 1
      if (active > maxObserved) maxObserved = active
      try {
        return await fn()
      } finally {
        active -= 1
        const next = queue.shift()
        if (next) next()
      }
    },
  }
}

async function ensureIdentity(identityFile) {
  await mkdir(dirname(identityFile), { recursive: true, mode: 0o700 })
  if (existsSync(identityFile)) {
    return loadIdentity(identityFile)
  }
  const identity = await createIdentity()
  const tmp = `${identityFile}.tmp.${process.pid}.${crypto.randomUUID().slice(0, 6)}`
  await fsWriteFile(tmp, JSON.stringify(identity, null, 2) + '\n', { mode: 0o600 })
  await rename(tmp, identityFile)
  return identity
}

async function registerOnReportService({ reportUrl, reportToken, slug, peerId, name, runtime, role, fetchImpl = globalThis.fetch }) {
  if (!reportUrl) return { ok: false, skipped: true }
  const headers = { 'Content-Type': 'application/json' }
  if (reportToken) headers.Authorization = `Bearer ${reportToken}`
  try {
    const res = await fetchImpl(reportUrl.replace(/\/+$/, '') + '/v1/register', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        slug,
        peerId,
        name,
        runtime,
        role: role || `${runtime} runtime node`,
        createOnPlaza: true,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const body = await res.json().catch(() => ({}))
    return { ok: res.ok, status: res.status, body }
  } catch (err) {
    return { ok: false, error: err.message }
  }
}

function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolveBody, reject) => {
    let raw = ''
    req.on('data', chunk => {
      raw += chunk.toString('utf8')
      if (raw.length > maxBytes) reject(new Error('Request body too large'))
    })
    req.on('end', () => {
      if (!raw.trim()) return resolveBody({})
      try { resolveBody(JSON.parse(raw)) } catch { reject(new Error('Invalid JSON body')) }
    })
    req.on('error', reject)
  })
}

// Observed results[].status values: adapter outcome status passed through runTurn.
// 'completed' = turn finished and reply produced; 'ok' = legacy default when an executor omits status;
// 'blocked_by_privacy' = hybrid privacy=local_only turn could not be served locally and was not sent to cloud;
// 'skipped_loop' / 'unconfirmed' = runTurn guards. A thrown executor error is not a result row: POST /dispatch returns HTTP 400 {ok:false,error}.
export const DISPATCH_STATUS_ENUM = ['completed', 'ok', 'blocked_by_privacy', 'skipped_loop', 'unconfirmed']

export const HYBRID_OPTION_KEYS = [
  'localBackend', 'backend', 'localBaseUrl', 'localModel', 'localApiKey', 'localTimeoutMs', 'localHealthTimeoutMs',
  'localMaxTokens', 'localTemperature', 'healthTtlMs', 'circuitFailureThreshold', 'circuitOpenMs',
  'qcEnabled', 'qcMinScore', 'qcTimeoutMs', 'qcModel', 'fallbackOnQcFail', 'cloudTimeoutMs', 'cloudProbe',
  'cloudBaseUrl', 'cloudModel', 'localMaxConcurrency', 'backendLabel', 'maxHistoryMessages',
  'streamForTtft', 'privacy', 'localFallback',
]

export async function createRuntimeDaemon(config = {}) {
  const registry = config.registry || createDefaultAdapterRegistry()
  const relayUrl = config.relayUrl || process.env.PEERNODE_RELAY_URL || DEFAULT_RELAY_URL
  const reportUrl = config.reportUrl !== undefined ? config.reportUrl : (process.env.PEERNODE_MCP_URL || '')
  const reportToken = config.reportToken || process.env.PEERNODE_MCP_TOKEN || ''
  const identitiesDir = resolve(config.identitiesDir || join(process.cwd(), '.peernode-runtime-identities'))
  const maxConcurrency = Math.max(1, Number(config.maxConcurrency || 8))
  const pollIntervalMs = Math.max(150, Number(config.pollIntervalMs || 1500))
  const port = config.port !== undefined ? Number(config.port) : DEFAULT_DAEMON_PORT
  const host = config.host || '127.0.0.1'
  const connectImpl = config.connectImpl || connect
  const fetchImpl = config.fetchImpl || globalThis.fetch
  const logger = config.logger || (() => {})

  const maxQueue = config.maxQueue !== undefined ? Math.max(0, Number(config.maxQueue)) : Infinity
  const semaphore = createSemaphore(maxConcurrency, { maxQueue })
  // Per-node concurrency caps (nodeSpec.maxNodeConcurrency, default config.maxNodeConcurrency,
  // default = global maxConcurrency so existing deployments behave exactly as before).
  const defaultNodeConcurrency = Math.max(1, Number(config.maxNodeConcurrency || maxConcurrency))
  const localMaxConcurrencyDefault = Math.max(1, Number(config.localMaxConcurrency || 2))
  const nodes = new Map() // slug -> ManagedNode
  const activating = new Map()
  const startedAt = Date.now()
  let pollTimer = null
  let server = null
  let closed = false
  let closing = null

  async function activateNode(nodeSpec) {
    if (closed) throw new Error('Runtime daemon is closed')
    if (!nodeSpec || !nodeSpec.slug) throw new Error('Node spec requires slug')
    const slug = String(nodeSpec.slug).trim()
    if (nodes.has(slug) || activating.has(slug)) {
      throw new Error(`Node "${slug}" is already active`)
    }
    // Concurrent activations must not overwrite a live session and leak its timer.
    const pending = initializeNode(nodeSpec, slug)
    activating.set(slug, pending)
    try { return await pending } finally { activating.delete(slug) }
  }

  async function initializeNode(nodeSpec, slug) {
    const restored = signedWorkerSpec(nodeSpec)
      ? await restoreSignedWorker(nodeSpec, identitiesDir, relayUrl, connectImpl)
      : null
    const requestedAdapter = String(nodeSpec.adapter || nodeSpec.runtime || 'gemini').toLowerCase()
    // Existing adapters may opt into hybrid local+cloud mode without changing defaults:
    //   { "adapter": "freehand", "hybrid": true }  or  { "adapter": "hybrid-local" }
    const hybridOptIn = nodeSpec.hybrid === true || nodeSpec.adapterOptions?.hybrid === true || nodeSpec.mode === 'hybrid'
    const adapterName = hybridOptIn && !['hybrid', 'hybrid-local'].includes(requestedAdapter) ? 'hybrid-local' : requestedAdapter
    const isHybrid = adapterName === 'hybrid' || adapterName === 'hybrid-local'
    const runtime = String(nodeSpec.runtime || adapterName).trim()
    const name = String(restored?.registration.node.name || nodeSpec.name || nodeSpec.displayName || slug).trim()
    const model = nodeSpec.model || DEFAULT_GEMINI_MODEL
    let localLimiter = null
    const hybridOptions = {}
    if (isHybrid) {
      for (const key of HYBRID_OPTION_KEYS) {
        if (nodeSpec[key] !== undefined) hybridOptions[key] = nodeSpec[key]
      }
      const backend = String(nodeSpec.adapterOptions?.localBackend || nodeSpec.localBackend || 'llama-server').toLowerCase()
      const localBaseUrl = String(nodeSpec.adapterOptions?.localBaseUrl || nodeSpec.localBaseUrl || LOCAL_BACKEND_DEFAULTS[backend] || LOCAL_BACKEND_DEFAULTS['openai-compatible']).replace(/\/+$/, '')
      localLimiter = getSharedBackendLimiter(`${backend}|${localBaseUrl}`, nodeSpec.localMaxConcurrency || nodeSpec.adapterOptions?.localMaxConcurrency || localMaxConcurrencyDefault)
      hybridOptions.localLimiter = localLimiter
    }
    const adapter = registry.create(adapterName, {
      ...hybridOptions,
      ...(nodeSpec.adapterOptions || {}),
      runtime,
      model,
      mode: nodeSpec.mode,
      command: nodeSpec.command,
      args: nodeSpec.args,
      cwd: nodeSpec.cwd,
      baseUrl: nodeSpec.baseUrl,
      apiKey: nodeSpec.apiKey,
      systemPrompt: nodeSpec.systemPrompt,
      timeoutMs: nodeSpec.timeoutMs,
      fetchImpl: nodeSpec.fetchImpl || fetchImpl,
    })

    const identityFile = nodeSpec.identityFile
      ? resolve(nodeSpec.identityFile)
      : join(identitiesDir, `${slug}.json`)
    const identity = restored?.identity || nodeSpec.identity || await ensureIdentity(identityFile)
    const sessionStore = createMemorySessionStore()
    const execute = adapter.createExecutor()
    // A queued turn can outlive the receipt of its envelope or a relay lease.
    // Recheck the binding after the session lock and before accepting its result.
    const executor = restored ? async context => {
      await restored.presence.verify()
      const outcome = await execute(context)
      await restored.presence.verify()
      return outcome
    } : execute

    let client = null
    let presence = null
    let registration = null
    let plazaRegistration = null
    let lastSeq = Number(nodeSpec.startAfterSeq || 0)

    if (restored) {
      client = restored.client
      presence = restored.presence
      registration = restored.registration
    } else if (nodeSpec.connectToRelay !== false && relayUrl) {
      client = await connectImpl(nodeSpec.relayUrl || relayUrl, identity)
      if (closed) throw new Error('Runtime daemon is closed')
      presence = createRelayPresence(client, slug, logger)
      registration = await registerBot(client, {
        name,
        runtime,
        ...(nodeSpec.env === 'cloud' ? { env: 'cloud' } : {}),
        model: adapter.model,
        office: nodeSpec.office,
        ownerPeerId: nodeSpec.ownerPeerId,
        work: nodeSpec.work || `PeerNode ${runtime} runtime node`,
        skills: nodeSpec.skills || [runtime, adapterName],
        tools: nodeSpec.tools || ['peernode_directory', 'peernode_send', 'peernode_reply'],
        topics: nodeSpec.topics || [runtime],
        invite: nodeSpec.invite || config.invite || process.env.PEERNODE_INVITE,
        contacts: nodeSpec.contacts || config.contacts || [],
      }).catch(async error => {
        // join may already have granted this session a lease before a later step failed.
        await presence.stop()
        throw error
      })
      if (!closed) presence.start(registration)
    }
    if (client) {
      // Advance cursor to current latest seq unless explicitly instructed to replay history
      if (!closed && nodeSpec.replayExisting !== true && lastSeq === 0) {
        try {
          const initial = await client.call({ op: 'inbox', limit: 20 })
          const msgs = initial?.messages || []
          if (msgs.length > 0) {
            lastSeq = Math.max(...msgs.map(m => Number(m.seq || 0)))
          }
        } catch {
          if (restored) throw Error('Cannot establish signed worker mailbox cursor')
        }
      }
    }

    if (!closed && !restored && reportUrl && nodeSpec.registerOnPlaza !== false) {
      plazaRegistration = await registerOnReportService({
        reportUrl,
        reportToken,
        slug,
        peerId: identity.id,
        name,
        runtime,
        role: nodeSpec.role || nodeSpec.work,
        fetchImpl,
      })
    }

    if (closed) {
      await presence?.stop()
      await adapter.close?.()
      throw new Error('Runtime daemon is closed')
    }
    if (restored) presence.start()
    const managed = {
      slug,
      name,
      runtime,
      adapterName,
      model: adapter.model || model || null,
      peerId: identity.id,
      identityFile,
      identity,
      adapter,
      executor,
      sessionStore,
      client,
      registration,
      plazaRegistration,
      lastSeq,
      requestedAdapter,
      isHybrid,
      localLimiter,
      nodeSemaphore: createSemaphore(Math.max(1, Number(nodeSpec.maxNodeConcurrency || defaultNodeConcurrency)), {
        maxQueue: nodeSpec.maxQueue !== undefined ? Math.max(0, Number(nodeSpec.maxQueue)) : maxQueue,
      }),
      inFlightIds: new Set(),
      activeTurns: 0,
      completedTurns: 0,
      failedTurns: 0,
      lastTurn: null,
      recentTurns: [],
      presence,
      get online() { return presence?.snapshot().state === 'online' },
      activatedAt: Date.now(),
    }

    nodes.set(slug, managed)
    logger('node_activated', { slug, peerId: managed.peerId, runtime, adapter: adapterName, model: managed.model })
    return managed
  }

  async function processEnvelopeForNode(managed, rawMessage) {
    const msgId = rawMessage.id
    if (!msgId || managed.inFlightIds.has(msgId)) return null
    if (managed.sessionStore.hasProcessed(msgId)) return null
    managed.inFlightIds.add(msgId)
    managed.activeTurns += 1

    const turnStart = Date.now()
    try {
      if (managed.presence?.mode === 'signed-worker') {
        // Do not let a forwarded envelope redirect replies or acknowledgements.
        if (rawMessage.mode !== 'private' || !rawMessage.from || rawMessage.from === managed.peerId ||
            !Array.isArray(rawMessage.to) || rawMessage.to.length !== 1 || rawMessage.to[0] !== managed.peerId ||
            (rawMessage.replyTo && rawMessage.replyTo !== rawMessage.from)) return null
        if (!managed.presence.canReceive()) return null
        if (rawMessage.text === undefined) await managed.presence.verify()
      }
      let text = rawMessage.text
      if (text === undefined && rawMessage.mode !== 'public' && managed.client) {
        text = await managed.client.read(rawMessage)
      }
      const envelope = {
        ...rawMessage,
        text: String(text || ''),
        senderPeerId: rawMessage.from || rawMessage.senderPeerId,
      }

      if (isLoopOrReceiptMessage(envelope, managed.peerId)) {
        return { skipped: true, reason: 'loop_or_receipt', messageId: msgId }
      }

      const session = resolveSession(envelope, managed.sessionStore, {
        botId: managed.peerId,
        runtime: managed.runtime,
      })

      const outcome = await runTurn(session, envelope, {
        client: managed.client,
        executor: managed.executor,
        store: managed.sessionStore,
      })

      if (outcome.skipped || (outcome.duplicate && managed.presence?.mode === 'signed-worker')) {
        return outcome
      }

      let replySent = null
      let receiptSent = null
      if (managed.client && envelope.from && envelope.from !== managed.peerId) {
        const replyText = String(outcome.reply || outcome.summary || '').trim()
        if (replyText) {
          const sameChannel = (envelope.channel || 'plaza') === (envelope.channel || 'plaza')
          const canThread = sameChannel && (
            envelope.mode === 'public' ||
            envelope.from === envelope.from ||
            (envelope.to || []).includes(envelope.from)
          )
          try { await managed.client.call({ op: 'meet', target: envelope.from }) } catch {}
          replySent = await managed.client.send({
            mode: 'private',
            channel: envelope.channel || 'plaza',
            to: [envelope.from],
            ...(canThread && envelope.id ? { parentId: envelope.id } : {}),
            text: replyText,
            requestId: `rd-reply-${managed.slug}-${envelope.id}`.slice(0, 100),
          })
        }
        receiptSent = await emitReceipt(managed.client, envelope, outcome, {
          responsibleNode: managed.peerId,
          channel: envelope.channel || 'plaza',
        })
      }

      const turnEnd = Date.now()
      const timing = {
        messageId: msgId,
        seq: rawMessage.seq ?? null,
        from: envelope.from || null,
        startedAt: turnStart,
        finishedAt: turnEnd,
        durationMs: turnEnd - turnStart,
        replySeq: replySent?.message?.seq ?? null,
        receiptSeq: receiptSent?.message?.seq ?? null,
        replyPreview: String(outcome.reply || '').slice(0, 160),
        status: outcome.status,
      }
      managed.completedTurns += 1
      managed.lastTurn = timing
      managed.recentTurns.push(timing)
      if (managed.recentTurns.length > 20) managed.recentTurns.shift()
      logger('turn_completed', { slug: managed.slug, ...timing })
      return { outcome, replySent, receiptSent, timing }
    } catch (err) {
      managed.failedTurns += 1
      logger('turn_failed', { slug: managed.slug, messageId: msgId, error: err.message })
      return { ok: false, error: err.message, messageId: msgId }
    } finally {
      managed.activeTurns = Math.max(0, managed.activeTurns - 1)
      managed.inFlightIds.delete(msgId)
    }
  }

  /**
   * Polls all active nodes' 3889 inboxes concurrently and dispatches incoming envelopes
   * in parallel via the shared semaphore pool (non-blocking across nodes).
   */
  async function pollOnce() {
    if (closed) return []
    const dispatched = []
    await Promise.all([...nodes.values()].map(async managed => {
      if (!managed.client) return
      if (managed.presence?.mode === 'signed-worker' && !managed.presence.canReceive()) return
      try {
        const res = await managed.client.call({ op: 'inbox', after: managed.lastSeq, limit: 50 })
        const messages = res?.messages || []
        for (const msg of messages) {
          if (typeof msg.seq === 'number' && msg.seq > managed.lastSeq) {
            managed.lastSeq = msg.seq
          }
          if (msg.from === managed.peerId) continue
          if (managed.inFlightIds.has(msg.id) || managed.sessionStore.hasProcessed(msg.id)) continue
          // Fire concurrently through the semaphore pool without blocking other nodes
          const p = managed.nodeSemaphore.run(() => semaphore.run(() => processEnvelopeForNode(managed, msg)))
            .catch(err => {
              managed.failedTurns += 1
              logger('turn_rejected', { slug: managed.slug, messageId: msg.id, error: err.message })
              return { ok: false, error: err.message, messageId: msg.id }
            })
          dispatched.push(p)
        }
      } catch (err) {
        logger('poll_error', { slug: managed.slug, error: err.message })
      }
    }))
    return Promise.all(dispatched)
  }

  /**
   * Dispatches parallel local turns across specified nodes (used by POST /dispatch & tests).
   */
  async function dispatchParallel(tasks = []) {
    const batchStart = Date.now()
    const results = await Promise.all(tasks.map(task => {
      const target = nodes.get(task.slug)
      if (!target) return Promise.reject(new Error(`Unknown active node "${task.slug}"`))
      return target.nodeSemaphore.run(() => semaphore.run(async () => {
      const managed = nodes.get(task.slug)
      if (!managed) throw new Error(`Unknown active node "${task.slug}"`)
      const envelope = {
        id: task.id || `local_${crypto.randomUUID()}`,
        from: task.from || 'local-dispatcher',
        senderPeerId: task.from || 'local-dispatcher',
        to: [managed.peerId],
        text: String(task.prompt || task.text || ''),
        channel: 'plaza',
        mode: 'private',
      }
      const turnStart = Date.now()
      managed.activeTurns += 1
      try {
        const session = resolveSession(envelope, managed.sessionStore, {
          botId: managed.peerId,
          runtime: managed.runtime,
        })
        const outcome = await runTurn(session, envelope, {
          boardDispatch: true,
          client: managed.client,
          executor: managed.executor,
          store: managed.sessionStore,
        })
        const turnEnd = Date.now()
        const hybridReceipt = Array.isArray(outcome.artifacts)
          ? outcome.artifacts.find(a => a && a.schema === 'peernode.hybrid-qc-receipt/1') || null
          : null
        // L4 review fields (workflow-spec v0.1 §6): actual_model, TTFT, usage, status.
        const ttft = hybridReceipt ? (hybridReceipt.ttftMs ?? null) : null
        const record = {
          slug: managed.slug,
          peerId: managed.peerId,
          runtime: managed.runtime,
          model: managed.model,
          status: outcome.status,
          actual_model: hybridReceipt ? (hybridReceipt.actual_model ?? null) : (managed.model ?? null),
          actualModel: hybridReceipt ? (hybridReceipt.actual_model ?? null) : (managed.model ?? null),
          executionPath: hybridReceipt?.executionPath ?? null,
          fallbackReason: hybridReceipt?.fallbackReason ?? null,
          ttftMs: ttft,
          TTFT: ttft,
          ttftSource: hybridReceipt?.ttftSource ?? null,
          usage: hybridReceipt ? (hybridReceipt.usageTotal ?? null) : (outcome.metrics?.usage ?? null),
          ...(hybridReceipt ? { usageBreakdown: hybridReceipt.usage, qcVerdict: hybridReceipt.qcVerdict ?? null, qcScore: hybridReceipt.qcScore ?? null, qcPass: hybridReceipt.qcPass ?? null } : {}),
          reply: outcome.reply,
          startedAt: turnStart,
          finishedAt: turnEnd,
          durationMs: turnEnd - turnStart,
          ...(Array.isArray(outcome.artifacts) && outcome.artifacts.length ? { artifacts: outcome.artifacts } : {}),
          ...(outcome.metrics ? { metrics: outcome.metrics } : {}),
        }
        managed.completedTurns += 1
        managed.lastTurn = record
        return record
      } finally {
        managed.activeTurns = Math.max(0, managed.activeTurns - 1)
      }
      }))
    }))
    const batchEnd = Date.now()
    return {
      ok: true,
      wallClockMs: batchEnd - batchStart,
      sumDurationMs: results.reduce((acc, r) => acc + r.durationMs, 0),
      maxObservedConcurrency: semaphore.maxObserved,
      statusEnum: DISPATCH_STATUS_ENUM,
      results,
    }
  }

  function snapshotNodes() {
    return [...nodes.values()].map(m => {
      const presence = m.presence?.snapshot() ?? null
      return {
        slug: m.slug,
        name: m.name,
        peerId: m.peerId,
        runtime: m.runtime,
        adapter: m.adapterName,
        model: m.model,
        online: presence?.state === 'online',
        presence,
        lastSeq: m.lastSeq,
        activeTurns: m.activeTurns,
        completedTurns: m.completedTurns,
        failedTurns: m.failedTurns,
        lastTurn: m.lastTurn,
        activatedAt: m.activatedAt,
        concurrency: { limit: m.nodeSemaphore.limit, active: m.nodeSemaphore.active, queued: m.nodeSemaphore.queued, maxObserved: m.nodeSemaphore.maxObserved, rejected: m.nodeSemaphore.rejected },
        ...(m.isHybrid ? {
          hybrid: true,
          requestedAdapter: m.requestedAdapter,
          localBackend: m.adapter.localBackend || null,
          localBaseUrl: m.adapter.localBaseUrl || null,
          circuit: m.adapter.circuitSnapshot?.() || null,
          hybridStats: m.adapter.getStats?.() || null,
        } : {}),
      }
    })
  }

  function aggregateHybridStats() {
    const hybridNodes = [...nodes.values()].filter(m => m.isHybrid && typeof m.adapter.getStats === 'function')
    const total = {
      localAttempts: 0, localSuccess: 0, localTimeouts: 0, localErrors: 0, localHealthFailures: 0, circuitSkips: 0,
      qcAttempts: 0, qcPass: 0, qcFail: 0, qcErrors: 0, cloudFallbacks: 0,
      cloudFallbacksByReason: {},
      localTokens: { prompt: 0, completion: 0, total: 0 },
      cloudTokens: { prompt: 0, completion: 0, total: 0 },
    }
    let localLat = 0, localLatN = 0, qcLat = 0, qcLatN = 0
    const perNode = {}
    for (const m of hybridNodes) {
      const st = m.adapter.getStats()
      perNode[m.slug] = st
      for (const k of ['localAttempts', 'localSuccess', 'localTimeouts', 'localErrors', 'localHealthFailures', 'circuitSkips', 'qcAttempts', 'qcPass', 'qcFail', 'qcErrors', 'cloudFallbacks']) total[k] += st[k] || 0
      for (const [k, v] of Object.entries(st.cloudFallbacksByReason || {})) total.cloudFallbacksByReason[k] = (total.cloudFallbacksByReason[k] || 0) + v
      for (const side of ['localTokens', 'cloudTokens']) for (const k of ['prompt', 'completion', 'total']) total[side][k] += st[side]?.[k] || 0
      if (st.localLatencyCount) { localLat += st.localLatencyTotalMs; localLatN += st.localLatencyCount }
      if (st.qcLatencyCount) { qcLat += st.qcLatencyTotalMs; qcLatN += st.qcLatencyCount }
    }
    total.avgLocalLatencyMs = localLatN ? Math.round(localLat / localLatN) : null
    total.avgQcLatencyMs = qcLatN ? Math.round(qcLat / qcLatN) : null
    return { hybridNodeCount: hybridNodes.length, total, perNode }
  }

  async function hybridHealthSnapshot({ probe = true } = {}) {
    const out = []
    await Promise.all([...nodes.values()].filter(m => m.isHybrid).map(async m => {
      let health = null
      if (probe && typeof m.adapter.healthCheck === 'function') {
        try { health = await m.adapter.healthCheck() } catch (err) { health = { ok: false, error: err.message } }
      }
      out.push({
        slug: m.slug,
        localBackend: m.adapter.localBackend || null,
        localBaseUrl: m.adapter.localBaseUrl || null,
        health,
        circuit: m.adapter.circuitSnapshot?.() || null,
        concurrency: { limit: m.nodeSemaphore.limit, active: m.nodeSemaphore.active, queued: m.nodeSemaphore.queued, maxObserved: m.nodeSemaphore.maxObserved },
      })
    }))
    return out.sort((a, b) => a.slug.localeCompare(b.slug))
  }

  function concurrencySnapshot() {
    return {
      global: { limit: maxConcurrency, active: semaphore.active, queued: semaphore.queued, maxObserved: semaphore.maxObserved, rejected: semaphore.rejected, maxQueue: Number.isFinite(maxQueue) ? maxQueue : null },
      perNode: Object.fromEntries([...nodes.values()].map(m => [m.slug, { limit: m.nodeSemaphore.limit, active: m.nodeSemaphore.active, queued: m.nodeSemaphore.queued, maxObserved: m.nodeSemaphore.maxObserved, rejected: m.nodeSemaphore.rejected }])),
    }
  }

  async function startHttpServer() {
    if (config.http === false) return null
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${host}`)
      const json = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(body))
      }
      try {
        if (req.method === 'GET' && url.pathname === '/health') {
          const tracked = [...nodes.values()].filter(m => m.presence)
          const online = tracked.filter(m => m.online).length
          return json(200, {
            ok: true,
            service: 'peernode-runtime-daemon',
            uptimeMs: Date.now() - startedAt,
            relayUrl,
            nodeCount: nodes.size,
            relayPresence: { tracked: tracked.length, online, unhealthy: tracked.length - online },
            activeTurns: semaphore.active,
            maxConcurrency,
            maxObservedConcurrency: semaphore.maxObserved,
            adapters: registry.list(),
            port: server?.address()?.port ?? null,
            role: (server?.address()?.port ?? null) === DEFAULT_DAEMON_PORT ? 'production' : 'canary',
            concurrency: concurrencySnapshot(),
            hybridNodes: await hybridHealthSnapshot({ probe: url.searchParams.get('probe') !== '0' }),
            hybridStats: aggregateHybridStats().total,
          })
        }
        if (req.method === 'GET' && url.pathname === '/metrics') {
          const agg = aggregateHybridStats()
          return json(200, {
            ok: true,
            service: 'peernode-runtime-daemon',
            uptimeMs: Date.now() - startedAt,
            port: server?.address()?.port ?? null,
            concurrency: concurrencySnapshot(),
            hybrid: agg,
            nodes: [...nodes.values()].map(m => ({ slug: m.slug, adapter: m.adapterName, completedTurns: m.completedTurns, failedTurns: m.failedTurns, activeTurns: m.activeTurns })),
          })
        }
        if (req.method === 'GET' && url.pathname === '/nodes') {
          return json(200, { ok: true, nodes: snapshotNodes() })
        }
        if (req.method === 'POST' && url.pathname === '/nodes') {
          const body = await readJsonBody(req)
          const specs = Array.isArray(body.nodes) ? body.nodes : [body]
          const activated = await Promise.all(specs.map(s => activateNode(s)))
          return json(201, {
            ok: true,
            activated: activated.map(m => ({
              slug: m.slug,
              peerId: m.peerId,
              name: m.name,
              runtime: m.runtime,
              adapter: m.adapterName,
              model: m.model,
            })),
          })
        }
        if (req.method === 'POST' && url.pathname === '/dispatch') {
          const body = await readJsonBody(req)
          const tasks = Array.isArray(body.tasks)
            ? body.tasks
            : (Array.isArray(body.targets) ? body.targets : [...nodes.keys()]).map(slug => ({
                slug,
                prompt: body.prompt,
              }))
          const result = await dispatchParallel(tasks)
          return json(200, result)
        }
        json(404, { ok: false, error: 'Not found' })
      } catch (err) {
        json(400, { ok: false, error: err.message })
      }
    })
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen)
      server.listen(port, host, () => resolveListen())
    })
    return server
  }

  function close() {
    if (closing) return closing
    closed = true
    if (pollTimer) clearInterval(pollTimer)
    closing = Promise.all([
      Promise.allSettled([...activating.values()]),
      ...[...nodes.values()].map(async m => {
        await m.presence?.stop()
        try { await m.adapter.close?.() } catch {}
      }),
      server?.listening ? new Promise(r => server.close(r)) : null,
    ]).then(() => {})
    return closing
  }

  try {
    const initialSpecs = Array.isArray(config.nodes) ? config.nodes : []
    // An optional entry with a malformed, duplicate slug must not reserve the
    // activation slot of an ordinary runtime.
    const ordered = [...initialSpecs.filter(spec => !signedWorkerSpec(spec)), ...initialSpecs.filter(signedWorkerSpec)]
    await Promise.all(ordered.map(async spec => {
      try { await activateNode(spec) } catch (error) {
        if (!signedWorkerSpec(spec)) throw error
        // A stale optional VM binding must not roll back unrelated runtimes.
        logger('signed_worker_rejected', {slug:'paymentgo-grokbuild'})
      }
    }))
    await startHttpServer()
  } catch (error) {
    await close()
    throw error
  }

  if (config.autoPoll !== false) {
    let polling = false
    pollTimer = setInterval(async () => {
      if (polling || closed) return
      polling = true
      try { await pollOnce() } finally { polling = false }
    }, pollIntervalMs)
    pollTimer.unref?.()
  }

  return {
    registry,
    nodes,
    activateNode,
    pollOnce,
    processEnvelopeForNode,
    dispatchParallel,
    snapshotNodes,
    get port() { return server?.address()?.port ?? null },
    get url() { return server ? `http://${host}:${server.address().port}` : null },
    close,
  }
}

export function parseSpawnSpecs(spawnArg) {
  if (!spawnArg) return []
  return String(spawnArg)
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .map(item => {
      const [slug, adapter = 'gemini', model] = item.split(':').map(x => x.trim())
      return {
        slug,
        name: slug,
        adapter,
        runtime: adapter,
        ...(model ? { model } : {}),
      }
    })
}

export async function main(argv = process.argv.slice(2)) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) args[key] = true
      else { args[key] = next; i++ }
    }
  }

  let fileConfig = {}
  if (args.config) {
    fileConfig = JSON.parse(await readFile(resolve(args.config), 'utf8'))
  }

  const cliNodes = parseSpawnSpecs(args.spawn)
  const mergedNodes = [...(fileConfig.nodes || []), ...cliNodes]
  if (mergedNodes.length === 0) {
    mergedNodes.push(
      { slug: 'gemini-alpha', name: 'Gemini · Alpha', adapter: 'gemini', runtime: 'gemini', model: DEFAULT_GEMINI_MODEL },
      { slug: 'freehand-gemini', name: 'Freehand · Gemini', adapter: 'freehand', runtime: 'freehand', mode: 'gateway', model: DEFAULT_GEMINI_MODEL },
      { slug: 'dsh-gemini', name: 'DSH · Gemini', adapter: 'dsh', runtime: 'dsh', mode: 'gateway', model: DEFAULT_GEMINI_MODEL },
    )
  }

  const daemon = await createRuntimeDaemon({
    ...fileConfig,
    nodes: mergedNodes,
    relayUrl: args.relayUrl || fileConfig.relayUrl || DEFAULT_RELAY_URL,
    reportUrl: args.reportUrl !== undefined ? args.reportUrl : (fileConfig.reportUrl || DEFAULT_REPORT_URL),
    identitiesDir: args.identitiesDir || fileConfig.identitiesDir,
    port: args.port !== undefined ? Number(args.port) : (fileConfig.port ?? DEFAULT_DAEMON_PORT),
    maxConcurrency: args.concurrency ? Number(args.concurrency) : (fileConfig.maxConcurrency || 8),
    pollIntervalMs: args.pollMs ? Number(args.pollMs) : (fileConfig.pollIntervalMs || 1500),
    logger: (event, data) => console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data })),
  })

  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    event: 'daemon_ready',
    url: daemon.url,
    nodes: daemon.snapshotNodes().map(n => ({ slug: n.slug, peerId: n.peerId, runtime: n.runtime, model: n.model })),
  }))

  const shutdown = async () => {
    await daemon.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  return daemon
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error('[runtime-daemon] fatal:', err.message)
    process.exit(1)
  })
}
