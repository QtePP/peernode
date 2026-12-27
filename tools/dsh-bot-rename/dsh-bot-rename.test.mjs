import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { sessionBotId } from '../../packages/peer-node/lib/session-bots.mjs'
import {
  applyRenamePlan,
  buildMappingPlan,
  computeSessionBotId,
  exportPeerNodeMapping,
  loadExternalNameSources,
  loadInventoryFile,
  normalizeDshTitle,
  renderReviewMarkdown,
  rollbackRenameJournal,
} from './lib.mjs'

function withTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-bot-rename-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('computeSessionBotId matches peer-node/session-bots sessionBotId', () => {
  const source = {
    runtime: 'dsh',
    workspace: '/Users/apple/peernode',
    sessionId: 'session-abc-123',
  }
  assert.equal(computeSessionBotId(source), sessionBotId(source))
  assert.equal(
    computeSessionBotId(source, { agentNamespace: 'desktop' }),
    sessionBotId(source, { agentNamespace: 'desktop' }),
  )
  assert.equal(computeSessionBotId({ runtime: 'dsh', workspace: 'relative/path', sessionId: 's1' }), null)
})

test('normalizeDshTitle strips ANSI/directional controls and truncates UTF-8 safely', () => {
  const dirty = '\u001B[31mPeerNode\u001B[0m\u200B · \n  核心契约  '
  assert.equal(normalizeDshTitle(dirty, 80), 'PeerNode · 核心契约')
  // 4 Chinese characters = 12 UTF-8 bytes; budget 10 bytes keeps 3 chars (9 bytes) without splitting code point.
  assert.equal(normalizeDshTitle('核心契约验证', 10), '核心契')
})

test('buildMappingPlan enforces manual verification, global dedupe with Codex, subagent rules, and redundant candidates', () => {
  const inventory = {
    inventoryComplete: false,
    entries: [
      {
        project: '/Users/apple/peernode',
        sessionId: 'sess-root-1',
        originalTitle: '随便聊聊',
        proposedName: 'PeerNode · 核心契约',
        role: '核心契约',
        firstTask: '核对 session-bots 契约',
        rationale: '人工核实首轮任务为核对 session-bots 契约',
        identityVerified: true,
        origin: 'root',
        running: true,
      },
      {
        project: '/Users/apple/peernode',
        sessionId: 'sess-child-1',
        originalTitle: '子任务',
        proposedName: 'PeerNode · 契约单测',
        role: '契约单测',
        firstTask: '补充 session-bots 测试',
        rationale: '由 sess-root-1 派生的子代理',
        identityVerified: true,
        origin: 'subagent',
        parentSessionId: 'sess-root-1',
      },
      {
        project: '/Users/apple/peernode',
        sessionId: 'sess-unverified',
        originalTitle: '旧对话',
        proposedName: '',
        rationale: '',
        identityVerified: false,
        redundantCandidate: true,
        redundantReason: '与 sess-root-1 重复的早期草稿',
      },
      {
        project: '/Users/apple/peernode',
        sessionId: 'sess-codex-clash',
        originalTitle: '旧对话2',
        proposedName: 'Codex · 运行时兼容',
        rationale: '人工核实',
        identityVerified: true,
      },
      {
        project: '/Users/apple/peernode',
        sessionId: 'sess-dup-a',
        originalTitle: '旧A',
        proposedName: '重复名称',
        rationale: '人工核实A',
        identityVerified: true,
      },
      {
        project: '/Users/apple/peernode',
        sessionId: 'sess-dup-b',
        originalTitle: '旧B',
        proposedName: '重复名称',
        rationale: '人工核实B',
        identityVerified: true,
      },
    ],
  }

  const externalNames = [
    { name: 'Codex · 运行时兼容', key: 'codex · 运行时兼容', source: 'catalog.json', runtime: 'codex', ref: 'runtime_compatibility' },
  ]

  const plan = buildMappingPlan(inventory, { externalNames })
  assert.equal(plan.readyForBatchRename, false)
  assert.equal(plan.summary.total, 6)
  assert.equal(plan.summary.ready, 2)
  assert.equal(plan.summary.renameEligible, 1) // subagent cannot use session/rename
  assert.equal(plan.summary.needsVerification, 1)
  assert.equal(plan.summary.conflicts, 3) // 1 codex clash + 2 internal dupes
  assert.equal(plan.summary.subagents, 1)
  assert.equal(plan.summary.running, 1)
  assert.equal(plan.redundantCandidates.length, 1)
  assert.equal(plan.redundantCandidates[0].action, 'list_only_no_delete_no_archive')

  const child = plan.records.find(r => r.sessionId === 'sess-child-1')
  assert.equal(child.canRenameViaDshApi, false)
  assert.equal(child.peernode.parentSid, plan.records[0].peernode.sid)

  const md = renderReviewMarkdown(plan)
  assert.match(md, /暂不可批量改名/)
  assert.match(md, /多余对话候选（仅列出，不删除、不归档、不打断运行）/)

  const pnMapping = exportPeerNodeMapping(plan)
  assert.equal(pnMapping.schema, 'peernode.dsh-bot-mapping/1')
  assert.equal(pnMapping.bots.length, 2)
  assert.equal(pnMapping.bots.every(b => b.connected === false), true)
})

