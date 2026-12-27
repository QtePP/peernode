// Private, opt-in, experiment-scoped ledger. Only the trusted evaluator calls
// publish/observe. No model-visible tool changes gates, grants or deployments.
import { atomic } from './store.mjs'
import { fingerprint, initialPolicy, lesson, proposePolicy, validatePolicy } from './organization-policy.mjs'

const check = (ok, reason) => { if (!ok) throw Error('HISTORY_' + reason) }
const digest = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
const pos = n => Number.isSafeInteger(n) && n > 0
const root = fingerprint(initialPolicy)
const MIN = Object.freeze({ replay:12, blind:9 })
export const limits = Object.freeze({
  minPass:0.8, minAcceptedRatio:0.95, maxP95Ratio:1.15, maxMeanTokensRatio:1.05,
  maxTaskMs:60000, maxTaskTokens:3072, maxCanary:2, samples:MIN,
})
function summarize(rows) {
  const total = field => rows.reduce((n,x)=>n+x[field],0)
  const n = rows.length
  const passed = rows.filter(r=>r.pass).length
  return { n, passed, correct:total('correct'), items:total('total'), tokens:total('tokens'), ms:total('elapsedMs'),
    p95:rows.map(r=>r.elapsedMs).sort((a,b)=>a-b)[Math.ceil(n*.95)-1],
    meanTokens:total('tokens')/n, acceptedPerMin:passed*60000/total('elapsedMs') }
}
export function compareMeasurements(kind,rows) {
  check(Object.hasOwn(MIN,kind)&&Array.isArray(rows)&&rows.length===MIN[kind],'INCOMPLETE')
  for(const {before,after} of rows) {
    for (const r of [before,after])check(typeof r.pass==='boolean' && pos(r.total) &&
      Number.isSafeInteger(r.correct) && r.correct>=0 && r.correct<=r.total && (r.correct===r.total)===r.pass &&
      Number.isSafeInteger(r.tokens) && r.tokens>=0 && r.tokens<=limits.maxTaskTokens &&
      pos(r.elapsedMs) && r.elapsedMs<=limits.maxTaskMs,'MEASUREMENTS')
    check(before.total===after.total,'MEASUREMENTS')
  }
  const a=summarize(rows.map(x=>x.before)), b=summarize(rows.map(x=>x.after))
  const checks={
    quality:b.passed/b.n>=limits.minPass && b.passed>=a.passed && b.correct>=a.correct,
    latency:100*b.p95<=a.p95*Math.round(limits.maxP95Ratio*100),
    cost:b.tokens*100<=a.tokens*Math.round(limits.maxMeanTokensRatio*100),
    accepted:b.passed*a.ms*100>=a.passed*b.ms*Math.round(100*limits.minAcceptedRatio),
    retained:rows.every(({before,after})=>!before.pass||after.pass),
    benefit:b.passed>a.passed||b.correct>a.correct||b.tokens*100<95*a.tokens||
      b.passed*a.ms*100>105*a.passed*b.ms,
  }
  return {kind,before:a,after:b,checks,passed:Object.values(checks).every(Boolean)}
}

export function evaluate(groups, parent, candidate) {
  const seen = new Set(), inputs = new Set()
  const comparisons = Object.entries(MIN).map(([kind,min])=>{
    const rows = groups[kind]
    check(Array.isArray(rows) && rows.length === min, 'INCOMPLETE')
    for (const {before,after} of rows) {
      for (const [r,version] of [[before,parent],[after,candidate]]) {
        lesson(r)
        check(r.policyId === version && r.verified === true && r.duplicateCount === 0 &&
          r.failStop === false && r.tokens <= limits.maxTaskTokens && r.elapsedMs <= limits.maxTaskMs &&
          digest(r.model) && digest(r.contract) && !seen.has(r.evidence), 'UNVERIFIED')
        seen.add(r.evidence)
      }
      check(!inputs.has(before.comparison) && before.comparison === after.comparison &&
        before.total === after.total && before.shape === after.shape &&
        before.model === groups.replay[0].before.model && after.model === before.model &&
        before.contract === groups.replay[0].before.contract && after.contract === before.contract, 'CROSS_CONTAMINATION')
      inputs.add(before.comparison)
    }
    return compareMeasurements(kind,rows)
  })
  const ok=comparisons.every(c=>c.passed)
  if(groups.stability===undefined) return {comparisons,eligible:ok}
  const s=groups.stability
  check(s && digest(s.source) && Number.isSafeInteger(s.n) && Number.isSafeInteger(s.passed) &&
    s.n>=s.passed && s.passed>=0 && Number.isSafeInteger(s.missing) && s.missing>=0,'NO_STABILITY_PROOF')
  const consistent=s.n>=30 && s.passed>=30 && s.missing===0 && s.allStable===true && s.passStable===true
  return {comparisons,stable:consistent,eligible:ok&&consistent}
}

