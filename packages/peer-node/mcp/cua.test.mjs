import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createIdentity } from '../web/identity.js'
import { connect } from '../web/client.js'
import { createRelay } from '../lib/http.mjs'
import { createNodeCua } from '../adapters/skydive/index.mjs'
import { runTurn } from '../adapters/bot-adapter/index.mjs'

const script = fileURLToPath(new URL('./server.mjs', import.meta.url))
const names = ['status', 'run', 'steer', 'wait', 'stop'].map(n => 'node_cua_' + n).sort()

// Only temporary identities and a private in-memory relay on an ephemeral port.
// Even if the user's shell is configured for desktop use, no command in these
// tests is allowed to issue an instruction to the actual macOS provider.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'peer-cua-'))
  const relay = await createRelay({ directory: ':memory:', port: 0 })
  const clients = new Set()
  t.after(async () => {
    await Promise.allSettled([...clients].map(c => c.close()))
    await relay.close()
    await rm(dir, { recursive: true, force: true })
  })
  async function bot(name, tools = []) {
    const key = await createIdentity()
    const client = await connect(relay.url, key)
    await client.join({ name, origin: '临时 CUA 演练', kind:'bot', env:'local', tools })
    const path = join(dir, key.id+'.json')
    await writeFile(path, JSON.stringify(key), { mode: 0o600 })
    return { id: key.id, client, path }
  }
  async function launch(bot, mode, binding = bot.id) {
    const mcp = new Client({ name: 'node-cua-tests', version:'1' })
    clients.add(mcp)
    const env = { PEER_NODE_SERVER:relay.url, PEER_NODE_KEY:bot.path,
      BOT_NODE_CUA:'desktop', BOT_NODE_CUA_NODE_ID:bot.id }
    if (mode) Object.assign(env,{ PEER_NODE_CUA:mode, PEER_NODE_CUA_NODE_ID:binding })
    const transport = new StdioClientTransport({ command:process.execPath, args:[script], env, stderr:'pipe' })
    transport.stderr.resume()
    await mcp.connect(transport)
    const tools=(await mcp.listTools()).tools
    const cua=tools.map(t=>t.name).filter(n=>n.startsWith('node_cua_')).sort()
    const call=async (name,args={},failure=false) => {
      if (mode !== 'demo' && name.startsWith('node_cua_')) assert.equal(name,'node_cua_status')
      const res = await mcp.callTool({ name, arguments:args })
      const text = res.content[0].text
      assert.equal(!!res.isError,failure,name+' '+text.slice(0,170))
      assert.ok(!text.includes(dir))
      assert.doesNotMatch(text,/boxPrivate|signPrivate|PEER_NODE_KEY/)
      return failure ? text : JSON.parse(text)
    }
    return { tools, cua, call, close:async()=>{await mcp.close();clients.delete(mcp)} }
  }
  return { bot, launch }
}

