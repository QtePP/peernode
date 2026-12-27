import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute, posix, win32 } from 'node:path'

// Mirror DSH @deepseek-ai/dsh-session-title/src/normalize.ts sanitization rules.
const OSC_SEQUENCE = /(?:\u001B\]|\u009D)(?:(?!\u0007|\u001B\\)[\s\S])*(?:\u0007|\u001B\\|$)/gu
const CSI_SEQUENCE = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/gu
const ESC_SEQUENCE = /\u001B[@-_]/gu
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu
const DIRECTIONAL_CONTROL = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/gu

// Mirror packages/peer-node/lib/session-bots.mjs public short-label constraint.
export const PEERNODE_LABEL_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._、·，（）()-]*$/u
export const DSH_DEFAULT_MAX_TITLE_BYTES = 80
export const PEERNODE_MAX_LABEL_LENGTH = 96

export function cleanTitleText(input) {
  return String(input ?? '')
    .replace(OSC_SEQUENCE, '')
    .replace(CSI_SEQUENCE, '')
    .replace(ESC_SEQUENCE, '')
    .replace(CONTROL_CHARACTER, '')
    .replace(DIRECTIONAL_CONTROL, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function truncateTitleUtf8(input, maxBytes = DSH_DEFAULT_MAX_TITLE_BYTES) {
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('maxBytes must be a positive integer')
  }
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input
  let used = 0
  let output = ''
  for (const ch of input) {
    const bytes = Buffer.byteLength(ch, 'utf8')
    if (used + bytes > maxBytes) break
    output += ch
    used += bytes
  }
  return output
}

export function normalizeDshTitle(input, maxBytes = DSH_DEFAULT_MAX_TITLE_BYTES) {
  return truncateTitleUtf8(cleanTitleText(input), maxBytes).trimEnd()
}

export function canonicalNameKey(name) {
  return cleanTitleText(name).toLowerCase()
}

export function computeSessionBotId({ runtime = 'dsh', workspace, sessionId }, { agentNamespace } = {}) {
  if (!runtime || !workspace || !sessionId) return null
  if (typeof workspace !== 'string' || workspace.length > 4096) return null
  if (/[\p{Cc}\p{Cs}]/u.test(workspace)) return null
  if (workspace.split(/[\\/]/).some(p => p === '.' || p === '..')) return null
  if (!(posix.isAbsolute(workspace) || (win32.isAbsolute(workspace) && /^[a-z]:[\\/]/i.test(workspace)))) {
    return null
  }
  const parts = [
    ...(agentNamespace ? ['session-bot/profile/1', agentNamespace] : ['session-bot/1']),
    runtime,
    workspace,
    sessionId,
  ]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.some(cell => cell.length > 0)) rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.some(cell => cell.length > 0)) rows.push(row)
  }
  if (rows.length === 0) return []
  const headers = rows[0].map(h => h.trim())
  return rows.slice(1).map(cells => {
    const obj = {}
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = cells[i] ?? ''
    }
    return obj
  })
}

function parseBool(value) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase()
    if (['true', '1', 'yes', 'y'].includes(lower)) return true
    if (['false', '0', 'no', 'n', ''].includes(lower)) return false
  }
  return Boolean(value)
}

