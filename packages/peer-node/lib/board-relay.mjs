// Only a new, signed boardMail opens a stream. Its private letter establishes
// the two principals. Progress is not mail, a receipt, or permission to work.
import { validateSealed } from '../web/identity.js'
import { check, field } from './store.mjs'
import { messageFlags } from './role-evidence.mjs'
import { isTechnicalRuntime } from './role-mailbox.mjs'

const maxEvents = 512
const uuid = value => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
const indexes = new WeakMap()

export function installBoardRelay(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS board_streams (
      message TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      target TEXT NOT NULL REFERENCES nodes(id), runtime TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS board_events (
      message TEXT NOT NULL REFERENCES board_streams(message) ON DELETE CASCADE,
      revision INTEGER NOT NULL, eventId TEXT NOT NULL, at INTEGER NOT NULL, sealed TEXT NOT NULL,
      PRIMARY KEY(message,revision), UNIQUE(message,eventId)
    ) STRICT;
  `)
}

// Some read-only views open the base message store without installing the
// relay. Cache the prepared lookup only once the optional table exists.
export function boardIndex(db) {
  if (!indexes.has(db) && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='board_streams'").get()) {
    indexes.set(db, db.prepare('SELECT runtime FROM board_streams WHERE message=?'))
  }
  return indexes.get(db)
}

export function boardInboxFilter(db, only = false) {
  if (!boardIndex(db)) return only ? '0' : '1'
  const member = 'EXISTS (SELECT 1 FROM board_streams b WHERE b.message=m.id)'
  return only ? member : 'NOT ' + member
}

function checkTarget(db, target, runtime) {
  check(typeof target === 'string' && typeof runtime === 'string' && runtime.trim() === runtime &&
    runtime && !/^(human|earth|unknown|未登记|weclawbot|真实世界 · 地球)$/i.test(runtime) &&
    !isTechnicalRuntime(runtime), '需要已登记的执行助手')
  const row = db.prepare("SELECT json_extract(profile,'$.runtime') AS runtime FROM nodes WHERE id=? AND kind='bot'").get(target)
  check(row?.runtime === runtime, '收件助手的运行时不匹配', 409)
}

// Runs inside the same transaction as send() and the signature nonce check.
// It is impossible to opt a previous private conversation into tracking.
export function boardMail(db, sender, body, now, send) {
  const { to, runtime } = body
  const requestId = field(body.requestId, '发送编号', 100, true)
  check(body.mode === 'private' && Array.isArray(to) && to.length === 1 && body.parentId == null &&
    body.cardId == null && body.helpDomain == null && !Object.keys(messageFlags(requestId)).length &&
    !requestId.startsWith('pn-wake-'), '看板只支持一对一的新派单')
  checkTarget(db, to[0], runtime)
  const result = send(db, sender, body, now)
  if (result.duplicate) {
    check(result.message.boardRuntime === runtime, '此编号已有其他用途', 409)
    return result
  }
  db.prepare('INSERT INTO board_streams(message,target,runtime) VALUES(?,?,?)')
    .run(result.message.id, to[0], runtime)
  result.message.boardRuntime = runtime
  return result
}

function append(db, stream, body, now) {
  const { messageId, eventId, revision, sealed } = body
  check(Number.isSafeInteger(revision) && revision > 0 && revision <= maxEvents && uuid(eventId),
    '看板进度编号无效或超过上限')
  checkTarget(db, stream.target, stream.runtime)
  try { validateSealed(sealed, [stream.target, stream.sender]) }
  catch { check(false, '进度密文或参与者不匹配') }
  check(sealed.ciphertext.length <= 44000, '进度密文过长')
  // Fresh encryption is randomized. On retry the client needs the ORIGINAL
  // envelope and acceptance time to verify the event, never an overwrite.
  const prior = db.prepare('SELECT revision, at, sealed FROM board_events WHERE message=? AND eventId=?')
    .get(messageId, eventId)
  if (prior) {
    check(prior.revision === revision, '进度编号已用于其他版本', 409)
    return { messageId, revision, eventId, duplicate: true, at: prior.at, sealed: JSON.parse(prior.sealed) }
  }
  check(!stream.closed && revision === stream.revision + 1, '进度已关闭或版本不连续', 409)
  db.prepare('INSERT INTO board_events(message,revision,eventId,at,sealed) VALUES(?,?,?,?,?)')
    .run(messageId, revision, eventId, now, JSON.stringify(sealed))
  db.prepare('UPDATE board_streams SET revision=? WHERE message=?').run(revision, messageId)
  return { messageId, revision, eventId, duplicate: false }
}

export function boardOperation(db, actor, body, now) {
  const { op, messageId } = body
  const extra = op === 'boardPush' ? ['eventId', 'revision', 'sealed'] : op === 'boardPull' ? ['after', 'limit'] : []
  check(uuid(messageId) && Object.keys(body).every(k => ['op', 'session', 'messageId', ...extra].includes(k)),
    '看板请求无效')
  const row = db.prepare(`SELECT m.sender, b.target, b.runtime, b.revision, b.closed
    FROM board_streams b JOIN messages m ON m.id=b.message
    WHERE b.message=? AND (m.sender=? OR b.target=?)`).get(messageId, actor, actor)
  check(row, '派单不存在或不可见', 404)
  const stream = { messageId, ...row, closed: Boolean(row.closed) }
  if (op === 'boardInfo') return stream
  if (op === 'boardClose') {
    db.prepare('UPDATE board_streams SET closed=1 WHERE message=? AND closed=0').run(messageId)
    return { ...stream, closed: true }
  }
  if (op === 'boardPush') {
    check(actor === stream.target, '仅执行助手可上报', 403)
    return append(db, stream, body, now)
  }
  check(op === 'boardPull' && actor === stream.sender, '仅派单方可取回进度', 403)
  const { after = 0, limit = 50 } = body
  check(Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(limit) &&
    limit > 0 && limit <= 50, '看板分页参数无效')
  const events = db.prepare(`SELECT revision, eventId, at, sealed FROM board_events
    WHERE message=? AND revision>? ORDER BY revision LIMIT ?`).all(messageId, after, limit)
  return { ...stream, events: events.map(e => ({ ...e, sealed: JSON.parse(e.sealed) })) }
}
