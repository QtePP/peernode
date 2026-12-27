import assert from 'node:assert/strict'
import test from 'node:test'
import { createPeerBot, createCodexBotAdapter, createDshBotAdapter, createFreehandBotAdapter } from '../src/index.mjs'

// Inert labels only. No identity creation, registration, model, relay,
// credentials, session store, filesystem worktree or real desktop instruction.
const adapters = { codex:createCodexBotAdapter, dsh:createDshBotAdapter, freehand:createFreehandBotAdapter }
const peer = letter => 'n_'+letter.repeat(43)
const fixed = { botId:'native-fixture-A', serverId:'relay-fixture', peerId:peer('a'), ownerPeerId:peer('o') }
const request = (extra={}) => ({taskId:'test-1',text:'fixture',mode:'demo',expiresAt:Date.now()+10000,...extra})
const deny = async () => assert.fail('unexpected side effect')
function make(runtime='dsh', runner=deny, tweaks={}) {
  const binding={...fixed,runtime,...tweaks.binding}
  const node={id:binding.peerId,ownerPeerId:binding.ownerPeerId,env:'local',runtime,kind:'bot',...tweaks.node}
  const events=[]
  const client={id:binding.peerId,info:{serverId:binding.serverId},send:deny,join:deny,wake:deny,sleep:deny,
    async call(req){assert.deepEqual(req,{op:'self'});events.push('self');return {node}}}
  const proof={...binding,source:'bot',verified:true,active:true,restricted:false,unique:true,...tweaks.proof}
  const policy={binding,resolveBot:async id=>{assert.equal(id,binding.botId);return proof},
    authorize:async grant=>{events.push(grant.action);return grant.mode==='demo'},...tweaks.policy}
  const profile={name:'same display name',botId:binding.botId,ownerPeerId:binding.ownerPeerId,env:'local',runtime,...tweaks.profile}
  const options={adapter:adapters[runtime]({runner}),client,profile,human:{peerId:binding.ownerPeerId,kind:'human'},
    cua:policy, serverApi:{registerNode:deny,reportTurn:deny},...tweaks.options}
  return {bot:createPeerBot(options),proof,events,node,client}
}

test('default is off. An explicit task with no previous client or an ordinary CLI cannot enroll or start',async()=>{
  assert.equal(make('dsh',deny,{options:{cua:undefined}}).bot.runCuaTask,undefined)
  for(const options of [{client:null},{human:null},{adapter:createCodexBotAdapter()},{adapter:createFreehandBotAdapter()},{adapter:createDshBotAdapter()}]){
    const {bot}=make(options.adapter?.runtime??'dsh',deny,{options})
    await assert.rejects(bot.runCuaTask(request()),{code:'cua_unbound'})
  }
})

test('reject ambiguous, unverified, paused, restricted, host-only, cloud, mismatched or session-derived mappings',async()=>{
  const refused=async tweaks=>assert.rejects(make('dsh',deny,tweaks).bot.runCuaTask(request()),
    e=>['cua_unbound','bot_not_verified','relay_mismatch','unbound'].includes(e.code))
  for(const proof of [{unique:false},{verified:false},{active:false},{restricted:true},{source:'session'},
    {botId:'other'},{ownerPeerId:peer('x')},{serverId:'other'},{peerId:peer('x')},{runtime:'codex'}])await refused({proof})
  for(const node of [{env:'cloud'},{kind:'human'},{id:peer('n')},{ownerPeerId:null},{runtime:'Grok Bot · Mac 签名端'}])await refused({node})
  for(const profile of [{botId:null},{botId:'other'},{env:'cloud'},{ownerPeerId:peer('e')}])await refused({profile})
  await refused({policy:{resolveBot:null}})
  await refused({policy:{authorize:null}})
})

for(const runtime of Object.keys(adapters)) test(runtime+' runner gets only task-bound tools, can obtain a simulated reply and is revoked on exit',async()=>{
  let stale
  const {bot,events}=make(runtime,async ctx=>{
    assert.equal(ctx.bot.profile.botId,fixed.botId)
    assert.equal(Object.keys(ctx.tools).length,5)
    assert(!ctx.tools.peernode_send)
    assert.equal(ctx.tools.node_cua_read,undefined)
    stale=ctx.tools.node_cua_status
    const status=await stale()
    assert.equal(status.simulated,true)
    const run=await ctx.tools.node_cua_run({requestId:'first',instruction:'fixture',waitSeconds:0})
    const reply=await ctx.tools.node_cua_wait({runId:run.runId,waitSeconds:6})
    assert.equal(reply.evidence,'simulation')
    assert.equal(reply.verified,false)
    return reply.reply
  })
  const res=await bot.runCuaTask(request())
  assert.equal(res.reply,'模拟桌面回执 1')
  assert.equal(res.verified,false)
  assert.equal(res.simulated,true)
  assert.equal(res.toolCalls,3)
  assert.deepEqual(events.filter(e=>e!=='self'),['begin','node_cua_status','node_cua_run','node_cua_wait'])
  assert.equal(bot.store,null)
  await assert.rejects(stale(),{name:'AbortError'})
  await assert.rejects(bot.runCuaTask(request()),{code:'task_already_attempted'})
})

