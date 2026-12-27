export const sourceLabels={codex:'Codex',dsh:'DSH',grok:'Grok Bot',build:'Grok Build',freehand:'Freehand'}
const address = id => typeof id==='string' && /^n_[\w-]{43}$/.test(id)
const label = s => typeof s==='string' && s.length<=128 &&
  !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(s) ? s.trim() : ''
export const legacyRuntime = id => id==='local-codex'?'codex':id==='local-dsh'?'dsh':''
export const botName = bot => !bot.task || bot.name.includes(bot.task) || (bot.previousNames && bot.name.endsWith('｜PeerNode')) ? bot.name :
  bot.task.includes(bot.name)?bot.task:bot.name+' · '+bot.task

// Only an explicit directory entry can be opened in the relay. A saved
// speaker, a runtime label or a desktop registration cannot grant this.
export function botDirectory(items) {
  const bots=new Map(), seen=new Set()
  for(const item of Array.isArray(items)?items:[]){
    const id=item?.address
    if(!address(id))continue
    if(seen.has(id)){bots.delete(id);continue}
    seen.add(id)
    if(item.registered!==true || !['codex','dsh'].includes(item.runtime) || !label(item.name))continue
    bots.set(id,{id,address:id,name:label(item.name),task:label(item.task),runtime:item.runtime,
      ...(Array.isArray(item.previousNames)?{previousNames:item.previousNames.map(label).filter(Boolean)}:{}),
      state:label(item.state),signed:true,registered:true,owner:item.owner===true,
      historical:item.historical===true,archived:item.archived===true,
      canSend:item.canSend===true,sendReason:label(item.sendReason)})
  }
  return bots
}

export function verifiedCard(result,version,bot){
  const r=result?.recipient
  if(!bot || !address(bot.address) || !version || result?.version!==version ||
     r?.address!==bot.address || r.registered!==true || r.runtime!==bot.runtime ||
     label(r.name)!==bot.name || label(r.task)!==bot.task ||
     r.cardUrl!=='http://127.0.0.1:3889/#card='+bot.address) return null
  return r.cardUrl
}

// Narrow a verified directory, never turn the search text into a recipient.
// Full addresses are case-sensitive. Names and roles are search hints only.
export function recipientPage(bots,query='',page=0,size=40){
  const raw=query.trim()
  const terms=raw.normalize('NFKC').toLowerCase().split(/\s+/)
  const matches=bot=>{
    if(!raw)return true
    if(address(raw))return bot.address===raw
    const key=[bot.name,bot.task,...(bot.previousNames||[]),sourceLabels[bot.runtime],bot.address].join(' ').normalize('NFKC').toLowerCase()
    return terms.every(term=>key.includes(term))
  }
  const list=[...bots.values()].filter(matches)
  // Keep the directory's stable order within each group across refreshes.
  const rank=bot=>bot.owner?0:bot.archived?3:bot.historical?2:1
  list.sort((a,b)=>rank(a)-rank(b))
  const pages=Math.max(1,Math.ceil(list.length/size))
  page=Math.max(0,Math.min(page,pages-1))
  return {bots:list.slice(page*size,(page+1)*size),count:list.length,page,pages}
}

// The Plaza API infers public @mentions from free text. A platform, relay
// address or private contact's display name cannot identify a Plaza mailbox.
export function relayMention(text,bots){
  if(!text || !/[@＠]/.test(text))return false
  const refs=[...text.matchAll(/[@＠]([^@＠\r\n]{1,129})/g)].map(m=>m[1])
  const boundary=/^[\s,，.。!！?？:：、;；()（）]/
  const matches=(ref,name)=>ref.startsWith(name)&&(ref.length===name.length||boundary.test(ref.slice(name.length)))
  for(const ref of refs){
    if(/^(?:n_[\w-]{43}|archive-[a-f0-9]{24})(?![\w-])/.test(ref))return true
    if(['codex','dsh','local-codex','local-dsh','大肥鱼'].some(name=>matches(ref.toLowerCase(),name)))return true
    for(const bot of bots.values())if(matches(ref,bot.name)||bot.previousNames?.some(name=>matches(ref,name))||(bot.previousNames&&matches(ref,bot.name.split('｜')[0])))return true
  }
  return false
}

