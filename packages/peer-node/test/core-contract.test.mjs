// Pure contract regressions. Dummy public identifiers have no credentials.
// No signer, network, agent callback, group, or delivery is used.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openSessionBots, createBotTools, planBotTools, signedBotId, classifyPeerMessage,
  prepareRoleOrder, parseRoleOrder, verifyRoleResult, createRoleMailbox } from 'peer-node/session-bots'

const serverId = 'unit-registry'
const alias = n => 'n_' + String(n).padStart(43, '0')
const mid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0')

function actors(t) {
  const core = openSessionBots()
  t.after(() => core.close())
  function add(index, creator) {
    const source = { runtime:'dsh', workspace:'/project', sessionId:'s'+index }
    const row = core.record({ ...source, event:'created', task:'检查交接', role:'复核员', parentSid:creator?.sid })
    const address = alias(index)
    core.observeAddress(row.sid, { serverId, address, issuerAddress:alias(99) })
    const binding = { sid:row.sid, address, serverId, runtime:row.runtime, role:row.role,
      revision:row.revision, restricted:false, source:'session', kind:'agent' }
    return { source, binding, tools:extra=>createBotTools({core,...binding,
      authorize:r=>r.action==='peernode_team', ...extra}) }
  }
  const a = add(1), b = add(2, a.binding), c = add(3)
  return { core,a,b,c }
}

const team = (owner,input) => owner.tools().call('peernode_team',input)
const invite = (actor,other,id,memberSids) => team(actor,{action:'invite',teamId:'triage',
  memberSid:other.binding.sid,requestId:id,...(memberSids?{memberSids}:{})})
const decide = (actor,offer,action='accept') => team(actor,{action,invitationId:offer.id})
const letter = (from,to,seq,flags={}) => ({
  id:mid(seq),seq,at:1000+seq,mode:'private',from:from.address,to:[to.address],channel:'plaza',
  hops:[{target:to.address,ackedAt:1001+seq}],...flags,
})

test('existing identity is read-only, unique and scoped to an exact native handle and relay', t=>{
  const {core,a,b} = actors(t)
  const args = { ...a.source, serverId, bindings:[a.binding,b.binding] }
  const before = core.snapshot()
  assert.equal(core.resolveExisting(args).address,a.binding.address)
  assert.equal(core.resolveExisting(args).grantsExecution,false)
  assert.equal(core.resolveExisting({...args,bindings:[{...a.binding,revision:2}]}).restricted,true)
  for (const bad of [
    {sessionId:'missing'}, {workspace:'/elsewhere'}, {name:'复核员'}, {serverId:'other'},
    {bindings:[]}, {bindings:[a.binding,a.binding]}, {bindings:[a.binding,{...b.binding,address:a.binding.address}]},
    {bindings:[{...a.binding,kind:'service'}]}, {client:{id:b.binding.address,info:{serverId}}},
  ]) assert.throws(()=>core.resolveExisting({...args,...bad}))
  assert.deepEqual(core.snapshot(),before)
})

test('issuer, creator and delegating party are independent; replays and conflicting receipts do not rewrite lineage', t=>{
  const {core,a,b,c}=actors(t)
  const before=core.lineage(b.binding.sid)
  assert.equal(before.nativeParentSid,a.binding.sid)
  assert.equal(before.creatorSid,null)
  assert.deepEqual(core.lineage(a.binding.sid).createdChildren,[])
  assert.equal(before.issuerPeerRef,signedBotId(serverId,alias(99)))
  const event={serverId,from:c.binding,to:b.binding,stage:'intake',taskId:'job1',
    message:letter(c.binding,b.binding,10,{orderRequest:true})}
  assert.equal(core.recordDelegation(b.binding.sid,event).duplicate,false)
  assert.equal(core.recordDelegation(b.binding.sid,event).duplicate,true)
  assert.throws(()=>core.recordDelegation(b.binding.sid,{...event,taskId:'changed'}))
  assert.throws(()=>core.recordDelegation(a.binding.sid,event))
  assert.throws(()=>core.observeAddress(b.binding.sid,{...b.binding,issuerAddress:alias(55)}))
  assert.throws(()=>core.record({...b.source,event:'active',parentSid:c.binding.sid}))
  assert.equal(core.delegations(b.binding.sid)[0].fromSid,c.binding.sid)
  assert.deepEqual(core.delegations(a.binding.sid),[])
  assert.deepEqual(core.lineage(b.binding.sid),before)
  assert.equal(core.reputation(b.binding.sid).status,'unrated')
})

