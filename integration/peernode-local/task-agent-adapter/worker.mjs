// Trusted host only. There is no command line entry point. An explicit
// intake result, exact order, quota and fresh execution approval are required.
import {execFile} from 'node:child_process'
import {isAbsolute,join} from 'node:path'
import {readdirSync} from 'node:fs'
import {signedBotId} from '../session-bots/core.mjs'
import {recoveryPlan} from './sessions.mjs'
import {resolveWakeTarget} from './routing.mjs'
import {withTurnTools} from './turn-tools.mjs'

const check=(v,code)=>{if(!v) throw Error(code)}
const validOutput=v=>typeof v==='string' && v.trim() && v.length<=1600 && !v.includes('\0')

// Use the installed --resume ID -p - interface. Its lookup is by prefix.
// Require a unique full ID both on disk and in the native JSON response.
async function freehand(target,text,executable,signal,{sourcePaths,freehandHeader}) {
  check(typeof sourcePaths==='function'&&typeof freehandHeader==='function','FREEHAND_HOST_REQUIRED')
  const {sessionId,workspace}=target
  check(typeof executable==='string' && isAbsolute(executable),'MISSING_FREEHAND_CLI')
  const root=sourcePaths().freehand
  const dir=join(root,sessionId)
  check(freehandHeader(root,sessionId).workspace===workspace &&
    readdirSync(root).filter(s=>s.startsWith(sessionId)).length===1,'WRONG_FREEHAND_TARGET')
  const output=await new Promise((resolve,reject)=>{
    const child=execFile(executable,['--resume',sessionId,'--json','-p','-'],{
      cwd:workspace,shell:false,timeout:90000,maxBuffer:2**20,signal,
      env:{HOME:process.env.HOME,PATH:process.env.PATH,FREEHAND_HOME:join(root,'..')}
    },(error,stdout)=>error?reject(Error('FREEHAND_RESULT_UNCERTAIN')):resolve(stdout))
    child.stdin.on('error',()=>reject(Error('FREEHAND_STDIN_UNCERTAIN')))
    child.stdin.end(text)
  })
  let start,result
  for(const line of output.trim().split('\n')) {
    let event
    try { event=JSON.parse(line) } catch { throw Error('INVALID_FREEHAND_STREAM') }
    check(!result,'EXTRA_FREEHAND_OUTPUT')
    if(!start) {
      check(event.type==='session'&&event.id===sessionId&&event.path===dir&&event.resumed===true,'NOT_RESUMED')
      start=true
    } else if(event.type==='result') result=event
    else check(event.type!=='session','AMBIGUOUS_SESSION')
  }
  check(result?.session===dir && ['done','replied'].includes(result.status),'NO_FREEHAND_RESULT')
  return {sessionId,reply:result.summary}
}

// Live and child APIs are supplied by the owning host. A prompt receipt
// alone does not satisfy the completed-turn contract.
export function nativeRunner(host={}) {
  const {harness,freehandExecutable,followChild,attach,runBound}=host
  return async turn=>{
    const {target,text,signal,effectId,botTools}=turn
    signal?.throwIfAborted()
    const {sessionId,workspace,method}=target
    const cli=method==='codex.exec.resume'||method==='freehand.resume'
    const requested=botTools && botTools.definitions.length>0
    // CLI stdin has no in-process function registry. Never imply that tool
    // names in a prompt are callable or serialize the handlers into a CLI.
    if(cli && requested) check(typeof runBound==='function','CLI_TOOLS_UNAVAILABLE')
    if(method==='codex.exec.resume' && !requested) {
      const {codexSession}=host
      check(typeof codexSession==='function','CODEX_HOST_REQUIRED')
      check(!!sessionId,'NO_NEW_SESSION')
      const result=await codexSession({threadId:sessionId,cwd:workspace,text,signal})
      return {sessionId:result.threadId,reply:result.text}
    }
    if(method==='freehand.resume' && !requested) return freehand(target,text,freehandExecutable,signal,host)
    if(method==='dsh.resumeSession') {
      if(requested) check(typeof host.resolveAgent==='function' && typeof host.scopeOf==='function',
        'TOOL_HOST_REQUIRED')
      const session=await harness.resumeSession(sessionId)
      check(session.id===sessionId && await session.getWorkingDirectory()===workspace,'WRONG_DSH_TARGET')
      signal?.throwIfAborted()
      return withTurnTools(host,turn,async()=>{
        const result=await session.run(text)
        check(result?.sessionId===sessionId,'WRONG_DSH_RESULT')
        return {sessionId:result.sessionId,reply:result.finalResponse}
      })
    }
    const handler=cli?runBound:method==='attach'?attach:
      ['subagent.prompt','codex.parent.followup'].includes(method)?followChild:null
    check(typeof handler==='function','HOST_CONTINUATION_REQUIRED')
    return withTurnTools(host,turn,async()=>{
      const result=await handler({target,text,effectId,signal})
      check(result?.completed===true && result.effectId===effectId &&
        result.sessionId===sessionId,'TURN_NOT_CONFIRMED')
      return {sessionId:result.sessionId,reply:result.reply}
    })
  }
}

