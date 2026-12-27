// Host-only choice of how to work. These policies contain no mailbox, task
// text, handler, credentials or assignment. DSH still schedules the workers.
import { fingerprint } from './organization-policy.mjs'
import { atomic } from './store.mjs'

const need=(ok,code)=>{if(!ok)throw Error('ROUTING_'+code)}
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const int=(n,min=0)=>Number.isSafeInteger(n)&&n>=min
const plain=x=>x&&Object.getPrototypeOf(x)===Object.prototype
const exact=(x,fields)=>plain(x)&&Reflect.ownKeys(x).length===fields.length&&
  fields.every(k=>Object.getOwnPropertyDescriptor(x,k)?.value!==undefined)
const lock=x=>{
  if(x&&typeof x==='object'){
    for(const item of Object.values(x))lock(item)
    Object.freeze(x)
  }
  return x
}
const schema='peernode.route/2'
export const routingLimits=lock({
  minimumPairs:6,minimumSavingsPercent:10,minimumReplayPass:0.8,retainedThroughput:0.95,
  maxTailRatio:1.15,maxTokenRatio:1.05,maximumFieldOrders:8,
})
export function routeFeatures({skill,workUnits,independent,requiredReview=false,sharedContract=null}) {
  // Skill is a digest of the approved implementation and response schema,
  // not a user-provided category. No sample names, addresses or dates.
  need(hash(skill)&&int(workUnits,1)&&workUnits<=64&&typeof independent==='boolean'&&
    typeof requiredReview==='boolean'&&(!independent||workUnits>1)&&
    (sharedContract===null||hash(sharedContract)),'FEATURES')
  return lock({skill,layout:workUnits===1?'one':independent?'separable':'linked',
    requiredReview,sharedContract})
}
function profile(x){
  need(exact(x,['skill','layout','requiredReview','sharedContract'])&&hash(x.skill)&&
    ['one','separable','linked'].includes(x.layout)&&typeof x.requiredReview==='boolean'&&
    (x.sharedContract===null||hash(x.sharedContract)),'PROFILE')
  return fingerprint([schema,x])
}
export function routeOptions(features) {
  profile(features)
  if(features.requiredReview)return ['team']
  return features.sharedContract===null ? ['solo','team']:['solo','team','shared']
}
const tail=rows=>rows.map(r=>r.ms).sort((a,b)=>a-b)[Math.ceil(rows.length*.95)-1]
const sum=(rows,k)=>rows.reduce((n,r)=>n+Number(r[k]),0)
function metrics(rows) {
  return {n:rows.length,pass:sum(rows,'pass'),correct:sum(rows,'correct'),total:sum(rows,'total'),
    tokens:sum(rows,'tokens'),ms:sum(rows,'ms'),p95:tail(rows)}
}
function projection(r){
  need(plain(r)&&hash(r.caseRef)&&hash(r.evidence)&&hash(r.scope)&&
    r.verified===true&&r.independentGrade===true&&r.duplicates===0&&r.failedStop===false&&
    routeOptions(r.features).includes(r.route)&&int(r.ms,1)&&int(r.calls)&&int(r.tokens)&&
    r.calls===(r.route==='shared'?0:r.route==='solo'?1:2)&&
    (r.tokens===0)===(r.route==='shared')&&typeof r.pass==='boolean'&&int(r.correct)&&int(r.total,1)&&
    r.correct<=r.total&&(!r.pass||r.total===r.correct),'PROOF')
  return {caseRef:r.caseRef,evidence:r.evidence,scope:r.scope,features:structuredClone(r.features),
    route:r.route,ms:r.ms,calls:r.calls,tokens:r.tokens,pass:r.pass,correct:r.correct,total:r.total}
}
function rank(a,b) {
  return b.pass-a.pass || b.correct-a.correct || a.tokens-b.tokens ||
    a.ms-b.ms || a.p95-b.p95 || a.route.localeCompare(b.route)
}
function score(reference,rows,route) {
  const base=metrics(reference),v=metrics(rows)
  const newWins=rows.filter((r,i)=>r.pass&&!reference[i].pass).length
  const losses=rows.filter((r,i)=>!r.pass&&reference[i].pass).length
  const reasons=[]
  if(v.n<routingLimits.minimumPairs)reasons.push('too-few-pairs')
  if(v.pass===0)reasons.push('no-accepted-sample')
  if(losses||v.correct<base.correct)reasons.push('quality-regression')
  if(route==='shared'&&v.pass!==v.n)reasons.push('incomplete-contract')
  // Paired wins outrank speed. An isolated one-task gain alone is weak
  // evidence, and a review must repay the extra call in accepted throughput.
  const faster=v.pass>0&&base.pass>0&&v.ms*base.pass*100<=base.ms*v.pass*(100-routingLimits.minimumSavingsPercent)
  const cheaper=v.pass>0&&base.pass>0&&v.tokens*base.pass*100<=base.tokens*v.pass*(100-routingLimits.minimumSavingsPercent)
  if(newWins<2 && !(faster||cheaper))reasons.push('insufficient-gain')
  if(v.ms*base.pass*95>base.ms*v.pass*100)reasons.push('lower-yield')
  if(v.p95*100>base.p95*115)reasons.push('tail-cost')
  if(v.tokens*base.pass*100>base.tokens*v.pass*105)reasons.push('token-cost')
  return {route,...v,newWins,losses,reasons}
}

