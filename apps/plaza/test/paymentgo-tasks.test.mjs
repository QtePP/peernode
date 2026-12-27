import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {importPaymentGo, paymentGoRoute} from '../paymentgo-tasks.mjs'

const base = '/api/workspaces/paymentgo/tasks'
const path = base + '/PG-251'
const accept = () => ({ok: true})
const patch = {revision: 1, health: 'done', stage: 'release'}
const sample = () => Array.from({length: 51}, (_, i) => ({
  id: 'PG-' + (201 + i), title: '合成任务 ' + i, business: '测试', owner: '样例成员', stage: 'design',
  health: 'active', next: '核验交互', version: 'v1.0', summary: '本地合成样例', criteria: ['检查入口', '检查结果'],
}))

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'plaza-paymentgo-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const data = join(dir, 'data')
  const workspace = join(data, 'workspaces')
  return {dir, data, workspace, file: join(workspace, 'paymentgo.json'), route: paymentGoRoute(data, accept)}
}

async function request(route, {method = 'GET', url = base, value, raw, headers, socket} = {}) {
  const body = Buffer.from(raw ?? (value === undefined ? '' : JSON.stringify(value)))
  const host = '127.0.0.1:39567'
  const req = Object.assign(Readable.from([body]), {
    method, url,
    socket: {remoteAddress: '127.0.0.1', localAddress: '127.0.0.1', localPort: 39567, ...socket},
    headers: {
      host, 'peernode-view': 'paymentgo', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      ...(method === 'PATCH' ? {origin: 'http://' + host, 'content-type': 'application/json',
        'content-length': String(body.length)} : {}),
      ...headers,
    },
  })
  const res = {
    writeHead(status, h) { this.status = status; this.headers = h },
    end(body) { this.value = JSON.parse(body) },
  }
  await route(req, res)
  assert.match(res.headers['Cache-Control'], /no-store/)
  assert.equal(res.headers['Cross-Origin-Resource-Policy'], 'same-origin')
  assert.equal(res.headers['Access-Control-Allow-Origin'], undefined)
  return {status: res.status, value: res.value, projection: res.headers['PeerNode-Projection']}
}
const update = (route, options) => request(route, {method: 'PATCH', url: path, value: patch, ...options})

test('temporary loopback server accepts a local GET and only an explicit same-origin PATCH', async t => {
  const {data, route} = setup(t)
  importPaymentGo(data, sample())
  const server = createServer(route)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections?.() })
  const origin = 'http://127.0.0.1:' + server.address().port
  const headers = {'PeerNode-View': 'paymentgo'}
  const read = () => fetch(origin + base, {headers, redirect: 'error'})
  const first = await read()
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('access-control-allow-origin'), null)
  assert.equal((await first.json()).revision, 1)
  const change = mode => fetch(origin + path, {
    method: 'PATCH', mode, redirect: 'error', body: JSON.stringify(patch),
    headers: {...headers, 'Content-Type': 'application/json', origin,
      'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'empty'},
  })
  assert.equal((await change('cors')).status, 403)
  const response = await change('same-origin')
  assert.equal(response.status, 200)
  assert.equal((await response.json()).revision, 2)
  assert.equal((await (await read()).json()).revision, 2)
})

test('GET and PATCH do not bootstrap anything; offline importer creates a private document', async t => {
  const {data, workspace, file, route} = setup(t)
  assert.equal((await request(route)).status, 404)
  assert.equal((await update(route)).status, 404)
  assert(!existsSync(data))
  const original = importPaymentGo(data, sample())
  assert.deepEqual(Object.keys(original).sort(), ['items', 'revision', 'runtime', 'schema', 'synthetic', 'updatedAt'])
  assert.equal(original.schema, 'peernode.paymentgo/1')
  assert.equal(original.runtime, 'paymentgo')
  assert.equal(original.synthetic, true)
  assert.equal(original.revision, 1)
  assert(original.updatedAt > 0 && original.items.every(x => x.updatedAt === original.updatedAt))
  assert.equal(original.items.length, 51)
  if (process.geteuid) assert.equal(statSync(file).mode & 0o777, 0o600)
  const before = statSync(file).ino
  assert.deepEqual(await request(route), {status: 200, value: original, projection: undefined})
  assert.deepEqual(importPaymentGo(data, sample().reverse()), original)
  assert.equal(statSync(file).ino, before)
  assert.deepEqual(readdirSync(workspace), ['paymentgo.json'])
})

