// Trusted host API over PeerNode's existing signed client. No implicit meet,
// credentials, enrollment, listener, polling loop, model invocation or fallback.
import { createHash } from 'node:crypto'
import { directLetter, opaque, parseOrder, uuid } from './order-wire.mjs'
import { check } from './store.mjs'

const schema = 'peernode.role-task/1'
const digest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const sid = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const address = value => typeof value === 'string' && /^n_[\w-]{43}$/.test(value)
const label = value => typeof value === 'string' && value.length <= 96 &&
  /^[\p{L}\p{N}][\p{L}\p{N} ._、·，（）()-]*$/u.test(value)
const reference = value => typeof value === 'string' && opaque.test(value)
const maxHops = 5
// Deployed relay entries can have kind=bot even for a transport service.
// A host/relay/remote-control record is never a role assignment.
const nonDispatchRuntimes = new Set(['vm', 'host', 'device', 'remote-control', 'relay', 'signer',
  'virtual-machine', 'machine', 'historical-probe', 'paymentgo-grokbuild', 'memosea',
  'Den Den Mushi · 电话虫', 'Grok Bot · Mac 签名端', 'Node.js (isolated signer)',
  'Node.js + Freehand (isolated)', 'MemoSea 本机采集器'])

export function isTechnicalRuntime(runtime) {
  return nonDispatchRuntimes.has(runtime)
}

// For an existing signed node without a verified native session. The two
// namespaces stay distinct until a trusted adapter proves an association.
export function signedBotId(serverId, peerId) {
  check(typeof serverId === 'string' && serverId.length > 0 && serverId.length <= 256 &&
    address(peerId), '需要核实过的中继和地址')
  return digest(['peernode.signed-bot/1', serverId, peerId])
}

function fields(data, names) {
  check(data && Object.getPrototypeOf(data) === Object.prototype &&
    Object.keys(data).every(k => names.includes(k)), '工单字段无效')
}

function bindingsByAddress(bindings) {
  check(Array.isArray(bindings), '需要本次核实的身份映射')
  const roster = new Map(), ids = new Set()
  for (const row of bindings) {
    const { sid: key, address: peerId, role, kind } = row
    check(sid(key) && address(peerId) && label(role) && ['agent', 'memory', 'service'].includes(kind),
      '需要独立参与者或服务地址，设备不能收件')
    check(row.revision == null || (Number.isSafeInteger(row.revision) && row.revision > 0), '角色版本无效')
    check(!roster.has(peerId) && !ids.has(key), '身份或签名地址重复', 409)
    ids.add(key)
    roster.set(peerId, Object.freeze({ sid: key, address: peerId, role, kind, revision: row.revision ?? null,
      restricted: kind !== 'agent' || row.source === 'history' || row.restricted === true ||
        row.signerOnly === true || isTechnicalRuntime(row.runtime) ||
        row.paused === true || row.archived === true }))
  }
  return roster
}

// Also used for read-only inspection against the owner's actual contact list.
// Presence is evidence about transport, never about the underlying model.
export function matchRolePeers(bindings, contacts, self) {
  const roster = bindingsByAddress(bindings)
  const result = new Map()
  for (const { id, kind, runtime, online, canWake } of contacts) {
    const entry = roster.get(id)
    if (!entry || id === self || kind !== 'bot') continue
    check(!result.has(id), '名册中有重复身份', 409)
    result.set(id, { ...entry, restricted: entry.restricted || isTechnicalRuntime(runtime), relayOnline: online === true,
      canWake: typeof canWake === 'boolean' ? canWake : null })
  }
  return [...result.values()]
}

function select(peers, role, toSid) {
  check(label(role) && (toSid === undefined || sid(toSid)), '请指定角色和有效身份')
  const matches = peers.filter(p => !p.restricted && p.role === role && (!toSid || p.sid === toSid))
  check(matches.length, '没有匹配且获准联系的角色', 404)
  check(matches.length === 1, '角色匹配多位成员，请指定收件身份', 409)
  return Object.freeze(matches[0])
}

