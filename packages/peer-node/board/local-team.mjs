// This API belongs to the trusted host. Neither credentials, routing policy nor
// the team itself are passed to an executor. The only transport is PeerNode.
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { privateSqlitePath } from '../lib/fs-security.mjs'
import { uuid } from '../lib/order-wire.mjs'
import { isTechnicalRuntime } from '../lib/role-mailbox.mjs'
import { connect } from '../web/client.js'
import { publicIdentity, seal, unseal, verifyIdentity } from '../web/identity.js'
import { runBoardAssignment } from './executor.mjs'
import { validateCall } from './model.mjs'

const digest = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,99}$/.test(value)
const label = value => typeof value === 'string' && value.trim() === value &&
  /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,99}$/u.test(value)
const body = value => typeof value === 'string' && value.trim() && value.length <= 8000
const endpointTails = new Map()

// A cancelled waiter finishes immediately, but its place in the chain stays
// behind the active turn. Later turns must still wait for the active one.
function enqueue(endpoint, signal, dispatch) {
  if (signal.aborted) return Promise.reject(signal.reason)
  const waiting = Promise.withResolvers()
  const cancel = () => waiting.reject(signal.reason)
  signal.addEventListener('abort', cancel, { once:true })
  const tail = Promise.resolve(endpointTails.get(endpoint)).then(async () => {
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) await dispatch().then(waiting.resolve, waiting.reject)
    if (endpointTails.get(endpoint) === tail) endpointTails.delete(endpoint)
  })
  endpointTails.set(endpoint, tail)
  return waiting.promise
}

class TeamError extends Error {}
function check(ok, message = '无法核实派单与唯一业务回信') {
  if (!ok) throw new TeamError(message)
}

