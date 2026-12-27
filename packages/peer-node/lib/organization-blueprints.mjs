// A planning projection, never a dispatcher. The host pins the goal, input
// contract, tools, constraints, available recipes and final verifier. A recipe
// is a transient role template, not a signing address or a permission grant.
import { createLocalKnowledgeStore } from '../expert-knowledge/index.mjs'
import { fingerprint, initialPolicy, lesson, organize, validatePolicy } from './organization-policy.mjs'

const need=(ok,code)=>{ if (!ok) throw Error('BLUEPRINT_'+code) }
const label=x=>typeof x==='string' && /^[a-zA-Z0-9][\w.-]{0,63}$/.test(x)
const digest=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x)
const bounded=x=>Number.isSafeInteger(x) && x>0 && x<=64
const list=a=>Array.isArray(a) && a.length<=64 && Array.from(a).every(label) && new Set(a).size===a.length
const verifiedIndexes=new WeakSet()
const union=a=>[...new Set(a.flat())].sort()
const immutable=o=>{if(o&&typeof o==='object'){for(const v of Object.values(o))immutable(v);Object.freeze(o)} return o}

// Call only from a trusted host with independently verified local records.
// Rebuild the private index from the bounded projection. Raw task input and
// native identifiers are deliberately not fields of the experience record.
export function knowledgeForPolicy({contract, policy, records, includeBaseline=false}) {
  validatePolicy(policy)
  need(digest(contract)&&Array.isArray(records)&&records.length<=10000&&typeof includeBaseline==='boolean','SOURCE')
  const index=createLocalKnowledgeStore()
  const accepted=new Map()
  for (const row of records) {
    const c=lesson(row)
    need(row.contract===contract && row.verified===true && row.failStop===false && row.duplicateCount===0,'SOURCE')
    const state=c.pass?'accepted':'failed'
    index.recordExperience({
      id:c.evidence,topic:'organization',summary:state+' '+c.mode,
      tags:[contract,c.shape,c.mode,state],evidence:[c.evidence],taskRef:c.comparison,
      confidence:1,repro:'independent-check',falsification:'regrade',createdAt:'1970-01-01T00:00:00.000Z',
    })
    if(c.pass)accepted.set(c.evidence,c)
  }
  const chosen=fingerprint(policy)
  const frozenRules=structuredClone(policy.rules)
  for(const r of policy.rules)for(const id of r.examples) {
    const record=accepted.get(id)
    need(record?.shape===r.shape && record.mode===r.mode,'UNVERIFIED_RECALL')
  }
  function recall({policyId,shape,mode,reuse}) {
    const allowed=frozenRules.find(r=>r.shape===shape && r.mode===mode)?.examples??[]
    need(policyId===chosen && Array.isArray(reuse) && reuse.length<=8 && new Set(reuse).size===reuse.length &&
      Array.from(reuse).every(digest),'POLICY')
    const find=state=>index.queryExperiences({tags:[contract,shape,mode,state],minScore:1,limit:Math.max(1,index.size)})
      .map(x=>x.id)
    const positive=new Set(find('accepted'))
    need(reuse.every(id=>positive.has(id)&&allowed.includes(id)),'MISSING_CASE')
    // A rejected experiment may not change a layout. Its control group's
    // independently graded examples can still inform the unchanged recipe.
    const selected=includeBaseline&&policy.generation===0 ? [...positive].sort().slice(0,8):[...reuse]
    return immutable({accepted:selected,failures:find('failed').sort().slice(0,8)})
  }
  const handle=Object.freeze({policyId:chosen,contract,recall})
  verifiedIndexes.add(handle)
  return handle
}

function structural(task) {
  need(label(task.domain) && Array.isArray(task.items) && bounded(task.items.length),'SCOPE')
  const items=new Map(task.items.map(x=>[x.id,x]))
  need(items.size===task.items.length,'DUPLICATE_ITEM')
  const groups=new Map()
  for (const item of task.items) {
    need(label(item.id) && label(item.module) && list(item.dependsOn) &&
      list(item.requires) && item.requires.length && list(item.tools),'ITEM')
    const group=groups.get(item.module)??{module:item.module,assigned:[],input:new Set()}
    group.assigned.push(item.id)
    for (const id of item.dependsOn) {
      const source=items.get(id)
      need(source && source.id!==item.id,'ABSENT_INPUT')
      if (source.module!==item.module)group.input.add(id)
    }
    groups.set(item.module,group)
  }
  // Check the exact item graph even if several items can share a role.
  const order=[],seen=new Set(),active=new Set()
  function visit(id) {
    if (seen.has(id)) return
    need(!active.has(id),'CYCLE')
    active.add(id)
    for(const dep of items.get(id).dependsOn)visit(dep)
    active.delete(id);seen.add(id);order.push(id)
  }
  for(const id of items.keys())visit(id)
  return {order,items,groups:[...groups.values()]}
}
function layered(groups,items,order) {
  const owners=new Map(groups.map((g,i)=>[g.module,'w'+(i+1)]))
  const roles=groups.map((g,i)=>({
    id:'w'+(i+1),module:g.module,label:'模块 '+(i+1),
    assigned:order.filter(id=>g.assigned.includes(id)),input:[...g.input].sort(),
    depends:union([...g.input].map(id=>owners.get(items.get(id).module))),
  }))
  const known=new Map()
  function level(role,trail=new Set()) {
    if(known.has(role.id))return known.get(role.id)
    need(!trail.has(role.id),'INTERLEAVED_MODULES')
    trail.add(role.id)
    const n=1+Math.max(0,...role.depends.map(id=>level(roles.find(r=>r.id===id),trail)))
    trail.delete(role.id)
    known.set(role.id,n)
    return n
  }
  for(const r of roles)level(r)
  return {mode:'modules',shape:'dag',roles,reason:'按模块分工，跨模块只传引用项',reuse:[],
    output:roles.map(r=>r.id),acceptance:'external',policyId:fingerprint(initialPolicy)}
}