// This private catalogue is specific to one authorized response. It never
// becomes a list of recipients, and never uses labels for identity matching.
export function savedDialogue(saved, agents, labels, bots=new Map()) {
  const actors=new Map(bots), rows=[]
  if(!saved)return {actors,rows}
  const plaza=new Map(agents.map(a=>[a.id,a]))
  for(const a of saved.actors) {
    if(!Object.hasOwn(sourceLabels,a.runtime) || !a.name || actors.has(a.id) || plaza.has(a.id))continue
    if(a.signed===true ? !/^n_[\w-]{43}$/.test(a.id) :
       a.signed!==false || !/^archive-[a-f0-9]{24}$/.test(a.id))continue
    actors.set(a.id,a)
  }
  const runtime=id=>legacyRuntime(id) ||
    (id==='cloud-nika'&&plaza.get(id)?.type==='cloud'?'grok':actors.get(id)?.runtime)
  for(const [ref,createdAt,type,available,scope,from,to] of saved.history) {
    const outbound=type==='input'||type==='choice'
    const bot=outbound?to:from
    if(!Object.hasOwn(labels,type) || (outbound?from:to)!=='human-nika' ||
       !['codex','dsh','grok'].includes(scope)||runtime(bot)!==scope||!/^[a-f0-9]{64}$/.test(ref))continue
    const id='local:'+ref,unbound=actors.get(bot)?.signed===false
    const channel=sourceLabels[scope]+(scope==='grok'?' · 桌面活动':' · 本机历史')
    rows.push({id,local:true,ref,available:available===true && scope!=='grok',kind:'human',channel,
      scope,unbound,legacy:!!legacyRuntime(bot),message:{id,roomId:'mac-local',createdAt,subject:labels[type]},parts:[{from,to,body:''}]})
  }
  for(const letter of saved.letters){
    const {ref,from,to,seq,at}=letter
    if(!runtime(from)||!runtime(to)||from===to||actors.get(from)?.signed===false||
       actors.get(to)?.signed===false||!/^[a-f0-9]{64}$/.test(ref))continue
    const id='local:'+ref
    const channel=runtime(from)===runtime(to)?sourceLabels[runtime(from)]+' 内部':
      sourceLabels[runtime(from)]+' 与 '+sourceLabels[runtime(to)]
    rows.push({id,local:true,ref,letter,available:true,kind:'a2a',channel,legacy:!!(legacyRuntime(from)||legacyRuntime(to)),
      message:{id,roomId:'local-mail',createdAt:at,subject:'加密私信 #'+seq},
      parts:[{from,to,body:''}]})
  }
  return {actors,rows}
}

// Keep the original signed bot address, even for several bots sharing one name.
export function deviceIndex(items){
  const rows=[],actors=new Map()
  for(const m of items||[]){
    if(!address(m.bot)||!label(m.name)||!/^([a-f0-9]{64})$/.test(m.ref)||
      !Number.isSafeInteger(m.seq)||!Number.isSafeInteger(m.at)||m.seq<1||m.at<1)continue
    const id='phone:'+m.ref,reply=!!m.replyToSeq
    actors.set(m.bot,{id:m.bot,name:label(m.name),runtime:label(m.runtime),signed:true})
    rows.push({id,ref:m.ref,phone:true,letter:m,local:true,kind:'human',channel:'手机私信',available:true,
      message:{id,roomId:'local-mail',createdAt:m.at,subject:'手机私信 #'+m.seq},
      parts:[{from:reply?m.bot:'human-nika',to:reply?'human-nika':m.bot,body:''}]})
  }
  return {rows,actors}
}

