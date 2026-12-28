import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPeerBot, createDshBotAdapter } from '../src/index.mjs'

const integrated = { skip: Number(process.versions.node.split('.')[0]) < 24 || !process.getBuiltinModule('node:sqlite') }
const names = ['create', 'get', 'list', 'update'].map(n => 'peernode_board_' + n)
const boardNames = tools => Object.keys(tools).filter(k => k.startsWith('peernode_board_')).sort()
const issue = { id: 'i1', from: 'sender', mode: 'private', issueId: 'PRIVATE_ID', text: 'PRIVATE_TEXT' }
const local = { emitReceipt: false }

async function setup(t, runTurn, { dsh = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'sdk-board-'))
  const directory = join(root, 'board')
  const { createRelay } = await import('../../peer-node/lib/http.mjs')
  const { createIdentity } = await import('../../peer-node/web/identity.js')
  const { connect } = await import('../../peer-node/web/client.js')
  const { openBotBoard } = await import('../../peer-node/board/store.mjs')
  const relay = await createRelay({ directory: join(root, 'relay'), port: 0 })
  const client = await connect(relay.url, await createIdentity())
  const adapter = dsh ? createDshBotAdapter({ agentLoop: runTurn }) :
    { name: 'test adapter', runtime: 'codex', runTurn }
  const bot = createPeerBot({
    adapter, client, humanBindingFile: join(root, 'none.json'), boardDirectory: directory,
    profile: { name: '演示助手', runtime: adapter.runtime, memory: 'PRIVATE_MEMORY' },
  })
  const db = openBotBoard({ directory })
  t.after(async () => {
    await bot.stop()
    db.close()
    await relay.close()
    await rm(root, { recursive: true, force: true })
  })
  const { registration } = await bot.init()
  return { client, bot, db, registration }
}

test('signed SDK registration exposes Board methods and issue context in a DSH runner', integrated, async t => {
  let retained
  const { bot, db, registration } = await setup(t, async ({ tools, boardTask }) => {
    assert.deepEqual(boardNames(tools), names)
    assert.ok(boardTask?.taskId)
    const info = await tools.peernode_board_get({ taskId: boardTask.taskId })
    assert.equal(info.task.state, 'running')
    await tools.peernode_board_update({
      taskId: boardTask.taskId, expectedRevision: info.revision, requestId: 'mark',
      state: 'done', summary: '核对通过', percent: 100, result: '公开交付',
    })
    retained = tools.peernode_board_list
    return 'PRIVATE_ANSWER'
  }, { dsh: true })
  assert.deepEqual(registration.capabilities.tools.filter(n => names.includes(n)).sort(), names)
  const { outcome } = await bot.handleEnvelope(issue, local)
  assert.equal(outcome.metrics.mountedToolCount, 7)
  assert.equal(outcome.metrics.toolCalls, 2)
  const before = db.snapshot()
  assert.equal(before.tasks.length, 1)
  assert.equal(before.tasks[0].state, 'done')
  assert.equal(before.tasks[0].result, '公开交付')
  assert.doesNotMatch(JSON.stringify(before), /PRIVATE_/)
  await assert.rejects(() => retained())
  assert.equal((await bot.handleEnvelope(issue, local)).outcome.duplicate, true)
  assert.deepEqual(db.snapshot(), before)
})

test('private chat and receipts do not create work, and execution alone is never acceptance', integrated, async t => {
  const { bot, db } = await setup(t, async (s, m, ctx) => {
    assert.deepEqual(boardNames(ctx.tools), names)
    if (s.kind === 'dm') assert.ok(!ctx.boardTask)
    if (m.id === 'failed') throw new Error('PRIVATE_ERROR')
    return 'PRIVATE_ANSWER'
  })
  await bot.handleEnvelope({ ...issue, id: 'chat', issueId: undefined, boardDispatch: true }, local)
  await bot.handleEnvelope({ ...issue, id: 'receipt', receipt: true }, local)
  await bot.handleEnvelope({ ...issue, id: 'public', mode: 'public' }, local)
  assert.equal(db.snapshot().tasks.length, 0)
  await bot.handleEnvelope(issue, local)
  await bot.handleEnvelope({ ...issue, id: 'follow-up' }, local)
  assert.equal(db.snapshot().tasks.length, 1)
  await assert.rejects(() => bot.handleEnvelope({ ...issue, id: 'failed', issueId: 'PRIVATE_OTHER' }, local), /PRIVATE_ERROR/)
  const { tasks } = db.snapshot()
  assert.deepEqual(tasks.map(t => t.state).sort(), ['blocked', 'review'])
  assert.doesNotMatch(JSON.stringify(tasks), /PRIVATE_/)
})

test('owner opt-out and relay changes stop an SDK task from writing', integrated, async t => {
  const { bot, db, client } = await setup(t, async (_s, _m, { tools }) => {
    assert.deepEqual(boardNames(tools), [])
    return 'ok'
  })
  const actor = () => db.snapshot().bots[0]
  assert.ok(actor())
  const toggle = enabled => db.configure({ id: actor().id, enabled, expectedRevision: actor().revision })
  toggle(false)
  await bot.handleEnvelope(issue, local)
  toggle(true)
  client.info.serverId = 'changed'
  await bot.handleEnvelope({ ...issue, id: 'other' }, local)
  assert.equal(db.snapshot().tasks.length, 0)
})

test('an SDK client without a relay binding retains the three communication tools', async () => {
  const client = {
    id: 'fixture', async join() { return { created: true } },
    async call() { return {} }, async send() { assert.fail('unexpected send') },
  }
  const bot = createPeerBot({
    client, human: { kind: 'human', peerId: 'test-owner' },
    profile: { name: '旧适配器', runtime: 'dsh' },
    adapter: { name: 'fixture', runtime: 'dsh', async runTurn(_s, _m, ctx) {
      assert.ok(!ctx.boardTask)
      assert.equal(Object.keys(ctx.tools).length, 3)
      return 'ok'
    } },
  })
  await bot.handleEnvelope(issue, local)
  await bot.stop()
})

test('custom registration errors and unverified clients preserve the original SDK contract', async () => {
  const profile = { name: '兼容性测试', runtime: 'codex' }
  const client = {
    id: 'n_' + 'a'.repeat(43), info: { serverId: 'synthetic' },
    async call() { throw Error('no signed node') },
    async send() { assert.fail('unexpected send') },
  }
  for (const entry of [
    undefined, { peerId: 'other' }, { peerId: client.id, runtime: 'dsh' }, { peerId: client.id },
  ]) {
    const bot = createPeerBot({
      client, profile, human: {kind: 'human', peerId: 'fixture'},
      adapter: {
        name: 'compatibility', runtime: 'codex', registerBot: async () => entry,
        async runTurn(_s, _e, ctx) {
          assert.deepEqual(boardNames(ctx.tools), [])
          return { status: 'completed' }
        },
      },
    })
    const init = await bot.init()
    assert.equal(init.registration, entry)
    const turn = await bot.handleEnvelope(issue, local)
    assert.equal(turn.outcome.metrics.mountedToolCount, 3)
    await bot.stop()
  }
})
