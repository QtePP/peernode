import { Worker } from 'node:worker_threads'
import { isAbsolute, dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { localHistoryReader } from './local-dialogue.mjs'

const exact=(value,list)=>!!value&&Object.getPrototypeOf(value)===Object.prototype&&
  Object.keys(value).length===list.length&&list.every(k=>Object.hasOwn(value,k))
const id=v=>typeof v==='string'&&/^n_[\w-]{43}$/.test(v)
const truth=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
function valid(v){
  if(!v||!id(v.owner))return false
  if(v.op==='dispatch')return exact(v,['op','owner','ref','recipient','job','taskRevision'])&&
    v.ref==='paymentgo:PG-253'&&typeof v.job==='string'&&/^PN-ENG-[a-f0-9]{16}$/.test(v.job)&&
    typeof v.recipient==='string'&&/^[a-f0-9]{12}$/.test(v.recipient)&&
    typeof v.taskRevision==='string'&&/^[1-9]\d{0,12}$/.test(v.taskRevision)
  if(v.op==='snapshot')return exact(v,['op','owner'])
  if(typeof v.ref!=='string'||!/^(project|paymentgo):[A-Za-z0-9_-]{1,40}$/.test(v.ref)||
     !Number.isSafeInteger(v.seq)||v.seq<1)return false
  if(v.op==='prepare')return exact(v,['op','owner','seq','ref','taskRevision'])&&
    typeof v.taskRevision==='string'&&/^(?:[a-f0-9]{16}|[1-9]\d{0,12})$/.test(v.taskRevision)
  return ['attach','detach'].includes(v.op)&&truth(v.revision)&&exact(v,['op','owner','seq','ref','revision'])
}
export function canMirror(req) {
  return req.method==='POST'&&localHistoryReader(req)&&!req.headers.origin&&!req.headers['sec-fetch-site']
}
export function localIndex(state){
  const hops=new Map()
  for(const h of state.hops||[]){
    if(!hops.has(h.messageId))hops.set(h.messageId,[])
    hops.get(h.messageId).push(h)
  }
  return state.messages.filter(m=>state.relayObservations?.[m.id]||m.bridge3889||m.id==='msg_my4pbpxi74b011').map(m=>{
    const hs=hops.get(m.id)||[]
    return {id:m.id,seq:m.seq,at:m.createdAt,tag:state.relayObservations?.[m.id]||null,
      acked:hs.length?hs.every(h=>h.acked===true):null,queued:hs.length?hs.some(h=>h.status==='queued_for_poll'&&!h.acked):null}
  })
}
function workerCall({adapter,...payload}){
  const base=resolve(dirname(adapter),'../unified/entry.mjs')
  return new Promise((accept,reject)=>{
    const worker=new Worker(pathToFileURL(base),{workerData:{...payload,adapter},execArgv:[],env:{HOME:process.env.HOME}})
    const timer=setTimeout(()=>{reject(Error('timeout'));void worker.terminate()},11000)
    worker.once('message',r=>{clearTimeout(timer);r?.ok?accept(r.data):reject(Error(r?.conflict?'conflict':'unavailable'))})
    worker.once('error',()=>{clearTimeout(timer);reject(Error('unavailable'))})
    worker.once('exit',()=>{clearTimeout(timer);reject(Error('unavailable'))})
  })
}
export function createCoordination({adapter,readState,run=workerCall,guard=null}) {
  const enabled=adapter&&isAbsolute(adapter)&&adapter.endsWith('/session/plaza-reader.mjs')
  const pending={mirror:0,view:0}
  async function call(data){
    const kind=data.mirror?'mirror':'view'
    if(!enabled||pending[kind]>=3)throw Error('unavailable')
    pending[kind]++
    try{return await run({adapter,...data})}finally{pending[kind]--}
  }
  async function route(req,res){
    const respond=(status,body={unavailable:true})=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store',
        'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"})
      res.end(JSON.stringify(body))
    }
    const h=req.headers
    if(!enabled||req.method!=='POST'||req.url!=='/api/local-workspace'||!localHistoryReader(req)||
      h.origin!=='http://'+h.host||h['sec-fetch-mode']!=='same-origin'||h['sec-fetch-site']!=='same-origin'||
      h['sec-fetch-dest']!=='empty'||h['peernode-view']!=='workspace'||h['content-type']!=='application/json')return respond(404)
    const len=Number(h['content-length'])
    if(!Number.isSafeInteger(len)||len<=0||len>1024||h['transfer-encoding'])return respond(400)
    let input
    try{
      const chunks=[]
      for await(const part of req)chunks.push(part)
      const raw=Buffer.concat(chunks)
      if(raw.length!==len||!valid(input=JSON.parse(raw.toString('utf8'))))return respond(400)
    }catch{return respond(400)}
    try{
      if(guard)await guard()
      const data=await call({input,local:localIndex(readState())})
      if(guard)await guard()
      return respond(200,data)
    }
    catch(e){return respond(e.message==='conflict'?409:503)}
  }
  route.enabled=!!enabled
  route.mirror=body=>call({mirror:body})
  return route
}
