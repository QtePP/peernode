import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRelay } from '../../lib/http.mjs'
import { connect } from '../../web/client.js'
import { createIdentity } from '../../web/identity.js'
import { createRuntimeDaemon } from '../../runtime-daemon/daemon.mjs'
import { createMemorySessionStore, registerBot, resolveSession, runTurn } from './index.mjs'

const names = ['create', 'get', 'list', 'update'].map(k => 'peernode_board_' + k)
const boardNames = tools => Object.keys(tools).filter(k => k.startsWith('peernode_board_')).sort()
const profile = { name: '验收助手', runtime: 'codex' }

// The relay and credentials are ephemeral. No installed client, inbox, or model is used.
async function isolated(t) {
  const root = await mkdtemp(join(tmpdir(), 'pn-board-actor-'))
  const prior = process.env.PEERNODE_BOARD_DIR
  const directory = process.env.PEERNODE_BOARD_DIR = join(root, 'board')
  const relay = await createRelay({ directory: join(root, 'relay'), port: 0 })
  t.after(async () => {
    if (prior === undefined) delete process.env.PEERNODE_BOARD_DIR
    else process.env.PEERNODE_BOARD_DIR = prior
    await relay.close()
    await rm(root, { recursive: true, force: true })
  })
  const client = await connect(relay.url, await createIdentity())
  const store = createMemorySessionStore()
  function turn(id, extra, executor, options = {}) {
    const message = { id, text: 'PRIVATE_MESSAGE', mode: 'private', from: 'sender', ...extra }
    return runTurn(resolveSession(message, store), message, { client, store, executor, ...options })
  }
  async function open() {
    const { openBotBoard } = await import('../../board/store.mjs')
    const board = openBotBoard({ directory })
    t.after(() => board.close())
    return board
  }
  return { client, turn, open, relay, identitiesDir: join(root, 'identities') }
}

test('a signed Bot gains four scoped board methods and can explicitly supply an approved result', async t => {
  const { client, turn, open } = await isolated(t)
  await registerBot(client, profile)
  const result = await turn('m1', { issueId: 'PRIVATE_ID' }, async ({ boardTask, tools }) => {
    assert.deepEqual(boardNames(tools), names)
    assert.ok(boardTask?.taskId)
    const current = await tools.peernode_board_get({ taskId: boardTask.taskId })
    assert.equal(current.task.state, 'running')
    assert.equal(current.task.percent, null)
    await tools.peernode_board_update({ taskId: current.taskId, requestId: 'explicit',
      expectedRevision: current.revision, state: 'done', summary: '核对通过', percent: 100, result: '公开交付' })
    return { status: 'completed', reply: 'PRIVATE_REPLY' }
  })
  assert.equal(result.metrics.mountedToolCount, 7)
  assert.equal(result.metrics.toolCalls, 2)
  const db = await open()
  const { tasks, bots } = db.snapshot()
  assert.equal(bots.length, 1)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].bid, bots[0].id)
  assert.equal(tasks[0].result, '公开交付')
  assert.doesNotMatch(JSON.stringify(tasks), /PRIVATE_/)
})

test('automatic observations are restricted to accepted work and never equate a finished turn with acceptance', async t => {
  const { client, turn, open } = await isolated(t)
  await registerBot(client, profile)
  const work = async () => ({ status: 'completed', summary: 'PRIVATE_SUMMARY', artifacts: ['PRIVATE_PATH'] })
  await turn('chat', {}, work)
  await turn('receipt', { issueId: 'ignored', receipt: true }, work)
  const one = await turn('work', { issueId: 'PRIVATE_TICKET' }, work)
  assert.equal(one.metrics.mountedToolCount, 7)
  const db = await open()
  const snapshot = () => db.snapshot().tasks
  assert.equal(snapshot().length, 1)
  assert.equal(snapshot()[0].state, 'review')
  assert.notEqual(snapshot()[0].percent, 100)
  const retry = await turn('work', { issueId: 'PRIVATE_TICKET' }, work)
  assert.equal(retry.duplicate, true)
  assert.equal(snapshot().length, 1)
  await assert.rejects(turn('failure', { issueId: 'f' }, async () => { throw Error('PRIVATE_FAILURE') }), /PRIVATE_FAILURE/)
  await turn('unconfirmed', { issueId: 'u' }, () => ({status: 'unconfirmed'}))
  await turn('cancelled', { issueId: 'c' }, () => ({status: 'cancelled'}))
  assert.deepEqual(snapshot().map(row => row.state).sort(), ['blocked', 'blocked', 'cancelled', 'review'])
  assert.doesNotMatch(JSON.stringify(snapshot()), /PRIVATE_/)
})

