// Host API. The inventory includes non-executable rows. An explicit subset,
// rechecked by the host, is required to mount the signed mailbox.
import {createRoleMailbox,matchRolePeers,signedBotId} from '../session-bots/core.mjs'
import {createHash} from 'node:crypto'

const check=(ok,code)=>{if(!ok) throw Error(code)}
const uuid=v=>typeof v==='string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)
const validSid=v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v)
const label=v=>typeof v==='string' && v.length<=96 && /^[\p{L}\p{N}][\p{L}\p{N} ._、·，（）()-]*$/u.test(v)
const agentRuntimes=new Set(['codex','freehand','dsh','grok-bot'])
const grokRef=id=>createHash('sha256').update(JSON.stringify(['grok-bot/1',id])).digest('hex')

export const interfaces=Object.freeze({
  memory:{kind:'memory',role:'机器记忆',restricted:true,api:'memosea_memory.search_evidence'},
  recording:{kind:'memory',role:'生活录音',restricted:true,api:'memosea_memory.get_evidence_by_date',scene:'transcripts'}
})

// Do not turn generic, historical, inactive or data-only endpoints into
// implied task assignments. Keep the original relay address namespace.
export function directoryFor(live,core,{grokRoles=new Map()}={}) {
  const rows=new Map(), addresses=new Set()
  const put=(address,role,runtime,meta={})=>{
    const sid=meta.sid??signedBotId(live.serverId,address)
    check(!rows.has(sid) && !addresses.has(address) && live.nodes.has(address),'DUPLICATE_OR_UNKNOWN_NODE')
    addresses.add(address)
    const kind=meta.kind??'agent'
    check(kind!=='agent' || agentRuntimes.has(runtime),'INVALID_AGENT_RUNTIME')
    const restricted=!!meta.restricted || !label(role) || kind!=='agent' || meta.source==='history'
    rows.set(sid,Object.freeze({kind:'agent',...meta,sid,address,runtime,restricted,serverId:live.serverId,
      role:label(role)?role:'待指定角色'}))
  }
  for(const [sid,native] of live.native) {
    const bot=core.restore(sid)
    check(bot.peerRef===signedBotId(live.serverId,native.address),'SESSION_ADDRESS_CHANGED')
    const archived=native.archived===true || live.native.get(bot.parentSid)?.archived===true
    put(native.address,bot.task?bot.role:(native.role??native.task),bot.runtime,{
      sid,parentSid:bot.parentSid,machineId:bot.machineId,revision:bot.revision,state:bot.state,
      source:'session',archived,restricted:archived || !bot.task || bot.roleSource!=='assigned' || bot.parentStatus==='pending'
    })
  }
  for(const item of live.roles) {
    const memory=['dsh-role-memory','dsh-role-cognition'].includes(item.alias)
    put(item.peerId,item.role,item.platform,{source:'profile',restricted:true,
      kind:memory?'memory':'agent'})
  }
  // Preserve distinct, signed, historical individual addresses without
  // inventing a session ID, local context, parent or task authority.
  for(const item of live.addressOnly) {
    put(item.peerId,'待核对原生会话',item.platform,{source:'catalog',restricted:true})
  }
  for(const item of live.grok) {
    if(item.signerOnly) {
      put(item.peerId,'签名服务','signer',{kind:'service',source:'signer'})
      continue
    }
    const reviewed=grokRoles.get(signedBotId(live.serverId,item.peerId))
    const chosen=reviewed?.agentId===item.agentId && label(reviewed?.role)
    put(item.peerId,chosen?reviewed.role:'Grok Bot','grok-bot',{source:'roster',paused:item.paused,
      agentRef:grokRef(item.agentId),
      restricted:!chosen || item.paused===true || item.group==='wechat'})
  }
  // BN36 exposes a fixed test protocol, not the identity of a resumable
  // native Freehand session. Keep its runtime and placement as evidence.
  for(const item of live.historical) {
    const signer=item.runtime==='signer'
    put(item.peerId,signer?'隔离签名服务':'历史通信测试入口',signer?'signer':'historical-probe',{
      kind:'service',source:'history',environment:item.environment,executionRuntime:item.runtime,restricted:true})
  }
  for(const n of live.nodes.values()) {
    if(n.runtime==='MemoSea 本机采集器') put(n.id,'MemoSea 本机采集器','memosea',{kind:'memory',restricted:true})
  }
  return rows
}

