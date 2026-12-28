// On-demand, single-account host. This owns only its isolated local relay,
// registered Bot files and Board. No production discovery or background job.
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { ensureBotIdentity } from '../../peer-bot-sdk/src/human-identity.mjs'
import { assertNotSymlinkSync, hardenWindowsAclSync, isWindows, privateEntry, privateSqlitePath } from '../lib/fs-security.mjs'
import { createRelay } from '../lib/http.mjs'
import { loadIdentity } from '../lib/key-file.mjs'
import { isTechnicalRuntime } from '../lib/role-mailbox.mjs'
import { connect } from '../web/client.js'
import { publicIdentity } from '../web/identity.js'
import { createLocalTeam } from './local-team.mjs'
import { openBotBoard } from './store.mjs'

const schema = 'peernode.local-service/1'
const boardFiles = ['bot-board.sqlite', 'local-team.sqlite']
const occupied = new Set()
const label = value => typeof value === 'string' && value.trim() === value &&
  /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(value)
const normalized = value => value.normalize('NFKC').toLowerCase()
const binding = ({ alias, runtime }) => createHash('sha256').update(JSON.stringify([alias, runtime])).digest('hex')
const keyName = row => binding(row) + '.identity.json'
const origin = row => schema + '/' + binding(row)
const dbPath = (dir, name) => privateSqlitePath(dir, name, check, '需要私有目录', '本机服务文件无效')

class LocalError extends Error {
  constructor(message, code = 'LOCAL_TEAM_INVALID') {
    super(message)
    this.code = code
  }
}
function check(ok, message = '本机服务记录不一致，请核对原实例和身份文件') {
  if (!ok) throw new LocalError(message)
}
function busy() {
  throw new LocalError('此本机协作实例正在使用', 'LOCAL_TEAM_BUSY')
}

function validateAdapters(adapters, authorize, onEvent) {
  check(Array.isArray(adapters) && adapters.length >= 2 && typeof authorize === 'function' &&
    (onEvent === undefined || typeof onEvent === 'function'), '请指定至少两个运行时和逐单授权回调')
  const names = new Set(), aliases = new Set()
  return adapters.map(({ alias, name, runtime, execute, expectedPeerId }) => {
    check(label(alias) && label(runtime) && !isTechnicalRuntime(runtime) &&
      !/^(human|earth|unknown|未登记|weclawbot)$/i.test(runtime) && typeof execute === 'function' &&
      typeof name === 'string' && name.trim() === name && name && name.length <= 40 &&
      !/[\p{Cc}\p{Cs}]/u.test(name), '本机助手登记参数无效')
    check(!aliases.has(normalized(alias)) && !names.has(normalized(name)), '助手别名或显示名重复')
    aliases.add(normalized(alias))
    names.add(normalized(name))
    return { alias, name, runtime, execute, expectedPeerId }
  })
}

function privateDirectory(path, create = false) {
  if (create) {
    mkdirSync(path, { mode:0o700 })
    if (isWindows) hardenWindowsAclSync(path, { isDir:true })
  }
  const stat = assertNotSymlinkSync(path, { allowMissing:false, expectDir:true })
  privateEntry(stat, path, check, '请使用本人私有的本机服务目录')
}

// Refuse foreign trees and SQLite sidecar links before opening any database.
// Do not infer a fresh installation from a missing registry or key file.
function inspect(path, files, directories = []) {
  privateDirectory(path)
  const entries = new Set(readdirSync(path))
  for (const name of [...files, ...directories]) check(entries.has(name))
  for (const name of entries) {
    if (directories.includes(name)) continue
    check(files.includes(name) || files.some(file =>
      file.endsWith('.sqlite') && ['-wal','-shm','-journal'].some(suffix => name === file + suffix)))
    const file = join(path, name)
    const info = assertNotSymlinkSync(file, { allowMissing:false })
    check(info.isFile() && info.nlink === 1)
    privateEntry(info, file, check, '需要私有的本机服务文件')
  }
}

