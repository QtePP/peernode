// Thin host adapter for the public acpx/runtime shared-session API.
// The original host owns configuration, credentials, session lifetime and
// permissions. No fallback to session/new, a similarly named Bot or a CLI.
import { isAbsolute } from 'node:path'
import { check } from '../lib/store.mjs'

const field = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 1024 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value)

export function existingAcpExecutor({runtime, binding, timeoutMs=120000}) {
  const {alias, runtime:kind, agent, cwd, sessionKey, acpxRecordId, backendSessionId, agentSessionId} = binding
  check([alias,kind,agent,cwd,sessionKey,acpxRecordId,backendSessionId].every(field) && isAbsolute(cwd) &&
    (agentSessionId == null || field(agentSessionId)) && Number.isSafeInteger(timeoutMs) &&
    timeoutMs>0 && timeoutMs<=3600000, '需要完整的原 Bot 与会话绑定')
  const matches = v => v?.acpxRecordId===acpxRecordId && v.backendSessionId===backendSessionId &&
    (v.agentSessionId ?? null)===(agentSessionId ?? null)

  async function verified(lastRequestId) {
    const handle = await runtime.findSession({agent,cwd,sessionKey})
    check(matches(handle) && handle.backend==='acpx-shared' && handle.sessionKey===sessionKey &&
      handle.cwd===cwd && handle.runtimeSessionName===acpxRecordId, '已有会话不存在或绑定已变化')
    const status = await runtime.getStatus({handle})
    check(matches(status) && status.details?.cwd===cwd && status.details.closed===false, '无法核验已有会话')
    if (lastRequestId) check(status.lastRequestId===lastRequestId, '回信与本次请求不匹配')
    return handle
  }

  return async function execute({to, runtime:actual, messageId, text, report, signal}) {
    check(to===alias && actual===kind && field(messageId) && typeof text==='string' &&
      text.trim() && text.length<=8000, '执行助手或任务不匹配')
    signal?.throwIfAborted()
    const handle=await verified()
    signal?.throwIfAborted()
    const turn=runtime.startTurn({handle,requestId:messageId,mode:'prompt',text,signal,timeoutMs})
    let answer=''
    const collect=async()=>{
      for await (const event of turn.events) {
        if(event.type==='text_delta' && event.stream==='output' &&
          event.tag==='agent_message_chunk' && typeof event.text==='string') {
          if (answer.length<=8000) answer+=event.text
        }
      }
    }
    try {
      const [result]=await Promise.all([turn.result, collect(), turn.promptStarted.then(
        ()=>report({summary:'已送入原会话',percent:null}))])
      signal?.throwIfAborted()
      check(turn.requestId===messageId && result.status==='completed' &&
        result.stopReason==='end_turn' && answer.trim() && answer.length<=8000, '原会话未确认完成')
      await verified(messageId)
      return {reply:answer,summary:'原会话已答复，请核对'}
    } catch {
      throw Error('原会话执行状态待核对，请勿自动重发')
    }
  }
}

// Only an already-enrolled local pair can use this shortcut. The caller
// supplies the original acpx shared runtime; we never install or start a
// different provider and we never change the existing session configuration.
export async function askExistingAcp({home, sender, recipient, runtime, binding, job,
  authorize, signal, onEvent, timeoutMs}) {
  const { openLocalService } = await import('./local-service.mjs')
  const { from,to,ref,title,text } = job
  check(from===sender.alias && to===recipient.alias && from!==to &&
    recipient.alias===binding.alias && recipient.runtime===binding.runtime &&
    [sender.id,recipient.id].every(id=>field(id) && /^n_[\w-]{43}$/.test(id)) &&
    sender.id!==recipient.id, '需要已核实的双方身份')
  const source = { ...sender, expectedPeerId:sender.id, execute:async()=>{ throw Error('本单只允许指定接收方执行') } }
  const target = { ...recipient, expectedPeerId:recipient.id, execute:existingAcpExecutor({runtime,binding,timeoutMs}) }
  signal?.throwIfAborted()
  const team=await openLocalService({home,existingOnly:true,adapters:[source,target],authorize,onEvent})
  try { return await team.ask({from,to,ref,title,text,signal}) }
  finally { await team.close() }
}
