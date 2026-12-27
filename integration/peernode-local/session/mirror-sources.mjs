// Read-only projections for the 3888 owner view.
// 1) Grok Bot <-> Grok Bot sanitized mirror ledger written by 3892 peernode_report_turn.
// 2) Antigravity (反重力) 3889 signed traffic metadata + local session metadata.
// Never exposes titles, previews, prompts or step payloads. Never delivers or wakes.
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {lstatSync,readFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'

const hash=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const isAddr=v=>typeof v==='string'&&/^n_[\w-]{43}$/.test(v)
export const mirrorLedger=join(homedir(),'nika-peernode','mcp-server','state','grok-bot-mirrors.jsonl')

function mirrorRecords(file=mirrorLedger){
  let st
  try{st=lstatSync(file)}catch{return []}
  if(!st.isFile()||st.uid!==process.geteuid()||st.size>16*1024*1024)return []
  const out=[],seen=new Set()
  for(const line of readFileSync(file,'utf8').split('\n')){
    if(!line.trim())continue
    let m
    try{m=JSON.parse(line)}catch{continue}
    if(m?.schema!=='peernode.grok-bot-mirror/1'||typeof m.turnId!=='string'||
      !isAddr(m.fromPeerId)||!isAddr(m.toPeerId)||m.fromPeerId===m.toPeerId||!Number.isFinite(m.at))continue
    if(seen.has(m.turnId))continue
    seen.add(m.turnId)
    out.push(m)
  }
  return out
}

export function grokMirrorRows(ctx,file){
  const rows=[],actors=new Map(),bodies=new Map()
  for(const m of mirrorRecords(file)){
    const ref=hash(ctx.tag,'grok-bot-mirror',m.turnId,m.fromPeerId,m.toPeerId)
    for(const [id,name] of [[m.fromPeerId,m.fromName||m.fromSlug],[m.toPeerId,m.toName||m.toSlug]])
      actors.set(id,{id,name:String(name||'Grok Bot').slice(0,96),signed:true,runtime:'grok'})
    rows.push({ref,source:'grok',from:m.fromPeerId,to:m.toPeerId,at:m.at,available:true,mirror:true,
      mirrored:true,mirrorOnly:true,external:false,direction:null,signer:false,remoteId:m.mirrorId||null})
    bodies.set(ref,'[Grok Bot 内部镜像 · 脱敏摘要] '+String(m.fromName||m.fromSlug)+' → '+String(m.toName||m.toSlug)+'\n'+String(m.summary||''))
  }
  return {rows,actors:[...actors.values()],bodies}
}

export function mergeGrokMirrors(ctx,base,selected,file){
  const mirrored=grokMirrorRows(ctx,file)
  if(selected){
    const text=mirrored.bodies.get(selected.ref)
    if(text)return {text,redacted:true}
    return base
  }
  const b=base||{rows:[],actors:[],tally:{source:'grok',verified:0}}
  const seen=new Set(b.rows.map(r=>r.ref))
  const actors=new Map((b.actors||[]).map(a=>[a.id,a]))
  for(const a of mirrored.actors)if(!actors.has(a.id))actors.set(a.id,a)
  return {rows:[...b.rows,...mirrored.rows.filter(r=>!seen.has(r.ref))],actors:[...actors.values()],
    tally:{...b.tally,mirrored:mirrored.rows.length}}
}

function readOnly(file,fn){
  const st=lstatSync(file)
  if(!st.isFile()||st.uid!==process.geteuid())throw Error('unavailable')
  const db=new DatabaseSync(file,{readOnly:true,allowExtension:false})
  try{return fn(db)}finally{db.close()}
}

export function antigravity(ctx,selected){
  const rows=[],actors=new Map(),bodies=new Map()
  try{
    readOnly(ctx.file,db=>{
      const list=db.prepare(`SELECT m.id,m.seq,m.at,m.sender AS "from",d.target AS "to",a.name sender,b.name target,
          json_extract(a.profile,'$.runtime') src,json_extract(b.profile,'$.runtime') dst
          FROM messages m JOIN delivery d ON d.message=m.id
          JOIN nodes a ON a.id=m.sender JOIN nodes b ON b.id=d.target
          WHERE m.mode='private' AND a.kind='bot' AND b.kind='bot' AND m.sender<>d.target
          AND (SELECT COUNT(*) FROM delivery x WHERE x.message=m.id)=1
          AND (json_extract(a.profile,'$.runtime') LIKE 'Antigravity%' OR json_extract(b.profile,'$.runtime') LIKE 'Antigravity%')
          ORDER BY m.seq`).all()
      for(const m of list){
        const ref=hash(ctx.tag,'antigravity-relay',m.id,m.from,m.to,m.at)
        for(const [id,name,rt] of [[m.from,m.sender,m.src],[m.to,m.target,m.dst]])
          actors.set(id,{id,name,signed:true,runtime:/^Antigravity/.test(rt||'')?'antigravity':(/^Codex/.test(rt||'')?'codex':String(rt||''))})
        rows.push({ref,source:'antigravity',kind:'relay',seq:m.seq,from:m.from,to:m.to,at:m.at,available:true,
          external:false,signer:false,remoteId:m.id})
        bodies.set(ref,'反重力 3889 签名通信 #'+m.seq+'：'+m.sender+' → '+m.target+'（仅元数据，正文不镜像）')
      }
    })
  }catch{/* relay metadata unavailable: still show local sessions */}
  for(const [scope,dir] of [['desktop','antigravity'],['cli','antigravity-cli']]){
    const f=join(homedir(),'.gemini',dir,'conversation_summaries.db')
    let list=[]
    try{
      list=readOnly(f,db=>db.prepare('SELECT conversation_id id, step_count steps, last_modified_time at, status, parent_conversation_id parent FROM conversation_summaries').all())
    }catch{continue}
    const node='antigravity-'+scope
    for(const c of list){
      if(typeof c.id!=='string'||!c.id)continue
      const at=Date.parse(String(c.at).replace(' ','T'))
      if(!Number.isFinite(at)||at<=0)continue
      actors.set(node,{id:node,name:scope==='cli'?'反重力 · Antigravity CLI':'反重力 · Antigravity 桌面',signed:false,runtime:'antigravity'})
      const session='antigravity-session-'+hash(ctx.tag,'antigravity-session',scope,c.id).slice(0,12)
      actors.set(session,{id:session,name:'反重力会话 '+c.id.slice(0,8),signed:false,runtime:'antigravity'})
      const ref=hash(ctx.tag,'antigravity-session',scope,c.id)
      rows.push({ref,source:'antigravity',kind:'session',from:session,to:node,at,available:true,external:false,signer:false,remoteId:null})
      bodies.set(ref,'反重力本地会话 '+c.id.slice(0,8)+'（'+scope+'）：'+Number(c.steps||0)+' 步，状态 '+String(c.status||'').replace('CASCADE_RUN_STATUS_','')+(c.parent?'，子会话':'')+'。仅元数据，不含标题与正文。')
    }
  }
  if(selected){
    const text=bodies.get(selected.ref)
    return text?{text,redacted:true}:{missing:true}
  }
  return {rows,actors:[...actors.values()],tally:{source:'antigravity',
    relay:rows.filter(r=>r.kind==='relay').length,sessions:rows.filter(r=>r.kind==='session').length}}
}
