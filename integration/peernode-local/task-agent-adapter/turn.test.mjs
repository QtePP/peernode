import test from 'node:test'
import assert from 'node:assert/strict'
import {nativeRunner} from './worker.mjs'
import {createBotTools,openSessionBots} from '../session-bots/core.mjs'

function fixture(t,runtime='dsh',method='dsh.resumeSession') {
  // Functional test only: static metadata, no account, key, transport or model.
  const core=openSessionBots()
  t.after(()=>core.close())
  const scope={runtime,workspace:'/project',sessionId:'session-registry'}
  const record=core.record({...scope,event:'created',role:'review',task:'contract'})
  const pin={sid:record.sid,revision:record.revision,address:'n_'+'a'.repeat(43),serverId:'isolated'}
  core.observeAddress(pin.sid,pin)
  const enabled=new Set(['peernode_self','peernode_team'])
  const botTools=createBotTools({core,...pin,taskId:'scope.1',available:name=>enabled.has(name)})
  const controller=new AbortController()
  const turn={target:{...scope,method,sid:pin.sid,revision:pin.revision},text:'contract',
    botTools,effectId:'run-1',signal:controller.signal}
  const registrations=new Map()
  const registry={get:name=>registrations.get(name),resolve(){},register(def,options){
    assert.equal(options.when({agent}),true)
    assert.equal(options.when({agent:{...agent}}),false)
    registrations.set(def.name,def)
    return ()=>registrations.delete(def.name)
  }}
  const session={id:scope.sessionId,header:{cwd:scope.workspace}}
  const agent={id:session.id,session,ctx:{tools:registry,agents:{get:()=>agent},sessions:{get:()=>session}}}
  const executor={id:session.id,getWorkingDirectory:async()=>scope.workspace,
    run:async()=>({sessionId:session.id,finalResponse:'completed'})}
  const host={scopeOf:()=>agent,resolveAgent:async()=>agent,harness:{resumeSession:async()=>executor}}
  return {host,agent,executor,registrations,turn,registry,core,enabled,controller}
}
test('DSH mounts only the current definitions, refuses a sibling and expires escaped references',async t=>{
  const {host,agent,executor,registrations,turn,enabled}=fixture(t)
  let tool
  executor.run=async()=>{
    assert.deepEqual([...registrations.keys()],turn.botTools.names)
    tool=registrations.get('peernode_self')
    assert.equal(tool.parameters.type,'object')
    const self=await tool.execute({},{agent})
    assert.equal(self.sid,turn.target.sid)
    assert.equal(self.taskId,'scope.1')
    assert.equal(tool.output.render({},self)[0].type,'text')
    await assert.rejects(()=>tool.execute({},{agent:{...agent}}),/WRONG_AGENT/)
    enabled.delete(tool.name)
    await assert.rejects(()=>tool.execute({},{agent}))
    return {sessionId:agent.id,finalResponse:'done'}
  }
  assert.equal((await nativeRunner(host)(turn)).reply,'done')
  assert.equal(registrations.size,0)
  enabled.add(tool.name)
  await assert.rejects(()=>tool.execute({},{agent}),/CLOSED/)
})
test('rejects collisions without shadowing a plugin and unwinds partial registration',async t=>{
  const {host,registry,turn,registrations}=fixture(t)
  const existing={name:'peernode_team'}
  registrations.set(existing.name,existing)
  await assert.rejects(()=>nativeRunner(host)(turn),/COLLISION/)
  assert.deepEqual([...registrations.values()],[existing])
  registrations.clear()
  const add=registry.register
  registry.register=(def,options)=>{
    if(def.name==='peernode_team') throw Error('registry failed')
    return add(def,options)
  }
  await assert.rejects(()=>nativeRunner(host)(turn),/registry failed/)
  assert.equal(registrations.size,0)
})
test('runtime failure, role change, abort and agent disposal revoke tools',async t=>{
  for(const reason of ['failure','revision','abort','dispose']) {
    const {host,turn,core,agent,executor,registrations,controller}=fixture(t)
    executor.run=async()=>{
      const def=registrations.get('peernode_self')
      assert.ok(def)
      if(reason==='failure') throw Error('native failure')
      if(reason==='revision')core.assign(turn.target.sid,{role:'changed'},turn.target.revision)
      if(reason==='abort')controller.abort()
      if(reason==='dispose')agent.ctx.agents.get=()=>null
      await assert.rejects(()=>def.execute({},{agent}))
      throw Error('scope revoked')
    }
    await assert.rejects(()=>nativeRunner(host)(turn),/native failure|scope revoked/)
    assert.equal(registrations.size,0)
  }
})
test('unscoped or mismatched DSH host cannot register even one definition',async t=>{
  const {host,turn,registrations,agent}=fixture(t)
  await assert.rejects(()=>nativeRunner({...host,scopeOf:()=>undefined})(turn),/WRONG_AGENT/)
  agent.session.header.cwd='/different'
  await assert.rejects(()=>nativeRunner(host)(turn),/WRONG_AGENT/)
  assert.equal(registrations.size,0)
})
test('attach and child paths keep the original agent scope, even when calls overlap',async t=>{
  for(const method of ['attach','subagent.prompt']){
    const {host,turn,registrations,agent}=fixture(t,'dsh',method)
    if(method==='subagent.prompt'){
      turn.target.parentSessionId='parent'
      agent.session.header.parentSession='parent'
      agent.session.header.origin='subagent'
    }
    const handler=async({effectId})=>{
      assert.equal(registrations.size,2)
      await assert.rejects(()=>nativeRunner(host)(turn),/BUSY/)
      return {sessionId:agent.id,effectId,reply:'ok',completed:true}
    }
    Object.assign(host,{attach:handler,followChild:handler})
    assert.equal((await nativeRunner(host)(turn)).reply,'ok')
    assert.equal(registrations.size,0)
  }
})
test('custom host receives a temporary callable surface, with verified installation and disposal',async t=>{
  const {turn}=fixture(t,'codex','attach')
  let call,closed=false
  const host={mountTools:async binding=>{
    call=binding.call
    assert.equal(binding.core,undefined)
    return {sessionId:binding.target.sessionId,effectId:binding.effectId,
      names:binding.definitions.map(d=>d.name),dispose(){closed=true}}
  },attach:async({target,effectId})=>{
    assert.equal((await call('peernode_self',{})).sid,target.sid)
    return {completed:true,effectId,sessionId:target.sessionId,reply:'ok'}
  }}
  await nativeRunner(host)(turn)
  assert.ok(closed)
  await assert.rejects(()=>call('peernode_self',{}),/CLOSED/)
})
test('missing or incorrect host receipt prevents execution and tears down the mount',async t=>{
  const {turn}=fixture(t,'freehand','attach')
  let calls=0,disposed=0
  const attach=async()=>{calls++;throw Error('unexpected execution')}
  await assert.rejects(()=>nativeRunner({attach})(turn),/TOOL_HOST_REQUIRED/)
  const mountTools=()=>({sessionId:'other',names:[],dispose(){disposed++}})
  await assert.rejects(()=>nativeRunner({attach,mountTools})(turn),/MOUNT_UNCONFIRMED/)
  assert.deepEqual([calls,disposed],[0,1])
})

