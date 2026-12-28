// A host passes a single trusted native callback, never a model-supplied
// command. Authority to run, to acknowledge and to send a reply are separate.
import { check } from '../lib/store.mjs'
import { openBotBoard } from './store.mjs'
import { openBoardLink } from './sync.mjs'

export async function runBoardAssignment(options) {
  const { client, directory, peerId, runtime, messageId, share, title, execute, signal,
    onChange, ack = false, allowReply = false } = options
  check(typeof execute === 'function' && share === true, '请授权此单的执行与进度分享')
  const actor = client.id
  const serverId = client.info?.serverId
  const link = await openBoardLink({
    client, directory, peerId, runtime, messageId, share, signal, onChange, intervalMs:0,
  })
  const { taskId } = link
  let db, active = false
  try {
    check(link.direction === 'publish', '只有该派单的执行助手可以接单')
    const validate = async () => {
      signal?.throwIfAborted()
      const { node } = await client.call({ op:'self' }, { signal })
      check(node?.id === actor && node.runtime === runtime && node.kind === 'bot' &&
        client.id === actor && client.info.serverId === serverId, '执行助手身份已变化')
      return node
    }
    const node = await validate()
    const { message } = await client.call({ op:'message', id:messageId }, { signal })
    check(message?.mode === 'private' && message.id === messageId && message.from === peerId &&
      message.to?.length === 1 && message.to[0] === actor && message.parentId == null &&
      message.boardRuntime === runtime, '请核对派单原信与执行助手')
    const previous = await client.board.info(messageId, { signal })
    if (previous.revision > 0 || message.hops?.[0]?.ackedAt != null) return { taskId, duplicate:true }
    const text = await client.read(message)
    check(typeof text === 'string' && text.trim(), '派单正文为空')
    db = openBotBoard({ directory })
    const bot = db.bind({ serverId, peerId:actor, runtime, name:node.name })
    const claim = bot.call('peernode_board_create', {
      taskId, title, requestId:'claim-' + messageId, summary:'已接单', participants:[link.requester],
    })
    if (claim.duplicate) return { taskId, duplicate:true }
    // Publish the first revision BEFORE execution. A second host using the
    // same identity and a different journal cannot win this revision too.
    const claimed = await link.sync()
    check(claimed.transferred === 1 && !claimed.paused, '派单尚未完成认领，请核对原记录')
    let card = claim.task
    const readCard = () => bot.call('peernode_board_get', { taskId }).task
    async function flush() {
      // A runner may have written directly through its task-scoped MCP tools.
      // Drain committed versions in bounded pages. Do not rerun the executor.
      try { await link.sync() }
      catch (err) {
        // A lost HTTP response retries only the original journal entries.
        // Never issue the assignment or the native call a second time.
        if (signal?.aborted || !(err instanceof TypeError || err?.name === 'TimeoutError')) throw err
        await link.sync()
      }
      card = readCard()
      return { taskId, revision:card.revision }
    }
    async function write(state, summary, percent, result) {
      await validate()
      const update = bot.call('peernode_board_update', {
        taskId, expectedRevision:card.revision, requestId:crypto.randomUUID(),
        state, summary, percent, ...(result !== undefined && { result }),
      })
      card = update.task
      return flush()
    }
    async function report({summary, percent = card.percent}) {
      check(active, '执行回合已经结束')
      return write('running', summary, percent)
    }
    async function sync() {
      check(active, '执行回合已经结束')
      await validate()
      return flush()
    }
    try {
      if (ack === true) await client.call({ op:'ack', id:messageId }, { signal })
      const boardTask = Object.freeze(await write('running', '运行时开始处理', null))
      active = true
      let output
      try {
        output = await execute({
          text, taskId, messageId, runtime, report, signal, boardTask, sync,
          channel:message.channel, seq:message.seq,
        })
      } finally { active = false }
      await flush()
      const cancelled = ['cancelled','canceled','aborted'].includes(output?.status)
      const stopped = cancelled || ['failed','blocked','error','skipped','skipped_loop'].includes(output?.status)
      if (card.state === 'running') {
        if (stopped) {
          await write(cancelled ? 'cancelled' : 'blocked',
            output?.summary ?? '工作未完成，请检查执行记录', card.percent)
        } else if (output?.result != null) {
          await write('done', output.summary ?? '已交付结果', 100, output.result)
        } else {
          await write('review', output?.summary ?? '回合已结束，请核对结果', card.percent)
        }
      }
      let replyId
      if (!stopped && allowReply === true && output?.reply && ['review','done'].includes(card.state)) {
        await validate()
        const response = await client.send({
          mode:'private', to:[peerId], channel:message.channel, parentId:messageId,
          requestId:'reply-board-' + messageId, text:output.reply,
        }, { signal })
        replyId = response.message.id
      }
      return { taskId, state:card.state, revision:card.revision, replyId, duplicate:false }
    } catch (err) {
      if (!signal?.aborted) {
        try {
          await flush()
          if (['queued','running'].includes(card.state)) await write('blocked', '执行中断，请核对原任务', card.percent)
        } catch { /* Never retry a turn after a partial delivery. */ }
      }
      throw err
    }
  } finally {
    db?.close()
    await link.stop()
  }
}
