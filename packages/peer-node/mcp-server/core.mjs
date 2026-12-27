// Unified PeerNode reporting core.
// One set of handlers backs three entry points: MCP (HTTP + stdio), REST /v1/*, and the CLI.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { connect } from '../web/client.js'
import { findNode, loadManifest, loadNodeIdentity } from './manifest.mjs'
import { isGrokBotPair, sanitizeSummary, mirrorIdFor, mirrorFileFor, readMirrors, appendMirror, MIRROR_SCHEMA } from './grok-mirror.mjs'

export const PROTOCOL_VERSION = 'peernode.report/1'
const MIRROR_PROTOCOL = 'observation/1'
export const DIRECTIONS = ['human_to_bot', 'bot_to_human', 'roundtrip']
export const VISIBILITIES = ['envelope', 'public', 'encrypted']

export class ToolError extends Error {
  constructor(message, status = 400, details = undefined) {
    super(message)
    this.status = status
    this.details = details
  }
}

const str = (v, max = 8000) => (typeof v === 'string' ? v.trim().slice(0, max) : v == null ? '' : String(v).trim().slice(0, max))
const sha256 = (v) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex')

export const TOOL_DEFINITIONS = [
  {
    name: 'peernode_register',
    rest: '/v1/register',
    description: '登记/同步一个 PeerNode 节点（人类 runtime=earth、微信助手、Grok Bot、Codex、Freehand 等）。按 manifest 解析身份；若 3888 广场尚无该节点则创建，使其与其他节点一样可见。',
    inputSchema: {
      type: 'object',
      properties: {
        peerId: { type: 'string', description: '3889 节点 peerId（n_...）' },
        slug: { type: 'string', description: 'manifest 节点 slug，如 human-nika / wx-nika' },
        agentId: { type: 'string', description: '助手/agent 标识' },
        name: { type: 'string' },
        runtime: { type: 'string', description: '运行时：earth / grok-bot / codex / freehand / dsh / claude-code / tobs ...（不是国籍）' },
        role: { type: 'string' },
        humanSlug: { type: 'string', description: '该助手服务的人类节点 slug' },
        wechatId: { type: 'string' },
        plazaId: { type: 'string', description: '3888 广场 agentId（默认等于 slug）' },
        createOnPlaza: { type: 'boolean', description: '广场缺少该节点时是否创建，默认 true' },
      },
    },
  },
  {
    name: 'peernode_report_turn',
    rest: '/v1/report-turn',
    description: '统一上报一轮直接对话（人类↔Bot 或 Bot↔Bot，例如家人↔微信助手或任意助手↔人类）。核心边界原则：人类为真实世界（earth）运行时，系统不可越界观测；每个助手（全部微信助手、Grok Bot 与本机 Agent）只能如实上报自己边界内亲眼观测到的交互（默认 observerType="agent_observed"，由观测到的 Bot/Agent 节点签名落盘，绝不假托人类自报，除非明确由人类节点自身私钥签名）。这是业务观察，不表示模型执行。默认定向写入 3889，仅在 3888 记录关联信息。仅明确 public 的上报公开原文。turnId 幂等去重。',
    inputSchema: {
      type: 'object',
      properties: {
        humanSlug: { type: 'string', description: '人类节点 slug，如 human-father' },
        botSlug: { type: 'string', description: 'Bot 节点 slug，如 wx-father' },
        agentId: { type: 'string', description: 'Bot 的 agentId（botSlug 的别名）' },
        fromNode: { type: 'string', description: '发送方节点（humanSlug/botSlug 的替代写法）' },
        toNode: { type: 'string', description: '接收方节点' },
        direction: { type: 'string', enum: DIRECTIONS, description: '默认 roundtrip' },
        channel: { type: 'string', description: 'wechat / grok-bot / voice / direct ...，默认 direct' },
        userMessage: { type: 'string', description: '人类（或发起方）说的话' },
        botReply: { type: 'string', description: 'Bot 的回复' },
        summary: { type: 'string' },
        turnId: { type: 'string', description: '调用方提供的幂等编号；重复上报返回原回执' },
        visibility: { type: 'string', enum: VISIBILITIES, description: '广场可见性，默认 envelope' },
        sessionId: { type: 'string' },
        observerSlug: { type: 'string', description: '观测并上报本轮交互的节点 slug（默认取参与本轮的 Bot/Agent 节点）' },
        observerPeerId: { type: 'string', description: '观测并上报本轮交互的节点 peerId（可选）' },
        observerType: { type: 'string', enum: ['agent_observed', 'human_self_signed'], description: '默认 agent_observed；仅当确由人类节点自身私钥直接签名时可为 human_self_signed' },
      },
    },
  },
  {
    name: 'peernode_send',
    rest: '/v1/send',
    description: '按已登记的唯一签名地址发送。默认 envelope，需完整收件人列表。定向信件仅将关联信息同步到 3888，不降级公开。公开广播必须显式设为 public 且不填 to。relay.ok 为真时不要重发。',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string' },
        to: { description: '收件节点 slug/peerId，或数组' },
        text: { type: 'string' },
        channel: { type: 'string' },
        visibility: { type: 'string', enum: VISIBILITIES },
        subject: { type: 'string' },
        requestId: { type: 'string', minLength:1, maxLength:80, description: '幂等发送编号' },
        lookupOnly: { type:'boolean', description:'true 时仅用 from 和 requestId 查已保存的回执，不连接中继或重发' },
      },
      required: ['from'],
      if: { required:['lookupOnly'], properties:{lookupOnly:{const:true}} },
      then: { required:['requestId'] }, else: { required:['text'] },
    },
  },
  {
    name: 'peernode_directory',
    rest: '/v1/directory',
    description: '查询已登记节点（家人/人类、微信助手、Grok Bot、本机 Bot），合并 manifest、3889 在线状态、3891 守护进程与 3888 广场节点。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: '过滤：human / wechat / bot' },
        runtime: { type: 'string' },
        query: { type: 'string' },
      },
    },
  },
]

