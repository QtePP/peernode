import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openLocalService } from '../board/local-service.mjs'
import { openBotBoard } from '../board/store.mjs'
import { connect } from '../web/client.js'
import { createIdentity } from '../web/identity.js'

const request = { from:'codex', to:'claude', ref:'local-1', title:'复核清单', text:'PRIVATE_REQUEST' }
const adapter = (alias, name, runtime, execute) => ({ alias, name, runtime, execute })

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'pn-local-service-'))
  const home = join(root, 'team')
  const calls = [], events = [], instances = []
  async function execute(turn) {
    calls.push(turn)
    return { summary:'完成', result:'核对完毕', reply:'PRIVATE_REPLY' }
  }
  const adapters = [adapter('codex', '代码助手', 'Codex', execute), adapter('claude', '复核助手', 'Claude Code', execute)]
  async function open(overrides) {
    const service = await openLocalService({ home, adapters, authorize:async () => true,
      onEvent:event => events.push(event), ...overrides })
    instances.push(service)
    return service
  }
  t.after(async () => {
    await Promise.all(instances.map(instance => instance.close()))
    await rm(root, { recursive:true, force:true })
  })
  const identities = async () => (await readdir(join(home, 'identities'))).map(name => join(home, 'identities', name))
  return { root, home, adapters, open, calls, events, identities, execute }
}

test('a private ephemeral relay uses independent identities, requires an invite and resumes the same thread', async t => {
  const { home, adapters, open, calls, events, identities, execute } = await setup(t)
  const original = globalThis.fetch
  const servers = new Set()
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    servers.add(new URL(url).origin)
    return original(url, init)
  })
  const first = await open()
  assert.deepEqual(Object.keys(first).sort(), ['ask','boardDirectory','close','roster'])
  assert.equal(first.boardDirectory, join(home, 'board'))
  const { roster } = first
  assert.equal(roster.length, 2)
  assert.ok(Object.isFrozen(roster))
  for (const [index, row] of roster.entries()) {
    const { alias, name, runtime } = adapters[index]
    assert.deepEqual(row, { alias, name, runtime, id:row.id })
    assert.match(row.id, /^n_[\w-]{43}$/)
    assert.ok(Object.isFrozen(row))
  }
  assert.notEqual(roster[0].id, roster[1].id)
  assert.equal(servers.size, 1)
  const [server] = servers
  assert.match(server, /^http:\/\/127\.0\.0\.1:\d+$/)
  const outsider = await connect(server, await createIdentity())
  assert.equal(outsider.info.inviteRequired, true)
  await assert.rejects(outsider.join({ name:'第三方', runtime:'DSH', origin:'test', kind:'bot' }))
  const result = await first.ask(request)
  assert.equal(result.reply, 'PRIVATE_REPLY')
  assert.equal(result.duplicate, false)
  await Promise.all([first.close(), first.close()])
  await assert.rejects(first.ask(request))
  await assert.rejects(fetch(server + '/health'))
  const again = await open({ adapters:[...adapters].reverse() })
  assert.deepEqual(again.roster, [...roster].reverse())
  assert.deepEqual(await again.ask(request), { ...result, duplicate:true })
  assert.equal(calls.length, 1)
  assert.doesNotMatch(JSON.stringify([events, first, again]), /PRIVATE_|invite|signPrivate|boxPrivate|BEGIN PRIVATE/)
  const board = openBotBoard({ directory:again.boardDirectory })
  try { assert.equal(board.snapshot().tasks.length, 1) } finally { board.close() }
  await again.close()
  const extended = await open({ adapters:[...adapters, adapter('dsh', '第三助手', 'DSH', execute)] })
  assert.deepEqual(extended.roster.slice(0, 2), roster)
  assert.equal((await extended.ask({ ...request, from:'dsh', ref:'local-2' })).duplicate, false)
  await extended.close()
  const files = await identities()
  assert.equal(files.length, 3)
  if (process.platform !== 'win32') {
    for (const path of [home, ...files, join(home, 'relay', 'relay.sqlite'), join(home, 'bindings.sqlite')]) {
      assert.equal((await lstat(path)).mode & 0o077, 0)
    }
  }
  assert.doesNotMatch((await readFile(join(home, 'bindings.sqlite'))).toString(), /PRIVATE_|signPrivate|boxPrivate/)
})

