import test from 'node:test'
import assert from 'node:assert/strict'
import { ports, task, hint } from './ports.mjs'
import { apply } from '../../packages/dsh-peernode-bots/index.js'
import { classifyFeedMessage } from '../../packages/dsh-peernode-bots/src/peernode-bridge.mjs'
import { parseRoleOrder, prepareRoleOrder, planBotTools } from '../peernode-local/session-bots/core.mjs'

test('native header supplies workspace, role tools require an exact active caller and unambiguous target',async t=>{
  const s=ports(t)
  const host=s.bind(0,s.host().ctx)
  const {app,invoke,ctx,registrations}=s.plugin(host)
  assert.equal(app.store.getBot('actor-0').workspace,'/joint')
  assert.equal(app.store.getBot('actor-0').peerId,null)
  assert.equal(app.bridge.identities.size,0)
  const args={...task,to:'actor-1'}
  const agent=ctx.agents.get('actor-0')
  await assert.rejects(registrations.get('peernode_role_order').execute(args,{agent:{...agent}}),/WRONG_DSH_AGENT/)
  await assert.rejects(invoke(1,args),/WRONG_ROLE_SENDER/)
  for(const change of [{to:'Reviewer'},{toSid:s.members[2].sid},{toRevision:9},
    {role:'Writer'},{parentId:'unrelated'},{via:[]},{channel:'public'}])
    await assert.rejects(invoke(0,{...args,...change}))
  assert.equal(s.packets.length,0)
  app.store.upsertBot({botId:'actor-0',name:'same'})
  app.store.upsertBot({botId:'actor-1',name:'same'})
  assert.throws(()=>app.store.resolveBot('same'),/AMBIGUOUS/)
  assert.equal(app.store.resolveBot('actor-1').botId,'actor-1')
})

test('default and explicit role parameters yield the canonical packet; changed requirements do not replace it',async t=>{
  const s=ports(t)
  const a=s.bind(0,s.host().ctx),b=s.bind(1,s.host().ctx)
  const {invoke}=s.plugin(a)
  const [from,to]=s.members
  const args={serverId:s.serverId,from,to,...task}
  const canonical=prepareRoleOrder(args)
  const viaDsh=await invoke(0,{...task,to:'actor-1'})
  const explicit=await invoke(0,{...task,to:to.address,toSid:to.sid,toRevision:to.revision})
  const viaCore=await a.mailbox.dispatch({...task,toSid:to.sid})
  assert.equal(viaDsh.message.id,explicit.message.id)
  assert.equal(viaDsh.message.id,viaCore.messageId)
  assert.equal(s.packets.length,3)
  for(const p of s.packets)assert.deepEqual(p,canonical)
  assert.equal(parseRoleOrder({...args,text:JSON.stringify(s.packets[0].order)}).via.length,1)
  await assert.rejects(invoke(0,{...task,to:'actor-1',task:'Changed task'}),/RETRY_CONFLICT/)
  assert.equal(s.letters.length,1)
  assert.equal((await b.mailbox.pending()).candidates.length,1)
  assert.equal((await b.mailbox.receiveHint(hint(viaDsh))).order.state,'queued')
  assert.equal(s.desks[1].ledger.list().length,1)
  assert.equal(s.core.delegations(from.sid).length,1)
  assert.equal(s.core.delegations(to.sid).length,1)
})

test('unbound standalone compatibility requires exact authorized pins and never guesses a version',async t=>{
  const s=ports(t), {ctx,registrations}=s.host()
  const seen=[]
  const app=apply(ctx,{dbPath:':memory:',authorize:q=>{seen.push(q);return q.action==='peernode_role_order'}})
  t.after(()=>app.store.close())
  for(const [i,cl] of s.clients.entries()){
    const id='actor-'+i
    app.store.upsertBot({botId:id,peerId:cl.id,relayRegistered:true})
    app.bridge.clients.set(id,cl)
  }
  const [from,to]=s.members
  const go=input=>registrations.get('peernode_role_order').execute(input,{agent:ctx.agents.get('actor-0')})
  await assert.rejects(go({...task,to:'actor-1'}))
  assert.equal(s.letters.length,0)
  const pinned={...task,to:'actor-1',toSid:to.sid,toRevision:to.revision}
  const first=await go(pinned)
  assert.equal(seen.at(-1).toSid,to.sid)
  assert.equal(seen.at(-1).toRevision,to.revision)
  const canonical=prepareRoleOrder({serverId:s.serverId,from,to,...task})
  assert.deepEqual(s.packets[0],canonical)
  const retry=await app.bridge.sendRoleOrder('actor-0',{to:'actor-1',...JSON.parse(canonical.order.text)})
  assert.equal(first.message.id,retry.message.id)
  assert.equal(retry.duplicate,true)
  await assert.rejects(go({...pinned,via:[]}),/ROLE_PATH_CHANGED/)
  assert.equal(s.letters.length,1)
})

