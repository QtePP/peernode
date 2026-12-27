// Publish just the self-only runtime locally. Never write the relay, a
// profile, the private core DB or an existing release. The previous pointer
// is returned for rollback. Run from the chosen, reviewed source checkout.
import {createHash,randomUUID} from 'node:crypto'
import {dirname,join} from 'node:path'
import {homedir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {existsSync,lstatSync,realpathSync,readFileSync,writeFileSync,renameSync,mkdirSync,rmSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'

assert.equal(process.platform,'darwin','This optional Desktop bundle targets macOS')
process.umask(0o077)
const src=fileURLToPath(new URL('../../',import.meta.url))
const root=join(homedir(),'Library/Application Support/PeerNode/self-view')
const paths=['bot-self','session-bots','bot-context','bot-collaboration','bot-tools','role-evidence','role-mailbox',
 'store','order-wire','fs-security','participation','native-tasks']
 .map(n=>'packages/peer-node/lib/'+n+'.mjs')
paths.push('packages/peer-node/adapters/codex/creation.mjs','packages/peer-node/adapters/codex/hive.mjs')
if(process.argv[2]==='--with-dsh') paths.push('integration/dsh-identity-host.mjs','integration/dsh-desktop.mjs',
 'integration/dsh-creation.mjs','integration/dsh-task-observer.mjs','integration/dsh-task-proof.mjs','integration/dsh-participate.mjs',
 'integration/dsh-desktop-read.mjs','integration/peernode-local/session-bots/dsh-team.mjs','integration/peernode-local/session-bots/core.mjs')
else assert.equal(process.argv[2],'--core')
assert.equal(process.argv.length,3)
const digest=b=>createHash('sha256').update(b).digest('hex')
const files=paths.map(p=>[p,readFileSync(join(src,p))])
const hashes=Object.fromEntries(files.map(([p,b])=>[p,digest(b)]))
const version=digest(JSON.stringify(hashes))
mkdirSync(root,{recursive:true,mode:0o700})
const info=lstatSync(root)
assert.ok(info.isDirectory()&&realpathSync(root)===root&&info.uid===process.geteuid()&&!(info.mode&0o077))
const dir=join(root,version), pointer=join(root,'current.json'), tmp=join(root,'.install-'+randomUUID())
const previous=existsSync(pointer)?JSON.parse(readFileSync(pointer)).version:null
if(!existsSync(dir)) {
  mkdirSync(tmp,{mode:0o700})
  try {
    for (const [name,bytes] of files) {
      const dest=join(tmp,name)
      mkdirSync(dirname(dest),{recursive:true,mode:0o700})
      writeFileSync(dest,bytes,{flag:'wx',mode:0o600})
    }
    writeFileSync(join(tmp,'manifest.json'),JSON.stringify(hashes),{flag:'wx',mode:0o600})
    renameSync(tmp,dir)
  } finally {rmSync(tmp,{recursive:true,force:true})}
}
assert.equal(digest(readFileSync(join(dir,'manifest.json'))),version)
for(const [p,b] of files)assert.deepEqual(readFileSync(join(dir,p)),b)
const kit=await import(pathToFileURL(join(dir,'packages/peer-node/lib/session-bots.mjs')))
assert.equal(typeof kit.createSelfTools,'function')
if(process.argv[2]==='--with-dsh'){
  assert.equal(typeof (await import(pathToFileURL(join(dir,'integration/dsh-identity-host.mjs')))).createDshIdentityPlugin,'function')
  assert.equal((await import(pathToFileURL(join(dir,'integration/dsh-desktop.mjs')))).name,'peernode-dsh-identity')
}
if(previous!==version){
  writeFileSync(tmp,JSON.stringify({version,previous})+'\n',{flag:'wx',flush:true,mode:0o600})
  renameSync(tmp,pointer)
}
console.log(JSON.stringify({version,previous,files:files.length}))
