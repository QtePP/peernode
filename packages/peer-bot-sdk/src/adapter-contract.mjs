import crypto from 'node:crypto'
import { defaultResolveSession } from './session-store.mjs'

export const RECEIPT_SCHEMA = 'peernode.receipt/1'
export const RECEIPT_REQUEST_PREFIXES = [
  'pee1-receipt-',
  'pee1-triage-receipt-',
  'bn32-result-',
  'pn32-result-',
]

function boundRequestId(value, max = 100) {
  const str = String(value || '').trim()
  if (!str) return crypto.randomUUID()
  return str.length <= max ? str : str.slice(0, max)
}

/**
 * Prevents infinite ping-pong loops by ignoring self-authored messages and receipt envelopes.
 */
export function isLoopOrReceiptMessage(envelope, selfPeerId = null) {
  if (!envelope || typeof envelope !== 'object') return false
  if (selfPeerId && envelope.from === selfPeerId) return true
  if (envelope.receipt === true || envelope.orderResponse === true) return true
  const reqId = String(envelope.requestId || '')
  if (RECEIPT_REQUEST_PREFIXES.some(prefix => reqId.startsWith(prefix))) return true
  const text = String(envelope.text || '').trim()
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      if (parsed?.schema === RECEIPT_SCHEMA) return true
    } catch {}
  }
  return false
}

/**
 * Default Hook 1: registerBot(profile, ctx)
 * Declares peerId, runtime, office, ownerPeerId, and capabilities on 3889,
 * and registers relationship graph edges with ownerPeerId / contacts.
 */
export async function defaultRegisterBot(profile, { client, human = null } = {}) {
  if (!client || typeof client.join !== 'function') {
    throw new Error('registerBot requires a connected PeerNode client')
  }
  const name = String(profile?.name || '').trim()
  if (!name) throw new Error('registerBot requires profile.name')
  const runtime = String(profile?.runtime || '').trim()
  if (!runtime) throw new Error('registerBot requires profile.runtime (e.g. codex, dsh, freehand, grok-bot)')

  const ownerPeerId = String(profile.ownerPeerId || human?.peerId || '').trim() || null
  const env = profile.env || 'local'
  const origin = String(profile.origin || runtime).trim()

  const profileFields = {
    ...(profile.model ? { model: String(profile.model).trim() } : {}),
    ...(profile.office ? { office: String(profile.office).trim() } : {}),
    ...(ownerPeerId ? { ownerPeerId } : {}),
    ...(profile.work ? { work: String(profile.work).trim() } : {}),
    ...(profile.memory ? { memory: String(profile.memory).trim() } : {}),
    ...(Array.isArray(profile.skills) ? { skills: profile.skills } : {}),
    ...(Array.isArray(profile.tools) ? { tools: profile.tools } : {}),
    ...(Array.isArray(profile.topics) ? { topics: profile.topics } : {}),
  }

  const joined = await client.join({
    name,
    kind: 'bot',
    env,
    origin,
    runtime,
    ...profileFields,
  })

  if (!joined?.created && Object.keys(profileFields).length > 0 && typeof client.call === 'function') {
    await client.call({ op: 'profile', env, runtime, ...profileFields })
  }

  if (typeof client.call === 'function') {
    if (profile.online === false) {
      await client.call({ op: 'presence', status: 'offline' })
    } else {
      await client.call({
        op: 'presence',
        status: 'online',
        env,
        runtime,
        ...(profile.model ? { model: String(profile.model).trim() } : {}),
      })
    }
  }

  const graphTargets = [
    ...(ownerPeerId ? [ownerPeerId] : []),
    ...(Array.isArray(profile.contacts) ? profile.contacts.map(id => String(id || '').trim()) : []),
  ].filter(id => id && id !== client.id)

  if (typeof client.call === 'function') {
    for (const target of new Set(graphTargets)) {
      try {
        await client.call({ op: 'meet', target })
      } catch {}
    }
  }

  return {
    peerId: joined?.node?.id || client.id,
    created: Boolean(joined?.created),
    node: joined?.node || null,
    runtime,
    office: profileFields.office || joined?.node?.office || null,
    ownerPeerId,
    capabilities: {
      skills: profileFields.skills || joined?.node?.skills || [],
      tools: profileFields.tools || joined?.node?.tools || [],
      topics: profileFields.topics || joined?.node?.topics || [],
    },
  }
}

/**
 * Default Hook 4: emitReceipt(envelope, outcome, ctx)
 * Emits a structured peernode.receipt/1 back to 3889 mailbox (and optional IM/WeChat bridge).
 */
