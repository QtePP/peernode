import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, createDshIdentityHost, createDshIdentityPlugin } from '../dsh-identity-host.mjs'
import {desktopSource} from '../dsh-desktop.mjs'
import { openSessionBots } from '../peernode-local/session-bots/core.mjs'

function fixture(t) {
  const core = openSessionBots()
  t.after(() => core.close())
  const serverId = 'sample'
  const agents = new Map(), sessions = new Map(), records = new Map(), bindings = []
  const hooks = new Map(), contexts = new Map(), includes = new Set()
  const ctx = {
    agents, sessions,
    on(name, f) { assert(!hooks.has(name)); hooks.set(name,f); return () => hooks.delete(name) },
    effect(f) { t.after(f()) },
    systemPrompt: { context(spec) { contexts.set(spec.name,spec); return () => contexts.delete(spec.name) } },
    tools: {
      include(provider) { includes.add(provider); return () => includes.delete(provider) },
      getAll(agent) { return [...includes].flatMap(provider=>provider.getAll(agent)) },
      get(name,agent) { return ctx.tools.getAll(agent).find(t=>t.name===name) },
    },
  }
  function add(id, parent, bound=true) {
    const header = { id, cwd:'/sample', ...(parent ? { origin:'subagent',parentSession:parent.id } : {}) }
    const session = { id,header }
    const agent = { id,session,ctx }
    agents.set(id,agent); sessions.set(id,session)
    const input={ runtime:'dsh',workspace:header.cwd,sessionId:id }
    const {sid,revision}=core.record({ ...input,event:'created',parentSessionId:parent?.id })
    const address=bound ? 'n_'+id[0].repeat(43) : undefined
    if(bound) {
      core.observeAddress(sid,{serverId,address})
      bindings.push({ sid,revision,serverId,address,runtime:'dsh',source:'session',kind:'agent' })
    }
    records.set(agent,{ ...input, sid,address,parentSessionId:parent?.id })
    return agent
  }
  const root=add('root'),target=add('target',root),sibling=add('sibling',root),leaf=add('leaf',target)
  const live=()=>({ serverId,native:new Map([...records.values()].map(row=>[row.sid,row])) })
  let releases=0
  const resolve = agent => {
    const {sid,runtime,workspace,sessionId,address}=records.get(agent)
    return { core,sid,live, current:()=>({runtime,workspace,sessionId,serverId,bindings:address?bindings:[]}),
      dispose:()=>releases++ }
  }
  const mount = opts => apply(ctx,{identityHost:createDshIdentityHost({resolve,...opts})})
  return {ctx,root,target,sibling,leaf,core,add,records,resolve,bindings,contexts,hooks,includes,mount,
    releases:()=>releases}
}

test('DSH late first address: temporary native prompt then independent first signed child query and verified Team',async t=>{
  const f=fixture(t),{ctx,root,target}=f,me=f.records.get(target)
  const row=agent=>({id:agent.id,address:f.records.get(agent).address,parent:agent.session.header.parentSession??null})
  let probe={sid:me.sid,serverId:'sample',members:[row(root)],pending:false}
  let reads=0
  const src=desktopSource({...me,project:'/sample'},async()=>{reads++;return probe},async()=>{})
  ctx.agentTeams={isEnabled:()=>true}
  ctx.subagents={rootOf:()=>root,listDescendants:async()=>[
    {kind:'child',id:target.id,parentId:root.id,mode:'continuable',activity:'running'}]}
  const h=f.mount({resolve:()=>src,allowTeam:()=>true})
  t.after(()=>h.dispose())
  f.hooks.get('agent/created')({agent:target})
  const declared=ctx.tools.get('peernode_self',target)
  await h.refresh(target)
  const preview=h.renderContext(target)
  assert(preview.includes('local-only')&&preview.includes('pending')&&preview.includes('本人只读视图 v2'))
  assert(preview.includes(me.sid.slice(0,12))&&preview.includes(f.records.get(root).sid.slice(0,12)))
  assert.equal(reads,1)
  assert.equal(src.provisional(),true)
  assert.equal(src.core.restore(me.sid).peerRef,null)
  probe={...probe,members:[row(root),row(target)]}
  const result=await declared.execute({},{agent:target})
  assert.equal(reads,3)
  assert.equal(result.sid,me.sid)
  assert.equal(result.bindingStatus,'bound')
  assert.equal(result.lineage.nativeParentSid,f.records.get(root).sid)
  assert.equal(result.lineage.creatorSid,null)
  assert.equal(result.teams.nativeStatus,'verified')
  assert.equal(result.teams.native[0].size,2)
  assert.equal(result.teams.native[0].role,'teammate')
  assert.equal(result.grantsExecution,false)
  assert.equal(src.provisional(),false)
  probe={...probe,members:[row(root),{...row(target),address:'n_'+'w'.repeat(43)}]}
  await assert.rejects(declared.execute({},{agent:target}),/DSH_BINDING_CHANGED/)
  assert.equal(ctx.tools.get('peernode_self',target),undefined)
})

