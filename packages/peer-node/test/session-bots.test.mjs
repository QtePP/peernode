// Opt-in contract checks using actual, read-only hook metadata. Never issue
// credentials, simulate a turn or send notices. No session input reads by default.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { openSessionBots, sessionBotId } from 'peer-node/session-bots'

const source = process.env.PEERNODE_SESSION_INDEX
const current = process.env.CODEX_THREAD_ID
const skip = !source && 'Pass the existing sessions.sqlite path explicitly to inspect hook metadata'

test('all actual session IDs retain the session-bot/1 mapping, including closed rows', { skip }, () => {
  assert.ok(isAbsolute(source) && realpathSync(source) === source)
  const db = new DatabaseSync(source, { readOnly: true, allowExtension: false })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    let count = 0
    for (const row of db.prepare('SELECT sid,runtime,workspace,nativeId AS sessionId FROM bots').iterate()) {
      assert.ok(sessionBotId(row) === row.sid)
      count++
    }
    assert.ok(count > 0)
  } finally { db.close() }
})

test('reopen a private index containing only this thread’s actual observations', {
  skip: skip || (!current && 'Run inside the observed Codex thread'),
}, () => {
  assert.ok(isAbsolute(source) && realpathSync(source) === source)
  const db = new DatabaseSync(source, { readOnly: true, allowExtension: false })
  let row, events
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN')
    const matches = db.prepare(`SELECT sid,runtime,workspace,nativeId AS sessionId,state FROM bots
      WHERE runtime='codex' AND nativeId=?`).all(current)
    assert.equal(matches.length, 1)
    row = matches[0]
    events = db.prepare('SELECT event,at,eid AS eventId FROM events WHERE sid=? ORDER BY at,rowid').all(row.sid)
    assert.ok(events.length > 0)
  } finally { db.close() }
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'peer-session-'))
  const file = join(dir, 'index.sqlite')
  let core
  try {
    const { runtime, workspace, sessionId } = row
    core = openSessionBots({ file })
    for (const e of events) core.record({ runtime, workspace, sessionId, ...e })
    const last = core.get(row.sid)
    assert.equal(last.state, row.state)
    assert.notEqual(last.running, true)
    core.close()
    core = openSessionBots({ file })
    assert.deepEqual(core.snapshot(), [last])
    const restored = core.restore(row.sid)
    assert.ok(restored.workspace === workspace && restored.sessionId === sessionId)
    assert.ok(core.record({ runtime, workspace, sessionId, ...events[0] }).duplicate)
    assert.deepEqual(core.get(row.sid), last)
    for (const key of ['workspace', 'sessionId', 'promptRef', 'instanceId', 'peerRef']) {
      assert.ok(!Object.hasOwn(last, key))
    }
  } finally {
    core?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
