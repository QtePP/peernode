// Trusted host API. Explicitly opt into one signed assignment at a time.
// This module never reads chat, acknowledges mail, or executes a model turn.
import { check } from '../lib/store.mjs'
import { openBotBoard } from './store.mjs'

const pageSize = 32
const maxEvents = 512

export async function openBoardLink({
  client, directory, peerId, runtime, messageId, share = false, intervalMs = 1500,
  signal, onError, onChange, keepAlive = false,
}) {
  check(Number.isSafeInteger(intervalMs) && (intervalMs === 0 ||
    (intervalMs >= 100 && intervalMs <= 3_600_000)), '看板同步间隔无效')
  const me = client?.id
  const serverId = client?.info?.serverId
  check(serverId && client?.info?.boardProtocol === 1 && me && client.board, '中继不支持跨端看板')
  const controller = new AbortController()
  const lifetime = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
  const options = () => ({ signal: AbortSignal.any([lifetime, AbortSignal.timeout(15000)]) })
  const live = () => {
    lifetime.throwIfAborted()
    check(client.id === me && client.info?.serverId === serverId, '看板连接身份已变更')
  }
  live()
  const info = await client.board.info(messageId, options())
  const publishing = info.target === me
  const direction = publishing ? 'publish' : 'receive'
  const sender = publishing ? peerId : me
  const target = publishing ? me : peerId
  const match = current => check(current.messageId === messageId && current.runtime === runtime &&
    current.sender === sender && current.target === target && target !== sender, '派单双方或运行时不匹配')
  match(info)
  check(!publishing || (share === true && !info.closed), '执行端未授权分享或回传已关闭')
  const [{ node: self }, { node: peer }] = await Promise.all([
    client.call({ op:'self' }, options()), client.call({ op:'card', target:peerId }, options()),
  ])
  live()
  const actor = publishing ? self : peer
  const owner = publishing ? peer : self
  check(actor?.id === target && actor.kind === 'bot' && actor.runtime === runtime &&
    owner?.id === sender, '派单身份已变化')
  const taskId = 'x-' + messageId
  const requester = Object.freeze({ id:owner.id, name:owner.name, kind:owner.kind, role:'派单' })
  const db = openBotBoard({ directory })
  let stream
  try {
    stream = db.link({
      taskId, direction, sender, actor: { serverId, peerId: target, runtime, name: actor.name },
      requester,
    })
  } catch (err) {
    db.close()
    throw err
  }

  function warn(err) {
    try { Promise.resolve(onError?.(err)).catch(() => {}) }
    catch { /* reporting an observer error cannot mutate a committed event */ }
  }

  async function transfer() {
    live()
    let transferred = 0, closed = false
    if (!stream.bot.enabled) return { transferred, paused:true }
    if (publishing) {
      while (transferred < maxEvents && stream.bot.enabled) {
        const event = stream.next()
        if (!event) break
        await client.board.push({ messageId, ...event }, options())
        live()
        stream.confirm(event)
        transferred++
      }
    } else {
      // One explicit sync catches up all pages committed at its start.
      // The append-only wire format limits a dispatch to 512 revisions.
      let after = stream.current()?.revision ?? 0
      while (stream.bot.enabled) {
        const page = await client.board.pull({ messageId, after, limit:pageSize }, options())
        live()
        match(page)
        for (const event of page.events) {
          if (!stream.bot.enabled) break
          const result = stream.apply(event)
          if (!result.duplicate) transferred++
        }
        const latest = stream.current()?.revision ?? 0
        if (latest >= page.revision) {
          closed = page.closed
          if (closed) stream.closeProjection()
          break
        }
        if (latest <= after || latest >= maxEvents) break
        after = latest
      }
    }
    const current = stream.current()
    const result = { transferred, closed, paused: !stream.bot.enabled, revision: current?.revision ?? 0, state:current?.state }
    if (transferred) {
      try { Promise.resolve(onChange?.({ ...result })).catch(warn) }
      catch (err) { warn(err) }
    }
    return result
  }

  let running, timer, stopping
  function sync() {
    if (lifetime.aborted) return Promise.reject(lifetime.reason)
    running ??= transfer().finally(() => { running = undefined })
    return running
  }

  function schedule() {
    timer = setTimeout(poll, intervalMs)
    if (!keepAlive) timer.unref()
  }

  async function poll() {
    try {
      const page = await sync()
      if (!keepAlive && (page.closed || ['done','cancelled'].includes(page.state))) return
    } catch (err) {
      if (!lifetime.aborted) warn(err)
    }
    if (!lifetime.aborted) schedule()
  }

  function stop() {
    if (!stopping) {
      signal?.removeEventListener('abort', stop)
      clearTimeout(timer)
      controller.abort()
      stopping = Promise.resolve(running).catch(() => {}).then(() => db.close())
    }
    return stopping
  }
  signal?.addEventListener('abort', stop, { once:true })
  if (intervalMs) schedule()
  return Object.freeze({ taskId, direction, messageId, runtime, requester, sync, stop })
}