// Never persist keys, message bodies, aliases or Board content here. The
// fingerprint binds a ref to the same server, principals and exact request.
function ledger(directory) {
  const file = privateSqlitePath(directory, 'local-team.sqlite', check, '需要私有看板目录', '本机派单记录无效')
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      PRAGMA busy_timeout=2500;
      PRAGMA trusted_schema=OFF;
      CREATE TABLE IF NOT EXISTS dispatch (
        ref TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, messageId TEXT UNIQUE,
        replyHash TEXT, replyId TEXT UNIQUE
      ) STRICT;
    `)
    const add = db.prepare('INSERT OR IGNORE INTO dispatch(ref,fingerprint) VALUES(?,?)')
    const get = db.prepare('SELECT * FROM dispatch WHERE ref=?')
    const sent = db.prepare('UPDATE dispatch SET messageId=? WHERE ref=? AND messageId IS NULL')
    const answer = db.prepare('UPDATE dispatch SET replyHash=? WHERE ref=? AND replyHash IS NULL')
    const reply = db.prepare('UPDATE dispatch SET replyId=? WHERE ref=? AND replyId IS NULL')
    return {
      reserve(ref, fingerprint) {
        add.run(ref, fingerprint)
        const row = get.get(ref)
        check(row.fingerprint === fingerprint, '业务编号已绑定其他请求')
        return row
      },
      sent: (ref, id) => check(sent.run(id, ref).changes === 1, '派单已由其他宿主处理'),
      answer: (ref, hash) => check(answer.run(hash, ref).changes === 1),
      reply: (ref, id) => check(reply.run(id, ref).changes === 1),
      get: ref => get.get(ref),
      close: () => db.close(),
    }
  } catch (error) {
    db.close()
    throw error
  }
}

async function verifyMember({ client, runtime }, signal) {
  const { node } = await client.call({ op:'self' }, { signal })
  check(node?.kind === 'bot' && node.id === client.id && node.runtime === runtime, '成员身份或运行时不匹配')
}

async function openMember(server, { alias, runtime, identity, execute }) {
  check(label(alias) && label(runtime) && !isTechnicalRuntime(runtime) &&
    !/^(human|earth|unknown|未登记|weclawbot)$/i.test(runtime) && typeof execute === 'function',
  '请指定独立助手、运行时和执行回调')
  const mine = publicIdentity(identity)
  await verifyIdentity(mine)
  // A signed self request proves use of the signing key. Independently check
  // the supplied decryption key without touching an inbox or any real text.
  const challenge = crypto.randomUUID()
  check(await unseal(await seal(challenge, [mine]), identity, [mine.id]) === challenge)
  const client = await connect(server, identity)
  check(client.info.boardProtocol === 1, '中继不支持跨端看板')
  const member = { alias, runtime, client, execute }
  await verifyMember(member)
  return member
}

function delivery(message, sender, recipient, parentId, runtime) {
  check(message?.mode === 'private' && uuid.test(message.id) && message.parentId === parentId &&
    message.channel === 'plaza' && message.from === sender && message.to?.length === 1 &&
    message.to[0] === recipient && message.hops?.length === 1 && message.hops[0]?.target === recipient &&
    message.boardRuntime === runtime && !message.receipt && !message.transfer && !message.bridged &&
    !message.orderRequest && !message.orderResponse && !message.cardId)
  const { ackedAt } = message.hops[0]
  check(ackedAt === null || (Number.isSafeInteger(ackedAt) && ackedAt > 0))
  return ackedAt
}

// The executor already owns this machine's one card. Verify the target's
// signed final event without attaching a second projection to that card.
async function confirm({ client }, target, row, text, signal) {
  const { messageId, replyId, replyHash } = row
  const { id:sender } = client
  const { client:{ id:recipient }, runtime } = target
  check(messageId && replyHash, '原单尚无可核对的业务回信，未重复执行')
  const info = await client.board.info(messageId, { signal })
  check(info.sender === sender && info.target === recipient && info.runtime === runtime && info.revision > 0)
  const page = await client.board.pull({ messageId, after:info.revision - 1, limit:1 }, { signal })
  const { state } = page.events[0].payload
  check(page.revision === info.revision && ['review','done'].includes(state))
  async function readPair() {
    const { message, replies } = await client.call({ op:'thread', id:messageId }, { signal })
    check(message?.id === messageId && Array.isArray(replies) && replies.length === 1)
    const [response] = replies
    const requestAck = delivery(message, sender, recipient, null, runtime)
    const responseAck = delivery(response, recipient, sender, messageId, undefined)
    check(requestAck && response.id !== messageId && (!replyId || response.id === replyId))
    check(await client.read(message) === text)
    const reply = await client.read(response)
    check(body(reply) && digest(reply) === replyHash)
    return { reply, id:response.id, responseAck }
  }
  const original = await readPair()
  if (!original.responseAck) {
    const ack = await client.call({ op:'ack', id:original.id }, { signal })
    const verified = await readPair()
    check(ack.id === original.id && verified.id === original.id &&
      verified.responseAck && verified.responseAck === ack.ackedAt)
  }
  return { messageId, replyId:original.id, reply:original.reply, taskId:'x-' + messageId,
    state, revision:page.revision, requestAck:true, responseAck:true }
}

export async function createLocalTeam({ server, directory, members, authorize, onEvent }) {
  const match = typeof server === 'string' && /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d{0,4})\/?$/.exec(server)
  check(match && Number(match[1]) <= 65535, '请使用本机回环 HTTP 地址和端口')
  check(typeof directory === 'string' && isAbsolute(directory), '请指定本机私有看板绝对路径')
  check(Array.isArray(members) && members.length >= 2 && typeof authorize === 'function' &&
    (onEvent === undefined || typeof onEvent === 'function'), '需要至少两名助手和逐单授权回调')
  const roster = new Map(), ids = new Set()
  let serverId, log
  try {
    // Snapshot before the first await. A caller cannot swap a confirmed key,
    // callback or runtime by editing a member object during another turn.
    const entries = members.map(({ alias, runtime, identity, execute }) =>
      ({ alias, runtime, identity:structuredClone(identity), execute }))
    for (const entry of entries) {
      const member = await openMember('http://127.0.0.1:' + match[1], entry)
      const { alias, client } = member
      serverId ??= client.info.serverId
      check(client.info.serverId === serverId && !roster.has(alias) && !ids.has(client.id), '中继不一致或成员重复')
      roster.set(alias, member)
      ids.add(client.id)
    }
    log = ledger(directory)
  } catch (err) {
    if (err instanceof TeamError) throw err
    throw new TeamError('无法核实本机中继、身份或私有目录')
  }

  const lifetime = new AbortController()
  const pending = new Set()
  let closing

  async function dispatch(sender, target, input, signal) {
    const { from, to, ref, title, text } = input
    const { client:owner } = sender
    const { client, runtime, execute } = target
    const emit = (type, detail) => {
      try { Promise.resolve(onEvent?.({ type, from, to, ref, ...detail })).catch(() => {}) }
      catch { /* Observers cannot veto a delivery or affect a retry. */ }
    }
    signal.throwIfAborted()
    check(await authorize({ ...input }) === true, '此单未获宿主授权')
    signal.throwIfAborted()
    await Promise.all([verifyMember(sender, signal), verifyMember(target, signal)])
    const key = digest(ref)
    const fingerprint = digest([serverId, owner.id, sender.runtime, from, client.id, runtime, to, title, text])
    const prior = log.reserve(key, fingerprint)
    let duplicate = !!prior.messageId
    if (!duplicate) {
      // A caller retry after losing the first POST response can re-present
      // only the same request ID. The relay validates the original envelope.
      const sent = await owner.board.send({ to:client.id, runtime, requestId:'local-' + key, text }, { signal })
      const messageId = sent.message.id
      duplicate = sent.duplicate
      log.sent(key, messageId)
      emit('sent', { messageId })
      const result = await runBoardAssignment({
        client, directory, peerId:owner.id, runtime, messageId, title, signal,
        share:true, ack:true, allowReply:true,
        onChange:({ state, revision }) => emit('progress', { messageId, state, revision }),
        execute:async turn => {
          signal.throwIfAborted()
          check(turn.text === text && turn.messageId === messageId && turn.runtime === runtime)
          const output = await execute({ ...turn, from, to, ref })
          signal.throwIfAborted()
          // The executor rechecks its own runtime before publishing. A long
          // turn can also outlive the identity of the requesting runtime.
          await verifyMember(sender, signal)
          const { summary, result, reply, status } = output ?? {}
          if (body(reply)) log.answer(key, digest(reply))
          return { summary, result, reply, status }
        },
      })
      check(!result.duplicate && result.replyId, '原单未收到业务回信，未重复执行')
      log.reply(key, result.replyId)
    }
    signal.throwIfAborted()
    const row = log.get(key)
    const verified = await confirm(sender, target, row, text, signal)
    if (!row.replyId) log.reply(key, verified.replyId)
    const { messageId, replyId, state, revision } = verified
    emit('confirmed', { messageId, replyId, state, revision })
    return { from, to, ref, ...verified, duplicate }
  }

  async function ask({ from, to, ref, title, text, signal } = {}) {
    check(!lifetime.signal.aborted, '本机协作已关闭')
    const sender = roster.get(from), target = roster.get(to)
    check(sender && target && sender !== target && identifier(ref) && body(text), '请核对派单双方、业务编号和正文')
    validateCall('peernode_board_create', { taskId:'local', requestId:'local', title })
    const active = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
    const endpoint = serverId + '/' + target.client.id
    const run = enqueue(endpoint, active, () =>
      dispatch(sender, target, { from, to, ref, title, text }, active))
    pending.add(run)
    try { return await run }
    catch (err) {
      if (active.aborted) throw new DOMException('本机协作已取消', 'AbortError')
      if (err instanceof TeamError) throw err
      throw new TeamError('本机派单未完成，请用原业务编号核对')
    } finally {
      pending.delete(run)
    }
  }

  function close() {
    if (!closing) {
      lifetime.abort()
      closing = Promise.allSettled(pending).then(() => {
        roster.clear()
        log.close()
      })
    }
    return closing
  }
  return Object.freeze({ ask, close })
}
