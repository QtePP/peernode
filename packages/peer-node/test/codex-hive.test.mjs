// In-memory Hive and PeerNode databases. The evidence reader below has no
// access to the filesystem. No registration, native thread or signer is used.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { join, parse } from 'node:path'
import { openSessionBots, signedBotId } from '../lib/session-bots.mjs'
import { observeHiveOutcomes } from '../adapters/codex/hive.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const serverId = 'test-relay', hive = 'test-hive', job = 'TEST-WORK'
const workspace = join(parse(process.cwd()).root, 'fixture-workspace')
const memberKey = (id, thread) => hash(JSON.stringify([id, thread]))
const evidenceRoot = ['public', 'résultats']
const file = [...evidenceRoot, job, 'result.md'].join('/')

function fixture(t) {
  const db = new DatabaseSync(':memory:'), core = openSessionBots()
  t.after(() => { db.close(); core.close() })
  db.exec(`CREATE TABLE project(id INTEGER PRIMARY KEY,hive TEXT);
    CREATE TABLE jobs(name TEXT PRIMARY KEY,phase TEXT,author TEXT,reviewer TEXT,file TEXT,hash TEXT);
    CREATE TABLE events(seq INTEGER PRIMARY KEY,actor TEXT,job TEXT,action TEXT,at INTEGER);
    CREATE INDEX events_by_job ON events(job,action)`)
  db.prepare('INSERT INTO project VALUES (1,?)').run(hive)
  const refs = new Map(), directory = new Map(), native = new Map(), live = {serverId,native}
  function participant(n) {
    const sessionId = n === 3 ? 'thr_fixture3' : '00000000-0000-4000-8000-' + String(n).padStart(12,'0')
    const source = {runtime:'codex',workspace,sessionId}
    const {sid} = core.record({...source,event:'created'})
    const address = 'n_' + String(n).repeat(43)
    core.observeAddress(sid,{serverId,address})
    const entry = {...source,sid,address,serverId,kind:'agent',source:'session',restricted:true}
    native.set(sid,{...entry})
    directory.set(sid,{...entry})
    return {...entry,ref:signedBotId(serverId,address),key:memberKey(hive,sessionId)}
  }
  const worker = participant(1), reviewer = participant(2), other = participant(3)
  const data = Buffer.from('synthetic public proof '.repeat(4000))
  function accepted(name,author,reviewer,file) {
    db.prepare('INSERT INTO jobs VALUES (?,?,?,?,?,?)').run(name,'done',author,reviewer,file,hash(data))
    for (const [actor,action] of [[author,'claim'],[author,'submit'],[reviewer,'claim'],[reviewer,'accept']])
      db.prepare('INSERT INTO events(actor,job,action,at) VALUES (?,?,?,?)').run(actor,name,action,1000)
  }
  accepted(job,worker.sessionId,reviewer.sessionId,file)
  const opened = [], closed = [], touched = []
  const st = {isFile:()=>true,nlink:1,uid:process.getuid?.(),size:data.length,dev:1,ino:4,ctimeMs:1,mtimeMs:1}
  const io = {
    realpathSync(path) { touched.push(path); return path },
    lstatSync:()=>st, fstatSync:()=>st,
    openSync(path) { opened.push(path); return {offset:0} },
    readSync(fd,buf,start,length) {
      const n = data.copy(buf,start,fd.offset,fd.offset+length)
      fd.offset += n
      return n
    },
    closeSync(fd) { closed.push(fd) },
  }
  const run = (subjectSid=worker.sid, overrides={}) => observeHiveOutcomes({
    db, core, live, directory, refs, workspace, memberKey, evidenceRoot,
    ...(subjectSid === 'all' ? {} : {subjectSid}), ...overrides,
  },io)
  return {db,core,native,directory,refs,worker,reviewer,other,run,accepted,data,st,io,opened,closed,touched}
}

