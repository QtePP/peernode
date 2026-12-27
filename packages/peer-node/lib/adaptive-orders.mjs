// Optional consumer of the existing order-desk interface. The authority is
// the local host; a plan is data, never a queue or an executable grant.
import { checkQuota, createOrderRuntime } from './order-runtime.mjs'
import { fingerprint, initialPolicy, validatePolicy } from './organization-policy.mjs'
import { formation } from './organization-blueprints.mjs'
import { measuredComposition } from './organization-composition.mjs'

const need=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code})}
const id=x=>typeof x==='string' && /^[A-Za-z0-9][\w.:-]{0,159}$/.test(x)
const count=x=>Number.isSafeInteger(x)&&x>0
const hash=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x)
const address=x=>typeof x==='string' && /^n_[\w-]{43}$/.test(x)
const freeze=x=>{
  if(x&&typeof x==='object'){for(const v of Object.values(x))freeze(v);Object.freeze(x)}
  return x
}
const localReceipts=new WeakSet()
const submitted=new WeakMap()
const receiptFor=(binding,bp,reason,version,elapsedMs,tokens,orderDigest)=>{
  const roles=bp.roles.map(r=>r.id)
  const data={scope:fingerprint([binding.serverId,binding.expert]),key:binding.key,revision:binding.revision,
    activity:fingerprint([binding.effectId,binding.messageId]),orderDigest,
    decision:{mode:bp.mode,shape:bp.shape,reason,generation:version,acceptedExamples:bp.cases.accepted.length,
      roles:roles.length,links:bp.edges.map(e=>({from:roles.indexOf(e.from)+1,to:roles.indexOf(e.to)+1,items:e.keys.length})),
      elapsedMs,tokens}}
  const receipt=freeze(data)
  localReceipts.add(receipt)
  return receipt
}

// Only use a fresh desk view and an already verified submission. A changed
// revision, stale review, untrusted callback result or expired attempt fails.
// The projection contains no body, address, native id, tool name or path.
export function publicFormation({receipt,order,serverId,expert,verifiedEffect}) {
  need(localReceipts.has(receipt) && fingerprint([serverId,expert])===receipt.scope &&
    receipt.key===order?.key && receipt.revision===order?.revision && count(order.updatedAt) &&
    ['review','ready','sent','blocked'].includes(order.state) &&
    typeof verifiedEffect==='function' && verifiedEffect(receipt.activity,receipt.orderDigest)===true,'unverified_projection')
  return freeze({key:order.key,revision:order.revision,updatedAt:order.updatedAt,...receipt.decision})
}

// The order desk calls this on the exact local object, before sealing the
// reply. Do not accept a field or JSON equivalent supplied by the worker.
export function submissionDecision(result,{serverId,expert,key,revision,effectId,messageId}) {
  const trace=submitted.get(result)
  if(!trace)return null
  submitted.delete(result)
  need(trace.scope===fingerprint([serverId,expert]) && trace.key===key && trace.revision===revision &&
    trace.activity===fingerprint([effectId,messageId]) &&
    trace.orderDigest===fingerprint([messageId,revision,result.reply]),'stale_formation')
  return trace.decision
}