test('wrong recipient, role revocation, unconfirmed intake and host disposal fail closed',async t=>{
  const s=ports(t)
  const sender=s.bind(0,s.host().ctx)
  const sent=await sender.mailbox.dispatch(task)
  const other=s.bind(2,s.host().ctx)
  await assert.rejects(other.mailbox.receiveHint(hint(sent)),/NO_MATCHING_ORDER/)
  const receiver=s.bind(1,s.host().ctx,{authorize:q=>{
    if(q.stage==='intake')s.current.delete(s.members[1].sid)
    return true
  }})
  await assert.rejects(receiver.mailbox.receiveHint(hint(sent)),/STALE_PARTICIPANT/)
  assert.equal(s.letters[0].hops[0].ackedAt,null)
  assert.equal(s.desks[1].ledger.list().length,0)
  sender.dispose()
  await assert.rejects(sender.mailbox.discover(),/HOST_CLOSED/)
})

test('native team observation and core consent stay separate from creation and channel authority',async t=>{
  const s=ports(t,{child:true}),{ctx}=s.host()
  const before=s.core.lineage(s.members[1].sid)
  const host=s.bind(0,ctx,{authorize:q=>q.action==='team' && q.stage==='observe'})
  assert.equal((await host.observeTeam()).status,'unavailable')
  let enabled=false
  ctx.agentTeams={isEnabled:()=>enabled}
  ctx.subagents={rootOf:()=>ctx.agents.get('actor-0'),listDescendants:async()=>[
    {id:'actor-1',kind:'child',mode:'continuable',parentId:'actor-0',activity:'inactive'},
    {id:'actor-2',kind:'child',mode:'external',parentId:'actor-0',activity:'running'},
  ]}
  assert.equal((await host.observeTeam()).status,'disabled')
  enabled=true
  const team=await host.observeTeam()
  assert.equal(team.count,2)
  assert.equal(team.grantsExecution,false)
  assert.deepEqual(s.core.lineage(s.members[1].sid),before)
  assert.equal(s.core.teams(s.members[2].sid).native.length,0)
  assert.throws(()=>s.core.confirmedTeam(s.members[0].sid,{teamId:team.teamId,leadSid:s.members[0].sid,
    memberSids:s.members.slice(0,2).map(m=>m.sid)}),{status:409})
  assert.equal(s.packets.length,0)
})

test('the two shared tool names have one provider under each policy',t=>{
  const s=ports(t)
  for(const coreToolOwnership of ['core','plugin']){
    const names=[...s.plugin(s.bind(0,s.host().ctx),coreToolOwnership).registrations.keys()]
    const plan=planBotTools(names,{coreToolOwnership})
    for(const key of ['peernode_team','peernode_directory']){
      assert.equal([...names,...plan.register].filter(n=>n===key).length,1)
    }
  }
})

test('SDK, same-direction, order result and reverse reply candidate are four different observations',t=>{
  const s=ports(t), [a,b]=s.members.map(m=>m.address)
  const root={from:a,to:[b],id:'00000000-0000-4000-8000-000000000001',seq:1,at:11,mode:'private',channel:'plaza'}
  const next={...root,id:'00000000-0000-4000-8000-000000000002',parentId:root.id,seq:2,at:12}
  const reply={...next,from:b,to:[a]}
  assert.equal(classifyFeedMessage(next,null,root).isAgentReply,false)
  assert.equal(classifyFeedMessage(reply).isAgentReply,false)
  assert.equal(classifyFeedMessage(reply,null,root).messageKind,'reply_candidate')
  for(const v of [{...reply,receipt:true},{...reply,requestId:'pee1-receipt-2'}]){
    const c=classifyFeedMessage(v,null,root)
    assert.equal(c.isReceipt,true)
    assert.equal(c.isAgentReply,false)
  }
  const result=classifyFeedMessage({...reply,orderResponse:true},null,{...root,orderRequest:true})
  assert.equal(result.messageKind,'order_response')
  assert.equal(result.isReceipt,false)
  assert.equal(result.isAgentReply,false)
  assert.equal(result.executionConfirmed,false)
})

