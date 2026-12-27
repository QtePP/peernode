// Reuse the project's original paper canvas and pair chooser. There is one
// stream, one selection and one set of read controls, including on mobile.
import {PeerMap} from './flow-graph.js'
import {groups,peerKind,distinctNames,histogram} from './flow-core.js'
import {createChooser,pairIndex} from './correspondents.js'
import {intro,icon} from './layout.js'
import {logo,icon as pen} from './paper-art.js'
import {sourceLabels,legacyRuntime} from '../dialogue.js'
const $=q=>document.querySelector(q)
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const fmt=t=>new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})
const address=id=>/^n_[\w-]{43}$/.test(id)
export function projection(rows,actors,sessions,members,agents,names){
  const map=new Map(),events=[]
  function add(id,name,runtime,signed=false,unbound=false,role='',human=false,previousNames){
    if(!id||map.has(id)||legacyRuntime(id))return
    map.set(id,{id,...(previousNames?{previousNames}:{}),name:name||id,runtime:sourceLabels[runtime]||runtime||'',signed,unbound,
      role,group:human?'human':signed?'peer':'observed',type:human?'human':'bot',
      persona:{name:name||id,role,swarm:sourceLabels[runtime]||runtime||''}})
  }
  // An authorized human is a participant even before the first exchange.
  // ownerAddress is a Codex session, never the identity of the human reader.
  const self=agents.find(a=>a.id==='human-nika'&&a.type==='human')
  if(self)add(self.id,'我 · '+self.name,'',false,false,self.role,true)
  for(const [id,b] of actors)add(id,b.name,b.runtime,b.signed===true,b.signed===false,b.task,false,b.previousNames)
  for(const a of members)if(a.status==='bound'&&address(a.address))add(a.address,a.nickname,'codex',true,false,a.role)
  const known=new Set(agents.map(a=>a.id))
  for(const a of sessions)if(a.registered&&address(a.address)&&!known.has(a.plazaId))add(a.address,a.name,a.runtime,true,false,a.task,false,a.previousNames)
  const agentsById=new Map(agents.map(a=>[a.id,a]))
  for(const row of rows){
    for(const p of row.parts){
      for(const id of [p.from,p.to]){
        const a=agentsById.get(id)
        if(a && !map.has(id))add(id,a.name,a.manifest?.runtime,false,false,a.role,a.type==='human')
      }
      if(!map.has(p.from)||!map.has(p.to)||p.from===p.to)continue
      const direct=row.letter||row.native
      const type=direct?.replyToSeq?'reply':direct?'letter':row.local?
        ({'指令':'input','选择':'choice','答复':'answer','进度':'progress'}[row.message.subject]||'letter'):'letter'
      events.push({id:row.id,from:p.from,to:p.to,at:row.message.createdAt,seq:direct?.seq||row.message.seq||events.length+1,
        source:row.native?.source==='dsh'?'dsh':row.letter?'relay':row.local?'desktop':'plaza',
        type,scope:row.scope,channel:row.channel,ack:direct?.acked===true,reply:direct?.replied===true})
    }
  }
  return {nodes:distinctNames([...map.values()]),events}
}

