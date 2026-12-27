// Private Plaza workspace. These records are never messages, orders, bounties or SSE events.
import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import {isAbsolute, join, resolve} from 'node:path'
import {localOrderRequest} from './order-view.mjs'

const base = '/api/workspaces/paymentgo/tasks'
const schema = 'peernode.paymentgo/1'
const health = new Set(['waiting', 'active', 'attention', 'done'])
const stages = new Set(['discover', 'design', 'build', 'verify', 'release'])
const fields = ['id', 'title', 'business', 'owner', 'stage', 'health', 'next', 'version', 'summary', 'criteria']
const maxBytes = 1024 * 1024
const positive = n => Number.isSafeInteger(n) && n > 0
const text = (s, limit) => typeof s === 'string' && s.length <= limit && s.trim() !== '' && !/[\x00-\x1f\x7f]/.test(s)
const exact = (row, keys) => row !== null && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === keys.length && keys.every(k => Object.hasOwn(row, k))
const isId = s => typeof s === 'string' && /^PG-[1-9]\d{0,8}$/.test(s)
const local = ip => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)
const requireValid = ok => { if (!ok) throw Error('Invalid PaymentGo workspace') }

function validate(doc) {
  requireValid(exact(doc, ['schema', 'runtime', 'synthetic', 'revision', 'updatedAt', 'items'])
    && doc.schema === schema && doc.runtime === 'paymentgo' && doc.synthetic === true
    && positive(doc.revision) && positive(doc.updatedAt) && Array.isArray(doc.items) && doc.items.length === 51)
  const ids = new Set()
  for (const row of doc.items) {
    requireValid(exact(row, [...fields, 'updatedAt']) && isId(row.id) && !ids.has(row.id)
      && text(row.title, 160) && text(row.business, 80) && text(row.owner, 80) && text(row.next, 320)
      && text(row.version, 40) && text(row.summary, 1024) && stages.has(row.stage) && health.has(row.health)
      && Array.isArray(row.criteria) && row.criteria.length > 0 && row.criteria.length <= 12
      && [...row.criteria].every(c => text(c, 320)) && positive(row.updatedAt) && row.updatedAt <= doc.updatedAt)
    ids.add(row.id)
  }
  return doc
}

// The caller owns DATA_DIR. Never follow a link at DATA_DIR, at workspaces, or at the file.
function location(dataDir, create = false) {
  requireValid(isAbsolute(dataDir))
  const root = resolve(dataDir)
  if (create) mkdirSync(root, {recursive: true, mode: 0o700})
  requireValid(lstatSync(root).isDirectory())
  const dir = join(realpathSync(root), 'workspaces')
  if (create) mkdirSync(dir, {recursive: true, mode: 0o700})
  const stat = lstatSync(dir)
  requireValid(stat.isDirectory() && (!process.geteuid || (stat.uid === process.geteuid() && !(stat.mode & 0o022))))
  return join(dir, 'paymentgo.json')
}

function load(file) {
  const before = lstatSync(file)
  requireValid(before.isFile() && before.nlink === 1)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    requireValid(st.isFile() && st.dev === before.dev && st.ino === before.ino && st.nlink === 1
      && st.size > 0 && st.size <= maxBytes
      && (!process.geteuid || (st.uid === process.geteuid() && (st.mode & 0o7777) === 0o600)))
    const bytes = readFileSync(fd)
    requireValid(bytes.length === st.size && fstatSync(fd).ctimeMs === st.ctimeMs)
    return validate(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)))
  } finally {
    closeSync(fd)
  }
}