async function readJsonFile(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return fallback }
}
async function writeJsonAtomic(file, value) {
  await mkdir(dirname(file), { recursive: true, mode:0o700 })
  const tmp = file + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, JSON.stringify(value, null, 2), { flag:'wx', mode:0o600, flush:true })
  await rename(tmp, file)
}

// Only the send/report paths require an exact signing identity. Display lookups
// may be fuzzy, but addresses, recipients and the signer are never inferred.
const address = value => typeof value === 'string' && /^n_[A-Za-z0-9_-]{43}$/.test(value)
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
const modeFor = visibility => visibility === 'encrypted' ? 'private' : visibility
const visibilityOf = args => {
  const v = args.visibility === undefined ? 'envelope' : args.visibility
  if (!VISIBILITIES.includes(v)) throw new ToolError('visibility 必须是 ' + VISIBILITIES.join(' | '))
  return v
}

class RouteError extends Error {}
function requireRoute(ok, code) { if (!ok) throw new RouteError(code) }
function failed(code, unknown = false) {
  return { ok:false, code, protocol:PROTOCOL_VERSION,
    error: unknown ? '中继结果待核对，请沿原编号查询，勿重新发送' : '签名投递失败，未同步广场',
    relay:{ ok:false, code, status:unknown ? 'unknown' : 'rejected' },
    plaza:{ ok:false, skipped:true } }
}
async function checkedDelivery(fn, lookupOnly = false) {
  try { return await fn() } catch (err) {
    if (err instanceof RouteError && lookupOnly) {
      return { ok:false, code:err.message, protocol:PROTOCOL_VERSION, lookupOnly:true,
        error:'未能核实原回执，投递状态未知。请核对原编号，勿重发。',
        relay:{ok:null,status:'unknown'}, plaza:{ok:null,status:'unknown'} }
    }
    if (err instanceof RouteError) return failed(err.message)
    throw err
  }
}

function signedParty(manifest, ref) {
  const name = typeof ref === 'string' ? ref.trim().replace(/^[@＠]/, '') : ''
  requireRoute(name, 'MISSING_PARTY')
  const matches = manifest.nodes.filter(node => address(name) ? node.peerId === name :
    [node.slug,node.agentId,node.plazaId,node.name,node.wechatId].some(id =>
      typeof id === 'string' && (address(id) ? id === name : id.toLowerCase() === name.toLowerCase())))
  requireRoute(matches.length, 'PARTY_NOT_REGISTERED')
  requireRoute(matches.length === 1, 'AMBIGUOUS_PARTY')
  const [party] = matches
  requireRoute(address(party.peerId), 'UNBOUND_PARTY')
  requireRoute(manifest.nodes.filter(row => row.peerId === party.peerId).length === 1, 'AMBIGUOUS_ADDRESS')
  return party
}

// A missing Plaza mapping cannot block a signed delivery, nor silently
// project only a subset of the recipients. Never fall back to a display name.
function plazaBinding(agents, manifest, node) {
  const id = node.plazaId || node.slug
  return typeof id === 'string' && id.trim() && Array.isArray(agents) &&
    agents.filter(a => a?.id === id).length === 1 &&
    manifest.nodes.filter(n => (n.plazaId || n.slug) === id).length === 1 ? id : null
}

async function readReceipts(file) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    requireRoute(data && typeof data === 'object' && !Array.isArray(data), 'RECEIPT_STORE_UNAVAILABLE')
    return data
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw new RouteError('RECEIPT_STORE_UNAVAILABLE')
  }
}

function skippedMirror() {
  return { ok:false, skipped:true, error:'MIRROR_UNCONFIRMED', plazaMessageId:null, seq:null }
}

function outcome(plaza) {
  if (plaza.ok) return { ok:true }
  return { ok:false, code:'MIRROR_UNCONFIRMED', error:'中继已受理，广场记录未确认。请按原编号查询，勿重发。' }
}

