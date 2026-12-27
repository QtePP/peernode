// Host-only evidence. Only typed spawn metadata may leave this adapter. No
// chat messages, member labels, tool text or prompt fields are exported.
import {createHash} from 'node:crypto'
import {isAbsolute,normalize} from 'node:path'
import {zstdDecompressSync} from 'node:zlib'

const check=ok=>{if(!ok) throw Error('DSH_CREATION_CONFLICT')}
const id=value=>typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(value)
const integer=value=>Number.isSafeInteger(value)&&value>=0
const unique=rows=>{check(rows.length<=1);return rows[0]}

// A compressed call still has an independently indexed call/result pair.
// Project only the same fields checked for a plain call. No fallback to
// proximity, nicknames, incomplete data or a less restrictive proof.
const installed=new WeakSet()
function installMetadataReader(db){
  if(installed.has(db))return
  db.function('pn_spawn_fields_v1',{directOnly:true,deterministic:true},bytes=>{
    let plain
    try{
      if(!(bytes instanceof Uint8Array)||bytes.byteLength>1024*1024)return null
      plain=zstdDecompressSync(bytes,{maxOutputLength:1024*1024})
      const {name,callId,turn,step,arguments:request}=JSON.parse(plain)
      if(!['subagent','subagent_fork'].includes(name)||typeof request!=='string')return null
      const args=JSON.parse(request)
      if(typeof args?.description!=='string'||args.description.length>2048||
         (args.name!=null&&(typeof args.name!=='string'||args.name.length>32)))return null
      return JSON.stringify({name,callId,turn,step,arguments:JSON.stringify({description:args.description,name:args.name})})
    }catch{return null}finally{plain?.fill(0)}
  })
  installed.add(db)
}

function header(db,workspace,sessionId) {
  const row=unique(db.prepare(`SELECT head_segment_id seg,inherited_count inherited,
      json_extract(header,'$.id') id,json_extract(header,'$.cwd') cwd,
      json_extract(header,'$.origin') origin,json_extract(header,'$.parentSession') parent,
      json_extract(header,'$.createdAt') created,json_extract(header,'$.delegationDepth') depth
    FROM sessions WHERE session_id=? AND json_valid(header) LIMIT 2`).all(sessionId))
  if (!row || !row.id || !row.cwd || row.created==null || row.seg==null) return null
  check(row.id===sessionId && row.cwd===workspace && integer(row.created) && row.created>0 &&
    integer(row.inherited) && (row.origin==='subagent')===(row.parent!=null) &&
    (row.parent==null || (id(row.parent)&&row.parent!==sessionId)))
  return row
}

