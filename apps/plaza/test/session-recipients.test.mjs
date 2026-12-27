import test from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Readable} from 'node:stream'
import {dialogueRoute} from '../local-dialogue.mjs'

const mockAddress='n_'+'X'.repeat(43),version='1'.repeat(64)

test('owner-only recipient lookup accepts one exact address and version, never delivery fields',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pn-local-selector-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const adapter=join(dir,'stub.mjs')
  await writeFile(adapter,'export const readDialogue = q => ({op:q.op,address:q.address,version:q.version})')
  const handler=dialogueRoute(adapter)
  async function select(query,extra={}){
    const bytes=Buffer.from(JSON.stringify(query))
    const req=Object.assign(Readable.from([bytes]),{
      method:'POST',url:'/api/local-dialogue',
      socket:{localPort:3888,remoteAddress:'127.0.0.1',localAddress:'127.0.0.1'},
      headers:{host:'127.0.0.1:3888',origin:'http://127.0.0.1:3888',
        'content-length':String(bytes.length),'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin',
        'sec-fetch-dest':'empty','peernode-view':'local-dialogue','content-type':'application/json',...extra}
    })
    const res={writeHead(status,headers){Object.assign(this,{status,headers})},end(b){this.data=JSON.parse(b)}}
    await handler(req,res)
    assert.equal(res.headers['Access-Control-Allow-Origin'],undefined)
    assert.match(res.headers['Cache-Control'],/no-store/)
    return res
  }
  const q={op:'recipient',address:mockAddress,version}
  assert.deepEqual((await select(q)).data,q)
  assert.equal((await select(q,{origin:'https://other.invalid'})).status,404)
  for(const delta of [{version:undefined},{address:'local-dsh'},{address:[mockAddress]},{address:'Codex'},
    {op:'send'},{text:'not a write'},{to:[mockAddress]},{address:mockAddress+'X'},{viewer:'human-nika'}]){
    assert.equal((await select({...q,...delta})).status,400)
  }
})

async function isolatedPlaza(t){
  const dir=await mkdtemp(join(tmpdir(),'pn-session-routing-'))
  const app=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{
    cwd:dir,stdio:['ignore','pipe','pipe'],
    env:{HOME:dir,HOST:'127.0.0.1',PORT:'0',DATA_DIR:join(dir,'data'),
      PEERNODE_LOCAL_DIALOGUE:join(dir,'missing-adapter.mjs'),PEERNODE_3889_CODEX_ID:mockAddress,
      PEERNODE_3889_DIR:join(dir,'not-installed'),PEERNODE_3889_URL:'http://127.0.0.1:1'},
  })
  const closed=once(app,'close')
  t.after(async()=>{
    if(app.exitCode===null&&app.signalCode===null)app.kill('SIGTERM')
    await closed
    await rm(dir,{recursive:true,force:true})
  })
  const [line]=await Promise.race([once(app.stdout,'data',{signal:AbortSignal.timeout(5000)}),closed])
  const url=String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  assert.ok(url)
  return async (path,body)=>{
    const res=await fetch(url+'/api/'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(3000),redirect:'error'})
    return {status:res.status,data:await res.json()}
  }
}

test('session mode blocks host aliases, private addresses, mentions, replies, inquiry, referrals and retries before side effects',async t=>{
  const api=await isolatedPlaza(t)
  const start=(await api('state')).data
  const history=start.messages.find(m=>m.senderId==='local-codex')
  const hop=start.hops.find(h=>h.to==='local-dsh'||h.to==='local-codex')
  const platform=start.agents.filter(a=>['local-codex','local-dsh'].includes(a.id))
  assert.equal(platform.length,2)
  assert.ok(platform.every(a=>a.historyOnly&&a.canReceive===false&&a.status==='historical'&&a.live===null))
  assert.ok(!JSON.stringify(start).includes(mockAddress))
  const self=(await api('nodes/local-codex/self')).data.self
  assert.ok(self.historyOnly&&!self.bridge3889&&!self.live)
  assert.ok(!JSON.stringify(self).includes(mockAddress))
  assert.ok(history&&hop)
  const base={from:'human-nika',text:'synthetic',visibility:'encrypted'}
  const rejected=async (path,body)=>{
    const res=await api(path,body)
    assert.equal(res.status,409,path+' '+JSON.stringify(body))
    assert.match(res.data.error,/具体会话/)
  }
  for(const to of ['local-dsh','local-codex','大肥鱼','@Codex','DSH','Codex (本机)',mockAddress,
    ['cloud-nika','local-dsh'],['cloud-nika',mockAddress],['cloud-nika','not-a-peer']]){
    await rejected('envelopes',{...base,to})
  }
  for(const text of ['@Codex synthetic','@DSH synthetic','＠大肥鱼','@local-dsh','@'+mockAddress]){
    await rejected('a2a/messages',{...base,text,visibility:'public'})
  }
  await rejected('a2a/envelopes',{...base,to:'local-codex',bridgeTo3889:true})
  await rejected('messages',{...base,visibility:'envelope',replyTo:history.id})
  await rejected('envelopes/'+history.id+'/inquire',{...base,to:'sender'})
  await rejected('a2a/envelopes/'+history.id+'/inquire',{...base,to:['cloud-nika',mockAddress]})
  await rejected('route',{...base,to:['cloud-nika','local-dsh'],deliver:true})
  await rejected('route',{...base,to:'local-codex',deliver:true})
  await rejected('referrals',{...base,to:'local-codex',card:'cloud-nika'})
  await rejected('hops/'+hop.id+'/retry',{})
  await rejected('agents',{name:'fake',id:mockAddress})
  const after=(await api('state')).data
  assert.deepEqual(after.messages,start.messages)
  assert.deepEqual(after.hops,start.hops)
  assert.deepEqual(after.trajectory,start.trajectory)
  assert.deepEqual(after.agents.map(a=>a.economy.credits),start.agents.map(a=>a.economy.credits))
  assert.equal((await api('bridge/codex/status')).data.outboundCount,0)
  const routed=(await api('route',{text:'DSH Codex'})).data
  assert.ok(!routed.matches.some(m=>platform.some(p=>p.id===m.agentId)))
  // A similarly named, specific Plaza participant remains usable.
  const ordinary=await api('envelopes',{...base,to:'cloud-codex-ops',text:'@Codex与本机运维 synthetic'})
  assert.equal(ordinary.status,201)
  assert.deepEqual(ordinary.data.hops.map(h=>h.to),['cloud-codex-ops'])
})
