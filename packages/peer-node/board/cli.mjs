import { once } from 'node:events'
import { onShutdownSignals } from '../lib/win-exec.mjs'
import { openBoardLink } from './sync.mjs'

const address = id => typeof id === 'string' && /^n_[\w-]{43}$/.test(id)
const uuid = id => typeof id === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(id)
class Usage extends Error {}
function requireValue(ok, message) {
  if (!ok) throw new Usage(message)
}

function validate(command, args) {
  if (command === 'board-inbox') return
  requireValue(args.runtime?.trim() && args.runtime.trim() === args.runtime, '请用 --runtime 指定执行助手的原运行时')
  if (command === 'board-send') {
    requireValue(args.to?.length === 1 && address(args.to[0]), '请用 --to 选择一位执行助手')
    requireValue(args.requestId?.trim(), '请用 --requestId 提供稳定的派单编号')
    return
  }
  requireValue(uuid(args.messageId) && address(args.peer), '请用 --messageId 和 --peer 指定原派单与对方地址')
  if (command === 'board-share') requireValue(args.share, '请确认允许本单回传，并指定 --share')
  if (args.intervalMs !== undefined) {
    requireValue(!args.once && args.intervalMs >= 100 && args.intervalMs <= 3_600_000,
      '--intervalMs 可设为 100 至 3600000 毫秒，不能与 --once 同用')
  }
}

async function readTask() {
  const hint = '请从标准输入提供 1 至 8000 字的非敏感派单正文'
  requireValue(!process.stdin.isTTY, hint)
  let text = ''
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    text += chunk
    requireValue(text.length <= 8002, hint)
  }
  text = text.replace(/\r?\n$/, '')
  requireValue(text.trim() && text.length <= 8000, hint)
  return text
}

function metadata(message) {
  requireValue(uuid(message?.id) && Number.isSafeInteger(message.seq) && message.seq > 0 &&
    message.mode === 'private' && address(message.from) && message.boardRuntime, '未能核实专用派单')
  return { messageId: message.id, seq: message.seq, from: message.from }
}

async function observe(client, args, scope, print) {
  const { messageId, runtime, peer: peerId, share, intervalMs } = args
  const controller = new AbortController()
  const { signal } = controller
  const off = onShutdownSignals(() => controller.abort())
  let link, started = false, warned = false
  const report = ({ transferred, paused, revision, state }) => ({
    ...scope, taskId: link.taskId, direction: link.direction, transferred, paused, revision, state,
  })
  try {
    link = await openBoardLink({
      client, messageId, runtime, peerId, share: share === true, signal,
      intervalMs: args.once ? 0 : intervalMs, keepAlive: true,
      onChange(update) {
        warned = false
        if (started && !signal.aborted) print(report(update))
      },
      onError() {
        if (!warned && !signal.aborted) console.error(JSON.stringify({ error: '进度同步暂未成功，将按原编号重试' }))
        warned = true
      },
    })
    const first = report(await link.sync())
    if (args.once) return first
    print(first)
    started = true
    if (!signal.aborted) await once(signal, 'abort')
  } catch (error) {
    if (!signal.aborted) throw error
  } finally {
    off()
    await link?.stop()
  }
}

// Return only the identity, scope and counters the operator needs. Never
// forward an untrusted relay error, encrypted envelope, card or result to logs.
export async function runBoardCommand(command, args, connectClient, print) {
  validate(command, args)
  const { messageId, peer, runtime } = args
  try {
    const client = await connectClient()
    const { id, info } = client
    requireValue(info.boardProtocol === 1, '中继不支持跨端任务看板，请先升级')
    requireValue(address(id) && uuid(info.serverId), '请核对中继和本机身份')
    const me = { id, serverId: info.serverId }
    if (command === 'board-inbox') {
      const { messages, more } = await client.call({ op: 'inbox', ...args, boardOnly: true })
      return { ...me, messages: messages.map(message => {
        requireValue(message.to?.length === 1 && message.to[0] === id, '收件地址与本人不符')
        return metadata(message)
      }), more: !!more }
    }
    if (command === 'board-send') {
      const to = args.to[0]
      const { message, duplicate } = await client.board.send({
        to, runtime, requestId: args.requestId, text: await readTask(),
      })
      return { ...me, ...metadata(message), peer: to, runtime, duplicate: !!duplicate }
    }
    const binding = await client.board.info(messageId)
    const publishing = binding.target === id
    requireValue(binding.runtime === runtime && (publishing ? binding.sender : binding.target) === peer,
      '对方地址或执行端运行时与派单不符')
    const scope = { ...me, messageId, peer, runtime }
    if (command === 'board-close') {
      const { closed } = await client.board.close(messageId)
      return { ...scope, closed }
    }
    requireValue(publishing === (command === 'board-share'), '请由派单方执行 board-watch，执行助手运行 board-share')
    requireValue(!publishing || !binding.closed, '该派单已终止回传')
    return await observe(client, args, scope, print)
  } catch (error) {
    if (error instanceof Usage) throw error
    if (command === 'board-send') throw Error('派单未获核实，请核对身份、运行时和中继，重试时沿用同一编号及正文')
    throw Error('看板操作未获核实，请核对 --key、--server、派单及本机看板设置')
  }
}
