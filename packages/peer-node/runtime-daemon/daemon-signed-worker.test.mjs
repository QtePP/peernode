import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'
import { setImmediate as next } from 'node:timers/promises'
import { createIdentity, publicIdentity, signRequest } from '../web/identity.js'
import { openRelay } from '../lib/relay.mjs'
import { createRuntimeDaemon } from './daemon.mjs'

const runtime='paymentgo-grokbuild'
let worker, user, other
before(async()=>{ [worker,user,other] = await Promise.all([createIdentity(),createIdentity(),createIdentity()]) })

// All identities are generated for this test process. No network or model calls.
function fixture(t) {
  t.mock.timers.enable({apis:['Date','setInterval'],now:1700000000000})
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'pg-signed-')))
  const file=join(dir,runtime+'.json')
  writeFileSync(file,JSON.stringify(worker),{mode:0o600})
  const spec={slug:runtime,runtime,env:'cloud',presenceMode:'signed-worker',adapter:'custom-cli',
    mode:'stdio',ownerPeerId:user.id,expectedPeerId:worker.id,expectedServerId:randomUUID()}
  const self={id:worker.id,name:'already registered',kind:'bot',env:'cloud',runtime,ownerPeerId:user.id,
    online:true,lastSeen:Date.now()}
  const calls=[],logs=[],sent=[],inbox=[],executed=[]
  const controls={fail:false}
  const client={id:worker.id,info:{serverId:spec.expectedServerId,leaseMs:75000},
    async join(){calls.push('join'); throw Error('unexpected join')},
    async call(body){
      calls.push(body.op)
      if(body.op==='self'){
        if(controls.fail)throw Error('unexpected response with private details')
        return {node:{...self},now:Date.now()}
      }
      if(body.op==='inbox')return {messages:inbox.filter(m=>m.seq>(body.after||0))}
      if(body.op==='meet'||body.op==='ack')return {ok:true}
      throw Error('unexpected call')
    },
    async send(body){sent.push(body); return {message:{seq:100+sent.length}}}}
  const config={autoPoll:false,http:false,identitiesDir:dir,relayUrl:'mock://test',
    reportUrl:'mock://must-not-register',connectImpl:async()=>client,
    fetchImpl:async()=>{calls.push('report');throw Error('unexpected report')},
    logger:(event,data)=>logs.push({event,...data}),
    registry:{create:()=>({createExecutor:()=>async({envelope})=>{
      executed.push(envelope.id)
      await controls.onExecute?.()
      return {status:'completed',reply:'fixture'}
    }})}}
  let daemon
  t.after(async()=>{await daemon?.close();rmSync(dir,{recursive:true,force:true})})
  const start=async(nodes=[spec])=>daemon=await createRuntimeDaemon({...config,nodes})
  const tick=async ms=>{t.mock.timers.tick(ms);await next()}
  const dm=overrides=>({id:randomUUID(),seq:inbox.length+1,mode:'private',channel:'plaza',
    from:user.id,to:[worker.id],text:'看板',...overrides})
  return {dir,file,spec,self,client,config,controls,calls,logs,sent,inbox,executed,dm,start,tick}
}

test('only observed signed-worker leases govern status and only the original relay owner can receive replies',async t=>{
  const f=fixture(t)
  const d=await f.start()
  const snapshot=()=>d.snapshotNodes()[0]
  assert.equal(snapshot().name,f.self.name)
  assert.equal(snapshot().peerId,worker.id)
  assert.equal(snapshot().presence.mode,'signed-worker')
  assert.equal(snapshot().online,true)
  const original=snapshot().presence.leaseExpiresAt
  await f.tick(60000)
  assert.equal(snapshot().presence.leaseExpiresAt,original)
  await f.tick(15000)
  assert.equal(snapshot().online,false)
  assert.equal(snapshot().presence.state,'expired')
  f.self.online=false
  await f.tick(15000)
  assert.deepEqual(f.calls.filter(x=>!['self','inbox'].includes(x)),[])
  const msg=f.dm({})
  f.inbox.push(msg)
  await d.pollOnce()
  await d.pollOnce()
  assert.deepEqual(f.executed,[msg.id])
  assert.equal(f.sent.length,2)
  assert(f.sent.every(r=>r.mode==='private'&&r.to.length===1&&r.to[0]===user.id&&r.parentId===msg.id))
  assert.equal(snapshot().online,false)
  f.self.lastSeen=Date.now()
  f.self.online=true
  await f.tick(15000)
  assert.equal(snapshot().online,true)
  f.controls.fail=true
  await f.tick(15000)
  assert.equal(snapshot().online,false)
  assert.equal(snapshot().presence.totalFailures,1)
  f.controls.fail=false
  await f.tick(15000)
  assert.equal(snapshot().online,true)
  await d.close()
  const n=f.calls.length
  await f.tick(150000)
  assert.equal(f.calls.length,n)
  assert.equal(snapshot().online,false)
  assert(f.calls.every(x=>['self','inbox','meet','ack'].includes(x)))
  assert(!JSON.stringify(f.logs).includes('private details'))
})