test('bound agent, no assignment, pre-step tool visibility; same-session source isolated from siblings', async t=>{
  const f=fixture(t), {ctx,target,sibling,leaf,root}=f
  const before=f.core.snapshot()
  const h=f.mount()
  f.hooks.get('agent/created')({agent:target})
  const prompt=f.contexts.get('peernode:identity')
  assert.equal(prompt.interpolate,false)
  assert.deepEqual(ctx.tools.getAll(target).map(d=>d.name),['peernode_self','peernode_team'])
  for(const agent of [undefined,root,sibling,leaf]) {
    assert.deepEqual(ctx.tools.getAll(agent),[])
    assert.equal(prompt.text({agent}),'')
  }
  assert.equal(prompt.text({agent:target,scope:root}),'')
  const text=prompt.text({agent:target,scope:target,session:target.session})
  assert(text.includes(f.records.get(target).sid.slice(0,12)))
  assert(!text.includes('/sample'))
  const tool=ctx.tools.get('peernode_self',target)
  const self=await tool.execute({},{agent:target,toolStep:{agent:target,declarations:[tool]}})
  assert.equal(self.role,null)
  assert.equal(self.teams.nativeStatus,'unavailable')
  assert.equal(self.grantsExecution,false)
  assert.equal(self.lineage.nativeParentSid,f.records.get(root).sid)
  assert.equal(self.lineage.creatorSid,null)
  assert.deepEqual(self.lineage.children,[f.records.get(leaf).sid])
  await assert.rejects(tool.execute({sid:f.records.get(root).sid},{agent:target}))
  await assert.rejects(tool.execute({},{agent:sibling}),/WRONG_DSH_AGENT/)
  await assert.rejects(tool.execute({},{agent:target,toolStep:{agent:target,declarations:[]}}),/NOT_IN_STEP/)
  await assert.rejects(ctx.tools.get('peernode_team',target).execute({action:'invite'},{agent:target}))
  assert.deepEqual(f.core.snapshot(),before)
  f.hooks.get('agent/status')({agent:target,status:'idle'})
  assert.equal(f.releases(),1)
  assert.equal(ctx.tools.getAll(target).length,0)
  await assert.rejects(tool.execute({},{agent:target}),/CLOSED|结束/)
  f.hooks.get('agent/status')({agent:target,status:'running'})
  assert.equal(ctx.tools.getAll(target).length,2)
  f.hooks.get('agent/disposed')({agent:target})
  assert.equal(f.releases(),2)
  h.dispose()
  assert.equal(f.contexts.size+f.hooks.size+f.includes.size,0)
})

test('unbound native source stays local; wrong parent, workspace, or missing authority never accepted',async t=>{
  const f=fixture(t)
  const unknown=f.add('unknown',undefined,false)
  const h=f.mount({resolve:a=>a===f.sibling?null:f.resolve(a)})
  await h.refresh(unknown)
  assert.equal((await f.ctx.tools.get('peernode_self',unknown).execute({},{agent:unknown})).bindingStatus,'local-only')
  assert.equal((await h.refresh(f.sibling)).status,'unavailable')
  f.target.session.header.parentSession=f.sibling.id
  await assert.rejects(h.refresh(f.target),/WRONG_DSH_PARENT/)
  f.target.session.header.parentSession=f.root.id
  f.target.session.header.cwd='/other'
  await assert.rejects(h.refresh(f.target),/WRONG_DSH_SOURCE/)
  assert.equal(f.ctx.tools.getAll(f.target).length,0)
  assert.equal(h.renderContext(f.target),'')
  assert.throws(()=>apply(f.ctx,{identityHost:{attach(){}},sessionHost:{}}),/INVALID_IDENTITY_HOST/)
  assert.throws(()=>apply(f.ctx,{identityHost:{attach(){}},autoConnect:true}),/INVALID_IDENTITY_HOST/)
})

