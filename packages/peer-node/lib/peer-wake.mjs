// Runtime-independent two-way delivery. The application supplies a single
// verified client, current local binding, peer resolver, policy and runtime.
// There is no master client and no way for message text to choose a launcher.
import {binding,digest,requestKey,resultKey,requestPrefix,uuid,ensure,messageText,checkTask,
  encode,decode,direct,request,response,linkResult} from './wake-wire.mjs'
export {binding as wakeBinding,version as wakeProtocol,requestPrefix,resultPrefix} from './wake-wire.mjs'
export {openWakeJournal} from './wake-journal.mjs'

const same=(a,b)=>a.fingerprint===b.fingerprint
const failed=x=>Object.assign(new Error('HELD'),{code:'HELD',stage:x})
const acked=m=>m.hops[0].ackedAt!=null
const short=job=>({ref:job.ref,phase:job.phase,requestId:job.requestId,requestSeq:job.requestSeq,
  resultId:job.resultId,resultSeq:job.resultSeq,holdStage:job.holdStage})
const verifiedProof=(x,self,from,to)=>{
  ensure(x?.sid===self.sid&&x.revision===self.revision&&x.resumed===true&&x.completed===true&&
    Number.isSafeInteger(x.started)&&Number.isSafeInteger(x.ended)&&x.started>=from&&x.started<=x.ended&&x.ended<=to,
    'NATIVE_TURN_UNPROVEN')
  const p={started:x.started,ended:x.ended,resumed:true,completed:true}
  for(const field of ['newProcess','processExited','historyMatched','wasIdle','modelRan'])
    if(typeof x[field]==='boolean')p[field]=x[field]
  for(const field of ['beforeItems','afterItems','inferences','toolCalls','inputTokens','outputTokens'])
    if(Number.isSafeInteger(x[field])&&x[field]>=0)p[field]=x[field]
  if(typeof x.turnId==='string'&&x.turnId)p.turnFingerprint=digest(x.turnId)
  return p
}
export function createWakeEndpoint({client,journal,current,resolve,authorize,resume,clock=Date.now}){
  const me=binding(journal.me)
  ensure(client.id===me.address&&client.info?.serverId===me.serverId&&
    [current,resolve,authorize,resume].every(x=>typeof x==='function'),'ENDPOINT_UNAVAILABLE')
  async function actor(){
    ensure(client.id===me.address&&client.info.serverId===me.serverId&&same(binding(await current()),me),'REBIND')
  }
  async function peerFor(addr){
    ensure(addr!==me.address,'SELF')
    const peer=binding(await resolve(addr))
    ensure(peer.address===addr&&peer.serverId===me.serverId,'UNBOUND')
    return peer
  }
  async function permit(peer,ref,type,stage,until,ids={}){
    await actor()
    ensure(clock()<until&&same(peer,await peerFor(peer.address)),'EXPIRED_OR_CHANGED')
    const allowed=await authorize(Object.freeze({self:me,peer,ref,type,stage,until,...ids}))
    await actor()
    ensure(allowed===true&&clock()<until&&same(peer,await peerFor(peer.address)),'DENIED_OR_EXPIRED')
  }
  async function message(id,from,to){
    ensure(uuid(id),'ID_REQUIRED')
    const {message:m}=await client.call({op:'message',id})
    ensure(m?.id===id,'WRONG_MESSAGE')
    return direct(m,from.address,to.address)
  }
  async function frame(m,from,to){
    return decode(await client.read(m),m,from,to,clock())
  }
  function hold(job,stage){
    try{journal.update(job,'held',clock(),{holdStage:stage})}catch{}
    throw failed(stage)
  }
  async function ask({to,ref,type='text',text,ttlMs=600000}){
    checkTask(ref,type,ttlMs)
    messageText(text)
    await actor()
    const peer=await peerFor(to),bodyHash=digest(text)
    const prior=journal.outgoing(ref)
    if(prior){
      ensure(prior.peerBinding===peer.fingerprint&&prior.type===type&&prior.bodyHash===bodyHash,'TASK_CONFLICT')
      return {...short(prior),duplicate:true}
    }
    const now=clock()
    const q=request({self:me,peer,ref,type,text,now,ttlMs})
    await permit(peer,ref,type,'send',q.until)
    let {job,duplicate}=journal.reserve({kind:'out',ref,peer,type,untilMs:q.until,bodyHash,now:clock()})
    if(duplicate)return {...short(job),duplicate:true}
    let stage='prepare'
    try{
      const raw=encode(q)
      await permit(peer,ref,type,'send',q.until)
      job=journal.update(job,'sending',clock())
      stage='send'
      const {message:m,duplicate:sentBefore}=await client.send({mode:'private',channel:'plaza',
        to:[peer.address],requestId:requestKey(ref),text:raw})
      direct(m,me.address,peer.address)
      ensure(!sentBefore&&m.parentId===null&&await client.read(m)===raw,'SEND_UNCONFIRMED')
      job=journal.update(job,'waiting',clock(),{requestId:m.id,requestSeq:m.seq,requestAt:m.at})
      return {...short(job),duplicate:false}
    }catch{hold(job,stage)}
  }
  async function acknowledge(m,peer,q){
    await permit(peer,q.ref,q.type,'ack',q.until,{id:m.id})
    const prior=await message(m.id,peer,me)
    ensure(!acked(prior)&&prior.seq===m.seq&&prior.parentId===m.parentId,'OTHER_CONSUMER')
    await permit(peer,q.ref,q.type,'ack',q.until,{id:m.id})
    const result=await client.call({op:'ack',id:m.id})
    ensure(result.id===m.id&&Number.isSafeInteger(result.ackedAt)&&result.ackedAt>=m.at,'UNKNOWN_ACK')
    return result.ackedAt
  }
  async function deliver({id,seq,requestId},signal){
    ensure(uuid(id)&&Number.isSafeInteger(seq)&&seq>0,'BAD_HINT')
    await actor()
    const done=journal.claimed(id)
    if(done){
      ensure((done.kind==='in'?done.requestSeq:done.resultSeq)===seq,'HINT_MISMATCH')
      return {...short(done),duplicate:true}
    }
    const {message:m}=await client.call({op:'message',id})
    ensure(m?.id===id&&m.seq===seq,'HINT_MISMATCH')
    const peer=await peerFor(m.from)
    direct(m,peer.address,me.address)
    ensure(!acked(m),'ALREADY_RECEIVED')
    const returning=m.parentId!==null
    const outgoing=returning?journal.original(m.parentId):undefined
    if(returning)ensure(outgoing?.phase==='waiting'&&outgoing.peerBinding===peer.fingerprint&&
      outgoing.requestSeq<m.seq&&outgoing.untilMs>clock(),'UNEXPECTED_REPLY')
    // Hints never authorize work. Revalidate the decrypted typed message
    // and the adjacent sender against the caller's actual signed client.
    const deliveryKey=requestId??m.requestId
    const projected=m.wakeKind===(returning?'result':'request') && /^[a-f0-9]{64}$/.test(m.wakeKeyHash)
    if(client.info.wakeProtocol||m.wakeKind||m.wakeKeyHash)ensure(projected,'UNVERIFIED_ROUTE')
    if(deliveryKey!==undefined){
      ensure(typeof deliveryKey==='string'&&(returning?deliveryKey===resultKey(m.parentId):
        deliveryKey.startsWith(requestPrefix))&&(!projected||m.wakeKeyHash===digest(deliveryKey)),'UNVERIFIED_ROUTE')
    }else ensure(projected,'UNVERIFIED_ROUTE')
    const q=await frame(m,peer,me)
    const key=returning?resultKey(m.parentId):requestKey(q.ref)
    ensure((projected||deliveryKey===key)&&(!projected||m.wakeKeyHash===digest(key))&&
      (requestId===undefined||requestId===key)&&
      (m.requestId===undefined||m.requestId===key),'NAMESPACE_MISMATCH')
    const phase=returning?'resume':'work'
    const ids={id,seq,parentId:m.parentId}
    await permit(peer,q.ref,q.type,phase,q.until,ids)
    let original
    if(returning){
      const root=await message(m.parentId,me,peer)
      ensure(root.parentId===null&&root.seq===outgoing.requestSeq&&acked(root)&&
        root.hops[0].ackedAt<=m.at,'PARENT_UNCONFIRMED')
      original=await frame(root,me,peer)
      linkResult(original,q,root.id)
      ensure(outgoing.ref===q.ref&&outgoing.type===q.type&&outgoing.bodyHash===digest(original.text)&&
        outgoing.untilMs===q.until,'ROOT_CHANGED')
    }
    signal?.throwIfAborted()
    let job
    if(returning){
      job=journal.update(outgoing,'inspecting',clock(),{
        resultId:id,resultSeq:seq,resultAt:m.at,answerHash:digest(q.text),acceptedAt:clock()})
    }else{
      const r=journal.reserve({kind:'in',ref:q.ref,peer,type:q.type,untilMs:q.until,bodyHash:digest(q.text),request:m,now:clock()})
      if(r.duplicate)return {...short(r.job),duplicate:true}
      job=journal.update(r.job,'running',clock(),{acceptedAt:clock()})
    }
    let stage=phase
    try{
      await permit(peer,q.ref,q.type,phase,q.until,ids)
      ensure(!acked(await message(m.id,peer,me)),'CONCURRENT_ACK')
      await permit(peer,q.ref,q.type,phase,q.until,ids)
      const started=clock()
      const ttl=q.until-started
      ensure(ttl>0,'EXPIRED')
      const deadline=AbortSignal.timeout(ttl)
      const stop=signal?AbortSignal.any([signal,deadline]):deadline
      stop.throwIfAborted()
      const turn=await resume(Object.freeze({phase,ref:q.ref,type:q.type,self:me,peer,until:q.until,
        ...ids,task:returning?original.text:q.text,result:returning?q.text:undefined}),stop)
      stop.throwIfAborted()
      const proof=verifiedProof(turn?.proof,me,started,clock())
      const answer=messageText(turn.text)
      job=journal.update(job,returning?'reviewed':'produced',clock(),{started:proof.started,
        ended:proof.ended,proof:JSON.stringify(proof),...(returning?{}:{answerHash:digest(answer)})})
      stage='ack'
      const ackAt=await acknowledge(m,peer,q)
      if(returning){
        job=journal.update(job,'done',clock(),{ackAt})
        return {...short(job),duplicate:false,review:answer,result:q.text}
      }
      stage='reply'
      const raw=encode(response(q,id,answer))
      await permit(peer,q.ref,q.type,'reply',q.until,ids)
      job=journal.update(job,'replying',clock(),{ackAt})
      const sent=await client.send({mode:'private',channel:'plaza',to:[peer.address],
        parentId:id,requestId:resultKey(id),text:raw})
      const reply=direct(sent.message,me.address,peer.address)
      ensure(!sent.duplicate&&reply.parentId===id&&reply.at>=ackAt&&await client.read(reply)===raw,'UNCONFIRMED_REPLY')
      job=journal.update(job,'replied',clock(),{resultId:reply.id,resultSeq:reply.seq,resultAt:reply.at,reportedAt:clock()})
      return {...short(job),duplicate:false}
    }catch{hold(job,stage)}
  }
  return Object.freeze({identity:me,ask,deliver,inspect:ref=>journal.inspect(ref)})
}