// One host can use this for many independent orders. No assignment or mode
// can be taken from a prompt, mailbox body, remote profile or model result.
// The driver handles its own DSH activations. This layer only fences them.
export function createAdaptiveOrderRuntime(options={}) {
  const {expert,serverId,model,provider,contract,resolveGoal,select,authorize,execute,readEvidence,
    readQuota,readStep,record,approveUnlearnedPlan,verifyHandoff,clock=Date.now}=options
  const mixture=options.composition
  const mixed=mixture!==undefined
  const localReducer=options.evaluateComponent
  if(mixed)need(measuredComposition(mixture)&&mixture.route==='team'&&mixture.grantsExecution===false&&
    typeof localReducer==='function'&&typeof options.verifyComponent==='function'&&
    mixture.parts.some(p=>p.route==='solo')&&mixture.parts.some(p=>p.route==='shared'),'unverified_composition')
  const verifyComponent=options.verifyComponent
  const config=freeze(structuredClone({recipes:options.recipes,tools:options.allowedTools,
    capacity:options.capacity,roleLimit:options.roleLimit,taskTokens:options.taskTokens,timeoutMs:options.timeoutMs}))
  need(address(expert)&&id(serverId)&&id(provider)&&hash(contract)&&
    [resolveGoal,select,authorize,execute,readEvidence,readQuota,readStep,record,clock].every(fn=>typeof fn==='function') &&
    Array.isArray(config.recipes)&&Array.isArray(config.tools)&&count(config.capacity)&&config.capacity<=64&&
    count(config.roleLimit)&&config.roleLimit<=64 && count(config.taskTokens) && count(config.timeoutMs) &&
    config.timeoutMs<=2_147_483_647,'invalid_organization')
  // Scope is local to this single call, even on concurrent identical orderIds.
  function checkBinding(order) {
    need(order?.expert===expert && order.serverId===serverId &&
      ['key','messageId','effectId','worker','orderId'].every(k=>id(order[k])) &&
      count(order.revision) && typeof order.assertCurrent==='function','unverified_order')
    return freeze({expert,serverId,contract,key:order.key,revision:order.revision,effectId:order.effectId,
      messageId:order.messageId,orderId:order.orderId,worker:order.worker})
  }
  async function run(order) {
    const pin=checkBinding(order)
    const start=clock()
    const timer=AbortSignal.timeout(config.timeoutMs)
    const local=new AbortController()
    const signal=AbortSignal.any([timer,local.signal,...(order.signal?[order.signal]:[])])
    let narrowPlan,checkComponents
    const current=async()=>{
      signal.throwIfAborted()
      need(await order.assertCurrent()===true && clock()>=start && clock()-start<config.timeoutMs,'expired_order')
      if(narrowPlan) {
        // The local host may independently approve this exact, unlearned
        // module graph. An empirical two-role policy never authorizes it.
        const grant=approveUnlearnedPlan(narrowPlan)
        need(grant?.approved===true && grant?.binding===narrowPlan.binding,'unapproved_topology')
      }
      if(checkComponents)checkComponents()
      signal.throwIfAborted()
    }
    async function gate(stage,fields={}) {
      await current()
      need(await authorize(freeze({pin,stage,...fields}))===true,'unauthorized_stage')
      await current()
    }
    let trace
    const runtime=createOrderRuntime({
      name:'dsh',risk:'guarded',provider,model,tools:[],readQuota,readStep,clock,timeoutMs:config.timeoutMs,
      authorized:true,
      async runTurn({messages,checkStep}) {
        await gate('plan')
        const raw=messages.at(-1)
        need(raw.id===pin.messageId,'wrong_input')
        const task=freeze(structuredClone(await resolveGoal({pin,text:raw.text})))
        const goalRef=fingerprint([contract,task.domain,task.goal,task.acceptance])
        const decision=await select({pin,goalRef,task})
        const {knowledge,baseline=null,requiredReview=false,protect=false,pressure=null}=decision
        const policy=freeze(structuredClone(decision.policy??initialPolicy))
        validatePolicy(policy)
        const bp=formation({task,goalRef,contract,policy,knowledge,baseline,requiredReview,
          capacity:config.capacity,roleLimit:config.roleLimit,recipes:config.recipes,
          allowedTools:config.tools,pressure})
        if(bp.recommendationOnly) {
          need(policy.generation===0&&typeof approveUnlearnedPlan==='function'&&
            (!bp.edges.length||typeof verifyHandoff==='function'),'manual_review')
          narrowPlan=freeze({pin,blueprint:bp,binding:fingerprint([pin,goalRef,bp])})
          await current()
        }
        need(!bp.grantsExecution && bp.policyId===fingerprint(policy) &&
          typeof protect==='boolean' && (!protect||bp.shape!=='dependent'||bp.mode==='contract'),'manual_review')
        const learned=decision.choice
        if(learned)need(hash(learned.version)&&learned.grantsExecution===false&&
          learned.route===(bp.mode==='solo'?'solo':'team') && Array.isArray(learned.cases) &&
          learned.cases.length<=8&&learned.cases.every(hash),'unverified_route')
        const method=new Map()
        if(mixed){
          need(!baseline&&!requiredReview&&!learned&&policy.generation===0&&bp.mode==='parallel'&&
            bp.roles.length===mixture.parts.length,'unexpected_partition')
          for(const role of bp.roles){
            const part=mixture.parts.find(p=>p.id===role.assigned[0])
            need(part&&role.assigned.length===1&&role.input.length===0&&
              verifyComponent({pin,part,role,goalRef})===true,'component_mismatch')
            method.set(role.id,part)
          }
          checkComponents=()=>{
            for(const role of bp.roles)need(verifyComponent({pin,role,part:method.get(role.id),goalRef})===true,'component_revoked')
          }
        }
        const reason=requiredReview?'guard':learned||mixed?'observed':baseline==='solo'?'solo':baseline?'fixed':
          protect && bp.shape==='dependent'?'protected':bp.cases.accepted.length?'reuse':'boundary'
        await gate('formation',{policyId:bp.policyId,goalRef})
        const issued=new Set(),finished=new Set(),sessions=new Set(),runs=new Set(),reads=new Set(),routes=new Set()
        const handoffs=new Set(), receipts=new Set(),observedFacts=new Map()
        let reserved=0,input=0,output=0,open=true
        const available=slot=>{
          const role=bp.roles.find(r=>r.id===slot)
          need(open && role && !issued.has(slot) && role.depends.every(k=>finished.has(k) &&
            (!narrowPlan || handoffs.has(k+'>'+slot))),'role_sequence')
          return role
        }
        // Evidence is read by the trusted host. It does not enlarge the
        // native DSH tool declaration (empty for this text-only runtime).
        async function read(slot,tool,item) {
          const role=available(slot)
          const ref=fingerprint([slot,tool,item])
          need(role.assigned.includes(item)&&role.tools.includes(tool)&&!reads.has(ref),'evidence_scope')
          reads.add(ref)
          await gate('read',{slot,tool,item})
          const facts=await readEvidence({pin,task,slot,tool,item,signal})
          await current()
          available(slot)
          const verified=freeze(structuredClone(facts))
          if(mixed)observedFacts.set(slot,fingerprint([pin.effectId,slot,verified]))
          return verified
        }
        async function invoke(slot,maxTokens,activate) {
          const role=available(slot)
          if(mixed)need(method.get(slot)?.route==='solo'&&
            verifyComponent({pin,part:method.get(slot),role,goalRef})===true,'wrong_method')
          need(typeof activate==='function' && count(maxTokens) && reserved+maxTokens<=config.taskTokens &&
            issued.size-finished.size<bp.maxInFlight,'execution_budget')
          // Reserve synchronously so concurrent calls cannot both take a slot.
          issued.add(slot)
          reserved+=maxTokens
          await gate('invoke',{slot,template:role.template,revision:role.revision})
          await checkStep()
          await current()
          const result=await activate({signal,maxTokens})
          await current()
          need(result?.model===model && result.inferenceCalls===1 && result.toolCalls===0 &&
            result.stopReason==='completed' && result.truncated===false &&
            count(result.inputTokens) && count(result.outputTokens) &&
            result.inputTokens+result.outputTokens<=maxTokens &&
            id(result.runId) && id(result.sessionId) && !runs.has(result.runId) && !sessions.has(result.sessionId),
            'unknown_inference')
          runs.add(result.runId);sessions.add(result.sessionId)
          input+=result.inputTokens;output+=result.outputTokens
          finished.add(slot)
          return result
        }
        async function compute(slot,facts){
          const role=available(slot),part=method.get(slot)
          need(mixed&&part?.route==='shared'&&hash(part.authority)&&
            issued.size-finished.size<bp.maxInFlight,'wrong_method')
          const input=freeze(structuredClone(facts))
          need(observedFacts.has(slot)&&observedFacts.get(slot)===fingerprint([pin.effectId,slot,input]),
            'unbound_facts')
          issued.add(slot)
          await gate('reduce',{slot,template:role.template,revision:role.revision,implementation:part.authority})
          need(verifyComponent({pin,part,role,goalRef})===true,'contract_revoked')
          const answer=await localReducer({pin,role,part,facts:input,signal})
          await current()
          need(answer?.verified===true&&answer.implementation===part.authority&&
            verifyComponent({pin,part,role,goalRef})===true,'unverified_contract_result')
          finished.add(slot)
          return freeze(structuredClone(answer.value))
        }
        // A swallowed error also invalidates the turn. Never grant a new
        // activation, evidence read or transport attempt after a failed one.
        const guarded=fn=>async(...args)=>{
          try{need(open,'closed');return await fn(...args)}
          catch(e){local.abort();throw e}
        }
        let reply
        try {
          reply=await execute({pin,task,blueprint:bp,signal,invoke:guarded(invoke),read:guarded(read),
            ...(mixed?{compute:guarded(compute)}:{}),
            confirmHandoff:guarded(async(from,to,receipt)=>{
              const route=from+'>'+to,edge=bp.edges.find(e=>e.from===from&&e.to===to)
              need(edge&&narrowPlan&&routes.has(route)&&!handoffs.has(route),'handoff_scope')
              await current()
              const verified=await verifyHandoff({pin,edge,receipt,signal})
              await current()
              need(verified?.verified===true && hash(verified.digest) && !receipts.has(verified.digest) &&
                !handoffs.has(route)&&!issued.has(to),'unverified_handoff')
              handoffs.add(route)
              receipts.add(verified.digest)
            }),
            beforeMessage:guarded(async(from,to)=>{
              const slots=new Set(bp.roles.map(r=>r.id))
              const ok=(from==='source'&&slots.has(to)&&!issued.has(to)) ||
                (to==='judge'&&bp.output.includes(from)&&finished.has(from)) ||
                (from==='judge'&&to==='source'&&finished.size===slots.size) ||
                (finished.has(from)&&!issued.has(to)&&bp.edges.some(e=>e.from===from&&e.to===to))
              need(ok&&!routes.has(from+'>'+to),'message_scope')
              routes.add(from+'>'+to)
              await gate('message',{from,to})
            })})
        } finally {open=false}
        await current()
        need((!narrowPlan||bp.edges.every(e=>handoffs.has(e.from+'>'+e.to))) &&
          finished.size===bp.roles.length && typeof reply==='string' && reply.trim() && reply.length<=1600,
          'incomplete_execution')
        await gate('submit',{policyId:bp.policyId})
        const summary=mixed?{...bp,cases:{accepted:mixture.parts.flatMap(p=>p.examples).slice(0,8)}}:
          learned?{...bp,cases:{accepted:learned.cases}}:bp
        trace=receiptFor(pin,summary,reason,mixed?3:learned?2:policy.generation,Math.max(0,clock()-start),input+output,
          fingerprint([pin.messageId,pin.revision,reply]))
        return {providerModel:model,reply,summary:'等待独立验收',next:'',
          usage:{input_tokens:input,output_tokens:output}}
      }
    })
    const work=async()=>{
      const result=await runtime.run({...order,signal})
      await current()
      await record(trace)
      await current()
      submitted.set(result,trace)
      return result
    }
    // A provider that ignores cancellation cannot leave the order on a
    // perpetually renewed lease. Any unresolved effect stays in reconciliation.
    let stop
    const timeout=new Promise((_,reject)=>{
      stop=()=>reject(Object.assign(Error('organization_stopped'),{code:'organization_stopped'}))
      signal.addEventListener('abort',stop,{once:true})
      if(signal.aborted)stop()
    })
    try {return await Promise.race([work(),timeout])}
    finally {signal.removeEventListener('abort',stop);local.abort()}
  }
  async function previewQuota(){
    // desk.execute checks quota before acquiring a lease. A disconnected
    // provider must neither hang that check nor leak its response text.
    const controller=new AbortController()
    let timer
    const timeout=new Promise((_,reject)=>{
      timer=setTimeout(()=>{controller.abort();reject(Error('quota'))},config.timeoutMs)
    })
    try {
      const quota=await Promise.race([timeout,readQuota({force:false,signal:controller.signal})])
      checkQuota(quota,'inference:dsh',model,provider,clock())
      return quota
    }catch{need(false,'quota')}
    finally{clearTimeout(timer)}
  }
  return Object.freeze({once:true,name:'dsh',needs:Object.freeze(mixed?['inference:dsh','contract:local']:['inference:dsh']),readQuota:previewQuota,run})
}

