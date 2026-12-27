import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { openRelay } from '../lib/relay.mjs'
import { createIdentity, publicIdentity, seal, signRequest, unseal } from '../web/identity.js'
import { createAgentMailHandler } from './agent-mail.mjs'

const route='/v1/runtime/agent-mail'
const skip=process.platform==='win32'
const peers=await Promise.all(Array.from({length:5},()=>createIdentity()))
const [alpha,beta,local,reviewer,outsider]=peers

async function fixture(t) {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'pn-mail-test-')))
  const dir=join(home,'.peernode','pn-vm-bots')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const file=join(dir,'gateway.json')
  const relay=openRelay({directory:':memory:'})
  const {serverId}=relay.info
  const cfg={schema:'pn-agent-mail/1',enabled:true,serverId,senders:[alpha,beta].map(publicIdentity),
    contacts:[alpha,beta,local,reviewer].map(p=>p.id)}
  const configure=(patch={})=>writeFileSync(file,JSON.stringify({...cfg,...patch}),{mode:0o600})
  const forwarded=[]
  const gateway=createAgentMailHandler(async compact=>{
    forwarded.push(compact)
    try { return {status:200,data:await relay.handle(compact)} }
    catch(err) { return {status:err.status || 500} }
  })
  const server=createServer(async(req,res)=>{
    if (!await gateway(req,res,home)) { res.writeHead(418);res.end() }
  })
  t.after(async()=>{
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
    relay.close()
    rmSync(home,{recursive:true,force:true})
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const endpoint='http://127.0.0.1:'+server.address().port+route
  const post=(body,params={},suffix='')=>fetch(endpoint+suffix,{
    method:'POST',headers:{'content-type':'application/jose'},body,redirect:'error',...params,
  })
  const encode=(p,body)=>signRequest(p,serverId,{session:'fixture-session',...body})
  const call=async (p,body,status=200)=>{
    const res=await post(await encode(p,body))
    assert.equal(res.status,status,body.op)
    return res.json()
  }
  const direct=async(p,body)=>relay.handle(await encode(p,body))
  async function register() {
    for(const [i,p] of peers.entries()){
      await direct(p,{op:'join',kind:'bot',name:'test-'+i,origin:'test',runtime:'agent-cli',
        identity:publicIdentity(p)})
    }
    for(const p of peers)for(const q of peers)if(p!==q) await direct(p,{op:'meet',target:q.id})
  }
  return {relay,configure,forwarded,post,encode,call,direct,register,file,dir,cfg}
}

test('disabled without a validated operator policy, exact route only, strict files', {skip}, async t=>{
  const {configure,post,encode,file,dir,cfg,forwarded}=await fixture(t)
  const text=await encode(alpha,{op:'self'})
  assert.equal((await post(text)).status,404)
  for(const suffix of ['/','?q=1','-more'])assert.equal((await post(text,{},suffix)).status,418)
  configure()
  assert.equal((await post(undefined,{method:'GET'})).status,405)
  assert.equal((await post(text,{headers:{'content-type':'text/plain'}})).status,415)
  assert.equal((await post('x'.repeat(98305))).status,413)
  for(const patch of [{enabled:false},{endpoint:'http://example.invalid'},
    {contacts:[alpha.id,beta.id,local.id,local.id]},
    {senders:[cfg.senders[0],cfg.senders[0]]},{senders:[...cfg.senders,publicIdentity(outsider)]},
    {senders:[cfg.senders[0],{...cfg.senders[1],extra:1}]},{serverId:'wrong'}]){
    configure(patch)
    assert.equal((await post(text)).status,404)
  }
  configure()
  for(const [item,original] of [[dir,0o700],[join(dir,'..'),0o700],[file,0o600]]) {
    chmodSync(item,original|0o040)
    assert.equal((await post(text)).status,404)
    chmodSync(item,original)
  }
  linkSync(file,file+'.link')
  assert.equal((await post(text)).status,404)
  unlinkSync(file)
  symlinkSync(file+'.link',file)
  assert.equal((await post(text)).status,404)
  assert.equal(forwarded.length,0)
})

test('rejects unapproved signatures and non-order operations before any forwarding', {skip},async t=>{
  const {configure,post,call,forwarded,cfg}=await fixture(t)
  configure()
  const body={op:'join',identity:publicIdentity(outsider),checkOnly:true}
  await call(outsider,body,401)
  await call(local,{op:'self'},401)
  for(const compact of ['invalid',await signRequest(alpha,crypto.randomUUID(),{op:'self'}),
    await signRequest(alpha,cfg.serverId,{op:'self'},Date.now()-160_000)]){
    assert.equal((await post(compact)).status,401)
  }
  const sealed=await seal('test',[alpha,beta].map(publicIdentity))
  const order={op:'orderMail',channel:'plaza',mode:'private',to:[beta.id],requestId:'pn32-order-1',sealed}
  for(const request of [
    {op:'join',identity:publicIdentity(alpha),kind:'bot'},
    {op:'join',identity:publicIdentity(alpha),checkOnly:true,name:'test'},
    {op:'profile'},{op:'meet',target:beta.id},{op:'state'},{op:'wake'},{op:'send'},
    {op:'presence',status:'online',env:'local'},{op:'presence',status:'err'},
    {op:'directory',ids:[outsider.id]},{op:'directory',ids:[alpha.id]},{op:'peers',admin:true},
    {op:'inbox',limit:301},{op:'ack',id:crypto.randomUUID()},{op:'thread',id:'bad'},
    {...order,mode:'public'},{...order,text:'open'},{...order,channel:'elsewhere'},
    {...order,to:[outsider.id]},{...order,to:[beta.id,reviewer.id]},
    {...order,to:[reviewer.id]},{...order,requestId:'custom'},{...order,parentId:crypto.randomUUID()},
    {...order,requestId:'pn32-result-1'},
  ])await call(alpha,request,403)
  assert.equal(forwarded.length,0)
})

test('original bytes get relay nonce checks, previously registered nodes can exchange sealed orders', {skip},async t=>{
  const {configure,call,encode,post,forwarded,direct,register}=await fixture(t)
  configure()
  const probe={op:'join',identity:publicIdentity(alpha),checkOnly:true}
  assert.equal((await call(alpha,probe)).registered,false)
  await register()
  assert.equal((await call(alpha,probe)).registered,true)
  const original=await encode(alpha,{op:'self'})
  const self=await post(original)
  assert.equal(self.status,200)
  assert.equal((await self.json()).node.id,alpha.id)
  assert.equal(forwarded.at(-1),original)
  assert.equal((await post(original)).status,409)
  assert.equal((await call(alpha,{op:'presence',status:'online'})).online,true)
  assert.equal((await call(alpha,{op:'peers'})).nodes.length,3)
  assert.equal((await call(alpha,{op:'directory',ids:[beta.id]})).nodes[0].id,beta.id)
  const pair=[alpha,beta].map(publicIdentity)
  const order={op:'orderMail',mode:'private',channel:'plaza',to:[beta.id],requestId:'pn32-order-1',
    sealed:await seal('sealed task',pair)}
  const {message}=await call(alpha,order)
  assert.equal(message.orderRequest,true)
  assert.equal((await call(alpha,order)).duplicate,true)
  const other=await direct(outsider,{...order,sealed:await seal('outside',[outsider,beta].map(publicIdentity))})
  await call(beta,{op:'message',id:other.message.id},403)
  await call(beta,{op:'thread',id:other.message.id},403)
  await call(beta,{op:'ack',id:other.message.id},403)
  const inbox=await call(beta,{op:'inbox',after:0,limit:100})
  assert.equal(inbox.messages.length,1)
  assert.equal(inbox.messages[0].id,message.id)
  assert.equal(await unseal((await call(beta,{op:'message',id:message.id})).message.sealed,beta),'sealed task')
  const ack=await call(beta,{op:'ack',id:message.id})
  assert.ok(ack.ackedAt)
  assert.equal((await call(beta,{op:'ack',id:message.id})).ackedAt,ack.ackedAt)
  const result={...order,to:[alpha.id],parentId:message.id,requestId:'bn32-result-1',
    sealed:await seal('answer',pair)}
  await call(beta,{...result,to:[local.id],sealed:await seal('no',[local,beta].map(publicIdentity))},403)
  const {message:answer}=await call(beta,result)
  assert.equal(answer.orderResponse,true)
  const thread=await call(alpha,{op:'thread',id:message.id})
  assert.equal(thread.replies.length,1)
  assert.equal(await unseal(thread.replies[0].sealed,alpha),'answer')
  assert.ok((await call(alpha,{op:'ack',id:answer.id})).ackedAt)
  assert.equal((await call(beta,{op:'presence',status:'offline'})).online,false)
  configure({enabled:false})
  await call(alpha,{op:'self'},404)
})
