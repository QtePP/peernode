import test from 'node:test'
import assert from 'node:assert/strict'
import { attachDshTaskObserver } from '../dsh-task-observer.mjs'

function setup({ eligible, record } = {}) {
  const workspace = '/example'
  const actor = id => ({ id, session: { id, header: { id, cwd: workspace } } })
  const root = actor('lead'), worker = actor('worker'), other = actor('other')
  const agents = new Map([root, worker, other].map(x => [x.id, x]))
  const sessions = new Map([...agents].map(([id, agent]) => [id, agent.session]))
  const hooks = new Map(), observed = []
  const definition = { name: 'team_task_update' }
  const ctx = {
    agents, sessions, tools: { get: () => definition },
    on(event, fn, opts) {
      assert.equal(opts.global, true)
      hooks.set(event, fn)
      return () => hooks.delete(event)
    },
    agentTeams: {
      isEnabled: () => true,
      getTask: (actor, id) => {
        assert.equal(id, 'task-1')
        assert.equal(agents.get(actor.id), actor)
        return task
      },
    },
    subagents: { rootOf: () => root },
  }
  const dispose = attachDshTaskObserver(ctx, {
    eligible: eligible ?? (() => true),
    record: record ?? (async (info, agent) => observed.push([info, agent])),
  })
  const task = { id: 'task-1', revision: 1, status: 'pending', ready: true }
  for (const field of ['subject', 'description', 'ownerName', 'writeScopes']) {
    Object.defineProperty(task, field, { get() { throw Error('private task field accessed') } })
  }
  function call(agent = worker, action = 'claim') {
    return { name: definition.name, definition, agent, toolStep: { agent, declarations: [definition] },
      callId: 'fixture', rootCallId: 'fixture', signal: new AbortController().signal,
      arguments: { task_id: task.id, expected_revision: task.revision, action } }
  }
  const success = { isError: false, get content() { throw Error('tool body should not be read') } }
  function append(edit = {}) {
    const event = { type: 'team/task', data: { version: 2, teamId: root.id, task }, time: 1000, ...edit }
    hooks.get('session/event')(root.session, event)
  }
  function start(exec) {
    let invoked = 0
    const result = hooks.get('tools/execute')(exec, () => { invoked++; return success })
    assert.equal(invoked, 1)
    assert.equal(result, success)
  }
  async function finish(exec, result = success) {
    assert.equal(hooks.get('tools/result')(exec, result), undefined)
    await Promise.resolve()
  }
  function update(status = 'in_progress', ownerId = 'worker') {
    task.status = status
    task.ownerId = ownerId ?? undefined
    task.ready = status === 'pending'
    task.revision++
  }
  return { ctx, root, worker, other, task, call, append, start, finish, update, observed, dispose, hooks }
}

test('native claim, completion and lead reassignment retain distinct actor and owner', async t => {
  const f = setup()
  t.after(f.dispose)
  const {worker, root} = f
  const transitions = [
    [worker, 'claim', 'in_progress', worker.id],
    [worker, 'edit', 'in_progress', worker.id],
    [root, 'set_dependencies', 'in_progress', worker.id],
    [root, 'complete', 'completed', worker.id],
    [root, 'reopen', 'pending', null],
    [root, 'reassign', 'in_progress', worker.id],
    [root, 'reassign', 'pending', null],
    [worker, 'claim', 'in_progress', worker.id],
    [worker, 'release', 'pending', null],
    [root, 'delete', 'deleted', null],
  ]
  for (const [index, [agent, action, status, owner]] of transitions.entries()) {
    const exec = f.call(agent, action)
    if (action === 'reassign' && owner) exec.arguments.owner = 'presented-name'
    f.start(exec)
    f.update(status, owner)
    f.append()
    assert.equal(f.observed.length, index)
    await f.finish(exec)
    await f.finish(exec)
    assert.equal(f.observed.length, index + 1)
    const [receipt, actor] = f.observed[index]
    assert.equal(actor, agent)
    assert(Object.isFrozen(receipt))
    assert.deepEqual(receipt, {
      workspace: '/example', rootSessionId: 'lead', actorSessionId: agent.id, taskId: 'task-1',
      previousRevision: index + 1, revision: index + 2, action, ownerSessionId: owner, status, at: 1000,
    })
  }
})