test('Desktop Team uses only live continuable roster; disabled mode hides old projections',async t=>{
  const f=fixture(t)
  let on=true
  f.ctx.agentTeams={isEnabled:()=>on}
  f.ctx.subagents={rootOf:()=>f.root, listDescendants:async()=>[
    {id:f.target.id,parentId:f.root.id,kind:'child',mode:'continuable',activity:'running'},
    {id:f.sibling.id,parentId:f.root.id,kind:'child',mode:'single',activity:'running'},
  ]}
  const h=f.mount({allowTeam:a=>a===f.target})
  f.hooks.get('agent/created')({agent:f.target})
  assert.equal(await f.hooks.get('agent/pre-step')({agent:f.target},()=>42),42)
  const query=()=>f.ctx.tools.get('peernode_team',f.target).execute({action:'list'},{agent:f.target})
  const {native,grantsExecution,nativeStatus}=await query()
  assert.equal(nativeStatus,'verified')
  assert.match(h.renderContext(f.target),/verified/)
  assert.deepEqual(native.map(m=>[m.source,m.role,m.size]),[['dsh','teammate',2]])
  assert.equal(grantsExecution,false)
  on=false
  f.hooks.get('session/event')(f.root.session,{type:'team/mode'})
  assert.equal(h.renderContext(f.target),'')
  assert.equal((await query()).nativeStatus,'disabled')
  assert.deepEqual((await query()).native,[])
  assert.equal((await h.refresh(f.target)).status,'disabled')
  assert.deepEqual((await query()).native,[])
  assert.equal(f.core.lineage(f.records.get(f.target).sid).nativeParentSid,f.records.get(f.root).sid)
  assert.equal(f.core.lineage(f.records.get(f.target).sid).creatorSid,null)
})

test('experimental roster ignores provisioning; availability rechecked after awaiting a tool',async t=>{
  const f=fixture(t)
  f.ctx.agentTeams={membership:()=>({id:f.root.id,root:f.root,role:'teammate'}),
    listMembers:()=>[{id:f.root.id,role:'lead',status:'running'},
      {id:f.target.id,role:'teammate',status:'inactive'},
      {id:f.sibling.id,role:'teammate',status:'provisioning'}]}
  let active=true
  const h=f.mount({available:()=>active,allowTeam:()=>true})
  assert.equal((await h.refresh(f.target)).count,2)
  const tool=f.ctx.tools.get('peernode_self',f.target)
  const result=tool.execute({},{agent:f.target})
  active=false
  await assert.rejects(result)
  assert.equal(f.ctx.tools.getAll(f.target).length,0)
  assert.equal(h.renderContext(f.target),'')
})

test('role change, duplicate tool or replaced agent cannot obtain another agent’s view',async t=>{
  const f=fixture(t)
  const reserved={name:'peernode_team'}
  f.ctx.tools.include({getAll:()=>[reserved]})
  const h=f.mount()
  await h.refresh(f.root)
  assert.equal(f.ctx.tools.get('peernode_team',f.root),reserved)
  assert.equal(f.ctx.tools.getAll(f.root).length,2)
  const old=f.ctx.tools.get('peernode_self',f.root)
  f.core.assign(f.records.get(f.root).sid,{role:'revised'},1)
  await assert.rejects(old.execute({},{agent:f.root}))
  assert.equal(h.renderContext(f.root),'')
  f.ctx.agents.set(f.root.id,{...f.root})
  await assert.rejects(h.refresh(f.root),/WRONG_DSH_AGENT/)
  assert.equal(f.ctx.tools.getAll(f.root).length,1)
})

test('a late Team response cannot write the native roster after disposal', async t=>{
  const f=fixture(t)
  const delay=Promise.withResolvers()
  f.ctx.agentTeams={isEnabled:()=>true}
  f.ctx.subagents={rootOf:()=>f.root,listDescendants:()=>delay.promise}
  const h=f.mount({allowTeam:()=>true})
  const observing=h.refresh(f.root)
  f.hooks.get('agent/disposed')({agent:f.root})
  delay.resolve([])
  await assert.rejects(observing)
  assert.deepEqual(f.core.teams(f.records.get(f.root).sid).native,[])
  assert.equal(h.renderContext(f.root),'')
})

