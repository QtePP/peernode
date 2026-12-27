// Opt-in organization advice. No clock, queue, identities, provider, or tools.
// The host owns authorization, task contents, and independent acceptance.
import { createHash } from 'node:crypto'

const check = (ok, reason) => { if (!ok) throw Error('ORGANIZATION_' + reason) }
export const fingerprint = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const closed = (o, keys) => o !== null && Object.getPrototypeOf(o) === Object.prototype &&
  Reflect.ownKeys(o).length === keys.length && keys.every(k => Object.getOwnPropertyDescriptor(o, k)?.value !== undefined)
const identifier = s => typeof s === 'string' && /^[A-Za-z0-9][\w.-]{0,63}$/.test(s)
const digest = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const positive = n => Number.isSafeInteger(n) && n > 0
const freeze = v => {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v)) freeze(x)
    Object.freeze(v)
  }
  return v
}
const templates = {
  solo: ['整单处理'],
  review: ['逐项初审', '交叉复查'],
  parallel: ['独立模块一', '独立模块二'],
  contract: ['上游处理', '引用复核'],
}
const shapes = { local: 'solo', independent: 'parallel', dependent: 'contract' }
const modes = key => [...new Set(['solo', 'review', shapes[key]])]
export const policySchema = 'peernode.organization/1'
export const initialPolicy = freeze({schema:policySchema, generation:0, parent:null, rules:[]})

function analyze(task) {
  check(identifier(task?.domain) && Array.isArray(task.items) && task.items.length > 0 && task.items.length <= 64, 'SCOPE')
  const itemById = new Map(task.items.map(x => [x.id, x]))
  const modules = [...new Set(task.items.map(x => x.module))].sort()
  check(itemById.size === task.items.length && modules.length <= 2, 'REVIEW_SHAPE')
  const upstream = new Set(), needs = new Set()
  for (const item of task.items) {
    check(identifier(item.id) && identifier(item.module) && Array.isArray(item.dependsOn) &&
      item.dependsOn.length === new Set(item.dependsOn).size, 'CONTRACT')
    for (const id of item.dependsOn) {
      const src = itemById.get(id)
      check(src && src.module !== item.module && src.dependsOn?.length === 0, 'REVIEW_DEPENDENCY')
      upstream.add(src.module)
      needs.add(id)
    }
  }
  // No silent truncation or invented order for reciprocal module dependencies.
  check(upstream.size <= 1, 'REVIEW_DEPENDENCY')
  const shape = modules.length === 1 ? 'local' : needs.size ? 'dependent' : 'independent'
  if (upstream.size && !upstream.has(modules[0])) modules.reverse()
  return { shape, modules, needs:[...needs].sort() }
}

export function validatePolicy(p) {
  check(closed(p,['schema','generation','parent','rules']) && p.schema === policySchema &&
    Array.isArray(p.rules) && p.rules.length <= 3, 'BAD_POLICY')
  if (p.generation === 0) {
    check(p.parent === null && p.rules.length === 0, 'ORIGIN')
    return
  }
  check(positive(p.generation) && digest(p.parent) && p.rules.length > 0, 'VERSION')
  const seen = new Set()
  for (const r of p.rules) {
    check(closed(r,['shape','mode','examples','support','successes']) &&
      typeof r.shape === 'string' && Object.hasOwn(shapes,r.shape) && modes(r.shape).includes(r.mode) && !seen.has(r.shape) &&
      positive(r.support) && r.support >= 3 && positive(r.successes) && r.successes <= r.support &&
      Array.isArray(r.examples) && r.examples.length > 0 && r.examples.length <= Math.min(r.successes,8) &&
      r.examples.every(digest) && new Set(r.examples).size === r.examples.length, 'BAD_RULE')
    seen.add(r.shape)
  }
}

// The only learned values are a bounded layout name and reviewed evidence
// fingerprints. The host never evaluates text or grants capabilities from a plan.
export function organize(task, { policy = initialPolicy, baseline = null, maxRoles = 2, capacity = 2,
  requiredReview = false, approvedCapabilities = [] } = {}) {
  validatePolicy(policy)
  const {shape, modules, needs} = analyze(task)
  check(['solo','review',null].includes(baseline) && [1,2].includes(maxRoles) && [1,2].includes(capacity) &&
    typeof requiredReview === 'boolean' && Array.isArray(approvedCapabilities) &&
    approvedCapabilities.every(identifier), 'BOUNDARY')
  const rule = !baseline && policy.rules.find(r => r.shape === shape)
  const mode = requiredReview ? 'review' : baseline || rule?.mode || shapes[shape]
  check(templates[mode].length <= maxRoles, 'ROLE_LIMIT')
  const ids = task.items.map(x => x.id)
  const split = mode === 'contract' || mode === 'parallel'
  const roles = templates[mode].map((label,i) => {
    const assigned = split ? task.items.filter(x => x.module === modules[i]).map(x => x.id) : ids.slice()
    const input = i === 1 ? mode === 'contract' ? needs : mode === 'review' ? ids.slice() : [] : []
    return { id:'w' + (i+1), label, assigned, input, module:split ? modules[i] : null,
      depends:input.length ? ['w1'] : [], requiredCapability:'classify', tools:[] }
  })
  check(roles.every(r => approvedCapabilities.includes(r.requiredCapability)), 'CAPABILITY')
  const reuse = !requiredReview && rule ? rule.examples.slice() : []
  const reason = requiredReview ? '宿主要求独立复查' : baseline ? baseline === 'solo' ? '单人完成全部工单' : '固定初审和复查' :
    rule ? '按相同依赖结构召回 ' + rule.successes + '/' + rule.support + ' 次通过的经验，选择' + templates[mode].join('和') :
    ({local:'单模块可独立完成',independent:'两个模块无依赖，可分别处理',dependent:'按模块先后，仅传递引用项的结果'})[shape]
  return freeze({shape, mode, reason, roles, reuse, requiredReview, policyId:fingerprint(policy),
    maxInFlight:mode === 'parallel' ? Math.min(capacity,2) : 1,
    acceptance:'external', output:mode === 'review' ? ['w2'] : roles.map(r => r.id)})
}

