import test from 'node:test'
import assert from 'node:assert/strict'
import { grokAgentId, resumeGrokBuild } from './paymentgo-resume.mjs'

const agentId='bc-5bc17183-0401-47b7-9e45-e2913079b46b'
const link='cursor://anysphere.cursor-deeplink/background-agent?bcId='+agentId
const serverId='8873f745-a863-42c8-95c3-90fc058b272a'
const request = async () => Response.json({ protocol:'peer-node/1', serverId })
const noLaunch=()=>assert.fail('unexpected launch')

test('only the original app link shape is accepted', async () => {
  assert.equal(grokAgentId(link), agentId)
  for(const input of [link+'&command=x',link+'#x',link+'\n',link+' ',link.replace('bc-','bc-%'),link.replace('cursor:','https:'),link.replace('anysphere','elsewhere'),'file:///bad',null]) {
    assert.equal(grokAgentId(input), null)
    assert.equal(await resumeGrokBuild({agentId:input,serverId},{platform:'darwin',request,launch:noLaunch}),'blocked')
  }
})

test('never opens the app after a poll restores the session, or for an unknown relay',async()=>{
  const controller=new AbortController()
  const event={agentId,serverId,signal:controller.signal}
  const ops={platform:'darwin',launch:noLaunch,request}
  assert.equal(await resumeGrokBuild(event,{...ops,platform:'linux'}),'unavailable')
  assert.equal(await resumeGrokBuild({...event,serverId:'other'},ops),'blocked')
  assert.equal(await resumeGrokBuild(event,{...ops,request:async()=>{throw Error('not running')}}),'unavailable')
  assert.equal(await resumeGrokBuild(event,{...ops,request:async()=>{controller.abort();return request()}}),'blocked')
  assert.equal(await resumeGrokBuild(event,ops),'blocked')
})

test('recovery targets one existing app in the background with no shell and no inherited credentials', async()=>{
  const calls=[]
  const code=await resumeGrokBuild({agentId,serverId,signal:new AbortController().signal},{
    platform:'darwin',request,launch:async (...args)=>calls.push(args),
  })
  assert.equal(code,'opened')
  assert.equal(calls.length,1)
  const [cmd,args,options]=calls[0]
  assert.equal(cmd,'/usr/bin/open')
  assert.deepEqual(args,['-g','-b','com.todesktop.230313mzl4w4u92','-u',link])
  assert.equal(options.shell,false)
  assert.deepEqual(Object.keys(options.env).sort(),['HOME','LANG','PATH'])
})