test('bad or missing worker credentials reject just that node, with no implicit registration or replacement',async t=>{
  const f=fixture(t)
  const ordinary={slug:'ordinary',identity:{id:'mock'},connectToRelay:false,registerOnPlaza:false}
  const original=readFileSync(f.file)
  unlinkSync(f.file)
  const d=await f.start([{...f.spec,slug:ordinary.slug},f.spec,ordinary])
  assert.deepEqual([...d.nodes.keys()],['ordinary'])
  assert.equal(existsSync(f.file),false)
  assert(f.logs.some(x=>x.event==='signed_worker_rejected'))
  writeFileSync(f.file,original,{mode:0o600})
  for(const changes of [{runtime:'other'},{slug:'other'},{env:'local'},{adapter:'gemini'},{mode:'gateway'},
    {identity:worker},{connectToRelay:false},{presenceMode:'typo'},{presenceMode:undefined},
    {ownerPeerId:other.id},{expectedPeerId:user.id},{expectedServerId:randomUUID()},{expectedServerId:undefined}]){
    await assert.rejects(d.activateNode({...f.spec,...changes}))
    assert.deepEqual([...d.nodes.keys()],['ordinary'])
    assert.deepEqual(readFileSync(f.file),original)
  }
  for(const patch of [{kind:'human'},{env:'local'},{ownerPeerId:other.id},{runtime:'other'},{id:user.id}]){
    const saved={...f.self}
    Object.assign(f.self,patch)
    await assert.rejects(d.activateNode(f.spec))
    Object.assign(f.self,saved)
  }
  assert(f.calls.every(x=>x==='self'))
  assert.equal((await d.activateNode(f.spec)).peerId,worker.id)
})

test('suspended binding cannot run a stale job, accept redirected messages or send a reply after reassignment',async t=>{
  const f=fixture(t)
  const d=await f.start()
  const node=d.nodes.get(runtime)
  for(const changes of [{mode:'public'},{to:[other.id]},{to:[worker.id,other.id]},
    {from:worker.id},{replyTo:other.id}])assert.equal(await d.processEnvelopeForNode(node,f.dm(changes)),null)
  assert.equal(f.executed.length,0)
  f.self.ownerPeerId=other.id
  await assert.rejects(d.dispatchParallel([{slug:runtime,prompt:'帮助'}]))
  assert(!node.online)
  const msg=f.dm({})
  f.inbox.push(msg)
  await d.pollOnce()
  assert.equal(f.executed.length,0)
  f.self.ownerPeerId=user.id
  await f.tick(15000)
  f.controls.onExecute=()=>{ f.self.ownerPeerId=other.id }
  await d.pollOnce()
  assert.deepEqual(f.executed,[msg.id])
  assert(!node.online)
  assert.equal(f.sent.length,0)
  assert(!f.calls.includes('ack'))
  f.self.ownerPeerId=user.id
  unlinkSync(f.file)
  await f.tick(15000)
  await assert.rejects(d.dispatchParallel([{slug:runtime,prompt:'帮助'}]))
  assert.equal(existsSync(f.file),false)
  assert.equal(f.executed.length,1)
})

test('local dispatch discards results if the relay identity changes during execution',async t=>{
  const f=fixture(t)
  const daemon=await f.start()
  f.controls.onExecute=()=>{f.client.info.serverId=randomUUID()}
  await assert.rejects(daemon.dispatchParallel([{slug:runtime,prompt:'看板'}]),/identity is not verified/)
  assert.equal(f.executed.length,1)
  assert.equal(daemon.snapshotNodes()[0].online,false)
  assert.equal(daemon.snapshotNodes()[0].completedTurns,0)
})

test('fresh in-memory signed relay proves daemon startup, refresh and stop never change the VM lease',async t=>{
  const f=fixture(t)
  const relay=openRelay({directory:':memory:',clock:()=>Date.now()})
  const sign=async(body,session='observer')=>relay.handle(
    await signRequest(worker,relay.info.serverId,{...body,session},Date.now()))
  await sign({op:'join',identity:publicIdentity(worker),kind:'bot',name:'cloud-worker',runtime,env:'cloud',
    origin:'fixture',ownerPeerId:user.id},'vm')
  f.spec.expectedServerId=relay.info.serverId
  let lastCall
  f.config.connectImpl=async()=>({id:worker.id,info:relay.info,call:body=>{
    f.calls.push(body.op)
    return lastCall=sign(body)
  }})
  const d=await f.start()
  t.after(async()=>{ await d.close();relay.close() })
  const live=async()=> (await sign({op:'self'})).node.online
  const advance=async ms=>{await f.tick(ms);await lastCall;await next()}
  for(let i=0;i<6;i++)await advance(15000)
  assert.equal(await live(),false)
  assert.equal(d.nodes.get(runtime).online,false)
  await sign({op:'presence',status:'online'},'vm')
  await advance(15000)
  assert.equal(d.nodes.get(runtime).online,true)
  await d.close()
  assert.equal(await live(),true)
  assert(f.calls.every(op=>['self','inbox'].includes(op)))
})