test('new native members earn one reviewed outcome without a legacy alias, team, role or task', t => {
  const f = fixture(t), {worker,reviewer,other,core,run} = f
  f.accepted('OTHER',other.sessionId,reviewer.sessionId,file.replace(job,'OTHER'))
  const first = run()
  assert.deepEqual(first,{accepted:1,matched:1,unmatched:0,duplicate:0,distinctAuthors:1,
    credited:1,needsRecheck:0,verification:'subject-content'})
  assert.deepEqual(f.opened,[join(workspace,file)])
  assert.equal(f.closed.length,1)
  assert.equal(run().duplicate,1)
  assert.deepEqual(core.reputation(worker.sid).evidence.map(r=>({...r})),
    [{source:'hive',total:1,passed:1,reviewers:1,latest:1000}])
  for (const p of [reviewer,other]) assert.equal(core.reputation(p.sid).status,'unrated')
  assert.deepEqual(core.teams(worker.sid).native,[])
  assert.equal(core.restore(worker.sid).parentSid,null)
  assert.doesNotMatch(JSON.stringify(first),/TEST-WORK|résultats|synthetic|00000000-|result.md/)
})

test('full metadata comparison never opens a file, supports bound adapter and legacy-only contacts', t => {
  const f = fixture(t)
  const row = f.native.get(f.worker.sid)
  delete row.source
  delete row.serverId
  row.registration = 'bound'
  f.native.delete(f.reviewer.sid)
  f.refs.set(f.reviewer.key,f.reviewer.ref)
  const all = f.run('all',{evidenceRoot:undefined})
  assert.equal(all.verification,'metadata-only')
  assert.equal(all.matched,1)
  assert.deepEqual(f.touched,[])
  assert.equal(all.credited,0)
  assert.equal(f.core.reputation(f.worker.sid).status,'unrated')
  assert.equal(f.run().credited,1)
  assert.equal(f.run('all').duplicate,0)
  assert.equal(f.core.reputation(f.worker.sid).evidence[0].total,1)
  assert.equal(f.opened.length,1)
})

test('separate accepted orders accumulate with distinct reviewers and stable idempotency keys', t => {
  const f = fixture(t)
  assert.equal(f.run().matched,1)
  f.accepted('SECOND',f.worker.sessionId,f.other.sessionId,file.replace(job,'SECOND'))
  const again = f.run()
  assert.equal(again.matched,2)
  assert.equal(again.duplicate,1)
  assert.equal(again.credited,1)
  assert.equal(f.run().duplicate,2)
  const [summary] = f.core.reputation(f.worker.sid).evidence
  assert.equal(summary.total,2)
  assert.equal(summary.passed,2)
  assert.equal(summary.reviewers,2)
})

test('a changed, missing, oversized, linked or replaced file does not earn credit', t => {
  const f = fixture(t)
  f.data[0] ^= 1
  assert.equal(f.run().needsRecheck,1)
  f.data[0] ^= 1
  for (const patch of [{size:8388609},{nlink:2},{isFile:()=>false}]) {
    f.io.lstatSync = () => ({...f.st,...patch})
    assert.equal(f.run().needsRecheck,1)
  }
  f.io.lstatSync = () => f.st
  f.io.fstatSync = () => ({...f.st,ino:8})
  assert.equal(f.run().needsRecheck,1)
  assert.equal(f.closed.length,2)
  f.io.realpathSync = () => '/outside'
  assert.equal(f.run().needsRecheck,1)
  f.io.realpathSync = () => { throw Error('absent') }
  assert.equal(f.run().needsRecheck,1)
  assert.equal(f.core.reputation(f.worker.sid).status,'unrated')
})

test('absolute, private, traversal and cross-job paths are refused before any filesystem access', t => {
  const f = fixture(t)
  for (const p of ['/tmp/x','public/.private/a',file.replace(job,'OTHER'),
    file+'/../x',file+'/.hidden',file+'\\x',file+'//x']) {
    f.db.prepare('UPDATE jobs SET file=?').run(p)
    assert.equal(f.run().needsRecheck,1)
  }
  assert.deepEqual(f.touched,[])
})

