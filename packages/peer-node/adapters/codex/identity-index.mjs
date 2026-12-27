// Host-only evidence, never an MCP tool. The host supplies the trusted, local
// Codex state index. No home directory discovery or transcript scanning.
import fs from 'node:fs'
import {basename,dirname,isAbsolute,join,resolve,sep} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual} from 'node:util'
import {NOFOLLOW_FLAGS} from '../../lib/fs-security.mjs'

const identifier=value=>typeof value==='string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value)
const ensure=(ok,code)=>{ if(!ok)throw Error(code) }

// Platforms without POSIX ownership require a synchronous positive owner/ACL
// check from the host. Never spawn a command or grant permissions to a file.
function ownership(verifyOwner) {
  return (path,directory=false)=>{
    const st=fs.lstatSync(path,{bigint:true})
    ensure((directory?st.isDirectory():st.isFile()&&st.nlink===1n) &&
      fs.realpathSync(path)===path,'UNSAFE_CODEX_FILE')
    if (typeof process.getuid==='function') {
      ensure(st.uid===BigInt(process.getuid()) && !(st.mode&0o022n),'UNSAFE_CODEX_FILE')
    } else ensure(typeof verifyOwner==='function','OWNER_CHECK_REQUIRED')
    if (verifyOwner)ensure(verifyOwner(path,directory)===true,'UNSAFE_CODEX_FILE')
    return st
  }
}

function readOnly(file,assertOwned,read) {
  ensure(typeof file==='string' && isAbsolute(file) && resolve(file)===file,'CODEX_INDEX_REQUIRED')
  const before=assertOwned(file)
  const db=new DatabaseSync(file,{readOnly:true,allowExtension:false})
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=400; BEGIN')
    const result=read(db)
    const after=assertOwned(file)
    ensure(before.dev===after.dev && before.ino===after.ino,'CODEX_INDEX_CHANGED')
    return result
  } finally {db.close()}
}

const maxHeader=1024*1024
const maxDeclarations=256

// Neither a hook nor a model chooses the rollout path. It must be an owned
// file in this Codex installation's sessions tree, for this exact thread.
function readHeader(file,path,sessionId,assertOwned) {
  const root=join(dirname(file),'sessions')
  ensure(typeof path==='string' && path.length<=4096 && resolve(path)===path &&
    path.startsWith(root+sep) &&
    basename(path).startsWith('rollout-') && basename(path).endsWith('-'+sessionId+'.jsonl'),
    'INVALID_ROLLOUT_PATH')
  let fd
  try {
    for(let dir=dirname(path);;dir=dirname(dir)) {
      assertOwned(dir,true)
      if(dir===root)break
    }
    const before=assertOwned(path)
    fd=fs.openSync(path,fs.constants.O_RDONLY|NOFOLLOW_FLAGS)
    function verify() {
      const info=fs.fstatSync(fd,{bigint:true})
      const current=assertOwned(path)
      ensure(info.isFile() && info.nlink===1n && info.uid===before.uid && before.ino===info.ino && before.dev===info.dev &&
        current.ino===info.ino && current.dev===info.dev,'UNSAFE_ROLLOUT')
    }
    verify()
    // A buffered readline may prefetch subsequent conversation records.
    // Only the first JSONL record may cross this boundary, including its LF.
    const bytes=Buffer.allocUnsafe(Math.min(maxHeader+1,Number(before.size)+1))
    for(let i=0;i<bytes.length;i++) {
      if(fs.readSync(fd,bytes,i,1,null)!==1)break
      if(bytes[i]!==10)continue
      verify()
      const line=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,i))
      return JSON.parse(line)
    }
  } catch {
    // Do not surface paths, private metadata or parser snippets to the caller.
    throw Error('INVALID_ROLLOUT_HEADER')
  } finally {
    if(fd!==undefined)fs.closeSync(fd)
  }
  throw Error('INVALID_ROLLOUT_HEADER')
}

function field(obj,camel,snake) {
  if(Object.hasOwn(obj,camel) && Object.hasOwn(obj,snake))
    ensure(isDeepStrictEqual(obj[camel],obj[snake]),'DECLARATION_FIELD_CONFLICT')
  return obj[camel]??obj[snake]
}