function validateTask(value, from, to, serverId) {
  fields(value, ['schema', 'taskId', 'role', 'task', 'toSid', 'toRevision', 'via', 'previous'])
  check(value.schema === schema && reference(value.taskId) && label(value.task) &&
    value.toSid === to.sid && value.toRevision === to.revision && value.role === to.role,
    '信件的身份、任务或角色版本不匹配', 409)
  const { via, previous } = value
  check(Array.isArray(via) && via.length >= 1 && via.length <= maxHops &&
    via.every(sid) && new Set(via).size === via.length &&
    via.at(-1) === digest([serverId, from.address]) && !via.includes(digest([serverId, to.address])) &&
    (via.length === 1 ? previous === null : sid(previous)), '工单转发路径无效', 409)
}

// Format only a body that the viewer is already permitted to see. This is
// presentation, never an instruction, receipt, proof of execution or import.
export function communicationText(text) {
  if (typeof text !== 'string' || text.length > 8000) return text
  try {
    const order = JSON.parse(text)
    if (order?.type === 'ORDER_RESULT' && reference(order.orderId) && typeof order.text === 'string')
      return ['任务答复 ' + order.orderId, order.text].join('\n')
    if (order?.type !== 'ORDER' || order.action !== 'create') return text
    const value = JSON.parse(order.text)
    if (value?.schema === schema && reference(value.taskId) && order.orderId === value.taskId &&
      label(value.task) && label(value.role)) {
      return [(value.previous ? '任务转发 ' : '任务分派 ') + value.taskId, '角色为' + value.role, value.task].join('\n')
    }
  } catch { /* Ordinary message or a redacted body. */ }
  return text
}