// An adapter supplies a current set of verified recipes. These may reflect
// existing specialists or new DSH roles. Missing capabilities fail closed.
export function formation({task,goalRef,contract,policy=initialPolicy,knowledge,recipes,
  allowedTools,capacity,roleLimit,requiredReview=false,baseline=null,pressure=null}) {
  validatePolicy(policy)
  need(digest(goalRef)&&digest(contract)&&bounded(capacity)&&bounded(roleLimit)&&
    list(allowedTools)&&Array.isArray(recipes)&&bounded(recipes.length)&&typeof requiredReview==='boolean','BOUNDARY')
  const {groups,items,order}=structural(task)
  const shallow=groups.length<=2 && task.items.every(i=>i.dependsOn.every(k=>
    items.get(k).module!==i.module && !items.get(k).dependsOn.length)) &&
    new Set(task.items.flatMap(i=>i.dependsOn.map(k=>items.get(k).module))).size<=1
  // Reuse the experimentally evaluated shape grammar only on its support.
  // Other DAGs get an inspectable, unlearned recommendation for review.
  let structure
  if(shallow) {
    structure=organize(task,{policy,baseline,capacity:Math.min(2,capacity),maxRoles:Math.min(2,roleLimit),
      approvedCapabilities:['classify'],requiredReview})
  } else {
    need(baseline===null && !requiredReview,'UNVALIDATED_SHAPE')
    structure=layered(groups,items,order)
  }
  const {mode,shape,roles,policyId,reuse}=structure
  need(roles.length<=roleLimit,'ROLE_BUDGET')
  let cases={accepted:[],failures:[]}
  if(shallow && knowledge){
    need(verifiedIndexes.has(knowledge) && knowledge.contract===contract && knowledge.policyId===policyId,'CONTRACT_MISMATCH')
    cases=knowledge.recall({policyId,shape,mode,reuse})
  } else need(reuse.length===0,'MISSING_RECALL')
  const catalog=new Set()
  for(const r of recipes) {
    need(label(r.id)&&!catalog.has(r.id)&&bounded(r.revision)&&list(r.capabilities)&&list(r.tools)&&
      list(r.domains)&&typeof r.available==='boolean'&&typeof r.verified==='boolean','RECIPE')
    catalog.add(r.id)
  }
  const assigned=roles.map(role=>{
    const members=role.assigned.map(id=>items.get(id))
    const skills=union(members.map(i=>i.requires))
    if(mode==='review'&&role.id==='w2'&&!skills.includes('review'))skills.push('review')
    const tools=union(members.map(i=>i.tools))
    need(tools.every(k=>allowedTools.includes(k)),'UNAUTHORIZED_TOOL')
    const compatible=recipes.filter(r=>r.available&&r.verified&&r.domains.includes(task.domain) &&
      skills.every(s=>r.capabilities.includes(s))&&tools.every(k=>r.tools.includes(k)))
    // Prefer a narrow specialist over a broader recipe. Ties are stable.
    compatible.sort((a,b)=>a.capabilities.length-b.capabilities.length ||
      a.tools.length-b.tools.length || a.id.localeCompare(b.id))
    const pick=compatible[0]
    need(pick,'NO_AUTHORIZED_RECIPE')
    return {id:role.id,template:pick.id,revision:pick.revision,skills,tools,assigned:[...role.assigned],
      input:[...role.input],depends:[...role.depends],temporary:true}
  })
  const edges=[]
  for (const r of assigned) for (const dep of r.depends) {
    const prior=assigned.find(q=>q.id===dep)
    const ids=r.input.filter(k=>prior.assigned.includes(k))
    need(ids.length,'EMPTY_CONTRACT')
    edges.push({from:dep,to:r.id,keys:ids})
  }
  let limit=Math.min(capacity,roles.length,structure.maxInFlight??capacity)
  const previous=limit
  if(pressure!=null) {
    // A host observation can tighten but never increase a ceiling. A single
    // high utilization number or Little's identity is not a policy signal.
    if(pressure.stable===true&&pressure.saturated===true&&pressure.qualityStable===true &&
      Number.isSafeInteger(pressure.queueGrowthWindows) && pressure.queueGrowthWindows>=2 &&
      digest(pressure.evidence) && Number.isSafeInteger(pressure.observed) && pressure.observed>=30)
      limit=Math.max(1,limit-1)
  }
  return immutable({schema:'peernode.formation/1',goalRef,contract,shape,mode,policyId,
    recommendationOnly:!shallow,reason:structure.reason,roles:assigned,edges,output:[...structure.output],
    cases,maxInFlight:limit,pressureEvidence:limit<previous?pressure.evidence:null,
    acceptance:'independent',grantsExecution:false})
}
