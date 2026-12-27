// A direct phone letter has a private local ref but no bridge id. It must
// never shadow other, unrelated messages without bridge ids.
export function bridgeLetters(rows){
  const copies=new Map()
  for(const row of rows){
    const id=row.letter?.remoteId
    if(typeof id==='string'&&id.trim()&&!copies.has(id))copies.set(id,row)
  }
  return copies
}

// Body reads require an explicit user action and server-side owner checks. Never
// persist them in the roster, search index, browser storage or graph.
// Overlay verified transport metadata on the exact original, not on a
// similarly named peer or the parent of a reply. Retain working local reads.
export function combineExchanges(archive,exchanges) {
  const merged=archive.slice(), positions=new Map()
  for (const [i,r] of archive.entries()){
    const id=r.letter?.remoteId
    if(id)positions.set(id,positions.has(id)?null:i)
  }
  for(const row of exchanges){
    const edge=row.native, id=edge?.remoteId, index=positions.get(id)
    if(!id||index===undefined){merged.push(row);continue}
    if(index===null)continue
    const existing=merged[index], letter=existing.letter
    if(edge.seq!==letter.seq||edge.at!==letter.at)continue
    const p=existing.parts[0]
    if(edge.direction==='toMac'&&letter.outgoing===true ||
       edge.direction==='toCloud'&&letter.outgoing===false)continue
    if(existing.available||!row.available){
      merged[index]={...existing,cloudRoute:edge.direction,
        letter:{...letter,replyToSeq:edge.replyToSeq,replied:letter.replied||edge.replied}}
    } else {
      // Preserve the archive's reviewed Plaza aliases in the chooser only.
      // The reader verifies original signed addresses for the whole pair.
      merged[index]={...row,parts:[p],cloudRoute:edge.direction}
    }
  }
  return merged
}

export function privateExchanges({owner,changed}){
  let version,epoch=0,selection=0,rows=[],actors=[],inflight=null,opening=false,pending=null,timer
  let sources=[], consoleMode=false
  const bodies=new Map()
  async function request(data,timeout,signal){
    const response=await fetch('/api/local-dialogue',{method:'POST',mode:'same-origin',
      credentials:'omit',cache:'no-store',redirect:'error',signal:signal ?? AbortSignal.timeout(timeout),
      headers:{'Content-Type':'application/json','PeerNode-View':'local-dialogue'},body:JSON.stringify(data)})
    if(!response.ok)throw Error('unavailable')
    return response.json()
  }
  function close(){
    selection++;pending=null
    bodies.clear()
    clearTimeout(timer)
  }
  function unavailable(id,reason){
    bodies.set(id,{missing:true,reason})
  }
  function reset(){
    epoch++
    // An obsolete metadata fetch must not delay a newly verified reader.
    inflight?.abort()
    inflight=null
    version=undefined;actors=[];rows=[];sources=[];consoleMode=false;close()
  }
  async function sync(refresh=false){
    if(!owner()||document.hidden||inflight)return
    const started=epoch
    const controller=new AbortController()
    const deadline=setTimeout(()=>controller.abort(),40000)
    inflight=controller
    try{
      const data=await request(refresh?{op:'exchanges',refresh:true}:{op:'exchanges',version},40000,controller.signal)
      if(started!==epoch||!owner()||version===data.version)return
      const waiting=pending
      close()
      version=data.version;actors=data.actors;sources=data.sources
      consoleMode=data.readingMode==='current-console'
      rows=data.rows.map(item=>{
        const {from,to,source,ref,at,seq,available}=item
        const id='exchange:'+ref, grok=source==='grok'
        const channel=item.external?(item.direction==='toMac'?'Grok 云端 → 本机':'本机 → Grok 云端'):source==='antigravity'?(item.kind==='session'?'反重力 · 本地会话（元数据）':'反重力 · 3889 通信（元数据）'):grok?(item.signer?'Grok Bot · Mac 签名端参与':(item.mirrored?'Grok Bot 内部 · 脱敏镜像':'Grok Bot 内部')):'DSH 内部'
        return {id,local:true,native:item,cloudRoute:item.direction,ref,available,kind:'a2a',channel,
          unbound:from.startsWith('archive-')||to.startsWith('archive-'),
          letter:grok&&!item.mirrored?item:null,
          message:{id,roomId:'local-mail',createdAt:at,subject:grok?(item.mirrored?'Grok Bot 内部镜像 · 脱敏摘要':'加密私信 #'+seq):source==='antigravity'?'反重力元数据':'原生消息'},
          parts:[{from,to,body:''}]}
      })
      if(waiting && rows.some(r=>r.id===waiting.id && r.available))unavailable(waiting.id,'changed')
      changed()
    }catch{
      if(started===epoch){reset();sources=[{ok:false,source:'internal'}];changed()}
    }finally{
      clearTimeout(deadline)
      if(inflight===controller)inflight=null
    }
  }
  async function open(id){
    const row=rows.find(r=>r.id===id), reader=owner()
    if(!row?.available||!reader||opening||document.hidden)return
    const active=bodies.get(id)
    close()
    if(active?.text){changed();return}
    const check=selection,revision=version
    opening=true
    // The pending marker contains no body. A temporary OS prompt can hide
    // the tab and return before the response, without revealing any data.
    pending={id}
    changed()
    try{
      const data=await request({op:'exchange-body',ref:row.ref,version:revision},100000)
      if(check!==selection||reader!==owner())return
      if(document.hidden){unavailable(id,'hidden');return}
      if(version!==revision||data.version!==revision){unavailable(id,'changed');return}
      const pair=row.parts[0]
      const expected=rows.filter(r=>{
        const p=r.parts[0]
        return r.available && r.native.source===row.native.source &&
          ((p.from===pair.from&&p.to===pair.to)||(p.from===pair.to&&p.to===pair.from))
      })
      const incoming=new Map()
      for(const item of data.entries||[]){
        if(!item||typeof item.ref!=='string'||incoming.has(item.ref))throw Error('invalid result')
        incoming.set(item.ref,item)
      }
      // Keep each original attached to its own ref. Missing or partial data
      // must never look like a successful, empty conversation.
      for(const r of expected){
        const item=incoming.get(r.ref)
        if(typeof item?.text==='string'&&item.text.trim())bodies.set(r.id,item)
        else unavailable(r.id,'missing')
      }
      timer=setTimeout(()=>{close();changed()},180000)
    }catch{
      if(selection===check&&reader===owner()){bodies.clear();unavailable(id,'failed')}
    }finally{
      opening=false
      if(check===selection){pending=null;changed()}
    }
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){
      if(bodies.size){close();changed()}
    }else if(!pending)void sync()
  })
  window.addEventListener('pagehide',reset)
  setInterval(()=>sync(),90000)
  return {reset,close,sync,open,body:id=>owner()&&!document.hidden?(pending?.id===id?{loading:true}:bodies.get(id)):undefined,
    get currentConsole(){return !!owner() && consoleMode},
    get rows(){return owner()?rows:[]},get sources(){return sources},
    get actors(){return new Map(actors.map(a=>[a.id,a]))},
    merge(directory){
      if(!owner())return directory
      const merged=new Map(directory)
      for(const actor of actors)if(!merged.has(actor.id))merged.set(actor.id,actor)
      return merged
    }}
}
