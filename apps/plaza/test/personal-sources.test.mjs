import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createServer } from 'node:http'
import { bindMemoSea, bindMemoSeaProcessor, personalSourcesRoute } from '../personal-sources.mjs'

const owner = {peerId:'n_' + 'a'.repeat(43), name:'合成用户'}
const second = 'n_' + 'b'.repeat(43)
const sdk = {schema:'peernode.human-binding/1', ...owner, kind:'human', runtime:'earth',
  identityFile:'/unused/private-fake-key', relayUrl:'https://fixture.invalid/private'}
const cfg = {schema:'peernode.personal-sources/1', ...owner, sources:['memosea']}
const sourceQuery = {op:'sources', peerId:owner.peerId}
const mockHealth = {enabled:true, checked:1720000000,
  coverage:[{scene:'meetings', status:'ok', day:'private day'}, {scene:'todos',status:'internal_error_marker'}],
  errors:{todos:'never return error details'}, topics:[{private:'unrelated'}],
  source_counts:[{role:'self',n:3},{role:'other',n:5},{role:'reported',n:6},{role:'uncertain',n:9},
    {role:'incomplete',n:1},{role:'derived',n:11}],
  last_delivery:{url:'https://fixture.invalid/foo'},
}
const summary = {id:'memosea',name:'极米记得',kind:'supplement',enabled:true,checkedAt:1720000000000,
  total:35,self:3,other:5,uncertain:9,reported:6,derived:11,incomplete:1,
  coverage:[{scene:'meetings',status:'ok'},{scene:'todos',status:'error'}],errorCount:1}
const write = (path, value) => writeFileSync(path, JSON.stringify(value), {mode:0o600})
const allow = () => ({ok:true})
const pair = {syncPeerId:'n_' + 's'.repeat(43), botPeerId:'n_' + 'z'.repeat(43)}
const botHealth = {
  enabled:true, transport:'peer-webhook', window_required:false, peer:{
    configured:true, verified:true,
    pending:[{kind:'sync',state:'taken',seq:123,issue:'do not expose'}],
    confirmed:[{kind:'probe',batches:1,total:2},{kind:'sync',batches:8,total:320},{kind:'test',batches:1,total:2}],
    last:{private:'no raw receipts'},
  },
}
const url = '/api/personal-sources'
function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'plaza-personal-')))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const dir = join(home,'.peernode')
  const vault = join(home,'.local/share/memosea-input')
  const human = join(dir,'human.json'), binding = join(dir,'personal-sources.json'), health = join(vault,'health.json')
  mkdirSync(dir, {mode:0o700})
  mkdirSync(vault, {recursive:true,mode:0o700})
  write(human,sdk)
  const bind = () => bindMemoSea(home, owner.peerId, owner.name)
  const route = personalSourcesRoute({home,checkA2AAuth:allow})
  return {home,dir,human,binding,vault,health,bind,route}
}
function headers(host) {
  return {origin:'http://' + host,'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin',
    'sec-fetch-dest':'empty','peernode-view':'personal-sources','content-type':'application/json'}
}
async function request(route, input = sourceQuery, changes = {}) {
  const raw = Buffer.from(changes.raw ?? JSON.stringify(input))
  const host = '127.0.0.1:3888'
  const req = Object.assign(Readable.from([raw]),{
    url:changes.url ?? url, method:changes.method ?? 'POST',
    headers:{host,...headers(host),'content-length':String(raw.length), ...changes.headers},
    socket:{localPort:3888,remoteAddress:'127.0.0.1',localAddress:'127.0.0.1',...changes.socket},
  })
  const res = {writeHead(status, headers){Object.assign(this,{status,headers})}, end(bytes){this.data=JSON.parse(bytes)}}
  await route(req,res)
  assert.equal(res.headers['Access-Control-Allow-Origin'],undefined)
  assert.equal(res.headers['Cross-Origin-Resource-Policy'],'same-origin')
  assert.equal(res.headers['Cache-Control'],'private, no-store')
  if (res.status !== 200) assert.deepEqual(res.data,{unavailable:true})
  return {status:res.status, data:res.data}
}

test('SDK human binding and explicit source opt-in are both required and never replaced', async t => {
  const f = fixture(t)
  const before = readFileSync(f.human)
  assert.equal((await request(f.route,{op:'owner'})).status,404)
  await assert.rejects(bindMemoSea(f.home,'human-nika',owner.name))
  await assert.rejects(bindMemoSea(f.home,second,owner.name))
  await assert.rejects(bindMemoSea(f.home,owner.peerId,'另一人'))
  assert.equal(existsSync(f.binding),false)
  assert.deepEqual(await f.bind(),cfg)
  const first = statSync(f.binding)
  if (process.platform !== 'win32') assert.equal(first.mode & 0o777,0o600)
  assert.deepEqual(await f.bind(),cfg)
  assert.equal(statSync(f.binding).mtimeMs,first.mtimeMs)
  assert.deepEqual(readFileSync(f.human),before)
  assert.deepEqual(await request(f.route,{op:'owner'}),{status:200,data:owner})
  assert.equal((await request(f.route)).status,404)
  for (const patch of [{peerId:second},{name:'另一人'},{sources:['memosea','other']},{extra:1},{schema:'unknown'}]) {
    const changed={...cfg,...patch}
    write(f.binding, changed)
    await assert.rejects(f.bind())
    assert.equal((await request(f.route,{op:'owner'})).status,404)
    assert.deepEqual(JSON.parse(readFileSync(f.binding,'utf8')),changed)
  }
})

