import {endpointLabel as labelOf,colorOf} from './flow-core.js'

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const fold=value=>value.normalize('NFKC').trim().toLowerCase()
const field=(...values)=>values.find(v=>typeof v==='string'&&v.trim())?.trim()||''
const byId=(a,b)=>a<b?-1:a>b?1:0
const recent=(x,y)=>y.at-x.at||y.total-x.total||byId(x.a,y.a)||byId(x.b,y.b)
const frequent=(x,y)=>y.total-x.total||recent(x,y)
const clock=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})

// An ID must resolve to exactly one endpoint. Neither a display name nor a
// runtime alias can stand in for a missing participant.
function directory(nodes){
  const byAddress=new Map()
  for(const node of nodes){
    const id=node?.id
    if(typeof id!=='string'||!id.trim())continue
    byAddress.set(id,byAddress.has(id)?null:node)
  }
  for(const [id,node] of byAddress)if(!node)byAddress.delete(id)
  return byAddress
}

function aggregate(roster,events){
  const pairs=new Map()
  for(const e of events){
    if(!e||e.simulated||e.type==='broadcast'||e.mode==='broadcast'||e.from===e.to||
      !roster.has(e.from)||!roster.has(e.to))continue
    const out=e.from<e.to,a=out?e.from:e.to,b=out?e.to:e.from
    const key=JSON.stringify([a,b])
    let pair=pairs.get(key)
    if(!pair){
      pair={a,b,letters:0,dialogues:0,total:0,out:0,back:0,lettersOut:0,lettersBack:0,at:0}
      pairs.set(key,pair)
    }
    pair.total++
    pair[out?'out':'back']++
    if(e.source==='desktop')pair.dialogues++
    else{
      pair.letters++
      pair[out?'lettersOut':'lettersBack']++
    }
    if(Number.isFinite(e.at)&&e.at>pair.at&&e.at<=8640000000000000)pair.at=e.at
  }
  return [...pairs.values()].sort(recent)
}

export function pairIndex(nodes,events){
  return aggregate(directory(nodes),events)
}