test('newer SDK conditional activation pins the Agent and requires the same definition in its admitted toolSet', async t=>{
  const f=fixture(t)
  const entries=new Map()
  f.ctx.tools={
    get:name=>entries.get(name)?.definition,
    resolve(){throw Error('host owns the step')},
    register(definition,{when}){
      assert.equal(entries.has(definition.name),false)
      entries.set(definition.name,{definition,when})
      return ()=>entries.delete(definition.name)
    },
  }
  const h=f.mount()
  await h.refresh(f.target)
  const {definition,when}=entries.get('peernode_self')
  assert.equal(when({agent:f.target}),true)
  assert.equal(when({agent:f.sibling}),false)
  const scope={view:()=>new Map([['peernode_self',definition]])}
  const result=await definition.execute({},{agent:f.target,toolSet:scope})
  assert.equal(result.sid,f.records.get(f.target).sid)
  const replaced={view:()=>new Map([['peernode_self',{...definition}]])}
  await assert.rejects(definition.execute({},{agent:f.target,toolSet:replaced}),/TOOL_NOT_IN_STEP/)
  h.dispose()
  assert.equal(entries.size,0)
  assert.equal(when({agent:f.target}),false)
})

test('a stale binding or a failed post-call refresh cannot reveal the result or revive old handles', async t=>{
  for(const reason of ['denied','exception','binding','local-promotion']) {
    const f=fixture(t),local=reason==='local-promotion'
    const subject=local?f.add('unknown',null,false):f.root
    let refreshes=0,reads=0
    const h=f.mount({resolve:agent=>{
      const source=f.resolve(agent)
      return {...source,
        current(){reads++;return source.current()},
        valid:()=>true,
        async refresh({agent:actor,signal}){
          signal.throwIfAborted()
          assert.equal(actor,agent)
          if(++refreshes!==3)return true
          if(reason==='exception') throw Error('SOURCE_UNAVAILABLE')
          if(reason==='binding') f.bindings[0].revision++
          if(local)f.core.observeAddress(source.sid,{serverId:'sample',address:'n_'+'u'.repeat(43)})
          return reason!=='denied'
        }}
    }})
    await h.refresh(subject)
    const tool=f.ctx.tools.get('peernode_self',subject)
    assert(tool)
    assert.match(h.renderContext(subject),/sidPrefix/)
    await assert.rejects(tool.execute({},{agent:subject}))
    assert.equal(refreshes,3)
    assert.equal(reads,reason==='exception'||reason==='denied'?3:4)
    assert.equal(h.renderContext(subject),'')
    assert.deepEqual(f.ctx.tools.getAll(subject),[])
    await assert.rejects(tool.execute({},{agent:subject}))
    assert.equal(refreshes,3)
    assert.equal(f.releases(),1)
  }
})

test('revocation during a refresh drops the cold snapshot; old definitions cannot query siblings',async t=>{
  const f=fixture(t)
  let valid=true,reads=0,checks=0
  const delay=Promise.withResolvers()
  const h=f.mount({resolve:agent=>{
    const source=f.resolve(agent)
    return {...source,valid:()=>valid,current(){reads++;return source.current()},
      async refresh(){return ++checks===1?true:delay.promise}}
  }})
  await h.refresh(f.target)
  const tool=f.ctx.tools.get('peernode_self',f.target)
  assert.equal(reads,2)
  assert.equal(checks,1)
  const output=tool.execute({},{agent:f.target})
  valid=false
  assert.equal(h.renderContext(f.target),'')
  assert.deepEqual(f.ctx.tools.getAll(f.target),[])
  delay.resolve(true)
  await assert.rejects(output)
  valid=true
  assert.equal(reads,2)
  assert.equal(h.renderContext(f.target),'')
  await assert.rejects(tool.execute({},{agent:f.target}))
  assert.equal(checks,2)
})

