// A host-owned, workspace-scoped store of consent and independent reviews.
// The task board still lives in DSH or the Codex project. No job runner here.
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {check} from './store.mjs'
import {exact,identifier} from './bot-context.mjs'
import {openSessionBots,sessionBotId,signedBotId,decideMembership} from './session-bots.mjs'

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const short=s=>s?.slice(0,12)??null
const keyOf=(sid,peer)=>hash(['participant/1',sid,peer])
const publicTeam=(lead,team)=>'pn.'+hash(['consent-team/1',lead,team]).slice(0,24)
const ref=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const noGrant={grantsExecution:false,grantsChannel:false}
export function cooperationSpec({review=false}={}){
  return {name:'peernode_cooperate',description:'先 list 查看本人、候选、邀请和队籍。不同会话可自愿用 available 加同一任务 teamId 互相发现一小时，hide 停止发现。用完整 memberRef 邀请，同意或离队用 invitationId。接任务仍用原生任务板。'+
    (review?'原生负责人看过工作成果后，才能对独立队员完成的任务按原版本 review。':''),
    inputSchema:{type:'object',additionalProperties:false,required:['action'],properties:{
      action:{type:'string',enum:['list','invite','accept','decline','withdraw','leave','available','hide',...(review?['review']:[])]},
      teamId:{type:'string'},requestId:{type:'string'},memberRef:{type:'string'},
      memberRefs:{type:'array',items:{type:'string'},uniqueItems:true,minItems:1,maxItems:63},
      invitationId:{type:'string'},
      ...(review?{taskId:{type:'string'},revision:{type:'integer',minimum:1},passed:{type:'boolean'}}:{}),
    }}}
}

// Only the host constructs this roster from authorized, verified native rows.
// A roster is a discovery boundary, never a declaration of membership.
function scope({workspace,runtime,sessionId,serverId,members,agentNamespace}){
  check(['codex','dsh'].includes(runtime)&&Array.isArray(members)&&members.length<=4096,'无可核实成员')
  const sidOf=id=>sessionBotId({workspace,runtime,sessionId:id},{agentNamespace})
  const me=sidOf(sessionId),index=new Map(),refs=new Map()
  for(const m of members){
    const sid=sidOf(m.id),peer=signedBotId(serverId,m.address),key=keyOf(sid,peer)
    check(!index.has(sid)&&!refs.has(key),'成员重复',409)
    const data={...m,sid,peer,key}
    index.set(sid,data)
    refs.set(key,data)
  }
  check(new Set([...index.values()].map(m=>m.peer)).size===index.size&&index.has(me),'本人不在已核实名册',409)
  return {me,sidOf,index,refs}
}

function synchronize(core,context,{index,sidOf}){
  const {runtime,workspace,serverId}=context
  for(const m of index.values()){
    const saved=core.get(m.sid)
    const parentSid=m.parent?sidOf(m.parent):null
    check(!saved||saved.parentSid===parentSid||!saved.parentSid,'已登记的直接父级改变',409)
    if(!saved||saved.parentSid!==parentSid)core.record({runtime,workspace,sessionId:m.id,
      ...(m.parent?{parentSessionId:m.parent}:{}),event:'created'})
    if(!saved?.addressRecorded)core.observeAddress(m.sid,{serverId,address:m.address})
    check(core.restore(m.sid).peerRef===m.peer,'成员绑定变化',409)
    if(core.membershipPin(m.sid)!==(m.roleRevision??0))
      core.observeMembershipPin(m.sid,m.roleRevision??0)
  }
  for(const m of index.values()){
    if(!m.proof||!m.parent||!index.has(sidOf(m.parent)))continue
    const previous=core.lineage(m.sid)
    if(runtime==='codex'&&previous.creationSource==='codex.spawn'){
      // Resuming a Codex thread may refresh its indexed creation time.
      // Keep the first receipt. Both peer references and the immutable
      // parent edge have already been checked above and by lineage().
      check(previous.creatorSid===sidOf(m.parent)&&m.proof.source==='codex.spawn'&&
        m.proof.runtime===runtime&&m.proof.workspace===workspace&&m.proof.sessionId===m.id&&
        m.proof.parentSessionId===m.parent&&ref(m.proof.evidenceRef)&&
        Number.isSafeInteger(m.proof.created)&&m.proof.created>0,'原生创建者已改变',409)
      continue
    }
    core.observeNativeCreation(m.sid,m.proof)
  }
}