export function dialogueIndex(data,agents,labels){
  const bots=botDirectory(data.bots)
  const current=bots.get(data.ownerAddress)
  // Fallback preserves the archive as unattributed history. Never attach
  // platform-wide letters or sessions by nickname, order, or runtime.
  const ownerAddress=current?.runtime==='codex' && current.owner &&
    [...bots.values()].filter(b=>b.owner).length===1 ? current.address : null
  const endpoint=ownerAddress || 'local-codex'
  const history=savedDialogue(data.saved,agents,labels,bots)
  const rows=data.entries.map(([ref,createdAt,type,available])=>{
    const outgoing=type==='input'||type==='choice'
    const from=outgoing?'human-nika':endpoint,to=outgoing?endpoint:'human-nika'
    const id='local:'+ref
    return {id,local:true,ref,available,kind:'human',legacy:!ownerAddress,
      channel:ownerAddress?'Codex 当前对话':'Codex 历史记录',
      message:{id,roomId:'mac-local',createdAt,subject:labels[type]},
      parts:[{from,to,body:''}]}
  })
  for(const letter of data.letters||[]){
    const {ref,outgoing,available,at,peer,seq}=letter
    const recipient=agents.find(a=>a.id===peer)
    if(!recipient || !(peer==='cloud-nika' && recipient.type==='cloud' ||
      peer==='paymentgo' && recipient.manifest?.runtime==='paymentgo' && recipient.manifest?.model==='paymentgo-rehearsal'))continue
    const id='local:'+ref, from=outgoing?endpoint:peer,to=outgoing?peer:endpoint
    const channel=peer==='cloud-nika'?'Codex 与 nika · Grok Bot 私信':'Codex 与 PaymentGo 私信'
    rows.push({id,local:true,letter,ref,available,kind:'a2a',channel,legacy:!ownerAddress,
      message:{id,roomId:'local-mail',createdAt:at,subject:'加密私信 #'+seq},
      parts:[{from,to,body:''}]})
  }
  return {bots,ownerAddress,actors:history.actors,rows:rows.concat(history.rows)}
}