test('raw SDK profile must still be the same human on earth even if SDK normalizes values', async t => {
  const f=fixture(t)
  await f.bind()
  write(f.health,mockHealth)
  for (const patch of [{kind:'bot'},{runtime:'other'},{peerId:second},{name:'另一人'},{peerId:'human-nika'},
    {schema:'unknown'},{name:'合成用户\n'}]) {
    write(f.human,{...sdk,...patch})
    assert.equal((await request(f.route)).status,404)
    assert.equal((await request(f.route,{op:'owner'})).status,404)
    await assert.rejects(f.bind())
  }
})

test('processor maps one distinct pair onto a previously bound human and never rewrites either binding', async t => {
  const f=fixture(t)
  const file=join(f.dir,'memosea-processor.json')
  const bind=(p=pair)=>bindMemoSeaProcessor(f.home,owner.peerId,owner.name,p)
  await assert.rejects(bind())
  await f.bind()
  const initial=readFileSync(f.binding)
  for (const bad of [{...pair,botPeerId:pair.syncPeerId},{...pair,syncPeerId:owner.peerId},
    {...pair,botPeerId:owner.peerId},{...pair,botPeerId:'human-nika'},{...pair,command:'send'},{}]) {
    await assert.rejects(bind(bad))
  }
  await assert.rejects(bindMemoSeaProcessor(f.home,second,owner.name,pair))
  await assert.rejects(bindMemoSeaProcessor(f.home,owner.peerId,'different',pair))
  assert.equal(existsSync(file),false)
  const saved=await bind()
  assert.deepEqual(saved,{schema:'peernode.memosea-processor/1',...owner,...pair})
  const meta=statSync(file)
  if (process.platform !== 'win32') assert.equal(meta.mode & 0o777,0o600)
  assert.deepEqual(await bind(),saved)
  await assert.rejects(bind({...pair,botPeerId:second}))
  assert.equal(meta.mtimeMs,statSync(file).mtimeMs)
  assert.deepEqual(readFileSync(f.binding),initial)
  write(f.health,{...mockHealth,grok_bot:botHealth})
  assert.deepEqual(await request(f.route,{op:'owner'}),{status:200,data:owner})
  assert.deepEqual((await request(f.route)).data,{...owner,sources:[{...summary,processor:{
    name:'记忆分析-极米记得',peerId:pair.botPeerId,syncPeerId:pair.syncPeerId,verified:true,pending:1,confirmed:10,
  }}]})
  write(file,{...saved,peerId:second})
  assert.equal((await request(f.route)).status,404)
  await assert.rejects(bind())
})

test('processor status does not infer endpoint verification, pending receipts or confirmed totals',async t=>{
  const f=fixture(t)
  await f.bind()
  await bindMemoSeaProcessor(f.home,owner.peerId,owner.name,pair)
  const processor=async raw=>{
    write(f.health,raw)
    return (await request(f.route)).data.sources[0].processor
  }
  for(const changed of [
    {enabled:false},{transport:'other'},{window_required:true},
    {peer:{...botHealth.peer,configured:false}},{peer:{...botHealth.peer,verified:1}},
  ]) assert.equal((await processor({...mockHealth,grok_bot:{...botHealth,...changed}})).verified,false)
  assert.equal((await processor({...mockHealth,enabled:false,grok_bot:botHealth})).verified,false)
  const unavailable=await processor(mockHealth)
  assert.equal(unavailable.verified,false)
  assert.equal(unavailable.confirmed,null)
  for(const confirmed of [[{kind:'sync',batches:1.5}],[{kind:'sync',batches:-1}],
    [{kind:'unknown',batches:1}],[{kind:'probe',batches:1},{kind:'probe',batches:9}]]) {
    const data=await processor({...mockHealth,grok_bot:{...botHealth,peer:{...botHealth.peer,confirmed}}})
    assert.equal(data.confirmed,null)
  }
  write(f.health,{...mockHealth,grok_bot:{...botHealth,peer:{...botHealth.peer,pending:'unknown'}}})
  assert.equal((await request(f.route)).status,404)
})

