// One-shot local writer. Only launched by the native DSH host for a scoped
// consent decision, an observed native task transition, or its review.
import {lstatSync,realpathSync} from 'node:fs'
import {dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {openParticipation} from '../packages/peer-node/lib/participation.mjs'
import {sessionBotId,signedBotId} from './peernode-local/session-bots/core.mjs'
import {filesFor,readDshMetadata,withDshStore} from './dsh-desktop-read.mjs'
import {dshTaskProof} from './dsh-task-proof.mjs'
import {isDeepStrictEqual} from 'node:util'

const check=value=>{if(!value)throw Error('UNVERIFIED_PARTICIPATION')}
export async function runDshParticipation(request){
  const {project,workspace,sessionId,expected,receipt,args,team,task}=request
  const file=filesFor(project).participation,dir=dirname(file)
  const stat=lstatSync(dir)
  check(stat.isDirectory()&&stat.uid===process.getuid()&&!(stat.mode&0o077)&&realpathSync(dir)===dir)
  check(Boolean(receipt)!==Boolean(args))
  let snapshot
  // A just-created teammate can claim before enrollment has finished. Fail
  // closed on absence. Never accept an id or public address from the model.
  for(const wait of [0,250,550,850]){
    if(wait)await delay(wait)
    snapshot=readDshMetadata(request,{journal:false})
    if(snapshot.members.some(m=>m.id===sessionId))break
  }
  const {members,serverId,sid}=snapshot
  const self=members.find(m=>m.id===sessionId)
  check(self&&(!expected||signedBotId(serverId,self.address)===expected))
  const context={workspace,sessionId,runtime:'dsh',members,serverId}
  const roster=new Set(members.map(m=>sessionBotId({runtime:'dsh',workspace,sessionId:m.id})))
  const stable=()=>snapshot.sid===sid&&roster.has(sid)
  const authorityUnchanged=()=>{
    const active=readDshMetadata(request,{journal:false})
    return active.sid===sid&&active.serverId===serverId&&isDeepStrictEqual(active.members,members)
  }
  const handle=openParticipation({file,context,validate:stable,readOnly:args?.action==='list',
    teamFor:()=>team??[],taskFor:id=>task?.id===id?task:null,
    verifyTask:state=>authorityUnchanged()&&withDshStore(project,db=>dshTaskProof(db,state)),
    authorize:({sid:actor,action,memberSids})=>actor===sid&&memberSids.every(x=>roster.has(x))&&
      (receipt?action==='observe-task':action===args.action)&&authorityUnchanged()})
  try{return receipt?handle.observe(receipt):handle.call(args)}
  finally{handle.close()}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{
    process.umask(0o077)
    check(process.permission&&!['fs.write','net','child','worker','addons'].some(scope=>process.permission.has(scope)))
    let input=''
    for await(const chunk of process.stdin.setEncoding('utf8')){input+=chunk;check(input.length<=131072)}
    const request=JSON.parse(input)
    const dir=dirname(filesFor(request.project).participation)
    const writes=process.execArgv.filter(k=>k.startsWith('--allow-fs-write'))
    check(writes.length===1&&writes[0]==='--allow-fs-write='+dir)
    process.stdout.write(JSON.stringify(await runDshParticipation(request)))
  }catch(error){
    const type=/^[A-Z0-9_]{1,72}$/.test(error.code??'')?error.code:
      (error.message==='UNVERIFIED_PARTICIPATION'?'UNVERIFIED_PARTICIPATION':'NATIVE_FACT_UNAVAILABLE')
    process.stderr.write(type+'\n')
    process.exitCode=1
  }
}
