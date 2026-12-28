// Isolated DSH AgentLoop with a scripted LLM adapter. Never opens the
// user profile or persistence and requires no credentials, write or network access.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadDesktopModules, skipDesktop } from '../tools/desktop-runtime.mjs'
import { createDshIdentityPlugin } from '../dsh-identity-host.mjs'
import { openSessionBots } from '../peernode-local/session-bots/core.mjs'

const services = [
  'cordis', 'dsh-session', 'dsh-scope', 'dsh-session-data-persisted', 'dsh-session-store',
  'dsh-session-projection', 'dsh-agent', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools',
  'dsh-tool-registry-native', 'dsh-agent-loop',
]

for (const withTeam of [false, true]) test(
  'Desktop AgentLoop exposes unassigned '+(withTeam ? 'Team root' : 'local-only session')+
    ' on the first request and resolves a scripted self call', { skip: skipDesktop }, async t=>{
  const libs=await loadDesktopModules(services)
  const {Context}=libs.get('cordis')
  const {SessionId}=libs.get('dsh-session')
  const {LlmAdapter,createUserMessage,ToolCallId}=libs.get('dsh-llm')
  const ctx=new Context()
  const core=openSessionBots()
  t.after(async()=>{await ctx.fiber.dispose();core.close()})
  for(const name of ['dsh-session-data-persisted','dsh-session-store','dsh-session-projection',
    'dsh-agent','dsh-llm','dsh-system-prompt','dsh-tools','dsh-tool-registry-native','dsh-agent-loop']) {
    const mod=libs.get(name)
    await ctx.plugin(mod.default??mod,{})
  }
  const sessionId=SessionId('desktop-loop-p0')
  const source={runtime:'dsh',sessionId,workspace:'/isolated'}
  const {sid}=core.record({...source,event:'created'})
  const serverId='isolated',address='n_'+'d'.repeat(43),bindings=[]
  if(withTeam) {
    core.observeAddress(sid,{address,serverId})
    bindings.push({sid,address,serverId,kind:'agent',source:'session',runtime:'dsh'})
    // Minimal Team services borrowed by the real AgentLoop.
    ctx.provide('agentTeams',{isEnabled:agent=>agent.id===sessionId})
    ctx.provide('subagents',{rootOf:agent=>agent,listDescendants:async()=>[]})
  }
  const live=()=>({serverId,native:new Map([[sid,{...source,address}]])})
  const counts={current:0,refresh:0,lineage:0}
  const scoped={...core,lineage:id=>{counts.lineage++;return core.lineage(id)}}
  await ctx.plugin(createDshIdentityPlugin({
    scopeOf:libs.get('dsh-scope').scopeOf,
    resolve:agent=>agent.id===sessionId ? {
      core:scoped,sid,live,valid:()=>true,
      current(){counts.current++;return {...source,serverId,bindings}},
      async refresh({agent:caller,signal}){
        counts.refresh++
        assert.equal(caller,agent)
        assert.equal(signal.aborted,false)
        return true
      },
    } : null,
    allowTeam:()=>withTeam,
  }))
  const requests=[]
  class Scripted extends LlmAdapter {
    async *stream(options) {
      requests.push(options)
      if(requests.length===1) {
        yield {type:'block-start',index:0,blockType:'tool-call'}
        yield {type:'block-end',index:0,block:{type:'tool-call',id:ToolCallId('qa-1'),
          name:'peernode_self',arguments:'{}'}}
        yield {type:'finish',reason:{kind:'tool-calls'}}
      } else {
        yield {type:'block-start',index:0,blockType:'text'}
        yield {type:'block-end',index:0,block:{type:'text',text:'done'}}
        yield {type:'finish',reason:{kind:'stop'}}
      }
    }
  }
  ctx.llm.registerAdapter(['scripted'],new Scripted())
  let error
  ctx.on('agent/error',e=>{error=e.error})
  const h=await ctx.agents.create({sessionId,meta:{cwd:source.workspace},agentOptions:{provider:'scripted',model:'local-test'}})
  try {
    for(const input of ['check','check after idle']) {
      h.agent.followup(createUserMessage({content:[{type:'text',text:input}],source:{kind:'user'}}))
      await h.agent.whenIdle()
      if(error)throw error
      assert.deepEqual(ctx.tools.getAll(h.agent).filter(d=>d.name.startsWith('peernode_')),[])
    }
    assert.equal(requests.length,3)
    for (const req of requests) {
      assert.deepEqual(req.tools.map(x=>x.name),['peernode_self','peernode_team'])
      assert(JSON.stringify(req.messages).includes(sid.slice(0,12)))
    }
    const res=requests[1].messages.find(m=>m.role==='tool')
    assert(res && JSON.stringify(res.content).includes(sid))
    assert(JSON.stringify(res.content).includes(withTeam?'verified':'unavailable'))
    if (withTeam) {
      const first = JSON.stringify(requests[0].messages)
      assert(first.includes('verified') && first.includes('lead'))
    }
    // Two mounts, three model steps, one actual scripted tool invocation.
    assert.deepEqual(counts,{current:7,refresh:5,lineage:4})
    t.diagnostic(JSON.stringify({withTeam,...counts,steps:requests.length,scriptedToolCalls:1}))
  } finally {await h.dispose()}
})
