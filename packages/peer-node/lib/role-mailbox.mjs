// Trusted host API over PeerNode's existing signed client. No implicit meet,
// credentials, enrollment, listener, polling loop, model invocation or fallback.
import { createHash } from 'node:crypto'
import { directLetter, opaque, parseOrder, uuid } from './order-wire.mjs'
import { check } from './store.mjs'
import { classifyPeerMessage } from './role-evidence.mjs'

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
  'virtual-machine', 'machine', 'historical-probe', 'collector', 'service', 'gateway', 'transport'])

export function isTechnicalRuntime(runtime) {
  return typeof runtime === 'string' && (nonDispatchRuntimes.has(runtime.toLowerCase()) ||
    /(?:^|[ .·(-])(?:signer|isolated|collector|签名端|本机采集器)(?:[ )]|$)/i.test(runtime))
}

// Local integration labels and unrecognized runtime names cannot authorize
// a new order. Other roles may still have a read-only session projection.
const agentRuntime = value => typeof value === 'string' &&
  /^(?:codex(?: cli| desktop)?|dsh(?: agentloop)?|claude(?: code)?|freehand|agent-cli|grok(?: build)?)$/i.test(value)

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
    roster.set(peerId, Object.freeze({ sid: key, address: peerId, role, kind, runtime: row.runtime, revision: row.revision ?? null,
      restricted: kind !== 'agent' || ['catalog','history','address-only','profile','signer'].includes(row.source) ||
        row.restricted !== false || row.revision == null ||
        row.signerOnly === true || !agentRuntime(row.runtime) || isTechnicalRuntime(row.runtime) ||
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
    result.set(id, { ...entry, restricted: entry.restricted || !agentRuntime(runtime) || isTechnicalRuntime(runtime), relayOnline: online === true,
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

function pairForOrder(serverId, from, to) {
  check(typeof serverId === 'string' && serverId.length > 0 &&
    [from,to].every(p => p && p.serverId === serverId), '工单中继不一致', 409)
  const pair = bindingsByAddress([from,to])
  check([...pair.values()].every(p => !p.restricted), '角色工单需要两个已分派且获准的身份', 403)
}

// Pure wire contract for hosts. Preparing a payload does not authorize or send it.
export function prepareRoleOrder({ serverId, from, to, taskId, task, prior }) {
  pairForOrder(serverId,from,to)
  if (prior) {
    check(typeof prior.messageId === 'string' && uuid.test(prior.messageId) &&
      prior.data?.taskId === taskId, '转发必须关联同一笔原单', 409)
    pairForOrder(serverId,prior.from,from)
    validateTask(prior.data, prior.from, from, serverId)
  }
  return encodePacket(serverId,from,to,taskId,task,prior)
}

// For the standalone DSH host with an already connected sender and an
// explicitly authorized exact destination. Serialization only. No routing,
// forwarding, version inference, role assignment or execution authority.
export function encodePinnedRoot({serverId,senderAddress,recipientAddress,toSid,toRevision,role,taskId,task}) {
  check(typeof serverId==='string' && serverId && address(senderAddress) && address(recipientAddress) &&
    senderAddress!==recipientAddress && sid(toSid) && Number.isSafeInteger(toRevision) &&
    toRevision>0 && label(role), '需要明确的已授权目标与角色版本',409)
  return encodePacket(serverId,{address:senderAddress},
    {address:recipientAddress,sid:toSid,revision:toRevision,role},taskId,task)
}

function encodePacket(serverId,from,to,taskId,task,prior) {
  const value = {
    schema, taskId, role:to.role, task, toSid:to.sid, toRevision:to.revision,
    via:[...(prior?.data.via ?? []), digest([serverId,from.address])],
    previous:prior ? digest([serverId,prior.messageId]) : null,
  }
  validateTask(value,from,to,serverId)
  const requestId = digest([schema,serverId,from.address,taskId])
  const order = { type:'ORDER', action:'create', orderId:taskId, text:JSON.stringify(value) }
  return { to:to.address, order, requestId }
}

export function parseRoleOrder({ serverId, from, to, text }) {
  pairForOrder(serverId,from,to)
  const order = parseOrder(text)
  check(order.action === 'create', '需要新建角色工单')
  let data
  try { data = JSON.parse(order.text) } catch { check(false, '不是角色工单') }
  validateTask(data, from, to, serverId)
  check(order.orderId === data.taskId, '原单编号不匹配', 409)
  return data
}

// Format only a body that the viewer is already permitted to see. This is
// presentation, never an instruction, receipt, proof of execution or import.
export function communicationText(text) {
  if (typeof text !== 'string' || text.length > 8000) return text
  try {
    const order = JSON.parse(text)
    if (order?.type === 'ORDER_RESULT' && reference(order.orderId) && typeof order.text === 'string')
      return ['工单结果内容 ' + order.orderId, order.text].join('\n')
    if (order?.type !== 'ORDER' || order.action !== 'create') return text
    const value = JSON.parse(order.text)
    if (value?.schema === schema && reference(value.taskId) && order.orderId === value.taskId &&
      label(value.task) && label(value.role)) {
      return [(value.previous ? '任务转发 ' : '任务分派 ') + value.taskId, '角色为' + value.role, value.task].join('\n')
    }
  } catch { /* Ordinary message or a redacted body. */ }
  return text
}

export function createRoleMailbox({ client, serverId, bindings, core, desk, authorize = () => false, readVisible }) {
  check(typeof serverId === 'string' && serverId && client?.info?.serverId === serverId &&
    client.info.orderProtocol === 1 && typeof authorize === 'function', '中继或工单接口不匹配', 409)
  const roster = bindingsByAddress(bindings)
  check(bindings.every(b => b.serverId === serverId), '名册与中继不匹配', 409)
  for (const [id,p] of roster) roster.set(id,Object.freeze({ ...p,serverId }))
  const me = roster.get(client.id)
  check(me && !me.restricted, '未核实当前代理的签名地址', 403)
  const permitted = new Set([...roster.values()].filter(p => !p.restricted && p !== me).map(p => p.address))
  const signed = () => {
    check(client.id === me.address && client.info.serverId === serverId &&
      client.info.orderProtocol === 1, '签名客户端已变更', 409)
    if (core) check(core.resolveTarget(me).role === me.role, '本机角色已变更', 409)
  }
  signed()
  function journal(stage, from, to, message, data) {
    if (!core) return 'not-configured'
    try {
      core.recordDelegation(me.sid, { serverId, stage, from, to, message,
        taskId:data.taskId, previous:data.previous })
      return 'recorded'
    } catch {
      // External delivery or intake is already committed. Do not resend it.
      return 'reconcile'
    }
  }
  async function requireApproval(request) {
    signed()
    check(await authorize(Object.freeze(request)) === true, '本次信件操作未授权', 403)
    signed()
  }
  async function discover() {
    await requireApproval({action:'discover',stage:'list',viewer:me})
    const { nodes } = await client.call({ op: 'peers' })
    signed()
    return matchRolePeers([...roster.values()], nodes, me.address).map(p => ({ ...p, serverId }))
  }
  const eligible = m => directLetter(m, me.address, permitted) &&
    m.channel === 'plaza' && classifyPeerMessage(m).kind === 'order-request'

  async function pending({ after = 0, limit = 100 } = {}) {
    signed()
    check(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) &&
      limit >= 1 && limit <= 300, '无效的信箱分页参数')
    await requireApproval({action:'pending',stage:'index',viewer:me,after,limit})
    const { messages, more } = await client.call({ op: 'inbox', after, limit })
    signed()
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
    const visible = new Map()
    for (const message of page.messages) {
      const pair = visiblePair(message)
      if (!pair || await authorize({ action:'flow', stage:'metadata', viewer:me, ...pair }) !== true) continue
      visible.set(message.id,{message,pair})
    }
    signed()
    const entries = [...visible.values()].map(({message,pair}) => ({
      messageId:pair.messageId, seq:pair.seq, at:pair.at, fromSid:pair.from.sid,
      toSid:pair.to.sid, parentId:message.parentId ?? null,
      ...classifyPeerMessage(message,visible.get(message.parentId)?.message),
    }))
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
    await requireApproval({ action, stage:'select', to:me, messageId })
    const { message } = await client.call({ op: 'message', id: messageId })
    check(eligible(message) && message.id === messageId, '仅接收获准的单人专用工单', 403)
    const from = roster.get(message.from)
    await requireApproval({ action, stage: 'read', from, to: me, messageId })
    const data = parseRoleOrder({serverId,from,to:me,text:await client.read(message)})
    signed()
    return { data, from, messageId, message }
  }

  async function receive(messageId) {
    check(typeof desk?.intake === 'function' && desk.binding?.address === me.address &&
      desk.binding.serverId === serverId, '需提供该签名信箱的持久工单库', 409)
    const { data, from, message } = await readTask(messageId, 'receive')
    const { taskId, role, task } = data
    await requireApproval({ action: 'receive', stage: 'intake', from, to: me, messageId, taskId, role, task })
    // The existing desk rechecks the signed envelope, commits then acknowledges.
    const result = await desk.intake(messageId)
    check(result?.order?.orderId === taskId, '未确认工单入库', 409)
    return { messageId, fromSid: from.sid, toSid: me.sid, toRevision:me.revision, taskId, role,
      order:result.order, delegation:journal('intake',from,me,message,data), executionConfirmed:false }
  }

  async function deliver(input, forwarding) {
    fields(input, [forwarding ? 'messageId' : 'taskId', 'role', 'task', 'toSid'])
    const { role, task, toSid, messageId, taskId: suppliedId } = input
    check(label(task) && (forwarding || reference(suppliedId)), '需要可共享的任务短说明和任务编号')
    const to = select(await discover(), role, toSid)
    const action = forwarding ? 'forward' : 'dispatch'
    const original = forwarding ? await readTask(messageId, action) : null
    const taskId = original ? original.data.taskId : suppliedId
    const packet = prepareRoleOrder({serverId,from:me,to,taskId,task,prior:original})
    await requireApproval({ action, stage: 'send', from: me, to, messageId, taskId, role, task })
    // Stable per sender and task. Reusing a task ID for a different target or
    // different content is rejected by the relay and sendOrder, even after restart.
    const { message, duplicate } = await client.sendOrder(packet)
    check(classifyPeerMessage(message).kind === 'order-request' && message.channel === 'plaza' &&
      message.from === me.address && message.to[0] === to.address, '投递结果待核对', 409)
    return { taskId, fromSid:me.sid, toSid:to.sid, toRevision:to.revision, messageId:message.id,
      seq:message.seq, duplicate:!!duplicate, executionConfirmed:false,
      delegation:journal('delivered',me,to,message,JSON.parse(packet.order.text)) }
  }

  const binding = Object.freeze({ ...me, serverId })
  return Object.freeze({ binding, discover, pending, receive, flow, flowBody,
    dispatch: input => deliver(input, false), forward: input => deliver(input, true) })
}