test('native and old registry disagreements cannot be repaired by an alias or a shared peer', t => {
  const f = fixture(t)
  f.refs.set(f.reviewer.key,f.other.ref)
  assert.equal(f.run().matched,0)
  f.refs.set(f.reviewer.key,f.reviewer.ref)
  f.directory.get(f.reviewer.sid).serverId = 'another'
  assert.equal(f.run().matched,0)
  f.directory.get(f.reviewer.sid).serverId = serverId
  f.native.get(f.reviewer.sid).registration = 'local'
  assert.equal(f.run().matched,0)
  f.native.delete(f.reviewer.sid)
  f.refs.set(f.reviewer.key,f.worker.ref)
  assert.equal(f.run().matched,0)
  f.refs.set(f.reviewer.key,f.reviewer.ref)
  f.refs.set(f.worker.key,f.other.ref)
  assert.equal(f.run().matched,0)
  assert.throws(() => f.run(null),/HIVE_BINDING_MISMATCH/)
  assert.deepEqual(f.touched,[])
})

test('duplicate and foreign native bindings do not invalidate unrelated work', t => {
  const f = fixture(t)
  f.accepted('SECOND',f.worker.sessionId,f.other.sessionId,file.replace(job,'SECOND'))
  const row = f.native.get(f.reviewer.sid)
  const forged = 'e'.repeat(64)
  f.native.set(forged,{...row,sid:forged})
  assert.equal(f.run().matched,1)
  f.native.delete(forged)
  row.workspace += '/elsewhere'
  assert.equal(f.run().matched,1)
  row.workspace = workspace
  f.refs.set(f.other.key,f.reviewer.ref)
  assert.equal(f.run().matched,0)
  assert.equal(f.core.reputation(f.reviewer.sid).status,'unrated')
})

test('returned or revised work needs a fresh work claim and independent review', t => {
  const f = fixture(t)
  f.db.exec("UPDATE events SET action='return' WHERE seq=4")
  assert.equal(f.run().matched,0)
  f.db.prepare("INSERT INTO events VALUES (5,?,?,'revise',1100)").run(f.other.sessionId,job)
  f.db.exec('DELETE FROM jobs')
  f.accepted(job,f.worker.sessionId,f.other.sessionId,file)
  assert.equal(f.run().matched,1)
  assert.equal(f.core.reputation(f.worker.sid).evidence[0].total,1)
})

test('only finished, independently claimed, submitted and accepted jobs qualify', t => {
  const f = fixture(t)
  for (const sql of [
    "UPDATE jobs SET phase='review'",
    'UPDATE jobs SET reviewer=author',
    "UPDATE events SET actor='wrong' WHERE seq IN (1,2)",
    "UPDATE events SET actor='wrong' WHERE seq=3",
    "UPDATE events SET actor='wrong' WHERE seq=4",
    'UPDATE events SET at=0 WHERE seq=4',
    "DELETE FROM events WHERE action='claim'",
    "INSERT INTO events VALUES (5,'other','TEST-WORK','revise',1100)",
    "UPDATE jobs SET hash=replace(hex(zeroblob(32)),'0','z')",
  ]) {
    f.db.exec('SAVEPOINT bad')
    f.db.exec(sql)
    assert.equal(f.run().matched,0)
    f.db.exec('ROLLBACK TO bad; RELEASE bad')
  }
  assert.deepEqual(f.touched,[])
})

test('metadata comparisons neither select paths nor invoke the credit writer', t => {
  const f = fixture(t)
  const core = {restore:f.core.restore}
  const db = {prepare(sql) {
    assert.doesNotMatch(sql, /\bj\.file\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b/i)
    return f.db.prepare(sql)
  }}
  const info = f.run('all', {core, db, evidenceRoot:undefined})
  assert.equal(info.matched,1)
  assert.equal(info.credited,0)
  assert.equal(info.duplicate,0)
  assert.equal(f.core.reputation(f.worker.sid).status,'unrated')
  assert.deepEqual(f.touched,[])
})

