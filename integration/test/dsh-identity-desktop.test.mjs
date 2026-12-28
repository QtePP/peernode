// Read a copy of the Cordis / DSH tool service without booting a user Profile.
// Only the registries and scopes are real. Agent handles and team events are fixtures.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { desktopRegistry, skipDesktop } from '../tools/desktop-runtime.mjs'
import { createDshIdentityPlugin } from '../dsh-identity-host.mjs'
import { openSessionBots } from '../peernode-local/session-bots/core.mjs'

test('DSH registry exposes two read-only tools to the exact idle-to-running Agent', { skip: skipDesktop }, async t => {
  const { Context, createScope, scopeOf, Tools, native, version } = await desktopRegistry()
  const ctx = new Context(), agents=new Map(), sessions=new Map(), scopes=[]
  const core=openSessionBots()
  t.after(async()=>{
    for(const scope of scopes.reverse()) await scope.dispose()
    await ctx.fiber.dispose()
    core.close()
  })
  let project,provider
  ctx.provide('agents',agents)
  ctx.provide('sessions',sessions)
  ctx.provide('systemPrompt',{
    tools:fn=>{project=fn},
    context:entry=>{ provider=entry;return ()=>{provider=undefined} },
  })
  await ctx.plugin(Tools)
  await ctx.plugin(native)
  function actor(id,parent) {
    const session={id,header:{cwd:'/isolated',id,...(parent?{origin:'subagent',parentSession:parent.id}:{})}}
    const agent={id,session}
    const scope=createScope(ctx,agent,{parent})
    agent.ctx=scope.ctx
    scopes.push(scope)
    agents.set(id,agent)
    sessions.set(id,session)
    return agent
  }
  const parent=actor('parent'),target=actor('target',parent),sibling=actor('other',parent),child=actor('nested',target)
  const source={runtime:'dsh',workspace:'/isolated',sessionId:target.id}
  const p=core.record({...source,sessionId:parent.id,event:'created'})
  const {sid}=core.record({...source,event:'created',parentSessionId:parent.id})
  let active=true, disposed=0, current=0,refresh=0,lineage=0
  const scoped={...core,lineage:id=>{lineage++;return core.lineage(id)}}
  await ctx.plugin(createDshIdentityPlugin({
    scopeOf, available:()=>active,
    resolve:agent=>agent!==target?null:{
      core:scoped,sid,valid:()=>true,
      current(){current++;return {...source,bindings:[]}},
      async refresh(){refresh++;return true},
      dispose:()=>disposed++,
    },
  }))
  ctx.emit('agent/created',{agent:target})
  ctx.emit('agent/status',{agent:target,status:'running'})
  const names=agent=>project({scope:agent}).schemas.map(d=>d.name)
  await ctx.waterfall('agent/pre-step',{agent:target,signal:new AbortController().signal},async()=>({kind:'enter'}))
  assert.deepEqual(names(target),['peernode_self','peernode_team'])
  for(const other of [undefined,parent,sibling,child]) {
    assert.deepEqual(names(other),[])
    assert.equal(provider.text({agent:other}),'')
  }
  const fact=provider.text({agent:target,session:target.session,scope:target})
  assert(fact.includes(sid.slice(0,12)))
  assert(fact.includes(p.sid.slice(0,12)))
  const tool=ctx.tools.get('peernode_self',target)
  const before={current,refresh,lineage}
  for(let i=0;i<500;i++){
    assert.equal(ctx.tools.get('peernode_self',target),tool)
    assert.equal(ctx.tools.getAll(target).length,2)
    assert.equal(provider.text({agent:target}),fact)
  }
  assert.deepEqual({current,refresh,lineage},before)
  t.diagnostic(JSON.stringify({toolsVersion:version,hotReads:1500,current:current-before.current,
    refresh:refresh-before.refresh,lineage:lineage-before.lineage}))
  const info=await tool.execute({}, {agent:target})
  assert.deepEqual({current,refresh,lineage},{current:before.current+2,refresh:before.refresh+2,lineage:before.lineage+1})
  assert.equal(info.sid,sid)
  assert.equal(info.role,null)
  assert.equal(info.grantsExecution,false)
  await assert.rejects(tool.execute({}, {agent:sibling}),/WRONG_DSH_AGENT/)
  active=false
  assert.deepEqual(names(target),[])
  assert.equal(provider.text({agent:target}),'')
  await assert.rejects(tool.execute({}, {agent:target}))
  active=true
  ctx.emit('agent/status',{agent:target,status:'idle'})
  assert.equal(disposed,1)
  assert.deepEqual(names(target),[])
  await assert.rejects(tool.execute({}, {agent:target}))
  ctx.emit('agent/status',{agent:target,status:'running'})
  assert.equal(names(target).length,2)
  const later={ name:'peernode_self',description:'collision',parameters:{},
    output:{schema:{},render:()=>[]},execute:async()=>({}) }
  const displaced=ctx.tools.get(later.name,target)
  const remove=ctx.tools.register(later)
  assert.equal(ctx.tools.get('peernode_self',target),later)
  await assert.rejects(displaced.execute({},{agent:target}))
  assert.equal(provider.text({agent:target}),'')
  remove()
  ctx.emit('agent/disposed',{agent:target})
  assert.equal(disposed,2)
  assert.deepEqual(names(target),[])
})
