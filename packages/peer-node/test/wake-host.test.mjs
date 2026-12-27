import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,realpathSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openRelay} from '../lib/relay.mjs'
import {createIdentity} from '../web/identity.js'
import {connect} from '../web/client.js'
import {localWakeSource} from '../lib/wake-relay.mjs'
import {createWakeHost} from '../lib/wake-host.mjs'
import {openWakeJournal,wakeBinding} from '../lib/peer-wake.mjs'

test('new and restored registrations subscribe automatically, independent hosts exchange only one pair',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'pn-auto-'))
  const relay=openRelay({directory:root})
  const url='https://test.invalid',journals=[],live=[],seen=[],errors=[],members=new Map()
  const h=()=>createWakeHost({source:localWakeSource({file:join(root,'relay.sqlite'),serverId:relay.info.serverId,
    onError:e=>errors.push(e)}),onResult:(b,r)=>seen.push(r)})
  const left=h(),right=h()
  t.after(async()=>{
    await Promise.all(live.map(x=>x.close()))
    for(const j of journals)j.close()
    relay.close()
    rmSync(root,{recursive:true,force:true})
  })
  t.mock.method(globalThis,'fetch', async(path,init)=>{
    if(path===url+'/v1/info')return Response.json(relay.info)
    assert.equal(path,url+'/v1')
    try{return Response.json(await relay.handle(init.body))}
    catch(e){return Response.json({error:e.message},{status:e.status||400})}
  })
  const profiles=new Map()
  const ready=async(host,runtime)=>{
    const id=await createIdentity()
    const me=wakeBinding({serverId:relay.info.serverId,address:id.id,sid:createHash('sha256').update(randomUUID()).digest('hex'),revision:7,runtime})
    members.set(id.id,me)
    const opts={attachWake:async client=>{
      const journal=openWakeJournal(join(root,me.sid+'.sqlite'),me);journals.push(journal)
      const endpoint=host.register({client,journal,current:()=>me,resolve:key=>members.get(key),
        authorize:()=>true,resume:async e=>{
          const at=Date.now()
          return {text:e.phase==='work'?'release note':'approved',
            proof:{sid:me.sid,revision:7,resumed:true,completed:true,started:at,ended:at}}
        }})
      live.push(endpoint);return endpoint
    }}
    const client=await connect(url,id,opts)
    assert.equal(client.wakeEndpoint,undefined)
    await client.join({name:'name-'+runtime,kind:'bot',origin:'isolated',runtime})
    assert.ok(client.wakeEndpoint)
    for(const other of profiles.values()){
      await client.call({op:'meet',target:other.client.id})
      await other.client.call({op:'meet',target:client.id})
    }
    profiles.set(id.id,{client,id,opts})
    return {client,id,opts}
  }
  const a=await ready(left,'invented-test-provider')
  const b=await ready(right,'another-provider')
  assert.equal(left.size(),1);assert.equal(right.size(),1)
  const ref='real-wire-test'
  const m=await a.client.wakeEndpoint.ask({to:b.client.id,ref,text:'Please review the release note'})
  const end=Date.now()+5000
  while(!seen.some(e=>e.phase==='done')&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,20))
  assert.deepEqual(errors,[])
  assert.equal(seen.length,2)
  assert.equal(seen.find(e=>e.phase==='done').result,'release note')
  const x=await a.client.call({op:'thread',id:m.requestId})
  assert.equal(x.replies.length,1);assert.equal(x.replies[0].wakeKind,'result')
  assert.equal(x.message.wakeKind,'request')
  assert.ok(x.message.hops[0].ackedAt&&x.replies[0].hops[0].ackedAt)
  await a.client.wakeEndpoint.close()
  assert.equal(left.size(),0)
  const restored=await connect(url,a.id,a.opts)
  assert.equal(left.size(),1)
  assert.equal(restored.wakeEndpoint.inspect(ref)[0].phase,'done')
  const duplicate=await restored.wakeEndpoint.ask({to:b.client.id,ref,text:'Please review the release note'})
  assert.equal(duplicate.duplicate,true);assert.equal(duplicate.requestSeq,m.requestSeq)
})