test('whole roster requires individual acceptance; lead cannot accept for another member',async t=>{
  const {core,a,b,c}=actors(t)
  const members=[a,b,c].map(x=>x.binding.sid)
  const plan={teamId:'triage',leadSid:a.binding.sid,memberSids:members}
  const before=core.lineage(b.binding.sid)
  const one=await invite(a,b,'ab',members)
  assert.equal((await invite(a,b,'ab',members)).duplicate,true)
  await assert.rejects(decide(a,one))
  await assert.rejects(decide(c,one))
  await decide(b,one)
  assert.throws(()=>core.confirmedTeam(a.binding.sid,plan))
  assert.equal(core.teams(b.binding.sid).local.length,0)
  await assert.rejects(invite(a,c,'ac'))
  const two=await invite(a,c,'ac',[...members].reverse())
  assert.deepEqual(core.teams(c.binding.sid).offers[0].memberSids,[...members].sort())
  await decide(c,two)
  assert.equal((await decide(c,two)).duplicate,true)
  for(const id of members) {
    const result=core.confirmedTeam(id,plan)
    assert.equal(result.grantsChannel,false)
    assert.equal(result.grantsExecution,false)
    assert.equal(core.teams(id).local.length,1)
  }
  assert.throws(()=>core.confirmedTeam(b.binding.sid,{...plan,memberSids:members.slice(0,2)}))
  await decide(c,two,'leave')
  assert.throws(()=>core.confirmedTeam(b.binding.sid,plan))
  assert.deepEqual(core.lineage(b.binding.sid),before)
})

test('decline, withdrawal and revision changes invalidate membership; a native team cannot grant channel consent',async t=>{
  const {core,a,b,c}=actors(t)
  const one=await invite(a,b,'one')
  await decide(b,one,'decline')
  await assert.rejects(decide(b,one))
  const two=await invite(a,b,'two')
  await decide(a,two,'withdraw')
  await assert.rejects(decide(b,two))
  const three=await invite(a,b,'three')
  await decide(b,three)
  const updated=core.assign(b.binding.sid,{role:'测试员'},b.binding.revision)
  assert.throws(()=>decide(b,three),{status:409})
  await assert.rejects(b.tools({revision:updated.revision}).call('peernode_team',
    {action:'accept', invitationId:three.id}),{status:409})
  assert.equal(core.teams(a.binding.sid).local.length,0)
  core.observeTeam({source:'dsh',teamId:'native',at:Date.now(),members:[a,c].map((p,i)=>({
    sid:p.binding.sid,peerRef:signedBotId(serverId,p.binding.address),role:i?'teammate':'lead'}))})
  assert.equal((await invite(a,c,'native')).status,'existing')
  assert.throws(()=>core.confirmedTeam(a.binding.sid,{teamId:'native',leadSid:a.binding.sid,
    memberSids:[a.binding.sid,c.binding.sid]}))
})

test('tool registration conflicts suppress declaration and execution, including changes during approval',async t=>{
  const {a,b}=actors(t)
  const mounted=['peernode_directory','peernode_team','peernode_send']
  const plan=planBotTools(mounted)
  assert.deepEqual(plan.conflicts,['peernode_directory','peernode_team'])
  assert.ok(!plan.register.includes('peernode_directory'))
  assert.deepEqual(plan.external,['peernode_send'])
  assert.ok(!a.tools({coreToolOwnership:'plugin'}).names.includes('peernode_team'))
  assert.throws(()=>planBotTools([],{coreToolOwnership:'both'}))
  const occupied=[]
  const tools=a.tools({registeredNames:()=>occupied,authorize:()=>{occupied.push('peernode_team');return true}})
  await assert.rejects(tools.call('peernode_team',{action:'invite',memberSid:b.binding.sid,teamId:'scope',requestId:'r'}))
  assert.equal(tools.names.includes('peernode_team'),false)
  assert.equal(tools.definitions.some(d=>d.name==='peernode_team'),false)
  assert.deepEqual((await team(b,{action:'list'})).offers,[])
})

test('role orders pin recipient and revision, stable request keys and a single forward chain',t=>{
  const {a,b,c}=actors(t)
  const args={serverId,from:a.binding,to:b.binding,taskId:'review-2',task:'复核当前任务'}
  const packet=prepareRoleOrder(args)
  assert.deepEqual(prepareRoleOrder(args),packet)
  const read={...args,text:JSON.stringify(packet.order)}
  const data=parseRoleOrder(read)
  assert.equal(data.toRevision,b.binding.revision)
  assert.throws(()=>parseRoleOrder({...read,to:{...b.binding,revision:2}}))
  assert.throws(()=>parseRoleOrder({...read,text:JSON.stringify({...packet.order,orderId:'other'})}))
  for(const invalid of [{kind:'memory'},{restricted:true},{restricted:undefined},{revision:null},{archived:true},
    {serverId:'mismatch'},{source:'history'},{runtime:'host'}]) {
    assert.throws(()=>prepareRoleOrder({...args,to:{...b.binding,...invalid}}))
  }
  const next={...args,from:b.binding,to:c.binding,task:'核对来源',prior:{messageId:mid(1),data,from:a.binding}}
  const forwarded=prepareRoleOrder(next)
  assert.ok(!forwarded.order.text.includes(args.task))
  assert.throws(()=>prepareRoleOrder({...next,to:a.binding}))
  assert.throws(()=>prepareRoleOrder({...next,taskId:'other'}))
})