function claim(home, existingOnly) {
  for (let path = home; dirname(path) !== path; path = dirname(path)) {
    // macOS system aliases precede temporary roots returned by os.tmpdir().
    if (process.platform === 'darwin' && ['/tmp', '/var'].includes(path) && realpathSync(path) === '/private' + path) break
    assertNotSymlinkSync(path, { expectDir:true })
  }
  const exists = assertNotSymlinkSync(home, { expectDir:true })
  if (exists) {
    privateDirectory(home)
    if (occupied.has(realpathSync(home))) busy()
  }
  const fresh = !exists || readdirSync(home).length === 0
  check(!existingOnly || !fresh, '未找到已有本机 Bot 实例，未创建新身份')
  if (!fresh) inspect(home, ['owner.sqlite','bindings.sqlite'], ['identities','relay','board'])
  const lock = new DatabaseSync(dbPath(home, 'owner.sqlite'))
  const canonical = realpathSync(home)
  try {
    // Hold the transaction on a separate file. Registration and Board changes
    // commit independently and a crashed process leaves no stale PID file.
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
    if (fresh) inspect(home, ['owner.sqlite'])
    occupied.add(canonical)
    return { fresh, release() { lock.close(); occupied.delete(canonical) } }
  } catch (err) {
    lock.close()
    if (err.errcode === 5 || err.errcode === 6) busy()
    throw err
  }
}

function verifyRelay(file, serverId, rows, identities) {
  const db = new DatabaseSync(file, { readOnly:true })
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    check(serverId && db.prepare("SELECT value FROM settings WHERE key='id'").get()?.value === serverId)
    check(db.prepare('SELECT count(*) AS total FROM nodes').get().total === rows.length)
    const find = db.prepare("SELECT id,name,kind,origin,identity,json_extract(profile,'$.runtime') AS runtime FROM nodes WHERE id=?")
    for (const row of rows) {
      const node = find.get(row.id)
      check(node?.kind === 'bot' && node.name === row.name && node.origin === origin(row) &&
        node.runtime === row.runtime && isDeepStrictEqual(JSON.parse(node.identity), publicIdentity(identities.get(row.alias))))
    }
  } finally { db.close() }
}

// Both files can be valid PeerNode databases yet belong to another host.
// Only a brand new instance may write its marker. On resume check the marker
// before either the Board or the dispatch ledger can open for writing.
function bindBoard(directory, serverId, fresh) {
  for (const file of boardFiles) {
    const db = new DatabaseSync(join(directory, file), { readOnly:!fresh })
    try {
      db.exec('PRAGMA trusted_schema=OFF')
      if (fresh) {
        db.exec('CREATE TABLE local_instance (schema TEXT PRIMARY KEY, serverId TEXT NOT NULL, file TEXT NOT NULL) STRICT')
        db.prepare('INSERT INTO local_instance VALUES(?,?,?)').run(schema, serverId, file)
      }
      const row = db.prepare('SELECT serverId, file FROM local_instance WHERE schema=?').get(schema)
      check(row?.serverId === serverId && row.file === file, '看板或派单记录与本机实例不一致')
    } finally { db.close() }
  }
}

async function restore(home, registry, fresh, adapters) {
  const keys = join(home, 'identities')
  const identities = new Map()
  if (fresh) {
    privateDirectory(keys, true)
    registry.exec(`
      CREATE TABLE instance (schema TEXT PRIMARY KEY, serverId TEXT NOT NULL) STRICT;
      CREATE TABLE members (alias TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        runtime TEXT NOT NULL, id TEXT NOT NULL UNIQUE) STRICT;
    `)
    return { identities }
  }
  const serverId = registry.prepare('SELECT serverId FROM instance WHERE schema=?').get(schema)?.serverId
  const rows = registry.prepare('SELECT alias,name,runtime,id FROM members').all()
  check(serverId && rows.length >= 2)
  inspect(keys, rows.map(keyName))
  inspect(join(home, 'relay'), ['relay.sqlite'])
  inspect(join(home, 'board'), boardFiles)
  bindBoard(join(home, 'board'), serverId, false)
  for (const row of rows) {
    const key = await loadIdentity(join(keys, keyName(row)))
    check(key.id === row.id)
    identities.set(row.alias, key)
    for (const requested of adapters) {
      if (normalized(row.alias) === normalized(requested.alias) || normalized(row.name) === normalized(requested.name)) {
        check(requested.alias === row.alias && requested.name === row.name && requested.runtime === row.runtime,
          '旧别名、显示名和运行时必须与原登记一致')
      }
    }
  }
  verifyRelay(join(home, 'relay', 'relay.sqlite'), serverId, rows, identities)
  return { serverId, identities }
}

