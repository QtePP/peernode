// Only temporary files and SQLite metadata. No account, model, or production session.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join,resolve,relative,isAbsolute} from 'node:path'
import {codexDeclarations,codexDeclarationSnapshot} from 'peer-node/codex-identity'

const tool={
  type:'function',name:'peernode_self',description:'只查本人',
  inputSchema:{type:'object',properties:{},required:[],additionalProperties:false},
}
const team={...tool,name:'peernode_team',description:'team'}
const other={...tool,name:'other_tool'}
const context={sessionId:'thr_qa_17',workspace:resolve(tmpdir(),'sample-workspace')}
const metadata=(tools,extra={})=>JSON.stringify({type:'session_meta',payload:{
  id:context.sessionId,cwd:context.workspace,dynamic_tools:tools,...extra,
}})

function fixture(t,{legacy=false,table=true}={}) {
  const root=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'pn-declarations-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const file=join(root,'state_5.sqlite')
  const folder=join(root,'sessions','shard','subdir')
  const path=join(folder,'rollout-unit-'+context.sessionId+'.jsonl')
  fs.mkdirSync(folder,{recursive:true,mode:0o700})
  const db=new DatabaseSync(file)
  t.after(()=>db.close())
  db.exec('CREATE TABLE threads(id,cwd,archived'+(legacy?'':',rollout_path')+')')
  db.prepare('INSERT INTO threads VALUES (?,?,0'+(legacy?'':',?')+')')
    .run(context.sessionId,context.workspace,...(legacy?[]:[path]))
  if(table)db.exec('CREATE TABLE thread_dynamic_tools(thread_id,name,description,input_schema'+
    (legacy?'':',position,namespace')+')')
  let position=0
  function add(d,threadId=context.sessionId) {
    db.prepare('INSERT INTO thread_dynamic_tools VALUES (?,?,?,?'+(legacy?'':',?,?')+')')
      .run(threadId,d.name,d.description,JSON.stringify(d.inputSchema),...(legacy?[]:[position++,d.namespace??null]))
  }
  function setPath(v){db.prepare('UPDATE threads SET rollout_path=?').run(v)}
  function write(s){fs.writeFileSync(path,s,{mode:0o600})}
  function header(tools,extra){write(metadata(tools,extra)+'\n')}
  // A fixture owner only attests files beneath this private temporary root.
  const options={verifyOwner:p=>{
    const child=relative(root,p)
    return !!child&&!isAbsolute(child)&&!child.startsWith('..')
  }}
  return {db,file,path,folder,root,add,setPath,write,header,
    read:(input=context)=>codexDeclarations(input,file,options),
    snapshot:()=>codexDeclarationSnapshot(context,file,options)}
}

test('empty SQLite declarations recover the exact first-line native spec and no other tools',t=>{
  const f=fixture(t)
  f.add(team,'thr_someone_else')
  const head=metadata([other,{...tool,outputSchema:null}])+'\r\n'
  f.write(head+'invalid second line\n'+metadata([team])+'\n')
  const read=fs.readSync
  let bytes=0
  t.mock.method(fs,'readSync',function(...args){
    const n=Reflect.apply(read,this,args)
    bytes+=n
    return n
  })
  assert.deepEqual(f.snapshot(),{source:'rollout',dynamicTools:[tool]})
  assert.equal(bytes,Buffer.byteLength(head))
  assert.equal(f.db.prepare('SELECT count(*) n FROM thread_dynamic_tools').get().n,1)
})

test('old SQLite schema without namespace, position or path still supports existing declarations',t=>{
  const f=fixture(t,{legacy:true})
  f.add(other)
  assert.deepEqual(f.read(),[])
  f.add(tool)
  assert.deepEqual(f.snapshot(),{source:'sqlite',dynamicTools:[tool]})
  f.db.exec("UPDATE thread_dynamic_tools SET input_schema='oops' WHERE name='peernode_self'")
  assert.throws(()=>f.read(),/INVALID_STORED_TOOL/)
})

test('missing tool table, null and camel-case declarations and legacy input_schema',t=>{
  const f=fixture(t,{table:false})
  f.header(null)
  assert.deepEqual(f.snapshot(),{source:'none',dynamicTools:[]})
  f.header(undefined,{dynamicTools:[tool]})
  assert.deepEqual(f.read(),[tool])
  f.header([{name:tool.name,description:tool.description,input_schema:tool.inputSchema}])
  assert.deepEqual(f.read(),[tool])
  f.header([tool],{dynamicTools:[team]})
  assert.throws(()=>f.read())
})

test('SQLite variants support native field spelling without implicitly activating deferred tools',t=>{
  const f=fixture(t,{table:false})
  f.db.exec(`ALTER TABLE threads RENAME COLUMN rollout_path TO rolloutPath;
    CREATE TABLE thread_dynamic_tools(thread_id,name,description,inputSchema,namespace,defer_loading);`)
  f.db.prepare('INSERT INTO thread_dynamic_tools VALUES (?,?,?,?,?,?)')
    .run(context.sessionId,tool.name,tool.description,JSON.stringify(tool.inputSchema),'',0)
  f.header([{...tool,deferLoading:false}],{instructions:'x'.repeat(96_000)})
  assert.deepEqual(f.snapshot(),{source:'both',dynamicTools:[tool]})
  f.db.exec('UPDATE thread_dynamic_tools SET defer_loading=1')
  assert.throws(()=>f.read(),/UNSUPPORTED_STORED_TOOL/)
  f.db.exec('DROP TABLE thread_dynamic_tools; CREATE TABLE thread_dynamic_tools(thread_id,name);')
  assert.throws(()=>f.read(),/UNSUPPORTED_TOOL_INDEX/)
})

