// Optional, local observation for the signed Bot adapter. The private registration
// capability lives on the client object, never on the envelope or in the prompt.
import { createHash } from 'node:crypto'
import { isTechnicalRuntime } from '../../lib/role-mailbox.mjs'

const registrations = new WeakMap()
const unavailable = () => new Error('当前 Bot 的任务看板不可用。')

// Do not hold SQLite handles across inference, relay calls or lifecycle changes.
// Check self again for each operation, including the final status transition.
async function withBoard(client, pin, action, signal, scope = null) {
  const matches = () => registrations.get(client) === pin &&
    client.id === pin.peerId && client.info?.serverId === pin.serverId && !signal?.aborted
  if (!matches()) throw unavailable()
  const timeout = AbortSignal.timeout(1500)
  const { node } = await client.call({ op: 'self' }, {
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  })
  if (node?.id !== pin.peerId || node.kind !== 'bot' || node.runtime !== pin.runtime) throw unavailable()
  const { openBotBoard, boardTools } = await import('../../board/store.mjs')
  if (!matches()) throw unavailable()
  const db = openBotBoard({ directory: pin.directory })
  try {
    const bot = db.bind({ serverId: pin.serverId, peerId: pin.peerId, runtime: pin.runtime, name: node.name }, scope)
    if (pin.id && pin.id !== bot.id) throw unavailable()
    pin.id = bot.id
    if (!bot.enabled) throw unavailable()
    return action(bot, boardTools)
  } finally { db.close() }
}

export async function registerLocalBoard(client, { kind, runtime, peerId }, directory) {
  registrations.delete(client)
  const serverId = client.info?.serverId
  if (!serverId || !peerId || peerId !== client.id || kind !== 'bot' || !runtime ||
      runtime === '未登记' || isTechnicalRuntime(runtime)) return []
  const pin = { serverId, peerId, runtime, directory }
  registrations.set(client, pin)
  try {
    return await withBoard(client, pin, (_bot, tools) => tools.map(t => t.name))
  } catch { return [] } // A failed or disabled observer must not block the original turn.
}

// Do not publish issue IDs, the message, participants, paths, tool output, or
// private result text. The Bot can add a deliberately shareable result itself.
const digest = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
function startTask(bot, envelope, source, issueId) {
  // A work item and a delivery have different lifetimes. Only an explicit,
  // sender-scoped issue can span deliveries; private chat never groups work.
  const sender = envelope.from || envelope.senderPeerId
  const request = digest([source, sender, envelope.requestId || envelope.id])
  const issue = source === 'issue' && issueId && sender
  const ref = issue ? digest(['issue', sender, issueId]) : request
  const taskId = 'run-' + ref
  const title = (source === 'dispatch' ? '本机派单' : '工单处理') + ' · ' + ref.slice(0, 8)
  const { task } = bot.call('peernode_board_create', {
    taskId, title, requestId: taskId + '-add', summary: '已接单',
  })
  if (task.state !== 'queued' && (!issue || ['done', 'cancelled'].includes(task.state))) return null
  const updated = bot.call('peernode_board_update', {
    taskId, expectedRevision: task.revision, requestId: 'start-' + request,
    state: 'running', percent: task.state === 'queued' ? null : task.percent, summary: '执行中',
  })
  return updated.duplicate ? null : { task: updated.task, request }
}

function transition(status) {
  if (['cancelled', 'canceled', 'aborted'].includes(status)) return ['cancelled', '本轮已取消']
  if (['completed', 'ok', 'done', 'success', 'review'].includes(status)) return ['review', '本轮已结束，请核对结果']
  return ['blocked', '执行未确认，请检查运行时']
}

export async function boardForTurn(client, envelope, source, onUse, signal, issueId, scopedTaskId) {
  const pin = registrations.get(client)
  if (!pin) return null
  let active = true
  try {
    return await withBoard(client, pin, (bot, definitions) => {
      let observation = null
      if (source) {
        try { observation = startTask(bot, envelope, source, issueId) } catch { /* keep other tools available */ }
      }
      const boardTask = observation && Object.freeze({
        taskId: observation.task.taskId, revision: observation.task.revision,
      })
      const tools = Object.fromEntries(definitions.map(({ name }) => [name, async args => {
        if (!active) throw unavailable()
        onUse()
        try {
          return await withBoard(client, pin, current => {
            if (!active) throw unavailable()
            const result = current.call(name, args ?? {})
            // Follow only consecutive writes from this executor. Manual states
            // and independent revisions cannot be overwritten by observation.
            if (observation && name === 'peernode_board_update' && !result.duplicate &&
                result.taskId === boardTask.taskId && result.revision === observation.task.revision + 1) {
              observation.task = result.task
            }
            return result
          }, signal, scopedTaskId)
        } catch { throw unavailable() }
      }]))
      return { tools, boardTask, async finish(status) {
        active = false
        if (observation?.task.state !== 'running') return
        const { taskId, revision, percent } = observation.task
        const [state, summary] = transition(status)
        try {
          await withBoard(client, pin, current => current.call('peernode_board_update', {
            taskId, expectedRevision: revision, requestId: 'end-' + observation.request,
            state, summary, percent,
          }))
        } catch { /* A newer explicit revision wins. Never mask the executor's outcome. */ }
      } }
    }, signal)
  } catch { return null }
}
