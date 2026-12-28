// Separate from public Plaza state, owner messages, order projections and SSE.
// The trusted local OS account can inspect progress and opt a Bot in or out.
// There is deliberately no HTTP endpoint for creating or editing a task.
import { localHistoryReader } from './local-dialogue.mjs'

function localView(req) {
  const h = req.headers
  return req.method === 'POST' && req.url === '/api/local-board' && localHistoryReader(req) &&
    h.origin === 'http://' + h.host && h['sec-fetch-site'] === 'same-origin' &&
    h['sec-fetch-mode'] === 'same-origin' && h['sec-fetch-dest'] === 'empty' &&
    h['peernode-view'] === 'bot-board' && h['content-type'] === 'application/json'
}

async function input(req) {
  const length = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(length) || length < 1 || length > 1024 || req.headers['transfer-encoding']) return
  const parts = []
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size > length) return
    parts.push(part)
  }
  if (size !== length) return
  const command = JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (!command || typeof command !== 'object' || Array.isArray(command)) return
  const fields = Object.keys(command).sort().join(',')
  if (command.op === 'snapshot' && (fields === 'op' ||
      (fields === 'op,revision' && Number.isSafeInteger(command.revision) && command.revision >= 0))) return command
  if (command.op === 'configure' && fields === 'enabled,expectedRevision,id,op' &&
      typeof command.id === 'string' && /^b_[a-f0-9]{64}$/.test(command.id) &&
      Number.isSafeInteger(command.expectedRevision) && command.expectedRevision > 0 &&
      typeof command.enabled === 'boolean') return command
}

export function localBoardRoute({ checkA2AAuth, guard, directory }) {
  return async (req, res) => {
    const reply = (status, data = { unavailable: true }) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store',
        'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      })
      res.end(JSON.stringify(data))
    }
    if (!localView(req)) return reply(404)
    if (checkA2AAuth(req)?.ok !== true) return reply(403)
    let command
    try { command = await input(req) } catch { return reply(400) }
    if (!command) return reply(400)
    // Keep legacy standalone Plaza usable without the optional Node 24 package.
    let module
    try { module = await import('../../packages/peer-node/board/store.mjs') }
    catch { return reply(404) }
    try { if (guard) await guard() } catch { return reply(403) }
    let result, board
    try {
      board = module.openBotBoard({ directory })
      result = command.op === 'configure' ? board.configure(command) : board.snapshot(command.revision)
    } catch (e) {
      return e.status === 409 ? reply(409, { conflict: true }) : reply(503)
    } finally { board?.close() }
    try { if (guard) await guard() } catch { return reply(403) }
    return reply(200, result)
  }
}