test('reject duplicate names and aliases, missing authorization, changed runtime or identity substitution', async t => {
  const { home, open, adapters, identities } = await setup(t)
  const [first, second] = adapters
  await assert.rejects(open({ authorize:undefined }))
  for (const change of [{ name:first.name }, { alias:'CODEX' }, { execute:null }, { runtime:'host' }]) {
    await assert.rejects(open({ adapters:[first, { ...second, ...change }] }))
  }
  await assert.rejects(lstat(home), { code:'ENOENT' })
  const service = await open()
  await service.close()
  for (const change of [{ name:'重命名' }, { alias:'other' }, { runtime:'Antigravity' }]) {
    await assert.rejects(open({ adapters:[first, { ...second, ...change }] }))
  }
  const [a, b] = await identities()
  const backup = join(home, '..', 'saved-identity.json')
  await rename(a, backup)
  await assert.rejects(open())
  await assert.rejects(lstat(a), { code:'ENOENT' })
  await rename(b, a)
  await rename(backup, b)
  await assert.rejects(open())
  await rename(b, backup)
  await rename(a, b)
  await rename(backup, a)
  const recovered = await open()
  assert.deepEqual(recovered.roster, service.roster)
})

test('reject foreign or damaged relay state before registration can repair or replace the original records', async t => {
  const { home, open } = await setup(t)
  const service = await open()
  await service.close()
  const file = join(home, 'relay', 'relay.sqlite')
  const relay = new DatabaseSync(file)
  const setServer = relay.prepare("UPDATE settings SET value=? WHERE key='id'")
  const { value:serverId } = relay.prepare("SELECT value FROM settings WHERE key='id'").get()
  try {
    setServer.run(crypto.randomUUID())
    await assert.rejects(open())
    setServer.run(serverId)
    const target = service.roster[1].id
    relay.prepare("UPDATE nodes SET profile=json_set(profile,'$.runtime','DSH') WHERE id=?").run(target)
    await assert.rejects(open())
    assert.equal(relay.prepare("SELECT json_extract(profile,'$.runtime') AS r FROM nodes WHERE id=?").get(target).r, 'DSH')
    relay.exec('PRAGMA foreign_keys=OFF')
    relay.prepare('DELETE FROM nodes WHERE id=?').run(target)
    await assert.rejects(open())
    assert.equal(relay.prepare('SELECT COUNT(*) AS n FROM nodes').get().n, 1)
  } finally { relay.close() }
})

test('refuse existing unrelated storage, shared permissions, symlinks, missing bindings and non-absolute paths', async t => {
  const { root, home, open, identities } = await setup(t)
  await assert.rejects(open({ home:'relative' }))
  const other = join(root, 'other')
  await mkdir(other, { mode:0o700 })
  await writeFile(join(other, 'relay.sqlite'), 'unrelated')
  await assert.rejects(open({ home:other }))
  assert.deepEqual(await readdir(other), ['relay.sqlite'])
  if (process.platform !== 'win32') {
    const link = join(root, 'alias')
    await symlink(other, link)
    await assert.rejects(open({ home:link }))
    await assert.rejects(open({ home:join(link, 'child') }))
    await mkdir(home, { mode:0o700 })
    await chmod(home, 0o755)
    await assert.rejects(open())
    await chmod(home, 0o700)
  }
  const service = await open()
  await service.close()
  if (process.platform !== 'win32') {
    const [key] = await identities()
    await chmod(key, 0o644)
    await assert.rejects(open())
    await chmod(key, 0o600)
    const saved = join(root, 'saved-key')
    await rename(key, saved)
    await symlink(saved, key)
    await assert.rejects(open())
    await rm(key)
    await rename(saved, key)
  }
  await rename(join(home, 'bindings.sqlite'), join(root, 'saved-bindings'))
  await assert.rejects(open())
  await assert.rejects(lstat(join(home, 'bindings.sqlite')), { code:'ENOENT' })
})

