// Host-only observation. Supply an already trusted, read-only native index.
// This module never opens a profile, loads a chat or writes a creation edge.
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'

const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value)
const time = value => Number.isSafeInteger(value) && value > 0
const conflict = () => { throw Error('CODEX_CREATION_CONFLICT') }
const columns = (db, table) => new Set(
  db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(c => c.name),
)

/**
 * An expected native child and its direct parent must agree with both pieces
 * of Codex provenance. Never infer a creator from a name, role, membership,
 * relay issuer, inherited messages or a matching workspace alone. The caller
 * must already have verified the account to which this index belongs.
 */
export function codexCreation(db, { workspace, sessionId, parentSessionId }) {
  if (parentSessionId == null) return null
  if (!id(sessionId) || !id(parentSessionId) || sessionId === parentSessionId ||
    typeof workspace !== 'string' || !isAbsolute(workspace) || workspace.length > 4096 ||
    /[\p{Cc}\p{Cs}]/u.test(workspace) || workspace.split(/[\\/]/).some(p => p === '.' || p === '..')) {
    conflict()
  }
  const threads = columns(db, 'threads')
  const edges = columns(db, 'thread_spawn_edges')
  if (!['id', 'cwd', 'archived', 'source', 'created_at_ms', 'creator_user_id', 'creator_account_id']
    .every(k => threads.has(k)) || !edges.has('child_thread_id') || !edges.has('parent_thread_id')) return null

  // A single snapshot checks all edges before filtering by parent. Keep
  // account values and the rest of the source object inside SQLite.
  const [row, extra] = db.prepare(`
    SELECT c.id child, p.id parent, e.parent_thread_id edgeParent,
      CASE WHEN json_valid(c.source)
        THEN json_extract(c.source, '$.subagent.thread_spawn.parent_thread_id')
      END AS sourceParent,
      c.cwd childCwd, p.cwd parentCwd,
      c.created_at_ms created, p.created_at_ms parentCreated,
      c.archived=0 AND p.archived=0
        ${threads.has('archived_at') ? 'AND c.archived_at IS NULL AND p.archived_at IS NULL' : ''}
        AS live,
      CASE WHEN typeof(c.creator_user_id)='text' AND typeof(c.creator_account_id)='text'
             AND typeof(p.creator_user_id)='text' AND typeof(p.creator_account_id)='text'
             AND length(trim(c.creator_user_id)) > 0 AND length(trim(c.creator_account_id)) > 0
             AND length(trim(p.creator_user_id)) > 0 AND length(trim(p.creator_account_id)) > 0
        THEN c.creator_user_id=p.creator_user_id COLLATE BINARY
          AND c.creator_account_id=p.creator_account_id COLLATE BINARY
      END AS sameAccount
    FROM threads c
    LEFT JOIN thread_spawn_edges e ON e.child_thread_id=c.id
    LEFT JOIN threads p ON p.id=?
    WHERE c.id=? LIMIT 2
  `).all(parentSessionId, sessionId)
  if (!row) return null
  if (extra || row.child !== sessionId || row.childCwd !== workspace ||
    (row.parent != null && (row.parent !== parentSessionId || row.parentCwd !== workspace)) ||
    (row.edgeParent != null && row.edgeParent !== parentSessionId) ||
    (row.sourceParent != null && row.sourceParent !== parentSessionId) || row.sameAccount === 0) conflict()
  if (!row.live || row.sameAccount !== 1 || !row.edgeParent || !row.sourceParent ||
    !time(row.created) || !time(row.parentCreated)) return null
  if (row.created < row.parentCreated) conflict()
  // Equal timestamps cannot establish order. Match the core's clock tolerance.
  if (row.created === row.parentCreated || row.created > Date.now() + 30_000) return null
  const evidenceRef = createHash('sha256').update(JSON.stringify([
    'peer-node/codex.spawn/1', workspace, sessionId, parentSessionId, row.created, row.parentCreated,
  ])).digest('hex')
  return Object.freeze({
    runtime: 'codex', workspace, sessionId, parentSessionId, created: row.created,
    evidenceRef, source: 'codex.spawn',
  })
}
