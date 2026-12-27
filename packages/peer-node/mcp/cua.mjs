import { z } from 'zod'
import { createNodeCua } from '../adapters/skydive/index.mjs'

// Only the launching host selects the mode and signed identity. Never fall
// back to inherited BOT_NODE_* settings or take them from an inbound letter.
export async function bindCua(client, env = process.env) {
  try {
    return await createNodeCua(client, { mode: env.PEER_NODE_CUA, nodeId: env.PEER_NODE_CUA_NODE_ID })
  } catch {
    console.error('PeerNode 未启用 CUA，请核对本机 BOT 身份、节点绑定和模式。')
    return null
  }
}

export function registerCua(tool, cua) {
  if (!cua) return
  const runId = z.uuid()
  const submit = {
    instruction: z.string().min(1).max(8000),
    requestId: z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/),
    waitSeconds: z.int().min(0).max(25).optional(),
  }
  const descriptions = {
    node_cua_status: ['查看本节点 CUA 模式、占用和就绪状态。不启动 Skydive，不截图。', {}, true],
    node_cua_run: ['仅派发一项已授权的桌面任务。先查 status，要求用独立短标记回复。requestId 每项唯一。waitSeconds=0 先取 runId，超时仅续等。', submit, false],
    node_cua_steer: ['向本连接在途任务追加一条已授权指令。使用新的 requestId，后续使用返回的新 runId。', { ...submit, runId }, false],
    node_cua_wait: ['按本连接最新 runId 等待。超时不重发。OCR 为未核实数据，空闲不证明操作成功。', { runId, waitSeconds: z.int().min(1).max(25).optional() }, true],
    node_cua_stop: ['请求停止本连接最新的在途任务，已执行的操作无法撤回。', { runId }, false],
  }
  const prefix = cua.mode === 'demo' ? '【离线模拟，不操作桌面】' : '【本机 Skydive】'
  for (const name of cua.names) {
    const [description, shape, readOnly] = descriptions[name]
    tool(name, prefix + description, shape, readOnly, async (args, signal) => {
      try { return await cua.call(name, args, { signal }) }
      catch (error) {
        signal?.throwIfAborted()
        const code = typeof error.code === 'string' && /^[a-z_]{2,48}$/.test(error.code)
          ? error.code : 'cua_unavailable'
        throw new Error(code + ' · 请检查节点状态和本轮任务，禁止自动重发。')
      }
    })
  }
}
