import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  bindHumanIdentity,
  createPeerBot,
  createCodexBotAdapter,
  createDshBotAdapter,
  createDshPluginBridge,
  createFreehandBotAdapter,
} from '../src/index.mjs'

function makeClient(peerId) {
  const sent = []
  return {
    id: peerId,
    sent,
    async join(profile) { return { created: true, node: { id: peerId, ...profile, online: true } } },
    async call(body) {
      if (body.op === 'state') return { nodes: [] }
      return { ok: true }
    },
    async send(msg) {
      const message = { id: `m_${sent.length + 1}`, ...msg }
      sent.push(message)
      return { message, duplicate: false }
    },
  }
}

test('Codex adapter isolates worktree directories per issue and reuses thread across turns', async () => {
  const tmpDir = await mkdtemp(join(os.tmpdir(), 'peer-bot-sdk-codex-'))
  try {
    const human = await bindHumanIdentity({
      name: '尼卡',
      createIfMissing: true,
      bindingFile: join(tmpDir, 'human.json'),
    })
    const seen = []
    const bot = createPeerBot({
      client: makeClient('n_codex_test_0000000000000000000000000000001'),
      human,
      profile: { name: 'codex-1', runtime: 'codex', office: '工程官' },
      adapter: createCodexBotAdapter({
        worktreeBaseDir: join(tmpDir, 'worktrees'),
        async runner({ threadId, workspaceDir, prompt, history }) {
          seen.push({ threadId, workspaceDir, prompt, historyLen: history.length })
          return { reply: `done:${prompt}`, artifacts: [workspaceDir] }
        },
      }),
    })

    const r1 = await bot.handleEnvelope({ id: 'c1', mode: 'private', from: human.peerId, issueId: 'ui-issue-10', text: 'step 1' })
    const r2 = await bot.handleEnvelope({ id: 'c2', mode: 'private', from: human.peerId, issueId: 'ui-issue-10', text: 'step 2' })
    const r3 = await bot.handleEnvelope({ id: 'c3', mode: 'private', from: human.peerId, issueId: 'ui-issue-11', text: 'other issue' })

    assert.equal(r1.session.threadId, r2.session.threadId)
    assert.notEqual(r1.session.workspaceDir, r3.session.workspaceDir)
    assert.equal(seen[1].historyLen, 2, 'second turn on same issue must see prior exchange')
    assert.equal(seen[2].historyLen, 0, 'different issue must start with clean history')
    assert.ok((await stat(r1.session.workspaceDir)).isDirectory())
    assert.ok((await stat(r3.session.workspaceDir)).isDirectory())
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('DSH adapter maintains isolated toolState and works via createDshPluginBridge', async () => {
  const tmpDir = await mkdtemp(join(os.tmpdir(), 'peer-bot-sdk-dsh-'))
  try {
    const human = await bindHumanIdentity({
      name: '尼卡',
      createIfMissing: true,
      bindingFile: join(tmpDir, 'human.json'),
    })
    const bot = createPeerBot({
      client: makeClient('n_dsh_test_000000000000000000000000000000002'),
      human,
      profile: { name: 'feiyu', runtime: 'dsh', office: '执行官' },
      adapter: createDshBotAdapter({
        async agentLoop({ prompt, toolState, tools }) {
          assert.equal(typeof tools.peernode_send, 'function')
          assert.equal(typeof tools.peernode_reply, 'function')
          const count = (toolState.runs || 0) + 1
          return { reply: `dsh-run-${count}:${prompt}`, toolState: { runs: count } }
        },
      }),
    })

    const bridge = createDshPluginBridge({ bot })
    await bridge.onPluginReady()
    const first = await bridge.onInboundEnvelope({ id: 'd1', mode: 'private', from: human.peerId, text: 'hi' })
    const second = await bridge.onInboundEnvelope({ id: 'd2', mode: 'private', from: human.peerId, text: 'again' })
    await bridge.onPluginDispose()

    assert.equal(first.outcome.reply, 'dsh-run-1:hi')
    assert.equal(second.outcome.reply, 'dsh-run-2:again')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})

test('Freehand adapter persists per-session transcript.json across turns', async () => {
  const tmpDir = await mkdtemp(join(os.tmpdir(), 'peer-bot-sdk-fh-'))
  try {
    const human = await bindHumanIdentity({
      name: '尼卡',
      createIfMissing: true,
      bindingFile: join(tmpDir, 'human.json'),
    })
    const bot = createPeerBot({
      client: makeClient('n_fh_test_0000000000000000000000000000000003'),
      human,
      profile: { name: 'freehand-1', runtime: 'freehand', office: '复核官' },
      adapter: createFreehandBotAdapter({
        sessionsDir: join(tmpDir, 'sessions'),
        async runner({ prompt, transcript }) {
          return { reply: `fh(prev=${transcript.length}):${prompt}` }
        },
      }),
    })

    const r1 = await bot.handleEnvelope({ id: 'f1', mode: 'private', from: human.peerId, text: 'review issue:ui-issue-99' })
    const r2 = await bot.handleEnvelope({ id: 'f2', mode: 'private', from: human.peerId, issueId: 'ui-issue-99', text: 'check tests' })

    assert.equal(r1.session.sessionKey, 'issue:ui-issue-99')
    assert.equal(r1.outcome.reply, 'fh(prev=0):review issue:ui-issue-99')
    assert.equal(r2.outcome.reply, 'fh(prev=2):check tests')

    const saved = JSON.parse(await readFile(r1.session.meta.transcriptPath, 'utf8'))
    assert.equal(saved.schema, 'freehand.transcript/1')
    assert.equal(saved.entries.length, 4)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})