function profiles(nodes){
  const roster=directory(nodes)
  const names=new Map()
  for(const [id,n] of roster){
    const p=n.persona||{}
    const label=labelOf(n)
    const role=field(p.role,n.unbound?'未绑定会话':n.role)
    const swarm=field(p.swarm,n.unbound?'':n.swarm)
    const terms=[label,n.name,n.alias,n.previousNames,n.runtime,n.runtime?.replace(/\s+/g,''),p.name,role,swarm,n.skills,n.topics,p.skills,p.topics,p.specialty,p.specialties,p.expertise]
      .flat().filter(v=>typeof v==='string').map(fold)
    const color=colorOf(n)
    roster.set(id,{label,role,swarm,via:n.signed?field(n.runtime):'',unbound:!!n.unbound,color:/^#[0-9a-f]{6}$/i.test(color)?color:'#91a9c4',terms})
    const name=fold(label)
    if(!names.has(name))names.set(name,[])
    names.get(name).push(id)
  }
  // The same name may appear more than once. Expose only the shortest
  // distinguishing suffix and still pass the full two IDs to the timeline.
  for(const ids of names.values())if(ids.length>1){
    for(const id of ids){
      let n=6
      while(n<id.length&&ids.some(other=>other!==id&&other.slice(-n)===id.slice(-n)))n++
      const peer=roster.get(id)
      peer.label+=' · '+id.slice(-n)
      peer.terms.push(fold(peer.label))
    }
  }
  return roster
}

function options(peers,field){
  return [...new Set(peers.map(p=>p[field]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'))
    .map(value=>`<option value="${esc(value)}">${esc(value)}</option>`).join('')
}

function peerText(p){
  const info=[p.role,p.swarm,p.via&&!p.label.includes(p.via)?p.via:'',p.unbound?'只读':''].filter(Boolean).join(' · ')
  return `<span class="pc-peer" style="--dot:${p.color}">
    <strong title="${esc(p.label)}">${esc(p.label)}</strong>
    ${info?`<small title="${esc(info)}">${esc(info)}</small>`:''}</span>`
}

function item(pair,i,people){
  const left=people.get(pair.a),right=people.get(pair.b)
  const counts=[pair.letters&&'信封 '+pair.letters+' 次',pair.dialogues&&'对话 '+pair.dialogues+' 条'].filter(Boolean).join(' · ')
  const date=pair.at?clock.format(pair.at):'时间未知'
  return `<li><button class="pc-row" type="button" data-pick="${i}">
    ${peerText(left)}<span class="pc-arrow" aria-hidden="true">⇄</span>${peerText(right)}
    <span class="pc-count"><b>${counts}</b><small>${date}</small></span>
    <span class="pc-directions">${esc(left.label)} 发出 ${pair.out} 次，${esc(right.label)} 发出 ${pair.back} 次。查看双方时间线</span>
    <span class="pc-chevron" aria-hidden="true">›</span>
  </button></li>`
}

export function createChooser({host,anchor,onOpen}){
  const dialog=host.ownerDocument.createElement('dialog')
  dialog.className='pn-correspondents'
  dialog.id='pnCorrespondents'
  dialog.setAttribute('aria-labelledby','pcTitle')
  dialog.setAttribute('aria-describedby','pcHelp')
  anchor.setAttribute('aria-haspopup','dialog')
  anchor.setAttribute('aria-controls',dialog.id)
  anchor.setAttribute('aria-expanded','false')
  host.append(dialog)
  const $=s=>dialog.querySelector(s)
  let data=null,visible=[]
  function update(){
    const {people,events,person}=data
    const kind=$('#pcKind').value,normal=$('#pcNormal').checked
    const role=$('#pcRole').value,swarm=$('#pcSwarm').value
    const words=fold($('#pcQuery').value).split(/\s+/).filter(Boolean)
    const match=p=>(!role||role===p.role)&&(!swarm||swarm===p.swarm)
    const rows=events.filter(e=>(!normal||!e.check&&e.type!=='check')&&
      (kind==='all'||(kind==='desktop')===(e.source==='desktop')))
    visible=aggregate(people,rows).filter(({a,b})=>{
      if(person&&a!==person&&b!==person)return false
      const peers=[people.get(a),people.get(b)]
      return peers.some(match)&&words.every(word=>peers.some(p=>p.terms.some(t=>t.includes(word))))
    })
    if($('#pcSort').value==='frequent')visible.sort(frequent)
    $('#pcCount').textContent=visible.length+' 组往来'
    $('#pcResults').innerHTML=visible.map((pair,i)=>item(pair,i,people)).join('')
    $('#pcResults').scrollTop=0
    $('#pcEmpty').hidden=!!visible.length
  }
  function open({nodes,events,person}){
    const people=profiles(nodes)
    // No event bodies, credentials or raw profiles are held in the modal.
    const records=events.filter(Boolean).map(({from,to,type,mode,at,source,check,simulated})=>
      ({from,to,type,mode,at,source,check,simulated}))
    const id=typeof person==='string'?person:person?.id
    const scope=esc(people.get(id)?.label||'当前节点')
    data={people,events:records,person:id}
    const involved=new Set(aggregate(people,records).flatMap(row=>[row.a,row.b]))
    const peers=[...involved].map(key=>people.get(key))
    dialog.innerHTML=`
      <header><div><h2 id="pcTitle" tabindex="-1" autofocus>往来记录</h2>
        <p id="pcHelp">信封按收发次数统计，本机对话单独计数。点开一组查看双方时间线。</p></div>
        <button type="button" id="pcClose" aria-label="关闭往来记录">×</button></header>
      <div class="pc-controls">
        <input id="pcQuery" type="search" autocomplete="off" aria-label="搜索姓名、专长或运行时" placeholder="搜索姓名、角色或运行时">
        <select id="pcSort" aria-label="排序方式"><option value="recent">最近优先</option><option value="frequent">高频优先</option></select>
        <select id="pcKind" aria-label="记录类型"><option value="all">全部记录</option><option value="letters">仅信封</option><option value="desktop">仅对话</option></select>
        <select id="pcRole" aria-label="按角色筛选"><option value="">全部角色</option>${options(peers,'role')}</select>
        <select id="pcSwarm" aria-label="按蜂群筛选"><option value="">全部蜂群</option>${options(peers,'swarm')}</select>
      </div>
      <div class="pc-summary">
        <span id="pcCount" role="status" aria-atomic="true"></span>
        ${id?`<button type="button" id="pcScope" aria-label="取消仅看 ${scope} 的筛选"><span>仅看 ${scope}</span> ×</button>`:''}
        <label><input id="pcNormal" type="checkbox">排除自检</label>
      </div>
      <ol id="pcResults" aria-label="双方往来"></ol>
      <div id="pcEmpty" hidden>没有符合条件的往来。<button type="button" id="pcReset">清除筛选</button></div>`
    update()
    if(!dialog.open)dialog.showModal()
    dialog.scrollTop=0
    anchor.setAttribute('aria-expanded','true')
    $('#pcTitle').focus({preventScroll:true})
  }
  function close(){
    if(dialog.open)dialog.close()
    if(!data)return
    data=null;visible=[]
    dialog.replaceChildren()
    anchor.setAttribute('aria-expanded','false')
    anchor.focus({preventScroll:true})
  }
  dialog.addEventListener('keydown',event=>{
    event.stopPropagation()
    if(event.key==='Escape'&&!event.isComposing){event.preventDefault();close()}
  })
  dialog.addEventListener('cancel',event=>{event.preventDefault();close()})
  dialog.addEventListener('close',()=>{if(!dialog.open)close()})
  dialog.addEventListener('input',event=>{if(event.target.id==='pcQuery')update()})
  dialog.addEventListener('change',event=>{if(event.target.id!=='pcQuery')update()})
  dialog.addEventListener('click',event=>{
    event.stopPropagation()
    const button=event.target.closest('button')
    if(!button||!data)return
    if(button.id==='pcClose')return close()
    if(button.id==='pcScope'||button.id==='pcReset'){
      if(button.id==='pcReset'){
        for(const select of dialog.querySelectorAll('select'))select.selectedIndex=0
        $('#pcQuery').value='';$('#pcNormal').checked=false
      }
      data.person=null
      $('#pcScope')?.remove()
      update()
      $('#pcQuery').focus()
      return
    }
    const pair=visible[Number(button.dataset.pick)]
    if(pair){
      close()
      onOpen(pair.a,pair.b)
    }
  })
  return {open,close,isOpen:()=>dialog.open}
}
