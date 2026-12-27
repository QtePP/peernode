import {networkLayout,graphOf,hash,bounds,kinds,peerKind} from './flow-core.js'
const TAU=Math.PI*2
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)
const at=(p,q,r,t)=>({x:(1-t)**2*p.x+2*(1-t)*t*q.x+t*t*r.x,y:(1-t)**2*p.y+2*(1-t)*t*q.y+t*t*r.y})
const fine=(x,dpr)=>Math.round(x*dpr)/dpr
const mix=(color,a)=>color+Math.round(bounds(a,0,1)*255).toString(16).padStart(2,'0')
const paper='#FBFAF5',ink='#3B3B3B',caramel='#68523F',teal='#3D6C61',ochre='#917040',violet='#786891'
const pencil='#60605C',failure='#9D432E'
const font='-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif'
const desktopTypes=['input','choice','progress','answer']
const prefix={current:'C#',codex:'M#',dsh:'D#',grok:'G#',weclaw:'W#'}
const formatTime=new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'medium',hour12:false})
const desktop=e=>e.source==='desktop'
const human=n=>peerKind(n)==='human'
const roleLabel=n=>n.unbound?'未绑定会话 · 只读':n.persona?.role||n.role||''
const DENSE=180
const activeStatuses=new Set(['running','heartbeat','active','online'])
const active=n=>n.volume>0||n.activity?.lastAt>0||n.activity?.started>0||activeStatuses.has(n.status)
const byAddress=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0

// Annular sunflower sampling gives each ID a stable, distinct position without
// comparing every pair of nodes. No names, runtimes or inferred relationships
// participate in placement. Both regions leave the centre unassigned.
export function denseLayout(people,w,h){
  const inner=[],outer=[],layout=new Map()
  for(const n of people)(active(n)?inner:outer).push({id:n.id,seed:hash(n.id),volume:n.volume||0})
  const pad=Math.min(18,w*.045,h*.09)
  const rx=Math.max(.1,w/2-pad),ry=Math.max(.1,h/2-pad)
  const split=inner.length?outer.length?bounds(Math.sqrt(inner.length/(inner.length+outer.length)),.62,.87):1:.18
  const cells=new Set(),stride=Math.ceil(w)+1
  function arrange(list,start,end,live){
    if(!list.length)return
    const area=end**2-start**2
    const spacing=Math.sqrt(Math.PI*rx*ry*area/list.length)
    list.sort((a,b)=>a.seed-b.seed||byAddress(a,b))
    for(const [i,n] of list.entries()){
      const angle=i*2.399963229728653+(live?-.79:.46)
      const radius=Math.sqrt(start**2+area*(i+.5)/list.length)
      const size=live?Math.min(spacing*.29,5+Math.log2(n.volume+1)*1.55,16):Math.min(3,spacing*.22)
      const p={id:n.id,x:w/2+Math.cos(angle)*rx*radius,y:h/2+Math.sin(angle)*ry*radius,
        r:Math.min(pad,Math.max(.55,size)),active:live}
      // Separate neighbours that land on the same CSS pixel in a short map.
      // Always keep subpixel positions even if the display is smaller than the roster.
      let key=Math.round(p.y)*stride+Math.round(p.x)
      if(cells.has(key)){
        for(const [dx,dy] of [[0,1],[0,-1],[1,0],[-1,0],[1,1],[1,-1],[-1,1],[-1,-1]]){
          if(cells.has(key+dy*stride+dx))continue
          const norm=((p.x+dx-w/2)/rx)**2+((p.y+dy-h/2)/ry)**2
          if(norm<start**2||norm>end**2)continue
          p.x+=dx;p.y+=dy;key+=dy*stride+dx
          break
        }
      }
      cells.add(key)
      layout.set(n.id,p)
    }
  }
  arrange(inner,.04,split,true)
  arrange(outer,split+.025,1,false)
  return layout
}
function messageTip(e,from,to){
  const stamp=(desktop(e)?prefix[e.scope]||'C#':e.source==='relay'?'#':'P#')+e.seq
  const stampTime=formatTime.format(e.at)
  const status=desktop(e)?
    (e.scope==='weclaw'&&['input','answer'].includes(e.type)?(e.type==='input'?'家人来信':'助手发出'):e.scope==='grok'&&e.type==='answer'?'助手消息':desktopTypes.includes(e.type)?kinds[e.type]:'对话消息')+' · '+(e.channel||'本机对话记录')+' · 独立消息':
    (e.ack?'已签收':'未见签收')+(e.reply?' · 已获回复':'')+(e.execution==='blocked'?' · 执行失败':'')
  return stamp+'  ·  '+from+' → '+to+'  ·  '+stampTime+'  ·  '+status
}

// A route can pass behind an unrelated node. Sample its available intervals
// once per layout, in the same coordinates as the unscaled node hit areas.
// Leave room for the outer lanes. When the whole route is crowded, prefer
// the sections that become accessible first as the user zooms in.
function openSections(layout,edge,c,start,end,length,padding){
  const a=layout.get(edge.from),b=layout.get(edge.to)
  const samples=bounds(Math.ceil(length/2),16,128)
  const slots=[]
  for(let i=0;i<samples;i++){
    const p=at(a,c,b,start+(i+.5)/samples*(end-start))
    let clearance=1
    for(const n of layout.values()){
      if(n===a||n===b)continue
      const dx=p.x-n.x,dy=p.y-n.y
      if(Math.abs(dx)>48||Math.abs(dy)>48)continue
      const radius=Math.max(12,Math.min(34,n.r+4.5))
      const gap=Math.sqrt(dx*dx+dy*dy)-padding-length/samples*.6
      clearance=Math.min(clearance,Math.max(0,gap)/radius)
    }
    slots.push(clearance)
  }
  let visible
  for(const floor of [1,.7,.4,.24,.17,0]){
    visible=[]
    for(let i=0;i<samples;i++)if(slots[i]>=floor)visible.push(i)
    if(visible.length>=samples*.24||floor===.17&&visible.length)break
  }
  return {visible,samples}
}

