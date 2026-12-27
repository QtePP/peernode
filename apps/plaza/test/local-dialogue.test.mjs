import test from 'node:test'
import assert from 'node:assert/strict'
import {localRequest, dialogueRoute} from '../local-dialogue.mjs'
import {Readable} from 'node:stream'
import {fileURLToPath} from 'node:url'

const localReq=()=>({
  method:'POST',url:'/api/local-dialogue',
  socket:{localPort:3888,remoteAddress:'127.0.0.1',localAddress:'127.0.0.1'},
  headers:{host:'127.0.0.1:3888', origin:'http://127.0.0.1:3888',
    'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin','sec-fetch-dest':'empty',
    'peernode-view':'local-dialogue','content-type':'application/json'},
})

test('local reader requires local socket, matching browser origin and explicit read intent',()=>{
  assert.equal(localRequest(localReq()),true)
  for (const [section,delta] of [
    ['socket',{remoteAddress:'192.0.2.10'}],['socket',{localAddress:'192.0.2.20'}],
    ['headers',{host:'example.org'}],['headers',{origin:'https://example.org'}],
    ['headers',{'sec-fetch-site':'cross-site'}],['headers',{'sec-fetch-mode':'navigate'}],
    ['headers',{'sec-fetch-dest':'iframe'}],['headers',{'peernode-view':''}],
    ['headers',{'x-forwarded-for':'127.0.0.1'}],['headers',{forwarded:'for=localhost'}],
    ['headers',{'content-type':'text/plain'}],['headers',{'x-real-ip':'127.0.0.1'}],
  ]){
    const req=localReq();Object.assign(req[section],delta)
    assert.equal(localRequest(req),false)
  }
  for(const extra of [{method:'OPTIONS'},{method:'GET'},{url:'/api/local-dialogue?viewer=human-nika'}]){
    assert.equal(localRequest({...localReq(),...extra}),false)
  }
})
const fixturePath=fileURLToPath(new URL('./reader-fixture.mjs',import.meta.url))
async function run(input,adapter=fixturePath){
  const raw=Buffer.from(JSON.stringify(input))
  const req=Object.assign(Readable.from([raw]),localReq())
  req.headers['content-length']=String(raw.length)
  const res={writeHead(status,headers){Object.assign(this,{status,headers})},end(value){this.data=JSON.parse(value)}}
  await dialogueRoute(adapter)(req,res)
  assert.match(res.headers['Cache-Control'],/no-store/)
  assert.equal(res.headers['Access-Control-Allow-Origin'],undefined)
  assert.equal(res.headers['Cross-Origin-Resource-Policy'],'same-origin')
  return {status:res.status,data:res.data}
}
test('optional route accepts only exact requests, never leaks exception content',async()=>{
  assert.equal((await run({op:'index'},'')).status,404)
  assert.equal((await run({op:'index'})).data.ok,true)
  assert.deepEqual(await run({op:'body',ref:'a'.repeat(64)}),{status:404,data:{unavailable:true}})
  for(const bad of [{op:'write'},{op:'body',ref:'1'},{op:'index',host:'other'},{op:'find',q:''},{op:'find',q:'x'.repeat(130)},null]){
    assert.equal((await run(bad)).status,400)
  }
})
