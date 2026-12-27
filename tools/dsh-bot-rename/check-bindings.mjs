// Read-only comparison of two independently supplied snapshots. No host access.
import { readFileSync } from 'node:fs'
import { sessionBotId, signedBotId } from '../../packages/peer-node/lib/session-bots.mjs'
import { canonicalNameKey, normalizeDshTitle } from './lib.mjs'

const text = s => typeof s === 'string' && s.trim() !== ''
const key = s => canonicalNameKey(s.normalize('NFKC')).replace(/[\p{Cf}\s]/gu, '')
function group(rows, field) {
  const map = new Map()
  for (const row of rows) {
    const k = field(row)
    if (!map.has(k)) map.set(k, [])
    map.get(k).push(row)
  }
  return map
}

export function compare(inventory, evidence) {
  const { entries, agentNamespace } = inventory
  const { serverId, bindings, reservedNames } = evidence
  if (!text(serverId) || ![entries, bindings, reservedNames].every(Array.isArray) ||
      !reservedNames.every(text)) throw Error('需要人工 entries、中继 serverId、原绑定 bindings 和保留名 reservedNames')
  const bySid = group(bindings, b => b.sid)
  const byAddress = group(bindings, b => b.address)
  const byId = group(entries, r => r.sessionId)
  const names = group(entries, r => key(r.proposedName ?? ''))
  const reserved = new Set(reservedNames.map(key))
  const existing = group(bindings, b => key(b.displayName ?? ''))
  const rows = entries.map(r => {
    const reasons = []
    const source = { runtime:'dsh', workspace:r.project, sessionId:r.sessionId }
    let sid, parentSid = null
    try {
      sid = sessionBotId(source, { agentNamespace })
      if (r.parentSessionId != null) parentSid = sessionBotId({ ...source, sessionId:r.parentSessionId }, { agentNamespace })
    } catch { reasons.push('原生定位无效') }
    if (r.runtime !== 'dsh' || byId.get(r.sessionId).length !== 1 || !text(r.originalTitle)) reasons.push('核对平台、原名及唯一会话')
    if (r.origin !== 'root' || r.parentSessionId !== null || r.running !== false || r.archived !== false) reasons.push('仅审阅：非明确空闲且未归档的主会话')
    if (r.identityVerified !== true || ![r.role,r.firstTask,r.rationale].every(text)) reasons.push('待核实首次任务、职责与依据')
    const name = r.proposedName ?? ''
    const k = key(name)
    if (!/^[\p{Script=Han}]{2,6} · \S.{0,17}$/u.test(name) || name !== normalizeDshTitle(name) ||
        name.split(' · ')[1] !== r.role || /\p{Cf}/u.test(name)) reasons.push('需采用中文名 · 实际职责')
    if (names.get(k).length !== 1 || reserved.has(k) || existing.get(k)?.some(b => b.sid !== sid)) reasons.push('名称冲突')
    const matches = sid && bySid.get(sid)
    const b = matches?.length === 1 ? matches[0] : null
    let matched = false
    if (b && b.runtime === 'dsh' && b.workspace === r.project && b.sessionId === r.sessionId &&
        b.registration === 'bound' && b.serverId === serverId && b.parentSid === parentSid &&
        b.role === r.role && text(b.role) && text(b.displayName) && byAddress.get(b.address).length === 1 &&
        Number.isSafeInteger(b.revision) && b.revision > 0) {
      try { matched = signedBotId(serverId,b.address) === b.peerRef } catch { /* invalid public address */ }
    }
    if (!matched) reasons.push('原节点、地址指纹、父关系或角色版本未对齐')
    return { ...source, sid, parentSid, originalTitle:r.originalTitle, rationale:r.rationale,
      binding:matched ? {peerRef:b.peerRef,revision:b.revision,originalDisplayName:b.displayName} : null,
      proposed:reasons.length ? null : {sessionTitle:name,displayName:name}, reasons,
      execution:'未验证', feed:'未验证' }
  })
  const issues = []
  if (!entries.length || inventory.inventoryComplete !== true || !Array.isArray(inventory.expectedSessionIds) ||
      inventory.expectedSessionIds.length !== entries.length || new Set(inventory.expectedSessionIds).size !== entries.length ||
      !inventory.expectedSessionIds.every(id => text(id) && byId.has(id))) issues.push('全项目清单未对齐')
  if (!reservedNames.length || evidence.codexComplete !== true || evidence.freehandComplete !== true) issues.push('跨平台保留名未确认完整')
  if (rows.some(r => r.reasons.length)) issues.push('存在待核实或需跳过的会话')
  return {reviewOnly:true,serverId,issues,rows}
}

if (import.meta.main) {
  const paths = process.argv.slice(2)
  if (paths.length !== 2) throw Error('请传入人工清点 JSON 和独立绑定证明 JSON')
  const result = compare(...paths.map(p => JSON.parse(readFileSync(p,'utf8'))))
  console.log(JSON.stringify(result,null,2))
  if (result.issues.length) process.exitCode = 2
}