test('on a denied pre-step refresh, the normal step continues without identity or mounted tools',async t=>{
  const f=fixture(t)
  let called=0
  const h=f.mount({resolve:agent=>({...f.resolve(agent),async refresh(){called++;return false}})})
  f.hooks.get('agent/created')({agent:f.root})
  assert.equal(h.renderContext(f.root),'')
  const tool=f.ctx.tools.get('peernode_self',f.root)
  assert.equal(await f.hooks.get('agent/pre-step')({agent:f.root},()=>42),42)
  assert.equal(called,1)
  assert.equal(h.renderContext(f.root),'')
  assert.deepEqual(f.ctx.tools.getAll(f.root),[])
  await assert.rejects(tool.execute({},{agent:f.root}))
})

test('deferPin advertises only schemas until the first awaited native binding is verified', async t=>{
  const f=fixture(t), agent=f.target
  const source=f.resolve(agent)
  const first=Promise.withResolvers()
  let ready=false, resolves=0, refreshes=0
  const core={...f.core,resolveSelf(input) {
    resolves++
    assert.equal(ready,true,'no self authority before native verification')
    return f.core.resolveSelf(input)
  }}
  const h=f.mount({resolve:()=>({...source,core,deferPin:true,
    // Native handle is known immediately. A matching signature is not
    // available to this mount until the asynchronous lookup succeeds.
    current:()=>ready?source.current():{...source.current(),projection:'pending',bindings:[]},
    async refresh({agent:caller,signal}) {
      assert.equal(caller,agent)
      signal.throwIfAborted()
      if (++refreshes===1) ready=await first.promise
      return ready
    },
  })})
  f.hooks.get('agent/created')({agent})
  const query=f.ctx.tools.get('peernode_self',agent)
  assert.deepEqual(f.ctx.tools.getAll(agent).map(d=>d.name),['peernode_self','peernode_team'])
  const prompt=f.contexts.get('peernode:identity')
  assert.equal(prompt.text({agent}),'')
  assert.equal(resolves,0)
  assert.equal(refreshes,0)
  const step=f.hooks.get('agent/pre-step')({agent},()=>prompt.text({agent}))
  assert.equal(refreshes,1)
  assert.equal(h.renderContext(agent),'')
  assert.equal(resolves,0)
  assert.equal(f.ctx.tools.get('peernode_self',agent),query)
  first.resolve(true)
  const text=await step
  assert(text.includes(source.sid.slice(0,12)))
  assert(text.includes('"bindingStatus":"bound"'))
  assert(!text.includes(f.records.get(f.sibling).sid.slice(0,12)))
  const reply=await query.execute({},{agent,toolStep:{agent,declarations:[query]}})
  assert.equal(reply.sid,source.sid)
  assert.equal(reply.peerRef,f.core.restore(source.sid).peerRef)
  assert.equal(reply.lineage.nativeParentSid,f.records.get(f.root).sid)
  assert.equal(reply.role,null)
  assert.equal(reply.grantsExecution,false)
  assert.equal(refreshes,3)
  f.hooks.get('agent/disposed')({agent})
  assert.equal(f.releases(),1)
  assert.equal(h.renderContext(agent),'')
  await assert.rejects(query.execute({},{agent}))
})

test('deferPin requires refresh and rejects denied, failed, ambiguous or mismatched initial bindings',async t=>{
  for (const reason of ['missing','denied','error','other','duplicate','changed-address']) {
    const f=fixture(t), agent=f.root
    const source=f.resolve(agent)
    let verified=false
    const refresh=async()=>{
      if(reason==='error') throw Error('NO_NATIVE_DATA')
      verified=true
      return reason!=='denied'
    }
    const h=f.mount({resolve:()=>({...source,deferPin:true,refresh:reason==='missing'?undefined:refresh,
      current() {
        const input=source.current()
        if (!verified) return input
        if (reason==='other') return f.resolve(f.sibling).current()
        if (reason==='duplicate') return {...input,bindings:[...input.bindings,input.bindings[0]]}
        if (reason==='changed-address') return {...input,bindings:[{...input.bindings[0],address:'n_'+'x'.repeat(43)}]}
        return input
      },
    })})
    if (reason==='missing') await assert.rejects(h.refresh(agent),/MISSING_IDENTITY_PREPARATION/)
    else {
      f.hooks.get('agent/created')({agent})
      const old=f.ctx.tools.get('peernode_self',agent)
      assert(old)
      await assert.rejects(h.refresh(agent))
      await assert.rejects(old.execute({},{agent}))
    }
    assert.equal(f.releases(),1)
    assert.equal(h.renderContext(agent),'')
    assert.deepEqual(f.ctx.tools.getAll(agent),[])
  }
})

