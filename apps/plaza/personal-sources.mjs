// Private input attribution for the SDK-bound human only. The Plaza viewer,
// mailbox aliases, desktop conversations and per-agent state are not identities.
import { constants, writeFileSync } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const schema = 'peernode.personal-sources/1'
const processorSchema = 'peernode.memosea-processor/1'
const roles = ['self', 'other', 'uncertain', 'reported', 'derived', 'incomplete']
const scenes = ['meetings', 'memories', 'people', 'timeline_cards', 'todos', 'transcripts', 'wishes']
const peer = id => typeof id === 'string' && /^n_[a-zA-Z0-9_-]{43}$/.test(id)
const record = x => x && typeof x === 'object' && !Array.isArray(x)
const exact = (x, fields) => record(x) && Object.keys(x).length === fields.length && fields.every(k => Object.hasOwn(x, k))
const loopback = ip => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)
const requireValid = ok => { if (!ok) throw Error('Personal source unavailable') }

async function directory(path, secret = false) {
  const st = await lstat(path)
  requireValid(st.isDirectory() && (!process.geteuid ||
    (st.uid === process.geteuid() && !(st.mode & (secret ? 0o077 : 0o022)))))
  return realpath(path)
}

// Never open a vault, identity key, log or raw event. The caller supplies
// one of three fixed metadata paths, never a file name from an HTTP request.
async function jsonFile(path, limit) {
  const before = await lstat(path)
  requireValid(before.isFile() && before.nlink === 1)
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const st = await fd.stat()
    requireValid(st.dev === before.dev && st.ino === before.ino && st.isFile() && st.nlink === 1 &&
      st.size > 0 && st.size <= limit && (!process.geteuid || (st.uid === process.geteuid() && !(st.mode & 0o077))))
    const buf = Buffer.alloc(st.size + 1)
    let size = 0
    while (size < buf.length) {
      const { bytesRead } = await fd.read(buf, size, buf.length - size)
      if (!bytesRead) break
      size += bytesRead
    }
    const end = await fd.stat()
    requireValid(size === st.size && st.ctimeMs === end.ctimeMs && end.nlink === 1)
    return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(buf.subarray(0, size)))
  } finally { await fd.close() }
}

async function human(home) {
  requireValid(typeof home === 'string' && isAbsolute(home))
  const root = await directory(home)
  const dir = await directory(join(root, '.peernode'), true)
  const file = join(dir, 'human.json')
  const raw = await jsonFile(file, 16384)
  // Keep the standalone Plaza bootable without an installed bot SDK.
  const { loadHumanBinding, HUMAN_BINDING_SCHEMA } = await import('../../packages/peer-bot-sdk/src/human-identity.mjs')
  // The SDK normalizes kind/runtime, so check the explicit fields on disk too.
  requireValid(raw?.schema === HUMAN_BINDING_SCHEMA && raw.kind === 'human' && raw.runtime === 'earth' &&
    peer(raw.peerId) && typeof raw.name === 'string' && raw.name.trim() && raw.name.length <= 80 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(raw.name))
  const sdk = await loadHumanBinding(file)
  requireValid(sdk?.peerId === raw.peerId && sdk.name === raw.name && sdk.kind === 'human' && sdk.runtime === 'earth')
  return {root, file:join(dir, 'personal-sources.json'), owner:{peerId:sdk.peerId, name:sdk.name}}
}

async function bound(home) {
  const identity = await human(home)
  const cfg = await jsonFile(identity.file, 4096)
  requireValid(exact(cfg, ['schema', 'peerId', 'name', 'sources']) && cfg.schema === schema &&
    cfg.name === identity.owner.name && cfg.peerId === identity.owner.peerId &&
    Array.isArray(cfg.sources) && cfg.sources.length === 1 && cfg.sources[0] === 'memosea')
  return identity
}