// Resolve one reviewed identity inside its own host. This returns private
// routing metadata, never execution authority or evidence that a listener ran.
// Services, device identifiers, history and mere address matches cannot resolve.
export function resolveWakeTarget({live,core,participant}) {
  const {sid,address,serverId,role,revision}=participant
  check(serverId===live.serverId && participant.kind==='agent' &&
    participant.restricted===false && !participant.archived,'RESTRICTED_TARGET')
  if(participant.source==='session') {
    const row=live.native.get(sid)
    const target=core.resolveTarget({sid,address,serverId,revision})
    const parent=target.parentSid && live.native.get(target.parentSid)
    check(row && row.address===address && !row.archived && row.sessionId===target.context.sessionId &&
      target.role===role && row.runtime===target.context.runtime && row.workspace===target.context.workspace &&
      participant.machineId===target.host.machineId && participant.parentSid===target.parentSid &&
      (!target.parentSid || (parent && !parent.archived &&
        (!row.parentSessionId || parent.sessionId===row.parentSessionId))),'NATIVE_CONTEXT_CHANGED')
    return target
  }
  check(participant.source==='roster' && participant.runtime==='grok-bot' &&
    sid===signedBotId(serverId,address),'NO_NATIVE_TARGET')
  const targets=live.grok.filter(item=>item.peerId===address && item.group==='bot' &&
    !item.signerOnly && item.paused!==true && grokRef(item.agentId)===participant.agentRef)
  check(targets.length===1,'GROK_TARGET_CHANGED')
  // A persistent Grok agent ID does not identify a conversation or prove
  // that a dedicated inbound routine exists.
  return Object.freeze({sid,role,agentId:targets[0].agentId,context:null})
}

// Exactly the same contact intersection as the core mailbox, obtained from
// the verified local relay DB, with no signing or network access.
export function ownerContacts(live,rows) {
  const known=[...live.nodes.values()].filter(n=>n.known)
    .map(n=>({id:n.id,kind:'bot',runtime:n.runtime,online:!!n.leased}))
  return matchRolePeers([...rows.values()],known,live.ownerId)
}

// Export only a session card to a previously authorized transport. The
// caller supplies the canonical machine ID from the host, not a task body.
export function sessionCard(core,sid,serverId,address,hostId) {
  const r=core.restore(sid)
  core.resolveTarget({sid,serverId,address,revision:r.revision})
  check(agentRuntimes.has(r.runtime) && label(r.role),'UNBOUND_SESSION')
  const machineId=r.machineId==='local'?hostId:r.machineId
  check(typeof machineId==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(machineId) &&
    machineId!=='local' && (!hostId||hostId===machineId),'HOST_ID_REQUIRED')
  return Object.freeze({sid,address,serverId,runtime:r.runtime,machineId,parentSid:r.parentSid,
    role:r.role,state:r.state,revision:r.revision,observation:r.observation})
}

// The trusted contact binding is independent of the remote payload. Never
// accept a self-reported machine, identity, role or change of lineage.
export function remoteCard(trusted,card,prior) {
  const keys=['serverId','address','sid','runtime','parentSid']
  check(keys.every(k=>trusted[k]===card[k] && (!prior || prior[k]===card[k])) &&
    trusted.kind==='agent' && trusted.restricted===false && !trusted.paused && !trusted.archived &&
    trusted.source!=='history' && trusted.role===card.role && trusted.revision===card.revision &&
    agentRuntimes.has(card.runtime) && label(card.role) &&
    trusted.machineId===card.machineId && (!prior || prior.machineId===card.machineId) &&
    typeof card.machineId==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(card.machineId) && card.machineId!=='local' &&
    validSid(card.sid) && (card.parentSid===null || (validSid(card.parentSid)&&card.parentSid!==card.sid)),
    'UNVERIFIED_REMOTE_BINDING')
  signedBotId(card.serverId,card.address)
  check(['active','idle','created','closed'].includes(card.state) &&
    ['revision','observation'].every(k=>Number.isSafeInteger(card[k]) && card[k]>0 && (!prior||card[k]>=prior[k])) &&
    (!prior||card.revision!==prior.revision||card.role===prior.role) &&
    (!prior||card.observation!==prior.observation||card.state===prior.state),'STALE_REMOTE_STATE')
  return Object.freeze({...Object.fromEntries(keys.map(k=>[k,card[k]])),state:card.state,role:card.role,machineId:card.machineId,
    observation:card.observation,revision:card.revision,source:'remote',kind:'agent',restricted:false})
}