// A finite local contract runs through the same signed order desk, with its
// own capacity. No model quota or generic shell capability is implied.
// Only the trusted host supplies and approves the versioned handler.
export function createSharedOrderRuntime({expert,serverId,contract,implementation,authorize,
  evaluate,record,timeoutMs,clock=Date.now}) {
  need(address(expert)&&id(serverId)&&hash(contract)&&hash(implementation)&&
    [authorize,evaluate,record,clock].every(f=>typeof f==='function') &&
    count(timeoutMs)&&timeoutMs<=120000,'invalid_shared_runtime')
  const run=async order=>{
    need(order?.expert===expert&&order.serverId===serverId&&count(order.revision)&&
      ['key','messageId','effectId','worker','orderId'].every(k=>id(order[k]))&&
      typeof order.assertCurrent==='function','unverified_order')
    const {key,messageId,effectId,worker,orderId,revision}=order
    const pin=freeze({expert,serverId,contract,implementation,key,messageId,effectId,worker,orderId,revision})
    const started=clock(),local=new AbortController()
    const signal=AbortSignal.any([local.signal,...(order.signal?[order.signal]:[])])
    const current=async()=>{
      signal.throwIfAborted()
      need(await order.assertCurrent()===true&&clock()>=started&&clock()-started<timeoutMs,'expired_order')
      signal.throwIfAborted()
    }
    const stages=['verify','reduce','grade','submit']
    let index=0,checking=false
    const guard=async(stage)=>{
      try{
        need(!checking&&stage===stages[index]&&index<stages.length,'contract_stage')
        checking=true
        await current()
        need(await authorize({pin,stage,signal})===true,'contract_revoked')
        await current()
        index++;checking=false
      }catch(e){local.abort();throw e}
    }
    let timer,abort
    const stop=new Promise((_,reject)=>{
      abort=()=>reject(Object.assign(Error('contract_stopped'),{code:'contract_stopped'}))
      timer=setTimeout(()=>local.abort(),timeoutMs)
      if(signal.aborted)abort()
      else signal.addEventListener('abort',abort,{once:true})
    })
    const execute=async()=>{
      await guard('verify')
      const text=order.text
      need(typeof text==='string'&&text.length>0&&text.length<=3900,'unverified_order')
      const result=await evaluate({pin,text,guard,signal})
      need(index===3&&!checking,'contract_stage')
      const {reply,choice}=result??{}
      need(result?.verified===true&&result.implementation===implementation&&
        typeof reply==='string'&&reply.trim()===reply&&reply.length>0&&reply.length<=1600&&
        (!choice||(choice.route==='shared'&&choice.grantsExecution===false&&hash(choice.version)&&
         Array.isArray(choice.cases)&&choice.cases.length<=8&&choice.cases.every(hash))),'unverified_reduction')
      await guard('submit')
      const trace=receiptFor(pin,{mode:'shared',shape:'independent',roles:[],edges:[],
        cases:{accepted:choice?.cases??[]}},'rules',choice?2:0,Math.max(0,clock()-started),0,
        fingerprint([messageId,revision,reply]))
      await record(trace)
      await current()
      const output={reply,model:null,usage:{input_tokens:0,output_tokens:0}}
      submitted.set(output,trace)
      return output
    }
    try { return await Promise.race([execute(),stop]) }
    catch { need(false,'contract_stopped') }
    finally {clearTimeout(timer);signal.removeEventListener('abort',abort);local.abort()}
  }
  return Object.freeze({once:true,name:'shared',needs:Object.freeze(['contract:local']),readQuota:async()=>null,run})
}