test('disabled and stale runtime authority cannot write even through a captured tool', async t => {
  const { client, turn, open } = await isolated(t)
  await registerBot(client, profile)
  await turn('active', {}, async ({tools}) => assert.deepEqual(boardNames(tools), names))
  const db = await open()
  const me = () => db.snapshot().bots[0]
  const set = enabled => db.configure({ id: me().id, expectedRevision: me().revision, enabled })
  await turn('check', {}, async ({ tools }) => {
    const create = () => tools.peernode_board_create({ taskId: 'q1', requestId: 'r1', title: '测试' })
    assert.deepEqual(boardNames(tools), names)
    set(false)
    await assert.rejects(create)
    set(true)
    const originalCall = client.call
    client.call = async () => ({ node: { id: client.id, kind: 'bot', runtime: 'different' } })
    try { await assert.rejects(create) } finally { client.call = originalCall }
  })
  set(false)
  await registerBot(client, profile)
  await turn('disabled', { issueId: 'hidden' }, async ({ tools }) => assert.deepEqual(boardNames(tools), []))
  assert.equal(me().enabled, false)
  assert.deepEqual(db.snapshot().tasks, [])
})

test('human or unregistered turns do not acquire tools', async t => {
  const { client, turn } = await isolated(t)
  const check = async ({ tools }) => {
    assert.deepEqual(boardNames(tools), [])
    return { status: 'completed' }
  }
  await turn('unsigned', {}, check)
  await registerBot(client, { name: '本人', kind: 'human', runtime: 'earth' })
  await turn('human', { issueId: 'x' }, check)
})

test('daemon dispatchParallel marks explicit work, without exposing its prompt or reply', async t => {
  const { relay, open, identitiesDir } = await isolated(t)
  let available
  const daemon = await createRuntimeDaemon({
    http: false, autoPoll: false, reportUrl: '', relayUrl: relay.url, identitiesDir,
    registry: { create: () => ({ createExecutor: () => ({ tools }) => {
      available = boardNames(tools)
      return { status: 'completed', reply: 'PRIVATE_RESULT' }
    } }) },
    nodes: [{ slug: 'worker', identity: await createIdentity(), runtime: 'codex', replayExisting: true }],
  })
  try {
    await daemon.dispatchParallel([{ slug: 'worker', prompt: 'PRIVATE_PROMPT' }])
    assert.deepEqual(available, names)
    const db = await open()
    const {tasks} = db.snapshot()
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].state, 'review')
    assert.doesNotMatch(JSON.stringify(tasks), /PRIVATE_/)
  } finally { await daemon.close() }
})

test('a technical runtime and an unavailable board do not interrupt or instrument an ordinary turn', async t => {
  const { client, turn } = await isolated(t)
  const executor = async ({ tools }) => {
    assert.deepEqual(boardNames(tools), [])
    return { status: 'ok', reply: 'still available' }
  }
  await registerBot(client, { name: '本机服务', runtime: 'relay' })
  assert.equal((await turn('service', { issueId: '1' }, executor)).reply, 'still available')
  // A normal file in place of the database directory makes only the observer unavailable.
  const { writeFile } = await import('node:fs/promises')
  const path = process.env.PEERNODE_BOARD_DIR
  await writeFile(path, 'synthetic', { flag: 'wx' })
  await registerBot(client, profile)
  assert.equal((await turn('no-storage', { issueId: '2' }, executor)).reply, 'still available')
})

test('tools expire with the turn; re-registration does not undo an owner opt-out', async t => {
  const { client, turn, open } = await isolated(t)
  const registration = await registerBot(client, profile)
  assert.deepEqual(registration.capabilities.tools.filter(n => names.includes(n)).sort(), names)
  const db = await open()
  let retained
  await turn('plain', { boardDispatch: true }, async ({ tools, boardTask }) => {
    assert.ok(!boardTask)
    retained = tools.peernode_board_create
  })
  await assert.rejects(() => retained({ title: 'test', taskId: 'old', requestId: 'old' }))
  const actor = db.snapshot().bots[0]
  db.configure({ id: actor.id, enabled: false, expectedRevision: actor.revision })
  const repeated = await registerBot(client, profile)
  assert.deepEqual(repeated.capabilities.tools.filter(n => names.includes(n)), [])
  assert.deepEqual(db.snapshot().tasks, [])
})

test('turn-scoped tools expire before final Board observation even if the executor failed', async t => {
  const { client, turn } = await isolated(t)
  await registerBot(client, profile)
  const originalCall = client.call
  let lifetime, ended = false
  const observed = []
  client.call = async (body, options) => {
    if (ended && body.op === 'self') observed.push(lifetime.aborted)
    return originalCall(body, options)
  }
  const cua = { forTurn({signal}) { lifetime = signal; return {} } }
  await assert.rejects(turn('error', {issueId:'one'}, () => {
    ended = true
    throw Error('EXPECTED_FAILURE')
  }, { cua, authorizeCua: () => false }), /EXPECTED_FAILURE/)
  assert.ok(observed.length > 0 && observed.every(Boolean))
})