// A narrow projection for case recall. No answer, prompt, native id, mailbox,
// user data or free text can enter persisted lessons from this function.
export function lesson({ shape, mode, evidence, comparison, pass, correct, total, tokens, elapsedMs }) {
  check(typeof shape === 'string' && Object.hasOwn(shapes,shape) && modes(shape).includes(mode) && digest(evidence) && digest(comparison) &&
    typeof pass === 'boolean' && positive(total) && Number.isSafeInteger(correct) && correct >= 0 &&
    correct <= total && pass === (correct === total) && positive(tokens) && positive(elapsedMs), 'INVALID_LESSON')
  return freeze({shape,mode,evidence,comparison,pass,correct,total,tokens,elapsedMs})
}
function rank(rows) {
  const sum = f => rows.reduce((n,r) => n + f(r),0)
  return {mode:rows[0].mode, n:rows.length, passed:sum(r=>Number(r.pass)), correct:sum(r=>r.correct),
    tokens:sum(r=>r.tokens), ms:sum(r=>r.elapsedMs), p95:rows.map(r=>r.elapsedMs).sort((a,b)=>a-b)[Math.ceil(rows.length*.95)-1]}
}
function ranked(a,b) {
  return b.passed-a.passed || b.correct-a.correct || a.tokens-b.tokens || a.p95-b.p95 ||
    a.ms-b.ms || a.mode.localeCompare(b.mode)
}
export function proposePolicy(parent, lessons, { preserveDependencies=false, retainSuccesses=false }={}) {
  validatePolicy(parent)
  check(typeof preserveDependencies==='boolean' && typeof retainSuccesses==='boolean','BAD_CONSTRAINT')
  check(Array.isArray(lessons) && lessons.length > 0 && lessons.length <= 10000, 'SAMPLE')
  const seen = new Set(), byShape = new Map()
  for (const row of lessons) {
    const clean = lesson(row)
    check(!seen.has(clean.evidence), 'DUPLICATE_EVIDENCE')
    seen.add(clean.evidence)
    if (!byShape.has(clean.shape)) byShape.set(clean.shape,new Map())
    const group = byShape.get(clean.shape)
    if (!group.has(clean.mode)) group.set(clean.mode,new Map())
    const scans = group.get(clean.mode)
    check(!scans.has(clean.comparison),'DUPLICATE_COMPARISON')
    scans.set(clean.comparison,clean)
  }
  const rules = new Map(parent.rules.map(r=>[r.shape,structuredClone(r)])), changes = []
  for (const shape of Object.keys(shapes)) {
    const group = byShape.get(shape)
    if (!group) continue
    const prior = rules.get(shape)?.mode || shapes[shape]
    const base = group.get(prior)
    check(base && base.size >= 3 && group.size >= 2, 'INSUFFICIENT_COMPARISONS')
    const scores = []
    for (const [mode, rows] of group) {
      check(rows.size === base.size && [...rows].every(([id,r]) => base.get(id)?.total === r.total), 'UNPAIRED')
      scores.push(rank([...rows.values()]))
    }
    scores.sort(ranked)
    // An accepted upstream decision is an independent obligation. A higher
    // aggregate cannot silently buy its removal. Exclude layouts that would
    // lose a previously correct example before proposing a canary.
    const allowed=scores.filter(({mode})=>{
      if (preserveDependencies && shape==='dependent' && mode!=='contract') return false
      return !retainSuccesses || [...group.get(mode)].every(([id,r])=>!base.get(id).pass || r.pass)
    })
    const [best] = allowed
    check(best,'NO_ALLOWED_PLAN')
    if (!best.passed) continue
    const examples = [...group.get(best.mode).values()].filter(x=>x.pass).map(x=>x.evidence).sort().slice(0,8)
    rules.set(shape,{shape,mode:best.mode,examples,support:best.n,successes:best.passed})
    changes.push({shape,prior,next:best.mode,scores,...(preserveDependencies||retainSuccesses?
      {excluded:scores.filter(s=>!allowed.includes(s)).map(s=>s.mode)}:{})})
  }
  check(changes.length>0,'NO_ACCEPTED_CASE')
  const candidate = {schema:policySchema,generation:parent.generation+1,parent:fingerprint(parent),rules:[...rules.values()]}
  validatePolicy(candidate)
  return freeze({candidate,changes})
}
