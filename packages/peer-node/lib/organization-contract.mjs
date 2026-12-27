// Finite, host-declared ordering for a single pure reduction. A contract can
// suggest removing a model hop. It cannot grant access or start a recipient.
import { fingerprint } from './organization-policy.mjs'
import { compareMeasurements, limits } from './organization-history.mjs'

const check=(ok,code)=>{if(!ok)throw Error('REDUCTION_'+code)}
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const code=x=>typeof x==='string'&&/^[A-Z][A-Z0-9_]{0,30}$/.test(x)
const list=(xs,max)=>Array.isArray(xs)&&xs.length>=2&&xs.length<=max
export function orderedStatus({scope,precedence}) {
  check(digest(scope)&&list(precedence,32)&&Array.from(precedence).every(code)&&
    new Set(precedence).size===precedence.length,'DECLARATION')
  const ranking=[...precedence]
  const parent=fingerprint(['agent-summary/1',scope,ranking])
  const version=fingerprint(['signed-maximum/1',parent,ranking])
  function reduce(values) {
    check(list(values,64) && Array.from(values).every(x=>ranking.includes(x)),'UNKNOWN_OR_INCOMPLETE')
    return ranking[Math.max(...values.map(x=>ranking.indexOf(x)))]
  }
  // The version cannot be promoted by this proposal. The application must
  // bind an independent evaluator and keep the failure case out of blind review.
  function propose({evidence,values,reported,independent,verified}) {
    check(digest(evidence)&&verified===true&&independent===true&&ranking.includes(reported)&&
      reduce(values)!==reported,'MISSING_COUNTEREXAMPLE')
    return Object.freeze({schema:'peernode.contract-proposal/1',scope,parent,version,evidence,
      action:'replace-model-summary',precedence:Object.freeze(ranking.slice()),grantsExecution:false})
  }
  // Pinned senders, correlation, exact cardinality and verified receipts are
  // mandatory. Do not silently drop, repair or treat a missing result as OK.
  async function combine({ref,senders,packets,verify,authorize,signal}){
    check(digest(ref)&&list(senders,64)&&Array.from(senders).every(digest)&&new Set(senders).size===senders.length&&
      Array.isArray(packets)&&packets.length===senders.length&&typeof verify==='function'&&
      typeof authorize==='function'&&signal instanceof AbortSignal,'INPUT')
    const expected=new Set(senders),seen=new Set(),values=[],proofs=[]
    const claims=Object.freeze({scope,version,ref})
    async function guarded(fn){
      signal.throwIfAborted()
      let cancel
      const stopped=new Promise((_,reject)=>{
        cancel=()=>reject(Error('REDUCTION_CANCELLED'))
        signal.addEventListener('abort',cancel,{once:true})
      })
      try{
        const result=await Promise.race([stopped,fn()])
        signal.throwIfAborted()
        return result
      }finally{signal.removeEventListener('abort',cancel)}
    }
    const grant=async()=>check(await guarded(()=>authorize(claims,signal))===true,'DENIED')
    await grant()
    for(const packet of packets) {
      const receipt=await guarded(()=>verify(packet,claims,signal))
      check(receipt?.verified===true && receipt.scope===scope && receipt.ref===ref &&
        expected.delete(receipt.sender) && digest(receipt.evidence) && !seen.has(receipt.evidence) &&
        ranking.includes(receipt.value),'UNVERIFIED_INPUT')
      values.push(receipt.value)
      seen.add(receipt.evidence)
      proofs.push(receipt.evidence)
      await grant()
    }
    check(expected.size===0,'INCOMPLETE')
    return Object.freeze({version,ref,decision:reduce(values),provenance:fingerprint(proofs.sort())})
  }
  function compare(rows,stability){
    const seen=new Set(),evidence=new Set()
    check(Array.isArray(rows)&&rows.length===(limits.samples.replay+limits.samples.blind)*2,'INCOMPLETE')
    const comparisons=Object.entries(limits.samples).map(([kind,n])=>{
      const group=rows.filter(r=>r.split===kind)
      check(group.length===n*2,'SPLIT')
      const pairs=group.filter(r=>r.version===parent).map(before=>{
        const after=group.find(r=>r.version===version&&r.caseId===before.caseId)
        check(after && digest(before.caseId) && !seen.has(before.caseId) &&
          before.modelCalls===1 && before.tokens>0 && after.modelCalls===0 && after.tokens===0,'UNPAIRED')
        seen.add(before.caseId)
        for(const r of [before,after]){
          check(r.total===1 && r.verified===true && r.independent===true && r.scope===scope &&
            digest(r.evidence) && !evidence.has(r.evidence)&&r.duplicateCount===0&&r.failStop===false,
            'UNVERIFIED')
          evidence.add(r.evidence)
        }
        return {before,after}
      })
      return compareMeasurements(kind,pairs)
    })
    const stable=stability?.source===fingerprint(rows.map(r=>r.evidence))&&stability.n===rows.length&&
      stability.passed===rows.filter(r=>r.pass).length && stability.passed>=30&&stability.allStable===true&&
      stability.passStable===true&&stability.missing===0
    const eligible=stable&&comparisons.every(c=>c.passed&&c.after.passed===c.after.n)
    return {version,parent,scope,comparisons,stable,eligible,grantsExecution:false}
  }
  return Object.freeze({scope,version,parent,propose,combine,compare})
}