// Grouping controls the directional stroke only. Keep a separate hit point per
// original record, progressing strictly from sender to recipient. Choose the
// number of lanes in *unzoomed* coordinates so zooming never reshuffles ticks.
function markLayout(edge,a,b,c,pair,zoom,layout,sections){
  const count=edge.records.length
  const d=Math.max(1,dist(a,b)),span=d/zoom
  if(count===1&&layout.size>DENSE){
    return {marks:[{point:at(a,c,b,.5),record:edge.records[0]}],pitch:d,spread:0}
  }
  const ra=layout.get(edge.from).r,rb=layout.get(edge.to).r
  const start=pair?bounds((ra+12)/(span*1.25),.07,.3):Math.min(.44,(ra+7)/span)
  const end=pair?bounds(1-(rb+14)/(span*1.25),.7,.93):1-Math.min(.44,(rb+7)/span)
  const length=Math.max(1,(end-start)*span)
  const nx=(a.y-b.y)/d,ny=(b.x-a.x)/d
  const sag=dist(at(a,c,b,.5),{x:(a.x+b.x)/2,y:(a.y+b.y)/2})/zoom
  const outer=pair?Math.min(32,sag*.26):Math.min(13,span*.075)
  const inner=pair?outer:Math.min(outer,sag*.32)
  let available=length,intervals
  if(!pair&&layout.size<=DENSE){
    const padding=count>length/3.4?outer:0
    const key=edge.key+(padding?'#dense':'')
    if(!sections.has(key)){
      const p=layout.get(edge.from)
      const control={x:p.x+(c.x-a.x)/zoom,y:p.y+(c.y-a.y)/zoom}
      sections.set(key,openSections(layout,edge,control,start,end,length,padding))
    }
    intervals=sections.get(key)
    available*=intervals.visible.length/intervals.samples
  }
  // Keep short, ordinary envelope exchanges on their original single arc.
  const crowded=pair?count>Math.max(36,available/6):count>available/3.4
  const lanes=crowded?Math.min(count,Math.max(2,Math.round(Math.sqrt(count*(outer+inner)/available)))):1
  const step=lanes===1?0:(outer+inner)/(lanes-1)
  const pitch=Math.min(available*lanes/count,step||Infinity)*zoom
  const marks=edge.records.map((record,i)=>{
    let position=(i+.5)/count
    if(intervals){
      const {visible,samples}=intervals
      const slot=position*visible.length,index=Math.floor(slot)
      position=(visible[index]+slot-index)/samples
    }
    const t=start+position*(end-start)
    const point=at(a,c,b,t)
    if(lanes>1){
      const shift=((i%lanes)*step-inner)*zoom
      point.x+=nx*shift;point.y+=ny*shift
    }
    return {point,record}
  })
  return {marks,pitch,spread:lanes===1?0:outer*zoom}
}
function circle(ctx,x,y,r,fill,stroke,width=1){
  ctx.beginPath();ctx.arc(x,y,r,0,TAU)
  if(fill){ctx.fillStyle=fill;ctx.fill()}
  if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.stroke()}
}
// Two pressure passes of the pen. The offset is fixed for each participant
// so a redraw, a pointer move or a paused replay never makes the lines crawl.
function penRing(ctx,x,y,r,color,seed,width=1.35){
  const tilt=(seed%19-9)*.067
  const drift=Math.min(1.4,r*.084)
  const start=(seed%37)*TAU/37
  ctx.save();ctx.translate(x,y);ctx.rotate(tilt)
  ctx.beginPath()
  ctx.moveTo(r,0)
  ctx.bezierCurveTo(r+drift*.34,r*.53,r*.47,r+drift*.61,0,r)
  ctx.bezierCurveTo(-r*.57,r-drift*.22,-r-drift*.43,r*.62,-r,0)
  ctx.bezierCurveTo(-r,-r*.57,-r*.49,-r-drift*.29,0,-r)
  ctx.bezierCurveTo(r*.6,-r+drift*.35,r,-r*.54,r,drift*.42)
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke()
  ctx.beginPath()
  ctx.ellipse(-drift*.45,drift*.55,r+drift*1.35,r+drift*.88,-tilt,start,start+TAU*.87)
  ctx.strokeStyle=mix(color,.63);ctx.lineWidth=width*.58;ctx.stroke()
  ctx.restore()
}
function arrow(ctx,p,tail,color,size){
  ctx.save()
  ctx.translate(p.x,p.y);ctx.rotate(Math.atan2(p.y-tail.y,p.x-tail.x))
  ctx.beginPath()
  ctx.moveTo(-size,-size*.49);ctx.quadraticCurveTo(-size*.45,-size*.31,0,0)
  ctx.lineTo(-size*.89,size*.53)
  ctx.lineCap='round';ctx.lineJoin='round';ctx.lineWidth=size>6?1.7:1.2
  ctx.strokeStyle=color;ctx.stroke()
  ctx.restore()
}
function curve(ctx,a,b,c){
  ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.quadraticCurveTo(b.x,b.y,c.x,c.y);ctx.stroke()
}
// A single path can stroke many independent quiet links. The foreground
// retains individual arrows, colours, receipt states and moving highlights.
function paintBackground(ctx,batches){
  ctx.save()
  for(const [index,rows] of batches.entries()){
    if(!rows.length)continue
    const color=[pencil,ink,caramel][index]
    ctx.globalAlpha=[.055,.19,.61][index]*Math.min(1,Math.sqrt(700/rows.length))
    ctx.strokeStyle=color;ctx.lineWidth=index===2?1.05:.57
    ctx.beginPath()
    for(const {a,b,c} of rows){
      ctx.moveTo(a.x,a.y)
      ctx.quadraticCurveTo(c.x,c.y,b.x,b.y)
    }
    ctx.stroke()
    ctx.beginPath()
    for(const {point:{x,y}} of rows){
      ctx.moveTo(x+1.2,y)
      ctx.arc(x,y,1.2,0,TAU)
    }
    ctx.globalAlpha=[.14,.58,.9][index];ctx.fillStyle=color;ctx.fill()
  }
  ctx.restore()
}
function glyph(ctx,n,p,r){
  ctx.save();ctx.translate(p.x,p.y)
  ctx.strokeStyle=ink;ctx.lineWidth=bounds(r*.088,1.2,2.25);ctx.lineCap='round';ctx.lineJoin='round'
  if(human(n)){
    circle(ctx,0,-.27*r,r*.21,null,ink,ctx.lineWidth)
    ctx.beginPath();ctx.arc(0,r*.5,r*.4,Math.PI,TAU);ctx.stroke()
  }else{
    ctx.fillStyle=ink;ctx.font='650 '+Math.max(10,r*.97)+'px '+font
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(Array.from(n.label)[0]?.toUpperCase()||'·',0,.05*r)
  }
  ctx.restore()
}

function endpoint(ctx,{x,y,r},color,focus){
  ctx.save()
  if(focus)penRing(ctx,x,y,r+4,caramel,3,1.25)
  ctx.beginPath()
  ctx.moveTo(x,y-r);ctx.lineTo(x+r,y);ctx.lineTo(x,y+r);ctx.lineTo(x-r,y);ctx.closePath()
  ctx.fillStyle=paper;ctx.fill()
  ctx.lineJoin='round';ctx.lineWidth=focus?1.9:1.18;ctx.strokeStyle=color;ctx.stroke()
  ctx.restore()
}

// Keep a small set of disjoint conversations on separate rows only when
// the actual edges establish unambiguous pairs. No named layout anchors.
function independentPairs(people,lines){
  if(people.length<4||people.length>6||people.length%2)return []
  const partner=new Map()
  for(const {from,to} of lines.values()){
    if(partner.has(from)&&partner.get(from)!==to||partner.has(to)&&partner.get(to)!==from)return []
    partner.set(from,to);partner.set(to,from)
  }
  if(partner.size!==people.length)return []
  const pairs=[]
  for(const {id} of people){
    if(!partner.has(id))continue
    const other=partner.get(id)
    pairs.push([id,other])
    partner.delete(other)
  }
  return pairs
}

