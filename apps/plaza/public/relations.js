import {botName,legacyRuntime,sourceLabels} from './dialogue.js'
// This projection never fetches data. Only use the current reader's visible rows.
// An address, a display name or a composer selection does not grant access.
export function streamMessage(m, owner, hops = []) {
  if (!owner || owner === '*' || !m?.id || m.redacted || m.encrypted || m.cipher || m.ciphertext ||
      m.seeded || /^(seed|demo|simulate|simulation)$/i.test(m.source)) return false
  // Also reject protected nested reports before summaries and delivery details
  // can refer to the unprojected envelope.
  if (typeof m.text === 'string' && m.text.trimStart().startsWith('{')) {
    let report
    try { report = JSON.parse(m.text) } catch { /* plain text */ }
    if (report?.schema === 'peernode.plaza-mirror/1' &&
        (report.redacted || report.encrypted || report.cipher || report.ciphertext ||
         report.visibility === 'encrypted' && m.visibility !== 'encrypted')) return false
  }
  if (m.visibility === 'public' && !m.decryptedFor && !m.to?.length &&
      !m.mentions?.length && !m.replyTo && !m.parentEnvelopeId &&
      !m.mirror && !/peernode\.plaza-mirror|\[PeerNode 上报\]/i.test(m.text || '')) return true
  if (!['envelope','encrypted','public'].includes(m.visibility)) return false
  if ((m.visibility === 'encrypted' || m.decryptedFor) && m.decryptedFor !== owner) return false
  if (m.senderId === owner || (Array.isArray(m.to) && m.to.includes(owner))) return true
  // Legacy replies can be addressed by an explicit reply hop alone.
  return Boolean(m.replyTo && !m.to?.length && !m.mentions?.length && hops.some(h=>
    h.via === 'reply' && h.messageId === m.id && h.from === m.senderId && h.to === owner))
}