test('SDK receipts, transfer and result evidence remain distinct',t=>{
  const {a,b,c}=actors(t)
  const root=letter(a.binding,b.binding,1,{orderRequest:true})
  const reply=letter(b.binding,a.binding,2,{orderResponse:true,parentId:root.id})
  const packet={original:root,message:reply,taskId:'review',orderRevision:2,
    text:JSON.stringify({type:'ORDER_RESULT',orderId:'review',revision:2,text:'已核对'})}
  const proof=verifyRoleResult(packet)
  assert.equal(proof.acked,true)
  assert.equal(proof.executionConfirmed,false)
  assert.throws(()=>verifyRoleResult({...packet,orderRevision:1}))
  for (const bad of [{receipt:true},{bridged:true},{transfer:true},{from:c.binding.address},{channel:'other'},
    {parentId:mid(11)},{seq:1},{at:999},{to:[a.binding.address,c.binding.address]},{mode:'envelope'}]) {
    assert.throws(()=>verifyRoleResult({...packet,message:{...reply,...bad}}))
  }
  assert.equal(classifyPeerMessage({...reply,requestId:'ddm-receipt-3'},root).kind,'receipt')
  assert.equal(classifyPeerMessage({...reply,payloadSchema:'peernode.receipt/1'},root).kind,'receipt')
  assert.equal(classifyPeerMessage({...reply,requestId:'plaza3888-7'},root).kind,'transfer')
  assert.equal(classifyPeerMessage(reply).linked,false)
})

test('without authorization or a correctly bound desk no signed client call is made',async t=>{
  const {core,a,b}=actors(t)
  // Only public client metadata. Any attempt to call a transport is an error.
  const client={id:a.binding.address,info:{serverId,orderProtocol:1}}
  const api=createRoleMailbox({ client,serverId,bindings:[a.binding,b.binding],core,
    desk:{ binding:{serverId,address:b.binding.address},intake:assert.fail } })
  for(const action of [()=>api.discover(),()=>api.pending(),()=>api.receive(mid(1)),()=>api.forward({
    messageId:mid(1),role:b.binding.role,task:'核对来源',toSid:b.binding.sid})]) {
    await assert.rejects(action(),error=>[403,409].includes(error.status))
  }
})

test('changing any invitee revision while a team approval is outstanding prevents the write',async t=>{
  const {core,a,b,c}=actors(t)
  const tools=a.tools({authorize:request=>{
    assert.equal(request.team.memberSids.length,3)
    assert.ok(Object.isFrozen(request.team.memberSids))
    core.assign(c.binding.sid,{role:'改派'},c.binding.revision)
    return true
  }})
  await assert.rejects(tools.call('peernode_team',{action:'invite',requestId:'group',
    memberSid:b.binding.sid,memberSids:[a,b,c].map(p=>p.binding.sid),teamId:'review'}),{status:409})
  assert.equal(core.teams(b.binding.sid).offers.length,0)
})

test('DSH handoff requires canonical sid, role revision and first hop; never infer them from a Bot name',t=>{
  const {a,b}=actors(t)
  const envelope={serverId,from:a.binding,to:b.binding}
  const wire=prepareRoleOrder({...envelope,taskId:'handoff-001',task:'检查任务版本'})
  const data=JSON.parse(wire.order.text)
  assert.equal(data.toSid,b.binding.sid)
  assert.equal(data.toRevision,b.binding.revision)
  assert.equal(data.via.length,1)
  assert.equal(data.previous,null)
  assert.notEqual(wire.requestId,data.taskId)
  for(const patch of [{toSid:b.source.sessionId},{toSid:b.binding.address},{toRevision:null},{via:[]},
      {role:'其他角色'},{previous: 'a'.repeat(64)}]) {
    const text=JSON.stringify({...wire.order,text:JSON.stringify({...data,...patch})})
    assert.throws(()=>parseRoleOrder({...envelope,text}),{status:409})
  }
})
