import { z } from 'zod'
import { isTechnicalRuntime } from '../lib/role-mailbox.mjs'

// Only the signed, single-principal stdio client can supply a Board actor.
// Neither a prompt nor the multi-principal reporting gateway can select one.
async function currentBot(client, signal) {
  const timeout = AbortSignal.timeout(3000)
  const { node } = await client.call({ op: 'self' }, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  const serverId = client.info?.serverId
  if (!serverId || !node?.id || node.id !== client.id || node.kind !== 'bot' ||
      typeof node.runtime !== 'string' || !node.runtime.trim() ||
      node.runtime.trim() === '未登记' || isTechnicalRuntime(node.runtime.trim())) return null
  return { serverId, peerId: node.id, runtime: node.runtime, name: node.name }
}

export async function registerBoardTools(server, client) {
  const registered = new Map()
  let store
  try {
    const actor = await currentBot(client)
    if (!actor) return null
    // The optional local database must never prevent ordinary messaging.
    const { openBotBoard, boardTools } = await import('../board/store.mjs')
    store = openBotBoard()
    const binding = store.bind(actor)
    let valid = true

    function sync() {
      let enabled = false
      try { enabled = valid && binding.enabled === true } catch { /* unavailable means disabled */ }
      for (const tool of registered.values()) {
        if (tool.enabled !== enabled) enabled ? tool.enable() : tool.disable()
      }
      return enabled ? [...registered.keys()] : []
    }

    for (const { name, description, inputSchema } of boardTools) {
      const tool = server.registerTool(name, {
        description, inputSchema: z.fromJSONSchema(inputSchema),
        annotations: { readOnlyHint: ['peernode_board_get', 'peernode_board_list'].includes(name) },
      }, async (args, { signal }) => {
        signal.throwIfAborted()
        let live
        try { live = await currentBot(client, signal) } catch {
          throw Error('当前无法核验看板身份，请稍后重试。')
        }
        signal.throwIfAborted()
        if (!live || live.serverId !== actor.serverId || live.peerId !== actor.peerId ||
            live.runtime !== actor.runtime) valid = false
        if (!sync().length) throw Error('自动维护任务看板已关闭或原生身份已变化。')
        try {
          // The store checks the latest switch and task revision in the transaction.
          const result = binding.call(name, args)
          return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
        } catch {
          sync()
          throw Error('看板操作未生效，请核对所属任务、当前版本和工具权限。')
        }
      })
      registered.set(name, tool)
    }
    sync()
    return { sync, close() { valid = false; store.close() } }
  } catch {
    for (const tool of registered.values()) tool.remove()
    store?.close()
    return null
  }
}
