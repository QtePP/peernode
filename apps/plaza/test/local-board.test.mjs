import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

const source = { peerId: 'n_'+'p'.repeat(43), name: '青鸟', runtime: 'codex', serverId: 'sample' }
async function fixture(t) {
  const { localBoardRoute } = await import('../local-board.mjs')
  const { openBotBoard } = await import('../../../packages/peer-node/board/store.mjs')
  const directory = mkdtempSync(join(tmpdir(), 'plaza-local-board-'))
  const db = openBotBoard({ directory })
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }) })
  const bot = db.bind(source)
  const allow = { checkA2AAuth: () => ({ ok: true }), directory }
  return { bot, db, route: opts => localBoardRoute({ ...allow, ...opts }) }
}
async function call(route, input, { headers, method='POST', url='/api/local-board', address='127.0.0.1' }={}) {
  const body = Buffer.from(typeof input === 'string' ? input : JSON.stringify(input))
  const req = Object.assign(Readable.from([body]), {
    method, url, socket: {localAddress:'127.0.0.1', remoteAddress:address, localPort:5634},
    headers: { host:'localhost:5634', origin:'http://localhost:5634', 'peernode-view':'bot-board',
      'sec-fetch-site':'same-origin', 'sec-fetch-mode':'same-origin', 'sec-fetch-dest':'empty',
      'content-type':'application/json', 'content-length':String(body.length), ...headers },
  })
  const response = { writeHead(status, fields) { this.status=status; this.fields=fields },
    end(text) { this.data=JSON.parse(text) } }
  await route(req,response)
  assert.equal(response.fields['Access-Control-Allow-Origin'], undefined)
  assert.match(response.fields['Cache-Control'], /no-store/)
  return response
}
test('Plaza projects registered tasks and changes a single setting; the browser cannot author progress', async t => {
  const { db,bot,route } = await fixture(t)
  let checks = 0
  const serve = route({ guard: async()=>{ checks++ } })
  const request = { op:'snapshot' }
  const first = await call(serve,request)
  assert.equal(first.status,200)
  assert.equal(first.data.bots[0].id,bot.id)
  assert.equal(checks,2)
  const revision = first.data.revision
  assert.deepEqual((await call(serve,{...request, revision})).data, {unchanged:true,revision})
  bot.call('peernode_board_create',{title:'合成事项',taskId:'t1',requestId:'private-marker'})
  const next = await call(serve,{...request,revision})
  assert.equal(next.data.tasks[0].title,'合成事项')
  assert.doesNotMatch(JSON.stringify(next.data),/private-marker|peerId|serverId|signature/)
  const config={op:'configure',id:bot.id,enabled:false,expectedRevision:bot.revision}
  assert.equal((await call(serve,config)).data.bots[0].enabled,false)
  assert.equal((await call(serve,config)).status,409)
  assert.equal(bot.enabled,false)
  for(const bad of [{op:'update'}, {...config,actor:'other'}, {op:'snapshot',viewer:'me'}, {op:'snapshot',revision:-1}, '{'])
    assert.equal((await call(serve,bad)).status,400)
  assert.equal(db.snapshot().tasks[0].revision,1)
})
test('Board reads and settings stay local, same-origin and subject to the installation owner guard',async t=>{
  const {route,bot}=await fixture(t)
  const req={op:'configure',id:bot.id,enabled:false,expectedRevision:bot.revision}
  for(const opts of [{method:'GET'},{url:'/api/local-board?viewer=me'},{address:'192.0.2.2'},
    {headers:{origin:'https://external.invalid'}},{headers:{'sec-fetch-site':'cross-site'}},
    {headers:{'peernode-view':undefined}},{headers:{'x-forwarded-for':'127.0.0.1'}}]){
    assert.equal((await call(route(),req,opts)).status,404)
  }
  assert.equal((await call(route({checkA2AAuth:()=>({ok:false})}),req)).status,403)
  const unavailable=route({guard:async()=>{throw Error('private detail')}})
  const denied=await call(unavailable,req)
  assert.equal(denied.status,403)
  assert.doesNotMatch(JSON.stringify(denied.data),/private detail|青鸟/)
  assert.equal(bot.enabled,true)
  let count=0
  const lost=await call(route({guard:async()=>{ if(++count>1)throw Error('lost') }}),{op:'snapshot'})
  assert.equal(lost.status,403)
  assert.ok(!lost.data.bots)
})
