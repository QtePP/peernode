// Optional host-side lifecycle connector. A host may supervise one Bot or
// many local sessions. It has no coordinator, identity, or global signer.
import {createWakeEndpoint} from './peer-wake.mjs'
import {binding,ensure} from './wake-wire.mjs'

export function createWakeHost({source,onStatus=()=>{},onResult=()=>{}}={}){
  ensure(typeof source?.subscribe==='function','NO_DELIVERY_SOURCE')
  const active=new Map(),sessions=new Map()
  function publish(entry,state,fields={}){
    entry.state=state
    try{onStatus(Object.freeze({address:entry.me.address,sid:entry.me.sid,state,...fields}))}catch{}
  }
  function register(options){
    const endpoint=createWakeEndpoint(options),me=binding(endpoint.identity)
    const key=me.serverId+'/'+me.address,slot=me.serverId+'/'+me.sid
    ensure(!active.has(key)&&!sessions.has(slot),'ALREADY_REGISTERED')
    const cancel=new AbortController()
    const e={me,endpoint,cancel,chain:Promise.resolve(),depth:0,state:'starting'}
    active.set(key,e);sessions.set(slot,e)
    const notify=hint=>{
      if(cancel.signal.aborted)return Promise.resolve()
      // Queue only locator fields; never accept an address, prompt or launcher
      // from an external notification.
      const {id,seq,requestId}=hint||{}
      e.depth++
      const task=e.chain.then(async()=>{
        if(cancel.signal.aborted)return
        publish(e,'checking',{seq})
        try{
          const result=await endpoint.deliver({id,seq,requestId},cancel.signal)
          if(!result.duplicate){
            try{await onResult(me,result)}catch{publish(e,'observer-error',{seq})}
          }
          return result
        }catch(err){
          const reason=/^[A-Z_]{2,45}$/.test(err?.code)?err.code:'UNCONFIRMED'
          publish(e,reason==='HELD'?'held':'ignored',{seq,reason})
          return {status:'skipped',reason}
        }
      })
      e.chain=task.finally(()=>{
        e.depth--
        if(!e.depth&&!cancel.signal.aborted)publish(e,'listening')
      })
      return task
    }
    try{
      e.release=source.subscribe(me,notify)
      ensure(typeof e.release==='function','SUBSCRIPTION_FAILED')
    }catch(err){
      cancel.abort();active.delete(key);sessions.delete(slot)
      throw err
    }
    publish(e,'listening')
    return Object.freeze({
      identity:me,
      async ask(input){
        ensure(active.get(key)===e&&!cancel.signal.aborted,'DETACHED')
        return endpoint.ask(input)
      },
      inspect:endpoint.inspect,
      status:()=>({state:e.state,queued:e.depth}),
      async close(){
        if(cancel.signal.aborted)return e.chain
        cancel.abort()
        try{e.release()}finally{
          await e.chain
          active.delete(key);sessions.delete(slot);publish(e,'closed')
        }
      },
    })
  }
  return Object.freeze({register,size:()=>active.size,
    status:()=>Array.from(active.values(),e=>({...e.me,state:e.state,queued:e.depth}))})
}