export function mountNetwork({pair,filter,refresh,clear,chooseRecord,home,lookup,nodePicked}){
  const parent=$('.layout'), chat=$('.chat')
  const root=document.createElement('section')
  root.id='plazaFlow';root.innerHTML=intro
  document.body.classList.add('paper-ui')
  parent.prepend(root)
  $('.pn-brand').innerHTML=logo+'<b>PeerNode</b><span>工作区</span>'
  $('.pn-pages [data-page=stream]').innerHTML=pen('node')+'信息流'
  $('.pn-pages [data-page=board]').insertAdjacentHTML('afterbegin',pen('board'))
  $('.pn-pages').insertAdjacentHTML('beforeend','<button id="netNodes">'+pen('people')+'节点与频道</button>')
  $('.topbar-actions').insertAdjacentHTML('beforeend','<button id="netWrite" aria-controls="pnWrite" aria-expanded="false">'+icon('send')+'写私信</button>')
  const pane=root.querySelector('.f-pane')
  const source=$('#pnSource')
  $('[data-select=kind]').replaceWith(source)
  source.options[0].textContent='全部通信'
  const oldFind=$('#flowFind')
  oldFind.replaceWith($('#pnSearch'))
  $('#pnSearch').placeholder='搜索节点、消息或 #编号'
  $('.pn-search').remove()
  const settings=document.createElement('details')
  settings.className='net-settings'
  settings.innerHTML='<summary>筛选双方与来源</summary>'
  settings.append($('#chatHead'),$('#pnToolbar'),$('#pnPair'),$('#routerBar'))
  $('#flowSelection').append(settings,$('#pnSourceNote'))
  $('#flowSelection').insertAdjacentHTML('beforeend','<button type="button" id="pnWriteSelected" hidden></button>')
  $('#flowSelection').insertAdjacentHTML('beforeend','<button type="button" id="pnGraphDM" class="pn-graph-dm" hidden>给它发私信</button><p id="pnGraphDMNote" class="pn-graph-dm-note" role="status" hidden></p>')
  pane.classList.add('net-pane')
  const list=$('#flowList')
  list.replaceWith(chat)
  chat.append($('#chatStream'))
  pane.append($('#pnWrite'),$('#flowFooter'))
  const info=document.createElement('details')
  info.className='net-trace'
  info.innerHTML='<summary>投递详情</summary>'
  info.append($('#trace'))
  $('#pnWrite').before(info)
  $('#flowPrivacy').textContent='正文按需读取 · 仅限本人'
  $('#flowSource').textContent='本机对话、原生智能体消息、签名信箱和广场上报分开标注。反向发言不自动认定为对某封原信的回复。'
  $('#rightPanel').hidden=true
  $('.pn-panels').hidden=true
  $('#netNodes').onclick=()=>{if(document.body.dataset.page!=='stream')home();parent.classList.toggle('with-nodes')}
  function writing(open,plaza=false){
    if(open&&document.body.dataset.page!=='stream')home()
    root.classList.remove('f-wide')
    pane.classList.toggle('writing',open)
    $('#netWrite').setAttribute('aria-expanded',String(open))
    $('#pnPrivate').hidden=plaza
    $('#pnPublic').hidden=!plaza
    $('#pnWriteMode').textContent=plaza?'回到私信':'广场发言'
    if(open)$(plaza?'#plazaInput':$('#composerInput').disabled?'#composerAs':'#composerInput').focus()
  }
  $('#netWrite').onclick=()=>writing(!pane.classList.contains('writing')||!$('#pnPublic').hidden)
  $('#pnWriteMode').onclick=()=>writing(true,$('#pnPublic').hidden)
  $('#pnCollapse').onclick=()=>writing(false)
  $('#composerInput').onfocus=()=>{if(!pane.classList.contains('writing'))writing(true)}
  $('#sidebar').addEventListener('click',event=>{if(event.target.closest('[data-view],[data-agent]'))parent.classList.remove('with-nodes')})
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return
    parent.classList.remove('with-nodes')
    if(pane.classList.contains('writing'))writing(false)
    root.classList.remove('f-wide')
  })
  document.addEventListener('click',e=>{
    if(!e.target.closest('#sidebar,#netNodes'))parent.classList.remove('with-nodes')
  })
  const chooser=createChooser({host:root,anchor:$('#flowPair'),onOpen:(a,b)=>{pair.choose(a,b);root.classList.remove('f-wide')}})
  let model={nodes:[],events:[]},speed=1,playing=0,limit=Infinity,windowStart=0,lastRows=[]
  const period=$('[data-select=period]'), range=$('#flowRange')
  const graph=new PeerMap($('#flowCanvas'),{
    node:id=>{
      const item=model.events.find(e=>e.from===id||e.to===id)
      if(!item){lookup(id);return}
      nodePicked?.(id)
      if(pair.a&&pair.a!==id&&(!pair.b||pair.b===id))pair.choose(pair.a,id)
      else pair.choose(id)
    },
    record:id=>chooseRecord(id),
    path:e=>pair.choose(e.from,e.to),
    background:()=>{if(pair.a||pair.b)pair.choose();nodePicked?.(null)},
    zoom:n=>$('#flowZoom').textContent=n+'%'
  })
  const stop=()=>{clearInterval(playing);playing=0;$('#flowPlay').innerHTML=icon('play')}
  function reset(){stop();range.value=1000;limit=Infinity}
  function seek(){
    const first=lastRows[0]?.message.createdAt,last=lastRows.at(-1)?.message.createdAt
    limit=+range.value===1000||!first?Infinity:first+(last-first)*Number(range.value)/1000
    filter()
  }
  range.oninput=()=>{stop();seek()}
  period.onchange=()=>{reset();windowStart=+period.value?Date.now()-Number(period.value)*3600000:0;filter()}
  const tabSource={dsh:'dsh-internal',grok:'grok-internal',codex:'internal',history:''}
  const actions={
    in:()=>graph.scale(1.25),out:()=>graph.scale(.8),fit:()=>graph.fit(),
    expand:()=>root.classList.toggle('f-wide'),map:()=>pair.choose(),refresh,
    clear:()=>{$('#pnSearch').value='';$('#pnSearch').dispatchEvent(new Event('input'))},
    source:()=>{$('#flowSource').hidden=!$('#flowSource').hidden},
    reset:()=>{reset();period.value=0;windowStart=0;clear();filter()},
    speed:()=>{speed=speed===4?1:speed*2;$('#flowSpeed').textContent=speed+'×'},
    play:()=>{
      if(playing)return stop()
      if(+range.value===1000)range.value=0
      $('#flowPlay').innerHTML=icon('pause')
      playing=setInterval(()=>{range.value=+range.value+12*speed;seek();if(+range.value===1000)stop()},260)
    }
  }
  source.addEventListener('change',reset,true)
  $('#flowPair').onclick=()=>chooser.open(model)
  root.addEventListener('click',e=>{
    const cmd=e.target.closest('[data-cmd]')?.dataset.cmd
    if(Object.hasOwn(tabSource,cmd)){
      source.value=tabSource[cmd];source.dispatchEvent(new Event('change'))
    }else if(Object.hasOwn(actions,cmd))actions[cmd]()
  })
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()})
  const stat=(n,t)=>'<span><b>'+n+'</b>'+t+'</span>'
  function draw({rows,eligible,actors,sessions,members,agents,names,selected,authorized,pending,notice}){
    if(!authorized)return wipe()
    if(pending){
      wipe()
      $('#flowNotice').textContent=pending.text
      $('#flowListTitle').textContent=pending.reason==='section'?'栏目内容':pending.text
      for(const b of root.querySelectorAll('.f-pane-tabs [data-cmd]')){
        const active=pending.reason!=='section'&&tabSource[b.dataset.cmd]===source.value
        b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active))
      }
      return
    }
    lastRows=eligible
    model=projection(eligible,actors,sessions,members,agents,names)
    const {nodes,events}=model
    const live=events.filter(e=>e.at<=limit)
    const focused=pair.a&&pair.b&&nodes.some(n=>n.id===pair.a)&&nodes.some(n=>n.id===pair.b)?[pair.a,pair.b]:null
    const relevant=new Set(events.flatMap(e=>[e.from,e.to]))
    const narrow=source.value||pair.a||pair.b||windowStart||$('#pnSearch').value||$('#pnToolbar [aria-pressed=true]')?.dataset.scope!=='all'
    const shown=focused||narrow?nodes.filter(n=>relevant.has(n.id)):nodes
    const pairs=pairIndex(nodes,events)
    const count=shown.filter(n=>!n.unbound).length
    const totals=new Map()
    for(const n of shown){const k=peerKind(n);totals.set(k,(totals.get(k)||0)+1)}
    $('#flowTotals').innerHTML=stat(count,'节点')+stat(rows.length,'消息')+stat(live.length,'通信边')+stat(live.filter(e=>e.from==='human-nika').length,'你发的')
    $('#flowLegend').innerHTML=Object.entries(groups).filter(([k])=>totals.has(k)).map(([k,g])=>
      '<span style="--peer:'+g.color+'"><i></i>'+g.label+' '+totals.get(k)+'</span>').join('')+
      '<span class="f-reading">→ 光点表示历史投递方向</span>'
    const button=$('#flowPair')
    button.hidden=false
    const label=pair.a||pair.b?names.get(pair.a||pair.b)||'当前选择':'选择往来'
    button.innerHTML=icon('people')+'<span>'+esc(label)+'</span><small>'+pairs.length+' 组</small>'+icon('down',13)
    $('#exitPair').hidden=!(pair.a||pair.b)
    for(const b of root.querySelectorAll('.f-pane-tabs [data-cmd]')){
      const active=tabSource[b.dataset.cmd]===source.value
      b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active))
    }
    $('#flowListTitle').textContent=(focused?'双方往来':'收发记录')+' · '+rows.length
    $('#flowNotice').hidden=!!live.length || !!shown.length
    $('#flowNotice').textContent=notice||'当前条件下没有可画出的往来'
    const {bins,first,last}=histogram(events)
    const top=Math.max(1,...bins)
    $('#flowBins').innerHTML=bins.map((n,i)=>'<i class="'+(i*1000/bins.length<=+range.value?'past ':'')+(n?'':'zero')+'" style="height:'+ (n?5+22*Math.log1p(n)/Math.log1p(top):2)+'px"></i>').join('')
    $('#flowStamps').innerHTML=first?[0,.25,.5,.75,1].map(x=>'<span>'+fmt(first+x*(last-first))+'</span>').join(''):''
    $('#flowCursor').textContent=Number.isFinite(limit)?fmt(limit):'全部时段'
    root.classList.toggle('f-paired',!!focused)
    graph.set(shown,events,live,pair.a||pair.b||'','',null,focused,selected||'')
  }
  function wipe(){
    reset();windowStart=0;period.value=0;chooser.close();graph.hideTip()
    model={nodes:[],events:[]};lastRows=[]
    graph.set([],[],[],'','',null)
    for(const key of ['flowTotals','flowLegend','flowBins','flowStamps','flowCursor','flowListTitle','flowPair'])$('#'+key).replaceChildren()
    $('#flowPair').hidden=true;$('#flowNotice').hidden=false
    $('#flowNotice').textContent='等待本机本人阅读授权'
  }
  return {draw,clear:wipe,window:()=>windowStart,cutoff:()=>limit,reset,writing}
}