export function createRoleMailbox({ client, serverId, bindings, desk, authorize = () => false, readVisible }) {
  check(typeof serverId === 'string' && serverId && client?.info?.serverId === serverId &&
    client.info.orderProtocol === 1 && typeof authorize === 'function', '中继或工单接口不匹配', 409)
  const roster = bindingsByAddress(bindings)
  check(bindings.every(b => b.serverId === undefined || b.serverId === serverId), '名册与中继不匹配', 409)
  const me = roster.get(client.id)
  check(me && !me.restricted, '未核实当前代理的签名地址', 403)
  const permitted = new Set([...roster.values()].filter(p => !p.restricted && p !== me).map(p => p.address))
  const signed = () => check(client.id === me.address && client.info.serverId === serverId &&
    client.info.orderProtocol === 1, '签名客户端已变更', 409)
  async function requireApproval(request) {
    check(await authorize(Object.freeze(request)) === true, '本次信件操作未授权', 403)
    signed()
  }
  async function discover() {
    signed()
    const { nodes } = await client.call({ op: 'peers' })
    return matchRolePeers([...roster.values()], nodes, me.address)
  }
  const eligible = m => directLetter(m, me.address, permitted) && !m.receipt && !m.parentId &&
    m.channel === 'plaza' && typeof m.id === 'string' && uuid.test(m.id)

  async function pending({ after = 0, limit = 100 } = {}) {
    signed()
    check(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) &&
      limit >= 1 && limit <= 300, '无效的信箱分页参数')
    const { messages, more } = await client.call({ op: 'inbox', after, limit })
    return { after: messages.at(-1)?.seq ?? after, more,
      candidates: messages.filter(eligible).map(m => ({ messageId: m.id, fromSid: roster.get(m.from).sid })) }
  }

  // Only the host can call this. A viewer must already have access to the
  // original message. A message id and group membership grant no read right.
  function visiblePair(message) {
    if (message?.mode !== 'private' || message.to?.length !== 1 || !message.sealed ||
        message.channel !== 'plaza' || !uuid.test(message.id)) return null
    const from = roster.get(message.from), to = roster.get(message.to[0])
    if (!from || !to || from === to || from.restricted || to.restricted || (from !== me && to !== me)) return null
    return { from, to, messageId: message.id, seq: message.seq, at: message.at }
  }
  async function flow({ after = 0, limit = 50 } = {}) {
    check(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 100,
      '无效的信息流分页')
    await requireApproval({ action:'flow', stage:'index', viewer:me, after, limit })
    const page = await client.call({ op:'feed', view:'private', channel:'plaza', after, limit })
    const entries = []
    for (const message of page.messages) {
      const pair = visiblePair(message)
      if (!pair || await authorize({ action:'flow', stage:'metadata', viewer:me, ...pair }) !== true) continue
      entries.push({ messageId:pair.messageId, seq:pair.seq, at:pair.at, fromSid:pair.from.sid,
        toSid:pair.to.sid, parentId:message.parentId ?? null,
        acked:message.hops?.some(h => h.target === pair.to.address && h.ackedAt != null) === true })
    }
    signed()
    return { entries, more:page.more, after:page.messages.at(-1)?.seq ?? after }
  }
  async function flowBody(messageId) {
    check(typeof readVisible === 'function' && typeof messageId === 'string' && uuid.test(messageId),
      '未接入获准的正文读取器', 403)
    await requireApproval({ action:'flow', stage:'select', viewer:me, messageId })
    const { message } = await client.call({ op:'message', id:messageId })
    const pair = visiblePair(message)
    check(pair && message.id === messageId, '原信不可见', 403)
    await requireApproval({ action:'flow', stage:'body', viewer:me, ...pair })
    const entry = await readVisible({ serverId, viewer:me, ...pair })
    signed()
    if (entry?.messageId !== messageId || typeof entry.text !== 'string') return { missing:true }
    await requireApproval({ action:'flow', stage:'display', viewer:me, ...pair })
    return { messageId, text:entry.redacted ? entry.text : communicationText(entry.text),
      redacted:entry.redacted === true }
  }

  async function readTask(messageId, action) {
    signed()
    check(typeof messageId === 'string' && uuid.test(messageId), '需要原信编号')
    const { message } = await client.call({ op: 'message', id: messageId })
    check(eligible(message) && message.id === messageId, '仅接收获准的单人专用工单', 403)
    const from = roster.get(message.from)
    await requireApproval({ action, stage: 'read', from, to: me, messageId })
    const order = parseOrder(await client.read(message))
    check(order.action === 'create', '需要新建角色工单')
    let data
    try { data = JSON.parse(order.text) } catch { check(false, '不是角色工单') }
    validateTask(data, from, me, serverId)
    check(order.orderId === data.taskId, '原单编号不匹配', 409)
    return { data, from }
  }

  async function receive(messageId) {
    check(typeof desk?.intake === 'function', '需提供该签名信箱的持久工单库')
    const { data, from } = await readTask(messageId, 'receive')
    const { taskId, role, task } = data
    await requireApproval({ action: 'receive', stage: 'intake', from, to: me, messageId, taskId, role, task })
    // The existing desk rechecks the signed envelope, commits then acknowledges.
    const result = await desk.intake(messageId)
    check(result?.order?.orderId === taskId, '未确认工单入库', 409)
    return { messageId, fromSid: from.sid, toSid: me.sid, taskId, role, order: result.order }
  }

  async function deliver(input, forwarding) {
    fields(input, [forwarding ? 'messageId' : 'taskId', 'role', 'task', 'toSid'])
    const { role, task, toSid, messageId, taskId: suppliedId } = input
    check(label(task) && (forwarding || reference(suppliedId)), '需要可共享的任务短说明和任务编号')
    const to = select(await discover(), role, toSid)
    const action = forwarding ? 'forward' : 'dispatch'
    const original = forwarding ? await readTask(messageId, action) : null
    const taskId = original ? original.data.taskId : suppliedId
    const value = {
      schema, taskId, role, task, toSid: to.sid, toRevision: to.revision,
      via: [...(original?.data.via ?? []), digest([serverId, me.address])],
      previous: original ? digest([serverId, messageId]) : null,
    }
    validateTask(value, me, to, serverId)
    await requireApproval({ action, stage: 'send', from: me, to, messageId, taskId, role, task })
    // Stable per sender and task. Reusing a task ID for a different target or
    // different content is rejected by the relay and sendOrder, even after restart.
    const requestId = digest([schema, serverId, me.address, taskId])
    const order = { type: 'ORDER', action: 'create', orderId: taskId, text: JSON.stringify(value) }
    const { message, duplicate } = await client.sendOrder({ to: to.address, order, requestId })
    check(message?.from === me.address && message.mode === 'private' && message.orderRequest === true &&
      message.to?.length === 1 && message.to[0] === to.address && uuid.test(message.id) &&
      Number.isSafeInteger(message.seq) && message.seq > 0, '投递结果待核对', 409)
    return { taskId, fromSid: me.sid, toSid: to.sid, messageId: message.id, seq: message.seq, duplicate: !!duplicate }
  }

  const binding = Object.freeze({ ...me, serverId })
  return Object.freeze({ binding, discover, pending, receive, flow, flowBody,
    dispatch: input => deliver(input, false), forward: input => deliver(input, true) })
}
