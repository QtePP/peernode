// Optional local policy binding for one independently authorized study.
// There is no consumer loop, implicit reload, assignment by name or sender.
import { knowledgeForPolicy } from './organization-blueprints.mjs'
import { fingerprint } from './organization-policy.mjs'
import { organizationHistory } from './organization-history.mjs'
import { createAdaptiveOrderRuntime } from './adaptive-orders.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'

const check=(ok,code)=>{if(!ok)throw Error('PROGRAM_'+code)}
const ref=(pin)=>fingerprint([pin.serverId,pin.expert,pin.key,pin.revision,pin.messageId,pin.effectId])
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)

// Trusted host functions are fixed on open; none can arrive in a letter.
// To begin a new study choose a new private database and scope explicitly.
// Only graded evidence, never complete session contents, enters the index.
export function openOrganizationProgram(db, options={}) {
  const {scope,contract,expert,serverId,authorizePilot=()=>false,verifyAssessment,
    requiredReview=()=>false,readPressure=()=>null,protectDependencies=true,assessmentTimeoutMs=30000}=options
  check(digest(scope)&&digest(contract)&&typeof expert==='string'&&/^n_[\w-]{43}$/.test(expert) &&
    typeof serverId==='string'&&serverId.length>0&&typeof protectDependencies==='boolean'&&
    Number.isSafeInteger(assessmentTimeoutMs)&&assessmentTimeoutMs>0&&assessmentTimeoutMs<=60000&&
    [authorizePilot,verifyAssessment,requiredReview,readPressure].every(x=>typeof x==='function'),'HOST')
  const invocations=new AsyncLocalStorage()
  let pending=null
  const boundScope=fingerprint(['organization-program/1',scope,contract,serverId,expert])
  const history=organizationHistory(db,{scope:boundScope,contract,requireStableFlow:true,
    preserveDependencies:protectDependencies,retainSuccesses:true})
  const checkPin=pin=>check(pin?.contract===contract && pin.serverId===serverId && pin.expert===expert &&
    ['key','messageId','effectId'].every(k=>typeof pin[k]==='string'&&pin[k].length>0) &&
    Number.isSafeInteger(pin.revision)&&pin.revision>=1,'SCOPE')
  const ticket=pin=>fingerprint([boundScope,ref(pin)])
  function current(pin) {
    checkPin(pin)
    const state=history.status()
    const pilot=state.stage==='canary'
    if(pilot)check(state.pending===ticket(pin),'UNSETTLED')
    return state
  }
  function checkLease(invocation) {
    check(invocation?.running===true,'NOT_CURRENT')
    if(!invocation.version)return
    if(invocation.lease)
      check(authorizePilot({pin:invocation.pin,version:invocation.version})===true,'REVOKED_PILOT')
    const state=history.status()
    check(state.active===invocation.version && (invocation.lease ?
      state.stage==='canary' && state.pending===invocation.lease && invocation===pending :
      state.stage!=='canary'),'RETIRED_EXECUTION')
  }

  function select({pin,task,goalRef}) {
    checkPin(pin)
    const state=history.status()
    check(digest(goalRef)&&!state.pending,'UNSETTLED')
    const review=requiredReview({pin,task,goalRef})
    check(typeof review==='boolean','REVIEW')
    const pressure=readPressure({pin,goalRef})
    const pilot=state.stage==='canary'
    const invocation=invocations.getStore()
    check(invocation?.running===true && !invocation.version && !invocation.lease,'NOT_CURRENT')
    invocation.version=state.active
    invocation.pin=pin
    let token
    if(pilot) {
      // Failure to authorize does not consume a slot or fall through to
      // some less protected execution path.
      check(authorizePilot({pin,version:state.active})===true,'NO_PILOT_GRANT')
      token=ticket(pin)
      history.lease(token)
      invocation.lease=token
      pending=invocation
    }
    const {policy,records}=history.recall(token)
    const knowledge=knowledgeForPolicy({contract,policy,records,includeBaseline:!pilot})
    return {policy,knowledge,requiredReview:review,pressure,protect:protectDependencies}
  }

  function attach(driver) {
    check(driver&&driver.contract===contract&&driver.serverId===serverId&&driver.expert===expert&&
      typeof driver.authorize==='function' && !Object.hasOwn(driver,'select'),'DRIVER')
    const authorize=driver.authorize
    const runtime=createAdaptiveOrderRuntime({...driver,select,async authorize(event){
      if(await authorize(event)!==true)return false
      checkLease(invocations.getStore())
      if(event.stage==='plan')return !history.status().pending
      const state=current(event.pin)
      if(event.policyId && state.active!==event.policyId)return false
      return state.stage!=='canary'||authorizePilot({pin:event.pin,version:state.active})===true
    }})
    const handle=Object.freeze({...runtime,async run(order){
      if(typeof order?.assertCurrent!=='function')return runtime.run(order)
      const invocation={handle,running:true,controller:new AbortController()}
      const signal=order.signal?AbortSignal.any([order.signal,invocation.controller.signal]):invocation.controller.signal
      const authority=order.assertCurrent
      const live={...order,signal,async assertCurrent(){
        checkLease(invocation)
        const approved=await authority()
        checkLease(invocation)
        return approved
      }}
      try {return await invocations.run(invocation,()=>runtime.run(live))}
      catch(error){
        // A crashed process leaves its durable pending lease for manual
        // reconciliation. A live failed turn can revert its own lease only.
        if(invocation===pending && invocation.lease && history.status().pending===invocation.lease){
          history.observe(invocation.lease,null)
          pending=null
        }
        throw error
      }finally{invocation.running=false}
    }})
    handles.add(handle)
    return handle
  }
  // A result is eligible only after the external reviewer has checked the
  // original request, the output, the actual model and the matching effect.
  async function settle(handle,pin,assessment) {
    check(handles.has(handle),'UNKNOWN_DRIVER')
    const state=current(pin)
    check(state.stage==='canary','NO_PILOT')
    const token=ticket(pin)
    check(pending && pending.handle===handle && !pending.running && !pending.verifying &&
      pending.lease===token,'NOT_CURRENT')
    pending.verifying=true
    const control=new AbortController()
    let result,timer
    try {
      const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),assessmentTimeoutMs)})
      result=await Promise.race([timeout,verifyAssessment({pin,assessment,policyId:state.active,contract,
        signal:control.signal})])
      if(result?.activity!==ref(pin)||result?.independent!==true ||
        result?.verified!==true || result?.policyId!==state.active ||
        result?.contract!==contract || !digest(result?.evidence))result=null
    }catch{result=null}
    finally{clearTimeout(timer);control.abort()}
    check(ticket(pin)===token,'CHANGED_PIN')
    try{return history.observe(token,result?{...result,comparison:ref(pin)}:null)}
    finally{pending=null}
  }
  const handles=new WeakSet()
  function rollback(proof) {
    history.rollback(proof)
    pending?.controller.abort()
    pending=null
  }
  return Object.freeze({attach,settle,status:history.status,audit:history.audit,
    propose:history.propose,publish:history.publish,rollback})
}
export {ref as orderActivity}