test('both sources must agree on names, descriptions and schema, irrespective of ordering',t=>{
  const f=fixture(t)
  f.add(tool);f.add(team)
  f.header([other,team,{...tool,namespace:null,outputSchema:null}])
  assert.deepEqual(f.snapshot(),{source:'both',dynamicTools:[tool,team]})
  for (const list of [
    [team],[tool,team,{...tool,name:'peernode_send'}],[team,{...tool,description:'changed'}],
    [team,{...tool,inputSchema:{...tool.inputSchema,additionalProperties:true}}],
  ]) {
    f.header(list)
    assert.throws(()=>f.read(),/CONFLICT/)
  }
})

test('invalid, duplicate or unsupported declarations fail closed',t=>{
  const f=fixture(t)
  for (const list of [
    [tool,tool],[{...tool,namespace:'unrelated'}],[{...tool,type:'custom'}],
    [{...tool,outputSchema:tool.inputSchema}],[{...tool,name:'peernode_self.2'}],
    [{...tool,inputSchema:[]}],[{...tool,inputSchema:{type:'string'}}],
    [{...tool,input_schema:{type:'object'}}],[{...tool,deferLoading:true}],{},[null],
  ]) {
    f.header(list)
    assert.throws(()=>f.read())
  }
  f.header([tool])
  f.add({...tool,namespace:'unrelated'})
  assert.throws(()=>f.read(),/UNSUPPORTED_STORED_TOOL/)
  f.db.exec('UPDATE thread_dynamic_tools SET namespace=NULL')
  f.add(tool)
  assert.throws(()=>f.read(),/DUPLICATE/)
})

test('thread, workspace, archival and unique identity checks precede any use of declarations',t=>{
  const f=fixture(t)
  f.header([tool])
  assert.throws(()=>f.read({...context,workspace:resolve(tmpdir(),'sample-other')}),/CODEX_THREAD_UNAVAILABLE/)
  assert.throws(()=>f.read({...context,sessionId:'thr_other'}),/CODEX_THREAD_UNAVAILABLE/)
  f.db.exec('UPDATE threads SET archived=1')
  assert.throws(()=>f.read(),/CODEX_THREAD_UNAVAILABLE/)
  f.db.exec('UPDATE threads SET archived=0')
  for(const extra of [{cwd:resolve(tmpdir(),'sample-other')},{id:'thr_other'}]){
    f.header([tool],extra)
    assert.throws(()=>f.read())
  }
  f.header([tool])
  f.db.exec('INSERT INTO threads SELECT * FROM threads')
  assert.throws(()=>f.read(),/CODEX_THREAD_UNAVAILABLE/)
})

test('malformed, oversized and non-header records are refused without returning their text',t=>{
  const f=fixture(t)
  f.add(tool)
  for (const value of ['','DO_NOT_ECHO\n'+metadata([tool]),'\n'+metadata([tool]),
    '{"type":"user","payload":{"text":"DO_NOT_ECHO"}}\n',
    metadata([tool],{instructions:'a'.repeat(1024*1024)})+'\n']) {
    f.write(value)
    assert.throws(()=>f.read(),e=>!String(e).includes('DO_NOT_ECHO'))
  }
})

test('enforce local sessions root, exact filename and owner-only writes',t=>{
  const f=fixture(t)
  const name='rollout-'+context.sessionId+'.jsonl'
  f.header([tool])
  const outside=join(f.root,'sessions-alt',name)
  fs.mkdirSync(join(f.root,'sessions-alt'))
  fs.copyFileSync(f.path,outside)
  f.setPath(outside)
  assert.throws(()=>f.read())
  f.setPath(join(f.root,'sessions')+'/../sessions-alt/'+name)
  assert.throws(()=>f.read())
  const wrong=join(f.folder,'rollout-other.jsonl')
  fs.copyFileSync(f.path,wrong)
  f.setPath(wrong)
  assert.throws(()=>f.read())
  f.setPath(f.path)
  assert.throws(()=>codexDeclarations(context,f.file,{verifyOwner:()=>false}))
  if (process.platform !== 'win32') {
    fs.chmodSync(f.path,0o622)
    assert.throws(()=>f.read())
  }
})

test('directory symlinks, file symlinks and hard links cannot attest the thread', {
  skip:process.platform==='win32' || !!process.permission && !process.permission.has('fs.write') &&
    'Node requires full filesystem permission to create synthetic links',
},t=>{
  const f=fixture(t)
  f.header([tool])
  const nested=join(f.folder,'redirect')
  const outside=join(f.root,'rollout-'+context.sessionId+'.jsonl')
  fs.copyFileSync(f.path,outside)
  fs.symlinkSync(f.root,nested)
  f.setPath(join(nested,'rollout-'+context.sessionId+'.jsonl'))
  assert.throws(()=>f.read())
  f.setPath(f.path)
  fs.linkSync(f.path,join(f.folder,'copy'))
  assert.throws(()=>f.read())
  fs.unlinkSync(f.path)
  fs.symlinkSync(outside,f.path)
  assert.throws(()=>f.read())
})

test('a rollout replaced while reading the header cannot attest the binding',{skip:process.platform==='win32'},t=>{
  const f=fixture(t)
  f.header([tool])
  const read=fs.readSync
  let changed=false
  t.mock.method(fs,'readSync',function(...args) {
    if(!changed) {
      changed=true
      fs.renameSync(f.path,join(f.folder,'old'))
      f.header([team])
    }
    return Reflect.apply(read,this,args)
  })
  assert.throws(()=>f.read(),/INVALID_ROLLOUT_HEADER/)
  assert.ok(changed)
})