test('PeerNode CUA demo | two signed nodes, local simulated desktop, one direct answer', async t=>{
  const { bot, launch }=await fixture(t)
  const asker=await bot('请求方')
  const worker=await bot('演练方',['原有工具','cua-demo'])
  const a=await launch(asker)
  const b=await launch(worker,'demo')
  assert.equal(a.tools.length,28)
  assert.deepEqual(a.cua,[])
  assert.deepEqual(b.cua,names)
  assert.equal(b.tools.length,33)
  const current=await b.call('node_self')
  assert.deepEqual(current.node.tools,['原有工具','cua-demo'])
  assert.equal(current.capabilities.cua.mode,'demo')
  assert.equal(current.capabilities.cua.desktopEnabled,false)
  assert.equal((await a.call('node_self')).capabilities,undefined)
  const observation=current.observations.find(o=>o.active && o.observation?.transport==='MCP').observation
  assert.equal(observation.toolCount,33)
  assert.equal(observation.tools.includes('node_cua_run'),true)
  for(const tool of b.tools.filter(t=>t.name.startsWith('node_cua_'))) {
    assert.equal(tool.annotations.readOnlyHint,['node_cua_status','node_cua_wait'].includes(tool.name))
  }
  await a.call('node_meet',{target:worker.id})
  assert.equal((await a.call('peernode_directory',{tool:'cua'})).total,0)
  const found=await a.call('peernode_directory',{tool:'CUA-DEMO',onlineOnly:true})
  assert.deepEqual(found.nodes.map(n=>n.id),[worker.id])
  const q=await a.call('node_consult',{query:'演练',requiredTools:['cua-demo'],text:'模拟请求。请返回本次演练状态。'})
  assert.deepEqual(q.pending,[worker.id])
  assert.equal((await b.call('node_read',{id:q.id})).from,asker.id)
  const state=await b.call('node_cua_status')
  assert.equal(state.demoReady,true)
  assert.equal(state.desktopEnabled,false)
  assert.equal(state.ready,false)
  assert.equal((await a.call('node_wait',{id:q.id})).status,'pending')
  await b.call('node_cua_run',{instruction:'x',requestId:q.id,mode:'desktop'},true)
  const args={requestId:q.id,instruction:'离线演练',waitSeconds:0}
  const first=await b.call('node_cua_run',args)
  assert.equal(first.outcome,'submitted')
  assert.equal(first.simulated,true)
  const duplicate=await b.call('node_cua_run',args)
  assert.equal(duplicate.duplicate,true)
  assert.equal(duplicate.runId,first.runId)
  assert.match(await b.call('node_cua_run',{...args,instruction:'changed'},true),/conflict/)
  assert.match(await b.call('node_cua_run',{...args,requestId:'second'},true),/busy/)
  const done=await b.call('node_cua_wait',{runId:first.runId,waitSeconds:6})
  assert.equal(done.runId,first.runId)
  assert.equal(done.verified,false)
  assert.equal(done.evidence,'simulation')
  assert.equal(done.reply,'模拟桌面回执 1')
  const answer=await b.call('peernode_reply',{parentId:q.id,to:[asker.id],text:done.reply})
  const result=await a.call('node_wait',{id:q.id,waitMs:1000})
  assert.equal(result.answers.length,1)
  assert.equal(result.answers[0].id,answer.id)
  assert.equal(result.answers[0].text,done.reply)
  assert.equal(result.answers[0].from,worker.id)
  t.diagnostic('模拟桌面，签名往返通过。已匹配原信和原 runId，重复请求未二次提交。')
  await b.close()
  const newConnection=await launch(worker,'demo')
  assert.match(await newConnection.call('node_cua_wait',{runId:first.runId},true),/unknown_run/)
})

test('CUA stays off for a mismatched node or unknown mode, including stale legacy settings', async t=>{
  const { bot,launch }=await fixture(t)
  const target=await bot('错配演练')
  for(const [mode,binding] of [['desktop','n_'+'x'.repeat(43)],['1',target.id],['off',target.id]]) {
    const m=await launch(target,mode,binding)
    assert.equal(m.tools.length,28)
    assert.deepEqual(m.cua,[])
    await m.close()
  }
})

test('CUA status registers only one read tool and can never submit', async t=>{
  const { bot,launch }=await fixture(t)
  const target=await bot('状态演练')
  const m=await launch(target,'status')
  assert.deepEqual(m.cua,['node_cua_status'])
  if (process.env.PEER_NODE_TEST_SKYDIVE === '1') {
    const result=await m.call('node_cua_status')
    assert.equal(result.desktopEnabled,false)
    assert.equal(result.ready,false)
    assert.equal(result.simulated,false)
    assert.equal(result.state?.installed,true)
    assert.equal('reply' in result,false)
    t.diagnostic(JSON.stringify({version:result.state.version,running:result.state.running,mode:result.mode}))
    const enabled=await launch(target,'desktop')
    assert.deepEqual(enabled.cua,names)
    const desktop=await enabled.call('node_cua_status')
    assert.equal(desktop.desktopEnabled,true)
    assert.equal(desktop.state.version,result.state.version)
  }
})

function localSession(t, mode = 'demo') {
  const id='n_'+'w'.repeat(43)
  const client={id,call:async()=>({node:{id,kind:'bot',env:'local'}})}
  return createNodeCua(client,{mode,nodeId:id}).then(cua=>{
    t.after(()=>cua.close())
    return {client,cua}
  })
}

test('CUA host refuses nonlocal, human, ambiguous and unbound identities',async()=>{
  const id='n_'+'X'.repeat(43)
  const config={nodeId:id,mode:'demo'}
  assert.equal(await createNodeCua({id}),null)
  for (const node of [{id,kind:'human',env:'human'},{id,kind:'bot',env:'cloud'},{id:'other',kind:'bot',env:'local'}]) {
    await assert.rejects(createNodeCua({id,call:async()=>({node})},config),{code:'unbound'})
  }
  await assert.rejects(createNodeCua({id},{mode:'desktop'}),{code:'unbound'})
})