export function organizationHistory(db, { scope, contract, preserveDependencies=false, retainSuccesses=false, requireStableFlow=false }) {
  check(digest(scope) && digest(contract), 'BOUNDARY')
  check(typeof preserveDependencies==='boolean'&&typeof retainSuccesses==='boolean','BAD_CONSTRAINT')
  check(typeof requireStableFlow==='boolean','BAD_CONSTRAINT')
  const constraints=Object.freeze({preserveDependencies,retainSuccesses,...(requireStableFlow?{requireStableFlow}:{})})
  const run = (sql,...a) => db.prepare(sql).run(...a)
  const get = (sql,...a) => db.prepare(sql).get(...a)
  const all = (sql,...a) => db.prepare(sql).all(...a)
  db.exec('PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;PRAGMA busy_timeout=1500')
  const key = fingerprint({scope,contract,limits,...(preserveDependencies||retainSuccesses||requireStableFlow?{constraints}:{})})
  function log(action,version,proof,code) {
    const prev = get('SELECT hash FROM org_log ORDER BY seq DESC LIMIT 1')?.hash ?? key
    const at = Date.now()
    const hash = fingerprint([prev,at,action,version,proof,code])
    run('INSERT INTO org_log(at,action,version,proof,code,prev,hash) VALUES (?,?,?,?,?,?,?)',at,action,version,proof,code,prev,hash)
  }
  atomic(db,()=>{
    db.exec('CREATE TABLE IF NOT EXISTS org_versions(id TEXT PRIMARY KEY,body TEXT NOT NULL) STRICT;' +
      'CREATE TABLE IF NOT EXISTS org_cases(evidence TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;' +
      'CREATE TABLE IF NOT EXISTS org_verified(evidence TEXT PRIMARY KEY, model TEXT NOT NULL, phase TEXT NOT NULL) STRICT;' +
      'CREATE TABLE IF NOT EXISTS org_log(seq INTEGER PRIMARY KEY,at INTEGER,action TEXT,version TEXT REFERENCES org_versions(id),proof TEXT,code TEXT,prev TEXT,hash TEXT UNIQUE) STRICT;' +
      'CREATE TABLE IF NOT EXISTS org_head(singleton INTEGER PRIMARY KEY CHECK(singleton=1),scope TEXT,active TEXT REFERENCES org_versions(id),candidate TEXT REFERENCES org_versions(id),stage TEXT,spent INTEGER,pending TEXT UNIQUE) STRICT;')
    for (const table of ['org_log','org_versions','org_cases','org_verified']) {
      for (const op of ['DELETE','UPDATE']) {
        db.exec('CREATE TRIGGER IF NOT EXISTS block_'+op+'_'+table+' BEFORE '+op+' ON '+table+
          " BEGIN SELECT RAISE(ABORT,'append only'); END")
      }
    }
    if (!get('SELECT scope FROM org_head')) {
      run('INSERT INTO org_versions VALUES (?,?)',root,JSON.stringify(initialPolicy))
      run("INSERT INTO org_head VALUES (1,?,?,NULL,'reference',0,NULL)",key,root)
      log('baseline',root,contract,'isolated')
    }
  })
  function version(id) {
    const policy = JSON.parse(get('SELECT body FROM org_versions WHERE id=?',id)?.body ?? 'null')
    check(policy && fingerprint(policy) === id, 'CORRUPT_POLICY')
    validatePolicy(policy)
    return policy
  }
  function status() {
    const row = get('SELECT * FROM org_head')
    check(row.scope===key,'WRONG_SCOPE')
    const log=audit(),last=log.at(-1),proposal=log.find(x=>x.action==='proposed')
    const expected={baseline:'reference',proposed:'comparison',canary:'canary',lease:'canary',
      accepted:'canary',rollback:'rolled-back',rejected:'rejected'}[last.action]
    check(expected && row.stage===expected && row.candidate===(proposal?.version??null) &&
      row.active===(expected==='canary'?row.candidate:root) &&
      row.pending===(last.action==='lease'?last.proof:null) &&
      row.spent===log.filter(x=>x.action==='lease').length,'CORRUPT_HEAD')
    version(row.active)
    if(row.candidate) {
      check(version(row.candidate).parent===root,'CORRUPT_LINEAGE')
      const samples=all('SELECT body FROM org_cases ORDER BY rowid').map(x=>JSON.parse(x.body))
      check(fingerprint(samples)===proposal.proof,'CORRUPT_CASES')
    }
    return row
  }
  function audit() {
    let prev = key
    const rows = all('SELECT * FROM org_log ORDER BY seq')
    for (const entry of rows) {
      const { at, action, version:id, proof, code, hash } = entry
      check(prev===entry.prev && hash===fingerprint([prev,at,action,id,proof,code]),'CORRUPT_AUDIT')
      prev=hash
    }
    check(rows.length>0,'EMPTY')
    return rows
  }
  status()
  // Rehydrate only the scoped, adjudicated feature projection. A canary
  // needs the exact currently outstanding lease, never a previous success.
  function recall(requestId) {
    const state=status()
    const canary=state.stage==='canary'
    check(canary ? digest(requestId)&&state.pending===requestId : requestId===undefined,'LEASE_REQUIRED')
    const policy=version(state.active)
    const records=all('SELECT body FROM org_cases ORDER BY rowid').map(r=>({
      ...lesson(JSON.parse(r.body)),contract,verified:true,failStop:false,duplicateCount:0
    }))
    return {policy,records}
  }
  function propose(records) {
    return atomic(db,()=>{
      const state = status()
      check(!state.pending && state.stage==='reference' && !state.candidate, 'NOT_READY')
      check(records.length>0 && records.every(r=>r.verified===true && r.contract===contract && r.failStop===false &&
        r.duplicateCount===0 && digest(r.model) && r.model===records[0].model && r.policyId===state.active &&
        r.elapsedMs<=limits.maxTaskMs && r.tokens<=limits.maxTaskTokens),'UNVERIFIED')
      const clean = records.map(lesson)
      for (const c of clean) {
        run('INSERT INTO org_cases VALUES (?,?)',c.evidence,JSON.stringify(c))
        run("INSERT INTO org_verified VALUES (?,?,'fit')",c.evidence,records[0].model)
      }
      const {candidate,changes} = proposePolicy(version(state.active),clean,constraints)
      const id = fingerprint(candidate)
      run('INSERT INTO org_versions VALUES (?,?)',id,JSON.stringify(candidate))
      run("UPDATE org_head SET candidate=?,stage='comparison'",id)
      log('proposed',id,fingerprint(clean),'matched-cases')
      return {candidate,changes,id}
    })
  }
  function publish(groups) {
    return atomic(db,()=>{
      const state = status()
      check(!requireStableFlow || groups?.stability,'NO_STABILITY_PROOF')
      check(state.stage==='comparison' && state.active===root && version(state.candidate).parent===root,'STATE')
      const trained = new Set(all('SELECT body FROM org_cases').map(r=>lesson(JSON.parse(r.body)).comparison))
      check(trained.size===MIN.replay && groups.replay.every(r=>trained.has(r.before.comparison)) &&
        groups.blind.every(r=>!trained.has(r.before.comparison)) && groups.replay[0].before.contract===contract,
        'NOT_BLIND')
      const result = evaluate(groups,state.active,state.candidate)
      const model = get("SELECT model FROM org_verified WHERE phase='fit'").model
      check(groups.replay[0].before.model===model, 'CHANGED_MODEL')
      for (const stage of Object.keys(MIN)) for (const {before,after} of groups[stage]) {
        for (const r of [before,after]) run('INSERT INTO org_verified VALUES (?,?,?)',r.evidence,model,stage)
      }
      if (result.eligible) run("UPDATE org_head SET active=candidate,stage='canary'")
      else run("UPDATE org_head SET stage='rejected'")
      log(result.eligible?'canary':'rejected',state.candidate,fingerprint(groups),
        result.eligible?'paired-checks-pass':'guard-failed')
      return result
    })
  }
  function lease(requestId) {
    return atomic(db,()=>{
      const state=status()
      check(state.stage==='canary' && state.active===state.candidate && !state.pending && digest(requestId) &&
        state.spent < limits.maxCanary && !get("SELECT 1 FROM org_log WHERE action='lease' AND proof=?",requestId),
        'STOP_AND_REVIEW')
      run('UPDATE org_head SET spent=spent+1,pending=?',requestId)
      log('lease',state.active,requestId,'bounded')
      return version(state.active)
    })
  }
  function revert(state, code, evidence) {
    check(state.stage==='canary' && digest(evidence), 'NOT_CANARY')
    const parent = version(state.active).parent
    check(parent===root, 'WRONG_PARENT')
    run("UPDATE org_head SET active=?,stage='rolled-back',pending=NULL",parent)
    log('rollback',parent,evidence,code)
  }
  function observe(requestId, result) {
    return atomic(db,()=>{
      const state = status()
      check(state.stage==='canary' && state.pending===requestId && digest(requestId),'UNEXPECTED_RESULT')
      const ok = result?.policyId===state.active && result.contract===contract && result.verified===true &&
        result.pass===true && pos(result.total) && result.total===result.correct && result.failStop===false &&
        digest(result.comparison) && fingerprint([scope,result.comparison])===requestId &&
        result.model===get("SELECT model FROM org_verified WHERE phase='fit'").model &&
        !get('SELECT 1 FROM org_verified WHERE evidence=?',result.evidence ?? null) &&
        result.duplicateCount===0 && digest(result.evidence) && pos(result.elapsedMs) && pos(result.tokens) &&
        result.elapsedMs <= limits.maxTaskMs && result.tokens <= limits.maxTaskTokens
      if (!ok) revert(state,'degraded-or-unknown',requestId)
      else {
        run("INSERT INTO org_verified VALUES (?,?,'canary')",result.evidence,result.model)
        run('UPDATE org_head SET pending=NULL')
        log('accepted',state.active,result.evidence,'canary-only')
        if (state.spent===limits.maxCanary) revert(state,'budget-closed',requestId)
      }
      return ok
    })
  }
  function rollback(proof) {
    return atomic(db,()=>revert(status(),'operator-stop',proof))
  }
  return { status, version, audit, propose, publish, lease, recall, observe, rollback }
}
