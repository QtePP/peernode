// Local callers submit fixed, read-only PaymentGo queries. A dedicated VM key
// can only collect its sealed assignment and report the corresponding result.
import { randomUUID } from 'node:crypto'
import { seal, validateSealed, verifyIdentity, verifyRequest } from '../web/identity.js'

const route = '/v1/runtime/paymentgo'
const maxRequest = 16 * 1024
const skewMs = 60_000
const promptPattern = /^(?:看板|帮助|汇报进度|我的待办|读取演练|(?:查询需求|查询最近流水线) PG-[1-9]\d{0,8})$/u
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const stages = new Set(['discover', 'design', 'build', 'verify', 'release'])
const states = new Set(['waiting', 'active', 'attention', 'done'])
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key))
const positive = value => Number.isSafeInteger(value) && value > 0
const line = (value, n) => typeof value === 'string' && value.length > 0 && value.length <= n &&
  value === value.trim() && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)

function validInput(doc) {
  if (!exact(doc, ['schema', 'synthetic', 'runtime', 'revision', 'updatedAt', 'items']) ||
      doc.schema !== 'peernode.paymentgo-input/1' || doc.synthetic !== true || doc.runtime !== 'paymentgo' ||
      !positive(doc.revision) || !positive(doc.updatedAt) || doc.updatedAt > 8640000000000000 ||
      !Array.isArray(doc.items) || doc.items.length > 51) return false
  const ids = new Set()
  for (const row of doc.items) {
    if (!exact(row, ['id', 'title', 'stage', 'health', 'next']) || !line(row.id, 12) ||
        !/^PG-[1-9]\d{0,8}$/.test(row.id) || ids.has(row.id) || !line(row.title, 160) ||
        !line(row.next, 320) || !stages.has(row.stage) || !states.has(row.health)) return false
    ids.add(row.id)
  }
  return Buffer.byteLength(JSON.stringify(doc)) < 65536
}

function validResult(body) {
  return exact(body, ['op', 'id', 'challenge', 'reply', 'node', 'platform', 'pid']) &&
    body.op === 'paymentgo.result' && line(body.id, 36) && uuid.test(body.id) &&
    line(body.challenge, 36) && uuid.test(body.challenge) &&
    typeof body.reply === 'string' && body.reply.length > 0 && body.reply.length <= 4096 &&
    line(body.node, 30) && /^v[1-9]\d{0,2}\.\d{1,5}\.\d{1,5}$/.test(body.node) &&
    body.platform === 'win32' && positive(body.pid) && body.pid <= 0xffffffff
}

function send(res, status, body) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
  })
  res.end(JSON.stringify(body ?? { ok: false, error: 'request_rejected' }))
}

