// Work-free identity surface. No signer, inbox, tool delegation or task memory.
import {check} from './store.mjs'
import {planBotTools} from './bot-tools.mjs'

export function selfDefinitions() {
  return [
    {name:'peernode_self',description:'核对自己的稳定身份、角色、创建者和独立验收履历。',
      inputSchema:{type:'object',properties:{},required:[],additionalProperties:false}},
    {name:'peernode_team',description:'仅查看本人已核实的原生团队、确认队籍及待确认邀请。',
      inputSchema:{type:'object',properties:{action:{type:'string',enum:['list']}},required:['action'],additionalProperties:false}},
  ]
}

const short = sid => sid ? sid.slice(0,12) : null
const label = s => typeof s === 'string' && /^[\p{L}\p{N} ._、·，（）()-]{1,96}$/u.test(s) ? s : null

// Never interpolate memory or user-provided text into a privileged instruction.
// Truncation only affects display. Queries and checks always use the complete sid.
export function renderSelfContext(snapshot) {
  const {sid,runtime,role,revision,bindingStatus,lineage:l,teams:t,reputation:r} = snapshot
  const facts = {runtime,sidPrefix:short(sid),bindingStatus,role:label(role),roleRevision:snapshot.roleRevision,viewRevision:revision,
    nativeParent:short(l.nativeParentSid),creator:short(l.creatorSid),origin:l.origin,
    creationSource:l.creationSource,parentStatus:l.parentStatus,
    directChildren:snapshot.projection==='pending'?null:l.children.length,childPrefixes:l.children.slice(0,6).map(short),
    createdChildren:snapshot.projection==='pending'?null:l.createdChildren.length,
    createdChildPrefixes:l.createdChildren.slice(0,6).map(short),
    projection:snapshot.projection,nativeTeams:!t.visible||['pending','unavailable'].includes(snapshot.projection)?null:t.native.length,
    confirmedTeams:t.localLoaded?t.local.length:null,pendingInvitations:t.localLoaded?t.pending:null,
    teamRoles:t.native.slice(0,6).map(e=>[e.source,e.role]),
    teams:t.visible?[...t.native.map(e=>[short(e.teamId),e.role,e.size]),
      ...t.local.map(e=>[e.teamId,e.role,e.size])].slice(0,10):null,rating:r.status,
    reviewed:r.evidence.map(e=>[e.source,e.passed,e.total]),grantsExecution:false}
  return 'PeerNode 本人只读快照。编号仅显示前12位。只陈述可核实的记录，未知保持 null。原生父级、登记人、队长与已证实创建者分别核对。数量仅限当前可见范围。本资料不授予执行权。\n'+JSON.stringify(facts)
}

export function createSelfTools({core,sid,current,available,registeredNames=[],participation}) {
  check(typeof current==='function' && typeof core?.resolveSelf==='function','缺少本人宿主',403)
  const initial=core.resolveSelf(current())
  check(sid===initial.sid,'本人身份不符',403)
  let closed=false
  function verify() {
    check(!closed,'本人查询已结束',403)
    const identity=core.resolveSelf(current())
    check(identity.sid===sid && identity.revision===initial.revision && identity.peerRef===initial.peerRef &&
      identity.roleRevision===initial.roleRevision,
      '本人会话、签名绑定或角色版本已改变',409)
    return identity
  }
  function definitions() {
    verify()
    const names=typeof registeredNames==='function'?registeredNames():registeredNames
    const {register}=planBotTools(names)
    return selfDefinitions().filter(d=>register.includes(d.name) && (!available||available(d.name)===true))
  }
  function read() {
    const identity=verify()
    const canReadTeam=definitions().some(d=>d.name==='peernode_team')
    const l=core.lineage(sid), t=canReadTeam ? core.teams(sid) : {native:[],local:[],offers:[]}
    const extra=identity.peerRef?participation?.():null
    if(extra)check(extra.subjectSid===sid&&extra.subjectPeer===identity.peerRef&&
      extra.sidPrefix===short(sid)&&extra.grantsExecution===false,'本人协作资料不匹配',409)
    const teams={native:t.native.map(({source,teamId,role,members,observed})=>({
      source,teamId,role,size:members.length,observed})),
      local:t.local.map(({teamId,lead,members})=>({teamId,lead,role:lead===sid?'lead':'member',size:members.length})),
      pending:t.offers.filter(e=>e.member===sid&&e.current&&e.status==='invited').length,
      visible:canReadTeam,localLoaded:canReadTeam&&identity.projection==='core',grantsExecution:false}
    if(extra&&canReadTeam){
      teams.localLoaded=true
      teams.local=extra.local
      teams.pending=extra.invitations.filter(i=>i.mine&&i.status==='invited').length
    }
    const lineage={origin:l.origin,nativeParentSid:l.nativeParentSid,
      creatorSid:l.origin==='verified-creation'?l.creatorSid:null,creationSource:l.creationSource,
      parentStatus:identity.pendingParent?'pending':core.get(sid).parentStatus,children:l.children,
      createdChildren:l.createdChildren??[]}
    if(extra){
      check(!extra.storedCreator||(!lineage.nativeParentSid||extra.storedCreator===lineage.nativeParentSid)&&
        (!lineage.creatorSid||extra.storedCreator===lineage.creatorSid),'创建者记录冲突',409)
      if(extra.storedCreator&&!lineage.creatorSid){
        lineage.creatorSid=extra.storedCreator;lineage.creationSource=extra.storedSource
        lineage.origin='verified-creation'
      }
      lineage.createdChildren=[...new Set([...lineage.createdChildren,...extra.createdChildren])]
    }
    const history=core.reputation(sid)
    const reputation=identity.projection==='core'?history:{
      ...history,reviewedLessons:null,coverage:identity.projection==='project-snapshot'?'project-only':'not-loaded',
      status:identity.projection==='project-snapshot'?history.status:'unknown',
    }
    if(extra&&identity.runtime==='dsh'){
      reputation.evidence=extra.evidence.filter(e=>e.source==='dsh')
      reputation.coverage='native-team-reviews'
      reputation.status=reputation.evidence.length?'reviewed':'unrated'
    }
    verify()
    return {...identity,lineage,teams,reputation,
      ...(extra&&canReadTeam?{tasks:extra.tasks}:{} )}
  }
  return Object.freeze({
    get names(){return definitions().map(d=>d.name)},
    get definitions(){return definitions()},
    prompt(){
      if(!definitions().some(d=>d.name==='peernode_self'))return ''
      return renderSelfContext(read())
    },
    async call(name,args={}) {
      check(definitions().some(d=>d.name===name),'本人查询工具未开放',403)
      check(args && Object.getPrototypeOf(args)===Object.prototype &&
        (name==='peernode_self'?Object.keys(args).length===0:
          Object.keys(args).length===1 && Object.hasOwn(args,'action') && args.action==='list'),
        '只允许无参数本人查询或团队 list',403)
      const snapshot=read()
      check(definitions().some(d=>d.name===name),'本人查询已撤回',403)
      return name==='peernode_team'?snapshot.teams:snapshot
    },
    dispose(){closed=true},
  })
}