// A later reply can reuse the turn id of a previous question. Only suppress a
// turn in the same direction; acknowledgements do not consume a reply slot.
export function newTurnParts(seen, parts, turnId, direction) {
  if (!turnId || !['roundtrip','human_to_bot','bot_to_human'].includes(direction)) return parts
  return parts.filter(part=>{
    if (!part.body || !part.from || !part.to) return true
    const key = JSON.stringify(['turn',turnId,part.from,part.to])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function matchesPair({from, to}, a, b) {
  if (!a && !b) return true
  if (!from || !to || from === to) return false
  return ((!a || a === from) && (!b || b === to)) ||
         ((!a || a === to) && (!b || b === from))
}

// Never infer a session, host or parent from matching names. Only distinguish
// duplicate labels when both participants occur in this viewer's records.
export function participantNames(rows,agents,sessions,members,actors=new Map()) {
  const directory = new Map()
  for (const a of agents) {
    if (a.id && !legacyRuntime(a.id) && ['human','local','cloud','bot'].includes(a.type)) directory.set(a.id,a.name||a.id)
  }
  for (const item of sessions) {
    if (item.registered === true && item.name && /^n_[\w-]{43}$/.test(item.address) &&
        !directory.has(item.address)) directory.set(item.address,item.name)
  }
  for (const item of members) {
    if (item.status === 'bound' && item.nickname && /^n_[\w-]{43}$/.test(item.address) &&
        !directory.has(item.address)) directory.set(item.address,item.nickname)
  }
  for(const [id,a] of actors) {
    if(a.signed===true && /^n_[\w-]{43}$/.test(id) &&
       (a.registered===true || !directory.has(id)))directory.set(id,botName(a))
  }
  const labels = new Map(), names = new Map()
  for (const {parts} of rows) {
    for (const p of parts) {
      for (const id of [p.from,p.to]) {
        if (!directory.has(id) || names.has(id)) continue
        const name = directory.get(id)
        names.set(id,name)
        labels.set(name,(labels.get(name)||0)+1)
      }
    }
  }
  for (const [id,name] of names) {
    if (labels.get(name)>1) names.set(id,name+' ('+id+')')
  }
  return names
}

// Keep the owner-only registry out of the legacy Plaza participants and
// delivery APIs. The topology pages pin only endpoints chosen by the viewer.
export function rosterPage(agents,bots,{owner,focus=[],query='',page=0,size=12}={}){
  const items=new Map()
  const terms=query.normalize('NFKC').toLowerCase().trim().split(/\s+/)
  const matches=fields=>terms.every(term=>fields.join(' ').normalize('NFKC').toLowerCase().includes(term))
  for(const bot of bots.values()){
    if(!matches([bot.address,bot.name,bot.task,sourceLabels[bot.runtime],...(bot.previousNames||[])]))continue
    items.set(bot.address,{id:bot.address,name:botName(bot),type:'bot',runtime:bot.runtime,role:bot.task})
  }
  for(const a of agents){
    if(!a.id || legacyRuntime(a.id) || bots.has(a.id) || !['human','cloud','local','bot'].includes(a.type))continue
    if(matches([a.id,a.name,a.role,a.manifest?.runtime]))items.set(a.id,a)
  }
  const fixed=[...new Set(focus)].filter(id=>items.has(id)).slice(0,Math.max(0,size-1))
  const rest=[...new Set([owner,...agents.filter(a=>a.type==='human').map(a=>a.id),...items.keys()])]
    .filter(id=>items.has(id) && !fixed.includes(id))
  const limit=size-fixed.length
  const pages=Math.max(1,Math.ceil(rest.length/limit))
  const current=Math.max(0,Math.min(page,pages-1))
  const ids=[...fixed,...rest.slice(current*limit,(current+1)*limit)]
  return {items,ids,page:current,pages}
}

// Count an envelope once per pair. A roundtrip can have two directions.
// A message to B and C from A does not establish a B–C relationship.
export function relationships(rows, names, a = '', b = '') {
  const edges = new Map(), counts = new Map()
  for (const row of rows) {
    const parties = new Set(), seen = new Set()
    for (const part of row.parts) {
      const {from, to} = part
      if (legacyRuntime(from) || legacyRuntime(to) ||
          !names.has(from) || !names.has(to) || from === to || !matchesPair(part,a,b)) continue
      const [left, right] = from < to ? [from,to] : [to,from]
      const key = JSON.stringify([left,right])
      if (!edges.has(key)) edges.set(key, {left,right,count:0,forward:0,backward:0})
      const edge = edges.get(key)
      if (!seen.has(key)) edge.count++
      const dir = from === left ? 'forward' : 'backward'
      if (!seen.has(key + dir)) edge[dir]++
      seen.add(key)
      seen.add(key + dir)
      parties.add(from)
      parties.add(to)
    }
    for (const id of parties) counts.set(id,(counts.get(id) || 0) + 1)
  }
  return {counts, edges: [...edges.values()].sort((x,y)=>y.count-x.count)}
}

export function pairPicker(root, change) {
  const [first,second] = root.querySelectorAll('#pnFirst,#pnSecond')
  const clear = root.querySelector('button')
  let a = '', b = '', graph
  function set(left = '', right = '') {
    a = left
    b = right
  }
  function choose(left, right) {
    set(left, right)
    change()
  }
  function partners(id) {
    const choices = new Map()
    for (const edge of graph.edges) {
      if (edge.left === id) choices.set(edge.right,edge.count)
      if (edge.right === id) choices.set(edge.left,edge.count)
    }
    return choices
  }
  first.onchange = () => {
    const id = first.value
    choose(id, !id || partners(id).has(b) ? b : '')
  }
  second.onchange = () => choose(a,second.value)
  clear.onclick = () => { choose(); first.focus() }
  function update(data, names) {
    graph = data
    if (!data.counts.has(a)) a = ''
    const options = a ? partners(a) : data.counts
    if (!options.has(b)) b = ''
    function fill(select, counts, selected, label) {
      const items = [...counts].sort((x,y)=>y[1]-x[1] || names.get(x[0]).localeCompare(names.get(y[0]),'zh'))
      const choices = [['',label], ...items.map(([id,n])=>[id,names.get(id)+' · '+n])]
      // Avoid closing a native picker on an unrelated SSE update.
      if (select.length !== choices.length || choices.some(([id,name],i)=>
          select.options[i].value !== id || select.options[i].textContent !== name)) {
        select.replaceChildren(...choices.map(([id,name])=>new Option(name,id)))
      }
      select.value = selected
      select.disabled = !counts.size
      select.title = names.get(selected) || label
    }
    fill(first,data.counts,a,'对话一方')
    fill(second,options,b,a?'所有往来对象':'另一方')
    clear.disabled = !a && !b
  }
  return { update, choose, set, get a(){return a}, get b(){return b} }
}

// Keep shared endpoints in a single column and group their neighbours. Each
// identity occurs once per page, even for cycles and shared recipients.
export function columns(edges) {
  const weight = new Map()
  for (const {left,right} of edges) {
    for (const id of [left,right]) weight.set(id,(weight.get(id)||0)+1)
  }
  const hubs = []
  let pending = edges
  while (pending.length) {
    const degree = id => pending.filter(e=>e.left===id || e.right===id).length
    const [hub] = [...weight.keys()].sort((a,b)=>degree(b)-degree(a)||weight.get(b)-weight.get(a))
    hubs.push(hub)
    pending = pending.filter(e=>e.left!==hub && e.right!==hub)
  }
  const leaves = [...weight.keys()].filter(id=>!hubs.includes(id))
  // Shared neighbours go between the hubs they connect, reducing crossings.
  const group = id => {
    const indices = hubs.flatMap((h,i)=>edges.some(e=>matchesPair({from:e.left,to:e.right},h,id))?[i]:[])
    return indices.reduce((sum,n)=>sum+n,0)/indices.length
  }
  leaves.sort((x,y)=>group(x)-group(y))
  return [hubs,leaves]
}

const svg = (parent,tag,attrs,text) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg',tag)
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,v)
  if (text !== undefined) el.textContent = text
  parent.append(el)
  return el
}
function label(parent,x,y,name,limit,cls,anchor='middle') {
  const el = svg(parent,'text',{x,y,class:cls,'text-anchor':anchor},name)
  if (el.getComputedTextLength() > limit) {
    const chars = Array.from(name)
    while (chars.length>1 && el.getComputedTextLength()>limit) {
      chars.pop()
      el.textContent = chars.join('')+'…'
    }
    svg(el,'title',{},name)
  }
}

export function relationshipMap(root, select) {
  const canvas = root.querySelector('svg'), summary = root.querySelector('strong')
  const hint = root.querySelector('.pn-map-hint')
  const [back,next] = root.querySelectorAll('header span button')
  const pageLabel = root.querySelector('output')
  let offset = 0, data, names, people, focus, first, signature = ''
  back.onclick = () => { offset--; draw() }
  next.onclick = () => { offset++; draw() }
  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!data || !w || !h || root.hidden) return
    const size = Math.max(4,Math.min(10,Math.floor((h-12)/39)))
    const pages = Math.ceil(data.edges.length/size)
    offset = Math.max(0,Math.min(offset,pages-1))
    const edges = data.edges.slice(offset*size,(offset+1)*size)
    pageLabel.parentElement.hidden = pages < 2
    pageLabel.textContent = (offset+1)+' / '+pages
    back.disabled = !offset
    next.disabled = offset >= pages-1
    summary.textContent = data.counts.size+' 个节点 · '+data.edges.length+' 组往来'
    const help = edges.length ? '点节点或连线筛选对话' : '请更换筛选条件'
    const focused = document.activeElement?.closest?.('#pnMap g[role="button"]')
    const restore = focused?.getAttribute('aria-label')
    canvas.replaceChildren()
    canvas.setAttribute('viewBox','0 0 '+w+' '+h)
    hint.textContent = help
    if (!edges.length) {
      label(canvas,w/2,h/2,'暂无可见的节点往来',w-24,'map-empty')
      return
    }
    const defs = svg(canvas,'defs',{})
    for (const [id,color] of [['two','#426e5d'],['one','#78817f']]) {
      const marker = svg(defs,'marker',{id:'pn-'+id,viewBox:'0 0 8 8',refX:7,refY:4,
        markerWidth:8,markerHeight:8,markerUnits:'userSpaceOnUse',orient:'auto-start-reverse'})
      svg(marker,'path',{d:'M1 1L7 4L1 7',stroke:color,'stroke-width':1.3,fill:'none'})
    }
    function control(cls,description,action) {
      const g = svg(canvas,'g',{class:cls,role:'button',tabindex:0,'aria-label':description})
      svg(g,'title',{},description)
      g.onmouseenter = g.onfocus = () => {hint.textContent = description}
      g.onmouseleave = g.onblur = () => {hint.textContent = help}
      g.onclick = action
      g.onkeydown = event => {
        if (event.key==='Enter' || event.key===' ') {event.preventDefault();action()}
      }
      if (restore===description) g.focus({preventScroll:true})
      return g
    }
    let [left,right] = columns(edges)
    const positions = new Map()
    const single = edges.length===1
    if (single && first===right[0]) [left,right]=[right,left]
    for (const group of [left,right]) {
      const hub = group===left
      const step = Math.min(126,(h-22)/group.length)
      group.forEach((id,i)=>{
        const x = single ? w*(hub ? .22 : .78) : w*(hub ? .215 : .57)
        const y = h/2 + (i-(group.length-1)/2)*step
        positions.set(id,{x,y,hub})
      })
    }
    const selected = id=>focus.has(id)
    for (const e of edges) {
      const p = positions.get(e.left), q = positions.get(e.right)
      const reverse = p.x>q.x
      const [a,b] = reverse ? [e.right,e.left] : [e.left,e.right]
      const [s,t] = reverse ? [q,p] : [p,q]
      const [out,inc] = reverse ? [e.backward,e.forward] : [e.forward,e.backward]
      const both = out && inc
      const description = names.get(a)+(both?' ↔ ':out?' → ':' ← ')+names.get(b)+' · '+e.count+' 条'
      const g = control('map-link'+(selected(a)&&selected(b)?' is-focus':''),description,()=>select(a,b))
      const arrow = both ? 'url(#pn-two)' : 'url(#pn-one)'
      function line(d,forward,backward) {
        const attrs = {d,class:'map-line '+(both?'both':'one')}
        if (forward) attrs['marker-end'] = arrow
        if (backward) attrs['marker-start'] = arrow
        svg(g,'path',attrs)
        svg(g,'path',{d,class:'map-hit'})
      }
      if (single) {
        const mid = w/2, rise = Math.min(h*.31,w*.20)
        if (out) {
          line('M'+(s.x+13)+' '+(s.y-10)+' Q'+mid+' '+(s.y-rise*2)+' '+(t.x-13)+' '+(t.y-10),true,false)
          label(g,mid,s.y-rise-16,out+' 条 →',w*.5,'map-count')
        }
        if (inc) {
          line('M'+(s.x+13)+' '+(s.y+10)+' Q'+mid+' '+(s.y+rise*2)+' '+(t.x-13)+' '+(t.y+10),false,true)
          label(g,mid,s.y+rise+22,'← '+inc+' 条',w*.5,'map-count')
        }
      } else if (s.x===t.x) {
        const bend = s.hub ? -1 : 1
        const x = s.x + bend*14, cx = s.x + bend*Math.min(w*.18,65)
        line('M'+x+' '+s.y+' C'+cx+' '+s.y+' '+cx+' '+t.y+' '+x+' '+t.y,out,inc)
      } else {
        const mid = (s.x+t.x)/2
        line('M'+(s.x+15)+' '+s.y+' C'+mid+' '+s.y+' '+mid+' '+t.y+' '+(t.x-12)+' '+t.y,out,inc)
      }
    }
    for (const [id,{x,y,hub}] of positions) {
      const name = names.get(id), count = data.counts.get(id)
      const g = control('map-node'+(people.has(id)?' person':'')+(selected(id)?' is-focus':''),name+' · '+count+' 条',()=>select(id))
      g.setAttribute('data-party',id)
      const large = hub || single
      const radius = large ? 11 : 7
      svg(g,'circle',{cx:x,cy:y,r:radius+5,class:'map-glow'})
      svg(g,'circle',{cx:x,cy:y,r:radius,class:'map-outer'})
      svg(g,'circle',{cx:x,cy:y,r:large?5.5:3.2,class:'map-inner'})
      if (large) {
        label(g,x,y+29,name,w*.395,'map-name main')
        if (!single && h/left.length>92) label(g,x,y+46,count+' 条',w*.36,'map-total')
      } else {
        label(g,x+15,y+5,name,w-x-60,'map-name','start')
        label(g,w-13,y+4,count,38,'map-total','end')
      }
    }
  }
  const resize = new ResizeObserver(draw)
  resize.observe(canvas)
  return {
    clear() {
      data = names = people = focus = undefined
      offset = 0; signature = ''
      canvas.replaceChildren()
      summary.textContent = hint.textContent = pageLabel.textContent = ''
    },
    render(graph,directory,humanIds,highlight,primary) {
      const key = JSON.stringify(graph.edges.map(e=>[e.left,e.right]))
      if (key!==signature) offset = 0
      signature = key
      data = graph; names = directory; people = humanIds; focus = highlight; first = primary
      draw()
    }
  }
}

