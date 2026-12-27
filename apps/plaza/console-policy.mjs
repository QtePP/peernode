// Local, installation-specific owner preference. It cannot be selected by an
// HTTP parameter or copied to an unrelated workspace, login or signing host.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import {constants,readFileSync,lstatSync,realpathSync} from 'node:fs'
import {join,dirname,isAbsolute,resolve} from 'node:path'
import {homedir} from 'node:os'
const run=promisify(execFile)
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const requireOwner=ok=>{if(!ok)throw Error('owner confirmation required')}
const read=(path,max)=>{
  const st=lstatSync(path)
  requireOwner(st.isFile()&&st.uid===process.geteuid()&&st.nlink===1&&!(st.mode&0o077)&&
    st.size>0&&st.size<=max&&realpathSync(path)===path)
  const bytes=readFileSync(path,{flag:constants.O_RDONLY|constants.O_NOFOLLOW})
  const post=lstatSync(path)
  requireOwner(post.ino===st.ino&&post.ctimeMs===st.ctimeMs&&bytes.length===st.size)
  return bytes
}
async function active(helper){
  requireOwner(process.platform==='darwin'&&lstatSync('/dev/console').uid===process.geteuid())
  await run(helper,[],{timeout:3000,maxBuffer:512})
}
export function ownerAccess(adapter,{home=homedir(),env=process.env,check=active}={}){
  if(!adapter||!isAbsolute(adapter)||!adapter.endsWith('/session/plaza-reader.mjs')||
     env.PEERNODE_READING_MODE==='per-read'||!process.geteuid)return null
  const base=resolve(dirname(adapter),'..'),config=join(base,'unified/owner.json')
  if(!lstatSync(config,{throwIfNoEntry:false}))return null
  const helper=join(home,'peernode/.runtime/owner-console')
  const binding=join(home,'Library/Application Support/PeerNode/peers/team.json')
  const scope=join(base,'.state/pn9/conversation.enabled')
  const verify=()=>{
    const policy=JSON.parse(read(config,1024))
    const team=JSON.parse(read(binding,1024*1024))
    const consent=JSON.parse(read(scope,1024))
    const heads=team.peers.filter(p=>p.alias==='codex')
    const person=heads[0]
    requireOwner(policy.schema==='peernode.console/1'&&policy.mode==='current-console'&&
      team.workspace===dirname(base)&&heads.length===1&&person.nodeId===consent.host&&
      policy.helper===hash(read(helper,512*1024))&&
      policy.owner===hash(JSON.stringify([process.geteuid(),team.workspace,person.nodeId,
        person.relayId,person.threadId,consent.tag])))
    return policy.owner
  }
  let pinned
  try{pinned=verify()}catch{return async()=>{throw Error('owner binding unavailable')}}
  env.PEERNODE_READING_MODE='current-console'
  return async()=>{
    requireOwner(pinned===verify())
    await check(helper)
    requireOwner(pinned===verify())
  }
}
