// A composition is advice built from *independently measured* atomic routes.
// It neither predicts an end-to-end pass rate nor authorizes a worker.
import { fingerprint } from './organization-policy.mjs'
import { routeOptions,recommendRoute,fitRoutes,routingLimits } from './organization-routing.mjs'

const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const need=(ok,k)=>{if(!ok)throw Error('COMPOSITION_'+k)}
const profile=x=>fingerprint(['peernode.route/2',x])
function frozen(o){
  if(o&&typeof o==='object'){
    for(const v of Object.values(o))frozen(v)
    Object.freeze(o)
  }
  return o
}
const validCount=n=>Number.isSafeInteger(n)&&n>=0
const suggestions=new WeakSet()
export function measuredComposition(value) {return suggestions.has(value)}
const metrics=(rows)=>({
  n:rows.length,passed:rows.filter(x=>x.pass).length,
  correct:rows.reduce((a,r)=>a+r.correct,0),
  ms:rows.reduce((a,r)=>a+r.ms,0), tokens:rows.reduce((a,r)=>a+r.tokens,0),
  p95:rows.map(x=>x.ms).sort((a,b)=>a-b)[Math.ceil(.95*rows.length)-1]
})

// The caller verifies real task receipts and the blind split before supplying
// the projections. Inputs never include a prompt, title or private session.
export function composeEvidence({scope,training,version,blind}){
  need(hash(scope)&&hash(version)&&Array.isArray(blind)&&blind.length>0&&blind.length<=10000,'BOUNDARY')
  const policy=fitRoutes({scope,records:training})
  need(policy.id===version,'STALE_POLICY')
  const trainingIds=new Set(training.map(r=>r.caseRef))
  const seen=new Set(training.map(r=>r.evidence))
  const pairs=new Map(),catalog=new Map()
  for(const r of blind){
    const key=profile(r.features)
    const method=routeOptions(r.features)
    const suggested=recommendRoute({scope,features:r.features,available:method,policy,requiredVersion:version})
    need(['solo','routed'].includes(r.arm)&&r.scope===scope&&hash(r.caseRef)&&hash(r.evidence)&&
      r.verified===true&&r.independentGrade===true&&!seen.has(r.evidence)&&r.duplicates===0&&
      r.failedStop===false&&typeof r.pass==='boolean'&&validCount(r.total)&&r.total>0&&
      validCount(r.correct)&&r.correct<=r.total&&(!r.pass||r.correct===r.total)&&
      validCount(r.ms)&&r.ms>0&&r.ms<=120000&&validCount(r.tokens)&&r.tokens<=16384&&
      r.calls===(r.route==='shared'?0:r.route==='team'?2:1)&&
      (r.tokens===0)===(r.route==='shared')&&!trainingIds.has(r.caseRef)&&
      r.route===(r.arm==='solo'?'solo':suggested.route),'INVALID_MEASUREMENT')
    if(r.arm==='routed')need(r.choice?.version===version&&r.choice?.profile===key&&r.choice.route===r.route,
      'WRONG_PREDICTION')
    seen.add(r.evidence)
    if(!pairs.has(r.caseRef))pairs.set(r.caseRef,{key})
    const record=pairs.get(r.caseRef)
    need(record.key===key&&!record[r.arm],'PAIR')
    record[r.arm]=r
  }
  for(const pair of pairs.values()){
    need(pair.solo&&pair.routed&&pair.solo.total===pair.routed.total,'INCOMPLETE')
    if(!catalog.has(pair.key))catalog.set(pair.key,[])
    catalog.get(pair.key).push(pair)
  }
  const rules=policy.rules.map(rule=>{
    const rows=catalog.get(rule.key)??[]
    if(rows.length<5)return {key:rule.key,ready:false,reason:'insufficient-evidence'}
    const a=metrics(rows.map(r=>r.solo)),b=metrics(rows.map(r=>r.routed))
    const retained=rows.every(r=>!r.solo.pass||r.routed.pass)
    const trained=rule.route==='solo'?rule.baseline:rule.scores.find(s=>s.route===rule.route)
    const canCombine=rule.route!=='team' && trained?.n>=routingLimits.minimumPairs &&
      trained.pass/trained.n>=routingLimits.minimumReplayPass &&
      b.passed/b.n>=(rule.route==='shared'?1:routingLimits.minimumReplayPass)&&retained&&
      b.correct>=a.correct
    const ready=!!canCombine&&(rule.route==='solo'||(
      b.ms*a.passed*95<=a.ms*b.passed*100&&b.p95*100<=a.p95*115&&b.tokens*100<=a.tokens*105&&
      (b.passed>a.passed||b.tokens*100<a.tokens*95)))
    return {key:rule.key,ready,reason:ready?'measured':'needs-review',route:rule.route,
      baseline:a,selected:b,authority:rule.features.sharedContract,
      examples:rows.filter(x=>x.routed.pass).map(x=>x.routed.evidence).sort().slice(0,8)}
  })
  const body={schema:'peernode.composition/1',scope,version,rules,
    evidence:fingerprint(blind.map(r=>r.evidence).sort())}
  const edition=frozen({...body,id:fingerprint(body)})
  function choose({parts,independent}){
    need(Array.isArray(parts)&&parts.length>0&&parts.length<=16&&typeof independent==='boolean','PARTS')
    const slots=new Set()
    const routes=[]
    for(const p of parts){
      need(typeof p?.id==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(p.id)&&!slots.has(p.id)&&
        Array.isArray(p.available)&&new Set(p.available).size===p.available.length,'PART')
      slots.add(p.id)
      const options=routeOptions(p.features)
      const key=profile(p.features)
      const matched=edition.rules.find(r=>r.key===key)
      if(!matched?.ready||!options.includes(matched.route)||!p.available.includes(matched.route)||
        p.features.requiredReview)
        return frozen({version:edition.id,route:'hold',reason:'unverified-or-unavailable',grantsExecution:false})
      routes.push({id:p.id,route:matched.route,profile:key,authority:matched.authority,
        reference:matched.baseline,measured:matched.selected,examples:matched.examples})
    }
    const distinct=new Set(routes.map(x=>x.route+'-'+(x.authority??'')))
    const split=distinct.size>1
    if(split&&!independent)return frozen({version:edition.id,route:'hold',reason:'linked-inputs',grantsExecution:false})
    const weakest=key=>Math.min(...routes.map(r=>r[key].passed/r[key].n))
    const gain=routes.some(x=>x.measured.passed>x.reference.passed ||
      x.measured.tokens*100<x.reference.tokens*90)
    // No extra party for equivalent outcomes. Avoid stretching a single
    // template over unrelated authorities with no measured support.
    if(split&&!gain)return frozen({version:edition.id,route:'hold',reason:'no-split-evidence',grantsExecution:false})
    const selected=frozen({version:edition.id,route:split?'team':routes[0].route,parts:routes,
      reason:split?'different-verified-methods':'one-verified-method',
      weakestComponent:{baseline:weakest('reference'),selected:weakest('measured')},grantsExecution:false})
    suggestions.add(selected)
    return selected
  }
  return Object.freeze({edition,choose})
}