test('plain CLI launch refuses nonempty tools before any process or input is opened',async t=>{
  for(const [runtime,method] of [['codex','codex.exec.resume'],['freehand','freehand.resume']]) {
    const {turn}=fixture(t,runtime,method)
    await assert.rejects(()=>nativeRunner()(turn),/CLI_TOOLS_UNAVAILABLE/)
  }
})
test('wrong tools and an agent replaced during resolution do not reach a native call',async t=>{
  const a=fixture(t), b=fixture(t,'codex','attach')
  await assert.rejects(()=>nativeRunner(a.host)({...a.turn,botTools:b.turn.botTools}),/TOOL_BINDING_MISMATCH/)
  a.host.resolveAgent=async()=>({...a.agent})
  await assert.rejects(()=>nativeRunner(a.host)(a.turn),/WRONG_AGENT/)
  assert.equal(a.registrations.size,0)
})
test('core runBotOrder delivers task-scoped functions through worker to DSH and back to review',async t=>{
  const {runBotOrder}=await import('../session-bots/core-runner.mjs')
  const {core,turn,agent,host,registrations}=fixture(t,'dsh','attach')
  const {sid,revision,sessionId,runtime,workspace}=turn.target
  const participant={sid,revision,runtime,workspace,serverId:'isolated',address:'n_'+'a'.repeat(43),
    kind:'agent',source:'session',restricted:false,parentSid:null,machineId:'local',role:'review'}
  const live={serverId:'isolated',native:new Map([[sid,{...participant,sessionId}]])}
  const order={key:'local-key',revision:1,orderId:'ID-1'}
  const ticket={taskId:order.orderId,toSid:sid,toRevision:revision,role:'review',messageId:'ref-1',order}
  const stages=[]
  // Pure desk port; no signing, sending, message content retrieval or model.
  const desk={
    claim:()=>({order}),renew:()=>stages.push('renew'),release:()=>stages.push('release'),
    input:()=>({messageId:ticket.messageId,revision:1,orderId:order.orderId,text:JSON.stringify({
      schema:'peernode.role-task/1',taskId:ticket.taskId,role:ticket.role,toSid:sid,toRevision:revision,task:'review'})}),
    async effect(_claim,step,perform){stages.push(step);return {id:'e1',value:await perform('e1')}},
    submit(_claim,result){assert.equal(result.reply,'checked');stages.push('submit');return {state:'review'}}
  }
  host.attach=async({effectId,text})=>{
    assert.ok(text.includes('peernode_self'))
    assert.deepEqual([...registrations.keys()],['peernode_self'])
    const self=await registrations.get('peernode_self').execute({},{agent})
    assert.equal(self.taskId,'local-key.1')
    assert.equal(self.sid,sid)
    stages.push('self')
    return {effectId,sessionId,completed:true,reply:'checked'}
  }
  const result=await runBotOrder({core,participant,ticket,desk,currentLive:()=>live,needs:[],
    resolveNative:()=>({sessionId,workspace,runtime,machineId:'local',archived:false,status:'idle'}),
    readQuota:()=>({}),capabilities:{available:name=>name==='peernode_self'},
    authorize:q=>q.action==='execute',run:nativeRunner(host)})
  assert.equal(result.order.state,'review')
  assert.deepEqual(stages,['renew','native-turn','self','submit'])
  assert.equal(registrations.size,0)
})

test('a late or unconfirmed host mount cannot invoke a tool',async t=>{
  const {turn}=fixture(t,'codex','attach')
  const host={
    mountTools:async binding=>{
      await assert.rejects(()=>binding.call('peernode_self',{}),/NOT_MOUNTED/)
      return {sessionId:binding.target.sessionId,effectId:binding.effectId,
        names:binding.definitions.map(d=>d.name),dispose(){}}
    },
    attach:async({target,effectId})=>({sessionId:target.sessionId,effectId,completed:true,reply:'ok'})
  }
  await nativeRunner(host)(turn)
})
test('tool cleanup failure prevents a false successful turn',async t=>{
  const {turn}=fixture(t,'codex','codex.exec.resume')
  const host={
    mountTools:async binding=>({sessionId:binding.target.sessionId,effectId:binding.effectId,
      names:binding.definitions.map(d=>d.name),dispose(){throw Error('still mounted')}}),
    runBound:async({target,effectId})=>({sessionId:target.sessionId,effectId,completed:true,reply:'ok'})
  }
  await assert.rejects(()=>nativeRunner(host)(turn),/CLEANUP_UNCONFIRMED/)
})
