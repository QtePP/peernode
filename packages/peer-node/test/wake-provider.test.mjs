import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createWakeProvider,createWakeSignals} from 'peer-node/wake-provider'
import {openRelay} from '../lib/relay.mjs'
import {signedBotId,sessionBotId} from 'peer-node/session-bots'
import {connect} from '../web/client.js'
import {createIdentity} from '../web/identity.js'

test('registration supports a bot plus multiple future sessions with opaque notification hints',async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'pn-wake-reg-'))
  const relay=openRelay({directory:':memory:'})
  const url='https://wake-provider.invalid'
  t.mock.method(globalThis,'fetch',async (path,init)=>{
    if(path===url+'/v1/info')return Response.json(relay.info)
    assert.equal(path,url+'/v1')
    return Response.json(await relay.handle(init.body))
  })
  const source=createWakeSignals(),members=new Map(),calls=[]
  const app=createWakeProvider({directory:dir,source,
    resolvePeer:({address})=>members.get(address),authorize:e=>e.type==='review'})
  t.after(async()=>{await app.close();relay.close();rmSync(dir,{recursive:true,force:true})})
  const adapter={
    identify:(h,self)=>({...h,...self,verified:h.address===self.address&&h.serverId===self.serverId}),
    async resume(h,e){
      const now=Date.now()
      calls.push([e.phase,e.self.address])
      return {text:e.phase==='work'?'draft':'reviewed',proof:{sid:e.self.sid,revision:h.revision,
        started:now,ended:now,resumed:true,completed:true}}
    }
  }
  assert.throws(()=>app.use('relay',adapter))
  app.use('r-one',adapter)
  app.use('r-two',adapter)
  const make=async (runtime,kind)=>{
    const id=await createIdentity(),serverId=relay.info.serverId
    const handle={runtime,kind,workspace:dir,sessionId:randomUUID(),enabled:true,revision:1,
      serverId,address:id.id,verified:true}
    const client=await connect(url,id,{attachWake:app.onRegistered(runtime,handle)})
    await client.join({name:'actor-'+members.size,kind:'bot',origin:'unit',runtime})
    const endpoint=client.wakeEndpoint
    const expected=kind==='bot'?signedBotId(serverId,id.id):sessionBotId(handle)
    assert.equal(endpoint.identity.sid,expected)
    members.set(id.id,{...endpoint.identity,verified:true,enabled:true})
    return {client,handle,endpoint}
  }
  const a=await make('r-one','bot')
  const b=await make('r-two','session')
  const c=await make('r-two','session')
  assert.equal(app.status().length,3)
  assert.notEqual(b.endpoint.identity.sid,c.endpoint.identity.sid)
  await a.client.call({op:'meet',target:b.client.id})
  await b.client.call({op:'meet',target:a.client.id})
  const alert=(who,m)=>source.notify({serverId:relay.info.serverId,address:who.client.id,id:m.id,seq:m.seq})
  const q=await a.endpoint.ask({ref:'release',type:'review',text:'Draft a note',to:b.client.id})
  assert.deepEqual(await alert(b,{id:q.requestId,seq:q.requestSeq}),{status:'replied'})
  const {replies}=await a.client.call({op:'thread',id:q.requestId})
  assert.equal(replies.length,1)
  assert.deepEqual(await alert(a,replies[0]),{status:'done'})
  assert.equal((await alert(a,replies[0])).status,'done')
  assert.deepEqual(calls,[['work',b.client.id],['resume',a.client.id]])
  const raw=await a.client.send({mode:'private',to:[b.client.id],text:'ordinary'})
  assert.equal((await alert(b,raw.message)).status,'skipped')
  assert.equal(calls.length,2)
  b.handle.revision++
  await assert.rejects(b.endpoint.ask({ref:'other',to:a.client.id,type:'review',text:'new'}),{code:'REBIND'})
  assert.equal(app.status().length,3)
  await c.endpoint.close()
  assert.equal(app.status().length,2)
})
