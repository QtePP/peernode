// The local bridge reads routing columns only. Inbox and model content never
// enter it. Remote runtimes can supply their own authenticated hint source.
import {watch,lstatSync,realpathSync} from 'node:fs'
import {dirname,basename,isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {binding,ensure,uuid,requestPrefix,resultPrefix} from './wake-wire.mjs'

export function localWakeSource({file,serverId,onError=()=>{},recheckMs=15000}){
  ensure(isAbsolute(file)&&realpathSync(file)===file&&uuid(serverId),'INVALID_STORE')
  const orig=lstatSync(file)
  ensure(orig.isFile()&&orig.nlink===1&&!(orig.mode&0o022)&&
    (!process.getuid||orig.uid===process.getuid()),'UNTRUSTED_STORE')
  ensure(Number.isSafeInteger(recheckMs)&&recheckMs>=1000,'BAD_RECHECK')
  const listeners=new Map()
  let watching=[],last=0,delay,safety,active=false,changed=false
  function read(fn){
    const f=lstatSync(file)
    ensure(f.dev===orig.dev&&f.ino===orig.ino&&f.isFile()&&f.nlink===1&&!(f.mode&0o022),'REPLACED')
    const db=new DatabaseSync(file,{readOnly:true,allowExtension:false})
    try{
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=600; BEGIN')
      ensure(db.prepare("SELECT value FROM settings WHERE key='id'").get()?.value===serverId,'WRONG_RELAY')
      return fn(db)
    }finally{db.close()}
  }
  function fail(err){
    try{onError(/^[A-Z_]{2,50}$/.test(err?.code)?err.code:'UNCONFIRMED')}catch{}
  }
  function schedule(reset=false){
    if(!listeners.size)return
    if(reset)last=0
    changed=true
    if(active||delay)return
    delay=setTimeout(()=>{delay=null;void scan()},25)
  }
  async function scan(){
    if(!listeners.size||active)return
    active=true;changed=false
    try{
      const peers=JSON.stringify([...listeners.keys()])
      const page=read(db=>db.prepare(`SELECT m.seq,m.at,m.id,m.requestId,d.target
        FROM messages m JOIN delivery d ON d.message=m.id
        WHERE m.seq>? AND d.target IN (SELECT value FROM json_each(?))
          AND d.ackedAt IS NULL AND m.channel='plaza' AND m.mode='private'
          AND m.sealed IS NOT NULL AND m.at>=?
          AND ((m.requestId GLOB ? AND m.parentId IS NULL)
            OR (m.requestId GLOB ? AND m.parentId IS NOT NULL))
          AND NOT EXISTS (SELECT 1 FROM delivery d2 WHERE d2.message=m.id AND d2.target<>d.target)
          AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.incoming=m.id OR t.reply=m.id)
        ORDER BY m.seq LIMIT 128`).all(last,peers,Date.now()-630000,requestPrefix+'*',resultPrefix+'*'))
      if(page.length)last=page.at(-1).seq
      if(page.length===128)changed=true
      // Per-session serialization is enforced by the host. A slow endpoint
      // cannot stop another session from receiving its own event.
      for(const {id,seq,requestId,target} of page){
        const entry=listeners.get(target)
        if(!entry||entry.pending.has(id))continue
        entry.pending.add(id)
        Promise.resolve().then(()=>entry.notify({id,seq,requestId}))
          .catch(fail).finally(()=>entry.pending.delete(id))
      }
    }catch(err){fail(err)}
    finally{active=false;if(changed)schedule()}
  }
  function bind(){
    const error=e=>{fail(e);schedule()}
    const bindFile=p=>{
      try{
        const subscriber=watch(p,(event)=>{
          if(event==='rename'){subscriber.close();watching=watching.filter(x=>x!==subscriber)}
          schedule()
        })
        subscriber.path=p;subscriber.on('error',error);watching.push(subscriber)
      }catch(err){if(err.code!=='ENOENT')throw err}
    }
    const dir=watch(dirname(file),(event,name)=>{
      if(!name||String(name).startsWith(basename(file))){
        if(event==='rename')for(const p of [file,file+'-wal']){
          if(!watching.some(w=>w.path===p))try{bindFile(p)}catch(e){fail(e)}
        }
        schedule()
      }
    })
    dir.on('error',error);watching.push(dir)
    bindFile(file);bindFile(file+'-wal')
    // Reconcile a coalesced filesystem event, without contacting the
    // runtime. Already claimed IDs cannot run a second time.
    safety=setInterval(()=>schedule(true),recheckMs)
  }
  function unbind(){
    clearTimeout(delay);clearInterval(safety);delay=null
    for(const w of watching)w.close()
    watching=[];last=0
  }
  function subscribe(identity,notify){
    const me=binding(identity)
    ensure(me.serverId===serverId&&!listeners.has(me.address)&&typeof notify==='function','INVALID_SUBSCRIBER')
    read(db=>ensure(db.prepare("SELECT 1 FROM nodes WHERE id=? AND kind='bot'").get(me.address),'UNREGISTERED'))
    const entry={notify,pending:new Set()}
    listeners.set(me.address,entry)
    try{
      if(listeners.size===1)bind()
      schedule(true)
    }catch(e){listeners.delete(me.address);if(!listeners.size)unbind();throw e}
    return ()=>{
      if(listeners.get(me.address)!==entry)return
      listeners.delete(me.address)
      if(!listeners.size)unbind()
    }
  }
  return Object.freeze({subscribe})
}