// Offline opt-in only. An existing record is validated but never overwritten.
export async function bindMemoSea(home, expectedPeerId, expectedName) {
  const {file, owner} = await human(home)
  requireValid(owner.peerId === expectedPeerId && owner.name === expectedName)
  const value = {schema, ...owner, sources:['memosea']}
  try {
    writeFileSync(file, JSON.stringify(value) + '\n', {flag:'wx', mode:0o600})
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const current = (await bound(home)).owner
  requireValid(current.peerId === expectedPeerId && current.name === expectedName)
  return value
}

function processorBinding(owner, value) {
  requireValid(exact(value, ['schema', 'peerId', 'name', 'syncPeerId', 'botPeerId']) &&
    value.schema === processorSchema && value.peerId === owner.peerId && value.name === owner.name &&
    peer(value.syncPeerId) && peer(value.botPeerId) &&
    new Set([owner.peerId, value.syncPeerId, value.botPeerId]).size === 3)
  return value
}

async function processorFile(root) {
  return join(await directory(join(root, '.peernode'), true), 'memosea-processor.json')
}

// The operator supplies the two previously verified PeerNode addresses. No
// browser can bind a bot, mutate the human profile or select an endpoint.
export async function bindMemoSeaProcessor(home, expectedPeerId, expectedName, pair) {
  const {root, owner} = await bound(home)
  requireValid(expectedPeerId === owner.peerId && expectedName === owner.name &&
    exact(pair, ['syncPeerId', 'botPeerId']))
  const value = processorBinding(owner, {schema:processorSchema, ...owner, ...pair})
  const file = await processorFile(root)
  try {
    writeFileSync(file, JSON.stringify(value) + '\n', {flag:'wx', mode:0o600})
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const cfg = processorBinding((await bound(home)).owner, await jsonFile(file, 4096))
  requireValid(cfg.peerId === expectedPeerId && cfg.name === expectedName &&
    cfg.botPeerId === pair.botPeerId && cfg.syncPeerId === pair.syncPeerId)
  return cfg
}

function confirmedBatches(rows) {
  if (!Array.isArray(rows) || rows.length > 3) return null
  const kinds = new Set()
  let total = 0
  for (const row of rows) {
    if (!['sync', 'probe', 'test'].includes(row?.kind) || kinds.has(row.kind) ||
      !Number.isSafeInteger(row.batches) || row.batches < 0 || !Number.isSafeInteger(total + row.batches)) return null
    kinds.add(row.kind)
    total += row.batches
  }
  return total
}

async function processorSummary(root, owner, h) {
  let cfg
  try { cfg = processorBinding(owner, await jsonFile(await processorFile(root), 4096)) }
  catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  // Only the collector knows the endpoint fingerprint. This flag describes
  // that binding, not bot presence, receipt of a pending job or sender ACLs.
  const bot = h.grok_bot
  const status = bot?.peer
  const pending = status?.pending
  requireValid(pending === undefined || (Array.isArray(pending) && pending.length <= 8))
  const verified = h.enabled === true && bot?.enabled === true && bot.transport === 'peer-webhook' &&
    bot.window_required === false && status?.configured === true && status.verified === true
  return {name:'记忆分析-极米记得',peerId:cfg.botPeerId,syncPeerId:cfg.syncPeerId,
    verified,pending:pending?.length ?? 0,confirmed:confirmedBatches(status?.confirmed)}
}

async function memoSummary(root, owner) {
  const local = await directory(join(root, '.local'))
  const share = await directory(join(local, 'share'))
  const dir = await directory(join(share, 'memosea-input'), true)
  const h = await jsonFile(join(dir, 'health.json'), 262144)
  requireValid(typeof h?.enabled === 'boolean' && Number.isSafeInteger(h.checked) &&
    h.checked >= 0 && h.checked <= Math.floor(Date.now() / 1000) + 300 &&
    Array.isArray(h.source_counts) && Array.isArray(h.coverage) && record(h.errors))
  const counts = Object.fromEntries(roles.map(r => [r, 0]))
  const seen = new Set()
  let total = 0
  for (const entry of h.source_counts) {
    requireValid(roles.includes(entry?.role) && !seen.has(entry.role) &&
      Number.isSafeInteger(entry.n) && entry.n >= 0 && Number.isSafeInteger(total + entry.n))
    seen.add(entry.role)
    counts[entry.role] = entry.n
    total += entry.n
  }
  const covered = new Set()
  const coverage = h.coverage.map(entry => {
    requireValid(scenes.includes(entry?.scene) && !covered.has(entry.scene) && typeof entry.status === 'string')
    covered.add(entry.scene)
    return {scene:entry.scene, status:entry.status === 'ok' ? 'ok' : 'error'}
  })
  const errorCount = Object.keys(h.errors).length
  requireValid(errorCount <= scenes.length + 1)
  const processor = await processorSummary(root, owner, h)
  return {id:'memosea', name:'极米记得', kind:'supplement', enabled:h.enabled,
    checkedAt:h.checked * 1000, total, ...counts, coverage, errorCount, ...(processor ? {processor} : {})}
}

function localRequest(req) {
  const h = req.headers
  const port = req.socket.localPort === 80 ? '' : ':' + req.socket.localPort
  return req.method === 'POST' && req.url === '/api/personal-sources' &&
    loopback(req.socket.remoteAddress) && loopback(req.socket.localAddress) &&
    ['127.0.0.1', 'localhost', '[::1]'].some(name => h.host === name + port) &&
    h.origin === 'http://' + h.host && h['sec-fetch-site'] === 'same-origin' &&
    h['sec-fetch-mode'] === 'same-origin' && h['sec-fetch-dest'] === 'empty' &&
    h['peernode-view'] === 'personal-sources' && h['content-type'] === 'application/json' &&
    !Object.keys(h).some(k => /^(forwarded$|x-forwarded-|x-real-ip$|via$|cf-connecting-ip$|x-original-)/i.test(k))
}

async function query(req) {
  const size = Number(req.headers['content-length'])
  requireValid(Number.isSafeInteger(size) && size > 0 && size <= 512 &&
    !req.headers['transfer-encoding'] && !req.headers['content-encoding'])
  const bytes = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    requireValid(length <= size)
    bytes.push(chunk)
  }
  requireValid(length === size)
  const q = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(bytes)))
  requireValid((exact(q, ['op']) && q.op === 'owner') ||
    (exact(q, ['op','peerId']) && q.op === 'sources' && peer(q.peerId)))
  return q
}

export function personalSourcesRoute({home, checkA2AAuth}) {
  return async (req,res) => {
    const finish = (status, data = {unavailable:true}) => {
      res.writeHead(status, {
        'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'private, no-store',
        'Cross-Origin-Resource-Policy':'same-origin', 'X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
      })
      res.end(JSON.stringify(data))
    }
    try {
      if (!localRequest(req)) return finish(404)
      if (checkA2AAuth(req)?.ok !== true) return finish(401)
      const q = await query(req).catch(() => null)
      if (!q) return finish(400)
      const {owner, root} = await bound(home)
      if (q.op === 'owner') return finish(200, owner)
      if (q.peerId !== owner.peerId) return finish(404)
      const source = await memoSummary(root, owner)
      const latest = (await bound(home)).owner
      if (owner.peerId !== latest.peerId || owner.name !== latest.name) return finish(404)
      return finish(200, {...owner, sources:[source]})
    } catch { return finish(404) }
  }
}