test('applyRenamePlan and rollbackRenameJournal execute and roll back via official callback', async () => {
  const inventory = {
    inventoryComplete: true,
    entries: [
      {
        project: '/Users/apple/peernode',
        sessionId: 'sess-1',
        originalTitle: '旧标题1',
        proposedName: 'PeerNode · 网关审计',
        role: '网关审计',
        firstTask: '核查 3889 网关',
        rationale: '人工确认首轮任务为网关审计',
        identityVerified: true,
      },
      {
        project: '/Users/apple/peernode',
        sessionId: 'sess-2',
        originalTitle: '旧标题2',
        proposedName: 'PeerNode · 插件桥接',
        role: '插件桥接',
        firstTask: '对接 dsh-peernode-bots',
        rationale: '人工确认首轮任务为插件桥接',
        identityVerified: true,
      },
    ],
  }

  const plan = buildMappingPlan(inventory)
  assert.equal(plan.readyForBatchRename, true)

  const dry = await applyRenamePlan(plan, { dryRun: true })
  assert.equal(dry.ok, true)
  assert.equal(dry.planned, 2)
  assert.equal(dry.applied, 0)

  const calls = []
  let seq = 10
  const renameSession = async ({ sessionId, title }) => {
    calls.push({ sessionId, title })
    return { title, seq: ++seq }
  }

  const applied = await applyRenamePlan(plan, { dryRun: false, renameSession })
  assert.equal(applied.ok, true)
  assert.equal(applied.applied, 2)
  assert.deepEqual(calls, [
    { sessionId: 'sess-1', title: 'PeerNode · 网关审计' },
    { sessionId: 'sess-2', title: 'PeerNode · 插件桥接' },
  ])

  const rbDry = await rollbackRenameJournal(applied.journal, { dryRun: true })
  assert.equal(rbDry.ok, true)
  assert.equal(rbDry.planned, 2)

  calls.length = 0
  const rb = await rollbackRenameJournal(applied.journal, { dryRun: false, renameSession })
  assert.equal(rb.ok, true)
  assert.equal(rb.rolledBack, 2)
  assert.deepEqual(calls, [
    { sessionId: 'sess-1', title: '旧标题1' },
    { sessionId: 'sess-2', title: '旧标题2' },
  ])
})

test('CSV and external PeerNode catalog loading work end-to-end via CLI', t => {
  const dir = withTempDir(t)
  const csvPath = join(dir, 'inventory.csv')
  writeFileSync(
    csvPath,
    [
      'project,sessionId,originalTitle,proposedName,role,firstTask,rationale,identityVerified',
      '/Users/apple/peernode,sess-csv-1,原名一,PeerNode · 测试专员,测试专员,验证映射脚本,人工核实首轮任务,true',
    ].join('\n'),
    'utf8',
  )
  const loaded = loadInventoryFile(csvPath)
  assert.equal(loaded.entries.length, 1)
  assert.equal(loaded.entries[0].identityVerified, true)

  const extPath = join(dir, 'codex-team.json')
  writeFileSync(
    extPath,
    JSON.stringify({
      peers: [{ alias: 'codex', name: 'Codex · 端侧', threadId: 't-1' }],
    }),
    'utf8',
  )
  const ext = loadExternalNameSources([extPath])
  assert.equal(ext.length, 1)
  assert.equal(ext[0].name, 'Codex · 端侧')

  const cliPath = resolve('tools/dsh-bot-rename/cli.mjs')
  const templatePath = join(dir, 'template.json')
  execFileSync(process.execPath, [cliPath, 'init-template', '--out', templatePath], { encoding: 'utf8' })
  assert.equal(existsSync(templatePath), true)

  const outDir = join(dir, 'plan-out')
  // Template has inventoryComplete: false, so CLI exits with code 2 while still writing review artifacts.
  let exitCode = 0
  try {
    execFileSync(process.execPath, [cliPath, 'plan', '--input', templatePath, '--codex', extPath, '--out', outDir], {
      encoding: 'utf8',
    })
  } catch (err) {
    exitCode = err.status
  }
  assert.equal(exitCode, 2)
  assert.equal(existsSync(join(outDir, 'mapping-plan.json')), true)
  assert.equal(existsSync(join(outDir, 'review.md')), true)
  assert.equal(existsSync(join(outDir, 'peernode-mapping.json')), true)
  const review = readFileSync(join(outDir, 'review.md'), 'utf8')
  assert.match(review, /PeerNode · 核心契约/)
})

test('read-only global deduplication against real local PeerNode team/catalog files when present', () => {
  const base = join(homedir(), 'Library', 'Application Support', 'PeerNode')
  const paths = [
    join(base, 'peers', 'team.json'),
    join(base, 'individuals', 'catalog.json'),
  ].filter(p => existsSync(p))
  if (paths.length === 0) return

  const externalNames = loadExternalNameSources(paths)
  assert.ok(externalNames.length > 0)

  const plan = buildMappingPlan(
    {
      inventoryComplete: true,
      entries: [
        {
          project: '/Users/apple/peernode',
          sessionId: 'sess-live-check',
          originalTitle: '原名',
          proposedName: 'Codex · 端侧', // known name in local team.json
          rationale: '测试与本机 Codex 真实名册碰撞检测',
          identityVerified: true,
        },
      ],
    },
    { externalNames },
  )
  assert.equal(plan.readyForBatchRename, false)
  assert.equal(plan.summary.conflicts, 1)
})