async function readSigned(req) {
  let size = 0
  const chunks = []
  for await (const bytes of req.iterator({destroyOnReturn: false})) {
    size += bytes.length
    if (size > maxRequest) return null
    chunks.push(bytes)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function createPaymentGoWorker({ worker, serverId, readInput, expectedReply, clock = Date.now, leaseMs = 180000, onPoll }) {
  if (!exact(worker, ['id', 'signKey', 'boxKey']) || typeof serverId !== 'string' ||
      !/^.{1,256}\/paymentgo-worker\/v1$/.test(serverId) ||
      typeof readInput !== 'function' || typeof expectedReply !== 'function' ||
      typeof clock !== 'function' || !positive(leaseMs)) throw Error('Invalid PaymentGo worker configuration')
  const pinned = structuredClone(worker)
  const approved = verifyIdentity(pinned).catch(() => false)
  const nonces = new Map()
  const jobs = []
  let closed = false, lastPollAt = null, waiting = null, completed = 0, failed = 0, verifying = 0
  const online = now => !closed && lastPollAt !== null && now >= lastPollAt && now - lastPollAt < leaseMs

  function finish(job, result, error) {
    const index = jobs.indexOf(job)
    if (index < 0) return
    clearTimeout(job.timer)
    jobs.splice(index, 1)
    if (error) {
      failed++
      job.reject(Error(error))
    } else {
      completed++
      job.resolve(result)
    }
  }

  function expire(now) {
    for (const job of [...jobs]) if (job.deadline <= now) finish(job, null, 'PaymentGo worker timeout')
  }

  function deliver() {
    if (closed || !waiting) return
    expire(clock())
    const job = jobs[0]
    if (!job?.sealed || job.sent || waiting.res.destroyed) return
    job.sent = true
    waiting.end(200, {ok: true, sealed: job.sealed})
  }

  function poll(res) {
    if (waiting) return send(res, 409)
    lastPollAt = clock()
    // Invoked only after proof of possession, audience, nonce and command checks.
    // The optional observer never receives or controls a task.
    if (onPoll) Promise.resolve().then(() => onPoll(lastPollAt)).catch(() => {})
    return new Promise(resolve => {
      function end(status, body) {
        if (waiting?.end !== end) return
        clearTimeout(timer)
        res.off('close', cancel)
        waiting = null
        if (status) send(res, status, body)
        resolve()
      }
      function cancel() { end(0) }
      const timer = setTimeout(() => end(200, { ok: true, sealed: null }), 8000)
      waiting = { res, end }
      res.once('close', cancel)
      deliver()
    })
  }

  function receive(res, body) {
    if (!validResult(body)) return send(res, 400)
    const job = jobs[0]
    if (!job?.sent || job.id !== body.id || job.challenge !== body.challenge) return send(res, 409)
    const { id, challenge, reply, node, platform, pid } = body
    if (reply !== job.expected) {
      finish(job, null, 'PaymentGo worker result mismatch')
      send(res, 422)
    } else {
      finish(job, { id, challenge, reply, node, platform, pid, revision: job.revision, workerId: pinned.id })
      send(res, 200, { ok: true })
    }
    deliver()
  }

  async function serve(req, res) {
    if (req.url !== route) return send(res, 404)
    if (req.method !== 'POST') return send(res, 405)
    if (closed) return send(res, 503)
    if (req.headers['content-type'] !== 'application/jose' || req.headers['content-encoding']) return send(res, 415)
    if (Number(req.headers['content-length']) > maxRequest) return send(res, 413)
    if (verifying >= 8) return send(res, 429)
    let request
    verifying++
    try {
      const compact = await readSigned(req)
      if (compact === null) { req.resume(); return send(res, 413) }
      if (!await approved) return send(res, 403)
      request = await verifyRequest(compact, serverId, id => {
        if (id !== pinned.id) throw Error('Unapproved worker')
        return pinned
      }, clock())
    } catch {
      return send(res, 401)
    } finally {
      verifying--
    }
    if (res.destroyed || closed) return send(res, 503)
    const { at, nonce, from, body } = request
    const now = clock()
    if (from !== pinned.id || Math.abs(now - at) > skewMs) return send(res, 401)
    for (const [key, expiry] of nonces) if (expiry < now) nonces.delete(key)
    if (nonces.has(nonce)) return send(res, 409)
    if (nonces.size >= 2048) return send(res, 429)
    nonces.set(nonce, at + skewMs)
    expire(now)
    if (body.op === 'paymentgo.poll' && exact(body, ['op'])) return poll(res)
    return receive(res, body)
  }

  async function run(prompt, timeoutMs = 15000) {
    if (!positive(timeoutMs) || timeoutMs > 15000) throw Error('Invalid PaymentGo time budget')
    if (!line(prompt, 32) || !promptPattern.test(prompt)) throw Error('Unsupported PaymentGo command')
    const now = clock()
    expire(now)
    if (!online(now)) throw Error('PaymentGo worker offline')
    if (jobs.length >= 4) throw Error('PaymentGo worker busy')
    const input = structuredClone(readInput())
    if (!validInput(input)) throw Error('Invalid PaymentGo task input')
    const expected = expectedReply(prompt, structuredClone(input))
    if (typeof expected !== 'string' || !expected.trim() || expected.length > 4096) throw Error('Invalid expected reply')
    const id = randomUUID(), challenge = randomUUID()
    const payload = JSON.stringify({ id, challenge, prompt, input })
    return new Promise((resolve, reject) => {
      const job = { id, challenge, expected, revision: input.revision, resolve, reject, deadline: now + timeoutMs }
      jobs.push(job)
      job.timer = setTimeout(() => { finish(job, null, 'PaymentGo worker timeout'); deliver() }, timeoutMs)
      seal(payload, [pinned]).then(sealed => {
        if (!jobs.includes(job)) return
        validateSealed(sealed, [pinned.id])
        job.sealed = sealed
        deliver()
      }).catch(() => {
        finish(job, null, 'Cannot seal PaymentGo assignment')
        deliver()
      })
    })
  }

  function status() {
    const now = clock()
    expire(now)
    return { lastPollAt: lastPollAt ?? 0, online: online(now), completed, failed, pending: jobs.length }
  }

  function close() {
    closed = true
    waiting?.end(503)
    for (const job of [...jobs]) finish(job, null, 'PaymentGo worker closed')
    nonces.clear()
  }
  return { serve, run, status, close }
}
