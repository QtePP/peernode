#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  applyRenamePlan,
  buildMappingPlan,
  exportPeerNodeMapping,
  loadExternalNameSources,
  loadInventoryFile,
  renderReviewMarkdown,
  rollbackRenameJournal,
} from './lib.mjs'

function parseArgs(argv) {
  const [command, ...rest] = argv
  const opts = { codex: [], dryRun: true, useLocalPeerNodeCatalogs: false }
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg === '--input' || arg === '-i') opts.input = rest[++i]
    else if (arg === '--out' || arg === '-o') opts.out = rest[++i]
    else if (arg === '--codex') opts.codex.push(rest[++i])
    else if (arg === '--with-local-catalogs') opts.useLocalPeerNodeCatalogs = true
    else if (arg === '--journal') opts.journal = rest[++i]
    else if (arg === '--execute') opts.dryRun = false
    else if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--max-title-bytes') opts.maxTitleBytes = Number(rest[++i])
    else if (arg === '--dsh-url') opts.dshUrl = rest[++i]
    else if (arg === '--dsh-cookie') opts.dshCookie = rest[++i]
    else if (arg === '--help' || arg === '-h') opts.help = true
  }
  return { command, opts }
}

function defaultLocalCatalogPaths() {
  const base = join(homedir(), 'Library', 'Application Support', 'PeerNode')
  return [
    join(base, 'individuals', 'catalog.json'),
    join(base, 'peers', 'team.json'),
  ].filter(p => existsSync(p))
}

function createOfficialDshHttpRenamer({ dshUrl, dshCookie }) {
  if (!dshUrl || !dshCookie) {
    throw new Error(
      '执行真实改名需要官方认证凭据（--dsh-url 与环境变量 DSH_SESSION_COOKIE 或 --dsh-cookie），' +
      '或通过官方 DSH Host 插件调用 ctx.sessionController.rename / ctx.sessionTitle.rename。',
    )
  }
  const base = dshUrl.replace(/\/$/, '')
  return async ({ sessionId, title }) => {
    const res = await fetch(`${base}/api/session/rename`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: dshCookie,
      },
      body: JSON.stringify({ request: { sessionId, title } }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`DSH session/rename HTTP ${res.status}: ${body.slice(0, 200)}`)
    }
    return await res.json()
  }
}

function writeJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8')
}