test('a second process cannot claim the same instance and the default home ignores production settings', async t => {
  const { root, open } = await setup(t)
  const home = join(root, '.peernode', 'local-team')
  const service = await open({ home })
  await assert.rejects(open({ home }), { code:'LOCAL_TEAM_BUSY' })
  const entry = new URL('../board/local-service.mjs', import.meta.url).href
  const child = async () => {
    const script = `
      import { openLocalService } from ${JSON.stringify(entry)}
      const adapters = ${JSON.stringify(service.roster)}.map(({ alias, name, runtime }) =>
        ({ alias, name, runtime, execute:async () => { throw Error('unused') } }))
      try {
        const instance = await openLocalService({ adapters, authorize:async () => false })
        console.log(JSON.stringify({ directory:instance.boardDirectory, roster:instance.roster }))
        await instance.close()
      } catch (err) { console.log(JSON.stringify({ code:err.code })) }
    `
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script], {
      timeout:15000, env:{ HOME:root, USERPROFILE:root, PATH:process.env.PATH,
        PEERNODE_HOME:join(root, 'foreign'), PEERNODE_BOARD_DIR:join(root, 'foreign'),
        ...(process.platform === 'win32' && { SystemRoot:process.env.SystemRoot }) },
    })
    return JSON.parse(stdout)
  }
  assert.deepEqual(await child(), { code:'LOCAL_TEAM_BUSY' })
  await service.close()
  assert.deepEqual(await child(), { directory:join(home, 'board'), roster:service.roster })
  await assert.rejects(lstat(join(root, 'foreign')), { code:'ENOENT' })
})

test('a Board or delivery ledger from another otherwise valid instance cannot be silently adopted', async t => {
  const { root, open } = await setup(t)
  const own = await open()
  const other = await open({ home:join(root, 'second') })
  await own.ask(request)
  await other.ask({ ...request, ref:'second' })
  await Promise.all([own.close(), other.close()])
  for (const name of ['bot-board.sqlite', 'local-team.sqlite']) {
    const file = join(own.boardDirectory, name)
    const foreign = join(other.boardDirectory, name)
    const saved = join(root, 'saved-' + name)
    await rename(file, saved)
    await rename(foreign, file)
    await assert.rejects(open())
    await rename(file, foreign)
    await rename(saved, file)
  }
  const restored = await open()
  assert.deepEqual(restored.roster, own.roster)
  assert.equal((await restored.ask(request)).duplicate, true)
})

test('existing-only dispatch never creates, substitutes or enrolls a missing identity', async t => {
  const {open, home, adapters, identities, execute, calls} = await setup(t)
  await assert.rejects(open({existingOnly:true}), /已有/)
  await assert.rejects(lstat(home),{code:'ENOENT'})
  const created=await open()
  const before=created.roster
  await created.close()
  const files=await identities()
  const extra=adapter('extra','没有登记','DSH',execute)
  await assert.rejects(open({existingOnly:true,adapters:[adapters[0],extra]}),/已有/)
  await assert.rejects(open({existingOnly:true,adapters:adapters.map(a=>({...a,expectedPeerId:before[0].id}))}))
  assert.deepEqual(await identities(),files)
  assert.equal(calls.length,0)
  const restored=await open({existingOnly:true,adapters:adapters.map((a,i)=>({...a,expectedPeerId:before[i].id}))})
  assert.deepEqual(restored.roster,before)
  const result=await restored.ask(request)
  assert.ok(result.requestAck&&result.responseAck)
  assert.deepEqual(await identities(),files)
  assert.equal(calls.length,1)
})