export function fitRoutes({scope,records,parent=null}) {
  need(hash(scope)&&Array.isArray(records)&&records.length>0&&records.length<=10000&&
    (parent===null||hash(parent)),'INPUT')
  const cases=new Map(),groups=new Map(),seen=new Set()
  for(const record of records) {
    const r=projection(record), key=profile(r.features)
    need(r.scope===scope&&!seen.has(r.evidence),'DUPLICATE_EVIDENCE')
    seen.add(r.evidence)
    if(!cases.has(r.caseRef))cases.set(r.caseRef,key)
    need(cases.get(r.caseRef)===key,'CROSS_PROFILE')
    if(!groups.has(key))groups.set(key,{features:r.features,pairs:new Map()})
    const pairs=groups.get(key).pairs
    if(!pairs.has(r.caseRef))pairs.set(r.caseRef,new Map())
    const row=pairs.get(r.caseRef)
    need(!row.has(r.route),'DUPLICATE_ARM')
    row.set(r.route,r)
  }
  const rules=[]
  for(const key of [...groups.keys()].sort()){
    const {features,pairs}=groups.get(key)
    const choices=routeOptions(features)
    const keys=[...pairs.keys()].sort()
    const rows=choice=>keys.map(id=>pairs.get(id).get(choice))
    for(const [id,group] of pairs)need(choices.every(c=>group.has(c)&&
      group.get(c).total===group.get(choices[0])?.total),'INCOMPLETE_PAIR')
    const primary=choices[0],before=rows(primary)
    const scores=choices.slice(1).map(c=>score(before,rows(c),c))
    const acceptable=scores.filter(s=>!s.reasons.length).sort(rank)
    const route=acceptable[0]?.route??primary
    const picked=rows(route)
    rules.push({key,features,route,primary,baseline:metrics(before),scores,
      evidence:picked.filter(r=>r.pass).map(r=>r.evidence).slice(0,8),
      misses:picked.filter(r=>!r.pass).map(r=>r.evidence).slice(0,8)})
  }
  const body={schema,scope,parent,criteria:routingLimits,source:fingerprint([...seen].sort()),rules}
  return lock({...body,id:fingerprint(body)})
}

export function recommendRoute({scope,features,policy=null,available,requiredVersion}) {
  const key=profile(features)
  need(hash(scope)&&Array.isArray(available)&&available.length>0&&
    new Set(available).size===available.length&&available.every(k=>['solo','team','shared'].includes(k)),'CAPABILITIES')
  const choices=routeOptions(features)
  let rule
  if(policy) {
    const {id,...body}=policy
    need(id===fingerprint(body)&&body.schema===schema&&scope===body.scope&&
      fingerprint(body.criteria)===fingerprint(routingLimits)&&Array.isArray(body.rules)&&
      (requiredVersion===undefined||requiredVersion===id),'VERSION')
    const matches=body.rules.filter(r=>r.key===key)
    need(matches.length<=1,'AMBIGUOUS')
    rule=matches[0]
    if(rule)need(profile(rule.features)===key&&choices.includes(rule.route)&&
      Array.isArray(rule.evidence)&&rule.evidence.length<=8&&rule.evidence.every(hash),'UNSAFE_ROUTE')
  }else need(requiredVersion===undefined,'VERSION_REQUIRED')
  const route=rule?.route??choices[0]
  // A missing capability is never a reason to use a different signer,
  // start an unapproved team or repeat the work via a model.
  need(available.includes(route),'REVIEW_REQUIRED')
  const why=features.requiredReview?'mandatory-review':!rule?'unseen-profile':
    route===rule.primary?'incumbent-retained':route==='shared'?'verified-contract':
    features.layout==='separable'?'paired-parallel':'paired-review'
  return lock({route,why,profile:key,version:policy?.id??null,support:rule?.baseline.n??0,
    cases:rule?[...rule.evidence]:[],grantsExecution:false})
}