export function createCore(options = {}) {
  const relayUrl = (options.relayUrl || process.env.PEERNODE_RELAY_URL || 'http://127.0.0.1:3889').replace(/\/+$/, '')
  const plazaUrl = (options.plazaUrl || process.env.PEERNODE_PLAZA_URL || 'http://127.0.0.1:3888').replace(/\/+$/, '')
  const daemonUrl = (options.daemonUrl || process.env.PEERNODE_DAEMON_URL || 'http://127.0.0.1:3891').replace(/\/+$/, '')
  const manifestFile = options.manifestFile ?? process.env.PEERNODE_MANIFEST ?? join(homedir(), 'nika-peernode', 'identities', 'manifest.json')
  const stateDir = options.stateDir || process.env.PEERNODE_MCP_STATE || join(homedir(), 'nika-peernode', 'mcp-server', 'state')
  const plazaToken = options.plazaToken ?? process.env.PLAZA_A2A_TOKEN ?? ''
  const plazaRoom = options.plazaRoom || process.env.PEERNODE_PLAZA_ROOM || 'all'
  const reporterSlug = options.reporterSlug ?? process.env.PEERNODE_MCP_REPORTER ?? ''
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const turnsFile = join(stateDir, 'turns.json')
  const pendingSends = new Map()
  function serialSend(key, fn) {
    const current = (pendingSends.get(key) || Promise.resolve()).then(fn,fn)
    pendingSends.set(key,current)
    const clear = () => { if (pendingSends.get(key) === current) pendingSends.delete(key) }
    current.then(clear,clear)
    return current
  }
  const registryFile = join(stateDir, 'registry.json')
  let lock = Promise.resolve()
  const withLock = (fn) => { const run = lock.then(fn, fn); lock = run.catch(() => {}); return run }

  const plazaHeaders = () => {
    const h = { 'Content-Type': 'application/json' }
    if (plazaToken) { h.Authorization = 'Bearer ' + plazaToken; h['X-A2A-Token'] = plazaToken }
    return h
  }
  async function plazaFetch(path, init = {}) {
    const res = await fetchImpl(plazaUrl + path, { ...init, cache:'no-store', redirect:'error', headers: { ...plazaHeaders(), ...(init.headers || {}) }, signal: AbortSignal.timeout(8000) })
    let body = null
    try { body = await res.json() } catch { body = null }
    return { ok: res.ok, status: res.status, body }
  }
  async function plazaAgents({ forMirror = false } = {}) {
    try {
      const r = await plazaFetch('/api/agents')
      // Re-negotiate on every transfer. During rollback a standalone or
      // legacy Plaza might treat a mirror as a new delivery.
      if (forMirror && r.body?.relayMirror !== MIRROR_PROTOCOL) return null
      return r.ok && Array.isArray(r.body?.agents) ? r.body.agents : null
    } catch { return null }
  }
  function plazaIdFor(node, ref) {
    return node?.plazaId || node?.slug || (ref ? String(ref) : null)
  }
  function resolvePlazaAgent(agents, node, ref) {
    if (!agents) return null
    const cands = [node?.plazaId, node?.slug, node?.name, ref].filter(Boolean).map(String)
    for (const c of cands) {
      const hit = agents.find((a) => a.id === c) || agents.find((a) => a.name === c)
      if (hit) return hit
    }
    return null
  }
  const isHuman = (node) => Boolean(node && (node.kind === 'human' || node.runtime === 'earth' || node.runtime === 'human' || /^human-/.test(node.slug)))

  async function relayHealth() {
    try { const r = await fetchImpl(relayUrl + '/health', { signal: AbortSignal.timeout(4000) }); return r.ok } catch { return false }
  }

  async function connectAs(node, manifest) {
    const loaded = await loadNodeIdentity(node, manifest.dir)
    if (!loaded) return null
    const client = await connect(relayUrl, loaded.key)
    return { client, peerId: loaded.key.id, keyFile: loaded.file }
  }

  // A failed directory lookup, failed delivery or lost response must never
  // change the requested mode, recipients, request ID or signing identity.
  async function relayLog({ signer, manifest, text, requestId, toPeerIds, visibility, subject }) {
    const mode = modeFor(visibility)
    requireRoute(mode === 'public' ? !toPeerIds.length : toPeerIds.length > 0, 'RECIPIENTS_REQUIRED')
    requireRoute(text.length <= 8000, 'MESSAGE_TOO_LONG')
    let conn
    try { conn = await connectAs(signer, manifest) }
    catch { return failed('SIGNER_UNAVAILABLE') }
    if (!conn || conn.peerId !== signer.peerId) return failed('SIGNER_MISMATCH')
    const serverId = conn.client.info.serverId
    if (!uuid(serverId)) return failed('INVALID_RELAY_ID')
    let res
    try {
      res = await conn.client.send({ mode, channel:'plaza', to:toPeerIds, text, requestId,
        ...(mode === 'envelope' ? { subject } : {}) })
    } catch (err) {
      if (err.message === '请先通过介绍或名片认识收件人') return failed('CONTACT_REQUIRED')
      const rejected = err.status >= 400 && err.status < 500
      return failed(rejected ? 'RELAY_REJECTED' : 'RELAY_UNCONFIRMED', !rejected)
    }
    const msg = res?.message
    if (!uuid(msg?.id) || !Number.isSafeInteger(msg.seq) || msg.seq < 1 ||
      msg.mode !== mode || msg.channel !== 'plaza' || msg.from !== conn.peerId ||
      !Array.isArray(msg.to) || msg.to.length !== toPeerIds.length || !toPeerIds.every(id => msg.to.includes(id))) {
      return failed('RELAY_RECEIPT_UNCONFIRMED', true)
    }
    const ref = { serverId, messageId:msg.id, seq:msg.seq, signer:msg.from, targets:msg.to, mode:msg.mode }
    return { ok:true, ref, relay:{ ok:true, serverId, signer:signer.slug, signerPeerId:msg.from,
      mode:msg.mode, messageId:msg.id, seq:msg.seq, duplicate:Boolean(res.duplicate) } }
  }

  async function postPlazaEnvelope({ senderId, to, text, subject, summary, visibility, reason, relayRef, observation }) {
    const open = visibility === 'public'
    const label = observation ? '定向观察已记录' : '定向通信已投递'
    const body = { senderId, from: senderId, to, roomId: plazaRoom, topic: plazaRoom,
      kind: 'status', envelopeKind: 'notify', reason, visibility, relayRef, bridgeTo3889:false,
      text:open ? text : label, subject:open ? subject : label, summary:open ? summary : label }
    try {
      const r = await plazaFetch('/api/a2a/relay-observations', { method: 'POST', body: JSON.stringify(body) })
      const entry = r.body?.envelope
      const ok = r.ok && r.body?.ok === true && r.body.relayMirror === MIRROR_PROTOCOL &&
        typeof entry?.id === 'string' && !!entry.id &&
        Number.isSafeInteger(entry.seq) && entry.seq > 0
      return { ok, status:r.status, plazaMessageId:ok ? entry.id : null, seq:ok ? entry.seq : null,
        error:ok ? null : 'MIRROR_UNCONFIRMED' }
    } catch {
      return { ok:false, status:null, plazaMessageId:null, seq:null, error:'MIRROR_UNCONFIRMED' }
    }
  }

  async function ensurePlazaAgent(node, { name, runtime, role, create = true } = {}) {
    const agents = await plazaAgents()
    if (!agents) return { ok: false, error: 'plaza /api/agents unreachable' }
    const existing = resolvePlazaAgent(agents, node, null)
    if (existing) return { ok: true, created: false, plazaId: existing.id, name: existing.name, type: existing.type }
    if (!create) return { ok: false, created: false, error: 'not on plaza' }
    const id = plazaIdFor(node)
    const human = isHuman(node) || runtime === 'earth'
    const r = await plazaFetch('/api/agents', { method: 'POST', body: JSON.stringify({ id, name: name || node?.name || id, type: human ? 'human' : 'cloud', role: role || node?.role || '', runtime: runtime || node?.runtime || undefined }) })
    if (r.ok || r.status === 409) return { ok: true, created: r.ok, plazaId: r.body?.agent?.id || id }
    return { ok: false, error: r.body?.error || 'HTTP ' + r.status }
  }

  async function register(args = {}) {
    const manifest = await loadManifest(manifestFile)
    const ref = args.slug || args.peerId || args.agentId
    if (!ref) throw new ToolError('peernode_register 需要 slug / peerId / agentId 之一')
    const node = findNode(manifest.nodes, ref) || (args.peerId && findNode(manifest.nodes, args.peerId)) || (args.agentId && findNode(manifest.nodes, args.agentId))
    const effective = node || { slug: String(args.slug || args.agentId || args.peerId), peerId: args.peerId || null, name: args.name || String(ref), runtime: args.runtime || null, role: args.role || null, kind: args.runtime === 'earth' ? 'human' : null, plazaId: args.plazaId || null }
    if (args.plazaId) effective.plazaId = args.plazaId
    let identity = null
    try { const loaded = node ? await loadNodeIdentity(node, manifest.dir) : null; identity = loaded ? { available: true, peerId: loaded.key.id, matchesManifest: !node.peerId || node.peerId === loaded.key.id } : { available: false } } catch (err) { identity = { available: false, error: err.message } }
    let relay = { registered: null }
    if (identity?.available && node) {
      try {
        const conn = await connectAs(node, manifest)
        const self = await conn.client.call({ op: 'peers' })
        const me = (self.nodes || []).find((n) => n.id === conn.peerId)
        relay = { registered: Boolean(me), peerId: conn.peerId, online: me?.online ?? null, runtime: me?.runtime ?? null }
      } catch (err) { relay = { registered: null, error: err.message } }
    }
    const plaza = await ensurePlazaAgent(effective, { name: args.name, runtime: args.runtime, role: args.role, create: args.createOnPlaza !== false })
    const registry = await readJsonFile(registryFile, { schema: PROTOCOL_VERSION, nodes: {} })
    const key = effective.slug
    registry.nodes[key] = { ...(registry.nodes[key] || {}), slug: key, peerId: node?.peerId || args.peerId || identity?.peerId || null, name: args.name || effective.name, runtime: args.runtime || effective.runtime, role: args.role || effective.role, humanSlug: args.humanSlug || effective.humanSlug || null, wechatId: args.wechatId || effective.wechatId || null, agentId: args.agentId || effective.agentId || null, plazaId: plaza.plazaId || null, inManifest: Boolean(node), registeredAt: registry.nodes[key]?.registeredAt || Date.now(), updatedAt: Date.now() }
    await writeJsonAtomic(registryFile, registry)
    return { ok: plaza.ok, protocol: PROTOCOL_VERSION, node: registry.nodes[key], identity, relay, plaza, manifestError: manifest.error }
  }

  function resolveTurnParties(args, manifest) {
    const direction = args.direction ? String(args.direction) : 'roundtrip'
    if (!DIRECTIONS.includes(direction)) throw new ToolError('direction 必须是 ' + DIRECTIONS.join(' | '))
    const humanRef = args.humanSlug || null
    const botRef = args.botSlug || args.agentId || null
    let fromRef, toRef
    if (humanRef && botRef) {
      if (direction === 'bot_to_human') { fromRef = botRef; toRef = humanRef } else { fromRef = humanRef; toRef = botRef }
    } else {
      fromRef = args.fromNode || humanRef || botRef
      toRef = args.toNode || (fromRef === humanRef ? botRef : humanRef)
    }
    if (!fromRef || !toRef) throw new ToolError('需要 humanSlug + botSlug（或 fromNode + toNode）')
    const from = signedParty(manifest, fromRef)
    const to = signedParty(manifest, toRef)
    requireRoute(from !== to, 'SELF_DELIVERY')
    for (const [ref, party] of [[args.fromNode,from],[args.toNode,to],
      [humanRef,direction === 'bot_to_human' ? to : from],
      [botRef,direction === 'bot_to_human' ? from : to],[args.agentId,direction === 'bot_to_human' ? from : to]]) {
      if (ref != null) requireRoute(signedParty(manifest,ref) === party, 'CONFLICTING_PARTIES')
    }
    return { direction, fromRef: String(fromRef), toRef: String(toRef), from, to }
  }

  const mirrorFile = mirrorFileFor(stateDir)

  // Grok Bot <-> Grok Bot collaboration mirror: sanitized summary only, keyed by turnId,
  // written to a local ledger that the 3888 owner view reads. No 3889 delivery, no wake.
  async function reportGrokMirror(args, manifest, from, to, direction) {
    const turnId = str(args.turnId, 160)
    if (!turnId || turnId === '__proto__') throw new ToolError('Grok Bot 内部镜像需要调用方提供唯一 turnId')
    const observerRef = args.observerSlug ?? args.observerPeerId ?? args.botSlug ?? args.agentId ?? null
    let observer = from
    if (observerRef != null) {
      observer = signedParty(manifest, observerRef)
      requireRoute(observer === from || observer === to, 'OBSERVER_NOT_PARTICIPANT')
    }
    if (args.observerType != null) requireRoute(String(args.observerType) === 'agent_observed', 'OBSERVER_TYPE_MISMATCH')
    const summary = sanitizeSummary(args.summary || args.userMessage || args.botReply || '')
    if (!summary) throw new ToolError('Grok Bot 内部镜像需要 summary（脱敏摘要）')
    const channel = str(args.channel, 40) || 'grok-bot'
    const pairKey = [from.peerId, to.peerId].sort().join('|')
    const mirrors = await readMirrors(mirrorFile)
    const prior = mirrors.find(m => m.turnId === turnId)
    const view = (rec, deduplicated) => ({
      ok: true, protocol: PROTOCOL_VERSION, mirrorOnly: true, noWake: true, schema: MIRROR_SCHEMA,
      mirrorId: rec.mirrorId, turnId: rec.turnId, deduplicated, duplicate: deduplicated,
      direction: rec.direction, channel: rec.channel, visibility: 'mirror',
      observerSlug: rec.observerSlug, observerType: 'agent_observed',
      from: { slug: rec.fromSlug, peerId: rec.fromPeerId, name: rec.fromName },
      to: { slug: rec.toSlug, peerId: rec.toPeerId, name: rec.toName },
      summary: rec.summary,
      relay: { url: relayUrl, ok: true, skipped: true, delivered: false, reason: 'mirror_only_no_delivery' },
      plaza: { url: plazaUrl, ok: true, view: 'grok-internal', via: 'owner local-dialogue native source=grok (mirror)' },
      reportedAt: rec.at,
    })
    if (prior) {
      if (prior.pairKey !== pairKey) throw new ToolError('turnId 已被另一对 Grok Bot 的镜像占用', 409)
      return view(prior, true)
    }
    const rec = {
      schema: MIRROR_SCHEMA, mirrorId: mirrorIdFor(turnId), turnId, pairKey,
      fromPeerId: from.peerId, toPeerId: to.peerId, fromSlug: from.slug, toSlug: to.slug,
      fromName: from.name || from.slug, toName: to.name || to.slug,
      observerSlug: observer.slug, direction, channel, summary, mirrorOnly: true, noWake: true, at: Date.now(),
    }
    await appendMirror(mirrorFile, rec)
    return view(rec, false)
  }

  async function reportTurn(args = {}) {
    return withLock(() => checkedDelivery(async () => {
      const manifest = await loadManifest(manifestFile)
      const visibility = visibilityOf(args)
      requireRoute(args.to === undefined, 'UNEXPECTED_DELIVERY_TARGET')
      const { direction, fromRef, toRef, from, to } = resolveTurnParties(args, manifest)
      if (isGrokBotPair(from, to, isHuman)) return await reportGrokMirror(args, manifest, from, to, direction)
      const userMessage = str(args.userMessage)
      const botReply = str(args.botReply)
      if (direction === 'human_to_bot' && !userMessage) throw new ToolError('human_to_bot 需要 userMessage')
      if (direction === 'bot_to_human' && !botReply && !userMessage) throw new ToolError('bot_to_human 需要 botReply')
      if (direction === 'roundtrip' && !userMessage && !botReply) throw new ToolError('需要 userMessage 或 botReply')
      const channel = str(args.channel, 40) || 'direct'
      const human = args.humanSlug ? signedParty(manifest,args.humanSlug) : (isHuman(from) ? from : isHuman(to) ? to : null)
      const bot = args.botSlug || args.agentId ? signedParty(manifest,args.botSlug || args.agentId) : (human === from ? to : from)
      const contentDigest = sha256({ fromRef, toRef, direction, channel, userMessage, botReply })
      const turnId = str(args.turnId, 160) || 'auto-' + contentDigest.slice(0, 24)
      if (turnId === '__proto__') throw new ToolError('无效的 turnId')
      const fromName = from?.name || fromRef
      const toName = to?.name || toRef
      const humanName = human?.name || args.humanSlug || ''
      const botName = bot?.name || args.botSlug || args.agentId || ''
      // Core boundary principle: humans (earth runtime) cannot be omnisciently observed;
      // agents only report interactions they observed across their own boundary (observerType="agent_observed"),
      // never claiming direct human self-observation unless explicitly signed by the human's own key.
      const requestedObserverType = args.observerType ? String(args.observerType) : null
      if (requestedObserverType && !['agent_observed', 'human_self_signed'].includes(requestedObserverType)) {
        throw new ToolError('observerType 必须是 agent_observed | human_self_signed')
      }
      const observerType = requestedObserverType || 'agent_observed'
      const explicitObserver = args.observerSlug != null || args.observerPeerId != null
        ? signedParty(manifest, args.observerSlug ?? args.observerPeerId) : null
      if (args.observerPeerId != null) requireRoute(explicitObserver.peerId === args.observerPeerId, 'OBSERVER_MISMATCH')
      const signer = explicitObserver || (observerType === 'human_self_signed' ? human :
        bot && !isHuman(bot) ? bot : !isHuman(from) ? from : to)
      requireRoute(signer === from || signer === to, 'OBSERVER_NOT_PARTICIPANT')
      requireRoute(isHuman(signer) === (observerType === 'human_self_signed'), 'OBSERVER_TYPE_MISMATCH')
      const counterparty = signer === from ? to : from
      const observerSlug = signer.slug
      const observerPeerId = signer.peerId
      const turns = await readReceipts(turnsFile) || {}
      if (Object.hasOwn(turns,turnId)) {
        const prior = turns[turnId]
        const receipt = prior.receipt
        // Never claim that an old public fallback fulfilled a directed request.
        if (prior.contentDigest !== contentDigest || receipt?.visibility !== visibility ||
          receipt.relay?.mode !== modeFor(visibility) || receipt.relay.signerPeerId !== observerPeerId ||
          receipt.observerType !== observerType || receipt.from?.peerId !== from.peerId ||
          receipt.to?.peerId !== to.peerId) throw new ToolError('turnId 的内容、接收范围、身份或旧投递方式不一致，请核对原回执', 409)
        return { ...receipt, duplicate: true }
      }
      const receiptId = 'rcpt_' + randomUUID()

      const lines = ['[PeerNode 上报] ' + (humanName && botName ? humanName + ' ↔ ' + botName : fromName + ' → ' + toName) + ' · ' + channel + ' · ' + direction]
      if (userMessage && direction !== 'bot_to_human') lines.push((humanName || fromName) + '：' + userMessage)
      if (direction === 'bot_to_human' && !botReply) lines.push((botName || fromName) + '：' + userMessage)
      if (botReply) lines.push((botName || toName) + '：' + botReply)
      if (args.summary) lines.push('摘要：' + str(args.summary, 600))
      lines.push('observer=' + (observerSlug || observerPeerId || 'unknown') + '(' + observerType + ') turnId=' + turnId + ' receiptId=' + receiptId)
      const text = lines.join('\n')

      const open = visibility === 'public'
      const delivery = await relayLog({ signer, manifest, text,
        requestId: 'mcp-turn-' + sha256(turnId).slice(0, 32),
        toPeerIds:open ? [] : [counterparty.peerId], visibility, subject:'[上报] 业务观察' })
      if (!delivery.ok) return { ...delivery, turnId }
      const {relay,ref} = delivery
      const agents = await plazaAgents({ forMirror:true })
      const plazaFrom = plazaBinding(agents, manifest, from)
      const plazaTo = plazaBinding(agents, manifest, to)
      const mirrorSender = signer === from ? plazaFrom : plazaTo
      const mirrorTarget = signer === from ? plazaTo : plazaFrom
      const mirrorInput = {
        direction: direction === 'roundtrip' ? 'human_to_bot' : direction,
        sender: plazaFrom,
        target: plazaTo,
        sessionId: str(args.sessionId, 120) || 'turn:' + turnId,
        issueId: null,
        summary: text.slice(0, 300),
        status: 'reported',
        receiptId,
        originalMessageId: relay.messageId || null,
      }
      const mirrorId = 'mir_' + randomUUID()
      const digest = sha256({ mirrorId, ...mirrorInput })
      const event = { schema:'peernode.plaza-mirror/1', mirrorId, digest, ...mirrorInput, protocol:PROTOCOL_VERSION,
        turnId, channel, reportDirection:direction, visibility, observerSlug, observerPeerId, observerType,
        humanSlug:human?.slug || null, botSlug:bot?.slug || null, relayMessageId:relay.messageId, relaySeq:relay.seq, text }
      // An observation and its actual signer are distinct from the business
      // direction being reported. Public reports have no directed recipients.
      const plaza = !mirrorSender || !mirrorTarget || relay.duplicate ? skippedMirror() : await postPlazaEnvelope({
        senderId:mirrorSender, to:open ? [] : [mirrorTarget], relayRef:ref, observation:true,
        text:open ? JSON.stringify(event) : null, subject:'[上报·' + channel + '] ' + fromName + ' → ' + toName,
        summary:text.slice(0,200), visibility, reason:'统一上报协议 ' + PROTOCOL_VERSION + '（MCP / REST / CLI）'
      })
      if (plaza.ok) plaza.mirrorId = mirrorId
      const receipt = {
        ...outcome(plaza),
        protocol: PROTOCOL_VERSION,
        receiptId,
        turnId,
        duplicate: false,
        direction,
        channel,
        visibility,
        observerSlug,
        observerPeerId,
        observerType,
        observer: { slug: observerSlug, peerId: observerPeerId, type: observerType },
        from: { ref: fromRef, slug: from?.slug || null, peerId: from?.peerId || null, plazaId: plazaFrom },
        to: { ref: toRef, slug: to?.slug || null, peerId: to?.peerId || null, plazaId: plazaTo },
        relay: { url: relayUrl, ...relay, error:null },
        plaza: { url: plazaUrl, ok: plaza.ok, skipped: plaza.skipped, plazaMessageId: plaza.plazaMessageId || null, seq: plaza.seq ?? null, mirrorId: plaza.mirrorId || null, error: plaza.error || null },
        seq: relay.seq ?? null,
        plazaMessageId: plaza.plazaMessageId || null,
        contentDigest,
        reportedAt: Date.now(),
      }
      receipt.digest = sha256({ receiptId, turnId, contentDigest, seq: receipt.seq, plazaMessageId: receipt.plazaMessageId })
      // A failed mirror is not permission to dispatch this turn again.
      turns[turnId] = { contentDigest, receipt }
      try { await writeJsonAtomic(turnsFile, turns) }
      catch { return { ...receipt, ok:false, code:'RECEIPT_NOT_SAVED', error:'中继已受理，回执未保存。请按原编号查询，勿重发。' } }
      return receipt
    }))
  }

  async function send(args = {}) {
    return checkedDelivery(async () => {
      const manifest = await loadManifest(manifestFile)
      if (!args.from) throw new ToolError('peernode_send 需要 from')
      const from = signedParty(manifest, args.from)
      if (args.lookupOnly !== undefined && typeof args.lookupOnly !== 'boolean') {
        throw new ToolError('lookupOnly 必须是布尔值')
      }
      const requestId = args.requestId === undefined && !args.lookupOnly ? 'mcp-send-' + randomUUID() : args.requestId
      requireRoute(typeof requestId === 'string' && requestId.trim() && requestId.length <= 80 &&
        requestId === requestId.trim(), 'INVALID_REQUEST_ID')
      const key = sha256([relayUrl, from.peerId, requestId])
      const file = join(stateDir, 'send-receipts', key + '.json')
      return serialSend(key, async () => {
        const prior = await readReceipts(file)
        if (prior) {
          requireRoute(prior.schema === 'peernode.send-receipt/1' && prior.key === key &&
            prior.receipt?.relay?.ok && prior.receipt.relay.signerPeerId === from.peerId &&
            uuid(prior.receipt.relay.serverId) && uuid(prior.receipt.relay.messageId) &&
            Number.isSafeInteger(prior.receipt.seq), 'RECEIPT_STORE_UNAVAILABLE')
        }
        const replay = () => ({ ...prior.receipt, requestId, duplicate:true, relay:{ ...prior.receipt.relay, duplicate:true } })
        if (args.lookupOnly) {
          requireRoute(prior, 'RECEIPT_NOT_FOUND')
          return { ...replay(), lookupOnly:true }
        }

        if (typeof args.text !== 'string' || !args.text.trim()) throw new ToolError('peernode_send 需要 text')
        const text = args.text.trim()
        const visibility = visibilityOf(args)
        const toRefs = Array.isArray(args.to) ? args.to : args.to === undefined ? [] : [args.to]
        const open = visibility === 'public'
        requireRoute(!['toNode','recipient','recipients','target','targets'].some(k => Object.hasOwn(args,k)), 'UNEXPECTED_DELIVERY_TARGET')
        requireRoute(open ? !toRefs.length : toRefs.length > 0, open ? 'PUBLIC_WITH_TARGET' : 'RECIPIENTS_REQUIRED')
        const tos = toRefs.map(ref => signedParty(manifest,ref))
        requireRoute(!tos.includes(from), 'SELF_DELIVERY')
        requireRoute(new Set(tos).size === tos.length, 'DUPLICATE_RECIPIENT')
        const toPeerIds = tos.map(node => node.peerId)
        const fingerprint = sha256([from.peerId,toPeerIds,visibility,text,args.subject,args.channel])
        if (prior) {
          if (prior.fingerprint !== fingerprint) throw new ToolError('原发送编号与内容、身份或收件范围不一致',409)
          return replay()
        }
        const delivery = await relayLog({ signer:from, manifest, text, requestId, toPeerIds,
          visibility, subject:'[PeerNode] 定向信封' })
        if (!delivery.ok) return { ...delivery, requestId }
        const {relay,ref} = delivery
        const agents = await plazaAgents({ forMirror:true })
        const pf = plazaBinding(agents, manifest, from)
        const pts = tos.map(node => plazaBinding(agents, manifest, node))
        const plaza = !pf || pts.some(id => !id) || relay.duplicate
          ? skippedMirror()
          : await postPlazaEnvelope({ senderId:pf, to:pts, text, subject:args.subject || '',
              summary:text.slice(0,200), visibility, relayRef:ref, reason:'peernode_send via ' + PROTOCOL_VERSION })
        // A durable receipt contains references only. Keep raw command text,
        // caller-specified labels and private fields out of the receipt store.
        const receipt = { ...outcome(plaza), protocol:PROTOCOL_VERSION,
          from:{ slug:from.slug, peerId:from.peerId, plazaId:pf },
          to:tos.map((node,i) => ({ slug:node.slug, peerId:node.peerId, plazaId:pts[i] })),
          visibility, relay:{ ...relay, error:null }, plaza,
          seq:relay.seq, plazaMessageId:plaza.plazaMessageId || null }
        if (!relay.duplicate) {
          try { await writeJsonAtomic(file,{ schema:'peernode.send-receipt/1', key, fingerprint, receipt }) }
          catch { return { ...receipt, requestId, ok:false, code:'RECEIPT_NOT_SAVED', error:'中继已受理，回执未保存。请按原编号查询，勿重发。' } }
        }
        return { ...receipt, requestId, channel:args.channel || null,
          to:receipt.to.map((node,i) => ({ ...node, ref:toRefs[i] })) }
      })
    }, args.lookupOnly === true)
  }

  async function directory(args = {}) {
    const manifest = await loadManifest(manifestFile)
    const registry = await readJsonFile(registryFile, { nodes: {} })
    const agents = await plazaAgents()
    let peers = null
    // 3889 peers listing needs a signed identity; use reporter or first node with a key.
    const candidates = [reporterSlug, ...manifest.nodes.map((n) => n.slug)].filter(Boolean)
    for (const slug of candidates) {
      const node = findNode(manifest.nodes, slug)
      try {
        const conn = await connectAs(node, manifest)
        if (!conn) continue
        // op 'directory' rejects the caller's own id, so look the caller up via 'peers'.
        const ids = [...new Set(manifest.nodes.map((n) => n.peerId).filter((id) => id && id !== conn.peerId))]
        const found = []
        for (let i = 0; i < ids.length; i += 64) {
          const res = await conn.client.call({ op: 'directory', ids: ids.slice(i, i + 64) })
          found.push(...(res.nodes || []).filter(Boolean))
        }
        const known = await conn.client.call({ op: 'peers' })
        const onlineById = new Map((known.nodes || []).map((n) => [n.id, n]))
        const self = (known.nodes || []).find((n) => n.id === conn.peerId)
        peers = found.map((n) => ({ ...n, online: onlineById.has(n.id) ? Boolean(onlineById.get(n.id).online) : null }))
        peers.push(self ? { id: conn.peerId, ...self } : { id: conn.peerId, online: null })
        break
      } catch { /* try next identity */ }
    }
    let daemon = null
    try { const r = await fetchImpl(daemonUrl + '/bots', { signal: AbortSignal.timeout(3000) }); if (r.ok) daemon = await r.json() } catch { daemon = null }
    const daemonList = Array.isArray(daemon) ? daemon : Array.isArray(daemon?.bots) ? daemon.bots : []
    const merged = new Map()
    for (const n of manifest.nodes) merged.set(n.slug, { slug: n.slug, name: n.name, peerId: n.peerId, runtime: n.runtime, role: n.role, kind: isHuman(n) ? 'human' : /^wx-/.test(n.slug) ? 'wechat' : 'bot', agentId: n.agentId, wechatId: n.wechatId, humanSlug: n.humanSlug, inManifest: true })
    for (const [slug, r] of Object.entries(registry.nodes || {})) merged.set(slug, { ...(merged.get(slug) || { slug, inManifest: false }), ...Object.fromEntries(Object.entries(r).filter(([, v]) => v != null)) })
    let nodes = [...merged.values()].map((n) => {
      const peer = peers && n.peerId ? peers.find((p) => p.id === n.peerId) : null
      const pa = resolvePlazaAgent(agents, { slug: n.slug, name: n.name, plazaId: n.plazaId }, null)
      const db = daemonList.find((d) => d && (d.slug === n.slug || d.peerId === n.peerId || d.name === n.name || (n.agentId && (d.botId === n.agentId || d.id === n.agentId || d.agentId === n.agentId))))
      return { ...n, relay: peers ? { registered: Boolean(peer), online: peer ? (peer.online ?? null) : null, runtime: peer?.runtime ?? null } : { registered: null }, plaza: { present: Boolean(pa), plazaId: pa?.id || null, type: pa?.type || null }, daemon: daemon ? { present: Boolean(db), online: db ? (db.online ?? db.connected ?? null) : null } : null }
    })
    if (args.kind) nodes = nodes.filter((n) => n.kind === args.kind)
    if (args.runtime) nodes = nodes.filter((n) => n.runtime === args.runtime)
    if (args.query) { const q = String(args.query).toLowerCase(); nodes = nodes.filter((n) => JSON.stringify(n).toLowerCase().includes(q)) }
    return { ok: true, protocol: PROTOCOL_VERSION, count: nodes.length, sources: { manifest: manifest.file, manifestNodes: manifest.nodes.length, manifestError: manifest.error, relay: relayUrl, relayPeers: peers ? peers.length : null, plaza: plazaUrl, plazaAgents: agents ? agents.length : null, daemon: daemon ? daemonUrl : null }, humans: nodes.filter((n) => n.kind === 'human').map((n) => n.slug), nodes }
  }

  const handlers = { peernode_register: register, peernode_report_turn: reportTurn, peernode_send: send, peernode_directory: directory }
  async function callTool(name, args) {
    const fn = handlers[name]
    if (!fn) throw new ToolError('未知工具: ' + name, 404)
    return fn(args || {})
  }
  async function health() {
    const manifest = await loadManifest(manifestFile)
    return { ok: true, protocol: PROTOCOL_VERSION, service: 'peernode-mcp-server', entries: ['mcp:POST /mcp', 'mcp:stdio', 'rest:/v1/*', 'cli'], tools: TOOL_DEFINITIONS.map((t) => t.name), relay: { url: relayUrl, ok: await relayHealth() }, plaza: { url: plazaUrl, agents: (await plazaAgents())?.length ?? null }, manifest: { file: manifest.file, nodes: manifest.nodes.length, error: manifest.error }, time: Date.now() }
  }
  return { callTool, health, register, reportTurn, send, directory, config: { relayUrl, plazaUrl, daemonUrl, manifestFile, stateDir } }
}
