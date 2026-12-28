import { publicIdentity, seal, unseal, signRequest, verifyRequest, verifyIdentity } from './identity.js'
import { isOrderId } from './protocol.js'

const address = value => typeof value === 'string' && /^n_[\w-]{43}$/.test(value)
const uuid = value => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(value)
const label = value => typeof value === 'string' && value.length <= 100 && value.trim() === value && !!value
const revisionOf = (value, min) => Number.isSafeInteger(value) && value >= min && value <= 512

function check(condition, message = '跨端看板记录与派单不一致') {
  if (!condition) throw new Error(message)
}

// Snapshot before yielding. Comparing the signed JSON, rather than randomized
// envelopes, makes a retry insensitive to object key order.
function canonical(value, depth = 0) {
  check(depth < 24, '看板进度嵌套过深')
  if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1))
  if (value && typeof value === 'object') {
    check([Object.prototype, null].includes(Object.getPrototypeOf(value)), '看板进度须为 JSON 对象')
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k], depth + 1)]))
  }
  check(value === null || ['boolean', 'string'].includes(typeof value) || Number.isFinite(value), '看板进度含无效值')
  return value
}

function content(payload) {
  check(payload && typeof payload === 'object' && !Array.isArray(payload), '看板进度须为 JSON 对象')
  const data = JSON.stringify(canonical(payload))
  check(new TextEncoder().encode(data).length <= 22000, '看板进度过长')
  return data
}

// The browser and host use the same signed transport. Only explicit boardMail
// creates a progress channel. Supports neither public nor group assignments.
export function createBoardClient(identity, { serverId, boardProtocol }, call) {
  const me = identity.id
  const bindings = new Map()
  function ready(signal) {
    signal?.throwIfAborted()
    check(boardProtocol === 1, '请先升级中继以支持跨端任务看板')
    check(identity.id === me && address(me))
  }

  async function peer(id, signal) {
    const { nodes } = await call({ op: 'directory', ids: [id] }, { signal })
    check(Array.isArray(nodes) && nodes.length === 1 && nodes[0]?.id === id)
    await verifyIdentity(nodes[0])
    return nodes[0]
  }

  function bind(messageId, { sender, target, runtime, revision, closed }) {
    check(uuid(messageId) && address(sender) && address(target) && sender !== target &&
      (sender === me || target === me) && label(runtime) && revisionOf(revision, 0) && typeof closed === 'boolean')
    const binding = { messageId, sender, target, runtime }
    const prior = bindings.get(messageId)
    if (prior) check(prior.sender === sender && prior.target === target && prior.runtime === runtime)
    else bindings.set(messageId, binding)
    return { ...binding, revision, closed }
  }

  async function send({ to, text, requestId, runtime, channel = 'plaza' }, { signal } = {}) {
    ready(signal)
    check(address(to) && to !== me && label(runtime) && label(channel) && label(requestId) && !isOrderId(requestId) &&
      typeof text === 'string' && text.trim() && text.length <= 8000, '请指定单一助手、运行时、发送编号及派单正文')
    const sealed = await seal(text, [publicIdentity(identity), await peer(to, signal)])
    const result = await call({ op: 'boardMail', mode: 'private', to: [to], channel, requestId, runtime, sealed }, { signal })
    const { message } = result
    check(message?.mode === 'private' && message.channel === channel && !message.parentId &&
      message.from === me && message.to?.length === 1 && message.to[0] === to && message.boardRuntime === runtime)
    check(await unseal(message.sealed, identity, [me, to]) === text, '发送编号已用于其他信件')
    bind(message.id, { sender: me, target: to, runtime, revision: 0, closed: false })
    return result
  }

  async function state(op, messageId, { signal } = {}) {
    ready(signal)
    check(uuid(messageId))
    const result = await call({ op, messageId }, { signal })
    check(result.messageId === messageId && (op !== 'boardClose' || result.closed))
    return bind(messageId, result)
  }

  async function decode({ messageId, sender, target, runtime }, signer, row) {
    const { at, eventId, revision, sealed } = row
    check(uuid(eventId) && Number.isSafeInteger(at) && at > 0 && sealed?.ciphertext?.length <= 44000)
    const signed = await unseal(sealed, identity, [target, sender])
    // The event was authenticated by the relay at publication. Its inner
    // signature binds the task and peers even when read after a disconnection.
    const { from, body } = await verifyRequest(signed, serverId, id => id === target ? signer : null, at)
    check(from === target && body.op === 'boardEvent' && body.sender === sender && body.target === target &&
      body.messageId === messageId && body.runtime === runtime && body.eventId === eventId && body.revision === revision)
    content(body.payload)
    return { at, eventId, revision, payload: body.payload }
  }

  async function push({ messageId, revision, eventId, payload }, { signal } = {}) {
    ready(signal)
    check(uuid(eventId) && revisionOf(revision, 1))
    const data = content(payload)
    const ref = await state('boardInfo', messageId, { signal })
    const { sender, target, runtime } = ref
    // A lost acknowledgement can be reconciled after close. For a revision
    // already present ask only for the original envelope, with no new content.
    const lookup = revision <= ref.revision
    check(target === me && (lookup || (!ref.closed && revision === ref.revision + 1)))
    const recipient = await peer(sender, signal)
    const signed = await signRequest(identity, serverId, {
      op: 'boardEvent', messageId, sender, target, runtime, revision, eventId, payload: lookup ? {} : JSON.parse(data),
    })
    const mine = publicIdentity(identity)
    const sealed = await seal(signed, [mine, recipient])
    check(sealed.ciphertext.length <= 44000, '看板进度过长')
    const result = await call({ op: 'boardPush', messageId, revision, eventId, sealed }, { signal })
    check(result.messageId === messageId && result.revision === revision && result.eventId === eventId &&
      typeof result.duplicate === 'boolean' && (!lookup || result.duplicate))
    if (result.duplicate) {
      const previous = await decode(ref, mine, result)
      check(content(previous.payload) === data, '看板事件编号已用于其他内容')
    }
    return { messageId, revision, eventId, duplicate: result.duplicate }
  }

  async function pull({ messageId, after = 0, limit = 16 }, { signal } = {}) {
    ready(signal)
    check(uuid(messageId) && revisionOf(after, 0) && Number.isSafeInteger(limit) && limit >= 1 && limit <= 50)
    const page = await call({ op: 'boardPull', messageId, after, limit }, { signal })
    check(page.messageId === messageId && page.sender === me)
    const ref = bind(messageId, page)
    check(Array.isArray(page.events) && page.events.length === Math.min(ref.revision - after, limit))
    const signer = page.events.length ? await peer(ref.target, signal) : null
    const events = []
    const ids = new Set()
    for (const row of page.events) {
      signal?.throwIfAborted()
      check(row.revision === after + events.length + 1 && !ids.has(row.eventId))
      ids.add(row.eventId)
      events.push(await decode(ref, signer, row))
    }
    return { ...ref, events }
  }

  return Object.freeze({
    send, push, pull,
    info: (messageId, options) => state('boardInfo', messageId, options),
    close: (messageId, options) => state('boardClose', messageId, options),
  })
}