// The ledger stores only structured measurements and prior digest references.
// The caller supplies a private, scoped SQLite handle, never the relay DB.
export function openRouteBook(db,{scope}) {
  need(hash(scope),'SCOPE')
  db.exec('PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=1000')
  atomic(db,()=>{
    db.exec('CREATE TABLE IF NOT EXISTS route_editions(id TEXT PRIMARY KEY,scope TEXT,body TEXT) STRICT;'+
      'CREATE TABLE IF NOT EXISTS route_measurements(edition TEXT REFERENCES route_editions(id),seq INTEGER,body TEXT,PRIMARY KEY(edition,seq)) STRICT;'+
      'CREATE TABLE IF NOT EXISTS route_decisions(seq INTEGER PRIMARY KEY,scope TEXT,version TEXT REFERENCES route_editions(id),action TEXT,proof TEXT,at INTEGER,parent TEXT,digest TEXT UNIQUE) STRICT;')
    for(const table of ['route_editions','route_measurements','route_decisions'])
      for(const op of ['UPDATE','DELETE'])
        db.exec('CREATE TRIGGER IF NOT EXISTS immutable_'+table+'_'+op+' BEFORE '+op+' ON '+table+
          " BEGIN SELECT RAISE(ABORT,'read only'); END")
  })
  function history() {
    const rows=db.prepare('SELECT * FROM route_decisions WHERE scope=? ORDER BY seq').all(scope)
    let parent=scope
    for(const r of rows){
      need(r.parent===parent&&r.digest===fingerprint([scope,parent,r.version,r.action,r.proof,r.at]),'HISTORY')
      parent=r.digest
    }
    return rows
  }
  function append(version,action,proof) {
    const prior=history().at(-1)?.digest??scope
    const at=Date.now()
    const digest=fingerprint([scope,prior,version,action,proof,at])
    db.prepare('INSERT INTO route_decisions(scope,version,action,proof,at,parent,digest) VALUES (?,?,?,?,?,?,?)')
      .run(scope,version,action,proof,at,prior,digest)
  }
  function read(version) {
    need(hash(version),'VERSION')
    const row=db.prepare('SELECT body FROM route_editions WHERE id=? AND scope=?').get(version,scope)
    need(row,'NO_EDITION')
    const stored=JSON.parse(row.body)
    const samples=db.prepare('SELECT body FROM route_measurements WHERE edition=? ORDER BY seq').all(version)
      .map(({body})=>({...JSON.parse(body),verified:true,independentGrade:true,duplicates:0,failedStop:false}))
    const reranked=fitRoutes({scope,records:samples,parent:stored.parent})
    need(reranked.id===version&&fingerprint(stored)===fingerprint(reranked),'BAD_REPLAY')
    return reranked
  }
  function fit(records){
    return atomic(db,()=>{
      const h=history()
      need(h.at(-1)?.action!=='admit-lab','TRIAL_ACTIVE')
      const parent=h.at(-1)?.version??null
      const proposal=fitRoutes({scope,records,parent})
      need(!h.some(r=>r.action==='fit'&&r.proof===proposal.source),'REPEATED_DATA')
      db.prepare('INSERT INTO route_editions VALUES (?,?,?)').run(proposal.id,scope,JSON.stringify(proposal))
      const insert=db.prepare('INSERT INTO route_measurements VALUES (?,?,?)')
      records.forEach((r,i)=>insert.run(proposal.id,i,JSON.stringify(projection(r))))
      append(proposal.id,'fit',proposal.source)
      return proposal
    })
  }
  function suggest({version,features,available}) {
    const state=history().at(-1)
    need(state?.version===version&&state.action==='admit-lab','INACTIVE')
    return recommendRoute({scope,features,available,requiredVersion:version,policy:read(version)})
  }
  function mark(version,action,digest){
    return atomic(db,()=>{
      const last=history().at(-1)
      need(last?.version===version&&hash(digest)&&
        ((last.action==='fit'&&['reject','admit-lab'].includes(action)) ||
        (last.action==='admit-lab'&&action==='rollback')),'STATE')
      append(version,action,digest)
    })
  }
  return Object.freeze({history,read,fit,suggest,mark})
}
