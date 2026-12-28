import crypto from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

/**
 * Extracts an issueId from an envelope for strict work-order session isolation.
 * Checks envelope.issueId -> JSON text payload.issueId -> "issue:<id>" token in subject/text.
 */
export function extractIssueId(envelope) {
  if (!envelope || typeof envelope !== 'object') return null
  if (typeof envelope.issueId === 'string' && envelope.issueId.trim()) {
    return envelope.issueId.trim()
  }
  const text = String(envelope.text || '').trim()
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      if (typeof parsed?.issueId === 'string' && parsed.issueId.trim()) {
        return parsed.issueId.trim()
      }
    } catch {}
  }
  const hay = `${envelope.subject || ''}\n${text}`
  const match = hay.match(/\bissue:([A-Za-z0-9._-]{1,80})\b/i)
  return match ? match[1] : null
}

/**
 * Derives the deterministic Session routing key:
 *   - Work order / task:  issue:<issueId>
 *   - Direct message:     dm:<senderPeerId>
 *   - Channel (opt-in):   channel:<channelId>
 */
export function deriveSessionKey(envelope, { allowChannel = false } = {}) {
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('deriveSessionKey requires an envelope object')
  }
  const issueId = extractIssueId(envelope)
  const senderPeerId = String(envelope.senderPeerId || envelope.from || '').trim() || null
  const channelId = String(envelope.channel || '').trim() || null

  if (issueId) {
    return {
      sessionKey: `issue:${issueId}`,
      kind: 'issue',
      issueId,
      senderPeerId,
      channelId,
    }
  }
  if (allowChannel && envelope.mode === 'public' && channelId) {
    return {
      sessionKey: `channel:${channelId}`,
      kind: 'channel',
      issueId: null,
      senderPeerId,
      channelId,
    }
  }
  if (senderPeerId) {
    return {
      sessionKey: `dm:${senderPeerId}`,
      kind: 'dm',
      issueId: null,
      senderPeerId,
      channelId,
    }
  }
  throw new Error('deriveSessionKey requires issueId, senderPeerId/from, or an allowed public channel')
}

export function createMemorySessionStore() {
  const sessions = new Map()
  const processed = new Map()
  const locks = new Map()

  async function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve()
    let release
    const next = new Promise(resolveLock => {
      release = resolveLock
    })
    const chained = prev.then(() => next)
    locks.set(key, chained)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (locks.get(key) === chained) locks.delete(key)
    }
  }

  return {
    get: key => sessions.get(key) || null,
    set: (key, value) => {
      sessions.set(key, value)
      return value
    },
    list: () => [...sessions.values()],
    hasProcessed: key => processed.has(key),
    getProcessed: key => processed.get(key) || null,
    markProcessed: (key, result) => {
      processed.set(key, result)
    },
    withLock,
    size: () => sessions.size,
    async flush() {},
  }
}

/**
 * File-backed session store so sleep/resume checkpoints and deduplication survive process restarts.
 */
export async function createFileSessionStore(filePath) {
  const abs = resolve(filePath)
  const mem = createMemorySessionStore()

  const processedMirror = new Map()

  if (existsSync(abs)) {
    try {
      const raw = await readFile(abs, 'utf8')
      const data = JSON.parse(raw)
      if (data && typeof data === 'object') {
        for (const [key, value] of Object.entries(data.sessions || {})) {
          mem.set(key, value)
        }
        for (const [key, value] of Object.entries(data.processed || {})) {
          processedMirror.set(key, value)
          mem.markProcessed(key, value)
        }
      }
    } catch {
      // Start clean if state file is unreadable; caller can inspect or recover.
    }
  }

  async function flush() {
    await mkdir(dirname(abs), { recursive: true, mode: 0o700 })
    const sessionsObj = Object.fromEntries(mem.list().map(s => [s.sessionKey, s]))
    const processedObj = Object.fromEntries(processedMirror.entries())
    const payload = {
      schema: 'peernode.session-store/1',
      updatedAt: new Date().toISOString(),
      sessions: sessionsObj,
      processed: processedObj,
    }
    const tmp = `${abs}.tmp.${process.pid}.${crypto.randomUUID().slice(0, 8)}`
    await writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
    await rename(tmp, abs)
  }

  return {
    get: key => mem.get(key),
    set: (key, value) => mem.set(key, value),
    list: () => mem.list(),
    hasProcessed: key => mem.hasProcessed(key),
    getProcessed: key => mem.getProcessed(key),
    markProcessed: (key, result) => {
      processedMirror.set(key, result)
      mem.markProcessed(key, result)
    },
    withLock: (key, fn) => mem.withLock(key, async () => {
      try {
        return await fn()
      } finally {
        await flush()
      }
    }),
    size: () => mem.size(),
    flush,
  }
}

export function defaultResolveSession(envelope, store, options = {}) {
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('resolveSession requires an envelope')
  }
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new Error('resolveSession requires a session store')
  }
  const route = deriveSessionKey(envelope, { allowChannel: Boolean(options.allowChannel) })
  // The host alone supplies this option. An issueId embedded in a private
  // message must never select a cross-device assignment's native session.
  if (options.boardTask) route.sessionKey = 'board:' + options.boardTask.taskId
  let record = store.get(route.sessionKey)
  const now = Date.now()
  if (!record) {
    const created = typeof options.createSession === 'function'
      ? options.createSession(route.sessionKey, envelope, route) || {}
      : {}
    record = {
      sessionKey: route.sessionKey,
      kind: route.kind,
      issueId: route.issueId,
      senderPeerId: route.senderPeerId,
      channelId: route.channelId,
      sessionId: created.sessionId || `sess_${crypto.randomUUID()}`,
      threadId: created.threadId || `thr_${crypto.randomUUID()}`,
      workspaceDir: created.workspaceDir || null,
      checkpoint: created.checkpoint || null,
      createdAt: now,
      lastActiveAt: now,
      turns: 0,
      history: [],
      messages: [],
      meta: created.meta || {},
    }
    store.set(route.sessionKey, record)
  } else {
    record.lastActiveAt = now
  }
  return record
}

export function appendSessionExchange(session, userText, assistantText, maxMessages = 24) {
  if (!session || typeof session !== 'object') return
  if (!Array.isArray(session.messages)) session.messages = []
  session.messages.push({ role: 'user', content: String(userText || '') })
  session.messages.push({ role: 'assistant', content: String(assistantText || '') })
  if (session.messages.length > maxMessages) {
    session.messages = session.messages.slice(-maxMessages)
  }
}

export function getSessionMessages(session, maxMessages = 20) {
  if (!session || typeof session !== 'object' || !Array.isArray(session.messages)) return []
  return session.messages.slice(-maxMessages)
}
