// Observe the native DSH board. A completion reports a state transition;
// it never constitutes an independent review or permission to run a task.
const tool = 'team_task_update'
const actions = new Set(['claim', 'release', 'complete', 'reopen', 'reassign', 'delete', 'edit', 'set_dependencies'])
const statuses = new Set(['pending', 'in_progress', 'completed', 'deleted'])
const service = (ctx, name) => typeof ctx.get === 'function' ? ctx.get(name) : ctx[name]
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(id)
const positive = n => Number.isSafeInteger(n) && n > 0

// Keep only the native identifiers needed for causal checks. The task
// description, subject, file scopes, tool output and conversation stay in DSH.
function fields(task, id, revision) {
  if (task?.id !== id || task.revision !== revision || !statuses.has(task.status)) return
  const owner = task.ownerId ?? null
  if (owner !== null && !validId(owner)) return
  return { owner, status: task.status }
}

function transition({ action, before, actorSessionId, rootSessionId, assigning }, after) {
  const lead = actorSessionId === rootSessionId
  const owner = before.owner === actorSessionId
  if (before.status === 'deleted') return false
  if (action === 'claim') {
    return before.status === 'pending' && (!before.owner || owner) &&
      after.status === 'in_progress' && after.owner === actorSessionId
  }
  if (action === 'reassign') {
    return lead && ['pending', 'in_progress'].includes(before.status) &&
      (assigning ? after.status === 'in_progress' && after.owner !== null
        : after.status === 'pending' && after.owner === null)
  }
  if (!owner && !lead) return false
  if (action === 'release' || action === 'reopen') {
    return before.status === (action === 'release' ? 'in_progress' : 'completed') &&
      after.status === 'pending' && after.owner === null
  }
  if (after.owner !== before.owner) return false
  if (action === 'complete') return before.status === 'in_progress' && !!after.owner && after.status === 'completed'
  if (action === 'delete') return after.status === 'deleted'
  return after.status === before.status // edit / set_dependencies
}

/**
 * Attach to an existing Cordis host. eligible(agent) is a synchronous
 * allow-list for both actor and root. record(receipt, agent) is trusted host
 * code; persistence and deduplication belong to that host. No replay on load.
 */
export function attachDshTaskObserver(ctx, { eligible, record } = {}) {
  if (!ctx?.on || typeof eligible !== 'function' || typeof record !== 'function')
    throw Error('INVALID_DSH_TASK_OBSERVER')

  let closed = false
  const calls = new WeakMap()
  const pending = new WeakMap()
  const off = []

  function live(agent, workspace) {
    const session = agent?.session
    return validId(agent?.id) && session?.id === agent.id && session.header?.cwd === workspace &&
      (session.header.id === undefined || session.header.id === agent.id) &&
      ctx.agents.get(agent.id) === agent && ctx.sessions.get(agent.id) === session &&
      eligible(agent) === true
  }

  function caller(exec) {
    if (closed || exec?.name !== tool || exec.parent || exec.signal?.aborted ||
        !exec.callId || exec.rootCallId !== exec.callId) return
    const {agent, definition, toolStep} = exec
    const workspace = agent?.session?.header?.cwd
    if (!workspace || !live(agent, workspace) || definition?.name !== tool || toolStep?.agent !== agent ||
        !toolStep.declarations.includes(definition) || ctx.tools.get(tool, agent) !== definition) return
    const subagents = service(ctx, 'subagents')
    const root = subagents.rootOf(agent)
    if (!live(root, workspace) || subagents.rootOf(root) !== root) return
    const team = service(ctx, 'agentTeams')
    if (team.isEnabled(agent) !== true) return
    return {agent, root, team, workspace}
  }

  function begin(exec) {
    const actor = caller(exec)
    if (!actor || calls.has(exec)) return
    const {agent, root, team, workspace} = actor
    const {action, task_id: taskId, expected_revision: previousRevision} = exec.arguments
    if (!actions.has(action) || typeof taskId !== 'string' || !/^task-[1-9]\d{0,15}$/.test(taskId) ||
        !positive(previousRevision) || !positive(previousRevision + 1)) return
    const task = team.getTask(agent, taskId)
    const before = fields(task, taskId, previousRevision)
    if (!before || (action === 'claim' && task.ready !== true)) return
    const candidate = { agent, root, rootSession: root.session, session: agent.session, workspace, taskId,
      actorSessionId: agent.id, rootSessionId: root.id, previousRevision, revision: previousRevision + 1,
      action, assigning: action === 'reassign' && exec.arguments.owner !== undefined, before }
    let set = pending.get(root.session)
    if (!set) pending.set(root.session, set = new Set())
    set.add(candidate)
    calls.set(exec, candidate)
  }

  function onEvent(session, event) {
    if (closed) return
    const set = pending.get(session)
    if (!set?.size) return
    if (event.type === 'team/mode') {
      for (const candidate of set) candidate.invalid = true
      return
    }
    if (event.type !== 'team/task' || event.data?.version !== 2 || event.data.teamId !== session.id) return
    for (const candidate of set) {
      const data = fields(event.data.task, candidate.taskId, candidate.revision)
      if (!data) continue
      if (candidate.committed || !positive(event.time)) candidate.invalid = true
      else candidate.committed = { ...data, at: event.time }
    }
  }

  async function finish(exec, result) {
    const candidate = calls.get(exec)
    if (!candidate) return
    calls.delete(exec)
    pending.get(candidate.rootSession)?.delete(candidate)
    const {workspace, actorSessionId, rootSessionId, taskId, previousRevision, revision, action, committed} = candidate
    if (closed || candidate.invalid || !committed || result?.isError !== false || result.error) return
    const actor = caller(exec)
    if (!actor || actor.agent !== candidate.agent || actor.root !== candidate.root ||
        actor.agent.session !== candidate.session || actor.root.session !== candidate.rootSession ||
        actor.workspace !== workspace || actor.agent.id !== actorSessionId || actor.root.id !== rootSessionId) return
    const after = fields(actor.team.getTask(actor.agent, taskId), taskId, revision)
    if (!after || after.owner !== committed.owner || after.status !== committed.status ||
        !transition(candidate, after)) return
    await record(Object.freeze({ workspace, rootSessionId, actorSessionId, taskId, previousRevision, revision,
      action, ownerSessionId: after.owner, status: after.status, at: committed.at }), actor.agent)
  }

  function dispose() {
    closed = true
    for (const remove of off.splice(0).reverse()) {
      try { remove() } catch { /* An inactive observer cannot affect the host. */ }
    }
  }
  try {
    // tools/execute is a waterfall; always delegate once, preserving the
    // host's success, cancellation or rejection. tools/result is final emit.
    off.push(ctx.on('tools/execute', (exec, next) => {
      try { begin(exec) } catch { /* unavailable observations are omitted */ }
      return next()
    }, { global: true }))
    off.push(ctx.on('session/event', (session, event) => {
      try { onEvent(session, event) } catch { /* ignore an invalid event */ }
    }, { global: true }))
    off.push(ctx.on('tools/result', (exec, result) => {
      void finish(exec, result).catch(() => {})
    }, { global: true }))
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}
