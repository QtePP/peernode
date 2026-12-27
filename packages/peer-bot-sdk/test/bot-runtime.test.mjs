import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  RECEIPT_SCHEMA,
  bindHumanIdentity,
  createFileSessionStore,
  createPeerBot,
  defineBotAdapter,
} from '../src/index.mjs'

function createMockRelayClient(peerId, directory = []) {
  const sent = []
  const calls = []
  const wakeQueue = []
  const sleeps = []
  return {
    id: peerId,
    sent,
    calls,
    wakeQueue,
    sleeps,
    async join(profile) {
      const node = { id: peerId, ...profile, online: true }
      directory.push(node)
      return { created: true, node }
    },
    async call(body) {
      calls.push(body)
      if (body.op === 'state') return { nodes: directory }
      return { ok: true }
    },
    async send(msg) {
      const message = { id: `sent_${sent.length + 1}`, ...msg }
      sent.push(message)
      return { message, duplicate: false }
    },
    async wake() {
      const next = wakeQueue.shift()
      if (!next) return { status: 'idle' }
      return { status: 'active', token: next.token || 'tok_1', message: next.message }
    },
    async sleep(payload) {
      sleeps.push(payload)
      return { ok: true }
    },
  }
}

test('PeerBot isolates issue sessions, injects human context & 3 standard tools, and emits receipt', async () => {
  const tmpDir = await mkdtemp(join(os.tmpdir(), 'peer-bot-sdk-runtime-'))
  try {
    const human = await bindHumanIdentity({
      name: '尼卡',
      nationality: '人国',
      createIfMissing: true,
      bindingFile: join(tmpDir, 'human.json'),
    })
    const memoryFile = join(tmpDir, 'MEMORY.md')
    await writeFile(memoryFile, '# Bot Memory\nNever mix ui-issue contexts.\n', 'utf8')

    const directory = [
      { id: 'n_peer_reviewer_00000000000000000000000000001', name: 'rev', runtime: 'freehand', office: '复核官', online: true, skills: ['review'] },
    ]
    const client = createMockRelayClient('n_bot_core_000000000000000000000000000000001', directory)
    const bridgeReceipts = []

    const adapter = defineBotAdapter({
      name: 'test-bot',
      runtime: 'codex',
      async runTurn(session, envelope, ctx) {
        assert.ok(ctx.humanContextPrompt.includes(human.peerId))
        assert.ok(ctx.bot.longTermMemory.includes('Never mix ui-issue contexts.'))
        const dir = await ctx.tools.peernode_directory({ office: '复核官' })
        assert.equal(dir.total, 1)
        return {
          status: 'completed',
          reply: `handled:${session.sessionKey}:${envelope.text}`,
          artifacts: [`/tmp/${session.sessionKey}.txt`],
        }
      },
    })

    const bot = createPeerBot({
      client,
      human,
      adapter,
      sessionStoreFile: join(tmpDir, 'sessions.json'),
      bridge: async receipt => {
        bridgeReceipts.push(receipt)
        return { forwarded: true }
      },
      profile: {
        name: 'core-bot',
        runtime: 'codex',
        office: '工程官',
        memoryFiles: [memoryFile],
      },
    })

    const initInfo = await bot.init()
    assert.equal(initInfo.peerId, client.id)
    assert.equal(initInfo.registration.ownerPeerId, human.peerId)
    assert.ok(client.calls.some(c => c.op === 'meet' && c.target === human.peerId))

    // Concurrent issue isolation
    const [rA, rB, rDm] = await Promise.all([
      bot.handleEnvelope({ id: 'e1', mode: 'private', from: human.peerId, issueId: 'ui-issue-1', text: 'fix A' }),
      bot.handleEnvelope({ id: 'e2', mode: 'private', from: human.peerId, issueId: 'ui-issue-2', text: 'fix B' }),
      bot.handleEnvelope({ id: 'e3', mode: 'private', from: human.peerId, text: 'hello dm' }),
    ])

    assert.equal(rA.session.sessionKey, 'issue:ui-issue-1')
    assert.equal(rB.session.sessionKey, 'issue:ui-issue-2')
    assert.equal(rDm.session.sessionKey, `dm:${human.peerId}`)
    assert.notEqual(rA.session.sessionId, rB.session.sessionId)
    assert.equal(rA.receipt.receipt.schema, RECEIPT_SCHEMA)
    assert.equal(rA.receipt.acked, true)
    assert.equal(bridgeReceipts.length, 3)

    // Deduplication: re-handling e1 must not run turn twice or emit duplicate receipt
    const dup = await bot.handleEnvelope({ id: 'e1', mode: 'private', from: human.peerId, issueId: 'ui-issue-1', text: 'fix A' })
    assert.equal(dup.outcome.duplicate, true)
    assert.equal(dup.receipt, null)

    // Loop protection: receipt messages & public messages (DM-only wake) are skipped
    const skippedReceipt = await bot.handleEnvelope({
      id: 'e-rcpt',
      mode: 'private',
      from: human.peerId,
      requestId: 'pee1-receipt-e1',
      text: JSON.stringify({ schema: RECEIPT_SCHEMA }),
    })
    assert.equal(skippedReceipt.outcome.skipped, true)

    const skippedPublic = await bot.handleEnvelope({
      id: 'e-pub',
      mode: 'public',
      channel: 'plaza',
      from: human.peerId,
      text: '@core-bot hello public',
    })
    assert.equal(skippedPublic.outcome.skipped, true)
    assert.equal(skippedPublic.outcome.reason, 'dm_only_wake')

    // Persistence check: reload file session store
    const reloadedStore = await createFileSessionStore(join(tmpDir, 'sessions.json'))
    assert.equal(reloadedStore.size(), 3)
    assert.equal(reloadedStore.hasProcessed('e1'), true)

    // Wake -> Turn -> Sleep cycle via pollOnce
    client.wakeQueue.push({
      token: 'wake_tok_42',
      message: { id: 'e-wake-1', mode: 'private', from: human.peerId, text: 'ping via wake' },
    })
    const polled = await bot.pollOnce()
    assert.equal(polled.processed, true)
    assert.equal(client.sleeps.length, 1)
    assert.equal(client.sleeps[0].token, 'wake_tok_42')
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})
