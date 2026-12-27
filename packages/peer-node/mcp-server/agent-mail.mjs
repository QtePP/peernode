// Restricted transport for two enrolled agents. The gateway holds no signer
// and never constructs a relay request. The relay verifies the same JOSE bytes
// again, including the normal nonce, authorization and idempotency checks.
import { request } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync,
} from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { validateSealed, verifyIdentity, verifyRequest } from '../web/identity.js'

const path = '/v1/runtime/agent-mail'
const uuid = id => typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
const address = id => typeof id === 'string' && /^n_[\w-]{43}$/.test(id)
const fits = (obj, fields) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(k => fields.includes(k))
const page = n => n === undefined || (Number.isSafeInteger(n) && n >= 0)
const decode = bytes => new TextDecoder('utf-8', {fatal:true}).decode(bytes)
const max = 96 * 1024

function readBinding(home) {
  const root = join(home, '.peernode', 'pn-vm-bots')
  if (typeof process.getuid !== 'function' || realpathSync(root) !== root) throw Error()
  const owner = (s, mode) => s.uid === process.getuid() && (s.mode & 0o7777) === mode
  for (const dir of [join(root,'..'),root]) {
    const s = lstatSync(dir)
    if (!s.isDirectory() || !owner(s,0o700)) throw Error()
  }
  const file = join(root,'gateway.json')
  const st = lstatSync(file)
  const valid = s => s.isFile() && s.nlink === 1 && owner(s,0o600) && s.size > 0 && s.size <= 8192 &&
    s.dev === st.dev && s.ino === st.ino && s.size === st.size && s.ctimeMs === st.ctimeMs
  if (!valid(st)) throw Error()
  const fd = openSync(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const buf = Buffer.alloc(st.size)
    if (!valid(fstatSync(fd)) || readSync(fd,buf) !== st.size || !valid(fstatSync(fd))) throw Error()
    return JSON.parse(decode(buf))
  } finally { closeSync(fd) }
}

async function binding(home) {
  const cfg = readBinding(home)
  if (!fits(cfg,['schema','enabled','serverId','senders','contacts']) || cfg.enabled !== true ||
      cfg.schema !== 'pn-agent-mail/1' || !uuid(cfg.serverId) ||
      !Array.isArray(cfg.contacts) || cfg.contacts.length !== 4 || !cfg.contacts.every(address) ||
      new Set(cfg.contacts).size !== 4 || !Array.isArray(cfg.senders) || cfg.senders.length !== 2 ||
      cfg.senders[0].id === cfg.senders[1].id ||
      !cfg.senders.every(s => cfg.contacts.includes(s.id))) throw Error()
  await Promise.all(cfg.senders.map(verifyIdentity))
  return cfg
}

async function forward(compact) {
  const upstream = await new Promise((resolve,reject) => {
    const req = request({
      hostname:'127.0.0.1', port:3889, method:'POST', path:'/v1', agent:false,
      headers:{'Content-Type':'application/jose','Content-Length':Buffer.byteLength(compact)},
      signal:AbortSignal.timeout(10_000),
    },resolve)
    req.once('error',reject)
    req.end(compact)
  })
  if (upstream.statusCode !== 200) {
    upstream.resume()
    return { status:upstream.statusCode }
  }
  const parts = []
  let bytes = 0
  for await (const chunk of upstream) {
    bytes += chunk.length
    if (bytes > 16*1024*1024) throw Error()
    parts.push(chunk)
  }
  return { status:200, data:JSON.parse(decode(Buffer.concat(parts))) }
}

function finish(res,status,value) {
  if (!res.destroyed) {
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
    res.end(JSON.stringify(value ?? {error:'agent_mail_unavailable'}))
  }
  return true
}

// Only signed bodies may choose operations. A reply or acknowledgment may
// reference an inbound message already observed through this gateway.
function permitted({body:b,from},cfg,seen) {
  const only = (...keys) => fits(b,['op','session',...keys])
  const other = id => id !== from && cfg.contacts.includes(id)
  if (typeof b.session !== 'string' || !/^[\w.:-]{1,90}$/.test(b.session)) return false
  switch(b.op) {
    case 'join': return only('checkOnly','identity') && b.checkOnly === true &&
      isDeepStrictEqual(b.identity,cfg.senders.find(s=>s.id===from))
    case 'peers': case 'self': return only()
    case 'presence': return only('status') && ['online','offline'].includes(b.status)
    case 'directory': return only('ids') && Array.isArray(b.ids) && b.ids.length > 0 &&
      b.ids.length <= 3 && b.ids.every(other) && new Set(b.ids).size === b.ids.length
    case 'inbox': return only('after','before','limit','includeAcked','channel') &&
      page(b.after) && page(b.before) && (b.channel===undefined || b.channel==='plaza') &&
      (b.includeAcked===undefined || typeof b.includeAcked==='boolean') &&
      (b.limit===undefined || (Number.isSafeInteger(b.limit) && b.limit>=1 && b.limit<=300))
    case 'message': case 'thread': return only('id') && uuid(b.id)
    case 'ack': return only('id') && uuid(b.id) && other(seen(b.id)?.peer)
    case 'orderMail': {
      if (!only('mode','channel','to','parentId','requestId','sealed') ||
          b.mode!=='private' || b.channel!=='plaza' || !Array.isArray(b.to) ||
          b.to.length!==1 || !other(b.to[0]) || typeof b.requestId!=='string') return false
      const kind = /^(?:pn32|bn32)-(order|result)-[a-zA-Z0-9_-]{1,80}$/.exec(b.requestId)?.[1]
      if (kind==='order') { if (b.parentId!=null) return false }
      else if (kind!=='result' || !uuid(b.parentId) || seen(b.parentId)?.root!==true ||
          seen(b.parentId)?.peer!==b.to[0]) return false
      validateSealed(b.sealed,[from,b.to[0]])
      return b.sealed.ciphertext.length<=44000
    }
    default: return false
  }
}