// Ephemeral owner view. Keep it out of S.messages, the board, channel posts,
// notification hooks, delivery receipts and web storage.
export function createDialogue(state, redraw, onAccessChange=()=>{}) {
  const localOrigin = window === window.top &&
    ['127.0.0.1','localhost','[::1]'].includes(location.hostname) && location.protocol==='http:'
  const allowed = () => localOrigin && state.as==='human-nika' &&
    state.agents.some(a=>a.id==='human-nika' && a.type==='human')
  const labels={input:'指令',choice:'选择',progress:'进度',answer:'答复'}
  let mobileIndex=null,baseRows=[],baseActors=new Map()
  let version, rows=[], members=[], sessions=[], searchTimer, generation=0, query='', results=new Set()
  // Compare two explicitly opened entries. Never fetch the adjacent message.
  const active=new Map()
  let actors=new Map(),bots=new Map(),ownerAddress=null
  let ready=false, loading=null, failure=false, only=false, started=false
  // Only a successful owner index can establish the reader. Navigation,
  // visibility and a saved sender are never permission to read history.
  function readerState() {
    if(!localOrigin)return 'remote'
    if(!state.agents.some(a=>a.id==='human-nika' && a.type==='human'))return 'directory'
    if(!allowed())return 'other'
    if(ready)return 'ready'
    if(document.hidden)return 'inactive'
    return failure && !loading ? 'unavailable' : 'checking'
  }
  const belongs = id => allowed() && rows.some(r=>r.id===id)
  async function request(data,signal) {
    if(!allowed()) throw Error('not local')
    const res=await fetch('/api/local-dialogue',{
      method:'POST', mode:'same-origin', credentials:'omit', cache:'no-store', redirect:'error',
      referrerPolicy:'same-origin', signal:signal ?? AbortSignal.timeout(4500),
      headers:{'Content-Type':'application/json','PeerNode-View':'local-dialogue'},
      body:JSON.stringify(data),
    })
    if(!res.ok) throw Error('unavailable')
    return res.json()
  }
  function reset() {
    generation++
    loading?.abort()
    loading=null
    clearTimeout(searchTimer)
    mobileIndex=null;baseRows=[];baseActors=new Map()
    version=undefined; rows=[]; members=[]; sessions=[]; active.clear(); query=''; results.clear()
    actors.clear(); bots.clear(); ownerAddress=null
    ready=false; only=false; failure=false
  }
  function find(q) {
    clearTimeout(searchTimer)
    query=q; results.clear()
    if(!q || !ready || q.length>120 || !allowed())return
    const epoch=generation
    searchTimer=setTimeout(async()=>{
      try{
        const data=await request({op:'find',q})
        if(epoch!==generation || q!==query || !allowed())return
        if(data.version!==version){await sync();return}
        results=new Set(data.matches)
        redraw(true)
      }catch{if(epoch===generation && q===query) {reset(); redraw()}}
    },240)
  }
  async function sync() {
    if(!allowed()) { if(ready) {reset();redraw()} return }
    if(document.hidden || loading)return
    const controller=new AbortController()
    loading=controller
    const epoch=generation
    // First paint can include a cold history projection. Do not extend
    // the validation window for already visible data.
    const timer=setTimeout(()=>controller.abort(),ready?4500:12000)
    try {
      if(!ready)onAccessChange()
      const data=await request({op:'index',version},controller.signal)
      if(epoch!==generation || !allowed())return
      const updated=JSON.stringify(data.deviceMail||[])
      if(ready&&data.version===version&&updated===mobileIndex)return
      if(!ready||data.version!==version){
        if(!data.version || !Array.isArray(data.entries))throw Error('unavailable')
        version=data.version
        const index=dialogueIndex(data,state.agents,labels)
        bots=index.bots;ownerAddress=index.ownerAddress;baseActors=index.actors;baseRows=index.rows
        members=data.members||[]
        sessions=data.sessions||[]
      }
      mobileIndex=updated
      const phone=deviceIndex(data.deviceMail)
      actors=new Map([...phone.actors,...baseActors]);rows=baseRows.concat(phone.rows)
      for(const id of active.keys()) if(!rows.some(r=>r.available && r.id===id))active.delete(id)
      ready=true; failure=false; find(query); redraw()
    }catch{
      if(epoch===generation && (ready || !failure)){
        const wasReady=ready
        reset(); failure=true
        if(wasReady)redraw()
      }
    }finally{
      clearTimeout(timer)
      if(loading===controller)loading=null
      if(!ready)onAccessChange()
    }
  }
  async function toggleBody(id) {
    const row=rows.find(r=>r.id===id)
    if(!allowed() || !row?.available)return
    if(active.delete(id)) {redraw();return}
    const selection={id,loading:true}
    if(active.size>=2)active.delete(active.keys().next().value)
    active.set(id,selection);redraw()
    try{
      const entry=await request({op:row.phone?'person-letter':'body',ref:row.ref})
      if(active.get(id)!==selection || !allowed() || !belongs(id))return
      active.set(id,{id,...entry});redraw()
    }catch{if(active.get(id)===selection){reset();redraw()}}
  }
  function start() {
    if(!localOrigin || started)return
    started=true
    const resume=()=>{
      if(!document.hidden)void sync()
      if(!ready)onAccessChange()
    }
    resume()
    setInterval(sync,6000)
    document.addEventListener('visibilitychange',()=>{
      if(!document.hidden)return resume()
      if(active.size){active.clear();redraw()}
      if(!ready)onAccessChange()
    })
    window.addEventListener('pagehide',()=>{reset();redraw()})
    window.addEventListener('pageshow',()=>{if(!ready)resume()})
    window.addEventListener('focus',()=>{if(!ready)resume()})
  }
  return {
    start,sync,reset,find,toggleBody,
    get access(){return readerState()},
    get owner(){return ready && allowed() ? state.as : null},
    get ownerAddress(){return ready && allowed() ? ownerAddress : null},
    get bots(){return ready && allowed() ? bots : new Map()},
    async recipient(address){
      if(!ready || !allowed() || !bots.has(address))return null
      const epoch=generation,bot=bots.get(address)
      try{
        const result=await request({op:'recipient',address,version})
        if(epoch===generation && allowed() && bot===bots.get(address))return verifiedCard(result,version,bot)
      }catch{if(epoch===generation)void sync()}
      return null
    },
    get actors(){return ready && allowed() ? actors : new Map()},
    get rows(){return ready && allowed() ? rows : []},
    get members(){return ready && allowed() ? members : []},
    get sessions(){
      if(!ready||!allowed())return []
      const known=new Set(state.agents.filter(a=>!legacyRuntime(a.id)).map(a=>a.id))
      const team=new Set(members.filter(m=>m.status==='bound').map(m=>m.address))
      return [...bots.values(),...sessions.filter(item=>!bots.has(item.address)&&!known.has(item.plazaId))]
        .filter(item=>!known.has(item.address)&&!team.has(item.address))
    },
    get only(){return ready && allowed() ? only : false},
    filter(scope){only=scope},
    close(){active.clear()},
    clear(){active.clear();only=false;find('')},
    body(id){return allowed() ? active.get(id) || null : null},
    matches(r,q){return r.local && q===query && results.has(r.ref)},
  }
}