// Project only an authenticated daemon's reference. No textPreview, names,
// endpoints, raw messages or instructions are passed to receiveHint.
export function grokHint(event,recipient,sender) {
  check(!recipient.signerOnly && recipient.paused!==true && recipient.group==='bot' && event?.toBotId===recipient.agentId &&
    event.toPeerId===recipient.peerId && event.from===sender && event.from!==event.toPeerId &&
    event.mode==='private' && event.channel==='plaza' && uuid(event.messageId) &&
    Number.isSafeInteger(event.seq) && event.seq>0,'WRONG_GROK_EVENT')
  return Object.freeze({protocol:'peernode.wake/1',id:event.messageId,seq:event.seq})
}

export function validateParticipants(serverId,pins,current) {
  for(const p of pins) {
      const now=current(p.sid)
      check(now && Number.isSafeInteger(p.revision) && p.revision>0 && now.kind==='agent' && now.restricted===false && p.kind==='agent' &&
        agentRuntimes.has(p.runtime) && ['session','roster','remote'].includes(p.source) &&
        !now.archived && !p.archived &&
        p.restricted===false && !p.paused && !now.paused && p.serverId===serverId &&
        ['address','sid','role','runtime','revision','machineId','parentSid','source','serverId','agentRef']
          .every(k=>now[k]===p[k]),'STALE_PARTICIPANT')
    }
}

// The host supplies only already approved participants for this task.
// Re-resolve authoritative membership before and after every approval.
export function taskMailbox({serverId,client,desk,core,participants,current,authorize,readVisible}) {
  check(typeof current==='function' && typeof authorize==='function' && Array.isArray(participants),'HOST_REQUIRED')
  const pins=participants.map(p=>Object.freeze({...p}))
  const me=pins.find(p=>p.address===client?.id)
  function validate() {
    check(me && client.id===me.address && client.info?.serverId===serverId,'WRONG_CLIENT')
    validateParticipants(serverId,pins,current)
  }
  validate()
  const mailbox=createRoleMailbox({serverId,client,desk,core,bindings:pins,
    readVisible:typeof readVisible==='function'?async request=>{
      validate()
      const entry=await readVisible(request)
      validate()
      return entry
    }:undefined,
    authorize:async request=>{
      validate()
      const approved=await authorize(request)
      validate()
      return approved===true
    }})
  // The hook is only a hint. Recheck it against unacknowledged, dedicated
  // orders on the recipient's own relay before the separately approved read.
  async function receiveHint(hint) {
    validate()
    const v2=hint?.protocol==='peernode.wake/2'
    check(hint && (v2||hint.protocol==='peernode.wake/1') && uuid(hint.id) &&
      Number.isSafeInteger(hint.seq)&&hint.seq>0 && (!v2 || (uuid(hint.deliveryId)&&hint.deliveryId!==hint.id)) &&
      Object.keys(hint).sort().join(',')===(v2?'deliveryId,id,protocol,seq':'id,protocol,seq'),'BAD_WAKE_HINT')
    const {id,seq}=hint
    const page=await mailbox.pending({after:seq-1,limit:1})
    check(page.after===seq && page.candidates.length===1 && page.candidates[0].messageId===id,'NO_MATCHING_ORDER')
    validate()
    return mailbox.receive(id)
  }
  const checked=method=>input=>{validate();return mailbox[method](input)}
  // A delayed feed may arrive after revocation, even if the page is empty.
  const read=method=>async input=>{
    validate()
    const result=await mailbox[method](input)
    validate()
    return result
  }
  return Object.freeze({binding:mailbox.binding,flow:read('flow'),flowBody:read('flowBody'),
    discover:read('discover'),pending:read('pending'),receive:checked('receive'),
    dispatch:checked('dispatch'),forward:checked('forward'),receiveHint})
}
