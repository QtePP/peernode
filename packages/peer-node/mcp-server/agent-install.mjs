// Temporary, opt-in transfer. The gateway never enrolls a bot, signs a
// message, opens an envelope or accepts a filename from the caller.
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, openSync,
  readSync, realpathSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { validateSealed, verifyIdentity } from '../web/identity.js'

const route = '/v1/runtime/agent-install'
const schema = 'pn-agent-install/1'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const bodyLimit = 4096
const fields = (obj, names) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === names.length && names.every(k => Object.hasOwn(obj, k))
const exact = (stat, bits) => stat.uid === process.getuid() && (stat.mode & 0o7777) === bits
const safeFile = st => st.isFile() && st.nlink === 1 && exact(st, 0o600)
const validTime = t => Number.isSafeInteger(t) && t > Date.now() && t <= Date.now() + 30 * 60_000
const matches = (row, a) => row.schema === schema && row.requestId === a.requestId && row.expiresAt === a.expiresAt
const parse = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))

function read(path, max, optional = false) {
  let st
  try { st = lstatSync(path) }
  catch (err) { if (optional && err.code === 'ENOENT') return null; throw err }
  if (!safeFile(st) || !st.size || st.size > max) throw Error('Invalid transfer file')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const same = s => safeFile(s) && s.dev === st.dev && s.ino === st.ino &&
      s.size === st.size && s.ctimeMs === st.ctimeMs
    if (!same(fstatSync(fd))) throw Error('Transfer file changed')
    const buf = Buffer.alloc(st.size)
    if (readSync(fd, buf) !== st.size || !same(fstatSync(fd))) throw Error('Incomplete transfer')
    return buf
  } finally { closeSync(fd) }
}

function control(dir) {
  if (typeof process.getuid !== 'function' || realpathSync(dir) !== dir) return null
  for (const path of [join(dir, '..'), dir]) {
    const st = lstatSync(path)
    if (!st.isDirectory() || !exact(st, 0o700)) return null
  }
  const a = parse(read(join(dir, 'active.json'), 1024))
  const names = ['schema', 'requestId', 'expiresAt']
  if (!fields(a, names) && !(fields(a, [...names, 'bootstrapSha256']) &&
      typeof a.bootstrapSha256 === 'string' && /^[0-9a-f]{64}$/.test(a.bootstrapSha256))) return null
  return a.schema === schema && typeof a.requestId === 'string' && uuid.test(a.requestId) &&
    validTime(a.expiresAt) ? a : null
}

// Link a complete file without replacing a concurrently selected recipient.
function pin(dir, candidate) {
  const dst = join(dir, 'recipient.json')
  let existing = read(dst, bodyLimit, true)
  if (!existing) {
    const tmp = join(dir, '.pin-' + randomUUID())
    const encoded = JSON.stringify(candidate)
    if (Buffer.byteLength(encoded) > bodyLimit) return false
    writeFileSync(tmp, encoded, { mode:0o600, flag:'wx', flush:true })
    try { linkSync(tmp, dst) }
    catch (err) { if (err.code !== 'EEXIST') throw err }
    finally { unlinkSync(tmp) }
    existing = read(dst, bodyLimit)
  }
  return isDeepStrictEqual(parse(existing), candidate)
}

function send(res, status, value) {
  const binary = Buffer.isBuffer(value)
  if (!res.destroyed) {
    res.writeHead(status, {
      'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
      'Content-Type':binary ? 'application/octet-stream' : 'application/json; charset=utf-8',
    })
    res.end(binary ? value : JSON.stringify(value ?? { ok:false }))
  }
  return true
}

export async function serveAgentInstall(req, res, home = homedir()) {
  if (req.url !== route) return false
  try {
    const dir = join(home, '.peernode', 'agent-install')
    const a = control(dir)
    if (!a) return send(res, 404)
    if (req.method === 'GET') {
      if (!a.bootstrapSha256) return send(res, 404)
      const bytes = read(join(dir, 'bootstrap.mjs'), 512 * 1024)
      if (createHash('sha256').update(bytes).digest('hex') !== a.bootstrapSha256 ||
          !isDeepStrictEqual(control(dir), a)) return send(res, 404)
      return send(res, 200, bytes)
    }
    if (req.method !== 'POST') return send(res, 405)
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '') ||
        req.headers['content-encoding']) return send(res, 415)
    if (Number(req.headers['content-length']) > bodyLimit) return send(res, 413)
    const parts = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > bodyLimit) return send(res, 413)
      parts.push(chunk)
    }
    let input
    try { input = parse(Buffer.concat(parts)) } catch { return send(res, 400) }
    if (!fields(input, ['schema', 'requestId', 'recipient']) ||
        input.schema !== schema || input.requestId !== a.requestId) return send(res, 404)
    try { await verifyIdentity(input.recipient) } catch { return send(res, 400) }
    if (!isDeepStrictEqual(control(dir), a)) return send(res, 404)
    const { requestId, expiresAt } = a
    const { recipient } = input
    if (!pin(dir, { schema, requestId, expiresAt, recipient })) return send(res, 409)
    const bytes = read(join(dir, 'reply.json'), 2 * 1024 * 1024, true)
    if (bytes === null) return send(res, 202, { pending:true })
    const reply = parse(bytes)
    if (!fields(reply, ['schema', 'requestId', 'expiresAt', 'recipientId', 'sealed']) ||
        !matches(reply, a) || reply.recipientId !== recipient.id) return send(res, 409)
    validateSealed(reply.sealed, [recipient.id])
    if (!isDeepStrictEqual(control(dir), a)) return send(res, 404)
    return send(res, 200, reply)
  } catch { return send(res, 404) }
}