// The exclusive staging file serializes import and PATCH, including across Plaza processes.
// A stale staging file is never consumed or overwritten after an interrupted write.
function transact(file, change) {
  const pending = file + '.pending'
  let fd = openSync(pending, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  let committed = false
  try {
    const next = change()
    if (!next) return
    const body = Buffer.from(JSON.stringify(validate(next)) + '\n')
    requireValid(body.length <= maxBytes)
    fchmodSync(fd, 0o600)
    writeFileSync(fd, body)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(pending, file)
    committed = true
  } finally {
    if (fd !== undefined) closeSync(fd)
    if (!committed) unlinkSync(pending)
  }
}

/** Offline, one-time import of the 51 synthetic requirements. No import endpoint. */
export function importPaymentGo(dataDir, items) {
  const updatedAt = Date.now()
  requireValid(Array.isArray(items) && items.length === 51 && items.every(row => exact(row, fields)))
  const seed = validate({
    schema, runtime: 'paymentgo', synthetic: true, revision: 1, updatedAt,
    items: items.map(row => ({...row, updatedAt})),
  })
  const file = location(dataDir, true)
  let result
  transact(file, () => {
    try { result = load(file) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      result = seed
      return seed
    }
    const ids = new Set(result.items.map(row => row.id))
    requireValid(seed.items.every(row => ids.has(row.id)))
  })
  return result
}

function permitted(req) {
  const h = req.headers
  if (!local(req.socket.remoteAddress) || !local(req.socket.localAddress) || !localOrderRequest(req)
    || h['peernode-view'] !== 'paymentgo' || Object.keys(h).some(k => /^(via$|cf-connecting-ip$|x-original-)/i.test(k))) return false
  const metadata = {'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin', 'sec-fetch-dest': 'empty'}
  // Fetch defaults to "cors" even for a same-origin GET. The host, origin and
  // fetch site above still apply, and no cross-origin permissions are returned.
  if (req.method === 'GET') return Object.entries(metadata).every(([k, v]) =>
    h[k] === undefined || h[k] === v || (k === 'sec-fetch-mode' && h[k] === 'cors'))
  return h.origin === 'http://' + h.host && Object.entries(metadata).every(([k, v]) => h[k] === v)
}

async function readPatch(req) {
  const h = req.headers
  const length = Number(h['content-length'])
  if (!Number.isSafeInteger(length) || length <= 0 || length > 1024 || h['transfer-encoding'] || h['content-encoding']
    || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(h['content-type'] || '')) return null
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > length) return null
    chunks.push(chunk)
  }
  if (size !== length) return null
  const val = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)))
  return exact(val, ['revision', 'health', 'stage']) && positive(val.revision)
    && health.has(val.health) && stages.has(val.stage) ? val : null
}

/** Mount before the public CORS, OPTIONS and JSON handlers, just like the private order view. */
export function paymentGoRoute(dataDir, checkA2AAuth, publish = null) {
  return async (req, res) => {
    const reply = (status, data, projection) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store',
        'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
        ...(projection ? {'PeerNode-Projection': projection} : {}),
      })
      res.end(JSON.stringify(data))
    }
    const missing = () => reply(404, {error: 'not_found'})
    try {
      const id = req.url.startsWith(base + '/') ? req.url.slice(base.length + 1) : ''
      if (req.url !== base && !isId(id)) return missing()
      if (req.method !== (id ? 'PATCH' : 'GET')) return reply(405, {error: 'method_not_allowed'})
      if (!permitted(req)) return reply(403, {error: 'local_only'})
      if (checkA2AAuth(req)?.ok !== true) return reply(401, {error: 'unauthorized'})
      if (!id) return reply(200, load(location(dataDir)))
      const patch = await readPatch(req).catch(() => null)
      if (!patch) return reply(400, {error: 'invalid_request'})
      const file = location(dataDir)
      let doc, conflict = false
      transact(file, () => {
        const board = load(file)
        const item = board.items.find(row => row.id === id)
        if (!item) return
        if (board.revision !== patch.revision) { conflict = true; return }
        doc = board
        if (item.health === patch.health && item.stage === patch.stage) return
        item.health = patch.health
        item.stage = patch.stage
        item.updatedAt = board.updatedAt = Math.max(Date.now(), board.updatedAt + 1)
        board.revision++
        return board
      })
      if (conflict) return reply(409, {error: 'conflict'})
      if (!doc) return missing()
      // A failed projection cannot undo a committed task. Retrying an unchanged
      // row with the latest revision republishes without inventing a new edit.
      let projection
      if (publish) {
        try { projection = await publish(structuredClone(doc)) === false ? 'failed' : 'published' }
        catch { projection = 'failed' }
      }
      return reply(200, doc, projection)
    } catch (error) {
      if (error.code === 'ENOENT') return missing()
      if (error.code === 'EEXIST') return reply(409, {error: 'conflict'})
      return reply(503, {error: 'unavailable'})
    }
  }
}