export function loadInventoryFile(filePath) {
  const raw = readFileSync(filePath, 'utf8')
  const trimmed = raw.trim()
  if (!trimmed) {
    return { inventoryComplete: false, source: filePath, entries: [] }
  }
  if (filePath.endsWith('.csv')) {
    const rows = parseCsv(raw).map(row => ({
      project: row.project ?? row.workspace ?? '',
      sessionId: row.sessionId ?? row.session_id ?? '',
      originalTitle: row.originalTitle ?? row.original_title ?? '',
      proposedName: row.proposedName ?? row.proposed_name ?? row.newName ?? '',
      role: row.role ?? '',
      firstTask: row.firstTask ?? row.first_task ?? '',
      rationale: row.rationale ?? row.evidence ?? '',
      identityVerified: parseBool(row.identityVerified ?? row.identity_verified),
      runtime: row.runtime || 'dsh',
      origin: row.origin || 'root',
      parentSessionId: row.parentSessionId || row.parent_session_id || null,
      running: parseBool(row.running),
      redundantCandidate: parseBool(row.redundantCandidate ?? row.redundant_candidate),
      redundantReason: row.redundantReason ?? row.redundant_reason ?? '',
      promptRef: row.promptRef || row.prompt_ref || null,
    }))
    return { inventoryComplete: false, source: filePath, entries: rows }
  }
  if (filePath.endsWith('.jsonl') || filePath.endsWith('.ndjson')) {
    const entries = trimmed
      .split(/\r?\n/)
      .filter(line => line.trim().length > 0)
      .map(line => JSON.parse(line))
    return { inventoryComplete: false, source: filePath, entries }
  }
  const parsed = JSON.parse(raw)
  if (Array.isArray(parsed)) {
    return { inventoryComplete: false, source: filePath, entries: parsed }
  }
  return {
    inventoryComplete: parsed.inventoryComplete === true,
    agentNamespace: parsed.agentNamespace,
    source: filePath,
    entries: Array.isArray(parsed.entries) ? parsed.entries : [],
  }
}

/**
 * Load read-only external names (e.g. Codex catalog.json, team.json, or custom Codex inventory)
 * for global deduplication without reading any private keys or session transcripts.
 */
export function loadExternalNameSources(paths = []) {
  const external = []
  for (const filePath of paths) {
    if (!filePath) continue
    const raw = readFileSync(filePath, 'utf8')
    if (filePath.endsWith('.csv')) {
      for (const row of parseCsv(raw)) {
        const name = cleanTitleText(row.proposedName || row.name || row.newName || '')
        if (!name) continue
        external.push({
          name,
          key: canonicalNameKey(name),
          source: filePath,
          runtime: row.runtime || 'codex',
          ref: row.sessionId || row.threadId || row.id || row.alias || '',
        })
      }
      continue
    }
    const parsed = JSON.parse(raw)
    // PeerNode individuals/catalog.json format
    if (Array.isArray(parsed.people)) {
      for (const person of parsed.people) {
        if (!person?.name) continue
        external.push({
          name: cleanTitleText(person.name),
          key: canonicalNameKey(person.name),
          source: filePath,
          runtime: person.alias?.startsWith('dsh-') ? 'dsh-catalog' : 'codex',
          ref: person.alias || person.id || '',
        })
      }
      continue
    }
    // PeerNode peers/team.json format
    if (Array.isArray(parsed.peers)) {
      for (const peer of parsed.peers) {
        if (!peer?.name) continue
        external.push({
          name: cleanTitleText(peer.name),
          key: canonicalNameKey(peer.name),
          source: filePath,
          runtime: 'codex',
          ref: peer.threadId || peer.alias || peer.nodeId || '',
        })
      }
      continue
    }
    // Generic inventory / array format
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.entries) ? parsed.entries : [])
    for (const item of list) {
      const name = cleanTitleText(item?.proposedName || item?.newName || item?.name || '')
      if (!name) continue
      external.push({
        name,
        key: canonicalNameKey(name),
        source: filePath,
        runtime: item.runtime || 'codex',
        ref: item.sessionId || item.threadId || item.id || '',
      })
    }
  }
  return external
}