test('a new worker replay keeps a prior delivery and an invalidated binding cannot post a later result', async t => {
  const { client, turn, open } = await isolated(t)
  await registerBot(client, profile)
  const old = { issueId: 'ONE', requestId: 'same-request' }
  await turn('first', old, async ({ tools, boardTask }) => {
    await tools.peernode_board_update({
      taskId: boardTask.taskId, expectedRevision: boardTask.revision, requestId: 'deliver',
      state: 'done', summary: '完成', percent: 100, result: '保留交付',
    })
    return { status: 'completed' }
  })
  const db = await open()
  const original = db.snapshot()
  const worker = createMemorySessionStore()
  await turn('replay', old, () => ({ status: 'failed' }), { store: worker })
  assert.deepEqual(db.snapshot(), original)
  await turn('later', { issueId: 'TWO' }, async ({ tools, boardTask }) => {
    client.info.serverId = 'no-longer-the-same-relay'
    await assert.rejects(() => tools.peernode_board_update({
      taskId: boardTask.taskId, expectedRevision: boardTask.revision, requestId: 'later',
      state: 'done', summary: '不应写入', percent: 100, result: '不应写入',
    }))
    return { status: 'completed' }
  })
  const tasks = db.snapshot().tasks
  assert.deepEqual(tasks.map(row => row.state).sort(), ['done', 'running'])
  assert.equal(tasks.find(row => row.state === 'done').result, '保留交付')
  assert.doesNotMatch(JSON.stringify(tasks), /不应写入/)
})

test('subsequent turns on one sender’s issue reuse its card; request replay does not reopen work', async t => {
  const { client, turn, open } = await isolated(t)
  await registerBot(client, profile)
  const db = await open()
  const issue = { issueId: 'INTERNAL-ISSUE' }
  const keys = []
  const observe = ({ boardTask }) => {
    keys.push(boardTask?.taskId)
    return { status: 'completed' }
  }
  await turn('a', issue, observe)
  await turn('b', issue, observe)
  assert.ok(keys[0])
  assert.equal(keys[1], keys[0])
  const snapshot = db.snapshot()
  assert.equal(snapshot.tasks.length, 1)
  assert.deepEqual(snapshot.tasks[0].history.map(x => x.state), ['queued','running','review','running','review'])
  await turn('b', issue, observe, { store: createMemorySessionStore() })
  assert.deepEqual(db.snapshot(), snapshot)
  await turn('c', { ...issue, from: 'another' }, observe)
  assert.equal(db.snapshot().tasks.length, 2)
  assert.doesNotMatch(JSON.stringify(db.snapshot()), /INTERNAL-ISSUE/)
})

test('a last in-turn progress report must not strand completed or failed work in running', async t => {
  const { client, turn, open } = await isolated(t)
  await registerBot(client, profile)
  const db = await open()
  for (const status of ['completed', 'failed']) {
    await turn(status, { issueId: status }, async ({ boardTask, tools }) => {
      await tools.peernode_board_update({
        taskId: boardTask.taskId, requestId: 'notify-' + status, expectedRevision: boardTask.revision,
        state: 'running', percent: 50, summary: '已跑一半',
      })
      return { status }
    })
  }
  const { tasks } = db.snapshot()
  assert.deepEqual(tasks.map(t => t.state).sort(), ['blocked', 'review'])
  assert.ok(tasks.every(t => t.percent === 50))
})

test('a standard runtime adapter updates the exact card already created by dispatchParallel', async t => {
  const { defineRuntimeAdapter } = await import('../../runtime-daemon/contract.mjs')
  const { relay, open, identitiesDir } = await isolated(t)
  let ref
  const adapter = defineRuntimeAdapter({
    name: 'synthetic', runtime: 'codex',
    async executeTurn({ boardTask, tools }) {
      ref = boardTask
      if (ref) await tools.peernode_board_update({
        taskId: ref.taskId, requestId: 'delivered', expectedRevision: ref.revision,
        state: 'done', percent: 100, result: '公开检查结果', summary: '交付完成',
      })
      return { status: 'completed', reply: 'PRIVATE_REPLY' }
    },
  })
  const daemon = await createRuntimeDaemon({
    http: false, autoPoll: false, reportUrl: '', relayUrl: relay.url, identitiesDir,
    registry: { create: () => adapter },
    nodes: [{ slug: 'sample', identity: await createIdentity(), runtime: 'codex', replayExisting: true }],
  })
  try {
    await daemon.dispatchParallel([{ slug: 'sample', prompt: 'PRIVATE_REQUEST' }])
    assert.ok(ref?.taskId, 'runtime lost its own board reference')
    const { tasks } = (await open()).snapshot()
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].taskId, ref.taskId)
    assert.equal(tasks[0].revision, ref.revision + 1)
    assert.equal(tasks[0].state, 'done')
    assert.equal(tasks[0].result, '公开检查结果')
    assert.doesNotMatch(JSON.stringify(tasks), /PRIVATE_/)
  } finally { await daemon.close() }
})