test('missing, stale, conflicting, unflushed or superseded native observations produce no receipt', async () => {
  const changes = [
    f => {},
    f => f.append({ type: 'team/member' }),
    f => f.append({ data: { version: 2, teamId: 'other', task: f.task } }),
    f => f.append({ data: { version: 1, teamId: f.root.id, task: f.task } }),
    f => { f.append(); f.append() },
    f => { f.append(); f.task.ownerId = 'other' },
    f => { f.append(); f.task.status = 'completed' },
    f => { f.append(); f.task.revision++ },
    f => { f.append(); f.ctx.agents.delete(f.worker.id) },
    f => { f.append(); f.ctx.agents.set(f.root.id, { ...f.root }) },
    f => { f.append(); f.ctx.sessions.set(f.worker.id, { ...f.worker.session }) },
    f => { f.append(); f.ctx.subagents.rootOf = () => f.other },
    f => { f.append(); f.ctx.agentTeams.isEnabled = () => false },
    f => { f.append(); f.ctx.tools.get = () => ({name: 'team_task_update'}) },
    f => { f.append(); f.append({type:'team/mode'}) },
    f => { f.append(); return {isError:true, error: {code:'TEAM_TASK_PERSISTENCE_UNCONFIRMED'}} },
    f => { f.append(); return {} },
    f => { f.task.ownerId = 'other'; f.append() },
    f => { f.append(); f.ctx.agentTeams.getTask = () => { throw Error('board unavailable') } },
  ]
  for (const change of changes) {
    const f = setup()
    const exec = f.call()
    f.start(exec)
    f.update()
    const outcome = change(f)
    await f.finish(exec, outcome)
    assert.deepEqual(f.observed, [])
    f.dispose()
  }
})

test('require original direct call, declared provider, admitted actor and correct prior snapshot', async () => {
  for (const change of [
    (f, e) => { e.name = 'team_task_create' },
    (f, e) => { e.arguments.action = 'review' },
    (f, e) => { e.arguments.expected_revision++ },
    (f, e) => { e.toolStep.agent = f.other },
    (f, e) => { e.toolStep.declarations = [] },
    (f, e) => { e.parent = {} },
    (f, e) => { e.rootCallId = 'different' },
    (f, e) => { e.signal = AbortSignal.abort() },
    f => { f.task.ready = false },
    f => { f.task.ownerId = f.other.id },
    f => { f.worker.session.header.cwd = '/another' },
    f => { f.ctx.agents.delete(f.worker.id) },
    f => { f.ctx.agentTeams.getTask = () => { throw Error('offline') } },
  ]) {
    const f = setup()
    const exec = f.call()
    change(f, exec)
    f.start(exec)
    f.update()
    f.append()
    await f.finish(exec)
    assert.deepEqual(f.observed, [])
    f.dispose()
  }
})

test('owner cannot impersonate a lead, or unrelated member an owner', async () => {
  for (const action of ['claim', 'complete', 'release', 'reassign', 'edit', 'set_dependencies', 'delete']) {
    const f = setup()
    f.update()
    const exec = f.call(f.other, action)
    f.start(exec)
    f.update(action === 'complete' ? 'completed' : action === 'delete' ? 'deleted' :
      ['release','reassign'].includes(action) ? 'pending' : 'in_progress',
      ['release','reassign'].includes(action) ? null : f.worker.id)
    f.append()
    await f.finish(exec)
    assert.deepEqual(f.observed, [])
    f.dispose()
  }
})

test('two simultaneous claims correlate by execution object, even with equal model call ids', async t => {
  const f = setup()
  t.after(f.dispose)
  const winner = f.call(f.worker), stale = f.call(f.other)
  f.start(winner)
  f.start(stale)
  f.update()
  f.append()
  await f.finish(stale, {isError:true, error:{code:'TEAM_TASK_STALE_REVISION'}})
  await f.finish(winner)
  assert.equal(f.observed.length, 1)
  assert.equal(f.observed[0][0].ownerSessionId, f.worker.id)
  assert.equal(f.observed[0][1], f.worker)
})

test('callback runs only for a live admitted scope and does not block tool settlement', async () => {
  let admitted = true
  const slow = Promise.withResolvers()
  const accepted = []
  const f = setup({eligible: () => admitted, record: info => { accepted.push(info); return slow.promise }})
  const first = f.call()
  f.start(first)
  f.update()
  f.append()
  await f.finish(first)
  assert.equal(accepted.length, 1)
  const second = f.call(f.worker, 'complete')
  f.start(second)
  f.update('completed')
  f.append()
  admitted = false
  await f.finish(second)
  assert.equal(accepted.length, 1)
  slow.resolve()
  f.dispose()
})

test('exceptions stay local, handler teardown is idempotent and never retries a dispatch', async () => {
  for (const options of [
    { eligible: () => { throw Error('scope unknown') } },
    { eligible: a => a.id !== 'lead' },
    { record: () => { throw Error('storage unavailable') } },
    { record: async () => { throw Error('storage unavailable') } },
  ]) {
    const f = setup(options)
    const exec = f.call()
    f.start(exec); f.update(); f.append()
    await f.finish(exec)
    assert.deepEqual(f.observed, [])
    const nextFailure = Error('native failure')
    assert.throws(() => f.hooks.get('tools/execute')(f.call(), () => { throw nextFailure }), err => err === nextFailure)
    f.dispose()
    f.dispose()
    assert.equal(f.hooks.size, 0)
  }
})