async function register(home, registry, adapters, previous, relay, invite, existingOnly) {
  const members = [], clients = []
  let { serverId, identities } = previous
  for (const adapter of adapters) {
    const { alias, name, runtime } = adapter
    let identity = identities.get(alias)
    const existing = !!identity
    if (!existing) {
      const file = join(home, 'identities', keyName(adapter))
      check(!assertNotSymlinkSync(file))
      const generated = await ensureBotIdentity(file)
      if (isWindows) hardenWindowsAclSync(file)
      identity = await loadIdentity(file)
      check(identity.id === generated.id)
    }
    const client = await connect(relay.url, identity)
    if (!serverId) {
      serverId = client.info.serverId
      registry.prepare('INSERT INTO instance VALUES(?,?)').run(schema, serverId)
    }
    check(client.info.inviteRequired && client.info.serverId === serverId)
    if (!existing) {
      const joined = await client.join({ name, kind:'bot', runtime, origin:origin(adapter), invite })
      check(joined.created === true)
      registry.prepare('INSERT INTO members VALUES(?,?,?,?)').run(alias, name, runtime, identity.id)
    }
    // Never call join() on an existing identity. It could overwrite runtime.
    const { node } = await client.call({ op:'self' })
    check(node.id === identity.id && node.name === name && node.kind === 'bot' &&
      node.runtime === runtime && node.origin === origin(adapter))
    clients.push(client)
    members.push({ ...adapter, identity })
  }
  if (!existingOnly) for (const client of clients) {
    for (const peer of clients) {
      if (peer !== client) await client.call({ op:'meet', target:peer.id })
    }
  }
  return { members, serverId }
}

export async function openLocalService({ home = join(homedir(), '.peernode', 'local-team'), adapters, authorize, onEvent, existingOnly = false }) {
  let owner, registry, relay, team, closing
  async function release() {
    try { await team?.close() }
    finally {
      try { await relay?.close() }
      finally {
        try { registry?.close() }
        finally { owner?.release() }
      }
    }
  }
  function close() { return closing ??= release() }
  try {
    const entries = validateAdapters(adapters, authorize, onEvent)
    check(typeof home === 'string' && isAbsolute(home) && !home.split(/[\\/]/).includes('..') &&
      resolve(home) !== dirname(resolve(home)), '请指定本机专用的私有绝对路径')
    home = resolve(home)
    check(typeof existingOnly === 'boolean', '请核对已有 Bot 模式')
    owner = claim(home, existingOnly || entries.some(a => a.expectedPeerId !== undefined))
    registry = new DatabaseSync(dbPath(home, 'bindings.sqlite'))
    registry.exec('PRAGMA trusted_schema=OFF')
    const previous = await restore(home, registry, owner.fresh, entries)
    for (const {alias,expectedPeerId} of entries) {
      const enrolled = previous.identities.get(alias)
      check(!existingOnly || enrolled, '未找到指定的已有 Bot，未登记新别名')
      check(expectedPeerId === undefined || (enrolled && enrolled.id === expectedPeerId), '已有 Bot 地址与绑定不匹配')
    }
    const directory = join(home, 'relay'), boardDirectory = join(home, 'board')
    dbPath(directory, 'relay.sqlite')
    openBotBoard({ directory:boardDirectory }).close()
    const invite = randomBytes(32).toString('base64url')
    relay = await createRelay({ directory, port:0, mcpUpstream:'', invite })
    const { members, serverId } = await register(home, registry, entries, previous, relay, invite, existingOnly)
    registry.close()
    registry = null
    team = await createLocalTeam({ server:relay.url, directory:boardDirectory, members, authorize, onEvent })
    if (owner.fresh) bindBoard(boardDirectory, serverId, true)
    const roster = Object.freeze(members.map(({ alias, name, runtime, identity }) =>
      Object.freeze({ alias, name, runtime, id:identity.id })))
    return Object.freeze({ ask:team.ask, close, boardDirectory, roster })
  } catch (err) {
    await close()
    if (err instanceof LocalError) throw err
    throw new LocalError('无法核验本机实例、私有存储或成员登记')
  }
}