test('deferPin cannot activate via an old tool after mid-refresh revocation or disposal', async t=>{
  for (const reason of ['revoke','dispose','replace']) {
    const f=fixture(t), agent=f.target
    const first=Promise.withResolvers()
    let valid=true,checks=0
    const h=f.mount({resolve:()=>({...f.resolve(agent),deferPin:true,valid:()=>valid,
      async refresh(){checks++;return first.promise},
    })})
    f.hooks.get('agent/created')({agent})
    const old=f.ctx.tools.get('peernode_self',agent)
    const result=old.execute({},{agent})
    assert.equal(checks,1)
    assert.equal(h.renderContext(agent),'')
    if(reason==='dispose') f.hooks.get('agent/disposed')({agent})
    else if(reason==='replace') f.ctx.agents.set(agent.id,{...agent})
    else valid=false
    first.resolve(true)
    await assert.rejects(result)
    valid=true
    assert.equal(f.releases(),1)
    assert.deepEqual(f.ctx.tools.getAll(agent),[])
    await assert.rejects(old.execute({},{agent}))
    assert.equal(checks,1)
    assert.equal(h.renderContext(agent),'')
  }
})

test('deferPin first verified local-only identity cannot later be promoted on the same mount',async t=>{
  const f=fixture(t),agent=f.add('unknown',null,false)
  const source=f.resolve(agent)
  const binding={sid:source.sid,serverId:'sample',address:'n_'+'u'.repeat(43),runtime:'dsh',
    revision:1,kind:'agent',source:'session'}
  let upgraded=false
  const h=f.mount({resolve:()=>({...source,deferPin:true,
    current:()=>({...source.current(),bindings:upgraded?[binding]:[]}),async refresh(){return true},
  })})
  await h.refresh(agent)
  const old=f.ctx.tools.get('peernode_self',agent)
  assert.equal((await old.execute({},{agent})).bindingStatus,'local-only')
  f.core.observeAddress(source.sid,{serverId:binding.serverId,address:binding.address})
  upgraded=true
  await assert.rejects(h.refresh(agent))
  assert.equal(f.releases(),1)
  assert.equal(h.renderContext(agent),'')
  await assert.rejects(old.execute({},{agent}))
  assert.deepEqual(f.ctx.tools.getAll(agent),[])
})

test('deferPin may discover a signed address during the initial probe before pinning a tool instance',async t=>{
  const f=fixture(t),agent=f.add('unverified',f.root,false)
  const source=f.resolve(agent)
  const binding={sid:source.sid,serverId:'sample',address:'n_'+'u'.repeat(43),runtime:'dsh',
    revision:1,kind:'agent',source:'session'}
  const first=Promise.withResolvers()
  let linked=false
  const h=f.mount({resolve:()=>({...source,deferPin:true,
    current:()=>({...source.current(),projection:linked?'native-snapshot':'pending',
      bindings:linked?[binding]:[]}),
    async refresh(){
      if(!linked){
        await first.promise
        f.core.observeAddress(source.sid,{serverId:binding.serverId,address:binding.address})
        linked=true
      }
      return true
    },
  })})
  f.hooks.get('agent/created')({agent})
  const old=f.ctx.tools.get('peernode_self',agent)
  const firstStep=h.refresh(agent)
  assert.equal(h.renderContext(agent),'')
  assert.equal(f.core.restore(source.sid).peerRef,null)
  first.resolve()
  await firstStep
  const answer=await old.execute({},{agent})
  assert.equal(answer.bindingStatus,'bound')
  assert.equal(answer.projection,'native-snapshot')
  assert.equal(answer.sid,source.sid)
  assert.equal(answer.lineage.nativeParentSid,f.records.get(f.root).sid)
  assert.equal(answer.peerRef,f.core.restore(source.sid).peerRef)
  assert.equal(answer.grantsExecution,false)
  assert(h.renderContext(agent).includes(source.sid.slice(0,12)))
  h.dispose()
  assert.equal(f.releases(),1)
})