// Shared by the Mac workspace and the two read-only mobile views.
export const { observations } = (() => {
// Project only the state already delivered to this viewer. The original message is
// retained for navigation. Render parts[].body, never message.text or message.summary.
const SCHEMA = "peernode.plaza-mirror/1";
const HEADER = /^\[PeerNode 上报\]\s*(.+?)\s+(↔|→)\s+(.+?)\s+·\s+(.+?)\s+·\s+(roundtrip|human_to_bot|bot_to_human)$/;
const FOOTER = /^(?:observer=(\S+?)\([^)]*\)\s+)?turnId=(.+?)\s+receiptId=(\S+)$/;
const str = value => typeof value === "string" ? value.trim() : "";
const field = value => /[\r\n{}\[\]]/.test(str(value)) ? "" : str(value);
const ids = value => [...new Set((Array.isArray(value) ? value : [value]).map(field).filter(Boolean))];

function readable(value) {
  const s = str(value);
  if (!s || /^\s*(?:\{|\[\s*[{"\[]|`{3}json\b|\[PeerNode 上报\]|(?:observer|turnId|receiptId)=)/im.test(s) ||
      /"(?:schema|cipher|ciphertext|mirrorId|observerPeerId)"\s*:/.test(s)) return "";
  if (s.startsWith('"') && /peernode\.|\\"(?:cipher|schema)\\"/.test(s)) return "";
  if (s.startsWith("[")) {
    try { if (Array.isArray(JSON.parse(s))) return ""; } catch { /* ordinary bracketed prose */ }
  }
  return s;
}

function visible(m, viewer) {
  if (m.redacted || m.cipher || m.ciphertext || m.encrypted) return false;
  if (m.visibility !== "encrypted" && !m.decryptedFor) return !m.visibility || ["public", "envelope"].includes(m.visibility);
  return Boolean(viewer && viewer !== "*" && m.decryptedFor === viewer &&
    [m.senderId, ...ids(m.to), ...ids(m.mentions)].includes(viewer));
}

function directory(agents) {
  const byId = new Map(), aliases = new Map();
  for (const a of agents) {
    if (!field(a?.id)) continue;
    byId.set(a.id, a);
    for (const key of ids([a.slug, a.peerId])) {
      aliases.set(key, aliases.has(key) && aliases.get(key) !== a.id ? null : a.id);
    }
  }
  const resolve = key => byId.has(key) ? key : aliases.get(key) || null;
  const human = id => {
    const a = byId.get(id);
    return a?.type === "human" || (!a?.type && (a?.runtime === "earth" || /^human-/.test(id)));
  };
  const kind = (from, targets) => {
    if (!from || !targets.length) return "other";
    if (human(from) || targets.some(human)) return "human";
    return byId.has(from) && targets.some(id => byId.has(id)) ? "a2a" : "other";
  };
  return { byId, resolve, human, kind };
}

function mirrorEvent(text) {
  let event = null;
  if (text.startsWith("{")) {
    try {
      event = JSON.parse(text);
      if (event?.schema !== SCHEMA) return null;
    } catch { return null; }
  }
  // The MCP writer emits the plain report instead of the JSON wrapper for
  // recipient-decrypted turns. Require both delimiters before interpreting it.
  const body = event ? str(event.text) || str(event.summary) : text;
  const lines = body.split(/\r?\n/);
  const head = HEADER.exec(lines[0]), tail = FOOTER.exec(lines.at(-1));
  if (!event && !(head && tail)) return null;
  if (head) lines.shift();
  if (tail) lines.pop();
  return { ...event, lines, head, reportDirection: field(event?.reportDirection) || head?.[5],
    channel: field(event?.channel) || head?.[4], observerSlug: field(event?.observerSlug) || (head && tail?.[1]),
    turnId: field(event?.turnId) || (head && tail?.[2]), receiptId: field(event?.receiptId) || (head && tail?.[3]) };
}

function speakers(event, from, target, dir) {
  const sender = dir.resolve(event.sender) || field(event.sender) || from;
  const receiver = dir.resolve(event.target) || field(event.target) || target;
  const direction = field(event.reportDirection) || field(event.direction);
  const observerRef = field(event.observerSlug);
  const knownObserver = dir.resolve(observerRef) || dir.resolve(event.observerPeerId);
  const human = [dir.resolve(event.humanSlug), sender, receiver].find(dir.human);
  // On a roundtrip the *envelope* can travel bot → human in either case.
  // For Bot ↔ Bot reports preserve the two parties' original order.
  let first = sender, second = receiver;
  if (human) {
    first = human;
    const bot = id => id && id !== human && !dir.human(id);
    const outside = observerRef && event.botSlug && observerRef !== event.botSlug ? knownObserver : null;
    second = [dir.resolve(event.botSlug)].find(bot) ||
      [sender, receiver].find(id => bot(id) && id !== outside) || null;
  } else if (direction === "bot_to_human" || (event.humanSlug && event.target === event.humanSlug)) {
    [first, second] = [receiver, sender];
  }
  const observer = knownObserver ||
    (observerRef && observerRef === event.botSlug && human ? second :
      observerRef && observerRef === event.humanSlug ? first : null);
  return { first, second, sender, receiver, direction, observer };
}

function reportContent(event, pair, dir) {
  const { lines, head } = event;
  const labels = head ? [[head[1]], [head[3]]] : [
    [pair.first, dir.byId.get(pair.first)?.name, event.humanSlug, "人类", "用户", "User", "Human"],
    [pair.second, dir.byId.get(pair.second)?.name, event.botSlug, "助手", "Bot", "Assistant"],
  ];
  const chunks = [[], []], unlabelled = [];
  let side = -1;
  for (const line of lines) {
    if (/^(?:摘要[：:]|observer=|turnId=|receiptId=)/.test(line)) break;
    const match = /^(.+?)[：:]\s*(.*)$/.exec(line);
    const label = match?.[1].trim();
    const a = label && labels[0].includes(label), b = label && labels[1].includes(label);
    if (a !== b) {
      side = a ? 0 : 1;
      chunks[side].push(match[2]);
    } else {
      (side < 0 ? unlabelled : chunks[side]).push(line);
    }
  }
  return [readable(event.userMessage || chunks[0].join("\n")),
    readable(event.botReply || chunks[1].join("\n")), readable(unlabelled.join("\n"))];
}

function mirrorParts(event, pair, dir) {
  const { first, second, sender, receiver, direction } = pair;
  const [question, reply, plain] = reportContent(event, pair, dir);
  if (direction === "roundtrip") {
    const parts = [];
    if (question) parts.push({ from: first, to: second, body: question });
    if (reply) parts.push({ from: second, to: first, body: reply });
    return parts.length ? parts : [{ from: null, to: null, body: plain }];
  }
  if (direction === "human_to_bot") return [{ from: first, to: second, body: question || plain }];
  if (direction === "bot_to_human") return [{ from: second, to: first, body: reply || plain || readable(event.userMessage) }];
  return [{ from: sender, to: receiver, body: plain || question || reply }];
}

function observations(S) {
  const dir = directory(S?.agents || []), seen = new Set(), result = [];
  const replyTargets = new Map();
  for (const hop of S?.hops || []) {
    if (hop?.via === "reply" && field(hop.to)) replyTargets.set(hop.messageId, hop.to);
  }
  for (const message of S?.messages || []) {
    const id = message?.id;
    if (!id || seen.has("id:" + id)) continue;
    seen.add("id:" + id);
    const from = field(message.senderId) || field(message.from) || null;
    let targets = ids(message.to);
    if (!targets.length) targets = ids(message.mentions);
    if (!targets.length) targets = ids(replyTargets.get(id));
    const text = visible(message, S.as) ? str(message.text) : "";
    const event = mirrorEvent(text);
    const hidden = event && (event.redacted || event.cipher || event.ciphertext || event.encrypted ||
      event.visibility === "encrypted" && message.visibility !== "encrypted");
    const report = hidden ? null : event;
    const pair = report && speakers(report, from, targets[0] || null, dir);
    const turnId = field(report?.turnId), receiptId = field(report?.receiptId);
    // A request, a reply and a receipt may share an originalMessageId. Retried
    // deliveries of each are the same observation, independent of their Plaza ID.
    const keys = [];
    if (report) {
      if (field(report.mirrorId)) keys.push("mirror:" + report.mirrorId);
      if (receiptId) keys.push("receipt:" + receiptId);
      const original = field(report.originalMessageId) || field(report.relayMessageId);
      if (original && !(receiptId && pair.direction === "receipt")) {
        keys.push(JSON.stringify(["source", original, pair.sender, pair.receiver, pair.direction]));
      }
    } else if (message.bridge3889?.direction === "in" && field(message.bridge3889.remoteId)) {
      keys.push("import:" + message.bridge3889.remoteId);
    }
    if (keys.some(key => seen.has(key))) continue;
    for (const key of keys) seen.add(key);
    let parts = report ? mirrorParts(report, pair, dir) :
      (targets.length ? targets : [null]).map((to, i) => ({ from, to, body: i || hidden ? "" : readable(text) }));
    if (report) parts = newTurnParts(seen,parts,turnId,pair.direction);
    if (!parts.length) continue;
    result.push({
      id, message, kind: pair ? dir.kind(pair.first, pair.second ? [pair.second] : []) : dir.kind(from, targets),
      mirror: Boolean(event), parts, observer: pair?.observer || null,
      issueId: field(report?.issueId), channel: field(report?.channel), turnId, receiptId,
      reported: Boolean(report && (report.reportDirection || report.status === "reported")),
    });
  }
  return result;
}

return { observations };
})();
