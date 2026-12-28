// Host-side only. Never load an account, open a listener or start a runtime.
// A source event describes a session, not its authority, task or role.
const check = (value,code) => { if(!value) throw Error(code) }
const fields=['runtime','workspace','sessionId']
const label = value => typeof value==='string' && value.length<=96 && /^[\p{L}\p{N}][\p{L}\p{N} ._、·，（）()-]*$/u.test(value)

export function observe(core, source, event, assignment) {
  check(fields.every(f=>typeof source[f]==='string' && event[f]===source[f]),'WRONG_NATIVE_SESSION')
  const {runtime,workspace,sessionId,parentSessionId,parentSid}=source
  check((event.parentSessionId===undefined || event.parentSessionId===parentSessionId) &&
    (event.parentSid===undefined || event.parentSid===parentSid),'PARENT_MISMATCH')
  const input={runtime,workspace,sessionId,event:event.event,at:event.at,eventId:event.eventId}
  if(parentSessionId!==undefined) input.parentSessionId=parentSessionId
  if(parentSid!==undefined) input.parentSid=parentSid
  if(assignment!==undefined) {
    const {task,role,promptRef}=assignment
    check(label(task)&&label(role),'EXPLICIT_TASK_AND_ROLE_REQUIRED')
    Object.assign(input,{task,role,promptRef})
  }
  const saved=core.record(input)
  if(assignment) check(saved.task===assignment.task && saved.role===assignment.role,'EXPLICIT_REASSIGNMENT_REQUIRED')
  return saved
}

// The caller supplies a pre-verified local source from inspectLive. Rebuild
// from creation + most recent observation; never manufacture a heartbeat.
export function indexExisting({core,sessionBotId,signedBotId,live,assignments=new Map(),
  agentNamespace,machineId='local'}) {
  const identity=row=>sessionBotId(row,{agentNamespace})
  const counts={}, issues={}
  const originals=new Map()
  for(const [sid,row] of live.native) {
    const r=counts[row.runtime]??={restored:0,linked:0,parentPending:0,parentArchived:0,assigned:0}
    try {
      check(identity(row)===sid,'NAMESPACE_MISMATCH')
      const assignment=assignments.get(sid)
      const parent=row.parentSessionId?identity({...row,sessionId:row.parentSessionId}):row.parentSid
      check(!assignment || (!row.archived && (!parent || live.native.get(parent) && !live.native.get(parent).archived)),
        'ARCHIVED_OR_UNKNOWN_LINEAGE')
      const base={...row,event:'created',at:row.created}
      const created=observe(core,row,base,assignment)
      check(created.sid===sid && created.machineId===machineId,'WRONG_SESSION_OR_HOST')
      if(row.state!=='created') observe(core,row,{...row,event:row.state,at:row.changed})
      core.observeAddress(sid,{serverId:live.serverId,address:row.address,issuerAddress:row.issuerAddress})
      const saved=core.restore(sid)
      check(saved.peerRef===signedBotId(live.serverId,row.address),'WRONG_ADDRESS')
      check(fields.every(f=>saved[f]===row[f]) && saved.machineId===machineId,'WRONG_RESTORE')
      if(parent) check(saved.parentSid===parent,'WRONG_PARENT')
      if(assignment) {
        check(saved.role===assignment.role && saved.task===assignment.task &&
          (!assignment.promptRef || saved.promptRef===assignment.promptRef),'ASSIGNMENT_CONFLICT')
        r.assigned++
      }
      originals.set(sid,row)
      r.restored++
    } catch {
      issues[row.runtime]=(issues[row.runtime]??0)+1
    }
  }
  // Children can arrive before their parent. Count edges after the full pass.
  for(const [sid,row] of originals) {
    const bot=core.get(sid)
    if(bot.parentStatus==='linked') counts[row.runtime].linked++
    if(originals.get(bot.parentSid)?.archived) counts[row.runtime].parentArchived++
    if(bot.parentStatus==='pending') counts[row.runtime].parentPending++
  }
  return {counts,issues}
}

// Change an existing role only through the host's reviewed task decision.
// Never derive a child's task from the parent or the text of a message.
export function assignTask({core,live,signedBotId,sid,revision,task,role,promptRef}) {
  const native=live.native.get(sid)
  const bot=core.restore(sid)
  check(label(task) && label(role) && native && !native.archived &&
    (!bot.parentSid || (live.native.has(bot.parentSid) && !live.native.get(bot.parentSid).archived)) &&
    bot.peerRef===signedBotId(live.serverId,native.address),'ASSIGNMENT_UNAVAILABLE')
  const patch={task,role}
  if(promptRef!==undefined) patch.promptRef=promptRef
  else check(!bot.customPrompt,'CONFIRM_EXISTING_TEMPLATE')
  return core.assign(sid,patch,revision)
}

// Revalidate the exact runtime target on every turn. Never substitute a
// "latest" thread. A native child must go through its original parent.
export async function recoveryPlan({core,sid,revision,address,serverId,resolveNative}) {
  const resolved=core.resolveTarget({sid,revision,address,serverId})
  const expected=Object.freeze(core.restore(sid))
  check(expected.revision===revision && expected.task && expected.roleSource==='assigned' &&
    resolved.context.sessionId===expected.sessionId && resolved.host.machineId===expected.machineId,'UNASSIGNED_OR_REVISED')
  const actual=await resolveNative(expected)
  check(actual && fields.every(k=>actual[k]===expected[k]) &&
    actual.machineId===expected.machineId && actual.archived===false,'NATIVE_TARGET_UNAVAILABLE')
  check(actual.status==='idle'||actual.status==='stopped','BUSY_OR_UNKNOWN')
  core.resolveTarget({sid,revision,address,serverId})
  const {runtime,sessionId,workspace,machineId,role,task,parentSid}=expected
  const target={sid,revision,runtime,sessionId,workspace,machineId,role,task,parentSid}
  if(parentSid) {
    check(expected.parentStatus==='linked','PARENT_UNRESOLVED')
    const parent=core.restore(parentSid)
    check(actual.parentSessionId===parent.sessionId && actual.parentLive===true &&
      parent.runtime===runtime && parent.workspace===workspace && parent.machineId===machineId,'PARENT_REQUIRED')
    check(runtime==='dsh'||runtime==='codex','NO_NATIVE_CHILD_RESUME')
    return {...target,method:runtime==='dsh'?'subagent.prompt':'codex.parent.followup',
      parentSessionId:parent.sessionId}
  }
  check(!actual.parentSessionId,'NATIVE_PARENT_MISSING')
  if(actual.status==='idle') return {...target,method:'attach'}
  const method={codex:'codex.exec.resume',freehand:'freehand.resume',dsh:'dsh.resumeSession'}[runtime]
  check(method,'RUNTIME_NOT_RESUMABLE')
  if(runtime==='freehand') check(/^\d{8}-\d{6}-[a-f0-9]{6}$/.test(sessionId) &&
    actual.uniqueMatch===true,'AMBIGUOUS_FREEHAND_SESSION')
  return {...target,method}
}