// DSH 0.3 catalog v3 records the exact local child id + creation timestamp
// in the parent. Reject duplicate declarations and exclude inherited events.
function creation(db,workspace,sessionId,parentSessionId) {
  const child=header(db,workspace,sessionId)
  if(!child)return null
  check(child.parent===parentSessionId)
  if(!parentSessionId)return null
  const parent=header(db,workspace,parentSessionId)
  if(!parent)return null
  check(parent.parent!==sessionId && parent.seg!==child.seg && parent.created<=child.created)
  if(child.depth!=null && parent.depth!=null)
    check(integer(child.depth) && integer(parent.depth) && child.depth===parent.depth+1)

  const desc=unique(db.prepare(`SELECT seq,time,codec,
      CASE WHEN codec=0 AND json_valid(data) THEN json_extract(data,'$.version') END version,
      CASE WHEN codec=0 AND json_valid(data) THEN json_extract(data,'$.mode') END mode,
      CASE WHEN codec=0 AND json_valid(data) THEN json_extract(data,'$.provider') END provider
    FROM events WHERE segment_id=? AND seq>=? AND type='subagent/descriptor' LIMIT 2`)
    .all(child.seg,child.inherited))
  if(!desc || desc.codec!==0 || desc.version!==3 || desc.mode!=='continuable')return null
  const expected=desc.provider==='spawn'?'subagent':desc.provider==='fork'?'subagent_fork':null
  if(!expected)return null

  const cat=unique(db.prepare(`SELECT c.seq,c.time,
      json_extract(c.data,'$.version') version,json_extract(c.data,'$.mode') mode,
      json_extract(c.data,'$.childCreatedAt') created,
      json_type(c.data,'$.name')='text' AND length(json_extract(c.data,'$.name')) BETWEEN 1 AND 32
        AND json_extract(c.data,'$.name') GLOB '[a-z]*' AND json_extract(c.data,'$.name') NOT GLOB '*[^a-z0-9-]*'
        AND json_extract(c.data,'$.name')!='lead' named,
      json_type(d.data,'$.label')='text' AND length(trim(json_extract(d.data,'$.label')))>0 labelled,
      json_extract(d.data,'$.label')=json_extract(c.data,'$.label') sameLabel
    FROM events c JOIN events d ON d.segment_id=? AND d.seq=? AND d.type='subagent/descriptor'
    WHERE c.segment_id=? AND c.seq>=? AND c.type='subagent/catalog' AND c.codec=0
      AND json_valid(c.data) AND json_extract(c.data,'$.childId')=? LIMIT 2`)
    .all(child.seg,desc.seq,parent.seg,parent.inherited,sessionId))
  if(!cat || cat.version!==3 || !cat.named || !cat.labelled || cat.sameLabel==null)return null
  check(cat.mode===desc.mode && cat.created===child.created && cat.sameLabel===1 &&
    integer(desc.time) && integer(cat.time) && child.created<=desc.time && desc.time<=cat.time)

  // A concurrent invocation may create another child. Match on the DSH
  // activation metadata inside the call interval, not the nearest timestamp.
  installMetadataReader(db)
  const call=unique(db.prepare(`
    WITH candidate AS MATERIALIZED (
      SELECT e.segment_id,e.seq,e.time,
        CASE e.codec WHEN 0 THEN e.data WHEN 1 THEN pn_spawn_fields_v1(e.data) END data
      FROM events e JOIN tool_calls tc ON tc.segment_id=e.segment_id AND tc.seq=e.seq
      JOIN tool_results tr ON tr.segment_id=tc.segment_id AND tr.call_seq=tc.seq
      WHERE e.segment_id=? AND e.type='tool/call' AND e.seq>=? AND e.seq<? AND tr.seq>?
        AND tc.tool IN ('subagent','subagent_fork')
    )
    SELECT c.seq,c.time,c.tool,c.turn,c.step,r.seq resultSeq,r.time ended,
      c.time=a.time AND r.time=b.time AND c.tool=json_extract(a.data,'$.name') indexMatches,
      c.turn=json_extract(a.data,'$.turn') AND c.turn=json_extract(b.data,'$.turn')
        AND c.step=json_extract(a.data,'$.step') AND c.step=json_extract(b.data,'$.step') sameStep,
      json_extract(a.data,'$.callId') callId,
      json_type(a.data,'$.callId')='text' AND length(json_extract(a.data,'$.callId'))>0 AND
        json_extract(a.data,'$.callId')=json_extract(b.data,'$.message.toolCallId') paired,
      r.is_error=0 AND json_extract(b.data,'$.message.isError')=0 success,
      json_extract(b.data,'$.meta.kind')='activation' activated,
      CASE WHEN json_valid(json_extract(a.data,'$.arguments')) THEN
        json_extract(json_extract(a.data,'$.arguments'),'$.description')=json_extract(k.data,'$.label')
        AND (json_extract(json_extract(a.data,'$.arguments'),'$.name') IS NULL OR
          json_extract(json_extract(a.data,'$.arguments'),'$.name')=json_extract(k.data,'$.name'))
      END matchesSpec
    FROM tool_calls c JOIN tool_results r ON r.segment_id=c.segment_id AND r.call_seq=c.seq
    JOIN candidate a ON a.segment_id=c.segment_id AND a.seq=c.seq
    JOIN events b ON b.segment_id=r.segment_id AND b.seq=r.seq AND b.type='tool/result'
    JOIN events k ON k.segment_id=c.segment_id AND k.seq=? AND k.type='subagent/catalog'
    WHERE c.segment_id=? AND c.seq>=? AND c.seq<k.seq AND k.seq<r.seq
      AND c.tool IN ('subagent','subagent_fork')
      AND b.codec=0 AND json_valid(a.data) AND json_valid(b.data)
      AND json_type(b.data,'$.meta.name')='text'
      AND CASE WHEN ?=0 THEN json_extract(b.data,'$.meta.name')=json_extract(k.data,'$.name')
        ELSE substr(json_extract(b.data,'$.meta.name'),-1-length(json_extract(k.data,'$.name')))
             ='/'||json_extract(k.data,'$.name')
          AND length(json_extract(b.data,'$.meta.name'))-length(replace(json_extract(b.data,'$.meta.name'),'/',''))=?
          AND json_extract(b.data,'$.meta.name') GLOB '[a-z]*/[a-z]*'
          AND instr(json_extract(b.data,'$.meta.name'),'//')=0 END LIMIT 2`)
    .all(parent.seg,parent.inherited,cat.seq,cat.seq,cat.seq,parent.seg,parent.inherited,parent.depth??0,parent.depth??0))
  if(!call)return null
  const checks=[call.indexMatches,call.sameStep,call.paired,call.success,call.activated,call.matchesSpec]
  if(checks.some(x=>x==null))return null
  check(checks.every(x=>x===1) && call.tool===expected && integer(call.time) && integer(call.ended) &&
    integer(call.turn) && integer(call.step) && parent.created<=call.time &&
    call.time<=child.created && cat.time<=call.ended)

  const evidenceRef=createHash('sha256').update(JSON.stringify([
    'peernode.dsh-creation/1',workspace,parentSessionId,parent.created,sessionId,child.created,
    desc.provider,desc.seq,desc.time,cat.seq,cat.time,call.turn,call.step,call.callId,call.seq,call.time,
    call.resultSeq,call.ended,
  ])).digest('hex')
  return {runtime:'dsh',workspace,sessionId,parentSessionId,created:child.created,
    evidenceRef,source:'dsh.subagent'}
}

export function dshCreation(db,{workspace,sessionId,parentSessionId=null}) {
  check(typeof workspace==='string'&&isAbsolute(workspace)&&normalize(workspace)===workspace&&
    id(sessionId)&&(parentSessionId===null||id(parentSessionId)))
  if(db.isTransaction)return creation(db,workspace,sessionId,parentSessionId)
  db.exec('BEGIN')
  try{return creation(db,workspace,sessionId,parentSessionId)}
  finally{db.exec('ROLLBACK')}
}