// A host keeps the desk and a verified intake ticket. Never use an untrusted
// webhook as a ticket. No automatic review, reply, retry or remote lookup.
export async function runReceived({desk,core,participant,ticket,currentLive,resolveNative,authorize,run,
  readQuota,needs,templates,lookupResult,signal}) {
  const {sid,revision,role,address,serverId}=participant
  const {order,messageId,taskId,toSid}=ticket
  const binding=()=>{
    signal?.throwIfAborted()
    const r=resolveWakeTarget({live:currentLive(),core,participant})
    check(participant.kind==='agent' && participant.source==='session' && participant.restricted===false &&
      r.peerRef===signedBotId(serverId,address) && r.revision===revision && r.role===role &&
      r.context.runtime===participant.runtime && r.host.machineId===participant.machineId &&
      r.parentSid===participant.parentSid && toSid===sid && ticket.toRevision===revision && ticket.role===role &&
      order.orderId===taskId && typeof order.key==='string' && !!order.key,'INVALID_TICKET')
  }
  binding()
  check(typeof run==='function' && typeof authorize==='function' && Array.isArray(needs),'NO_EXECUTOR')
  const quota=await readQuota()
  binding()
  const claim=desk.claim({worker:sid,key:order.key,needs,quota})
  if(!claim) return {status:'unclaimed',reason:desk.denial()}
  try {
    check(claim.order.revision===order.revision && claim.order.key===order.key,'REVISED_ORDER')
    const input=await desk.input(claim)
    check(input.messageId===messageId && input.revision===order.revision && input.orderId===taskId,'WRONG_ORDER')
    let data
    try { data=JSON.parse(input.text) } catch { throw Error('NOT_A_ROLE_ORDER') }
    check(data?.schema==='peernode.role-task/1' && data.taskId===taskId && data.role===role &&
      data.toSid===sid && data.toRevision===revision && typeof data.task==='string' &&
      !!data.task && data.task.length<=96,'WRONG_TASK')
    const target=Object.freeze(await recoveryPlan({core,sid,revision,address,serverId,resolveNative}))
    const text=core.promptFor(sid,templates)+'\n'+data.task
    check(await authorize({action:'execute',target,taskId,messageId,text})===true,'TURN_DENIED')
    binding()
    desk.renew(claim)
    // A crash with a pending effect blocks the order until desk.reconcile.
    // A known applied effect may only retrieve the previously saved result.
    const effect=await desk.effect(claim,'native-turn',async effectId=>{
      binding()
      const result=await run({target,text,effectId,signal,assertCurrent:binding})
      check(result?.sessionId===target.sessionId && validOutput(result.reply),'TURN_UNCERTAIN')
      return {effectId,sessionId:result.sessionId,reply:result.reply}
    })
    const result=effect.duplicate ? await lookupResult?.(effect.id) : effect.value
    check(result?.effectId===effect.id && result.sessionId===target.sessionId &&
      validOutput(result.reply),'RECEIPT_REQUIRED')
    binding()
    return {status:'submitted',order:await desk.submit(claim,{reply:result.reply})}
  } catch(error) {
    try { desk.release(claim) } catch { /* expired, blocked or already submitted */ }
    throw error
  }
}
