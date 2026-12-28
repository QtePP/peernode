// Host-side glue. Preserve the existing participant, quota, execution,
// recovery and receipt checks in the adapter. No separate service or cron.
import { createBotTools } from './core.mjs'
import { taskMailbox, resolveWakeTarget } from '../task-agent-adapter/routing.mjs'
import { runReceived } from '../task-agent-adapter/worker.mjs'

const check = ok => { if (!ok) throw Error('BOT_SCOPE_CHANGED') }

export function scopedMailbox(options) {
  const mailbox = taskMailbox(options)
  check(mailbox.binding?.address === options.client.id && mailbox.binding.serverId === options.serverId)
  return mailbox
}

// The desk key already separates customers. A sender-chosen order number
// alone would mix unrelated customers using the same business reference.
export async function runBotOrder(options) {
  const { core, participant, ticket, currentLive, templates, run, signal, capabilities = {} } = options
  const { sid, revision, address, serverId } = participant
  const { key, revision: orderVersion } = ticket.order
  check(ticket.toSid === sid && typeof key === 'string' && key && Number.isSafeInteger(orderVersion))
  const taskId = key + '.' + orderVersion
  function current() {
    signal?.throwIfAborted()
    const target = resolveWakeTarget({ live:currentLive(), core, participant })
    check(target.sid === sid && target.revision === revision)
  }
  current()
  const primary = createBotTools({ ...capabilities, core, sid, revision, address, serverId, taskId, templates })
  const tools = options.turnTools ? options.turnTools(primary) : primary
  const scoped = Object.freeze({ ...core, promptFor(id) {
    check(id === sid)
    current()
    return tools.prompt()
  } })
  function record(stage, summary) {
    core.remember(sid,{ taskId, revision, kind:'experience', eventId:stage+'.'+ticket.messageId,
      summary, evidenceRef:ticket.messageId })
  }
  let invoked = false
  let result
  try {
    result = await runReceived({ ...options, core:scoped, run:async turn => {
      current()
      check(turn.target.sid === sid && turn.target.revision === revision)
      record('started','已获本轮执行授权，正在请求原生运行时')
      invoked = true
      // Only the host mounts the tools on the exact native agent. Nothing
      // here is passed via environment variables, argv or a remote URL.
      return run({ ...turn, botTools:tools })
    } })
  } catch (error) {
    if (invoked) {
      try { record('uncertain','本次执行结果待核对，复查原单和执行凭证后再决定是否继续') } catch {}
    }
    throw error
  }
  if (result.status === 'submitted') {
    try { record('submitted','执行结果已提交，尚待复核和回信') }
    catch { return { ...result, memory:'needs-reconciliation' } }
  }
  return result
}
