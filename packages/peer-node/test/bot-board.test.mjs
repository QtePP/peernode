import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const alice = { serverId: 'desk', peerId: 'n_' + 'a'.repeat(43), name: '测试员', runtime: 'codex' }
const bob = { ...alice, peerId: 'n_' + 'b'.repeat(43), name: '协调员' }
const create = { taskId: 'T1', requestId: 'begin', title: '验收演示' }
const update = { taskId: 'T1', requestId: 'started', state: 'running', percent: 30, summary: '开始复测', expectedRevision: 1 }
const run = (bot, op, args) => bot.call('peernode_board_' + op, args)
async function setup(t) {
  const { openBotBoard } = await import('../board/store.mjs')
  const directory = mkdtempSync(join(tmpdir(), 'board-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const open = () => {
    const db = openBotBoard({ directory })
    t.after(() => db.close())
    return db
  }
  return { db: open(), open, directory }
}

test('a Bot owns only its own tasks, including when a participant uses the same task ID', async t => {
  const { db } = await setup(t)
  const a = db.bind(alice), b = db.bind(bob)
  const participants = [{ id: b.id, kind: 'bot', role: '协调' }, { id: 'h', kind: 'human', name: '用户', role: '发起' }]
  const r = run(a, 'create', { ...create, participants })
  assert.equal(r.task.bid, a.id)
  assert.equal(r.task.percent, 0)
  assert.equal(r.messages[0].createSurface.surfaceId, r.messages[2].updateDataModel.surfaceId)
  assert.throws(() => run(b, 'get', { taskId: 'T1' }))
  assert.throws(() => run(b, 'update', update))
  assert.throws(() => run(a, 'create', { ...create, bid: b.id }))
  const second = run(b, 'create', { ...create, title: '另一任务' })
  assert.notEqual(second.messages[0].createSurface.surfaceId, r.messages[0].createSurface.surfaceId)
  assert.equal(run(b, 'list', {}).items.length, 1)
  assert.deepEqual(run(a, 'get', { taskId: 'T1' }).task.participants, participants)
  assert.equal(db.snapshot().tasks.length, 2)
  assert.ok(!JSON.stringify(db.snapshot()).includes(alice.peerId))
})

test('two connections share committed progress, retries are idempotent, opt-out survives re-registration', async t => {
  const { db, open } = await setup(t)
  const a = db.bind(alice), ui = open(), b = ui.bind(alice)
  assert.equal(b.id, a.id)
  assert.equal(a.enabled, true)
  run(a, 'create', create)
  const after = ui.snapshot().revision
  assert.deepEqual(ui.snapshot(after), { unchanged: true, revision: after })
  const reply = run(b, 'update', update)
  assert.equal(reply.revision, 2)
  assert.equal(reply.messages.length, 1)
  assert.equal(reply.messages[0].updateDataModel.value.percent, 30)
  assert.equal(run(a, 'update', { ...update }).duplicate, true)
  assert.throws(() => run(a, 'update', { ...update, requestId: 'other' }))
  assert.throws(() => run(a, 'create', { ...create, title: '冲突' }))
  assert.equal(ui.snapshot(after).tasks[0].history.length, 2)
  const command = { id: a.id, expectedRevision: a.revision, enabled: false }
  assert.equal(ui.configure(command).bots[0].enabled, false)
  assert.throws(() => ui.configure({ ...command, enabled: true }))
  assert.equal(db.bind({ ...alice, name: '新显示名' }).enabled, false)
  assert.throws(() => run(a, 'update', { ...update, expectedRevision: 2, requestId: 'disabled' }))
  assert.throws(() => run(a, 'list', {}))
  assert.equal(ui.snapshot().tasks[0].revision, 2)
  ui.configure({ ...command, expectedRevision: b.revision, enabled: true })
  assert.equal(run(a, 'get', { taskId: 'T1' }).revision, 2)
  assert.doesNotMatch(JSON.stringify(ui.snapshot()), /requestId|signature|serverId|peerId/)
})

test('unknown progress is distinct from completed work; final delivery requires a result', async t => {
  const { db } = await setup(t)
  const a = db.bind(alice)
  run(a, 'create', create)
  const review = { ...update, state: 'review', percent: null, summary: '需要核验结果' }
  assert.equal(run(a, 'update', review).task.percent, null)
  for (const fields of [
    { state: 'done', percent: 100 }, { state: 'done', result: 'ok', percent: null },
    { percent: 100 }, { percent: -1 }, { percent: 101 }, { state: 'queued', percent: 0 },
    { state: 'cancelled', result: 'ok' }, { state: 'other' }, { summary: '' },
  ]) assert.throws(() => run(a, 'update', { ...update, requestId: 'end', expectedRevision: 2, ...fields }))
  const done = { ...update, requestId: 'end', expectedRevision: 2, state: 'done', result: '复测报告', percent: 100 }
  assert.equal(run(a, 'update', done).task.state, 'done')
  assert.throws(() => run(a, 'update', { ...update, requestId: 'late', expectedRevision: 3 }))
  const r = run(a, 'get', { taskId: create.taskId })
  assert.equal(r.task.result, '复测报告')
  assert.equal(r.history.length, 3)
  assert.equal(r.task.revision, 3)
  assert.equal(r.messages.at(-1).updateDataModel.value.state, 'done')
})

test('invalid identities, participant duplication, unknown operations and stale task progress are refused', async t => {
  const { db } = await setup(t)
  for (const runtime of ['', 'earth', 'relay', 'device', '未登记', 'vm']) assert.throws(() => db.bind({ ...alice, runtime }))
  assert.throws(() => db.bind({ ...alice, peerId: 'me' }))
  const a = db.bind(alice)
  assert.notEqual(a.id, db.bind({ ...alice, runtime: 'dsh' }).id)
  assert.notEqual(a.id, db.bind({ ...alice, serverId: 'another' }).id)
  const participant = { id: 'guest', kind: 'human', role: '旁观' }
  for (const fields of [
    { title: '  ' }, { title: 'a'.repeat(101) }, { taskId: '../x' }, { actor: a.id },
    { participants: [participant, participant] }, { participants: [{ ...participant, id: a.id }] },
    { participants: [{ ...participant, role: '' }] }, { participants: [{ ...participant, kind: 'machine' }] },
  ]) assert.throws(() => run(a, 'create', { ...create, ...fields }))
  assert.throws(() => run(a, 'delete', {}))
  assert.equal(db.snapshot().tasks.length, 0)
  run(a, 'create', create)
  run(a, 'update', update)
  for (const percent of [20, null]) assert.throws(() => run(a, 'update', { ...update, expectedRevision: 2, requestId: 'lower', percent }))
  run(a, 'update', { ...update, expectedRevision: 2, state: 'cancelled', requestId: 'cancel' })
  assert.equal(db.snapshot().tasks[0].state, 'cancelled')
})

test('board uses a private, dedicated directory and never replaces unrelated files', async t => {
  const { openBotBoard } = await import('../board/store.mjs')
  const { directory } = await setup(t)
  const marker = join(directory, 'ordinary')
  writeFileSync(marker, 'unchanged')
  assert.throws(() => openBotBoard({ directory: marker }))
  assert.throws(() => openBotBoard({ directory: 'relative' }))
})

test('stopping observation retains the last report until a new committed update, never fabricates completion', async t => {
  const { db, open } = await setup(t)
  const worker = db.bind(alice)
  run(worker, 'create', create)
  run(worker, 'update', update)
  const toggle = enabled => db.configure({id: worker.id, expectedRevision: worker.revision, enabled})
  const [paused] = toggle(false).tasks
  assert.equal(paused.trackingPaused, true)
  assert.equal(paused.state, 'running')
  assert.equal(paused.percent, 30)
  assert.equal(paused.history.length, 2)
  assert.equal(toggle(true).tasks[0].trackingPaused, true)
  const other = open()
  assert.equal(other.snapshot().tasks[0].trackingPaused, true)
  assert.ok(run(worker, 'update', update).duplicate)
  assert.equal(other.snapshot().tasks[0].trackingPaused, true)
  run(worker, 'update', { ...update, requestId: 'updated', expectedRevision: 2, percent: 40 })
  assert.ok(!other.snapshot().tasks[0].trackingPaused)
  run(worker, 'update', { ...update, requestId: 'finish', expectedRevision: 3, state: 'done', percent: 100, result: '交付' })
  assert.ok(!toggle(false).tasks[0].trackingPaused)
})

test('an executor may title its automatic card without copying the original request or creating a duplicate', async t => {
  const { db } = await setup(t)
  const bot = db.bind(alice)
  run(bot, 'create', { ...create, title: '工单处理 · 45a6' })
  const edited = run(bot, 'update', { ...update, title: '对照发布清单' })
  assert.equal(edited.messages.at(-1).updateDataModel.value.title, '对照发布清单')
  assert.throws(() => run(bot, 'update', { ...update, title: ' ', expectedRevision: 2, requestId: 'bad' }))
  run(bot, 'update', { ...update, expectedRevision: 2, state: 'review', requestId: 'next' })
  const { tasks } = db.snapshot()
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].title, '对照发布清单')
})
