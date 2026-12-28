// A link covers exactly one approved dispatch. Events are enqueued in the
// same transaction as the task and never include the conversation or roster.
import { atomic, check } from '../lib/store.mjs'

export function boardJournal(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS board_links (
      bid TEXT NOT NULL REFERENCES board_bots(id), task TEXT NOT NULL, sender TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('receive','publish')), runtime TEXT NOT NULL,
      PRIMARY KEY(bid,task)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS board_outbox (
      bid TEXT NOT NULL, task TEXT NOT NULL, revision INTEGER NOT NULL,
      event TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, PRIMARY KEY(bid,task,revision),
      FOREIGN KEY(bid,task) REFERENCES board_links(bid,task)
    ) STRICT;
  `)
  const find = db.prepare('SELECT * FROM board_links WHERE bid=? AND task=?')
  const card = db.prepare('SELECT document FROM board_cards WHERE bid=? AND task=?')
  const peek = db.prepare(`SELECT revision,event AS eventId,payload FROM board_outbox
    WHERE bid=? AND task=? ORDER BY revision LIMIT 1`)
  const remove = db.prepare('DELETE FROM board_outbox WHERE bid=? AND task=? AND revision=? AND event=?')

  function link({ bid, taskId, sender, direction, runtime }) {
    atomic(db, () => {
      const old = find.get(bid, taskId)
      if (old) {
        check(old.direction === direction && old.runtime === runtime && old.sender === sender, '看板绑定冲突', 409)
        return
      }
      // Never export an existing card, even if its number happens to match.
      check(!card.get(bid, taskId), '号码已被其他任务使用', 409)
      db.prepare('INSERT INTO board_links VALUES(?,?,?,?,?)').run(bid, taskId, sender, direction, runtime)
    })
    return {
      current: () => {
        const row = card.get(bid, taskId)
        return row && JSON.parse(row.document)
      },
      next: () => {
        const row = peek.get(bid, taskId)
        return row && { ...row, payload: JSON.parse(row.payload) }
      },
      confirm: ({ revision, eventId }) => remove.run(bid, taskId, revision, eventId),
    }
  }

  function commit(task, incoming) {
    const link = find.get(task.bid, task.taskId)
    check((link?.direction === 'receive') === incoming, '跨端卡片只能由已绑定的执行助手更新', 403)
    if (incoming) task.remote = { runtime:link.runtime, receivedAt:task.updated }
    if (link?.direction !== 'publish') return
    check(task.revision <= 512, '该派单已达到回传版本上限')
    const { title, summary, state, percent, result } = task
    const payload = JSON.stringify({ v:1, title, summary, state, percent, result })
    check(Buffer.byteLength(payload) <= 22000, '看板进度过长')
    db.prepare('INSERT INTO board_outbox VALUES(?,?,?,?,?)')
      .run(task.bid, task.taskId, task.revision, crypto.randomUUID(), payload)
  }
  return { link, commit, direction: (bid, taskId) => find.get(bid, taskId)?.direction }
}

// The only allowed inbound contents are public progress fields. Rebuild the
// local command and participant labels rather than accepting tool arguments.
export function incomingStep(taskId, { revision, eventId, payload }, requester) {
  const fields = payload && Object.keys(payload).sort().join(',')
  check(payload?.v === 1 && fields === (payload.state === 'done'
    ? 'percent,result,state,summary,title,v' : 'percent,state,summary,title,v'), '跨端进度格式无效')
  const { title, summary, state, percent, result } = payload
  const base = { taskId, requestId: 'sync-' + eventId, title, summary }
  if (revision === 1) {
    check(state === 'queued' && percent === 0, '跨端进度应从建卡开始')
    return ['peernode_board_create', { ...base, participants: [requester] }]
  }
  return ['peernode_board_update', {
    ...base, expectedRevision: revision - 1, state, percent, ...(state === 'done' && { result }),
  }]
}
