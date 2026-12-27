import {test} from 'node:test'
import assert from 'node:assert/strict'
import {desktopSource,readSnapshot} from '../dsh-desktop.mjs'
import {nativeFamily} from '../dsh-desktop-read.mjs'
import {createSelfTools,sessionBotId} from '../peernode-local/session-bots/core.mjs'

const workspace='/approved',sessionId='test-actor',project=workspace,serverDigest='a'.repeat(64)
const sid=sessionBotId({runtime:'dsh',workspace,sessionId})
const serverId='s_'+'A'.repeat(43), address='n_'+'x'.repeat(43)
const actor={id:sessionId,parent:null,address}
const initial={sid,serverId,members:[actor],profile:{role:'项目协作',revision:17}}
function fixture(read){
  return desktopSource({workspace,sessionId,project,serverDigest},read,async()=>{})
}

test('Desktop pins an exact role version, projects only the native parent and rechecks a late child',async t=>{
  let next=initial
  const source=fixture(async ()=>next)
  t.after(()=>source.dispose())
  assert.equal(source.current().projection,'pending')
  await source.refresh()
  const tools=createSelfTools(source)
  const a=await tools.call('peernode_self',{})
  assert.equal(a.roleRevision,17)
  assert.equal(a.role,'项目协作')
  assert.equal(a.bindingStatus,'bound')
  assert.equal(a.grantsExecution,false)
  assert.equal(a.lineage.children.length,0)
  const child={id:'test-child',parent:sessionId,address:'n_'+'y'.repeat(43)}
  next={...next,members:[actor,child]}
  await source.refresh()
  const b=await tools.call('peernode_self',{})
  assert.equal(b.lineage.children.length,1)
  assert.equal(b.teams.localLoaded,false)
  assert.equal(b.reputation.status,'unknown')
  next=initial
  await assert.rejects(source.refresh(),/MEMBER_CHANGED/)
})

test('Desktop refuses binding, header and profile drift after the first read',async()=>{
  for(const mismatch of [
    {sid:'2'.repeat(64)},{members:[]},{members:[{...actor,parent:'stranger'}]},
    {members:[{...actor,address:'n_'+'z'.repeat(43)}]},
    {serverId:'s_'+'B'.repeat(43)}, {profile:{...initial.profile,revision:18}},
  ]){
    let next=initial
    const source=fixture(async()=>next)
    try{
      await source.refresh()
      next={...initial,...mismatch}
      await assert.rejects(source.refresh())
    }finally{source.dispose()}
  }
})

test('Desktop does not upgrade a pending snapshot or accept a late read after idle',async()=>{
  let next={sid,serverId,members:[],pending:true}
  const source=fixture(async()=>next)
  try{
    await source.refresh()
    const self=await createSelfTools(source).call('peernode_self',{})
    assert.equal(self.bindingStatus,'local-only')
    assert.equal(self.projection,'pending')
    next=initial
    await assert.rejects(source.refresh(),/BINDING_CHANGED/)
  }finally{source.dispose()}
  let finish
  const late=fixture(()=>new Promise(resolve=>{finish=resolve}))
  const attempt=late.refresh()
  await Promise.resolve()
  late.dispose()
  finish(initial)
  await assert.rejects(attempt)
  assert.throws(()=>late.current())
})

test('Desktop does not depend on unrelated families or a global roster',()=>{
  const rows=[{id:'outside'},{id:'lead'},{id:'me',parent:'lead'},{id:'peer',parent:'lead'},
    {id:'leaf',parent:'me'},{id:'stranger',parent:'outside'}]
  assert.deepEqual(nativeFamily(rows,'me','lead').map(x=>x.id),['lead','me','peer','leaf'])
  assert.deepEqual(nativeFamily(rows,'new','outside').map(x=>x.id),['outside','stranger'])
})

test('late enrolment waits for the first signed observation only, never rebinds an existing handle',async t=>{
  const pending={sid,serverId,members:[],pending:true}
  const probes=[pending,pending,pending,initial,initial]
  const delays=[]
  const source=desktopSource({workspace,sessionId,project,serverDigest},async()=>probes.shift(),
    async ms=>{delays.push(ms)})
  t.after(()=>source.dispose())
  await source.refresh()
  const tools=createSelfTools(source)
  const me=await tools.call('peernode_self',{})
  assert.equal(me.bindingStatus,'bound')
  assert.equal(me.roleRevision,17)
  await source.refresh()
  assert.deepEqual(delays,[320,480,600])
  assert.equal(probes.length,0)
})

test('waiting for enrolment never accepts wrong actor, changed service or cancellation',async()=>{
  const pending={sid,serverId,members:[],pending:true}
  for(const mode of ['actor','service','cancel']){
    const controller=new AbortController()
    const altered=mode==='actor'?{...initial,sid:'wrong'}:{...initial,serverId:'other'}
    const requests=[pending,altered]
    const source=desktopSource({workspace,sessionId,project,serverDigest},async()=>requests.shift(),
      async()=>{if(mode==='cancel')controller.abort()})
    await assert.rejects(source.refresh({signal:controller.signal}))
    source.dispose()
  }
})

test('A blocked reader cannot hold the host until OS process exit',async()=>{
  let complete,killed=0
  const run=(executable,args,options,callback)=>{
    assert(args.includes('--permission'))
    assert.deepEqual(Object.keys(options.env).sort(),['ELECTRON_RUN_AS_NODE','HOME'])
    complete=callback
    return {stdin:{on(){},end(){}},kill(signal){assert.equal(signal,'SIGKILL');killed++}}
  }
  await assert.rejects(readSnapshot({project},undefined,{run,budget:20}),/LOOKUP_FAILED/)
  assert.equal(killed,1)
  complete(null,'{}')
  const stop=new AbortController()
  const waiter=readSnapshot({project},stop.signal,{run})
  stop.abort()
  await assert.rejects(waiter,/LOOKUP_FAILED/)
  assert.equal(killed,2)
})
