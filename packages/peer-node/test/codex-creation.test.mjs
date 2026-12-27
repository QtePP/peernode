// In-memory native index with synthetic, non-account identifiers.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { codexCreation } from '../adapters/codex/creation.mjs'

const workspace = join(tmpdir(), 'codex-creation-fixture')
const target = { workspace, sessionId: 'child', parentSessionId: 'parent' }
const source = id => JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: id } } })

function fixture(t, setup = () => {}) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`
    CREATE TABLE threads(id, cwd, archived, archived_at, source, created_at_ms,
                         creator_user_id, creator_account_id);
    CREATE TABLE thread_spawn_edges(parent_thread_id, child_thread_id, status);
    INSERT INTO thread_spawn_edges VALUES ('parent', 'child', 'open');
  `)
  const add = db.prepare("INSERT INTO threads VALUES (?, ?, 0, NULL, ?, ?, 'user-a', 'account-a')")
  add.run('parent', workspace, 'cli', 100)
  add.run('child', workspace, source('parent'), 200)
  add.run('leaf', workspace, source('child'), 300)
  setup(db)
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
  return db
}

test('an exact, read-only native spawn produces a stable proof with no account fields', t => {
  const db = fixture(t)
  const before = db.prepare('SELECT total_changes() AS n').get()
  const result = codexCreation(db, target)
  assert.match(result.evidenceRef, /^[0-9a-f]{64}$/)
  assert.deepEqual(result, {
    ...target, runtime: 'codex', source: 'codex.spawn', created: 200, evidenceRef: result.evidenceRef,
  })
  assert.deepEqual(codexCreation(db, target), result)
  assert.deepEqual(db.prepare('SELECT total_changes() AS n').get(), before)
  const changed = fixture(t, d => d.exec("UPDATE threads SET created_at_ms=201 WHERE id='child'"))
  assert.notEqual(codexCreation(changed, target).evidenceRef, result.evidenceRef)
})

test('roots and uncorroborated observations cannot prove creation', t => {
  const db = fixture(t)
  assert.equal(codexCreation(db, { workspace, sessionId: 'parent' }), null)
  assert.equal(codexCreation(db, { ...target, sessionId: 'absent' }), null)
  assert.equal(codexCreation(db, { ...target, parentSessionId: null }), null)
  assert.equal(codexCreation(db, { workspace, sessionId: 'leaf', parentSessionId: 'child' }), null)
  for (const sql of [
    "UPDATE threads SET source='invalid metadata' WHERE id='child'",
    "UPDATE threads SET source='{}' WHERE id='child'",
    "UPDATE threads SET creator_user_id='  ' WHERE id='parent'",
    "UPDATE threads SET creator_account_id=NULL WHERE id='child'",
    'UPDATE threads SET creator_user_id=1',
    "UPDATE threads SET archived=1 WHERE id='child'",
    "UPDATE threads SET archived=1 WHERE id='parent'",
    "UPDATE threads SET archived_at=250 WHERE id='parent'",
    "UPDATE threads SET created_at_ms=NULL WHERE id='parent'",
    "UPDATE threads SET created_at_ms=200 WHERE id='parent'",
    "UPDATE threads SET created_at_ms=9007199254740991 WHERE id='child'",
    "DELETE FROM threads WHERE id='parent'",
    'DROP TABLE thread_spawn_edges',
    'ALTER TABLE threads DROP COLUMN source',
  ]) assert.equal(codexCreation(fixture(t, d => d.exec(sql)), target), null, sql)
})

test('conflicting sources, duplicate edges and self-parenting fail closed', t => {
  const db = fixture(t)
  assert.throws(() => codexCreation(db, { ...target, parentSessionId: 'child' }), /CONFLICT/)
  assert.throws(() => codexCreation(db, { ...target, parentSessionId: 'other' }), /CONFLICT/)
  assert.throws(() => codexCreation(db, { ...target, workspace: join(workspace, 'wrong') }), /CONFLICT/)
  const changed = fixture(t, d => d.prepare("UPDATE threads SET source=? WHERE id='child'").run(source('other')))
  assert.throws(() => codexCreation(changed, target), /CONFLICT/)
  for (const sql of [
    "UPDATE thread_spawn_edges SET parent_thread_id='other'",
    "INSERT INTO thread_spawn_edges VALUES ('other', 'child', 'open')",
    "INSERT INTO thread_spawn_edges SELECT * FROM thread_spawn_edges",
    "INSERT INTO threads SELECT * FROM threads WHERE id='parent'",
    "INSERT INTO threads SELECT * FROM threads WHERE id='child'",
    "UPDATE threads SET creator_account_id='account-b' WHERE id='child'",
    "UPDATE threads SET creator_user_id='user-b' WHERE id='parent'",
    "UPDATE threads SET cwd='elsewhere' WHERE id='parent'",
    "UPDATE threads SET created_at_ms=201 WHERE id='parent'",
  ]) assert.throws(() => codexCreation(fixture(t, d => d.exec(sql)), target), /CONFLICT/, sql)
})

test('proof references only the direct parent, including on older compatible schemas', t => {
  const db = fixture(t, d => d.exec(`
    INSERT INTO thread_spawn_edges VALUES ('child', 'leaf', 'open');
    ALTER TABLE threads DROP COLUMN archived_at;
    ALTER TABLE thread_spawn_edges DROP COLUMN status;
  `))
  const leaf = { workspace, sessionId: 'leaf', parentSessionId: 'child' }
  const result = codexCreation(db, leaf)
  assert.equal(result.parentSessionId, 'child')
  assert.notEqual(result.evidenceRef, codexCreation(db, target).evidenceRef)
  assert.throws(() => codexCreation(db, { ...leaf, parentSessionId: 'parent' }), /CONFLICT/)
})