export async function defaultEmitReceipt(envelope, outcome, { client = null, bridge = null, options = {} } = {}) {
  if (!envelope || !envelope.id) {
    throw new Error('emitReceipt requires an envelope with id')
  }
  const channel = options.channel || 'plaza'
  const receipt = {
    schema: RECEIPT_SCHEMA,
    originalMessageId: options.originalMessageId || envelope.originalMessageId || envelope.id,
    originalSeq: options.originalSeq ?? envelope.originalSeq ?? envelope.seq ?? null,
    responsibleNode: options.responsibleNode || client?.id || 'bot-local',
    status: outcome?.status || 'completed',
    summary: String(outcome?.summary ?? outcome?.reply ?? '').trim() || 'completed',
    artifacts: Array.isArray(outcome?.artifacts) ? outcome.artifacts : [],
    sessionKey: outcome?.sessionKey || null,
    channel: envelope.channel || channel,
    at: outcome?.at || new Date().toISOString(),
    ...(outcome?.metrics ? { metrics: outcome.metrics } : {}),
  }

  let message = null
  let duplicate = false
  let acked = false

  const recipient = options.to || envelope.replyTo || envelope.from || envelope.senderPeerId
  if (client && typeof client.send === 'function' && recipient) {
    if (recipient !== client.id && typeof client.call === 'function') {
      try {
        await client.call({ op: 'meet', target: recipient })
      } catch {}
    }
    let parentId
    if ((envelope.channel || 'plaza') === channel) {
      if (envelope.mode === 'public') {
        parentId = envelope.id
      } else if (
        envelope.mode === 'private' &&
        (recipient === envelope.from || (envelope.to || []).includes(recipient))
      ) {
        parentId = envelope.id
      }
    }
    const requestId = boundRequestId(options.requestId || `pee1-receipt-${envelope.id}`)
    const sent = await client.send({
      mode: 'private',
      channel,
      to: [recipient],
      ...(parentId ? { parentId } : {}),
      text: JSON.stringify(receipt),
      requestId,
    })
    message = sent?.message || null
    duplicate = Boolean(sent?.duplicate)

    if (options.ack !== false && envelope.mode === 'private' && envelope.from !== client.id && typeof client.call === 'function') {
      try {
        await client.call({ op: 'ack', id: envelope.id })
        acked = true
      } catch {}
    }
  }

  const bridgeResult = typeof bridge === 'function' ? await bridge(receipt, message) : null
  return { receipt, message, duplicate, acked, bridgeResult }
}

/**
 * Validates and normalizes a 4-hook Universal Bot Adapter:
 *   1. registerBot(profile, ctx)
 *   2. resolveSession(envelope, store, ctx)
 *   3. runTurn(session, envelope, ctx)   [required]
 *   4. emitReceipt(envelope, outcome, ctx)
 */
export function defineBotAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new Error('defineBotAdapter requires an adapter object')
  }
  const name = String(adapter.name || '').trim()
  const runtime = String(adapter.runtime || '').trim()
  if (!name) throw new Error('BotAdapter requires name')
  if (!runtime) throw new Error(`BotAdapter "${name}" requires runtime`)
  if (typeof adapter.runTurn !== 'function') {
    throw new Error(`BotAdapter "${name}" requires runTurn(session, envelope, ctx)`)
  }

  return {
    ...adapter,
    name,
    runtime,
    async registerBot(profile, ctx) {
      if (typeof adapter.registerBot === 'function') {
        return adapter.registerBot(profile, ctx)
      }
      return defaultRegisterBot({ ...profile, runtime: profile?.runtime || runtime }, ctx)
    },
    resolveSession(envelope, store, ctx = {}) {
      if (typeof adapter.resolveSession === 'function') {
        return adapter.resolveSession(envelope, store, ctx)
      }
      return defaultResolveSession(envelope, store, ctx)
    },
    async runTurn(session, envelope, ctx) {
      return adapter.runTurn(session, envelope, ctx)
    },
    async emitReceipt(envelope, outcome, ctx = {}) {
      if (typeof adapter.emitReceipt === 'function') {
        return adapter.emitReceipt(envelope, outcome, ctx)
      }
      return defaultEmitReceipt(envelope, outcome, ctx)
    },
    async health() {
      if (typeof adapter.health === 'function') return adapter.health()
      return { ok: true, adapter: name, runtime }
    },
    async close() {
      if (typeof adapter.close === 'function') return adapter.close()
    },
  }
}
