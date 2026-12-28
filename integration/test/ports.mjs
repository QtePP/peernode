// Inert, in-process test ports. No signing, encryption, external recipient,
// model, key generation, device, network or persistent service. Use the
// actual core mailbox, SQLite order ledger, plugin and adapter around them.
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { apply } from '../../packages/dsh-peernode-bots/index.js'
import { openOrderDatabase } from '../../packages/peer-node/lib/order-database.mjs'
import { orderLedger } from '../../packages/peer-node/lib/order-ledger.mjs'
import { parseOrder } from '../../packages/peer-node/lib/order-wire.mjs'
import { openSessionBots, sessionBotId, signedBotId } from '../peernode-local/session-bots/core.mjs'
import { indexExisting } from '../peernode-local/task-agent-adapter/sessions.mjs'
import { directoryFor } from '../peernode-local/task-agent-adapter/routing.mjs'
import { createDshSessionHost } from '../dsh-host.mjs'

function testDesk(client, members, events, mailbox) {
  const db=openOrderDatabase(':memory:')
  const allowed=sender=>members.some(m=>m.address===sender && sender!==client.id)
  const ledger=orderLedger(db,{expert:client.id,server:client.info.serverId,clock:Date.now,leaseMs:60000,allowed})
  return {
    binding:{address:client.id,serverId:client.info.serverId},
    ledger,close:()=>db.close(),
    async intake(id) {
      const msg=mailbox.find(m=>m.id===id && m.to[0]===client.id)
      assert.ok(msg && allowed(msg.from))
      const order=parseOrder(await client.read(msg))
      const queued=ledger.intake(msg,order)
      assert.equal(ledger.mail(id).acked,0)
      events.push('stored')
      msg.hops[0].ackedAt=Date.now()
      ledger.acked(id)
      events.push('acked')
      return queued
    },
    claim:ledger.claim,renew:ledger.renew,denial:ledger.denial,
    release:claim=>ledger.finish(claim,'release'),
    input(claim){
      const row=ledger.running(claim)
      const order=parseOrder(JSON.parse(ledger.mail(row.inputId).sealed).testBody)
      return {...order,messageId:row.inputId,revision:row.revision}
    },
    async effect(claim,step,fn){
      const intent=ledger.beginEffect(claim,step)
      if(intent.duplicate)return intent
      try {
        const value=await fn(intent.id)
        ledger.finishEffect(claim,intent.id,true)
        return {...intent,value}
      }catch(e){
        ledger.finishEffect(claim,intent.id,false)
        throw e
      }
    },
    submit(claim,result){
      assert.equal(result.reply,'isolated result')
      events.push('submitted')
      return ledger.finish(claim,'submit',JSON.stringify({testResult:result.reply}))
    },
  }
}