function describe(core,{me,index},includeRoster=false){
  const origin=core.lineage(me),contacts=core.teams(me)
  const matches=sid=>index.has(sid)&&core.get(sid)?.addressRecorded&&core.restore(sid).peerRef===index.get(sid).peer&&
    core.membershipPin(sid)===(index.get(sid).roleRevision??0)
  const eligible=ids=>ids.every(matches)
  const local=contacts.local.filter(t=>eligible(t.members)).map(t=>({teamId:publicTeam(t.lead,t.teamId),
    lead:short(t.lead),role:t.lead===me?'lead':'member',size:t.members.length,members:t.members.map(short)}))
  const invitations=contacts.offers.filter(i=>i.current&&eligible(i.memberSids)&&
    ['invited','joined'].includes(i.status)).map(i=>({invitationId:i.id,teamId:publicTeam(i.lead,i.teamId),
      status:i.status,from:short(i.lead),to:short(i.member),mine:i.member===me,roster:i.memberSids.map(short)}))
  const tasks=(core.get(me).runtime==='dsh'?core.nativeTasksFor(me):[]).map(t=>({taskId:t.taskId,board:short(t.boardSid),owner:short(t.ownerSid),
    status:t.status,revision:t.revision,claimed:t.claimed,canReview:t.canReview,reviewed:t.reviewed,passed:t.passed}))
  const out={sidPrefix:short(me),local,invitations,tasks,availableUntil:core.availablePeers(me).until,storedCreator:origin.creatorSid,
    storedSource:origin.creationSource,createdChildren:origin.createdChildren,
    evidence:core.reputation(me).evidence,...noGrant}
  if(includeRoster)out.candidates=[...index.values()].filter(p=>p.sid!==me).map(p=>({
    memberRef:p.key,sidPrefix:short(p.sid),relation:p.sid===origin.creatorSid?'creator':
      origin.createdChildren.includes(p.sid)?'created':'participant'}))
  return out
}

// Return internal candidate pins, not contact details. Hosts intersect
// these pins with *current* verified native bindings before disclosure.
export function discoverParticipants(file,{runtime,workspace,sessionId,serverId,address,agentNamespace}){
  if(!existsSync(file))return []
  const sid=sessionBotId({workspace,runtime,sessionId},{agentNamespace})
  const core=openSessionBots({file,agentNamespace,readOnly:true})
  try{
    if(!core.get(sid))return []
    check(core.restore(sid).peerRef===signedBotId(serverId,address),'本人绑定已变化',409)
    const pins=new Map(core.availablePeers(sid).peers.map(p=>[p.sid,p.peerRef]))
    // Consent survives the end of discovery, including an outstanding
    // invitation that a member must still be able to decline or withdraw.
    for(const i of core.teams(sid).offers){
      if(!i.current||!['invited','joined'].includes(i.status))continue
      for(const candidate of i.memberSids){
        if(candidate===sid)continue
        const p=core.restore(candidate)
        if(p.runtime===runtime&&p.workspace===workspace)pins.set(candidate,p.peerRef)
      }
    }
    return [...pins].map(([sid,peerRef])=>({sid,peerRef}))
  }finally{core.close()}
}

// Local read paths do not create or migrate an index.
export function readParticipation(file,context){
  const roster=scope(context)
  if(!existsSync(file))return null
  const core=openSessionBots({file,agentNamespace:context.agentNamespace,readOnly:true})
  try {
    if(!core.get(roster.me))return null
    check(core.restore(roster.me).peerRef===roster.index.get(roster.me).peer,'本人绑定已变化',409)
    return {...describe(core,roster),subjectSid:roster.me,subjectPeer:roster.index.get(roster.me).peer}
  }finally{core.close()}
}