function project(data,{body,from},cfg,remember) {
  const matches = m => {
    if (m?.mode!=='private' || m.channel!=='plaza' || !uuid(m.id) ||
        !Array.isArray(m.to) || m.to.length!==1 || m.from===m.to[0] ||
        !(m.orderRequest || m.orderResponse) || m.receipt || m.bridged || !m.sealed ||
        !cfg.contacts.includes(m.from) || !cfg.contacts.includes(m.to[0])) return false
    if (m.to[0]===from) remember(m)
    return m.from===from || m.to[0]===from
  }
  switch (body.op) {
    case 'peers': case 'directory':
      return {nodes:data.nodes.filter(n=>cfg.contacts.includes(n.id) && n.id!==from)}
    case 'inbox': {
      // Retain an opaque cursor when filtering leaves a page empty. A cursor
      // has no message ID, address, content, or mailbox eligibility.
      const messages=data.messages.filter(m=>m.to?.[0]===from && matches(m))
      if (data.more && messages.at(-1)?.seq!==data.messages.at(-1)?.seq)
        messages.push({seq:data.messages.at(-1).seq})
      return {messages,more:data.more}
    }
    case 'message': case 'thread':
      if (data.message?.id!==body.id || !matches(data.message)) return null
      return body.op==='thread' ? {message:data.message,replies:data.replies.filter(matches)} : {message:data.message}
    case 'orderMail': return data.message?.from===from && matches(data.message) ? data : null
    case 'self': return data.node?.id===from ? {node:data.node,observations:[],now:data.now} : null
    case 'join': return {registered:data.registered===true}
    case 'ack': return data.id===body.id ? {id:data.id,ackedAt:data.ackedAt} : null
    case 'presence': return {online:data.online,at:data.at}
    default: return null
  }
}

// The test seam is an in-process handler, never a destination supplied by a
// client or config. The public entry point always uses the fixed loopback.
export function createAgentMailHandler(submit = forward) {
  const inbound = new Map()
  return async function serveAgentMail(req,res,home=homedir()) {
    if (req.url!==path) return false
    if (req.method!=='POST') return finish(res,405)
    if (req.headers['content-type']!=='application/jose' || req.headers['content-encoding']) return finish(res,415)
    if (Number(req.headers['content-length'])>max) return finish(res,413)
    let cfg
    try { cfg=await binding(home) } catch { return finish(res,404) }
    let compact, signed
    try {
      let size=0
      const parts=[]
      for await (const chunk of req) {
        size+=chunk.length
        if (size>max) return finish(res,413)
        parts.push(chunk)
      }
      compact=decode(Buffer.concat(parts))
      if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(compact)) return finish(res,401)
      signed=await verifyRequest(compact,cfg.serverId,id=>{
        const pin=cfg.senders.find(s=>s.id===id)
        if (!pin) throw Error()
        return pin
      })
    } catch { return finish(res,401) }
    const key = id => [home,cfg.serverId,signed.from,id].join('\0')
    const remember = m => {
      if (inbound.size>=4096) inbound.delete(inbound.keys().next().value)
      inbound.set(key(m.id),{peer:m.from,root:m.orderRequest===true && !m.parentId})
    }
    try {
      if (!permitted(signed,cfg,id=>inbound.get(key(id)))) return finish(res,403)
      if (!isDeepStrictEqual(readBinding(home),cfg)) return finish(res,404)
    } catch { return finish(res,403) }
    try {
      const { status,data } = await submit(compact)
      if (status!==200) return finish(res,[400,401,403,404,409,413,429].includes(status)?status:502)
      if (!isDeepStrictEqual(readBinding(home),cfg)) return finish(res,404)
      const result=project(data,signed,cfg,remember)
      return result ? finish(res,200,result) : finish(res,403)
    } catch { return finish(res,502) }
  }
}

export const serveAgentMail = createAgentMailHandler()