function normalize(items) {
  ensure(Array.isArray(items),'INVALID_STORED_TOOL')
  const tools=new Map()
  for(const item of items) {
    ensure(item && typeof item.name==='string','INVALID_STORED_TOOL')
    const {name,description}=item
    if(!name.startsWith('peernode_'))continue
    ensure(!tools.has(name),'DUPLICATE_STORED_TOOL')
    const inputSchema=field(item,'inputSchema','input_schema')
    const defer=field(item,'deferLoading','defer_loading')
    ensure(tools.size<maxDeclarations && /^peernode_[a-z_]+$/.test(name) &&
      (item.type===undefined || item.type==='function') && (item.namespace==null || item.namespace==='') &&
      (defer==null || defer===false || defer===0) &&
      field(item,'outputSchema','output_schema')==null &&
      typeof description==='string' && description.trim() && inputSchema?.type==='object',
      'UNSUPPORTED_STORED_TOOL')
    tools.set(name,{type:'function',name,description,inputSchema})
  }
  return tools
}

function columns(db,table) {
  return new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(c=>c.name))
}

function sqliteTools(db,sessionId) {
  const fields=columns(db,'thread_dynamic_tools')
  if(!fields.size)return
  ensure(['thread_id','name','description'].every(k=>fields.has(k)) &&
    (fields.has('input_schema') || fields.has('inputSchema')),'UNSUPPORTED_TOOL_INDEX')
  if(!db.prepare('SELECT 1 FROM thread_dynamic_tools WHERE thread_id=? LIMIT 1').get(sessionId))return
  // Fixed column names only. Legacy builds omit namespace/position.
  const names=['name','description','namespace','type','input_schema','inputSchema','output_schema','outputSchema',
    'defer_loading','deferLoading']
    .filter(k=>fields.has(k))
  const rows=db.prepare(`SELECT ${names.join(',')} FROM thread_dynamic_tools
    WHERE thread_id=? AND name GLOB 'peernode_*' ORDER BY ${fields.has('position')?'position':'name'} LIMIT ?`)
    .all(sessionId,maxDeclarations+1)
  for(const row of rows) {
    for(const key of ['input_schema','inputSchema','output_schema','outputSchema']) {
      if(row[key]==null)continue
      try {row[key]=JSON.parse(row[key])} catch {throw Error('INVALID_STORED_TOOL')}
    }
  }
  return normalize(rows)
}

// Declaration evidence only. The live host must still verify the native
// caller, exact tool contracts, role, turn and current capability grant.
export function codexDeclarationSnapshot({sessionId,workspace},file,{verifyOwner}={}) {
  ensure(identifier(sessionId) && typeof workspace==='string' && isAbsolute(workspace),'CODEX_THREAD_UNAVAILABLE')
  const assertOwned=ownership(verifyOwner)
  return readOnly(file,assertOwned,db=>{
    const fields=columns(db,'threads')
    const paths=['rollout_path','rolloutPath'].filter(key=>fields.has(key))
    const rows=db.prepare(`SELECT cwd,archived${paths.map(k=>','+k).join('')} FROM threads WHERE id=? LIMIT 2`).all(sessionId)
    ensure(rows.length===1 && rows[0].cwd===workspace && rows[0].archived===0,'CODEX_THREAD_UNAVAILABLE')
    const sqlite=sqliteTools(db,sessionId)
    let rollout
    const path=field(rows[0],'rolloutPath','rollout_path')
    if(path!=null) {
      const record=readHeader(file,path,sessionId,assertOwned)
      ensure(record?.type==='session_meta' && record.payload?.id===sessionId &&
        record.payload.cwd===workspace,'ROLLOUT_BINDING_MISMATCH')
      const list=field(record.payload,'dynamicTools','dynamic_tools')
      if(list!=null)rollout=normalize(list)
    }
    if(sqlite && rollout)ensure(isDeepStrictEqual(sqlite,rollout),'CODEX_DECLARATION_CONFLICT')
    const dynamicTools=[...(sqlite??rollout??new Map()).values()]
    const source=!dynamicTools.length?'none':sqlite&&rollout?'both':sqlite?'sqlite':'rollout'
    return {dynamicTools,source}
  })
}

export function codexDeclarations(context,file,options) {
  return codexDeclarationSnapshot(context,file,options).dynamicTools
}