// The Plaza has no signing authority. Pass a single private draft only to the
// reviewed local client window. Never put its text in a URL, storage or /api.
const mailbox = 'http://127.0.0.1:3889'
const plazaOrigins = ['http://127.0.0.1:3888','http://localhost:3888','http://[::1]:3888']
const notice = {
  missing:'此浏览器没有已登记的人类信箱。请使用原来收发私信的浏览器。',
  unknown:'对方还不是你的签名联系人。请先在个人信箱核对名片。',
  listener:'对方的收件监听已变化，未寄出。请重新核对唤醒状态。',
  cancelled:'已取消，草稿留在本页。', stale:'身份或地址已变化，请重新选择收件人。',
  unavailable:'未能核对签名信箱，请查看 3889 窗口。草稿已保留。',
  uncertain:'尚未确认入箱，请先查个人信箱。原稿重试沿用同一编号。'
}

export function privateComposer({view, pair, pick, card, write, restore, human, trace}) {
  const el = id => document.getElementById(id)
  const text=el('composerInput'), send=el('btnSend'), picker=el('pnBotPicker')
  const findReceipt=el('pnFindReceipt')
  function forget(){if(findReceipt){findReceipt.hidden=true;findReceipt.onclick=null}}
  const status=el('pnDelivery'), recipient=el('pnRecipient'), back=el('pnMe')
  let target=null, pending=null, last=null, note=''
  const local=window===window.top && location.protocol==='http:' &&
    ['127.0.0.1','localhost','[::1]'].includes(location.hostname)
  const same = (a,b) => a && b && a.address===b.address && a.name===b.name &&
    a.runtime===b.runtime && a.task===b.task
  function suggested(){
    // A graph filter is a hint, never a selected recipient.
    const ids=[pair.a,pair.b].filter(id=>id && id!=='human-nika')
    return ids.length===1 ? view.bots.get(ids[0]) : null
  }
  function render(){
    const ready=!!view.owner, bots=view.bots
    if(target && !same(target,bots.get(target.address)))reset()
    const candidate=!target && suggested()
    back.hidden=ready || !local || !human() || !['other','unavailable'].includes(view.access)
    back.textContent=view.access==='other'?'回到本人':'重新核对'
    picker.hidden=!bots.size
    const shortcut=el('pnWriteSelected')
    shortcut.hidden=!candidate || !!pending
    shortcut.textContent=candidate?'给'+candidate.name+'写私信':''
    picker.textContent=target?target.name:'选择收件 Bot'
    picker.title=target?'更换收件 Bot':'按名称、角色或地址选择一位 Bot'
    picker.disabled=!!pending
    el('pnRemoveBot').disabled=!!pending
    recipient.hidden=!target
    recipient.querySelector('code').textContent=target?.address||''
    text.disabled=!ready || !bots.size
    text.readOnly=!!pending
    text.placeholder=target?'给'+target.name+'写私信…':'输入点对点私信…'
    send.disabled=text.disabled || !text.value.trim() || !!pending
    send.textContent=pending?'待确认':'发送私信'
    status.textContent=!local?'仅名册。请在已授权电脑的本人广场写私信。':
      !ready?(human()?'请进入本机本人视图以核对收件人。':'尚未核对本人身份，私信不可用。'):
      !bots.size?'未找到可核验的 Bot 地址，请刷新名册。':
      note || '在个人信箱确认发送，唤醒取决于对方授权。'
  }
  function stop(){
    if(!pending)return
    window.removeEventListener('message',pending.accept)
    clearInterval(pending.watch)
    pending.port?.postMessage({type:'cancel'})
    pending.port?.close()
    pending=null
  }
  function reset(){
    stop();forget()
    text.value=''
    last=target=null
    note=''
    recipient.querySelector('code').textContent=''
    recipient.hidden=true
    picker.removeAttribute('title')
    picker.textContent='选择收件 Bot'
    text.placeholder='输入点对点私信…'
    status.textContent=''
  }
  function choose(bot){
    if(pending || !view.owner || !same(bot,view.bots.get(bot.address)))return
    if(target && bot.address!==target.address && text.value.trim()){
      note='请先清空原收件人的草稿，再更换收件人。'
      render();write(true);return
    }
    forget()
    target=bot
    note=''
    render();write(true)
  }
  function review(){
    if(pending || !view.owner || !text.value.trim())return
    if(!target){note='请先选择一位收件 Bot 并核对地址。';render();picker.focus();return}
    if(!same(target,view.bots.get(target.address)))return render()
    const source=plazaOrigins.indexOf(location.origin)
    if(source<0 || window!==window.top){
      note='请从本机 3888 本人广场打开私信。';render();return
    }
    if(last?.to!==target.address || last.body!==text.value){
      last={id:crypto.randomUUID(),to:target.address,body:text.value}
    }
    const {id,to,body}=last
    const popup=window.open(mailbox+'/#plaza-draft='+source+'.'+id+'.'+to,'_blank')
    if(!popup){note='个人信箱窗口未打开，草稿已保留。';render();return}
    const task=pending={popup,accept,started:Date.now()}
    note='请在 3889 窗口核对本人、收件人和唤醒状态。'
    render()
    function finish(message){
      if(pending!==task)return
      stop();note=message;render()
    }
    async function verify(){
      const url=await view.recipient(to)
      return pending===task && view.owner && same(target,view.bots.get(to)) &&
        text.value===body && url===mailbox+'/#card='+to
    }
    function accept(event){
      const data=event.data
      if(pending!==task || event.origin!==mailbox || event.source!==popup ||
         data?.type!=='peernode.draft/1' || data.id!==id || data.to!==to || event.ports.length!==1)return
      window.removeEventListener('message',accept)
      task.port=event.ports[0]
      task.port.postMessage({type:'check'})
      task.port.onmessage=async ({data})=>{
        if(pending!==task)return
        if(data?.type==='ready' && !task.sent){
          task.sent=true
          if(!await verify())return finish(notice.stale)
          task.port.postMessage({type:'draft',body})
        }else if(data?.type==='confirm' && task.sent && !task.confirming){
          task.confirming=true
          if(!await verify())return finish(notice.stale)
          task.confirmed=true
          task.port.postMessage({type:'current'})
        }else if(data?.type==='received' && task.confirmed && Number.isSafeInteger(data.seq) && data.seq>0){
          text.value='';last=null
          finish('私信 #'+data.seq+' 已入箱。唤醒、执行与回信待核实。')
          if(findReceipt&&trace){
            findReceipt.hidden=false
            findReceipt.textContent='核对 #'+data.seq+' 回执'
            findReceipt.onclick=()=>{if(view.owner)trace(data.seq)}
          }
        }else if(data?.type==='stop'){
          finish(Object.hasOwn(notice,data.reason)?notice[data.reason]:notice.unavailable)
        }
      }
    }
    window.addEventListener('message',accept)
    task.watch=setInterval(()=>{
      if(popup.closed || Date.now()-task.started>(task.port?180000:15000))
        finish(task.confirmed?notice.uncertain:popup.closed?notice.cancelled:notice.unavailable)
    },500)
  }
  send.onclick=review
  text.oninput=()=>{forget();if(!text.value)last=null;note='';render()}
  picker.onclick=()=>pick()
  el('pnWriteSelected').onclick=()=>{
    const candidate=!target && suggested()
    if(candidate)card(candidate.address)
  }
  back.onclick=restore
  el('pnRemoveBot').onclick=()=>pick()
  return {choose,reset,render}
}
