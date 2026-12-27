#!/usr/bin/env node
import os from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  bindHumanIdentity,
  createPeerBot,
  createCodexBotAdapter,
  createDshBotAdapter,
  createFreehandBotAdapter,
} from '../src/index.mjs'

function createInMemoryRelayClient(peerId, directory = []) {
  const sent = []
  const acks = []
  const calls = []
  return {
    id: peerId,
    sent,
    acks,
    calls,
    async join(profile) {
      const node = { id: peerId, ...profile, online: true }
      directory.push(node)
      return { created: true, node }
    },
    async call(body) {
      calls.push(body)
      if (body.op === 'state') return { nodes: directory }
      if (body.op === 'ack') {
        acks.push(body.id)
        return { ok: true }
      }
      return { ok: true }
    },
    async send(msg) {
      const message = { id: `msg_${sent.length + 1}`, ...msg }
      sent.push(message)
      return { message, duplicate: false }
    },
  }
}

const tmpDir = await mkdtemp(join(os.tmpdir(), 'peer-bot-sdk-demo-'))
try {
  // Step 1: Bind global human node identity once (~/.peernode/human.json)
  const human = await bindHumanIdentity({
    name: '尼卡',
    nationality: '人国',
    createIfMissing: true,
    bindingFile: join(tmpDir, 'human.json'),
  })

  const directory = []

  // Step 2: Boot Codex / DSH / Freehand bots sharing the same human anchor
  const codexBot = createPeerBot({
    client: createInMemoryRelayClient('n_codex_demo_0000000000000000000000000000001', directory),
    human,
    profile: { name: 'codex-engineer', runtime: 'codex', office: '工程官', skills: ['ts', 'git'] },
    adapter: createCodexBotAdapter({
      worktreeBaseDir: join(tmpDir, 'codex-worktrees'),
      async runner({ threadId, workspaceDir, prompt, tools, human: owner }) {
        const peers = await tools.peernode_directory({ office: '执行官' })
        return {
          reply: `[Codex:${threadId}] 为 ${owner.name} 处理完成 (${prompt})，隔离目录=${workspaceDir}，发现执行官=${peers.total}`,
          artifacts: [workspaceDir],
        }
      },
    }),
  })

  const dshBot = createPeerBot({
    client: createInMemoryRelayClient('n_dsh_demo_000000000000000000000000000000002', directory),
    human,
    profile: { name: 'feiyu-executor', runtime: 'dsh', office: '执行官', skills: ['dsh', 'automation'] },
    adapter: createDshBotAdapter({
      async agentLoop({ sessionId, prompt, systemPrompt }) {
        return {
          reply: `[DSH:${sessionId}] 已识别人类锚点=${systemPrompt.includes(human.peerId)}，回复：${prompt}`,
        }
      },
    }),
  })

  const freehandBot = createPeerBot({
    client: createInMemoryRelayClient('n_fh_demo_0000000000000000000000000000000003', directory),
    human,
    profile: { name: 'freehand-reviewer', runtime: 'freehand', office: '复核官', skills: ['review'] },
    adapter: createFreehandBotAdapter({
      sessionsDir: join(tmpDir, 'freehand-sessions'),
      async runner({ sessionId, transcriptPath, prompt }) {
        return {
          reply: `[Freehand:${sessionId}] 复核通过：${prompt}`,
          artifacts: [transcriptPath],
        }
      },
    }),
  })

  await Promise.all([codexBot.init(), dshBot.init(), freehandBot.init()])

  // Work order vs DM session isolation check
  const r1 = await codexBot.handleEnvelope({
    id: 'env-issue-42',
    mode: 'private',
    from: human.peerId,
    issueId: 'ui-issue-42',
    text: '修复登录页按钮对齐问题',
  })
  const r2 = await dshBot.handleEnvelope({
    id: 'env-dm-1',
    mode: 'private',
    from: human.peerId,
    text: '帮我查一下今天的工作进度',
  })
  const r3 = await freehandBot.handleEnvelope({
    id: 'env-issue-42-review',
    mode: 'private',
    from: codexBot.peerId,
    text: '请复核 issue:ui-issue-42 的改动',
  })

  console.log(JSON.stringify({
    human: { peerId: human.peerId, name: human.name, nationality: human.nationality },
    codex: { sessionKey: r1.session.sessionKey, reply: r1.outcome.reply, receiptSchema: r1.receipt?.receipt.schema },
    dsh: { sessionKey: r2.session.sessionKey, reply: r2.outcome.reply, receiptSchema: r2.receipt?.receipt.schema },
    freehand: { sessionKey: r3.session.sessionKey, reply: r3.outcome.reply, transcript: r3.session.meta.transcriptPath },
  }, null, 2))
} finally {
  await rm(tmpDir, { recursive: true, force: true })
}