test('an extra accept event cannot mint another receipt for the same order', t => {
  const f = fixture(t)
  assert.equal(f.run().credited,1)
  f.db.prepare("INSERT INTO events VALUES (5,?,?,'accept',1001)").run(f.reviewer.sessionId,job)
  assert.equal(f.run().credited,0)
  assert.equal(f.core.reputation(f.worker.sid).evidence[0].total,1)
  assert.equal(f.opened.length,1)
})

test('an abandoned claim requires a fresh claim before a submission or review', t => {
  const f = fixture(t)
  f.db.exec('UPDATE events SET seq=seq*10')
  const add = f.db.prepare("INSERT INTO events VALUES (?,?,?,'release',1000)")
  add.run(15,f.worker.sessionId,job)
  assert.equal(f.run().matched,0)
  f.db.exec('DELETE FROM events WHERE seq=15')
  add.run(35,f.reviewer.sessionId,job)
  assert.equal(f.run().matched,0)
  assert.deepEqual(f.touched,[])
})

test('scoped checks require a verified caller, host resolver and explicit safe root', t => {
  const f = fixture(t)
  for (const evidenceRoot of [undefined, null, [], 'public', [''], ['.'], ['..'], ['.hidden'],
    ['public/other'], ['public\\other'], ['C:'], ['root',,'child'], ['dir ', 'x']]) {
    assert.throws(() => f.run(f.worker.sid,{evidenceRoot}),/HIVE_BINDING_MISMATCH/)
  }
  for (const options of [{memberKey:null},{workspace:'relative'},{workspace:workspace+'/..'},
    {subjectSid:null},{subjectSid:f.worker.sid.slice(0,12)},{subjectSid:'a'.repeat(64)}]) {
    assert.throws(() => f.run(f.worker.sid,options),/HIVE_BINDING_MISMATCH/)
  }
  assert.equal(f.run(f.worker.sid,{evidenceRoot:['other']}).needsRecheck,1)
  assert.deepEqual(f.touched,[])
})

test('a host-selected path may contain any number of approved directory components', t => {
  const f = fixture(t)
  for (const root of [['published'],['archive','public','reports']]) {
    const proof = [...root,job,'summary','review.md'].join('/')
    f.db.prepare('UPDATE jobs SET file=?').run(proof)
    assert.equal(f.run(f.worker.sid,{evidenceRoot:root}).matched,1)
    assert.equal(f.opened.at(-1),join(workspace,proof))
  }
  assert.equal(f.core.reputation(f.worker.sid).evidence[0].total,1)
})

test('key collisions, missing core identity or a changed directory cannot earn credit', t => {
  const f = fixture(t)
  const run = options => f.run(f.worker.sid,options)
  assert.equal(run({memberKey:()=> 'same-key'}).matched,0)
  assert.equal(run({core:{restore(){throw Error('absent')}}}).matched,0)
  const stale = {restore(sid){return {...f.core.restore(sid),peerRef:f.other.ref}}}
  assert.equal(run({core:stale}).matched,0)
  f.directory.get(f.reviewer.sid).archived = true
  assert.equal(f.run().matched,0)
  f.directory.delete(f.worker.sid)
  assert.equal(f.run().matched,0)
  assert.deepEqual(f.touched,[])
})

test('file changes during hashing or short reads never produce an outcome, handles are closed', t => {
  const f = fixture(t)
  let calls = 0
  f.io.fstatSync = () => ++calls === 1 ? f.st : {...f.st,mtimeMs:9}
  assert.equal(f.run().needsRecheck,1)
  f.io.fstatSync = () => f.st
  f.io.readSync = () => 0
  assert.equal(f.run().needsRecheck,1)
  f.io.readSync = () => {throw Error('private read failure')}
  const result = f.run()
  assert.equal(result.needsRecheck,1)
  assert.equal(f.closed.length,3)
  assert.equal(f.core.reputation(f.worker.sid).status,'unrated')
  assert.doesNotMatch(JSON.stringify(result), /failure|result\.md|fixture/)
})
