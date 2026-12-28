// One private store per local operating-system account. No path, signing key,
// raw dialogue, request body or cross-account switch belongs in the HTTP API.
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { peerEnv } from '../lib/env.mjs'
import { privateSqlitePath } from '../lib/fs-security.mjs'
import { isTechnicalRuntime, signedBotId } from '../lib/role-mailbox.mjs'
import { atomic, check, field } from '../lib/store.mjs'
import { boardJournal, incomingStep } from './journal.mjs'
import { advance, boardMessages, validateCall } from './model.mjs'
export { boardTools } from './model.mjs'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  }
  return value
}

function open(directory) {
  check(typeof directory === 'string' && isAbsolute(directory), '需要独立的绝对路径')
  const file = privateSqlitePath(directory, 'bot-board.sqlite', check, '任务看板目录应为本人私有', '任务看板文件无效')
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout=2500; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;')
    db.exec(`
      CREATE TABLE IF NOT EXISTS board_clock (
        id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO board_clock VALUES(1, 0);
      CREATE TABLE IF NOT EXISTS board_bots (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, runtime TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), revision INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS board_cards (
        bid TEXT NOT NULL REFERENCES board_bots(id), task TEXT NOT NULL, updated INTEGER NOT NULL,
        document TEXT NOT NULL, PRIMARY KEY(bid,task)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS board_recent ON board_cards(updated DESC, bid, task);
      CREATE TABLE IF NOT EXISTS board_paused (
        bid TEXT NOT NULL, task TEXT NOT NULL, PRIMARY KEY(bid,task),
        FOREIGN KEY(bid,task) REFERENCES board_cards(bid,task)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS board_steps (
        bid TEXT NOT NULL, task TEXT NOT NULL, revision INTEGER NOT NULL, request TEXT NOT NULL,
        fingerprint TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, percent INTEGER,
        summary TEXT NOT NULL, PRIMARY KEY(bid,task,revision), UNIQUE(bid,request),
        FOREIGN KEY(bid,task) REFERENCES board_cards(bid,task)
      ) STRICT;
    `)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

const publicBot = bot => ({ ...bot, enabled: Boolean(bot.enabled) })
const allowed = ({ id, expectedRevision, enabled }) => typeof id === 'string' &&
  /^b_[a-f0-9]{64}$/.test(id) && Number.isSafeInteger(expectedRevision) &&
  expectedRevision > 0 && typeof enabled === 'boolean'

export function openBotBoard({
  directory = peerEnv('PEERNODE_BOARD_DIR') || join(homedir(), '.peernode', 'board'),
} = {}) {
  const db = open(directory)
  const journal = boardJournal(db)
  const botById = db.prepare('SELECT * FROM board_bots WHERE id=?')
  const bump = db.prepare('UPDATE board_clock SET revision=revision+1 WHERE id=1')
  const steps = db.prepare(`SELECT revision,at,state,percent,summary FROM board_steps
    WHERE bid=? AND task=? ORDER BY revision DESC LIMIT ?`)
  const history = (task, limit) => steps.all(task.bid, task.taskId, limit).reverse()
  const read = db.prepare('SELECT document FROM board_cards WHERE bid=? AND task=?')

  function snapshot(since) {
    // A reader sees one generation of the directory, cards and history.
    db.exec('BEGIN')
    try {
      const { revision } = db.prepare('SELECT revision FROM board_clock WHERE id=1').get()
      if (revision === since) return { revision, unchanged: true }
      const bots = db.prepare('SELECT * FROM board_bots ORDER BY name,id').all().map(publicBot)
      const rows = db.prepare(`SELECT c.document,p.task IS NOT NULL AS paused
        FROM board_cards AS c LEFT JOIN board_paused AS p USING(bid,task)
        ORDER BY c.updated DESC,c.bid,c.task LIMIT 501`).all()
      const tasks = rows.slice(0, 500).map(row => {
        const task = JSON.parse(row.document)
        return { ...task, history: history(task, 12), trackingPaused: Boolean(row.paused) }
      })
      return { revision, bots, tasks, truncated: rows.length > tasks.length }
    } finally {
      db.exec('ROLLBACK')
    }
  }

  // This method is only given to the local account's settings route. A Bot's
  // tool surface below cannot grant permissions, including its own.
  function configure(command) {
    check(allowed(command), '看板设置无效')
    const { id, enabled, expectedRevision } = command
    atomic(db, () => {
      const old = botById.get(id)
      check(old && old.revision === expectedRevision, '助手设置已更新', 409)
      if (Boolean(old.enabled) === enabled) return
      // Stopping collection does not stop work. The last report stays
      // historical until this exact card receives a fresh, non-replayed write.
      if (!enabled) db.prepare(`INSERT OR IGNORE INTO board_paused (bid,task)
        SELECT bid,task FROM board_cards WHERE bid=? AND
        json_extract(document, '$.state') NOT IN ('done','cancelled')`).run(id)
      db.prepare('UPDATE board_bots SET enabled=?,revision=revision+1 WHERE id=?').run(+enabled, id)
      bump.run()
    })
    return snapshot()
  }

  function call(id, name, args, incoming = false, scope) {
    validateCall(name, args)
    return atomic(db, () => {
      check(botById.get(id)?.enabled === 1, '自动维护任务看板已关闭', 403)
      // Undefined is the authenticated host or its own single-Bot MCP.
      // An ordinary conversation gets null; a dedicated turn gets one pinned card.
      const ordinary = scope === null
      if (scope !== undefined && !ordinary) {
        check(args.taskId === scope && ['peernode_board_get', 'peernode_board_update'].includes(name) &&
          journal.direction(id, scope) === 'publish', '只能处理当前派单', 403)
      }
      if (name === 'peernode_board_list') {
        const filter = ordinary ? `AND NOT EXISTS (SELECT 1 FROM board_links l
          WHERE l.bid=c.bid AND l.task=c.task)` : ''
        const rows = db.prepare(`SELECT document FROM board_cards c WHERE c.bid=? ${filter}
          ORDER BY updated DESC,task LIMIT ? OFFSET ?`).all(id, args.limit ?? 50, args.offset ?? 0)
        return { items: rows.map(row => JSON.parse(row.document)), messages: [] }
      }
      if (ordinary) check(!journal.direction(id, args.taskId), '请通过原派单处理跨端任务', 403)
      const row = read.get(id, args.taskId)
      const old = row && JSON.parse(row.document)
      const response = (task, full, duplicate = false) => ({
        taskId: task.taskId, revision: task.revision, task, duplicate, messages: boardMessages(task, full),
      })
      if (name === 'peernode_board_get') {
        check(old, '任务不存在', 404)
        return { ...response(old, true), history: history(old, 100) }
      }
      const fingerprint = digest([name, canonical(args)])
      const dupe = db.prepare('SELECT fingerprint FROM board_steps WHERE bid=? AND request=?').get(id, args.requestId)
      if (dupe) {
        check(old && dupe.fingerprint === fingerprint, '请求编号已用于其他内容', 409)
        return response(old, true, true)
      }
      const create = name === 'peernode_board_create'
      if (create) check(!old, '任务已存在', 409)
      else check(old, '任务不存在', 404)
      const task = advance(id, old, args, Date.now())
      journal.commit(task, incoming)
      db.prepare(`INSERT INTO board_cards (bid,task,updated,document) VALUES (?,?,?,?)
        ON CONFLICT(bid,task) DO UPDATE SET updated=excluded.updated, document=excluded.document`)
        .run(id, task.taskId, task.updated, JSON.stringify(task))
      db.prepare(`INSERT INTO board_steps (bid,task,revision,request,fingerprint,at,state,percent,summary)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id, task.taskId, task.revision, args.requestId, fingerprint,
          task.updated, task.state, task.percent, task.summary)
      db.prepare('DELETE FROM board_paused WHERE bid=? AND task=?').run(id, task.taskId)
      bump.run()
      return response(task, create)
    })
  }

  // Called only by a trusted host after a signed self check. A display name is
  // mutable; relay, peer and harness jointly identify the privilege boundary.
  function bind({ serverId, peerId, runtime, name }, scope) {
    runtime = field(runtime, '运行时', 100, true)
    name = field(name, '助手名称', 100, true)
    check(!/^(earth|human|unknown|未登记)$/i.test(runtime) && !isTechnicalRuntime(runtime), '需要已核验的助手')
    const id = 'b_' + digest([signedBotId(serverId, peerId), runtime])
    atomic(db, () => {
      const prior = botById.get(id)
      if (prior?.name === name) return
      if (prior) db.prepare('UPDATE board_bots SET name=?, revision=revision+1 WHERE id=?').run(name, id)
      else db.prepare('INSERT INTO board_bots (id,name,runtime,revision) VALUES (?,?,?,1)').run(id, name, runtime)
      bump.run()
    })
    return Object.freeze({
      id,
      get enabled() { return botById.get(id)?.enabled === 1 },
      get revision() { return botById.get(id)?.revision },
      call: (tool, args) => call(id, tool, args, false, scope),
    })
  }

  // Kept off the Bot tool surface. Only the host holding a verified dispatch
  // and the corresponding signed client can attach a journal.
  function link({ actor, taskId, sender, direction, requester }) {
    const bot = bind(actor)
    const state = journal.link({ bid: bot.id, taskId, sender, direction, runtime: actor.runtime })
    return {
      bot, ...state,
      closeProjection: () => atomic(db, () => {
        const task = state.current()
        if (!task?.remote || task.remote.closed || ['cancelled','done'].includes(task.state)) return
        task.remote.closed = true
        db.prepare('UPDATE board_cards SET document=? WHERE bid=? AND task=?')
          .run(JSON.stringify(task), bot.id, taskId)
        db.prepare('INSERT OR IGNORE INTO board_paused VALUES(?,?)').run(bot.id, taskId)
        bump.run()
      }),
      apply: event => {
        const [name, args] = incomingStep(taskId, event, requester)
        return call(bot.id, name, args, true)
      },
    }
  }

  return { bind, link, snapshot, configure, close() { if (db.isOpen) db.close() } }
}