export function ports(t,{child=false}={}){
  const serverId='test-only'
  const core=openSessionBots(), events=[], letters=[], packets=[], assignments=new Map(), native=new Map()
  for(const [i,role] of ['Writer','Reviewer','Specialist'].entries()){
    const row={runtime:'dsh',workspace:'/joint',sessionId:'actor-'+i,address:'n_'+String(i+1).repeat(43),
      registration:'bound',state:'idle',archived:false,created:Date.now()-100,changed:Date.now()-1}
    if(child && i===1)row.parentSessionId='actor-0'
    const sid=sessionBotId(row)
    native.set(sid,row)
    assignments.set(sid,{role,task:'Inspect assigned scope'})
  }
  const live={serverId,native,nodes:new Map([...native.values()].map(r=>[r.address,{}])),
    roles:[],grok:[],historical:[],addressOnly:[]}
  const {issues}=indexExisting({core,sessionBotId,signedBotId,live,assignments})
  assert.deepEqual(issues,{})
  const current=directoryFor(live,core)
  const members=[...current.values()]
  const clients=members.map(me=>({
    id:me.address, info:{serverId,orderProtocol:1},
    async call(q){
      if(q.op==='peers')return {nodes:members.map(m=>({id:m.address,kind:'bot',runtime:m.runtime}))}
      const mine=letters.filter(m=>m.to[0]===me.address)
      if(q.op==='inbox')return {messages:mine.filter(m=>m.seq>q.after&&!m.hops[0].ackedAt).slice(0,q.limit),more:false}
      if(q.op==='message')return {message:mine.find(m=>m.id===q.id)}
      if(q.op==='feed')return {messages:letters.filter(m=>m.seq>q.after && (m.from===me.address || m.to[0]===me.address)),more:false}
      throw Error('NO_TRANSPORT_FOR_'+q.op)
    },
    async read(msg){
      assert.equal(msg.to[0],me.address)
      return msg.sealed.testBody
    },
    async sendOrder(packet){
      // Record a packet in memory only. Enforce the relay's retry contract.
      packets.push(structuredClone(packet))
      const old=letters.find(m=>m.from===me.address && m.requestId===packet.requestId)
      const body=JSON.stringify(packet.order)
      if(old) {
        if(old.sealed.testBody!==body || old.to[0]!==packet.to)throw Error('RETRY_CONFLICT')
        return {message:old,duplicate:true}
      }
      const message={id:randomUUID(),seq:letters.length+1,at:Date.now(),from:me.address,to:[packet.to],
        requestId:packet.requestId,channel:'plaza',mode:'private',orderRequest:true,parentId:null,
        sealed:{testBody:body},hops:[{target:packet.to,ackedAt:null}]}
      letters.push(message)
      return {message,duplicate:false}
    }
  }))
  const desks=clients.map(c=>testDesk(c,members,events,letters))
  const instances=[]
  t.after(()=>{for(const i of instances)i.dispose();for(const d of desks)d.close();core.close()})
  function bind(index,ctx,options={}){
    const sessionHost=createDshSessionHost({core,serverId,client:clients[index],desk:desks[index],participants:members,
      current:s=>current.get(s),currentLive:()=>live,
      readQuota:()=>({}),needs:[],resolveNative:row=>({...row,status:'idle',archived:false,parentLive:true,
        parentSessionId:native.get(row.sid).parentSessionId}),
      authorize:q=>['discover/list','dispatch/send','pending/index','receive/select','receive/read',
        'receive/intake','forward/select','forward/read','forward/send'].includes(q.action+'/'+q.stage),
      ...options})
    const instance=apply(ctx,{sessionHost})
    instances.push(instance)
    return instance
  }
  function host(){
    const registrations=new Map()
    const ctx={agents:new Map(),sessions:new Map(),tools:{
      register(t){assert.ok(!registrations.has(t.name));registrations.set(t.name,t);return ()=>registrations.delete(t.name)},
      get:n=>registrations.get(n),
    },systemPrompt:{context:()=>()=>{},section:()=>()=>{}},on:()=>()=>{},effect:fn=>fn()}
    ctx.agents.list=()=>[...ctx.agents.values()]
    for(const row of native.values()){
      const id=row.sessionId, session={id,header:{id,cwd:row.workspace}}
      if(row.parentSessionId)Object.assign(session.header,{origin:'subagent',parentSession:row.parentSessionId})
      ctx.sessions.set(id,session)
      ctx.agents.set(id,{id,session})
    }
    return {ctx,registrations}
  }
  function plugin(sender,mode='core') {
    const {ctx,registrations}=host()
    let stop
    ctx.effect=fn=>{stop=fn()}
    const app=apply(ctx,{dbPath:':memory:',coreToolOwnership:mode,roleRouteFor:sender.roleRouteFor,
      authorize:r=>r.action==='peernode_role_order'})
    t.after(()=>stop?.())
    return {app,ctx,registrations,invoke:(n,args)=>registrations.get('peernode_role_order')
      .execute(args,{agent:ctx.agents.get('actor-'+n)})}
  }
  return {live,core,events,letters,packets,members,clients,desks,bind,host,plugin,current,serverId}
}

export const task={taskId:'order-001',role:'Reviewer',task:'Review isolated references'}
export const hint=m=>({protocol:'peernode.wake/1',id:m.messageId,seq:m.seq})
