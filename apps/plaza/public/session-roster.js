// The owner-only index supplies verified addresses and public role labels.
// Keep this directory separate from agents, recipients and message state.
const runtimes = { codex: 'Codex', grok: 'Grok Bot', dsh: 'DSH', freehand: 'Freehand' }
const states = {
  created: '已创建', active: '有活动', idle: '空闲',
  closed: '已关闭', observed: '已观察', paused: '已暂停', unknown: '状态未知',
}
const sign = value => String(value ?? '').normalize('NFKC').toLowerCase().trim()
const label = value => typeof value === 'string' && value.length <= 96 &&
  !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value) ? value.trim() : ''

function entries(sessions) {
  const result = new Map()
  for (const item of Array.isArray(sessions) ? sessions : []) {
    if (!item) continue
    const { address, runtime, registered } = item
    const state = item.signed && !Object.hasOwn(states,item.state) ? 'unknown' : item.state
    const name = label(item.name), role = label(item.task)
    if (!name || typeof address !== 'string' || !/^n_[\w-]{43}$/.test(address) ||
        typeof runtime !== 'string' || !Object.hasOwn(runtimes, runtime) ||
        typeof state !== 'string' || !Object.hasOwn(states, state) ||
        typeof registered !== 'boolean' || result.has(address)) continue
    const stateLabel = item.owner?'当前会话':item.archived?'已归档':item.historical?'历史会话':''
    const subtitle = [runtimes[runtime], stateLabel, role !== name && role].filter(Boolean).join(' · ')
    const status = (registered ? '已登记' : '仅本机地址') + ' · 最近记录「' + states[state] + '」'
    const previous = Array.isArray(item.previousNames) ? item.previousNames.map(label) : []
    const search = sign([runtimes[runtime], name, role, address, ...previous].join(' '))
    result.set(address, { name, subtitle, status, search, bot: item.signed===true && registered })
  }
  return result
}

export function createSessionRoster() {
  // A full archive may contain thousands of signed addresses. Keep only one
  // page mounted, while searching and counting the entire authorized index.
  const size=80, rows=new Map()
  let group, count, pager, output, back, next, directory=new Map()
  let query='', beforeSearch=false, page=0

  function add(parent, tag, text='') {
    const node=parent.ownerDocument.createElement(tag)
    node.textContent=text
    parent.append(node)
    return node
  }
  function draw(list) {
    for (const [address, row] of rows) {
      if (list.has(address)) continue
      row.element.remove()
      rows.delete(address)
    }
    for (const [address,data] of list) {
      let row=rows.get(address)
      if(!row) {
        const element=add(group,'details'), summary=add(element,'summary')
        row={element,name:add(summary,'b'),subtitle:add(summary,'span'),status:add(element,'div')}
        add(element,'code',address)
        rows.set(address,row)
      }
      if(data.bot && !row.card){
        row.card=add(row.element,'button','查看 Bot 名片')
        row.card.type='button'
        row.card.className='pn-bot-open'
        row.card.dataset.bot=address
      }else if(!data.bot && row.card){
        row.card.remove()
        row.card=null
      }
      row.name.textContent=data.name
      row.subtitle.textContent=data.subtitle
      row.status.textContent=data.status
      group.append(row.element)
    }
  }

  function filter(value) {
    const raw=String(value??'').trim()
    const exact=/^n_[\w-]{43}$/.test(raw)
    const text=exact?raw:sign(raw)
    if(!group){query=text;return}
    if(!query && text)beforeSearch=group.open
    if(text!==query)page=0
    const terms=text.split(/\s+/)
    const matches=(entry,id)=>exact?id===raw:terms.every(term=>entry.search.includes(term))
    const hits=[...directory].filter(([id,entry])=>matches(entry,id))
    const pages=Math.max(1,Math.ceil(hits.length/size))
    page=Math.max(0,Math.min(page,pages-1))
    if(pages>1 && !pager){
      pager=add(group,'nav')
      pager.className='pn-contacts-pages'
      pager.setAttribute('aria-label','名册翻页')
      back=add(pager,'button','上一页')
      output=add(pager,'output')
      next=add(pager,'button','下一页')
      back.type=next.type='button'
      back.onclick=()=>{page--;filter(query)}
      next.onclick=()=>{page++;filter(query)}
    }
    if(pager){
      pager.hidden=pages<=1
      output.textContent=(page+1)+' / '+pages
      back.disabled=!page
      next.disabled=page===pages-1
    }
    draw(directory.size<=size?directory:new Map(hits.slice(page*size,(page+1)*size)))
    for(const [id,row] of rows)row.element.hidden=!matches(directory.get(id),id)
    if(text && hits.length && (text!==query || group.hidden))group.open=true
    if(!text && query)group.open=beforeSearch
    group.hidden=!hits.length
    count.textContent=text?hits.length+' / '+directory.size:String(directory.size)
    query=text
  }

  function render(panel, sessions, value=query) {
    directory=entries(sessions)
    if(!directory.size){
      group?.remove()
      group=count=pager=output=back=next=undefined
      rows.clear();beforeSearch=false;query='';page=0
      return
    }
    if(!group){
      group=panel.ownerDocument.createElement('details')
      group.id='pnSessions'
      count=add(add(group,'summary','Bot 与会话 '),'span')
      query=''
    }
    const team=panel.querySelector('#pnTeam')
    if(team)team.after(group)
    else panel.prepend(group)
    filter(value)
  }
  return {render,filter}
}