export class PeerMap{
  constructor(root,handlers){
    this.root=root;this.handlers=handlers
    this.solid=root.querySelector('.map-base');this.moving=root.querySelector('.map-live')
    this.hits=root.querySelector('.map-hits')
    this.tip=root.querySelector('.map-tip')
    this.g=graphOf([],[]);this.full=this.g;this.zoom=1;this.x=0;this.y=0
    this.hover='';this.particles=[];this.motion=!matchMedia('(prefers-reduced-motion: reduce)').matches
    this.frame=0;this.buttons=new Map();this.pointers=new Map()
    new ResizeObserver(()=>this.resize()).observe(root)
    this.bind()
    document.addEventListener('visibilitychange',()=>this.animate())
  }
  resize(){
    const {width,height}=this.root.getBoundingClientRect()
    if(width<2||height<2)return
    this.w=width;this.h=height
    this.dpr=Math.min(2,devicePixelRatio||1)
    for(const c of [this.solid,this.moving]){
      c.width=Math.round(width*this.dpr);c.height=Math.round(height*this.dpr)
      c.getContext('2d').setTransform(this.dpr,0,0,this.dpr,0,0)
    }
    this.layout=this.positions(width,height)
    this.draw()
  }
  positions(w,h){
    this.sections=new Map()
    if(!this.pair){
      const people=[...this.full.points.values()]
      if(people.length>DENSE)return denseLayout(people,w,h)
      const pairs=independentPairs(people,this.full.lines)
      if(pairs.length){
        const pos=new Map(),r=bounds(Math.min(w*.045,h/(pairs.length*6.6)),9,27)
        for(const [i,pair] of pairs.entries()){
          const y=h*((i+.5)/pairs.length)-Math.min(10,h*.03)
          pos.set(pair[0],{x:w*.23,y,r})
          pos.set(pair[1],{x:w*.73,y,r})
        }
        return pos
      }
      if(people.length===3){
        const radius=bounds(Math.min(w*.055,h*.093),13,41)
        return new Map(people.map((p,i)=>[p.id,{
          x:w*[.20,.49,.78][i],y:h*[.56,.34,.56][i],r:radius
        }]))
      }
      return networkLayout(people,w,h)
    }
    const r=bounds(Math.min(w*.057,h*.087),13,46)
    return new Map(this.pair.map((id,i)=>[id,{x:w*(i?.78:.22),y:h*.49,r}]))
  }
  set(people,all,events,focus,highlight,hitIds,pair=null,eventId=''){
    const reveal=eventId&&eventId!==this.eventId
    const revealNode=focus&&focus!==this.focus
    if((this.pair||[]).join('/')!==(pair||[]).join('/')){
      this.x=this.y=0;this.zoom=1;this.hideTip()
    }
    const previousDense=this.dense
    this.dense=!pair&&people.length>DENSE
    this.pair=pair;this.eventId=eventId
    if(!!previousDense!==this.dense){
      // Removing the focused button fires focusout synchronously. Do not
      // draw a partially rebuilt graph before the new order and routes exist.
      this.hideTip()
      for(const button of this.buttons.values())button.remove()
      this.buttons.clear();this.cursor=null;this.cursorId='';this.order=null;this.routes=null
    }
    const nextKey=pair?'pair/'+pair.join('/'):people.map(n=>n.id+(n.unbound?'?':n.coMember?'!':n.toolOnly?'~':'')).sort().join('/')
    if(this.layoutKey&&nextKey!==this.layoutKey){this.x=this.y=0;this.zoom=1;this.hideTip()}
    const had=this.full.connected
    this.full=graphOf(people,all)
    const sameRows=this.dense&&all.length===events.length&&all.every((e,i)=>events[i]===e)
    this.g=sameRows||all===events?this.full:graphOf(people,events)
    const busiest=[...this.full.lines.values()].reduce((max,line)=>Math.max(max,line.weight),0)
    this.maxZoom=this.dense?64:busiest>800?(pair?16:64):busiest>120?9:4.2
    const match=this.dense&&hitIds?.size===1?hitIds.values().next().value:''
    const revealMatch=match&&match!==this.match
    this.match=match
    this.focus=focus;this.highlight=highlight;this.hitIds=hitIds
    if(this.layoutKey!==nextKey||!had&&this.full.connected||
      this.dense&&people.some(n=>this.layout.get(n.id)?.active!==active(this.full.points.get(n.id)))){
      this.layoutKey=nextKey;this.layout=this.positions(this.w||900,this.h||620)
      if(!this.dense)for(const [id,button] of this.buttons)if(!this.full.points.has(id)){button.remove();this.buttons.delete(id)}
    }
    if(this.dense){
      this.order=[...this.g.points.values()].sort((a,b)=>Number(active(b))-Number(active(a))||
        b.volume-a.volume||b.last-a.last||byAddress(a,b))
      this.routes=[...this.g.lines.values()].sort((a,b)=>a.weight-b.weight)
      for(const edge of this.routes)edge.bend=.064+(hash([edge.from,edge.to].sort().join(''))%95)/540
      const id=revealNode?focus:revealMatch?match:this.cursorId
      this.cursorId=this.g.points.has(id)?id:this.order[0].id
      if(revealNode)this.locate(focus)
      else if(revealMatch&&!focus)this.locate(match)
    }
    this.draw()
    // Choosing a row while zoomed in should reveal its exact mark. Polls and
    // deliberate panning must not keep pulling the viewport back to it.
    const target=reveal?this.selectedMarker:revealNode&&this.scene?.get(focus)
    if(target&&this.zoom>1){
      const {x,y}=target
      if(x<12||x>this.w-12||y<12||y>this.h-12){
        this.x+=this.w/2-x;this.y+=this.h/2-y;this.draw()
      }
    }
  }
  locate(id){
    const p=this.layout.get(id)
    if(!p||!this.w)return
    const dx=(this.w/2-p.x)*this.zoom,dy=(this.h/2-p.y)*this.zoom
    if(Math.abs(this.x-dx)>this.w/2-60||Math.abs(this.y-dy)>this.h/2-30){
      this.x=dx;this.y=dy
    }
  }
  // A single focusable button moves between independent coordinates. Unlike
  // 5000 tab stops this keeps both the map and the rest of the page reachable.
  updateCursor(){
    if(!this.cursor){
      this.cursor=(this.hits.ownerDocument||document).createElement('button')
      this.cursor.type='button';this.cursor.className='flow-hit'
      this.cursor.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown Home End')
      this.hits.appendChild(this.cursor)
    }
    const button=this.cursor,id=this.cursorId
    this.buttons.clear();this.buttons.set(id,button)
    const p=this.scene.get(id),n=this.g.points.get(id)
    button.dataset.dot=id
    const position=this.order.indexOf(n)+1
    button.setAttribute('aria-label',[n.label,roleLabel(n),position+' / '+this.order.length,
      '方向键切换，回车查看'].filter(Boolean).join('，'))
    const size=Math.max(24,p.r*2+10)
    button.style.cssText='pointer-events:none;left:'+p.x+'px;top:'+p.y+'px;width:'+size+'px;height:'+size+'px'
  }
  keyboard(event){
    if(!this.dense||event.isComposing||event.altKey||event.metaKey||event.ctrlKey)return
    const key=event.key
    const steps={ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1,PageDown:25,PageUp:-25}
    if(!Object.hasOwn(steps,key)&&!['Home','End','Enter',' ','+','=','-','0'].includes(key))return
    event.preventDefault()
    if(key==='Enter'||key===' '){
      if(!event.repeat)this.handlers.node(this.cursorId)
      return
    }
    if(key==='0')this.fit()
    else if(['+','=','-'].includes(key)){
      const p=this.scene.get(this.cursorId)
      this.scale(key==='-'?.714:1.4,p.x,p.y)
    }else{
      const index=this.order.indexOf(this.g.points.get(this.cursorId))
      const next=key==='Home'?0:key==='End'?this.order.length-1:bounds(index+steps[key],0,this.order.length-1)
      this.cursorId=this.order[next].id
      this.locate(this.cursorId)
    }
    this.hover=this.cursorId;this.draw();this.showTip(this.cursorId)
  }
  denseNode(x,y,touch){
    const cx=Math.floor(x/32),cy=Math.floor(y/32)
    const pixel=Number.isInteger(x)&&Number.isInteger(y)
    let best=Infinity,id
    for(let i=cx-1;i<=cx+1;i++)for(let j=cy-1;j<=cy+1;j++){
      const bucket=this.cells.get(j*this.columns+i)
      if(!bucket)continue
      for(const p of bucket){
        if(pixel&&Math.round(p.x)===x&&Math.round(p.y)===y)return p.id
        const d=(x-p.x)**2+(y-p.y)**2
        if(d<best&&d<=Math.max(touch?8:3,p.r+2)**2){best=d;id=p.id}
      }
    }
    return id
  }
  pointerFrame(){
    if(!this.dense||typeof requestAnimationFrame!=='function'){
      this.draw()
      if(this.hover)this.showTip(this.hover)
      return
    }
    if(this.pendingDraw)return
    this.pendingDraw=requestAnimationFrame(()=>{
      this.pendingDraw=0
      this.draw()
      if(this.hover)this.showTip(this.hover)
    })
  }
  bind(){
    const root=this.root
    this.hits.addEventListener('keydown',e=>this.keyboard(e))
    // Small endpoint buttons may overlap on touch screens. Resolve against
    // the visible diamond centres instead of the buttons' DOM stacking order.
    const nodeAt=e=>{
      const id=e.target.closest('[data-dot]')?.dataset.dot
      if(this.dense&&Number.isFinite(e.clientX)){
        const rect=root.getBoundingClientRect()
        const x=e.clientX-rect.left,y=e.clientY-rect.top
        return this.labels?.find(b=>x>b.x&&x<b.x+b.w&&y>b.y&&y<b.y+b.h)?.id||
          this.denseNode(x,y,e.pointerType==='touch')
      }
      if(!this.g.points.get(id)?.unbound||!Number.isFinite(e.clientX))return id
      const rect=root.getBoundingClientRect()
      const x=e.clientX-rect.left,y=e.clientY-rect.top
      let nearest=id,best=Infinity
      for(const [other,p] of this.scene){
        if(!this.g.points.get(other)?.unbound||this.buttons.get(other).hidden)continue
        const distance=(x-p.x)**2+(y-p.y)**2
        if(distance<best){nearest=other;best=distance}
      }
      return nearest
    }
    root.addEventListener('pointerleave',()=>{
      if(this.dense&&this.hover){this.hideTip();this.pointerFrame()}
      else if(!this.hover)this.hideTip()
    })
    root.addEventListener('pointerdown',e=>{
      if(e.button!==0)return
      this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY})
      if(this.pointers.size===1){
        this.drag={x:e.clientX,y:e.clientY,bx:this.x,by:this.y,id:nodeAt(e),moved:false}
      }else{
        if(this.drag)this.drag.moved=true
        const [a,b]=this.pointers.values(),box=root.getBoundingClientRect()
        this.startPinch=dist(a,b);this.startZoom=this.zoom
        this.pinch={x:(a.x+b.x)/2-box.left-this.w/2-this.x,y:(a.y+b.y)/2-box.top-this.h/2-this.y}
      }
      root.setPointerCapture(e.pointerId)
    })
    root.addEventListener('pointermove',e=>{
      if(!this.pointers.has(e.pointerId)){
        if(e.pointerType!=='mouse')return
        if(this.dense){
          const id=nodeAt(e)
          if(id!==this.hover&&(this.hover||id)){
            this.hideTip()
            if(id)this.hover=id
            this.pointerFrame()
          }
          if(id)return
        }else if(this.hover){
          const id=nodeAt(e)
          if(id&&id!==this.hover){this.hover=id;this.draw();this.showTip(id)}
          return
        }
        const box=root.getBoundingClientRect(),pointer={x:e.clientX-box.left,y:e.clientY-box.top}
        const mark=this.nearMarker(pointer,this.pair?10:5)
        if(mark){
          this.tip.textContent=messageTip(mark,this.g.points.get(mark.from).label,this.g.points.get(mark.to).label)
          this.tip.hidden=false
          this.tip.style.left=bounds(pointer.x-this.tip.offsetWidth/2,6,this.w-this.tip.offsetWidth-6)+'px'
          this.tip.style.top=bounds(pointer.y>this.h/2?pointer.y-this.tip.offsetHeight-17:pointer.y+17,4,this.h-this.tip.offsetHeight-4)+'px'
        }else this.tip.hidden=true
        root.classList.toggle('over-record',!!mark)
        return
      }
      this.pointers.set(e.pointerId,{x:e.clientX,y:e.clientY})
      if(this.pointers.size===2){
        const [a,b]=this.pointers.values(),box=root.getBoundingClientRect()
        this.zoom=bounds(this.startZoom*dist(...this.pointers.values())/Math.max(this.startPinch,1),.6,this.maxZoom||4.2)
        // Keep the message between the fingertips under the same midpoint.
        this.x=(a.x+b.x)/2-box.left-this.w/2-this.pinch.x*this.zoom/this.startZoom
        this.y=(a.y+b.y)/2-box.top-this.h/2-this.pinch.y*this.zoom/this.startZoom
      }else if(this.pointers.size===1&&this.drag){
        const dx=e.clientX-this.drag.x,dy=e.clientY-this.drag.y
        if(Math.hypot(dx,dy)<5&&!this.drag.moved)return
        this.drag.moved=true;this.x=this.drag.bx+dx;this.y=this.drag.by+dy
      }
      root.classList.add('grabbing');this.hideTip();this.pointerFrame()
    })
    const done=e=>{
      const d=this.drag
      this.pointers.delete(e.pointerId)
      if(this.pointers.size){this.drag=null;return}
      this.drag=null;root.classList.remove('grabbing')
      if(!d||d.moved||e.type==='pointercancel')return
      this.hideTip()
      if(d.id)return this.handlers.node(d.id)
      const box=root.getBoundingClientRect(),mouse={x:e.clientX-box.left,y:e.clientY-box.top}
      const mark=this.nearMarker(mouse,this.pair?13:e.pointerType==='touch'?8:5)
      if(mark)return this.handlers.record(mark.id)
      const label=this.labels?.find(b=>mouse.x>b.x&&mouse.x<b.x+b.w&&mouse.y>b.y&&mouse.y<b.y+b.h)
      if(label)return this.handlers.node(label.id)
      let best=6,pick
      for(const line of this.lines||[]){
        for(let i=1;i<55;i++){
          const p=at(line.a,line.c,line.b,i/55),distance=dist(p,mouse)
          if(distance<best){pick=line;best=distance}
        }
      }
      if(pick)this.handlers.path(pick)
      else this.handlers.background()
    }
    root.addEventListener('pointerup',done);root.addEventListener('pointercancel',done)
    root.addEventListener('wheel',e=>{
      if(e.ctrlKey||Math.abs(e.deltaY)>0){
        e.preventDefault()
        const box=root.getBoundingClientRect()
        this.scale(Math.exp(-Math.sign(e.deltaY)*.12),e.clientX-box.left,e.clientY-box.top,true)
      }
    },{passive:false})
    this.hits.addEventListener('click',e=>{
      if(e.detail!==0)return
      const id=e.target.closest('[data-dot]')?.dataset.dot
      if(id)this.handlers.node(id)
    })
    for(const type of ['focusin','pointerover'])this.hits.addEventListener(type,e=>{
      const id=nodeAt(e)
      if(this.dense&&type==='focusin')this.locate(id)
      if(id&&!this.drag&&this.g.points.has(id)){this.hover=id;this.draw();this.showTip(id)}
    })
    for(const type of ['focusout','pointerout'])this.hits.addEventListener(type,e=>{
      if(this.hover){this.hideTip();this.draw()}
    })
  }
  showTip(id){
    const p=this.scene?.get(id),node=this.g.points.get(id)
    if(!p||!node)return
    const tip=this.tip
    const n=(v)=>v||((node.displayOnly&&human(node))?'待核实':0)
    tip.textContent=node.toolOnly?node.label+' · '+(node.activity?.started??'待核实')+' 次工具调用':[node.label,roleLabel(node)].filter(Boolean).join(' · ')+'  ｜  发 '+n(node.sent)+'  收 '+n(node.incoming)
    tip.hidden=false
    tip.style.left=bounds(p.x-tip.offsetWidth/2,5,Math.max(5,this.w-tip.offsetWidth-6))+'px'
    tip.style.top=bounds(p.y>this.h/2?p.y-p.r-tip.offsetHeight-13:p.y+p.r+15,4,this.h-tip.offsetHeight-4)+'px'
  }
  nearMarker(mouse,threshold){
    let closest
    let best=threshold*threshold
    for(const item of this.markers||[]){
      const dx=mouse.x-item.point.x,dy=mouse.y-item.point.y,d=dx*dx+dy*dy
      if(d<best){best=d;closest=item.record}
    }
    return closest
  }
  hideTip(){this.hover='';this.tip.hidden=true;this.tip.textContent='';this.root.classList.remove('over-record')}
  fit(){this.hideTip();this.zoom=1;this.x=this.y=0;this.draw()}
  scale(multiplier,x=this.w/2,y=this.h/2,coalesce=false){
    const zoom=bounds(this.zoom*multiplier,.6,this.maxZoom||4.2),s=zoom/this.zoom
    this.x=(this.x+this.w/2-x)*s-(this.w/2-x)
    this.y=(this.y+this.h/2-y)*s-(this.h/2-y)
    this.zoom=zoom;this.hideTip()
    if(coalesce)this.pointerFrame()
    else this.draw()
  }
  texture(ctx){
    // The CSS supplies the actual paper. Sparse, short fibres stay on the
    // sheet, never travel with a node, and are never included in hit tests.
    const w=this.w,h=this.h
    ctx.save()
    ctx.beginPath()
    for(let i=0;i<Math.min(420,w*h/2400);i++){
      const px=((i*9973.36+251)%15831)/15831*w,py=((i*i*933.88+351)%32749)/32749*h
      ctx.moveTo(px,py);ctx.lineTo(px+.7+(i%7)*.25,py+(i%5-2)*.48)
    }
    ctx.strokeStyle=mix(caramel,.13);ctx.lineWidth=.52;ctx.stroke()
    ctx.restore()
  }
  messageMarks(ctx,edge,a,b,c,color,dim,accent,quiet=false){
    const {marks,pitch,spread}=markLayout(edge,a,b,c,this.pair,this.zoom,this.layout,this.sections)
    const compact=this.w<550
    const radius=this.pair?bounds(pitch*.3,.4,compact?2.4:3.2):bounds(pitch*.28,.4,accent?2.8:1.45)
    // Thousands of desktop events can share one paint operation. Hit testing
    // still uses every record, including those currently outside the viewport.
    const batch=marks.length>120&&edge.records.every(desktop)
    ctx.save()
    ctx.globalAlpha=quiet?(dim?.075:compact?.18:.28):dim?.24:this.pair||accent?1:bounds(pitch*.32,.4,.78)
    if(batch)ctx.beginPath()
    for(const mark of marks){
      this.markers.push(mark)
      const {point:{x,y},record:e}=mark
      const failed=!desktop(e)&&e.execution==='blocked'
      if(this.eventId===e.id){this.selectedMarker={x,y,color,failed,record:e};continue}
      if(x<-12||x>this.w+12||y<-12||y>this.h+12)continue
      if(batch){
        ctx.moveTo(x+radius,y)
        ctx.arc(x,y,radius,0,TAU)
        continue
      }
      if(failed&&(this.pair||accent))circle(ctx,x,y,radius+3,paper,failure,1)
      if(!this.pair&&!accent){
        circle(ctx,x,y,failed?radius+1:radius,failed?failure:color)
        continue
      }
      const fill=failed?failure:desktop(e)||e.ack?color:paper
      const border=failed||desktop(e)?paper:color
      circle(ctx,x,y,failed?radius+1:radius,fill,border,bounds(pitch*.13,.3,this.pair?1.35:1))
    }
    if(batch){
      ctx.fillStyle=color;ctx.fill()
      if((this.pair||accent)&&pitch>=3){
        ctx.strokeStyle=paper;ctx.lineWidth=Math.min(.9,pitch*.13);ctx.stroke()
      }
    }
    ctx.restore()
    return spread
  }
  deliveryArc(ctx,edge,a,b,c,dim,spread){
    const compact=this.w<550,light=this.h<190
    const source=this.g.points.get(edge.from).label,destination=this.g.points.get(edge.to).label
    const forward=a.x<b.x
    ctx.save()
    ctx.globalAlpha=dim?.68:1
    const mid=at(a,c,b,.5)
    const tall=this.h>360&&this.w>540&&this.zoom<=1.18
    const baseline=mid.y+(forward?-1:1)*(spread+(tall?(forward?52:32):light?16:compact?23:31))
    const y=this.zoom===1?bounds(baseline,10,this.h-(tall?32:10)):baseline
    const letters=edge.records.filter(e=>!desktop(e))
    const count=letters.length===edge.weight?edge.weight+' 封':edge.weight+' 条'
    ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=forward?caramel:teal
    ctx.font='600 '+(compact||light?12:16)+'px '+font
    const text=source+'  →  '+destination+'   ·   '+count
    ctx.fillText(text,mid.x,y,this.w*.69)
    if(tall){
      ctx.font='500 12px '+font;ctx.fillStyle=pencil
      if(!letters.length){
        const summary=desktopTypes.map(type=>{
          const n=edge.records.filter(e=>e.type===type).length
          return n?kinds[type]+' '+n:''
        }).filter(Boolean)
        ctx.fillText(summary.join('  ·  '),mid.x,y+22,this.w*.67)
      }else{
        const ack=letters.filter(e=>e.ack).length,answered=letters.filter(e=>e.reply).length
        const replyArc=letters.every(e=>e.link==='reply')
        ctx.fillText(ack+' 封已签收  ·  '+(replyArc?'原信回复':answered+' 封获回复'),mid.x,y+22,this.w*.67)
      }
    }
    ctx.restore()
  }
  draw(){
    if(!this.w||!this.layout)return
    const w=this.w,h=this.h,ctx=this.solid.getContext('2d')
    this.x=bounds(this.x,-w*this.zoom*.68,w*this.zoom*.68)
    this.y=bounds(this.y,-h*this.zoom*.68,h*this.zoom*.68)
    ctx.clearRect(0,0,w,h)
    ctx.lineCap='round';ctx.lineJoin='round'
    this.texture(ctx)
    const selected=this.hover||this.focus,activePath=this.highlight
    const neighbours=new Set(),scene=new Map()
    const sorted=this.dense?this.order:[...this.g.points.values()].sort((a,b)=>b.volume-a.volume||a.label.localeCompare(b.label))
    const scale=bounds(Math.sqrt(this.zoom),.74,this.dense?4:1.5)
    if(this.dense){this.cells=new Map();this.columns=Math.ceil(w/32)+2}
    for(const node of sorted){
      const p=this.layout.get(node.id);if(!p)continue
      const s={x:(p.x-w/2)*this.zoom+w/2+this.x,y:(p.y-h/2)*this.zoom+h/2+this.y,
        r:Math.min(p.r*scale,this.dense?24:Infinity)}
      if(node.unbound)s.r=bounds(s.r,this.dense?.8:2.5,this.pair?18:7)
      scene.set(node.id,s)
      if(this.dense){
        s.id=node.id
        if(s.x>=0&&s.y>=0&&s.x<=w&&s.y<=h){
          const key=Math.floor(s.y/32)*this.columns+Math.floor(s.x/32)
          if(!this.cells.has(key))this.cells.set(key,[])
          this.cells.get(key).push(s)
        }
        continue
      }
      let button=this.buttons.get(node.id)
      if(!button){
        button=document.createElement('button');button.type='button';button.dataset.dot=node.id;button.className='flow-hit'
        this.hits.appendChild(button);this.buttons.set(node.id,button)
      }
      const dense=node.unbound&&!this.pair&&sorted.length>30&&this.zoom<1.75
      const size=dense?Math.max(14,s.r*2+4):Math.max(24,Math.min(68,s.r*2+9))
      button.style.cssText=`left:${s.x}px;top:${s.y}px;width:${size}px;height:${size}px`
      button.hidden=s.x<0||s.y<0||s.x>w||s.y>h
      button.setAttribute('aria-label',node.toolOnly?node.label+'，工具返回 '+(node.activity?.returned??'待核实')+' 次':[node.label,roleLabel(node),'发出 '+node.sent,'收到 '+node.incoming].filter(Boolean).join('，'))
    }
    this.scene=scene
    if(this.dense)this.updateCursor()
    this.lines=[];this.markers=[];this.selectedMarker=null
    const routes=this.dense?this.routes:[...this.g.lines.values()].sort((a,b)=>a.weight-b.weight)
    const backgroundCount=this.dense?Math.max(0,routes.length-96):0
    const batches=[[],[],[]]
    let routeIndex=0
    for(const edge of routes){
      if(backgroundCount&&routeIndex===backgroundCount)paintBackground(ctx,batches)
      const background=routeIndex++<backgroundCount&&activePath!==edge.key
      const a=scene.get(edge.from),b=scene.get(edge.to)
      if(!a||!b)continue
      const direct=selected===edge.from||selected===edge.to
      if(direct){neighbours.add(edge.from);neighbours.add(edge.to)}
      const dim=!!selected&&!direct||activePath&&activePath!==edge.key&&!this.hover
      const u=this.g.points.get(edge.from),v=this.g.points.get(edge.to)
      // Retain every mark for selection and replay. Unassigned conversations
      // should not drown out known participants in a dense network.
      const quiet=background||!this.pair&&(u.unbound||v.unbound)&&sorted.length>20&&activePath!==edge.key&&
        !(direct&&this.g.points.get(selected)?.unbound)&&this.zoom<2.2
      const accent=!quiet&&(direct||activePath===edge.key)
      // Opposite directions traverse opposite sides of the curve.
      const bend=this.pair?-Math.min(h*.53*this.zoom,w*.4*this.zoom)/Math.max(dist(a,b),1):
        edge.bend??.064+(hash([u.id,v.id].sort().join(''))%95)/540
      const c={x:(a.x+b.x)/2+(a.y-b.y)*bend,y:(a.y+b.y)/2+(b.x-a.x)*bend}
      const record=edge.records[0]
      if(background&&edge.weight===1&&record.execution!=='blocked'&&record.id!==this.eventId){
        const point=at(a,c,b,.5)
        this.markers.push({point,record})
        this.lines.push({...edge,a,b,c,dim,quiet:true})
        batches[dim?0:direct?2:1].push({a,b,c,point})
        continue
      }
      const d=dist(a,b)
      const weight=Math.log2(edge.weight+1)
      const color=this.pair?(a.x<b.x?caramel:teal):u.volume>v.volume?v.color:u.color
      ctx.strokeStyle=this.pair||accent?color:ink
      ctx.globalAlpha=quiet?(dim?.05:w<550?.115:.19):dim?.12:accent||this.pair?.83:Math.min(.62,.28+weight*.08)
      ctx.lineWidth=quiet?.5:accent||this.pair?1.23:Math.min(1.12,.5+weight*.09)
      curve(ctx,a,c,b)
      // Retrace just the emphasized stroke. Both passes share endpoints and
      // use the original quadratic for movement, placement and picking.
      if(!dim&&!quiet&&(this.pair||accent)&&d>32){
        const shift=(2.5+hash(edge.key)%6*.28)/d
        ctx.globalAlpha=.32;ctx.lineWidth=.72
        curve(ctx,a,{x:c.x+(b.y-a.y)*shift,y:c.y+(a.x-b.x)*shift},b)
      }
      ctx.globalAlpha=1
      const spread=this.messageMarks(ctx,edge,a,b,c,color,dim,accent,quiet)
      if(!dim&&!quiet&&d>52){
        const size=this.pair?8.6:accent?7.2:5.2
        const ratio=bounds(1-(b.r+6)/Math.max(1,2*dist(c,b)),.62,.985)
        const end=at(a,c,b,ratio),back=at(a,c,b,ratio-.025)
        arrow(ctx,end,back,this.pair||accent?color:mix(ink,.73),size)
      }
      if(this.pair)this.deliveryArc(ctx,edge,a,b,c,dim,spread)
      this.lines.push({...edge,a,b,c,d,color,dim,quiet,hot:accent})
    }
    if(this.pair&&this.lines.length){
      const [{a,b}]=this.lines,x=(a.x+b.x)/2,y=(a.y+b.y)/2
      const sum=this.lines.reduce((t,p)=>t+p.weight,0)
      const messages=this.markers.filter(m=>desktop(m.record)).length
      const size=bounds(Math.min(w*.08,h*.088)*Math.sqrt(this.zoom),16,54)
      ctx.save()
      ctx.textAlign='center';ctx.textBaseline='middle'
      ctx.font='600 '+size+'px Georgia,serif';ctx.fillStyle=ink
      ctx.fillText(sum.toString(),x,y-size*.14)
      if(h>150||messages&&h>100){
        ctx.font='500 '+(size>29?13:10.5)+'px '+font;ctx.fillStyle=pencil
        ctx.fillText(messages===sum?'对话消息':messages?'往来消息':'往来信封',x,y+size*.65)
      }
      ctx.restore()
    }
    const path=this.g.lines.get(activePath)||this.selectedMarker?.record
    const pinned=id=>id==='human-nika'||id===this.hover||id===this.focus||id===path?.from||id===path?.to||
      !!this.pair?.includes(id)||this.hitIds?.size<=2&&this.hitIds.has(id)
    const emphasis=id=>pinned(id)||!!this.hitIds?.has(id)
    const muted=n=>!emphasis(n.id)&&((selected&&!neighbours.has(n.id))||activePath||this.hitIds&&!this.hitIds.has(n.id))
    // Batch small points by ink. Every point keeps its own address and hit area.
    const detailed=[]
    if(this.dense){
      const dots=new Map()
      for(const node of sorted){
        const p=scene.get(node.id)
        if(!p||p.x<-25||p.y<-25||p.x>w+25||p.y>h+25)continue
        if(pinned(node.id)||detailed.length<6||detailed.length<96&&(active(node)||p.r>4||emphasis(node.id))){
          detailed.push(node)
          continue
        }
        const alpha=muted(node)?.22:emphasis(node.id)?1:active(node)?.84:.52
        const key=(node.unbound?'u':'p')+node.color+alpha
        if(!dots.has(key))dots.set(key,{color:mix(node.color,alpha),hollow:node.unbound,points:[]})
        dots.get(key).points.push(p)
      }
      for(const {color,hollow,points} of dots.values()){
        ctx.beginPath()
        for(const {x,y,r} of points){
          if(hollow){
            ctx.moveTo(x,y-r);ctx.lineTo(x+r,y);ctx.lineTo(x,y+r);ctx.lineTo(x-r,y);ctx.closePath()
          }else{
            ctx.moveTo(x+r,y);ctx.arc(x,y,r,0,TAU)
          }
        }
        if(hollow){ctx.lineWidth=1;ctx.strokeStyle=color;ctx.stroke()}
        else{ctx.fillStyle=color;ctx.fill()}
      }
    }
    const featured=this.dense?detailed:sorted
    for(const node of featured.slice().reverse()){
      const p=scene.get(node.id);if(!p||p.x<-50||p.x>w+50||p.y<-50||p.y>h+50)continue
      const {x,y,r}=p,color=node.color,focus=emphasis(node.id)
      ctx.globalAlpha=muted(node)?.28:node.volume||focus?1:.78
      if(node.unbound){
        if(sorted.length>20&&!pinned(node.id))ctx.globalAlpha*=.68
        endpoint(ctx,p,color,pinned(node.id))
        ctx.globalAlpha=1
        continue
      }
      const seed=hash(node.id),live=node.volume||node.toolOnly||focus
      // A paired view keeps both labels visible but only the user's actual
      // selection should receive an additional hand-drawn emphasis ring.
      const highlight=focus&&(!this.pair||node.id===selected||this.hitIds?.has(node.id))
      if(highlight){
        circle(ctx,x,y,r+4,mix(ochre,.16))
        penRing(ctx,x,y,r+4.2,caramel,seed+9,1.2)
      }
      if(r<3&&!focus)circle(ctx,x,y,r,color)
      else{
        circle(ctx,x,y,r,paper)
        if(live)circle(ctx,x,y,r,mix(color,highlight?.13:.075))
        if(r>=6)penRing(ctx,x,y,r,color,seed,live?1.55:1.05)
        else circle(ctx,x,y,r,null,color,1.12)
        if(r>=10||human(node)&&r>=5)glyph(ctx,node,p,r)
        else circle(ctx,x,y,Math.max(.75,r*.38),live?color:mix(color,.58))
      }
      ctx.globalAlpha=1
    }
    this.labels=[]
    const occ=featured.filter(n=>!n.unbound||pinned(n.id)).map(n=>scene.get(n.id)).filter(Boolean)
      .map(p=>({x:p.x-p.r-4,y:p.y-p.r-4,w:p.r*2+8,h:p.r*2+8}))
    // Focus and direct contact take priority, independent of a person's runtime.
    const priority=n=>Number(pinned(n.id))*16+Number(emphasis(n.id))*8+Number(neighbours.has(n.id))*4
    const byLabel=featured.slice().sort((a,b)=>priority(b)-priority(a)||b.volume-a.volume||b.last-a.last)
    const limit=Math.min(peopleLimit(w,h,this.zoom),this.g.points.size)
    let sideLabels=0
    for(const node of byLabel){
      const s=scene.get(node.id)
      if(!s||s.x<0||s.x>w||s.y<0||s.y>h||muted(node))continue
      const mustShow=pinned(node.id)
      if(!mustShow&&(node.unbound&&sorted.length>8||this.labels.length>=limit))continue
      const important=emphasis(node.id)||s.r>14||w<550&&s.r>7
      const fontSize=this.pair?(w<450?11.5:15):bounds((important?13.8:11.8)+(w>1100?1:0)-(w<560?1.5:0),10.5,16)
      ctx.font=(important?'630 ':'510 ')+fontSize+'px '+font
      const label=node.label
      const maxWidth=this.pair?w*.45:w-8
      const width=Math.min(maxWidth,Math.ceil(ctx.measureText(label).width)+10),height=Math.ceil(fontSize)+6
      const r=s.r+(important&&w>=540?9:5.5),align=s.x>w*.5?1:-1
      const choices=this.pair&&w<480?[[align*.23,1.1],[0,1],[0,-1]]:[[0,1],[align,0],[-align,0],[0,-1],[align,.85],[-align,.85],[align,-.85],[-align,-.85]]
      let box
      for(const [xx,yy] of choices){
        const x=fine(s.x-width/2+xx*(width/2+r),this.dpr),y=fine(s.y-height/2+yy*(height/2+r),this.dpr)
        if(x<2||y<2||x+width>w-2||y+height>h-2)continue
        if(occ.some(b=>x<b.x+b.w&&x+width>b.x&&y<b.y+b.h&&y+height>b.y))continue
        if(!this.pair&&x+width>w-(w<540?46:62)&&y+height>h-192)continue
        if(!this.dense&&!this.pair&&!important&&this.markers.some(({point:p})=>p.x>=x&&p.x<=x+width&&p.y>=y&&p.y<=y+height))continue
        box={x,y,w:width,h:height,id:node.id}
        break
      }
      // Keep a few names legible on a phone without covering the nodes.
      // Rank by actual traffic. The same rules apply to every participant.
      if(!box&&!selected&&!activePath&&!this.pair&&!node.unbound&&(node.volume||node.toolOnly)&&w<550&&sideLabels<3){
        const left=s.x<w/2,top=s.y<h/2
        const options=[[left,top],[!left,top],[left,!top],[!left,!top]]
        for(const [start,upper] of options){
          const x=start?6:w-width-(upper?6:48),y=upper?4:h-height-4
          if(x<3||occ.some(b=>x<b.x+b.w&&x+width>b.x&&y<b.y+b.h&&y+height>b.y))continue
          box={x,y,w:width,h:height,id:node.id}
          ctx.save()
          ctx.strokeStyle=mix(node.color,.55);ctx.lineWidth=.9
          ctx.beginPath();ctx.moveTo(start?x+width:x,y+height*.5)
          ctx.lineTo(s.x,s.y+(upper?-s.r:s.r));ctx.stroke()
          ctx.fillStyle=paper;ctx.fillRect(x,y,width,height)
          ctx.restore();sideLabels++
          break
        }
      }
      // A dense neighbourhood may occupy all eight slots. Reserve a readable
      // label for the actual selection, without promoting every nearby session.
      if(!box&&mustShow){
        const above=s.y-r-height,below=s.y+r
        const options=s.y<h/2?[below,above]:[above,below]
        for(const other of this.labels)options.push(other.y-height-3,other.y+other.h+3)
        for(const top of options){
          const y=bounds(top,2,h-height-2)
          const margin=!this.pair&&y+height>h-192?(w<540?46:62):2
          const x=bounds(s.x-width/2,2,Math.max(2,w-margin-width))
          const candidate={x,y,w:width,h:height,id:node.id}
          box??=candidate
          if(this.labels.some(b=>x<b.x+b.w&&x+width>b.x&&y<b.y+b.h&&y+height>b.y))continue
          box=candidate
          break
        }
        ctx.fillStyle=paper;ctx.fillRect(box.x,box.y,width,height)
      }
      if(!box)continue
      this.labels.push(box);occ.push(box)
      ctx.textBaseline='middle';ctx.textAlign='left';ctx.lineJoin='round';ctx.lineWidth=4
      ctx.strokeStyle=paper;ctx.strokeText(label,box.x+5,box.y+height/2,width-10)
      ctx.fillStyle=important||node.volume?ink:pencil
      ctx.fillText(label,box.x+5,box.y+height/2,width-10)
    }
    if(this.selectedMarker){
      const {x,y,color,failed}=this.selectedMarker
      circle(ctx,x,y,7,paper)
      penRing(ctx,x,y,8,failed?failure:violet,7,1.6)
      circle(ctx,x,y,4,failed?failure:color,ink,.95)
    }
    this.handlers.zoom(Math.round(this.zoom*100));this.animate()
  }
  animate(){
    if(this.frame)return
    const draw=time=>{
      this.frame=0
      const ctx=this.moving.getContext('2d')
      if(document.hidden||!this.motion||!this.root.offsetWidth||!this.lines?.length){
        ctx.clearRect(0,0,this.w||1,this.h||1)
        return
      }
      this.frame=requestAnimationFrame(draw)
      if(time-(this.prev||0)<32)return
      this.prev=time
      ctx.clearRect(0,0,this.w,this.h)
      ctx.globalCompositeOperation='source-over'
      for(const path of this.lines){
        if(path.dim||path.quiet)continue
        const {a,b,c,d,color}=path
        ctx.globalAlpha=this.pair||path.hot?.96:this.w<550?.56:.72
        const speed=2600+hash(path.key)%4400
        const count=this.pair||this.w<550?1:path.hot?3:path.weight>8?3:path.weight>2?2:1
        for(let i=0;i<count;i++){
          const t=(time/speed+(hash(path.key)%997)/997+i/count)%1
          const p=at(a,c,b,t)
          if(dist(p,b)<b.r+1||dist(p,a)<a.r+1)continue
          const q=at(a,c,b,Math.max(0,t-Math.min(.18,19/Math.max(1,d))))
          // A tapered nib follows the original arc; the stationary dots remain
          // the only selectable records, including with motion switched off.
          const length=dist(p,q)||1,width=path.hot||this.pair?2.1:1.45
          const dx=(p.x-q.x)*width/length,dy=(p.y-q.y)*width/length
          ctx.beginPath();ctx.moveTo(q.x,q.y);ctx.lineTo(p.x-dy,p.y+dx)
          ctx.quadraticCurveTo(p.x+dx*1.8,p.y+dy*1.8,p.x+dy,p.y-dx)
          ctx.closePath();ctx.fillStyle=color;ctx.fill()
        }
      }
      ctx.globalAlpha=1
      ctx.globalCompositeOperation='source-over'
    }
    this.frame=requestAnimationFrame(draw)
  }
}
function peopleLimit(w,h,z){return Math.max(8,Math.round(w*h/(w<540?12500:17800)*Math.min(z,2.2)))}