function printHelp() {
  console.log(`DSH 对话 Bot 命名映射与可回滚改名工具（不读取 DSH 私有会话内容，不修改私有数据库）

用法:
  node tools/dsh-bot-rename/cli.mjs init-template --out <template.json>
  node tools/dsh-bot-rename/cli.mjs plan --input <inventory.json|csv|jsonl> [--codex <file>] [--with-local-catalogs] [--out <dir>]
  node tools/dsh-bot-rename/cli.mjs apply --input <plan-or-inventory.json> [--codex <file>] [--with-local-catalogs] [--out <journal.json>] [--dry-run | --execute --dsh-url <url>]
  node tools/dsh-bot-rename/cli.mjs rollback --journal <journal.json> [--dry-run | --execute --dsh-url <url>]
`)
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2))
  if (!command || opts.help) {
    printHelp()
    return
  }

  if (command === 'init-template') {
    const outPath = resolve(opts.out || 'dsh-inventory.template.json')
    const template = {
      schema: 'dsh.manual-inventory/1',
      inventoryComplete: false,
      note: '由用户逐个核实 DSH 对话后填写。不要仅凭旧标题猜身份；未确认身份请设 identityVerified=false。完成全部清点后将 inventoryComplete 改为 true。',
      entries: [
        {
          project: '/Users/apple/peernode',
          sessionId: 'example-session-id-001',
          originalTitle: '原对话标题（用于回滚）',
          proposedName: 'PeerNode · 核心契约',
          role: '核心契约',
          firstTask: '核对 session-bots 核心契约与接口边界',
          rationale: '人工核实首轮任务为设计 PeerNode session-bots 核心契约',
          identityVerified: true,
          runtime: 'dsh',
          origin: 'root',
          parentSessionId: null,
          running: false,
          redundantCandidate: false,
          redundantReason: '',
        },
        {
          project: '/Users/apple/peernode',
          sessionId: 'example-session-id-002',
          originalTitle: '未核实身份的对话',
          proposedName: '',
          role: '',
          firstTask: '',
          rationale: '',
          identityVerified: false,
          runtime: 'dsh',
          origin: 'root',
          parentSessionId: null,
          running: false,
          redundantCandidate: true,
          redundantReason: '与 001 同目标的早期试跑草稿（仅列出候选，不删除不归档）',
        },
      ],
    }
    writeJson(outPath, template)
    console.log(`已生成人工清点模板：${outPath}`)
    return
  }

  if (command === 'plan') {
    if (!opts.input) throw new Error('plan 命令需要 --input <file>')
    const inventory = loadInventoryFile(resolve(opts.input))
    const externalPaths = [
      ...opts.codex.map(p => resolve(p)),
      ...(opts.useLocalPeerNodeCatalogs ? defaultLocalCatalogPaths() : []),
    ]
    const externalNames = loadExternalNameSources(externalPaths)
    const plan = buildMappingPlan(inventory, {
      externalNames,
      maxTitleBytes: opts.maxTitleBytes,
    })

    if (opts.out) {
      const outDir = resolve(opts.out)
      mkdirSync(outDir, { recursive: true })
      writeJson(join(outDir, 'mapping-plan.json'), plan)
      writeFileSync(join(outDir, 'review.md'), renderReviewMarkdown(plan), 'utf8')
      writeJson(join(outDir, 'peernode-mapping.json'), exportPeerNodeMapping(plan))
      console.log(`已输出审阅报告与映射文件到：${outDir}`)
    } else {
      console.log(renderReviewMarkdown(plan))
    }
    if (!plan.readyForBatchRename) process.exitCode = 2
    return
  }

  if (command === 'apply') {
    if (!opts.input) throw new Error('apply 命令需要 --input <file>')
    const inputPath = resolve(opts.input)
    const raw = JSON.parse(readFileSync(inputPath, 'utf8'))
    const plan = raw.schema === 'dsh.bot-rename-plan/1'
      ? raw
      : buildMappingPlan(loadInventoryFile(inputPath), {
          externalNames: loadExternalNameSources([
            ...opts.codex.map(p => resolve(p)),
            ...(opts.useLocalPeerNodeCatalogs ? defaultLocalCatalogPaths() : []),
          ]),
          maxTitleBytes: opts.maxTitleBytes,
        })

    const renameSession = opts.dryRun
      ? undefined
      : createOfficialDshHttpRenamer({
          dshUrl: opts.dshUrl,
          dshCookie: opts.dshCookie || process.env.DSH_SESSION_COOKIE,
        })
    const result = await applyRenamePlan(plan, { dryRun: opts.dryRun, renameSession })
    if (opts.out) writeJson(resolve(opts.out), result.journal)
    console.log(JSON.stringify(result, null, 2))
    if (!result.ok) process.exitCode = 1
    return
  }

  if (command === 'rollback') {
    if (!opts.journal) throw new Error('rollback 命令需要 --journal <journal.json>')
    const journal = JSON.parse(readFileSync(resolve(opts.journal), 'utf8'))
    const renameSession = opts.dryRun
      ? undefined
      : createOfficialDshHttpRenamer({
          dshUrl: opts.dshUrl,
          dshCookie: opts.dshCookie || process.env.DSH_SESSION_COOKIE,
        })
    const result = await rollbackRenameJournal(journal, { dryRun: opts.dryRun, renameSession })
    console.log(JSON.stringify(result, null, 2))
    if (!result.ok) process.exitCode = 1
    return
  }

  throw new Error(`未知命令: ${command}`)
}

main().catch(err => {
  console.error(err.message || err)
  process.exitCode = 1
})