test('relay-only and queue acceptance never report a working instance or retry an ambiguous prompt',async t=>{
  const s=ports(t), {ctx}=s.host()
  const app=apply(ctx,{dbPath:':memory:',authorize:q=>q.action==='peernode_wake_bot'})
  t.after(()=>app.store.close())
  app.store.upsertBot({botId:'actor-1',peerId:s.members[1].address,status:'sleeping'})
  // Test port returns only transport acceptance. No message leaves this process.
  app.bridge.sendMessage=async()=>({message:{seq:1}})
  const wake=()=>app.wakeExistingBot({senderBotId:'actor-0',senderAgent:ctx.agents.get('actor-0'),
    target:'actor-1',message:'local test',mode:'private'})
  const first=await wake()
  assert.equal(first.dshWakeMethod,'peernode-only')
  assert.equal(first.nativeAccepted,false)
  assert.equal(first.wokenBot.status,'sleeping')
  ctx.sessionController={prompt:async()=>({accepted:true})}
  const accepted=await wake()
  assert.equal(accepted.nativeAccepted,true)
  assert.equal(accepted.executionConfirmed,false)
  assert.equal(accepted.wokenBot.status,'sleeping')
  ctx.sessionController.prompt=async()=>{throw Error('unknown')}
  let calls=0
  ctx.subagents={sendMessage:()=>{calls++}}
  assert.equal((await wake()).dshWakeMethod,'unconfirmed')
  assert.equal(calls,0)
})

test('execution rechecks the recorded sender and current participants after intake',async t=>{
  const s=ports(t), sender=s.bind(0,s.host().ctx),receiver=s.bind(1,s.host().ctx)
  const order=await sender.mailbox.dispatch(task)
  const ticket=await receiver.mailbox.receiveHint(hint(order))
  await assert.rejects(receiver.run({...ticket,fromSid:s.members[2].sid}),{status:409})
  await assert.rejects(receiver.run({...ticket,toRevision:ticket.toRevision+1}),/INVALID_TICKET/)
  s.current.delete(s.members[0].sid)
  await assert.rejects(receiver.run(ticket),/STALE_PARTICIPANT/)
  assert.equal(s.desks[1].ledger.list()[0].state,'queued')
  assert.equal(s.core.delegations(s.members[1].sid).length,1)
})

test('missing role authority is rejected even with prepared wire fields and existing local sessions',async t=>{
  const s=ports(t), {ctx}=s.host()
  const app=apply(ctx,{dbPath:':memory:'})
  t.after(()=>app.store.close())
  const [from,to]=s.members
  const packet=prepareRoleOrder({serverId:s.serverId,from,to,...task})
  await assert.rejects(app.bridge.sendRoleOrder('actor-0',{to:'actor-1',...JSON.parse(packet.order.text)}),
    {code:'ROLE_HOST_REQUIRED',message:'ROLE_HOST_REQUIRED'})
  assert.equal(s.packets.length,0)
  assert.equal(app.bridge.identities.size,0)
})

test('a host with no route or incomplete pins never falls back to ordinary messages',async t=>{
  const s=ports(t), {ctx,registrations}=s.host()
  const app=apply(ctx,{dbPath:':memory:',authorize:q=>q.action==='peernode_role_order'})
  t.after(()=>app.store.close())
  const args={...task,to:'actor-1'}
  await assert.rejects(registrations.get('peernode_role_order').execute(args,{agent:ctx.agents.get('actor-0')}),
    {code:'ROLE_BINDING_REQUIRED',message:'ROLE_BINDING_REQUIRED'})
  assert.equal(app.bridge.clients.size,0)
  assert.equal(s.letters.length,0)
})

test('role discovery preserves verified runtime and still refuses service and unknown contacts', async t => {
  const s = ports(t)
  const { mailbox } = s.bind(0, s.host().ctx)
  const [from, to] = s.members
  const active = (await mailbox.discover()).find(row => row.sid === to.sid)
  assert.equal(active.runtime, to.runtime)
  assert.equal(active.restricted, false)
  for (const runtime of ['relay', 'collector', 'unknown', undefined]) {
    s.clients[0].call = async ({ op }) => {
      assert.equal(op, 'peers')
      return { nodes: [{ id: to.address, kind: 'bot', runtime }] }
    }
    const [blocked] = await mailbox.discover()
    assert.equal(blocked.restricted, true)
    await assert.rejects(mailbox.dispatch({ ...task, toSid: to.sid }), { status: 404 })
  }
  assert.equal(s.clients[0].id, from.address)
  assert.deepEqual(s.packets, [])
})
