// Runtime, place of execution and group membership do not establish identity.
// Names are presentation only. Routing and counts use exact endpoint IDs.
export const groups={
  peer:{label:'签名节点',color:'#494946'},
  human:{label:'人类',color:'#67574d'},
  observed:{label:'已观察',color:'#726c72'},
  retired:{label:'历史节点',color:'#68645e'},
  unbound:{label:'未绑定会话',color:'#575d65'}
}
export const hash=str=>Array.from(str||'').reduce((h,ch)=>(Math.imul(31,h)+ch.codePointAt(0))>>>0,17)
export function peerKind(p){
  if(p?.unbound)return 'unbound'
  if(p?.retired||p?.kind==='vm')return 'retired'
  if(p?.type==='human'||p?.kind==='human'||p?.group==='human')return 'human'
  if(p?.signed||p?.kind==='signed'||(p?.signed!==false&&/^n_[A-Za-z0-9_-]{43}$/.test(p?.id||'')))return 'peer'
  return 'observed'
}
const palettes={
  peer:['#52514e','#434c4b','#555955','#484d50','#5d524d','#5d6361','#434549','#696660'],
  observed:['#645c5d','#5a585b','#656267'], human:['#52453f','#635551','#6b5e51']
}
export const colorOf=p=>{
  const kind=peerKind(p),colors=palettes[kind]
  return colors?colors[hash(p.id)%colors.length]:groups[kind].color
}
// These are the installed application's historic card labels. Keep the
// existing addresses, aliases, lookup keys and original messages intact.
const historicLabels=new Map([
  ['Codex','项目协作'],['Codex · 端侧','项目协作'],['Codex (本机)','项目协作'],
  ['Codex（本机）','项目协作'],['Grok Build · 本机 Pro','开发协作'],['Grok Build','开发协作'],
  ['Codex 与本机运维','本机运维'],['Codex与本机运维','本机运维'],
  ['DSH · 本机执行','本机执行'],['DSH 值守桥','值守桥'],['DSH · 值守桥','值守桥'],
  ['DSH · 大肥鱼 (本机)','大肥鱼'],['DSH · 大肥鱼（本机）','大肥鱼'],['DSH 插件专家','插件专家'],
  ['DSH插件专家','插件专家'],['DSH 协作','工具协作'],['DSH · 本机对话','未绑定对话'],
  ['总控 · nika','nika'],['总控-nika','nika'],['协同 · GPT 对齐','对齐助手'],
  ['Freehand · Linux VM','历史实验端'],['Linux VM · 签名端','历史签名端'],
  ['MASRA · Freehand 桥','实验桥'],['MASRA','实验桥'],['MASRA 协作','实验协作']
])
function baseLabel(p){
  if(!p)return '未知节点'
  if(p.persona?.name)return p.persona.name
  const name=(p.team?.kind==='agent'&&p.team.nickname||p.name||'').trim().replace(/^(?:本机|总管|总控)\s*[·-]\s*/,'')
    .replace(/\s*[（(]Grok Bot[)）]$/i,'')
  if(!p.unbound&&peerKind(p)==='human')return p.name||'未命名成员'
  if(historicLabels.has(name))return historicLabels.get(name)
  const short=name.replace(/^(?:Codex|DSH|Grok Bot)\s*·\s*/i,'').replace(/\s*·\s*(本机 Pro|端侧)$/,'')
  return short||'未命名节点'
}
export function labelOf(p){
  return p?.displayLabel||baseLabel(p)
}
// Keep an individual's name stable. Show the runtime on its own signed endpoint,
// without grouping other workers, bridges or old sessions under a platform.
export function endpointLabel(n){
  const label=labelOf(n)
  if(!n?.signed||n.unbound||n.retired||n.displayOnly)return label
  const platform=n.alias==='codex'&&n.legacyId==='local-codex'&&/^Codex(?: |$)/.test(n.runtime)?'Codex':
    n.alias==='nika'&&n.legacyId==='cloud-nika'&&n.runtime==='Grok Bot'?'Grok Bot':
    n.alias==='grok-build-local'&&n.runtime==='Grok Build CLI'?'Grok Build':
    n.alias==='dafish-local'&&n.runtime==='DSH AgentLoop'?'DSH':''
  if(!platform||label.toLowerCase().includes(platform.toLowerCase()))return label
  return platform==='Codex'?platform+' · '+label:label+' · '+platform
}
export function distinctNames(nodes){
  const names=new Map()
  for(const n of nodes){
    const label=baseLabel(n).normalize('NFKC').toLowerCase()
    if(!names.has(label))names.set(label,[])
    names.get(label).push(n.id)
  }
  return nodes.map(n=>{
    const name=baseLabel(n),ids=names.get(name.normalize('NFKC').toLowerCase())
    let size=6
    while(size<n.id.length&&ids.some(id=>id!==n.id&&id.slice(-size)===n.id.slice(-size)))size++
    return {...n,displayLabel:ids.length>1?name+' · '+n.id.slice(-size):name}
  })
}
export function matches(p,value){
  const query=String(value||'').normalize('NFKC').toLowerCase().replace(/^[@＠]/,'').trim()
  // A single letter must not match incidental characters in a runtime
  // name or a long address. Explicit names and aliases remain searchable.
  if(/^(x|twitter|推特)(?:\s*(?:帖子|视频|素材|线索))?$/.test(query))
    return p.topics?.includes('X 帖子')||[labelOf(p),p.name,p.alias].some(v=>v?.toLowerCase()===query)
  return !query||[endpointLabel(p),p.name,p.alias,p.role,p.id,...(p.previousNames||[]),p.runtime,p.runtime?.replace(/\s+/g,''),p.persona?.role,p.persona?.swarm,p.persona?.basis,...(p.topics||[]),...(p.tasks||[])].some(v=>v&&v.normalize('NFKC').toLowerCase().includes(query))
}
export const kindOf=e=>e.source==='desktop'?e.type:e.simulated?'demo':e.link==='continuation'?'continuation':e.check?'check':e.model||e.type==='work'?'work':e.type==='handshake'?'handshake':e.type==='reply'?'reply':e.type==='broadcast'?'broadcast':'letter'
export const kinds={input:'你发的',choice:'选项答复',progress:'进度更新',answer:'最终答复',demo:'演示',continuation:'续发',check:'自检',work:'协作',handshake:'握手',reply:'回复',broadcast:'广播',letter:'信件'}
export const isReply=e=>e.link?e.link==='reply':e.type==='reply'||e.parentSeq!=null
export const direction=e=>e.from+'>'+e.to
export const messageID=e=>e.source==='desktop'?'desktop/'+(e.scope||'current')+'#'+e.seq:e.source+'#'+e.seq
export const totalMessages=events=>new Set(events.map(messageID)).size
// One row per originating request. Never count the model's answer again as a job.
export function isJob(e){
  return e?.source==='relay'&&!e.simulated&&!e.check&&!e.parentSeq&&e.to!=null&&
    (e.model===true||e.route==='local-pro'||e.execution==='blocked'||e.execution==='active')
}
export function filterEvents(events,{kind='all',since=0,channel='',person='',find='',nodes=[]}={}){
  const peers=find?new Set(nodes.filter(n=>matches(n,find)).map(n=>n.id)):null
  const ref=/^([pcmdgw]#|#)?(\d+)$/i.exec(find.trim())
  const seq=ref?Number(ref[2]):null
  const scope=({c:'current',m:'codex',d:'dsh',g:'grok',w:'weclaw'})[ref?.[1]?.[0]?.toLowerCase()]
  const source=ref?.[1]==='#'?'relay':scope?'desktop':ref?.[1]?'plaza':''
  return events.filter(e=>{
    if(e.at<since||(channel&&e.channel!==channel))return false
    if(person&&e.from!==person&&e.to!==person)return false
    if(kind==='demo'?!e.simulated:e.simulated)return false
    if(kind==='dialogue'&&e.source!=='desktop'&&e.from!=='human-nika'&&e.to!=='human-nika')return false
    if(kind==='unbound'&&(e.source!=='desktop'||!e.unbound))return false
    if(kind==='sent'&&e.from!=='human-nika')return false
    if(kind==='receivedByMe'&&e.to!=='human-nika')return false
    if(['current','codex','dsh','grok','weclaw'].includes(kind)&&
      (e.source!=='desktop'||!((e.scope||'current')===kind||(kind==='codex'&&(!e.scope||e.scope==='current')))))return false
    if(kind==='wire'&&e.source==='desktop'||kind==='pending'&&e.source==='desktop')return false
    const observed=e.source==='desktop'&&e.scope==='weclaw'&&e.type==='answer'&&e.videoReport
    if(kind==='media'&&!observed&&(!e.media||e.source!=='relay'||e.mode!=='private'||!e.to||e.parentSeq||e.check))return false
    if(kind==='blocked'&&e.execution!=='blocked')return false
    if(kind==='jobs'&&!isJob(e))return false
    if(kind==='pro'&&(!isJob(e)||e.route!=='local-pro'))return false
    if(kind==='normal'&&e.check||kind==='check'&&!e.check||kind==='pending'&&(e.ack||!e.to)||
       kind==='model'&&!e.model||kind==='reply'&&!isReply(e)||kind==='received'&&!e.ack||
       kind==='continuation'&&e.link!=='continuation'||kind==='answered'&&!e.reply||
       kind==='handshake'&&e.type!=='handshake')return false
    if(seq!==null){
      if(e.seq!==seq||(source&&e.source!==source)||(scope&&(e.scope||'current')!==scope))return false
    }else if(peers&&!peers.has(e.from)&&!peers.has(e.to)&&
       !String(e.gateway?.model||'').toLowerCase().includes(find.trim().toLowerCase()))return false
    return true
  })
}
// A preview in a channel uses the same local ledger as the full map.
export function signedPaths(events,contacts){
  const known=new Set(contacts.map(p=>p.id)),paths=new Map()
  for(const e of events){
    if(e.source!=='relay'||e.simulated||e.from===e.to||!known.has(e.from)||!known.has(e.to))continue
    const key=direction(e)
    const row=paths.get(key)||{from:e.from,to:e.to,count:0,at:0}
    row.count++
    if(e.at>=row.at){row.at=e.at;row.latest=e.id}
    paths.set(key,row)
  }
  return [...paths.values()].sort((a,b)=>b.at-a.at)
}
// Match direct deliveries by immutable addresses. A label, a team or a
// parent thread never grants membership of a conversation.
export function between(e,pair){
  return !!pair&&pair[0]!==pair[1]&&!!e.to&&(
    (e.from===pair[0]&&e.to===pair[1])||(e.from===pair[1]&&e.to===pair[0]))
}
export function resolvePair(nodes,refs){
  if(!Array.isArray(refs)||refs.length!==2)return null
  const resolved=refs.map(ref=>{
    if(!ref)return
    const address=/^n_[A-Za-z0-9_-]{43}$/.test(ref)
    const matches=nodes.filter(n=>n.signed&&!n.unbound&&(address?n.id===ref:n.alias===ref))
    if(matches.length!==1)return
    const [n]=matches
    // Legacy links are only valid for their exact original card mapping.
    // New links are bound directly to addresses and survive runtime changes.
    if(!address&&ref==='codex'&&n.legacyId!=='local-codex')return
    if(!address&&ref==='nika'&&n.legacyId!=='cloud-nika')return
    if(nodes.filter(other=>other.id===n.id).length!==1)return
    return n.id
  })
  return resolved.every(Boolean)&&resolved[0]!==resolved[1]?resolved:null
}
export function pairStats(rows,pair){
  const data=rows.filter(e=>!e.simulated&&between(e,pair))
  const towards=data.filter(e=>e.from===pair[0]).length
  return {total:data.length,out:towards,back:data.length-towards,
    ack:data.filter(e=>e.ack).length,answered:data.filter(e=>e.reply).length,
    noAckReply:data.filter(e=>e.reply&&!e.ack).length,
    mirrored:data.filter(e=>e.bridged).length,continuations:data.filter(e=>e.link==='continuation').length,
    replies:data.filter(isReply).length,latest:data.at(-1)}
}
// An explicit parent can also be a follow-up by the same sender. Classify
// each recipient separately. Unrelated thread links never count as replies.
export function classifyLinks(events){
  const index=new Map()
  for(const e of events)index.set(messageID(e)+'/'+e.from+'/'+e.to,e)
  return events.map(e=>{
    if(!e.parentSeq||!e.to)return e
    const key=e.parentSource+'#'+e.parentSeq+'/'
    const reply=index.get(key+e.to+'/'+e.from),follow=index.get(key+e.from+'/'+e.to)
    const parent=reply||follow
    if(!parent||!!parent.simulated!==!!e.simulated)return {...e,link:'context',type:'letter'}
    return {...e,link:reply?'reply':'continuation',directParent:parent.id}
  })
}
// The task list contains roots. Draw only their own signed return traffic on
// the reverse arc, never a whole conversation or future replies in replay.
export function taskPaths(events,roots,until=Infinity){
  const jobs=new Map(roots.filter(e=>e.route==='local-pro'&&isJob(e)&&e.at<=until).map(e=>[e.id,e]))
  const replies=new Set()
  const rows=events.filter(e=>{
    if(jobs.get(e.id)===e)return true
    const start=jobs.get(e.directParent)
    if(!start||e.link!=='reply'||e.simulated||e.source!=='relay'||e.mode!=='private'||e.bridged||
       e.from!==start.to||e.to!==start.from||e.at>until||e.at<start.at)return false
    replies.add(start.id)
    return true
  })
  return rows.map(e=>({...e,reply:replies.has(e.id),ack:!!e.ack&&(until===Infinity||!!e.ackAt&&e.ackAt<=until)}))
}
export function frequentPair(people,events,participant=''){
  const roster=new Map(people.map(n=>[n.id,n])),counts=new Map()
  for(const e of events){
    if(e.simulated||!e.to||e.from===e.to||!roster.has(e.from)||!roster.has(e.to))continue
    if(participant&&participant!==e.from&&participant!==e.to)continue
    const key=[e.from,e.to].sort().join('/')
    const item=counts.get(key)||{pair:[e.from,e.to],count:0,at:0}
    item.count++;item.at=Math.max(item.at,e.at);counts.set(key,item)
  }
  const top=[...counts.values()].sort((a,b)=>b.count-a.count||b.at-a.at)[0]
  if(!top)return null
  top.pair.sort((x,y)=>(roster.get(x).alias||x).localeCompare(roster.get(y).alias||y))
  return top
}

// Resolve the endpoints of a set of root tasks from the deliveries themselves,
// never from a fixed provider pair or guessed name.
export function taskPair(nodes,roots){
  const pairs=new Map()
  for(const row of roots){
    if(!isJob(row)||!row.to||row.to===row.from)continue
    pairs.set([row.from,row.to].sort().join('/'),[row.from,row.to])
    if(pairs.size>1)return null
  }
  const pair=pairs.values().next().value
  return pair?.every(id=>nodes.filter(n=>n.id===id&&n.signed).length===1)?pair:null
}
export function graphOf(people,events){
  const points=new Map(people.map(p=>[p.id,{...p,color:colorOf(p),label:endpointLabel(p),sent:0,incoming:0,volume:0,last:0}]))
  const lines=new Map()
  for(const e of events){
    const a=points.get(e.from),b=points.get(e.to)
    if(a){a.sent++;a.volume++;a.last=Math.max(a.last,e.at)}
    if(!b)continue
    b.incoming++;b.volume++;b.last=Math.max(b.last,e.at)
    if(!a||a===b)continue
    const key=direction(e)
    const line=lines.get(key)||{key,from:e.from,to:e.to,weight:0,last:0,latest:null,records:[]}
    line.weight++;line.records.push(e)
    if(e.at>=line.last){line.latest=e;line.last=e.at}
    lines.set(key,line)
  }
  // A visual bundle shares the curve only. The immutable message edges
  // and their individual times are always retained.
  return {points,lines,edges:events.slice(),connected:[...points.values()].filter(n=>n.volume).length}
}
export function histogram(events,count=96){
  const bins=new Array(count).fill(0),ends=new Array(count).fill(0)
  const first=events[0]?.at||0,last=events.at(-1)?.at||0
  for(const e of events)bins[Math.min(count-1,Math.floor((e.at-first)/Math.max(1,last-first)*count))]++
  for(let i=0,total=0;i<count;i++)ends[i]=total+=bins[i]
  return {bins,ends,first,last}
}
export function bounds(t,first,last){return Math.min(last,Math.max(first,t))}

// No participant is anchored at the centre. Activity affects radius only.
// A conversation without a verified address is a small, non-addressable
// mark on the margin. It is not counted as another participant.
export function networkLayout(nodes,w,h){
  const order=(a,b)=>hash(a.id)-hash(b.id)||a.id.localeCompare(b.id)
  const peers=nodes.filter(n=>!n.unbound).sort((a,b)=>(b.volume||0)-(a.volume||0)||order(a,b))
  const archive=nodes.filter(n=>n.unbound).sort(order)
  const compact=w<540,unit=bounds(Math.sqrt(w*h/640000),.64,1.24)
  const gap=compact&&archive.length&&peers.length>46?(h<240?4:7):compact?9:16
  const placed=[],maxX=Math.max(w*.5-(compact?15:27),1),maxY=Math.max(h*.5-(compact?16:23),1)
  const ringCount=archive.length?bounds(Math.ceil(archive.length*(compact?9:15)/(Math.PI*(maxX+maxY)*.9)),1,6):0
  const margin=ringCount?(ringCount-1)*(compact?6:14)+(compact?9:29):0
  const ax=Math.max(maxX-margin,1),ay=Math.max(maxY-margin,1)
  for(const [i,n] of peers.entries()){
    const seed=hash(n.id)
    const angle=i*2.399963+((seed%37)/37-.5)*.42
    const dist=peers.length===1?0:.19+.78*Math.sqrt((i+.3)/peers.length)
    const highDensity=compact&&peers.length>46&&archive.length>0
    const weight=n.toolOnly?n.activity?.started||0:n.volume
    const r=(n.coMember&&peers.length<18?Math.min(34,20+3*Math.log2(weight+1)):weight?Math.min(20,6.6+2.4*Math.log2(weight+1)):5.8)*unit*
      (highDensity?bounds(Math.sqrt(w*h/(peers.length*1900)),.62,.88):1)
    placed.push({id:n.id,x:w*.5+Math.cos(angle)*ax*dist,y:h*.5+Math.sin(angle)*ay*dist,r})
  }
  // Both ends move equally when resolving overlap. No fixed host or parent.
  for(let k=0;k<32;k++){
    for(const [i,p] of placed.entries()){
      for(let j=0;j<i;j++){
        const q=placed[j],dx=p.x-q.x,dy=p.y-q.y,need=p.r+q.r+gap
        if(Math.abs(dx)>need||Math.abs(dy)>need)continue
        const d=Math.hypot(dx,dy)||.01
        if(d>=need)continue
        const shift=(need-d)*.43/d
        p.x+=dx*shift;p.y+=dy*shift;q.x-=dx*shift;q.y-=dy*shift
      }
    }
    for(const p of placed){
      const dx=p.x-w*.5,dy=p.y-h*.5
      const u=Math.max(1,Math.hypot(dx/Math.max(ax-p.r,1),dy/Math.max(ay-p.r,1)))
      p.x=w*.5+dx/u;p.y=h*.5+dy/u
    }
  }
  for(const [i,node] of archive.entries()){
    const layer=i%ringCount,n=Math.ceil((archive.length-layer)/ringCount)
    const theta=2*Math.PI*((Math.floor(i/ringCount)+layer*.47)/n-.25)
    const offset=layer*(compact?6:14)
    placed.push({id:node.id,x:w*.5+Math.cos(theta)*Math.max(1,maxX-offset),
      y:h*.5+Math.sin(theta)*Math.max(1,maxY-offset),r:compact?2.6:3.8})
  }
  return new Map(placed.map(p=>[p.id,p]))
}
