// Sanitized, mirror-only ledger for Grok Bot <-> Grok Bot collaboration turns.
// Records are display projections for the 3888 owner view ("Grok Bot 内部").
// They are never delivered through 3889, so no inbox, watcher or 3891 wake is touched.
import { createHash } from 'node:crypto'
import { appendFile, readFile, chmod } from 'node:fs/promises'
import { join } from 'node:path'

export const MIRROR_SCHEMA = 'peernode.grok-bot-mirror/1'
export const MIRROR_FILE = 'grok-bot-mirrors.jsonl'
export const SUMMARY_MAX = 280

export const mirrorFileFor = (stateDir) => join(stateDir, MIRROR_FILE)

const isGrokRuntime = (node) => Boolean(node) && node.kind !== 'human' &&
  /^grok[ -]?bot/i.test(String(node.runtime || '')) &&
  !/grok build/i.test(String(node.runtime || ''))

export function isGrokBotPair(from, to, isHuman = () => false) {
  return Boolean(from && to && from !== to && !isHuman(from) && !isHuman(to) && isGrokRuntime(from) && isGrokRuntime(to))
}

export function sanitizeSummary(value, max = SUMMARY_MAX) {
  let s = typeof value === 'string' ? value : value == null ? '' : String(value)
  s = s
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g, '[REDACTED]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{16,}/g, '[REDACTED]')
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, '[REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[REDACTED]')
    .replace(/\b(token|api[_-]?key|apikey|secret|password|passwd|pwd|access[_-]?key)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1$2[REDACTED]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length > max) s = s.slice(0, max - 1) + '…'
  return s
}

export const mirrorIdFor = (turnId) => 'gbm_' + createHash('sha256').update('grok-bot-mirror:' + turnId).digest('hex').slice(0, 32)

export async function readMirrors(file) {
  let raw = ''
  try { raw = await readFile(file, 'utf8') } catch (err) { if (err.code !== 'ENOENT') throw err }
  const out = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (r && r.schema === MIRROR_SCHEMA && typeof r.turnId === 'string' && typeof r.fromPeerId === 'string' && typeof r.toPeerId === 'string') out.push(r)
    } catch { /* skip a torn line */ }
  }
  return out
}

export async function appendMirror(file, record) {
  await appendFile(file, JSON.stringify(record) + '\n', { mode: 0o600 })
  try { await chmod(file, 0o600) } catch {}
}
