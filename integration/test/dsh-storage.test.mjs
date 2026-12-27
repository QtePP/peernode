// Four disposable SQLite files. Only a child with this fixture's HOME runs
// the desktop reader; the test process never redirects its own HOME.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {desktopSource} from '../dsh-desktop.mjs'
import {createSelfTools, sessionBotId, signedBotId} from '../peernode-local/session-bots/core.mjs'

const skip = typeof process.getuid !== 'function' || process.platform === 'win32'
  ? 'The Desktop reader requires POSIX ownership and file mode checks' : false
const storageTest = (name,fn) => test('DSH SQLite: '+name,{skip},fn)
const reader = fileURLToPath(new URL('../dsh-desktop-read.mjs',import.meta.url))
const kit = fileURLToPath(new URL('../../',import.meta.url))
const digest = value=>createHash('sha256').update(value).digest('hex')
const address = c=>'n_'+c.repeat(43)

function fixture(t) {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'pn-dsh-storage-')))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const project=join(home,'project'), workspace=join(project,'workspace')
  const serverId='fixture-relay', sessionId='child', parentSessionId='root'
  const request={project,workspace,sessionId,parentSessionId,serverDigest:digest(serverId)}
  const sid=id=>sessionBotId({runtime:'dsh',workspace,sessionId:id})
  const paths={
    sessions:join(home,'.dsh/sessions/.segments/sessions.sqlite'),
    index:join(project,'peernode-local/.state/session-bots/sessions.sqlite'),
    relay:join(project,'peer-node/.state/relay/relay.sqlite'),
    roles:join(project,'peernode-local/.state/core-bots.sqlite'),
  }
  const tables={
    sessions:'CREATE TABLE sessions(session_id TEXT PRIMARY KEY, header TEXT)',
    index:'CREATE TABLE bots(runtime TEXT, workspace TEXT, nativeId TEXT, sid TEXT, registration TEXT, address TEXT)',
    relay:"CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE nodes(id TEXT PRIMARY KEY,kind TEXT,profile TEXT)",
    roles:`PRAGMA application_id=0x504e5342;
      CREATE TABLE bots(sid TEXT, peerRef TEXT, workspace TEXT, sessionId TEXT, runtime TEXT,
        machineId TEXT, agentNamespace TEXT, role TEXT, revision INTEGER)`,
  }
  function update(which,sql,...params) {
    const db=new DatabaseSync(paths[which],{allowExtension:false})
    try { db.prepare(sql).run(...params) } finally {db.close()}
  }
  for(const [name,path] of Object.entries(paths)) {
    mkdirSync(dirname(path),{recursive:true,mode:0o700})
    const db=new DatabaseSync(path,{allowExtension:false})
    try {db.exec(tables[name])} finally {db.close()}
    chmodSync(path,0o600)
  }
  update('relay','INSERT INTO settings VALUES (?,?)','id',serverId)
  function add(id,parent,runtime='DSH') {
    const header={id,cwd:workspace,...(parent?{origin:'subagent',parentSession:parent}:{})}
    const node=address(id[0])
    update('sessions','INSERT INTO sessions VALUES (?,?)',id,JSON.stringify(header))
    update('index','INSERT INTO bots VALUES (?,?,?,?,?,?)','dsh',workspace,id,sid(id),'bound',node)
    update('relay','INSERT INTO nodes VALUES (?,?,?)',node,'bot',JSON.stringify({runtime,env:'local'}))
  }
  add('root',null)
  add('child','root','DSH AgentLoop')
  add('sibling','root','dsh')
  add('leaf','child')
  add('other',null)
  update('roles','INSERT INTO bots VALUES (?,?,?,?,?,?,?,?,?)',
    sid(sessionId),signedBotId(serverId,address('c')),workspace,sessionId,'dsh','local','','fixture-role',7)

  // This is the reader's real stdin entry, which calls readDshMetadata.
  // An unexpected HOME could not reach any real user database: these are
  // the only non-code files the child is permitted to read.
  function invoke(input=request) {
    const args=['--permission','--allow-fs-read='+kit,
      ...Object.values(paths).map(p=>'--allow-fs-read='+p),reader]
    const trial=spawnSync(process.execPath,args,{
      cwd:project,env:{HOME:home},input:JSON.stringify(input),encoding:'utf8',
      timeout:5000,maxBuffer:64*1024,
    })
    assert.ifError(trial.error)
    assert.equal(trial.signal,null)
    return trial
  }
  function read(input=request) {
    const result=invoke(input)
    assert.equal(result.status,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  function refuse(input=request) {
    const result=invoke(input)
    assert.equal(result.status,1)
    assert.equal(result.stdout,'')
  }
  const fingerprints=()=>Object.values(paths).map(p=>digest(readFileSync(p)))
  const open=()=>{
    const source=desktopSource(request,read,async()=>{})
    t.after(()=>source.dispose())
    return source
  }
  return {request,sid,paths,read,refuse,update,fingerprints,open,home}
}

storageTest('scoped writer opens only the participation journal and verifies the native caller',t=>{
  const f=fixture(t),before=f.fingerprints()
  const dir=join(f.request.project,'peernode-local/.state/participation')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const writer=join(kit,'integration/dsh-participate.mjs')
  const args=['--permission','--allow-fs-read='+kit,...Object.values(f.paths).map(p=>'--allow-fs-read='+p),
    '--allow-fs-read='+dir,'--allow-fs-write='+dir,writer]
  const invoke=expected=>spawnSync(process.execPath,args,{cwd:kit,env:{HOME:f.home,ELECTRON_RUN_AS_NODE:'1'},
    input:JSON.stringify({...f.request,args:{action:'list'},expected}),encoding:'utf8',timeout:4000})
  const response=invoke(signedBotId('fixture-relay',address('c')))
  assert.equal(response.status,0,response.stderr)
  const list=JSON.parse(response.stdout)
  assert.equal(list.candidates.length,3)
  assert.equal(list.grantsExecution,false)
  assert.equal(invoke('x'.repeat(64)).status,1)
  assert.deepEqual(f.fingerprints(),before)
})

storageTest('reads only the native family with validated addresses and the exact role, without writes',async t=>{
  const f=fixture(t), before=f.fingerprints()
  const data=f.read()
  assert.equal(data.sid,f.sid('child'))
  assert.equal(data.pending,false)
  assert.deepEqual(data.profile,{role:'fixture-role',revision:7})
  assert.deepEqual(data.members.sort((a,b)=>a.id.localeCompare(b.id)),[
    {id:'child',parent:'root',address:address('c'),roleRevision:7},
    {id:'leaf',parent:'child',address:address('l')},
    {id:'root',parent:null,address:address('r')},
    {id:'sibling',parent:'root',address:address('s')},
  ])
  const src=f.open()
  await src.refresh()
  const me=await createSelfTools(src).call('peernode_self')
  assert.equal(me.sid,data.sid)
  assert.equal(me.lineage.nativeParentSid,f.sid('root'))
  assert.equal(me.lineage.creatorSid,null)
  assert.deepEqual(me.lineage.children,[f.sid('leaf')])
  assert.equal(me.roleRevision,7)
  assert.equal(me.bindingStatus,'bound')
  assert.equal(me.grantsExecution,false)
  assert.deepEqual(before,f.fingerprints())
})

storageTest('rejects changed workspace, parent and malformed native records without downgrading a bound session',t=>{
  const f=fixture(t)
  f.refuse({...f.request,parentSessionId:'other'})
  f.refuse({...f.request,workspace:join(f.request.workspace,'other')})
  const header={id:'child',cwd:f.request.workspace,parentSession:'root',origin:'subagent'}
  for (const change of [{id:'other'},{origin:'normal'},{parentSession:'sibling'}]){
    f.update('sessions',"UPDATE sessions SET header=? WHERE session_id='child'",JSON.stringify({...header,...change}))
    f.refuse()
  }
  f.update('sessions',"DELETE FROM sessions WHERE session_id='child'")
  f.refuse()
  f.update('index',"DELETE FROM bots WHERE nativeId='child'")
  const pending=f.read()
  assert.equal(pending.pending,true)
  assert.equal(pending.profile,null)
  assert.deepEqual(pending.members,[])
})

storageTest('rejects wrong relay, duplicate signed addresses and non-local or non-DSH signers',t=>{
  const f=fixture(t)
  f.refuse({...f.request,serverDigest:digest('other-relay')})
  for(const [kind,env,runtime] of [['human','local','DSH'],['bot','cloud','DSH'],['bot','local','Codex']]){
    f.update('relay','UPDATE nodes SET kind=?, profile=? WHERE id=?',kind,JSON.stringify({env,runtime}),address('c'))
    f.refuse()
  }
  f.update('relay','UPDATE nodes SET kind=?,profile=? WHERE id=?','bot',JSON.stringify({env:'local',runtime:'dsh'}),address('c'))
  f.update('index',"UPDATE bots SET address=? WHERE nativeId='sibling'",address('c'))
  f.refuse()
  f.update('index',"UPDATE bots SET address=? WHERE nativeId='sibling'",address('s'))
  f.update('index',"UPDATE bots SET sid=? WHERE nativeId='child'",f.sid('root'))
  f.refuse()
})

storageTest('omits unrelated issuer/namespace and refuses an invalid profile store or unsafe file mode',t=>{
  const f=fixture(t)
  f.update('roles','UPDATE bots SET agentNamespace=?','other-profile')
  assert.equal(f.read().profile,null)
  f.update('roles',"UPDATE bots SET agentNamespace='', peerRef=?",signedBotId('fixture-relay',address('o')))
  assert.equal(f.read().profile,null)
  f.update('roles','PRAGMA application_id=123')
  f.refuse()
  rmSync(f.paths.roles)
  assert.equal(f.read().profile,null)
  chmodSync(f.paths.sessions,0o622)
  f.refuse()
})

storageTest('a pinned read refuses changed role revision, valid replacement address, or removed descendant',async t=>{
  for(const change of ['role','address','member']){
    const f=fixture(t)
    const source=f.open()
    await source.refresh()
    if(change==='role') f.update('roles','UPDATE bots SET revision=8')
    if(change==='address') {
      f.update('relay','INSERT INTO nodes VALUES (?,?,?)',address('z'),'bot',JSON.stringify({runtime:'DSH',env:'local'}))
      f.update('index',"UPDATE bots SET address=? WHERE nativeId='child'",address('z'))
    }
    if(change==='member') f.update('index',"DELETE FROM bots WHERE nativeId='leaf'")
    await assert.rejects(source.refresh(),change==='member'?/DSH_MEMBER_CHANGED/:/DSH_BINDING_CHANGED/)
  }
})