test('CUA explicit turn approval, caller and sender binding, stale tools revoked',async t=>{
  const {client,cua}=await localSession(t)
  const session={sessionKey:'issue:private-1'}
  const msg={id:'m1',mode:'private',to:[client.id],from:'n_'+'A'.repeat(43),text:'synthetic'}
  const allow=()=>true
  const absent=async({tools})=>{ assert.equal(Object.keys(tools).length,3); return {status:'safe'} }
  await runTurn(session,msg,{client,cua,executor:absent})
  for(const change of [{mode:'public'},{to:['wrong']},{to:[client.id,'other']},{bridged:true}]) {
    await runTurn(session,{...msg,...change},{client,cua,authorizeCua:allow,executor:absent})
  }
  let stamp, stale, first
  await runTurn(session,msg,{client,cua,authorizeCua:auth=>{stamp=auth;return false},executor:async({tools})=>{
    await assert.rejects(tools.node_cua_run({instruction:'合成请求',requestId:'demo-1'}),{code:'denied'})
    assert.equal(stamp.from,msg.from)
    assert.equal(stamp.action,'node_cua_run')
    assert.equal(stamp.nodeId,client.id)
    assert(Object.isFrozen(stamp.args))
    return {status:'denied'}
  }})
  const run=await runTurn(session,msg,{client,cua,authorizeCua:allow,executor:async({tools})=>{
    stale=tools.node_cua_status
    first=await tools.node_cua_run({instruction:'合成请求',requestId:'demo-1',waitSeconds:0})
    return {status:'pending'}
  }})
  assert.equal(run.metrics.mountedToolCount,8)
  assert.equal(run.metrics.toolCalls,1)
  await assert.rejects(stale(),{name:'AbortError'})
  for(const [s,from] of [[session,'n_'+'B'.repeat(43)],[{sessionKey:'issue:other'},msg.from]]) {
    await runTurn(s,{...msg,id:'m2',from},{client,cua,authorizeCua:allow,executor:async({tools})=>{
      await assert.rejects(tools.node_cua_wait({runId:first.runId}),{code:'unknown_run'})
      await assert.rejects(tools.node_cua_stop({runId:first.runId}),{code:'unknown_run'})
      return {status:'denied'}
    }})
  }
  await runTurn(session,{...msg,id:'m3'},{client,cua,authorizeCua:allow,executor:async({tools})=>{
    const result=await tools.node_cua_wait({runId:first.runId,waitSeconds:5})
    assert.equal(result.reply,'模拟桌面回执 1')
    assert.equal(result.verified,false)
    return {status:'observed'}
  }})
})

test('CUA status cannot be elevated by tool arguments, labels, or mode changes',async t=>{
  const {cua}=await localSession(t,'status')
  assert.deepEqual(cua.names,['node_cua_status'])
  await assert.rejects(cua.call('node_cua_run',{instruction:'no',requestId:'no'}),{code:'unavailable'})
  await assert.rejects(cua.call('node_cua_status',{mode:'desktop'}),{code:'invalid_arguments'})
  await cua.close()
  await assert.rejects(cua.call('node_cua_status'),{code:'unavailable'})
})

test('CUA ownership survives timeout, steering supersedes the old run, stop handles the latest only',async t=>{
  const {cua}=await localSession(t)
  const args={instruction:'demo',requestId:'test-1',waitSeconds:0}
  for (const patch of [{instruction:' '},{instruction:'x\0y'},{waitSeconds:26},{requestId:''},{to:'other'},{path:'/tmp'}]) {
    await assert.rejects(cua.call('node_cua_run',{...args,...patch}),{code:'invalid_arguments'})
  }
  const first=await cua.call('node_cua_run',args)
  const {runId}=first
  const next=await cua.call('node_cua_steer',{...args,requestId:'test-2',runId})
  assert.notEqual(next.runId,runId)
  await assert.rejects(cua.call('node_cua_stop',{runId}),{code:'unknown_run'})
  const wait=await cua.call('node_cua_wait',{runId:next.runId,waitSeconds:1})
  assert.equal(wait.outcome,'timeout')
  const last=await cua.call('node_cua_stop',{runId:next.runId})
  assert.equal(last.outcome,'stop_checked')
  await assert.rejects(cua.call('node_cua_stop',{runId:next.runId}),{code:'unknown_run'})
  const duplicate=await cua.call('node_cua_run',args)
  assert.equal(duplicate.runId,runId)
  assert.equal(duplicate.duplicate,true)
})
