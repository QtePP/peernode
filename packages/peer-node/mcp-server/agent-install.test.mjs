import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { createIdentity, publicIdentity, seal, unseal } from '../web/identity.js'
import { serveAgentInstall } from './agent-install.mjs'

const path = '/v1/runtime/agent-install'
const schema = 'pn-agent-install/1'
const skip = process.platform === 'win32'
const sha = v => createHash('sha256').update(v).digest('hex')
const identity = () => createIdentity()

async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pn-install-test-')))
  const dir = join(root, '.peernode', 'agent-install')
  const file = name => join(dir, name)
  const put = (name, obj) => writeFileSync(file(name),
    Buffer.isBuffer(obj) ? obj : JSON.stringify(obj), { mode:0o600 })
  const read = name => JSON.parse(readFileSync(file(name), 'utf8'))
  const active = { schema, requestId:randomUUID(), expiresAt:Date.now() + 5*60_000 }
  const server = createServer(async (req, res) => {
    if (!await serveAgentInstall(req, res, root)) { res.writeHead(418); res.end() }
  })
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    rmSync(root, { recursive:true, force:true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const request = (args = {}, suffix = '') =>
    fetch('http://127.0.0.1:' + server.address().port + path + suffix, { ...args, redirect:'error' })
  const body = recipient => ({ schema, requestId:active.requestId, recipient })
  const post = (o, type = 'application/json') =>
    request({ method:'POST', headers:{ 'Content-Type':type }, body:JSON.stringify(o) })
  function open() {
    mkdirSync(dir, { recursive:true, mode:0o700 })
    put('active.json', active)
  }
  return { dir, file, put, read, active, request, body, post, open }
}

test('disabled by default, expiration and invalid controls fail closed, never handles other routes', { skip }, async t => {
  const { active, request, post, open, put, file } = await fixture(t)
  assert.equal((await request()).status, 404)
  assert.equal((await post({})).status, 404)
  open()
  for (const suffix of ['/', '?source=anything', '-other', '/a']) assert.equal((await request({},suffix)).status, 418)
  assert.equal((await request({ method:'PUT' })).status, 405)
  assert.equal((await request()).status, 404)
  for (const field of [{ expiresAt:Date.now()-1 }, { expiresAt:Date.now()+3_600_000 },
    { requestId:'bad' }, { schema:'different' }, { file:'payload' }, { bootstrapSha256:'bad' }]) {
    put('active.json', { ...active, ...field })
    assert.equal((await post({})).status, 404)
  }
  assert.equal(existsSync(file('recipient.json')), false)
})

test('GET serves only approved static bytes while active and pinned', { skip }, async t => {
  const { active, request, open, put, file } = await fixture(t)
  const bytes = Buffer.from('export const version = 1\n')
  open()
  put('bootstrap.mjs', bytes)
  assert.equal((await request()).status, 404)
  put('active.json', { ...active, bootstrapSha256:sha(bytes) })
  const delivered = await request()
  assert.equal(delivered.status, 200)
  assert.equal(delivered.headers.get('cache-control'),'no-store')
  assert.equal(delivered.headers.get('x-content-type-options'),'nosniff')
  assert.equal(delivered.headers.get('content-type'),'application/octet-stream')
  assert.deepEqual(Buffer.from(await delivered.arrayBuffer()),bytes)
  put('bootstrap.mjs', Buffer.from('unexpected'))
  assert.equal((await request()).status, 404)
  const large = Buffer.alloc(512*1024+1)
  put('bootstrap.mjs', large)
  put('active.json', { ...active, bootstrapSha256:sha(large) })
  assert.equal((await request()).status, 404)
  unlinkSync(file('active.json'))
  assert.equal((await request()).status, 404)
})

test('body limits, exact public fields, and the approved request ID precede pinning', { skip }, async t => {
  const { post, body, open, file } = await fixture(t)
  open()
  const recipient = publicIdentity(await identity())
  const payload = body(recipient)
  assert.equal((await post(payload,'text/plain')).status,415)
  assert.equal((await post({ ...payload, overflow:'a'.repeat(4096) })).status,413)
  assert.equal((await post({ ...payload, requestId:randomUUID() })).status,404)
  assert.equal((await post({ ...payload, op:'send' })).status,404)
  assert.equal((await post(body({ ...recipient, extra:'field' }))).status,400)
  assert.equal((await post(body({ ...recipient, id:'n_'+'a'.repeat(43) }))).status,400)
  assert.equal(existsSync(file('recipient.json')),false)
})

test('one winner, manual approval, valid ciphertext only, idempotent fetch and expiry', { skip }, async t => {
  const { active, post, body, open, put, read, file } = await fixture(t)
  open()
  const owners = await Promise.all([identity(),identity()])
  const recipients = owners.map(publicIdentity)
  const [one,two] = await Promise.all(recipients.map(r=>post(body(r))))
  assert.deepEqual([one.status,two.status].sort(),[202,409])
  const chosen = one.status===202 ? 0 : 1
  const other = recipients[1-chosen]
  const recipient = recipients[chosen]
  assert.deepEqual(read('recipient.json'), { ...active, recipient })
  assert.equal(lstatSync(file('recipient.json')).mode & 0o777,0o600)
  const poll = () => post(body(recipient),'application/json; charset=utf-8')
  const pending = await poll()
  assert.equal(pending.status,202)
  assert.deepEqual(await pending.json(),{pending:true})
  const reply = { ...active, recipientId:recipient.id, sealed:await seal('synthetic delivery',[recipient]) }
  for (const patch of [{ requestId:randomUUID() }, { recipientId:other.id },
    { expiresAt:active.expiresAt+1 }, { extra:'field' }, { sealed:await seal('wrong',[other]) },
    { sealed:await seal('two',[recipient,other]) }]) {
    put('reply.json', { ...reply, ...patch })
    assert.ok([404,409].includes((await poll()).status))
  }
  put('reply.json',Buffer.alloc(2*1024*1024+1))
  assert.equal((await poll()).status,404)
  put('reply.json',reply)
  for(let i=0;i<2;i++) {
    const res=await poll()
    assert.equal(res.status,200)
    const data=await res.json()
    assert.deepEqual(data,reply)
    assert.equal(await unseal(data.sealed,owners[chosen]),'synthetic delivery')
  }
  assert.equal((await post(body(other))).status,409)
  assert.deepEqual(read('recipient.json'), { ...active, recipient })
  put('active.json',{ ...active, expiresAt:Date.now()-1 })
  assert.equal((await poll()).status,404)
})

test('refuses permissions drift, links, and old pins with different control lifetime', { skip }, async t => {
  const { dir, file, post, body, open, active, put } = await fixture(t)
  open()
  const input = body(publicIdentity(await identity()))
  for (const [item,mode] of [[dir,0o700],[join(dir,'..'),0o700],[file('active.json'),0o600]]) {
    chmodSync(item,mode|0o040)
    assert.equal((await post(input)).status,404)
    chmodSync(item,mode)
  }
  assert.equal((await post(input)).status,202)
  const pinned=file('recipient.json')
  linkSync(pinned,file('extra'))
  assert.equal((await post(input)).status,404)
  unlinkSync(pinned)
  symlinkSync(file('extra'),pinned)
  assert.equal((await post(input)).status,404)
  unlinkSync(pinned)
  put('recipient.json',{ ...input, expiresAt:active.expiresAt-1 })
  assert.equal((await post(input)).status,409)
})