// All callbacks and the source context belong to the verified host. The only
// model input to call() is the tool's argument object. No ambient defaults.
export function openParticipation({file,context,validate,authorize,teamFor,taskFor,verifyTask,readOnly=false}){
  check(typeof validate==='function'&&validate()===true,'缺少活动调用者',403)
  const local=structuredClone(context)
  const roster=scope(local)
  const {me,index,refs,sidOf}=roster
  const saved=readOnly&&file!==':memory:'&&existsSync(file)
    ?openSessionBots({file,agentNamespace:local.agentNamespace,readOnly:true}):null
  const core=openSessionBots({file:readOnly?':memory:':file,agentNamespace:local.agentNamespace})
  let closed=false
  const current=()=>check(!closed&&validate()===true,'参与者已失效',403)
  const allow=(action,ids)=>{
    current()
    check(ids.every(s=>index.has(s))&&typeof authorize==='function'&&
      authorize({sid:me,action,memberSids:[...ids]})===true,'操作未获授权',403)
    current()
    return true
  }
  try{
    synchronize(core,local,roster)
    if(saved?.get(me))check(saved.restore(me).peerRef===index.get(me).peer,'签名引用改变',409)
    current()
  }catch(e){core.close();saved?.close();throw e}
  const result=info=>{current();return {...info,...noGrant}}
  const participant=key=>{check(ref(key)&&refs.has(key),'没有可核实的目标',403);return refs.get(key).sid}
  const list=()=>{
    const live=describe(core,roster,true)
    const prior=saved?.get(me)?describe(saved,roster):null
    const {storedCreator,storedSource,createdChildren,...info}=live
    check(!prior?.storedCreator||(!storedCreator||storedCreator===prior.storedCreator)&&
      (!core.get(me).parentSid||core.get(me).parentSid===prior.storedCreator),'已登记的创建者不一致',409)
    const merged=[...new Set([...createdChildren,...(prior?.createdChildren??[])])]
    return result({...info,...(prior?{local:prior.local,invitations:prior.invitations,availableUntil:prior.availableUntil,
      evidence:prior.evidence,tasks:prior.tasks}:{}),
      creator:short(storedCreator??prior?.storedCreator),creationSource:storedSource??prior?.storedSource??null,
      createdChildren:merged.map(short)})
  }
  function call(args){
    current()
    check(args&&Object.getPrototypeOf(args)===Object.prototype,'需要参数对象')
    const {action}=args
    if(action==='list'){exact(args,['action']);return list()}
    check(!readOnly,'当前是只读会话',403)
    if(action==='available'||action==='hide'){
      exact(args,action==='available'?['action','teamId']:['action'])
      if(action==='available')check(identifier(args.teamId)&&args.teamId.length<=48&&
        !/^(?:n_|sk-|ghp_)/i.test(args.teamId),'需要共同认可的公开任务编号')
      allow(action,[me])
      const topic=action==='available'?hash(['scope/1',local.serverId,local.runtime,local.workspace,args.teamId]):null
      const until=core.announceAvailability(me,topic)
      return result({status:until?'available':'hidden',availableUntil:until})
    }
    if(action==='review'){
      exact(args,['action','taskId','revision','passed'])
      check(local.runtime==='dsh'&&typeof taskFor==='function'&&typeof verifyTask==='function'&&
        typeof args.passed==='boolean','原生验收不可用',403)
      const task=taskFor(args.taskId)
      check(task?.id===args.taskId&&task.status==='completed'&&task.revision===args.revision&&
        task.rootId===local.sessionId&&task.ownerId&&task.ownerId!==local.sessionId,'当前任务未通过核验',409)
      const worker=sidOf(task.ownerId)
      const step=core.nativeTaskFor(me,{boardSid:me,taskId:args.taskId,revision:args.revision})
      check(step?.ownerSid===worker&&(step.canReview||step.reviewed),'无法核实领取与完成',409)
      allow(action,[me,worker])
      const evidenceRef=hash(['native-team-review/1',me,worker,step.taskId,step.revision,step.at])
      const reviewed=core.reviewNativeTask(me,{boardSid:me,taskId:step.taskId,revision:step.revision,
        passed:args.passed,evidenceRef},state=>{
          current()
          return state.ownerSid===worker&&verifyTask({workspace:local.workspace,rootSessionId:local.sessionId,
            ownerSessionId:task.ownerId,taskId:state.taskId,revision:state.revision,at:state.at})===true
        })
      return result({taskId:step.taskId,revision:step.revision,worker:short(worker),passed:reviewed.passed,duplicate:reviewed.duplicate})
    }
    let request
    if(action==='invite'){
      exact(args,['action','memberRef','memberRefs','teamId','requestId'])
      check(identifier(args.teamId)&&args.teamId.length<=48&&!/^(?:n_|sk-|ghp_)/i.test(args.teamId)&&
        identifier(args.requestId),'需要稳定的团队及邀请编号')
      const memberSid=participant(args.memberRef)
      check(!args.memberRefs||Array.isArray(args.memberRefs),'成员范围无效')
      const ids=[me,...(args.memberRefs??[args.memberRef]).map(participant)]
      check(ids.length>=2&&ids.length<=64&&new Set(ids).size===ids.length&&ids.includes(memberSid),'成员清单无效')
      const native=teamFor?.()
      if(native?.some(t=>t.source===local.runtime&&ids.every(id=>t.members.some(m=>m.sid===id)))){
        allow(action,ids)
        return result({status:'existing',source:local.runtime,created:false})
      }
      request={action,teamId:args.teamId,requestId:args.requestId,memberSid,memberSids:ids}
    }else{
      exact(args,['action','invitationId'])
      check(['accept','decline','withdraw','leave'].includes(action)&&ref(args.invitationId),'无效的队籍操作')
      request={action,invitationId:args.invitationId}
    }
    const change=decideMembership({core,sid:me,input:request,authorize:({members})=>allow(action,members)})
    return result({...change,confirmed:describe(core,roster).local})
  }
  // Observer receipts never cross the model argument boundary.
  function observe(event){
    current()
    check(!readOnly,'当前是只读会话',403)
    check(local.runtime==='dsh'&&local.workspace===event.workspace&&event.actorSessionId===local.sessionId,'错误的任务观察者')
    const boardSid=sidOf(event.rootSessionId),ownerSid=event.ownerSessionId?sidOf(event.ownerSessionId):null
    allow('observe-task',[me,boardSid,...(ownerSid?[ownerSid]:[])])
    const {taskId,previousRevision,revision,action,status,at}=event
    return result(core.observeNativeTask({boardSid,actorSid:me,ownerSid,taskId,previousRevision,revision,action,status,at}))
  }
  return Object.freeze({call,observe,close(){if(!closed){closed=true;core.close();saved?.close()}}})
}
