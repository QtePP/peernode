// Test the actual MCP SDK and PeerNode tool registration with an inert local
// actor. Never connect to a relay, load a profile or generate credentials.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerTools } from './tools.mjs'
import { bindCua } from './cua.mjs'

async function setup(t,mode) {
  const id='n_'+'K'.repeat(43)
  const actor={id,call:async req=>{
    assert.equal(req.op,'self')
    return {node:{id,kind:'bot',env:'local',runtime:'fixture'}}
  }}
  const server=new McpServer({name:'offline-peer-node',version:'1'})
  const bridge=await bindCua(actor,{PEER_NODE_CUA_NODE_ID:id,PEER_NODE_CUA:mode})
  registerTools(server,actor,null,assert.fail,bridge)
  const client=new Client({name:'offline-tool-check',version:'1'})
  const [a,b]=InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  t.after(async()=>{await client.close();await bridge?.close();await server.close()})
  const names=(await client.listTools()).tools.map(x=>x.name)
  const call=async(name,args={})=>{
    const result=await client.callTool({name,arguments:args})
    if(result.isError)return {error:true}
    return JSON.parse(result.content[0].text)
  }
  return {names,call}
}

test('real MCP registration stays opt-in, and status cannot be elevated by a tool argument',async t=>{
  const off=await setup(t,undefined)
  assert.equal(off.names.length,28)
  assert(!off.names.some(n=>n.startsWith('node_cua')))
  const status=await setup(t,'status')
  assert.equal(status.names.length,29)
  assert.deepEqual(status.names.filter(n=>n.startsWith('node_cua')),['node_cua_status'])
  assert.deepEqual(await status.call('node_cua_status',{mode:'desktop'}),{error:true})
})

test('MCP concurrent tool calls can interrupt a 25 second wait on the same simulated job',async t=>{
  const {call,names}=await setup(t,'demo')
  assert.equal(names.length,33)
  const action={requestId:'same',instruction:'inert',waitSeconds:0}
  const run=await call('node_cua_run',action)
  assert.equal(run.simulated,true)
  assert.equal(run.desktopEnabled,false)
  assert.equal(run.outcome,'submitted')
  const duplicate=await call('node_cua_run',action)
  assert.equal(duplicate.duplicate,true)
  const waiting=call('node_cua_wait',{runId:run.runId,waitSeconds:25})
  await new Promise(resolve=>setImmediate(resolve))
  const stopped=await call('node_cua_stop',{runId:run.runId})
  assert.equal(stopped.outcome,'stop_checked')
  assert.equal((await waiting).outcome,'stop_requested')
  assert.equal(stopped.verified,false)
})

test('local native status via MCP only, synthetic actor, no desktop control',{skip:process.env.PEER_NODE_TEST_SKYDIVE!=='1'},async t=>{
  const {call}=await setup(t,'status')
  const view=await call('node_cua_status')
  assert.equal(view.desktopEnabled,false)
  assert.equal(view.state?.installed,true)
  assert.equal(view.ready,false)
  assert(!('reply' in view))
  t.diagnostic(JSON.stringify({type:'status_only',actor:'fixture',version:view.state.version,mode:view.state.composer}))
})
