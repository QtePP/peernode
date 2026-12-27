// A signed PeerNode private letter carries one bounded application message.
// The relay does not have to understand the runtime or the task.
import {createHash,randomUUID} from 'node:crypto'

export const version='peernode.duplex/1'
export const requestPrefix='pn-wake-request-', resultPrefix='pn-wake-result-'
export const digest=value=>createHash('sha256').update(value).digest('hex')
export const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x)
export const address=x=>typeof x==='string'&&/^n_[a-zA-Z0-9_-]{43}$/.test(x)
export const reference=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,59}$/.test(x)
const kind=x=>typeof x==='string'&&/^[a-z][a-z0-9._-]{0,47}$/.test(x)
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const pos=x=>Number.isSafeInteger(x)&&x>0
export function ensure(ok,code='NOT_AUTHORIZED'){
  if(!ok)throw Object.assign(new Error(code),{code})
}
export function binding(input){
  ensure(input && address(input.address)&&uuid(input.serverId)&&hash(input.sid)&&
    pos(input.revision)&&kind(input.runtime),'BAD_BINDING')
  const {serverId,address:id,sid,revision,runtime}=input
  const fingerprint=digest(JSON.stringify([version,serverId,id,sid,revision,runtime]))
  return Object.freeze({serverId,address:id,sid,revision,runtime,fingerprint})
}
export function messageText(text){
  ensure(typeof text==='string'&&text.trim().length&&text.length<=3500&&text.isWellFormed()&&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text),'INVALID_TEXT')
  return text
}
export function checkTask(ref,type,ttlMs){
  ensure(reference(ref)&&kind(type)&&pos(ttlMs)&&ttlMs<=600000,'INVALID_TASK')
}
export const requestKey=ref=>{ensure(reference(ref),'BAD_REFERENCE');return requestPrefix+ref}
export const resultKey=id=>{ensure(uuid(id),'BAD_ORIGINAL');return resultPrefix+id}
export function request({self,peer,ref,type,text,now,ttlMs}){
  checkTask(ref,type,ttlMs)
  ensure(pos(now),'BAD_TIME')
  return {protocol:version,kind:'request',ref,type,from:self.fingerprint,to:peer.fingerprint,
    issued:now,until:now+ttlMs,nonce:randomUUID(),text:messageText(text)}
}
export function response(q,id,text){
  ensure(q.kind==='request'&&uuid(id),'BAD_ORIGINAL')
  return {...q,kind:'result',from:q.to,to:q.from,text:messageText(text),parent:id}
}
export function direct(m,from,to){
  ensure(m&&uuid(m.id)&&pos(m.seq)&&pos(m.at)&&m.from===from&&m.to?.length===1&&
    m.to[0]===to&&from!==to&&m.mode==='private'&&m.channel==='plaza'&&m.sealed&&
    (m.parentId===null||uuid(m.parentId))&&!m.receipt&&!m.orderRequest&&!m.orderResponse&&
    !m.bridged&&!m.noDesktopNotify&&!m.cardId&&m.hops?.length===1&&m.hops[0].target===to,
    'NOT_DIRECT')
  return m
}
export function encode(q){
  const text=JSON.stringify(q)
  ensure(text.length<=7900,'TOO_LONG')
  return text
}
export function decode(text,m,from,to,now){
  ensure(typeof text==='string'&&text.length<=7900,'BAD_BODY')
  let obj
  try{obj=JSON.parse(text)}catch{ensure(false,'BAD_BODY')}
  const isResult=m.parentId!==null
  ensure(obj?.protocol===version&&obj.kind===(isResult?'result':'request')&&
    obj.from===from.fingerprint&&obj.to===to.fingerprint&&uuid(obj.nonce)&&
    pos(obj.issued)&&pos(obj.until)&&obj.issued<=m.at+30000&&obj.until>m.at&&
    pos(now)&&now>=obj.issued-30000&&now<obj.until&&m.at<=now+30000,'STALE_OR_MISMATCHED')
  checkTask(obj.ref,obj.type,obj.until-obj.issued)
  const canonical={protocol:version,kind:obj.kind,ref:obj.ref,type:obj.type,from:obj.from,to:obj.to,
    issued:obj.issued,until:obj.until,nonce:obj.nonce,text:messageText(obj.text),
    ...(isResult?{parent:m.parentId}:{})}
  // This version has exactly one serialization. Reject extra/duplicate keys.
  ensure(encode(canonical)===text,'NON_CANONICAL')
  return Object.freeze(canonical)
}
export function linkResult(q,r,id){
  ensure(q.kind==='request'&&r.kind==='result'&&r.parent===id&&q.from===r.to&&q.to===r.from&&
    ['ref','nonce','type','issued','until'].every(k=>q[k]===r[k]),'UNRELATED_RESULT')
}