test('revocation during approval cannot dispatch. Request text and execution path cannot set authority',async()=>{
  let instance
  instance=make('dsh',async({tools})=>{
    await assert.rejects(tools.node_cua_run({requestId:'a',instruction:'x',mode:'desktop'}),{code:'invalid_arguments'})
    await tools.node_cua_run({requestId:'a',instruction:'x'})
  },{policy:{authorize:async approval=>{
    assert(Object.isFrozen(approval))
    if(approval.action==='node_cua_run'){
      assert(Object.isFrozen(approval.args))
      instance.proof.active=false
    }
    return true
  }}})
  await assert.rejects(instance.bot.runCuaTask(request({botId:'fake'})),{code:'invalid_task'})
  await assert.rejects(instance.bot.runCuaTask(request({expiresAt:1})),{code:'invalid_task'})
  await assert.rejects(instance.bot.runCuaTask(request()),{code:'bot_not_verified'})
})

test('no action on a denied task or a denied tool call',async()=>{
  const blocked=make()
  await assert.rejects(blocked.bot.runCuaTask(request({mode:'desktop'})),{code:'cua_denied'})
  const {bot}=make('freehand',async({tools})=>tools.node_cua_run({requestId:'a',instruction:'x'}),
    {policy:{authorize:async a=>a.action==='begin'}})
  await assert.rejects(bot.runCuaTask(request()),{code:'cua_denied'})
})

test('user abort revokes a still-running custom handler and blocks a second task in the same Bot',async()=>{
  const start=Promise.withResolvers()
  const ctl=new AbortController()
  let late
  const {bot}=make('codex',async({tools})=>{
    late=tools.node_cua_status
    start.resolve()
    return new Promise(()=>{})
  })
  const inFlight=bot.runCuaTask(request({signal:ctl.signal}))
  await start.promise
  await assert.rejects(bot.runCuaTask(request({taskId:'other'})),{code:'busy'})
  ctl.abort()
  await assert.rejects(inFlight,{code:'task_interrupted'})
  await assert.rejects(late(),{name:'AbortError'})
})

test('two Bots with identical names share the demo desktop but cannot exchange run IDs',async()=>{
  const gate=Promise.withResolvers(), release=Promise.withResolvers()
  const a=make('codex',async({tools})=>{
    const {runId}=await tools.node_cua_run({requestId:'x',instruction:'a',waitSeconds:0})
    gate.resolve(runId)
    await release.promise
    await tools.node_cua_stop({runId})
    return 'stop requested'
  })
  const b=make('dsh',async({tools})=>{
    const runId=await gate.promise
    await assert.rejects(tools.node_cua_stop({runId}),{code:'unknown_run'})
    await assert.rejects(tools.node_cua_wait({runId}),{code:'unknown_run'})
    await assert.rejects(tools.node_cua_run({requestId:'x',instruction:'b'}),{code:'busy'})
    return 'busy'
  },{binding:{botId:'native-fixture-B',peerId:peer('b')}})
  const running=a.bot.runCuaTask(request())
  await gate.promise
  try { const r=await b.bot.runCuaTask(request());assert.equal(r.outcome,'no_tool_call') }
  finally {release.resolve()}
  assert.equal((await running).outcome,'stop_checked')
})

test('native status under a simulated binding never sends a task',{skip:process.env.PEER_NODE_TEST_SKYDIVE!=='1'},async t=>{
  const {bot}=make('dsh',async({tools})=>{
    assert.deepEqual(Object.keys(tools),['node_cua_status'])
    const r=await tools.node_cua_status()
    assert.equal(r.desktopEnabled,false)
    assert.equal(r.state?.installed,true)
    t.diagnostic(JSON.stringify({probe:'metadata only',binding:'synthetic',version:r.state.version,composer:r.state.composer}))
    return 'status'
  },{policy:{authorize:async a=>a.mode==='status'}})
  assert.equal((await bot.runCuaTask(request({mode:'status'}))).outcome,'status_only')
})

test('expiry interrupts even a stalled authorization before runner execution',async()=>{
  const {bot}=make('dsh',deny,{policy:{authorize:async()=>new Promise(()=>{})}})
  await assert.rejects(bot.runCuaTask(request({expiresAt:Date.now()+200})),
    {code:'task_interrupted',interrupted:true,stoppedConfirmed:false})
})

test('changing the binding before a runner returns suppresses its result',async()=>{
  const fixture=make('dsh',async ({tools})=>{
    await tools.node_cua_status()
    fixture.node.ownerPeerId=peer('z')
    return 'result must be withheld'
  })
  await assert.rejects(fixture.bot.runCuaTask(request()),{code:'relay_mismatch'})
})