test('PATCH changes only status, stage and revision times; later imports cannot undo it', async t => {
  const {data, file, route} = setup(t)
  const original = importPaymentGo(data, sample())
  const {status, value: result} = await update(route)
  assert.equal(status, 200)
  assert.equal(result.revision, 2)
  assert(result.updatedAt > original.updatedAt)
  const expected = structuredClone(original)
  expected.revision = 2
  expected.updatedAt = result.updatedAt
  Object.assign(expected.items.at(-1), {stage: 'release', health: 'done', updatedAt: result.updatedAt})
  assert.deepEqual(result, expected)
  assert.deepEqual(JSON.parse(readFileSync(file)), expected)
  if (process.geteuid) assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(importPaymentGo(data, sample()), expected)
  assert.equal((await update(route)).status, 409)
  assert.equal((await update(route, {url: base + '/PG-999'})).status, 404)
  assert.deepEqual((await request(route)).value, expected)
})

test('one winner for two changes against the same revision; pending files are never trusted', async t => {
  const {data, file, route} = setup(t)
  importPaymentGo(data, sample())
  const results = await Promise.all([update(route), update(route, {url: base + '/PG-218'})])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  const saved = (await request(route)).value
  assert.equal(saved.revision, 2)
  assert.equal(saved.items.filter(x => x.health === 'done').length, 1)
  writeFileSync(file + '.pending', 'untouched')
  assert.equal((await update(route, {value: {...patch, revision: 2}})).status, 409)
  assert.equal(readFileSync(file + '.pending', 'utf8'), 'untouched')
  assert.deepEqual((await request(route)).value, saved)
})

test('only successful PATCH publishes a detached copy and a projection failure preserves the edit', async t => {
  const {data} = setup(t)
  importPaymentGo(data, sample())
  const saved = []
  const route = paymentGoRoute(data, accept, doc => {
    assert.equal(doc.revision, 2)
    saved.push(doc)
    doc.items.length = 0
    if (saved.length === 1) throw Error('private failure')
    if (saved.length === 2) return false
  })
  assert.equal((await request(route)).projection, undefined)
  const first = await update(route)
  assert.equal(first.status, 200)
  assert.equal(first.projection, 'failed')
  assert.equal(first.value.items.length, 51)
  assert.deepEqual((await request(route)).value, first.value)
  assert.equal((await update(route)).status, 409)
  assert.equal(saved.length, 1)
  for (const projection of ['failed', 'published']) {
    const retry = await update(route, {value: {...patch, revision: 2}})
    assert.equal(retry.projection, projection)
    assert.deepEqual(retry.value, first.value)
  }
  assert.equal(saved.length, 3)
})

test('local socket, host, origin, fetch metadata, dedicated view header and Plaza auth are independent', async t => {
  const {data, route} = setup(t)
  importPaymentGo(data, sample())
  const denied = paymentGoRoute(data, () => ({ok: false, error: 'private detail'}))
  assert.equal((await update(denied)).status, 401)
  assert.deepEqual((await request(denied)).value, {error: 'unauthorized'})
  for (const options of [
    {socket: {remoteAddress: '192.0.2.1'}}, {socket: {localAddress: '192.0.2.2'}},
    ...[{host: 'example.org'}, {host: 'localhost:7777'}, {origin: 'http://example.org'},
      {referer: 'http://example.org/'}, {'peernode-view': undefined}, {'peernode-view': 'other'},
      {'sec-fetch-site': 'cross-site'}, {'sec-fetch-mode': 'navigate'}, {'sec-fetch-dest': 'iframe'},
      {'x-forwarded-for': '127.0.0.1'}, {forwarded: 'for=localhost'}, {'x-real-ip': '127.0.0.1'},
      {via: 'proxy'}, {'x-original-host': 'localhost'}].map(headers => ({headers})),
  ]) {
    assert.equal((await request(route, options)).status, 403)
    assert.equal((await update(route, options)).status, 403)
  }
  for (const key of ['origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest']) {
    assert.equal((await update(route, {headers: {[key]: undefined}})).status, 403)
  }
  assert.equal((await request(route, {headers: {
    'sec-fetch-site': undefined, 'sec-fetch-mode': undefined, 'sec-fetch-dest': undefined,
  }})).status, 200)
})

