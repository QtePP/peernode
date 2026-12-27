// One adapter per runtime, any number of independent peer identities.
// The signed client and native host are supplied by the owning application.
// Neither the wire format nor a directory record authorizes model execution.
import {join} from 'node:path'
import {sessionBotId} from './session-bots.mjs'
import {signedBotId,isTechnicalRuntime} from './role-mailbox.mjs'
import {binding,digest,ensure,uuid} from './wake-wire.mjs'
import {openWakeJournal} from './peer-wake.mjs'
import {createWakeHost} from './wake-host.mjs'

// An external notification is only an ID and a sequence number. The
// signed client fetches the actual letter and checks the relay's wakeKeyHash.
// Older versions need localWakeSource to read the real request namespace.
export function createWakeSignals(){
  const receivers=new Map()
  return Object.freeze({
    subscribe(me,notify){
      const key=me.serverId+'/'+me.address
      ensure(!receivers.has(key)&&typeof notify==='function','SUBSCRIBER_CONFLICT')
      receivers.set(key,notify)
      return ()=>{if(receivers.get(key)===notify)receivers.delete(key)}
    },
    async notify({serverId,address,id,seq}){
      ensure(uuid(id)&&Number.isSafeInteger(seq)&&seq>0,'BAD_HINT')
      const deliver=receivers.get(serverId+'/'+address)
      if(!deliver)return {status:'not-attached'}
      const result=await deliver({id,seq})
      // The external notifier never gets the private result, role or task.
      return {status:result?.phase??result?.status??'ignored'}
    }
  })
}

export function createWakeProvider({directory,source,onResult,onStatus,resolvePeer,authorize}){
  ensure(typeof resolvePeer==='function'&&typeof authorize==='function','EXPLICIT_POLICY_REQUIRED')
  const host=createWakeHost({source,onResult,onStatus})
  const adapters=new Map(),records=new Map()
  function use(runtime,adapter){
    ensure(typeof runtime==='string'&&/^[a-z][a-z0-9._-]{0,47}$/.test(runtime)&&
      !isTechnicalRuntime(runtime)&&!adapters.has(runtime)&&typeof adapter?.identify==='function'&&
      typeof adapter?.resume==='function','BAD_ADAPTER')
    adapters.set(runtime,adapter)
    return ()=>adapters.delete(runtime)
  }
  function onRegistered(runtime,handle){
    return async client=>{
      const adapter=adapters.get(runtime)
      ensure(adapter,'ADAPTER_REQUIRED')
      const serverId=client.info.serverId,address=client.id
      const {node}=await client.call({op:'self'})
      ensure(node?.id===address&&node.kind==='bot'&&!isTechnicalRuntime(node.runtime),'NOT_A_BOT')
      const identify=async()=>{
        ensure(adapters.get(runtime)===adapter,'ADAPTER_OFFLINE')
        const current=await adapter.identify(handle,{serverId,address,runtime})
        ensure(current?.verified===true&&current.address===address&&current.serverId===serverId&&
          current.runtime===runtime&&!current.archived&&current.enabled===true,'UNVERIFIED_OWNER')
        ensure(['session','bot'].includes(current.kind),'MISSING_KIND')
        const sid=current.kind==='session'?
          sessionBotId({runtime,workspace:current.workspace,sessionId:current.sessionId},
            {agentNamespace:current.agentNamespace}):signedBotId(serverId,address)
        return binding({sid,address,runtime,serverId,revision:current.revision})
      }
      const me=await identify()
      const key=digest(JSON.stringify([serverId,address]))
      ensure(!records.has(key),'ALREADY_REGISTERED')
      const journal=openWakeJournal(join(directory,key+'.sqlite'),me)
      const resolve=async peer=>{
        const registered=await resolvePeer({self:me,address:peer})
        ensure(registered?.verified===true&&registered.enabled===true&&
          !isTechnicalRuntime(registered.runtime)&&!registered.archived,'UNBOUND_PEER')
        return binding(registered)
      }
      try{
        const endpoint=host.register({client,journal,current:identify,resolve,authorize,
          resume:(event,signal)=>adapter.resume(handle,event,signal)})
        let closed=false
        const attached=Object.freeze({...endpoint,async close(){
          if(closed)return
          closed=true
          try{await endpoint.close()}finally{records.delete(key);journal.close()}
        }})
        records.set(key,attached)
        return attached
      }catch(e){journal.close();throw e}
    }
  }
  return Object.freeze({use,onRegistered,status:host.status,
    async close(){await Promise.all([...records.values()].map(h=>h.close()));adapters.clear()}})
}