function detectMechanicalPattern(entries) {
  const names = entries
    .filter(e => e.status === 'ready' && e.normalizedName)
    .map(e => e.normalizedName)
  if (names.length < 4) return []
  const prefixes = new Map()
  for (const name of names) {
    const match = name.match(/^(.+?)(?:[-_·\s#]+\d+)$/u)
    if (match) {
      const prefix = match[1].trim()
      prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1)
    }
  }
  const warnings = []
  for (const [prefix, count] of prefixes) {
    if (count >= 3) {
      warnings.push(`检测到机械序号命名模式 "${prefix}-N"（共 ${count} 条），建议按实际职责起有区分度的短名`)
    }
  }
  return warnings
}

export function buildMappingPlan(inventory, options = {}) {
  const maxTitleBytes = options.maxTitleBytes ?? DSH_DEFAULT_MAX_TITLE_BYTES
  const externalNames = options.externalNames ?? []
  const agentNamespace = options.agentNamespace ?? inventory.agentNamespace

  const externalMap = new Map()
  for (const ext of externalNames) {
    if (!externalMap.has(ext.key)) externalMap.set(ext.key, [])
    externalMap.get(ext.key).push(ext)
  }

  const seenSessionIds = new Map()
  const seenDshNames = new Map()
  const records = []
  const errors = []
  const warnings = []
  const redundantCandidates = []

  const rawEntries = Array.isArray(inventory.entries) ? inventory.entries : []

  for (let index = 0; index < rawEntries.length; index++) {
    const raw = rawEntries[index] ?? {}
    const runtime = String(raw.runtime || 'dsh').trim()
    const project = String(raw.project ?? raw.workspace ?? '').trim()
    const sessionId = String(raw.sessionId ?? '').trim()
    const originalTitle = String(raw.originalTitle ?? '').trim()
    const proposedNameRaw = String(raw.proposedName ?? '').trim()
    const rationale = String(raw.rationale ?? '').trim()
    const role = String(raw.role ?? '').trim()
    const firstTask = String(raw.firstTask ?? '').trim()
    const origin = String(raw.origin || (raw.parentSessionId ? 'subagent' : 'root')).trim()
    const parentSessionId = raw.parentSessionId ? String(raw.parentSessionId).trim() : null
    const running = raw.running === true
    const redundantCandidate = raw.redundantCandidate === true
    const redundantReason = String(raw.redundantReason ?? '').trim()
    const promptRef = raw.promptRef ? String(raw.promptRef).trim() : null

    const itemErrors = []
    const itemWarnings = []

    if (!project) itemErrors.push('缺少 project（项目路径或名称）')
    if (!sessionId) itemErrors.push('缺少 sessionId（对话标识）')
    if (!originalTitle) itemErrors.push('缺少 originalTitle（原名，用于回滚）')

    if (sessionId) {
      if (seenSessionIds.has(sessionId)) {
        itemErrors.push(`sessionId 重复（首次出现于第 ${seenSessionIds.get(sessionId) + 1} 行）`)
      } else {
        seenSessionIds.set(sessionId, index)
      }
    }

    const explicitlyUnverified = raw.identityVerified === false || !proposedNameRaw || !rationale
    const normalizedName = proposedNameRaw ? normalizeDshTitle(proposedNameRaw, maxTitleBytes) : ''
    const rawCleaned = proposedNameRaw ? cleanTitleText(proposedNameRaw) : ''
    const byteLength = Buffer.byteLength(rawCleaned, 'utf8')

    if (proposedNameRaw && !normalizedName) {
      itemErrors.push('proposedName 清洗后为空，会被 DSH session/rename 拒绝')
    }
    if (byteLength > maxTitleBytes) {
      itemErrors.push(`proposedName 超过 DSH maxTitleBytes=${maxTitleBytes} 字节限制（当前 ${byteLength} 字节，将被截断为 "${normalizedName}"）`)
    }
    if (normalizedName && (normalizedName.length > PEERNODE_MAX_LABEL_LENGTH || !PEERNODE_LABEL_RE.test(normalizedName))) {
      itemWarnings.push('proposedName 不符合 PeerNode session-bots 公开短标签正则（用于 PeerNode role/task 时需单独提供合规短标签）')
    }

    if (origin === 'subagent') {
      itemWarnings.push('该对话为子代理会话（origin=subagent）：DSH session/rename 拒绝直接改名，仅写入映射表与 PeerNode 血缘索引，不调用普通改名接口')
    }
    if (running) {
      itemWarnings.push('该对话处于运行中：改名仅追加日志事件不打断运行，且严禁归档或删除')
    }

    let status = 'ready'
    if (itemErrors.length > 0) {
      status = 'invalid'
    } else if (explicitlyUnverified) {
      status = '待核实'
      if (!rationale) itemWarnings.push('缺少依据（rationale），已标记待核实')
      if (!proposedNameRaw) itemWarnings.push('缺少新名（proposedName），已标记待核实')
      if (raw.identityVerified === false) itemWarnings.push('人工清点标记 identityVerified=false，已标记待核实')
    }

    const nameKey = normalizedName ? canonicalNameKey(normalizedName) : ''
    if (status === 'ready' && nameKey) {
      if (!seenDshNames.has(nameKey)) seenDshNames.set(nameKey, [])
      seenDshNames.get(nameKey).push({ index, sessionId, name: normalizedName })

      const extHits = externalMap.get(nameKey)
      if (extHits && extHits.length > 0) {
        const hitDesc = extHits
          .slice(0, 3)
          .map(h => `${h.runtime}:${h.ref || h.name}`)
          .join(', ')
        itemErrors.push(`与外部/Codex 名册重名（${hitDesc}）`)
        status = 'conflict'
      }
    }

    const sid = isAbsolute(project)
      ? computeSessionBotId({ runtime, workspace: project, sessionId }, { agentNamespace })
      : null
    const parentSid = (parentSessionId && isAbsolute(project))
      ? computeSessionBotId({ runtime, workspace: project, sessionId: parentSessionId }, { agentNamespace })
      : null

    const canRenameViaDshApi = status === 'ready' && origin !== 'subagent' && normalizedName !== originalTitle

    const record = {
      index,
      runtime,
      project,
      sessionId,
      originalTitle,
      proposedName: proposedNameRaw,
      normalizedName,
      role: role || normalizedName,
      firstTask,
      rationale,
      identityVerified: raw.identityVerified === true,
      origin,
      parentSessionId,
      running,
      status,
      canRenameViaDshApi,
      redundantCandidate,
      redundantReason,
      errors: itemErrors,
      warnings: itemWarnings,
      peernode: {
        sid,
        parentSid,
        runtime,
        workspace: isAbsolute(project) ? project : null,
        sessionId,
        task: firstTask || normalizedName || null,
        role: role || normalizedName || null,
        promptRef,
        connected: false,
      },
    }

    if (redundantCandidate) {
      redundantCandidates.push({
        project,
        sessionId,
        originalTitle,
        proposedName: normalizedName || null,
        running,
        reason: redundantReason || '待补充具体冗余理由（不自动删除或归档）',
        action: 'list_only_no_delete_no_archive',
      })
    }

    records.push(record)
  }

  // Resolve internal DSH duplicate names across all rows
  for (const [, group] of seenDshNames) {
    if (group.length <= 1) continue
    const ids = group.map(g => g.sessionId).join(', ')
    for (const item of group) {
      const rec = records[item.index]
      rec.errors.push(`DSH 内部重名 "${item.name}"（涉及会话：${ids}）`)
      rec.status = 'conflict'
      rec.canRenameViaDshApi = false
    }
  }

  for (const rec of records) {
    for (const err of rec.errors) {
      errors.push(`[${rec.sessionId || `row#${rec.index + 1}`}] ${err}`)
    }
  }

  warnings.push(...detectMechanicalPattern(records))

  const summary = {
    total: records.length,
    ready: records.filter(r => r.status === 'ready').length,
    renameEligible: records.filter(r => r.canRenameViaDshApi).length,
    needsVerification: records.filter(r => r.status === '待核实').length,
    conflicts: records.filter(r => r.status === 'conflict').length,
    invalid: records.filter(r => r.status === 'invalid').length,
    subagents: records.filter(r => r.origin === 'subagent').length,
    running: records.filter(r => r.running).length,
    redundantCandidates: redundantCandidates.length,
    externalNamesChecked: externalNames.length,
    inventoryComplete: inventory.inventoryComplete === true,
  }

  const readyForBatchRename =
    summary.inventoryComplete &&
    summary.total > 0 &&
    summary.needsVerification === 0 &&
    summary.conflicts === 0 &&
    summary.invalid === 0

  return {
    schema: 'dsh.bot-rename-plan/1',
    generatedAt: new Date().toISOString(),
    maxTitleBytes,
    readyForBatchRename,
    blockReasons: [
      ...(!summary.inventoryComplete ? ['人工清点尚未标记完整（inventoryComplete !== true），禁止批量改名'] : []),
      ...(summary.total === 0 ? ['清点列表为空'] : []),
      ...(summary.needsVerification > 0 ? [`存在 ${summary.needsVerification} 条“待核实”对话，需先人工确认身份`] : []),
      ...(summary.conflicts > 0 ? [`存在 ${summary.conflicts} 条重名冲突，需全局去重后才能执行`] : []),
      ...(summary.invalid > 0 ? [`存在 ${summary.invalid} 条字段不合法记录`] : []),
    ],
    summary,
    errors,
    warnings,
    records,
    redundantCandidates,
  }
}

export function renderReviewMarkdown(plan) {
  const s = plan.summary
  const lines = [
    '# DSH 对话 Bot 命名映射审阅表',
    '',
    `> 生成时间：${plan.generatedAt} · 状态：${plan.readyForBatchRename ? '✅ 可执行批量改名' : '⏸️ 暂不可批量改名（仅审阅/干跑）'}`,
    '',
    '## 汇总',
    '',
    `- 总计对话：${s.total}（可调用官方改名：${s.renameEligible}，待核实：${s.needsVerification}，重名冲突：${s.conflicts}，不合法：${s.invalid}）`,
    `- 子代理会话（保留父子出处、不走普通改名）：${s.subagents} · 运行中对话：${s.running}`,
    `- 外部/Codex 全局去重参照条目：${s.externalNamesChecked} · 多余对话候选：${s.redundantCandidates}`,
    '',
  ]

  if (plan.blockReasons.length > 0) {
    lines.push('## 批量改名门禁阻断原因', '')
    for (const reason of plan.blockReasons) lines.push(`- ${reason}`)
    lines.push('')
  }

  if (plan.warnings.length > 0) {
    lines.push('## 提示与告警', '')
    for (const w of plan.warnings) lines.push(`- ${w}`)
    lines.push('')
  }

  lines.push(
    '## 映射明细（保留原名与依据，支持回滚）',
    '',
    '| 状态 | 项目 | 对话标识 | 原名 | 建议新名 | 来源/父会话 | 依据 | 备注 |',
    '|---|---|---|---|---|---|---|---|',
  )
  const esc = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
  for (const r of plan.records) {
    const parentInfo = r.origin === 'subagent'
      ? `subagent (parent: ${r.parentSessionId || '未知'})`
      : r.origin
    const notes = [...r.errors, ...r.warnings].join('；') || (r.canRenameViaDshApi ? '可改名' : '无需改名')
    lines.push(
      `| ${esc(r.status)} | ${esc(r.project)} | \`${esc(r.sessionId)}\` | ${esc(r.originalTitle)} | ${esc(r.normalizedName || '—')} | ${esc(parentInfo)} | ${esc(r.rationale || '—')} | ${esc(notes)} |`,
    )
  }

  lines.push('', '## 多余对话候选（仅列出，不删除、不归档、不打断运行）', '')
  if (plan.redundantCandidates.length === 0) {
    lines.push('暂无标记为多余的对话候选。')
  } else {
    lines.push('| 项目 | 对话标识 | 原名 | 运行中 | 候选理由 |', '|---|---|---|---|---|')
    for (const c of plan.redundantCandidates) {
      lines.push(`| ${esc(c.project)} | \`${esc(c.sessionId)}\` | ${esc(c.originalTitle)} | ${c.running ? '是（严禁打断）' : '否'} | ${esc(c.reason)} |`)
    }
  }

  lines.push('')
  return lines.join('\n')
}

export function exportPeerNodeMapping(plan) {
  return {
    schema: 'peernode.dsh-bot-mapping/1',
    generatedAt: plan.generatedAt,
    note: '仅建立 1:1 Bot 身份映射与建议角色标签，不代表已注册中继或已接入 PeerNode。',
    bots: plan.records
      .filter(r => r.status === 'ready')
      .map(r => ({
        sid: r.peernode.sid,
        parentSid: r.peernode.parentSid,
        runtime: r.runtime,
        workspace: r.peernode.workspace,
        sessionId: r.sessionId,
        parentSessionId: r.parentSessionId,
        origin: r.origin,
        displayName: r.normalizedName,
        originalTitle: r.originalTitle,
        role: r.peernode.role,
        task: r.peernode.task,
        promptRef: r.peernode.promptRef,
        rationale: r.rationale,
        connected: false,
      })),
  }
}

/**
 * Execute or dry-run official DSH `session/rename` calls.
 * `renameSession({ sessionId, title })` must wrap DSH's official SessionController.rename RPC
 * or Host `ctx.sessionTitle.rename(session, title)` — never mutate private JSONL/SQLite files.
 */
export async function applyRenamePlan(plan, { dryRun = true, renameSession } = {}) {
  if (!plan.readyForBatchRename) {
    return {
      ok: false,
      dryRun,
      applied: 0,
      skipped: plan.records.length,
      blockReasons: plan.blockReasons,
      journal: {
        schema: 'dsh.bot-rename-journal/1',
        createdAt: new Date().toISOString(),
        entries: [],
      },
    }
  }

  const targets = plan.records.filter(r => r.canRenameViaDshApi)
  const journalEntries = []

  if (dryRun) {
    for (const r of targets) {
      journalEntries.push({
        sessionId: r.sessionId,
        project: r.project,
        previousTitle: r.originalTitle,
        newTitle: r.normalizedName,
        status: 'dry-run',
      })
    }
    return {
      ok: true,
      dryRun: true,
      applied: 0,
      planned: targets.length,
      skipped: plan.records.length - targets.length,
      journal: {
        schema: 'dsh.bot-rename-journal/1',
        createdAt: new Date().toISOString(),
        entries: journalEntries,
      },
    }
  }

  if (typeof renameSession !== 'function') {
    throw new Error('缺少官方 DSH session/rename 执行器（renameSession 回调），拒绝直接改写私有存储')
  }

  let applied = 0
  let failed = 0
  for (const r of targets) {
    try {
      const res = await renameSession({ sessionId: r.sessionId, title: r.normalizedName })
      applied++
      journalEntries.push({
        sessionId: r.sessionId,
        project: r.project,
        previousTitle: r.originalTitle,
        newTitle: r.normalizedName,
        acceptedTitle: res?.title ?? r.normalizedName,
        seq: res?.seq ?? null,
        appliedAt: new Date().toISOString(),
        status: 'applied',
      })
    } catch (error) {
      failed++
      journalEntries.push({
        sessionId: r.sessionId,
        project: r.project,
        previousTitle: r.originalTitle,
        newTitle: r.normalizedName,
        error: error instanceof Error ? error.message : String(error),
        appliedAt: new Date().toISOString(),
        status: 'failed',
      })
    }
  }

  return {
    ok: failed === 0,
    dryRun: false,
    applied,
    failed,
    skipped: plan.records.length - targets.length,
    journal: {
      schema: 'dsh.bot-rename-journal/1',
      createdAt: new Date().toISOString(),
      entries: journalEntries,
    },
  }
}

export async function rollbackRenameJournal(journal, { dryRun = true, renameSession } = {}) {
  const entries = (journal?.entries ?? []).filter(e => e.status === 'applied')
  const results = []
  if (dryRun) {
    for (const e of entries) {
      results.push({
        sessionId: e.sessionId,
        restoreTitle: e.previousTitle,
        fromTitle: e.acceptedTitle ?? e.newTitle,
        status: 'dry-run',
      })
    }
    return { ok: true, dryRun: true, rolledBack: 0, planned: entries.length, results }
  }
  if (typeof renameSession !== 'function') {
    throw new Error('缺少官方 DSH session/rename 执行器，无法回滚')
  }
  let rolledBack = 0
  let failed = 0
  for (const e of entries) {
    try {
      const res = await renameSession({ sessionId: e.sessionId, title: e.previousTitle })
      rolledBack++
      results.push({
        sessionId: e.sessionId,
        restoreTitle: e.previousTitle,
        acceptedTitle: res?.title ?? e.previousTitle,
        seq: res?.seq ?? null,
        rolledBackAt: new Date().toISOString(),
        status: 'rolled-back',
      })
    } catch (error) {
      failed++
      results.push({
        sessionId: e.sessionId,
        restoreTitle: e.previousTitle,
        error: error instanceof Error ? error.message : String(error),
        rolledBackAt: new Date().toISOString(),
        status: 'failed',
      })
    }
  }
  return { ok: failed === 0, dryRun: false, rolledBack, failed, results }
}