test('reject noncanonical paths, public imports and malformed or extra PATCH fields', async t => {
  const {data, route} = setup(t)
  const original = importPaymentGo(data, sample())
  for (const url of [base + '/', base + '?as=admin', base + '/..', base + '/PG-0251', path + '?x=1',
    path + '/more', base + '/%50G-251', '/other/PG-251', base + '/import']) {
    assert.equal((await update(route, {url})).status, 404)
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    assert.equal((await request(route, {method})).status, 405)
  }
  for (const value of [null, [], {}, {...patch, title: 'overwritten'}, {...patch, path: 'other'},
    {...patch, stage: 'other'}, {...patch, health: 'unknown'}, {...patch, revision: 0},
    {...patch, revision: '1'}, {health: 'active', revision: 1}, {stage: 'design', revision: 1}]) {
    assert.equal((await update(route, {value})).status, 400)
  }
  for (const options of [{raw: '{'}, {raw: ' '.repeat(1025)}, {headers: {'content-type': 'text/plain'}},
    {headers: {'transfer-encoding': 'chunked'}}, {headers: {'content-length': '1'}},
    {headers: {'content-encoding': 'gzip'}}]) assert.equal((await update(route, options)).status, 400)
  assert.deepEqual((await request(route)).value, original)
})

test('import validates fields and IDs before writing; corrupt state is not leaked or reinitialized', async t => {
  const {data, file, route} = setup(t)
  assert.throws(() => importPaymentGo('relative', sample()))
  assert.throws(() => importPaymentGo(data, sample().slice(1)))
  for (const invalid of [{id: 'PG-202'}, {id: '../PG-1'}, {sessionId: 'private'}, {updatedAt: 0},
    {next: ''}, {owner: null}, {summary: 'a'.repeat(1025)}, {criteria: [1]}, {health: 'approved'}]) {
    const rows = sample()
    Object.assign(rows[0], invalid)
    assert.throws(() => importPaymentGo(data, rows))
  }
  assert(!existsSync(data))
  const original = importPaymentGo(data, sample())
  for (const raw of ['{', JSON.stringify({...original, hidden: 'never returned'}),
    JSON.stringify({...original, synthetic: false}), ' '.repeat(1024 * 1024 + 1)]) {
    writeFileSync(file, raw)
    assert.deepEqual((await request(route)).value, {error: 'unavailable'})
    assert.equal((await update(route)).status, 503)
    assert.throws(() => importPaymentGo(data, sample()))
    assert.equal(readFileSync(file, 'utf8'), raw)
  }
})

test('reject unsafe modes and file or directory aliases', {skip: !process.geteuid}, async t => {
  const {dir, data, workspace, file, route} = setup(t)
  const real = join(dir, 'different')
  mkdirSync(real, {mode: 0o700})
  symlinkSync(real, data)
  assert.throws(() => importPaymentGo(data, sample()))
  unlinkSync(data)
  mkdirSync(data)
  symlinkSync(real, workspace)
  assert.throws(() => importPaymentGo(data, sample()))
  assert.equal((await request(route)).status, 503)
  assert.deepEqual(readdirSync(real), [])
  unlinkSync(workspace)
  importPaymentGo(data, sample())
  chmodSync(file, 0o644)
  assert.equal((await request(route)).status, 503)
  chmodSync(file, 0o600)
  const other = join(real, 'other')
  linkSync(file, other)
  assert.equal((await update(route)).status, 503)
  unlinkSync(file)
  symlinkSync(other, file)
  assert.equal((await request(route)).status, 503)
  assert.equal((await update(route)).status, 503)
  assert.throws(() => importPaymentGo(data, sample()))
  assert.equal(JSON.parse(readFileSync(other)).revision, 1)
})
