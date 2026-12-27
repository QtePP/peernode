// Immutable Cordis entry: no project imports or synchronous file access
// during Desktop registration, dispatch, or system prompt assembly.
import {execFile} from 'node:child_process'
import {homedir} from 'node:os'
import {isAbsolute,normalize,parse,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {openSessionBots,sessionBotId} from './peernode-local/session-bots/core.mjs'
import {createDshIdentityPlugin} from './dsh-identity-host.mjs'
import {filesFor} from './dsh-desktop-read.mjs'

const check=(ok,code='DSH_IDENTITY_UNAVAILABLE')=>{if(!ok)throw Error(code)}
const reader=fileURLToPath(new URL('./dsh-desktop-read.mjs',import.meta.url))
const kit=fileURLToPath(new URL('../',import.meta.url))
const readModules=[reader,join(kit,'integration/peernode-local/session-bots/core.mjs'),
  ...['session-bots','bot-context','bot-collaboration','bot-tools','bot-self','role-evidence','role-mailbox',
    'order-wire','store','fs-security'].map(name=>join(kit,'packages/peer-node/lib',name+'.mjs'))]

// No inherited provider or shell environment, no shell, no managed daemon.
// Stop only this read if the current native scope exits or the budget elapses.
export function readSnapshot(request,signal,{run=execFile,budget=2400}={}){
  signal?.throwIfAborted()
  const access=[...readModules,...Object.values(filesFor(request.project))].map(file=>'--allow-fs-read='+file)
  const env={ELECTRON_RUN_AS_NODE:'1',HOME:homedir()}
  return new Promise((resolve,reject)=>{
    let settled=false,child,timer
    const done=()=>{
      if(settled)return false
      settled=true
      clearTimeout(timer)
      signal?.removeEventListener('abort',fail)
      return true
    }
    const fail=()=>{
      if(!done())return
      reject(Error('DSH_IDENTITY_LOOKUP_FAILED'))
      // Resolve the host deadline even when a kernel file open cannot be
      // interrupted immediately. Never await process exit on the UI path.
      try{if(child&&child.exitCode==null)child.kill('SIGKILL')}catch{}
    }
    child=run(process.execPath,['--permission',...access,reader],
      {env,cwd:kit,timeout:budget,killSignal:'SIGKILL',maxBuffer:1024*1024},
      (err,out)=>{
        if(settled)return
        if(err)return fail()
        try{const data=JSON.parse(out);if(done())resolve(data)}catch{fail()}
      })
    if(settled)return
    timer=setTimeout(fail,budget)
    signal?.addEventListener('abort',fail,{once:true})
    child.stdin.on('error',fail)
    child.stdin.end(JSON.stringify(request))
  })
}

// The native header can be committed before the existing enrolment service
// publishes its first address. Wait only before creating the first handle,
// never on registry lookups. The shared deadline covers reads AND delays.
export async function initialSnapshot(request,read,signal,pause=delay){
  const budget=AbortSignal.timeout(2400)
  const scoped=signal?AbortSignal.any([signal,budget]):budget
  let prev
  for(const wait of [0,320,480,600]){
    scoped.throwIfAborted()
    if(wait)await pause(wait,undefined,{signal:scoped})
    const data=await read(request,scoped)
    scoped.throwIfAborted()
    check(data?.sid===sessionBotId({runtime:'dsh',workspace:request.workspace,sessionId:request.sessionId})
      &&Array.isArray(data.members)&&data.serverId,'DSH_INVALID_PROBE')
    check(!prev||prev.serverId===data.serverId,'DSH_RELAY_CHANGED')
    const own=data.members.filter(m=>m.id===request.sessionId)
    check(own.length<=1&&(!own.length||own[0].parent===request.parentSessionId),'DSH_INVALID_PROBE')
    if(own.length)return data
    check(!data.profile,'DSH_INVALID_PROBE')
    prev=data
  }
  return prev
}

export function desktopSource({project,serverDigest,workspace,sessionId,parentSessionId=null},read=readSnapshot,pause=delay){
  const source={runtime:'dsh',workspace,sessionId}
  const core=openSessionBots()
  const record=(id,parent)=>core.record({...source,sessionId:id,event:'created',...(parent?{parentSessionId:parent}:{})})
  let sid
  try{sid=record(sessionId,parentSessionId).sid}catch(error){core.close();throw error}
  let revoked=false,pin=null,sample={...source,bindings:[],projection:'pending'},queue=Promise.resolve()
  const native=new Map()
  const valid=()=>!revoked
  let initialRelay=null
  const refreshOnce=async (signal,stage)=>{
    signal?.throwIfAborted()
    check(valid())
    const request={project,serverDigest,workspace,sessionId,parentSessionId}
    // The startup context is a disposable native preview. It cannot become
    // a signed handle. Only an actual query may wait for first enrollment.
    const preview=stage==='preview'
    const snapshot=pin===null&&!preview?await initialSnapshot(request,read,signal,pause):await read(request,signal)
    signal?.throwIfAborted()
    check(valid()&&snapshot?.sid===sid)
    const {members,profile,serverId,pending}=snapshot
    check(!!serverId&&(!initialRelay||initialRelay===serverId),'DSH_RELAY_CHANGED')
    initialRelay=serverId
    const mine=members.filter(row=>row.id===sessionId)
    check(mine.length<=1&&(!mine.length||mine[0].parent===parentSessionId))
    const address=mine[0]?.address??null
    const identity=JSON.stringify([serverId,address,profile?.role??null,profile?.revision??null])
    // Only a pending preview can be replaced. No tool was created for it.
    // Any address, role or version drift of a real handle is an error.
    if(pin!==null)check(identity===pin,'DSH_BINDING_CHANGED')
    else if(address||!preview){
      if(profile){
        check(address&&profile.role&&Number.isSafeInteger(profile.revision)&&profile.revision>0)
        core.assign(sid,{role:profile.role},core.restore(sid).revision)
      }
      pin=identity
    }
    const incoming=new Map()
    for(const {id,parent,address} of members){
      const key=sessionBotId({...source,sessionId:id})
      check(!incoming.has(key))
      const old=native.get(key)
      if(old){
        check(old.address===address&&old.parentSessionId===parent)
        incoming.set(key,old)
        continue
      }
      const row=key===sid?core.restore(sid):record(id,parent)
      core.observeAddress(key,{serverId,address})
      incoming.set(key,{...source,sessionId:id,sid:key,kind:'agent',source:'session',serverId,address,
        parentSid:row.parentSid,parentSessionId:parent,revision:row.revision,restricted:true})
    }
    // Never retain old members or a stale native edge in a projection.
    for(const key of native.keys())check(incoming.has(key),'DSH_MEMBER_CHANGED')
    for(const [key,row] of incoming)native.set(key,row)
    sample={...source,bindings:address?[native.get(sid)]:[],serverId,roleRevision:profile?.revision??null,
      projection:pending||!address?'pending':'native-snapshot'}
    return true
  }
  return {core,sid,deferPin:true,valid,provisional:()=>pin===null,
    current(){check(valid());return sample},
    refresh({signal,stage}={}){queue=queue.then(()=>refreshOnce(signal,stage));return queue},
    live(){check(valid());return {native,serverId:sample.serverId}},
    dispose(){if(valid()){revoked=true;core.close()}}}
}

export const name='peernode-dsh-identity'
export const inject=['agents','sessions','tools','systemPrompt']
export function apply(ctx,{workspaces,serverDigest}={}){
  check(Array.isArray(workspaces)&&workspaces.length>0&&workspaces.length<=2&&
    workspaces.every(p=>typeof p==='string'&&isAbsolute(p)&&normalize(p)===p&&p!==parse(p).root&&!p.includes('*'))&&
    /^[a-f0-9]{64}$/.test(serverDigest),'INVALID_SELF_CONFIG')
  const allowed=new Set(workspaces),project=workspaces[0]
  const eligible=agent=>!!agent&&allowed.has(agent.session?.header?.cwd)&&agent.session.id===agent.id&&
    ctx.agents.get(agent.id)===agent&&ctx.sessions.get(agent.id)===agent.session
  return createDshIdentityPlugin({
    resolve(agent){
      if(!eligible(agent))return null
      const header=agent.session.header
      return desktopSource({project,serverDigest,workspace:header.cwd,sessionId:agent.id,
        parentSessionId:header.origin==='subagent'?header.parentSession:null})
    },
    available:(tool,agent)=>eligible(agent)&&['peernode_self','peernode_team'].includes(tool),
    allowTeam:eligible,
  }).apply(ctx)
}
