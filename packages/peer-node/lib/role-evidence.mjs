// Derive flags from the relay's request namespace, never from text, a
// speaker name or a client-supplied claim about execution.
import { check } from './store.mjs'
import { uuid, opaque } from './order-wire.mjs'

export function messageFlags(requestId) {
  if (typeof requestId !== 'string') return {}
  if (/^(?:pee1-(?:triage-)?receipt-|ddm-receipt-)/.test(requestId)) return { receipt:true }
  if (requestId.startsWith('ddm-')) return { transfer:true }
  if (requestId.startsWith('plaza3888-')) return { bridged:true }
  if (/^(?:bn32|pn32)-order-/.test(requestId)) return { orderRequest:true }
  if (/^(?:bn32|pn32)-result-/.test(requestId)) return { orderResponse:true }
  return {}
}

const flag = (message, name) => message[name] === true || messageFlags(message.requestId)[name] === true
const validId = id => typeof id === 'string' && uuid.test(id)
const address = value => typeof value === 'string' && /^n_[\w-]{43}$/.test(value)
const single = m => m?.mode === 'private' && Array.isArray(m.to) && m.to.length === 1 &&
  address(m.from) && address(m.to[0]) && m.from !== m.to[0] && validId(m.id) &&
  Number.isSafeInteger(m.at) && m.at > 0 && Number.isSafeInteger(m.seq) && m.seq > 0 &&
  typeof m.channel === 'string' && !!m.channel

function category(m) {
  if (!single(m)) return 'other'
  if (flag(m,'receipt') || m.payloadSchema === 'peernode.receipt/1') return 'receipt'
  if (flag(m,'transfer') || flag(m,'bridged')) return 'transfer'
  if (flag(m,'orderRequest')) return flag(m,'orderResponse') || m.parentId ? 'other' : 'order-request'
  if (flag(m,'orderResponse')) return 'order-result'
  return m.parentId ? 'response' : 'direct'
}

export function classifyPeerMessage(message, original) {
  let kind = category(message)
  const acked = single(message) && message.hops?.length === 1 &&
    message.hops[0]?.target === message.to[0] &&
    Number.isSafeInteger(message.hops[0].ackedAt) && message.hops[0].ackedAt >= message.at
  let linked = false
  if (kind === 'order-result' || kind === 'response') {
    const root = category(original)
    linked = (kind === 'order-result' ? root === 'order-request' : root === 'direct') &&
      message.parentId === original.id && message.id !== original.id && message.channel === original.channel &&
      message.seq > original.seq && message.at >= original.at &&
      message.from === original.to[0] && message.to[0] === original.from
    if (!linked) kind = 'unverified-response'
    else if (kind === 'response') kind = 'reply-candidate'
  }
  return { kind, linked, acked:!!acked, executionConfirmed:false }
}

// Caller provides an already authorized decoded body and the exact issued
// order. A matching result is evidence of a signed response, not a model run.
export function verifyRoleResult({ original, message, text, taskId, orderRevision }) {
  const proof = classifyPeerMessage(message, original)
  check(proof.kind === 'order-result' && proof.linked && original.channel === 'plaza' &&
    typeof text === 'string' && text.length <= 8000, '缺少原单的定向结果', 409)
  let body
  try { body = JSON.parse(text) } catch { check(false, '无效的结果正文') }
  check(body?.type === 'ORDER_RESULT' && typeof taskId === 'string' && opaque.test(taskId) &&
    body.orderId === taskId && Number.isSafeInteger(orderRevision) && orderRevision > 0 &&
    body.revision === orderRevision && typeof body.text === 'string' && body.text.trim() &&
    Object.keys(body).every(k=>['type','orderId','revision','text'].includes(k)),
  '结果与工单编号或版本不符', 409)
  return { ...proof, taskId, orderRevision, messageId:message.id, originalId:original.id }
}