test('sources only returns the bounded projection, refreshes, and never merges other attribution into self', async t => {
  const f = fixture(t)
  await f.bind()
  write(f.health,mockHealth)
  assert.deepEqual(await request(f.route),{status:200,data:{...owner,sources:[summary]}})
  assert.equal((await request(f.route,{op:'sources',peerId:second})).status,404)
  write(f.health,{...mockHealth, source_counts:[{role:'uncertain',n:18}],enabled:false})
  const {data:{sources:[updated]}}=await request(f.route)
  assert.equal(updated.self,0)
  assert.equal(updated.total,18)
  assert.equal(updated.enabled,false)
  unlinkSync(f.health)
  assert.equal((await request(f.route)).status,404)
})

test('invalid count, date, duplicate attribution, unsafe scene names and oversized files fail closed', async t => {
  const f = fixture(t)
  await f.bind()
  const row={role:'self',n:1}
  for (const patch of [
    {enabled:'true'},{checked:Date.now()},{errors:[]},{coverage:[{scene:'PII',status:'ok'}]},
    {coverage:[mockHealth.coverage[0],mockHealth.coverage[0]]},{source_counts:[row,row]},
    {source_counts:[{role:'unexpected',n:1}]},
    ...[-1,1.5,'1',Number.MAX_SAFE_INTEGER+1].map(n=>({source_counts:[{role:'self',n}]})),
    {source_counts:[row,{role:'other',n:Number.MAX_SAFE_INTEGER}]},{unrelated:'x'.repeat(300000)},
  ]) {
    write(f.health,{...mockHealth,...patch})
    assert.equal((await request(f.route)).status,404)
  }
})

test('no forwarded, cross-origin, non-browser, unauthenticated or free-form requests',async t=>{
  const f = fixture(t)
  await f.bind()
  write(f.health,mockHealth)
  for (const changes of [
    {url:url+'?peerId='+owner.peerId},{method:'OPTIONS'},{method:'GET'},
    {socket:{remoteAddress:'192.0.2.2'}},{socket:{localAddress:'192.0.2.1'}},
    ...[{host:'site.invalid'},{origin:'https://127.0.0.1:3888'},{'sec-fetch-site':'cross-site'},
        {'sec-fetch-mode':'cors'},{'sec-fetch-dest':'iframe'},{'content-type':'text/plain'},
        {'peernode-view':'local-dialogue'},{forwarded:'for=127.0.0.1'},{'x-forwarded-host':'a'},{via:'a'},
        {'cf-connecting-ip':'127.0.0.1'},{'x-real-ip':'127.0.0.1'},{'x-original-uri':url}].map(headers=>({headers})),
  ]) assert.equal((await request(f.route,sourceQuery,changes)).status,404)
  for (const input of [{op:'owner',name:owner.name},{op:'sources'},{op:'sources',peerId:'human-nika'},
    {...sourceQuery,body:'not allowed'},{op:'search',q:'term'},{op:'sync'},null,1,[]])
    assert.equal((await request(f.route,input)).status,400)
  for (const changes of [{raw:'{'},{raw:' '.repeat(513)},{headers:{'transfer-encoding':'chunked'}},
    {headers:{'content-length':'4'}},{headers:{'content-encoding':'gzip'}}])
    assert.equal((await request(f.route,sourceQuery,changes)).status,400)
  const denied=personalSourcesRoute({home:f.home,checkA2AAuth:()=>({ok:false})})
  assert.equal((await request(denied)).status,401)
})

test('private file and directory ownership boundaries, no links', {skip:process.platform==='win32'},async t=>{
  const f=fixture(t)
  await f.bind()
  await bindMemoSeaProcessor(f.home,owner.peerId,owner.name,pair)
  write(f.health,mockHealth)
  for (const file of [f.human, f.binding, f.health, join(f.dir,'memosea-processor.json')]) {
    chmodSync(file,0o644)
    assert.equal((await request(f.route)).status,404)
    chmodSync(file,0o600)
    linkSync(file,file+'.also')
    assert.equal((await request(f.route)).status,404)
    unlinkSync(file+'.also')
    renameSync(file,file+'.old')
    symlinkSync(file+'.old',file)
    assert.equal((await request(f.route)).status,404)
    unlinkSync(file)
    renameSync(file+'.old',file)
  }
  for (const dir of [f.dir,f.vault]) {
    chmodSync(dir,0o755)
    assert.equal((await request(f.route)).status,404)
    chmodSync(dir,0o700)
    renameSync(dir,dir+'-old')
    symlinkSync(dir+'-old',dir)
    assert.equal((await request(f.route)).status,404)
    unlinkSync(dir)
    renameSync(dir+'-old',dir)
  }
  assert.equal((await request(f.route)).status,200)
})

test('isolated HTTP accepts the exact same-origin POST and emits no CORS or personal content', async t=>{
  const f=fixture(t)
  await f.bind()
  write(f.health,mockHealth)
  const server=createServer(f.route)
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const host='127.0.0.1:'+server.address().port
  const res=await fetch('http://'+host+url,{method:'POST',mode:'same-origin',headers:headers(host),body:JSON.stringify(sourceQuery)})
  assert.equal(res.status,200)
  assert.equal(res.headers.get('access-control-allow-origin'),null)
  assert.deepEqual(await res.json(),{...owner,sources:[summary]})
})
