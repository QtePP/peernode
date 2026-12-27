// One bounded, read-only lookup for the trusted Desktop host. No chat content,
// invocation parameters from the model, profile loader, credentials or RPC.
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {lstatSync,realpathSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {sessionBotId,signedBotId} from './peernode-local/session-bots/core.mjs'
import {dshCreation} from './dsh-creation.mjs'
import {readParticipation,discoverParticipants} from '../packages/peer-node/lib/participation.mjs'

const check=ok=>{if(!ok)throw Error('DSH_SELF_UNVERIFIED')}
export const filesFor=project=>({
  index:join(project,'peernode-local/.state/session-bots/sessions.sqlite'),
  relay:join(project,'peer-node/.state/relay/relay.sqlite'),
  roles:join(project,'peernode-local/.state/core-bots.sqlite'),
  sessions:join(homedir(),'.dsh/sessions/.segments/sessions.sqlite'),
  participation:join(project,'peernode-local/.state/participation/participants.sqlite'),
})

function read(file,run,optional=false){
  let st
  try{st=lstatSync(file)}catch(err){if(optional&&err.code==='ENOENT')return null;throw err}
  check(st.isFile()&&st.nlink===1&&st.uid===process.getuid()&&!(st.mode&0o022)&&realpathSync(file)===file)
  const db=new DatabaseSync(file,{readOnly:true,allowExtension:false})
  try{
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=250; BEGIN')
    return run(db)
  }finally{db.close()}
}

export function withDshStore(project,run){
  return read(filesFor(project).sessions,run)
}

export function readDshMetadata({project,serverDigest,workspace,sessionId,parentSessionId=null},{journal=true}={}){
  check(typeof process.getuid==='function')
  const files=filesFor(project)
  const sidOf=id=>sessionBotId({runtime:'dsh',workspace,sessionId:id})
  const sid=sidOf(sessionId)
  const rows=read(files.index,db=>db.prepare(
    "SELECT sid,nativeId id,address,registration FROM bots WHERE runtime='dsh' AND workspace=? AND (registration='bound' OR nativeId=?) LIMIT 4097"
  ).all(workspace,sessionId))
  check(rows.length<=4096)
  const mine=rows.filter(r=>r.sid===sid||r.id===sessionId)
  check(!mine.length||mine.length===1&&mine[0].sid===sid&&mine[0].id===sessionId)
  const shared=new Map()
  if(mine[0]?.registration==='bound'){
    const serverId=read(files.relay,db=>db.prepare("SELECT value FROM settings WHERE key='id'").get()?.value)
    check(serverId&&createHash('sha256').update(serverId).digest('hex')===serverDigest)
    try{
      const peers=discoverParticipants(files.participation,{runtime:'dsh',workspace,sessionId,
        serverId,address:mine[0].address})
      for(const peer of peers)shared.set(peer.sid,{serverId,peerRef:peer.peerRef})
    }catch{ /* No new discovery if the journal is unavailable */ }
  }
  const confirmed=read(files.sessions,db=>{
    const stmt=db.prepare(`SELECT json_extract(header,'$.id') id,json_extract(header,'$.cwd') cwd,
      json_extract(header,'$.parentSession') parent,json_extract(header,'$.origin') origin
      FROM sessions WHERE session_id=? AND json_valid(header)`)
    const matches=(row,id)=>row&&(!row.id||row.id===id)&&row.cwd===workspace&&
      (row.origin==='subagent')===!!row.parent
    const header=stmt.get(sessionId)
    if(!header){
      // A just-created native session can exist before persistence. Never
      // downgrade an existing signed registration when its header is gone.
      check(!mine.length||mine[0].registration!=='bound')
      return null
    }
    check(matches(header,sessionId)&&(header.parent??null)===parentSessionId)
    const verified=[]
    for(const row of rows){
      if(row.registration!=='bound')continue
      const other=row.id===sessionId?header:stmt.get(row.id)
      if(!matches(other,row.id)||sidOf(row.id)!==row.sid)continue
      verified.push({id:row.id,address:row.address,parent:other.parent??null})
    }
    // The host only needs this native family to check a DSH Team. Unrelated
    // sign-ins and departures in the same workspace must not revoke self.
    const family=nativeFamily(verified,sessionId,parentSessionId)
    for(const row of verified){
      const known=shared.get(sidOf(row.id))
      if(known&&!family.includes(row)&&signedBotId(known.serverId,row.address)===known.peerRef)family.push(row)
    }
    // Older session stores may have a native parent but no verifiable birth.
    const hasEvidence=db.prepare(`SELECT count(*) n FROM sqlite_schema WHERE type='table'
      AND name IN ('events','tool_calls','tool_results')`).get().n===3
    if(hasEvidence){
      for(const m of family)if(m.parent&&family.some(p=>p.id===m.parent)){
        try{
          const proof=dshCreation(db,{workspace,sessionId:m.id,parentSessionId:m.parent})
          if(proof)m.proof=proof
        }catch(error){
          // Missing legacy evidence never creates a birth. A contradiction
          // about the caller must be rejected; omit unrelated branch proofs.
          if(m.id===sessionId&&error.message==='DSH_CREATION_CONFLICT')throw error
          if(error.code!=='ERR_SQLITE_ERROR'&&error.message!=='DSH_CREATION_CONFLICT')throw error
        }
      }
    }
    return family
  })
  const {serverId,members}=read(files.relay,db=>{
    const serverId=db.prepare("SELECT value FROM settings WHERE key='id'").get()?.value
    check(serverId&&createHash('sha256').update(serverId).digest('hex')===serverDigest)
    const signed=db.prepare(`SELECT 1 FROM nodes WHERE id=? AND kind='bot'
      AND json_extract(profile,'$.env')='local'
      AND json_extract(profile,'$.runtime') IN ('DSH','DSH AgentLoop','dsh')`)
    const members=(confirmed??[]).filter(row=>signed.get(row.address))
    check(new Set(members.map(r=>r.address)).size===members.length)
    return {serverId,members}
  })
  const self=members.find(r=>r.id===sessionId)
  check(!!self===(mine[0]?.registration==='bound'))
  const profile=!self?null:read(files.roles,db=>{
    check(db.prepare('PRAGMA application_id').get().application_id===0x504e5342)
    const assignment=db.prepare(`SELECT role,revision FROM bots WHERE sid=? AND peerRef=? AND workspace=? AND
      sessionId=? AND runtime='dsh' AND machineId='local' AND agentNamespace='' AND role IS NOT NULL`)
    let mine=null
    for(const member of members){
      const found=assignment.get(sidOf(member.id),signedBotId(serverId,member.address),workspace,member.id)
      if(!found)continue
      member.roleRevision=found.revision
      if(member.id===sessionId)mine=found
    }
    return mine
  },true)
  const validIds=new Set(members.map(m=>m.id))
  for(const m of members)if(m.proof&&!validIds.has(m.parent))delete m.proof
  let participation=null
  if(self&&journal){
    try{participation=readParticipation(files.participation,{runtime:'dsh',workspace,sessionId,serverId,members})}
    catch{ /* query-only index might be unavailable; never promote stale data */ }
  }
  return {sid,serverId,profile,members,pending:!confirmed,...(participation?{participation}:{})}
}

export function nativeFamily(rows,subject,parent){
  const byId=new Map(rows.map(row=>[row.id,row]))
  const children=new Map()
  for(const row of rows){
    if(!row.parent)continue
    if(!children.has(row.parent))children.set(row.parent,[])
    children.get(row.parent).push(row.id)
  }
  const seen=new Set(),stack=[subject]
  if(parent)stack.push(parent)
  while(stack.length){
    const id=stack.pop()
    if(seen.has(id))continue
    seen.add(id)
    const owner=byId.get(id)?.parent
    if(owner)stack.push(owner)
    stack.push(...(children.get(id)??[]))
  }
  return rows.filter(row=>seen.has(row.id))
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{
    check(process.permission && !['fs.write','child','worker','net'].some(n=>process.permission.has(n)))
    let input=''
    for await(const chunk of process.stdin.setEncoding('utf8')){input+=chunk;check(input.length<=16384)}
    process.stdout.write(JSON.stringify(readDshMetadata(JSON.parse(input))))
  }catch{process.exitCode=1}
}
