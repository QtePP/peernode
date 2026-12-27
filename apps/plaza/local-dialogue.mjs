// Optional, local-only reader for a user's own conversation. This route never
// goes through handleApi, sendJson (public CORS), the bridge or SSE.
import {isAbsolute} from 'node:path'
import {pathToFileURL} from 'node:url'

const local = ip => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(ip)
const hash = v => typeof v==='string' && /^[a-f0-9]{64}$/.test(v)
export function localRequest(req) {
  const h=req.headers, port=req.socket.localPort
  return req.method==='POST' && req.url==='/api/local-dialogue' &&
    local(req.socket.remoteAddress) && local(req.socket.localAddress) &&
    [`127.0.0.1:${port}`,`localhost:${port}`,`[::1]:${port}`].includes(h.host) &&
    h.origin==='http://'+h.host && h['sec-fetch-site']==='same-origin' &&
    h['sec-fetch-mode']==='same-origin' && h['sec-fetch-dest']==='empty' &&
    h['peernode-view']==='local-dialogue' && h['content-type']==='application/json' &&
    !Object.keys(h).some(k=>/^(forwarded$|x-forwarded-|x-real-ip$|via$|cf-connecting-ip$|x-original-)/i.test(k))
}

function valid(query) {
  if(!query || Array.isArray(query) || typeof query!=='object') return false
  const fields=Object.keys(query).sort().join(',')
  if(query.op==='exchanges')return fields==='op'||fields==='op,version'&&hash(query.version)||
    fields==='op,refresh'&&query.refresh===true
  if(query.op==='exchange-body')return fields==='op,ref,version'&&hash(query.ref)&&hash(query.version)
  if(query.op==='index') return fields==='op' || fields==='op,version' && hash(query.version)
  if(query.op==='recipient') return fields==='address,op,version' && hash(query.version) &&
    typeof query.address==='string' && /^n_[\w-]{43}$/.test(query.address)
  if(query.op==='body') return fields==='op,ref' && hash(query.ref)
  return query.op==='find' && fields==='op,q' && typeof query.q==='string' && query.q.trim() && query.q.length<=120
}

export function dialogueRoute(adapter,guard=null) {
  return async (req,res)=>{
    const finish=(status,value={unavailable:true})=>{
      res.writeHead(status,{
        'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store',
        'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
      })
      res.end(JSON.stringify(value))
    }
    if(!adapter || !isAbsolute(adapter) || !localRequest(req)) return finish(404)
    try {
      const length=Number(req.headers['content-length'])
      if(!Number.isSafeInteger(length)||length<=0||length>1024||req.headers['transfer-encoding'])return finish(400)
      const chunks=[]
      for await(const part of req)chunks.push(part)
      const input=JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if(guard && typeof input?.op==='string' && input.op.startsWith('person-')){
        const {personAction}=await import(new URL('../beta-human/desktop.mjs',pathToFileURL(adapter)).href)
        const {status,data}=await personAction(input,guard)
        return finish(status,data)
      }
      if(!valid(input))return finish(400)
      const protectedView=guard&&['body','exchange-body','find','recipient'].includes(input.op)
      if(protectedView)await guard()
      const {readDialogue}=await import(pathToFileURL(adapter).href)
      const result=await readDialogue(input)
      if(protectedView)await guard()
      if(guard&&input.op==='index'){
        const {desktopLetters}=await import(new URL('../beta-human/desktop.mjs',pathToFileURL(adapter)).href)
        return finish(200,{...result,deviceMail:await desktopLetters(guard)})
      }
      return finish(200,result)
    } catch {return finish(404)}
  }
}

// In an owner-enabled Plaza, older read APIs can contain ordinary envelopes
// with embedded reports. Treat the trusted loopback OS account as the boundary
// for those reads too. An HTTP viewer parameter is never evidence of ownership.
export function privateHistoryPath(pathname,method) {
  if(pathname==='/api/rooms'||pathname==='/api/channels')return false
  return ['GET','HEAD','OPTIONS'].includes(method) &&
    /^\/api\/(?:state|stream|messages|envelopes|channels|rooms|trajectory|feed|referrals|hops|a2a\/(?:info|messages|envelopes|inbox))(?:\/|$)/.test(pathname)
}
export function localHistoryReader(req){
  const h=req.headers,port=req.socket.localPort
  if(!local(req.socket.remoteAddress)||!local(req.socket.localAddress)||
    ![`127.0.0.1:${port}`,`localhost:${port}`,`[::1]:${port}`].includes(h.host)||
    Object.keys(h).some(k=>/^(forwarded$|x-forwarded-|x-real-ip$|via$|cf-connecting-ip$|x-original-)/i.test(k)))return false
  if(h.origin!==undefined && h.origin!=='http://'+h.host)return false
  if(h['sec-fetch-site']!==undefined&&h['sec-fetch-site']!=='same-origin')return false
  if(h['sec-fetch-dest']!==undefined&&h['sec-fetch-dest']!=='empty')return false
  return true
}
