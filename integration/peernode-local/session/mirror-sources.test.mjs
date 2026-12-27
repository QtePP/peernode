import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mergeGrokMirrors, antigravity } from './mirror-sources.mjs'

const A = 'n_' + 'a'.repeat(43), B = 'n_' + 'b'.repeat(43)
const ctx = { tag: 't', file: '/nonexistent' }

test('mirror ledger rows classify as grok internal, dedupe by turnId, expose sanitized summary only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mirror-src-'))
  const file = join(dir, 'm.jsonl')
  const rec = { schema: 'peernode.grok-bot-mirror/1', mirrorId: 'gbm_1', turnId: 't1', fromPeerId: A, toPeerId: B, fromName: 'Builder bot', toName: 'Coordinator bot', summary: '脱敏摘要', at: Date.now() }
  await writeFile(file, [JSON.stringify(rec), JSON.stringify(rec), JSON.stringify({ ...rec, schema: 'other', turnId: 't2' })].join(String.fromCharCode(10)) + String.fromCharCode(10))
  const merged = mergeGrokMirrors(ctx, { rows: [], actors: [], tally: { source: 'grok' } }, undefined, file)
  assert.equal(merged.rows.length, 1)
  const row = merged.rows[0]
  assert.equal(!row.external && row.source === 'grok', true)
  assert.equal(row.from, A)
  assert.equal(row.to, B)
  assert.equal(row.mirrored, true)
  const body = mergeGrokMirrors(ctx, null, { ref: row.ref }, file)
  assert.match(body.text, /脱敏摘要/)
  assert.equal(merged.actors.length, 2)
})

test('antigravity relay metadata is listed without titles, previews or bodies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-relay-'))
  const file = join(dir, 'relay.sqlite')
  const db = new DatabaseSync(file)
  db.exec("CREATE TABLE messages (id TEXT, seq INTEGER, at INTEGER, sender TEXT, mode TEXT); CREATE TABLE delivery (message TEXT, target TEXT); CREATE TABLE nodes (id TEXT, name TEXT, kind TEXT, profile TEXT);")
  db.prepare('INSERT INTO nodes VALUES (?,?,?,?)').run(A, 'Antigravity bot', 'bot', JSON.stringify({ runtime: 'Antigravity' }))
  db.prepare('INSERT INTO nodes VALUES (?,?,?,?)').run(B, 'Codex bot', 'bot', JSON.stringify({ runtime: 'Codex' }))
  db.prepare('INSERT INTO messages VALUES (?,?,?,?,?)').run('m1', 1, Date.now(), A, 'private')
  db.prepare('INSERT INTO delivery VALUES (?,?)').run('m1', B)
  db.close()
  const result = antigravity({ tag: 't', file })
  const relay = result.rows.filter(r => r.kind === 'relay')
  assert.equal(relay.length, 1)
  assert.equal(relay[0].source, 'antigravity')
  for (const r of result.rows) for (const k of ['title', 'preview', 'text']) assert.equal(k in r, false)
  const body = antigravity({ tag: 't', file }, relay[0])
  assert.match(body.text, /反重力/)
  assert.match(body.text, /仅元数据/)
})
