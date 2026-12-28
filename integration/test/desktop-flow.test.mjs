// Isolated Cordis, DSH scope, tool service and registry. Isolated actor,
// task transport and turn result. This never opens the Desktop profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import { desktopRegistry, skipDesktop } from '../tools/desktop-runtime.mjs'
import { ports, task, hint } from './ports.mjs'

test('DSH role tool → scoped mailbox → SQLite → Desktop-scoped child tools → independent review', { skip: skipDesktop }, async t=>{
  const { Context, createScope, scopeOf, Tools, native, version } = await desktopRegistry()
  const s=ports(t,{child:true})
  const ctx=new Context(),scopes=[],agents=new Map(),sessions=new Map()
  let project
  t.after(async()=>{for(const scope of scopes.reverse())await scope.dispose();await ctx.fiber.dispose()})
  ctx.provide('agents',agents)
  ctx.provide('sessions',sessions)
  ctx.provide('systemPrompt',{tools:fn=>{project=fn}})
  await ctx.plugin(Tools)
  await ctx.plugin(native)
  function make(id,parent){
    const session={id,header:{cwd:'/joint',id,...(parent?{origin:'subagent',parentSession:parent.id}:{})}}
    const agent={id,session}
    const scope=createScope(ctx,agent,{parent})
    agent.ctx=scope.ctx
    scopes.push(scope)
    agents.set(id,agent)
    sessions.set(id,session)
    return agent
  }
  const parent=make('actor-0'), target=make('actor-1',parent), sibling=make('actor-2'), descendant=make('nested',target)
  const sender=s.bind(0,ctx)
  const {invoke}=s.plugin(sender)
  const first=await invoke(0,{...task,to:target.id})
  const same=await sender.mailbox.dispatch({...task,toSid:s.members[1].sid})
  assert.equal(first.message.id,same.messageId)
  assert.equal(same.duplicate,true)
  assert.deepEqual(s.packets[0],s.packets[1])
  assert.equal(s.letters.length,1)
  const enabled=new Set(['peernode_self','peernode_recall','peernode_remember','peernode_dispatch','peernode_role_order'])
  let mounted,escaped,turns=0,parentLive=false,revokeAlias=false
  const receiver=s.bind(1,ctx,{
    authorize:q=>{
      if(revokeAlias && q.action==='dispatch') enabled.delete('peernode_role_order')
      return ['execute','pending','receive','discover','dispatch'].includes(q.action)
    },
    capabilities:{available:name=>enabled.has(name),authorize:q=>enabled.has(q.action)},
    resolveNative:row=>({...row,status:'idle',archived:false,parentLive,parentSessionId:parent.id}),
    native:{scopeOf,resolveAgent:()=>target,async followChild({effectId,text,target:resolved}){
      turns++
      assert.equal(resolved.parentSessionId,parent.id)
      assert.equal(resolved.sessionId,target.id)
      assert.ok(text.includes(task.task) && text.includes('peernode_role_order'))
      mounted=project({scope:target}).schemas.map(d=>d.name)
      assert.deepEqual(mounted.sort(),[...enabled].sort())
      for(const who of [parent,sibling,descendant,undefined]) assert.equal(ctx.tools.getAll(who).length,0)
      escaped=ctx.tools.get('peernode_self',target)
      assert.equal((await escaped.execute({},{agent:target})).sid,s.members[1].sid)
      await assert.rejects(escaped.execute({},{agent:parent}),/WRONG_AGENT/)
      const write=ctx.tools.get('peernode_remember',target)
      await write.execute({kind:'progress',summary:'Scoped registry verified',eventId:'registry-check'},{agent:target})
      const next=ctx.tools.get('peernode_role_order',target)
      const outgoing=await next.execute({to:s.members[2].sid,taskId:'second-step',role:'Specialist',
        task:'Check references'},{agent:target})
      assert.equal(outgoing.toSid,s.members[2].sid)
      assert.equal(outgoing.executionConfirmed,false)
      revokeAlias=true
      await assert.rejects(next.execute({to:s.members[2].sid,taskId:'must-not-dispatch',role:'Specialist',
        task:'Revoked during approval'},{agent:target}),/TOOL_NOT_IN_STEP/)
      await assert.rejects(next.execute({},{agent:target}),/TOOL_NOT_IN_STEP/)
      return {completed:true,sessionId:target.id,effectId,reply:'isolated result'}
    }}
  })
  const ticket=await receiver.mailbox.receiveHint(hint(first))
  assert.equal(ticket.delegation,'recorded')
  assert.equal(ticket.order.state,'queued')
  assert.equal(ticket.executionConfirmed,false)
  assert.deepEqual(s.events,['stored','acked'])
  await assert.rejects(receiver.mailbox.receiveHint(hint(first)),/NO_MATCHING_ORDER/)
  await assert.rejects(receiver.run(ticket),/PARENT_REQUIRED/)
  assert.equal(turns,0)
  parentLive=true
  const result=await receiver.run(ticket)
  assert.equal(result.status,'submitted')
  assert.equal(result.order.state,'review')
  assert.equal(turns,1)
  assert.equal(ctx.tools.getAll(target).length,0)
  await assert.rejects(escaped.execute({},{agent:target}),/TOOL_SCOPE_CLOSED/)
  assert.equal((await receiver.run(ticket)).status,'unclaimed')
  assert.equal(turns,1)
  assert.equal(s.letters.length,2)
  assert.equal(s.core.delegations(s.members[1].sid).length,2)
  const context=s.core.contextFor(s.members[1].sid,{taskId:ticket.order.key+'.1'})
  assert.equal(context.latest.summary,'Scoped registry verified')
  assert.equal(s.core.contextFor(s.members[0].sid).latest,null)
  const ledger=s.desks[1].ledger
  assert.throws(()=>ledger.review({...result.order,reviewer:s.members[1].sid},true))
  const accepted=ledger.review({...result.order,reviewer:s.members[2].sid},true)
  assert.equal(accepted.state,'ready')
  t.diagnostic(JSON.stringify({toolsVersion:version,original:1,retryDuplicates:1,turns,
    mounted,remaining:0,sibling:0,child:0,ledger:accepted.state,modelCalled:false,externalDelivery:false}))
})
