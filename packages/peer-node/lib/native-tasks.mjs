// Host-only projections of verified DSH Team transitions. The native board
// remains authoritative. Neither method edits it or grants execution.
import { createHash } from 'node:crypto'
import { atomic, check } from './store.mjs'
import { exact, identifier } from './bot-context.mjs'

const digest = input => createHash('sha256').update(JSON.stringify(input)).digest('hex')
const ref = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const positive = value => Number.isSafeInteger(value) && value > 0
const taskKey = id => typeof id === 'string' && /^task-[1-9][0-9]{0,15}$/.test(id) &&
  Number.isSafeInteger(Number(id.slice(5)))

export function installNativeTasks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS bot_dsh_steps (
      boardSid TEXT NOT NULL REFERENCES bots(sid), taskId TEXT NOT NULL,
      revision INTEGER NOT NULL, action TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL,
      boardRef TEXT NOT NULL, boardVersion INTEGER NOT NULL,
      actorSid TEXT NOT NULL REFERENCES bots(sid), actorRef TEXT NOT NULL, actorVersion INTEGER NOT NULL,
      ownerSid TEXT REFERENCES bots(sid), ownerRef TEXT, ownerVersion INTEGER,
      claimRevision INTEGER,
      PRIMARY KEY(boardSid, taskId, revision)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS bot_dsh_owned ON bot_dsh_steps(ownerSid, at DESC);
    CREATE INDEX IF NOT EXISTS bot_dsh_board ON bot_dsh_steps(boardSid, at DESC);
    CREATE TABLE IF NOT EXISTS bot_dsh_reviews (
      boardSid TEXT NOT NULL, taskId TEXT NOT NULL, revision INTEGER NOT NULL,
      passed INTEGER NOT NULL, evidenceDigest TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(boardSid, taskId),
      FOREIGN KEY(boardSid, taskId, revision) REFERENCES bot_dsh_steps(boardSid, taskId, revision)
    ) STRICT;
  `)
}

// The observer has checked the real tool, caller, before/after board snapshots
// and successful step. Validate transition metadata independently at ingestion.
function transition(event, previous) {
  const { action, status, ownerSid, actorSid, boardSid } = event
  const lead = actorSid === boardSid
  const owner = ownerSid === actorSid
  const pending = status === 'pending' && ownerSid === null
  const working = status === 'in_progress' && ref(ownerSid)
  const completed = status === 'completed' && ref(ownerSid)
  const authorized = !previous || lead || previous.ownerSid === actorSid
  const sameOwner = !previous || previous.ownerSid === ownerSid
  if (previous?.status === 'deleted') return false
  switch (action) {
    case 'claim': return working && owner && (!previous || previous.status === 'pending')
    case 'release': return pending && authorized && (!previous || previous.status === 'in_progress')
    case 'complete': return completed && (owner || lead) && sameOwner &&
      (!previous || previous.status === 'in_progress')
    case 'reopen': return pending && authorized && (!previous || previous.status === 'completed')
    case 'reassign': return lead && (working || pending) && (!previous || previous.status !== 'completed')
    case 'delete': return status === 'deleted' && sameOwner && (owner || lead)
    case 'edit':
    case 'set_dependencies': return (pending || working || completed) && sameOwner && (owner || lead) &&
      (!previous || previous.status === status)
    default: return false
  }
}

export function nativeTasks({ db, own, clock, observeOutcome }) {
  const last = (boardSid,taskId) => db.prepare(`SELECT * FROM bot_dsh_steps
    WHERE boardSid=? AND taskId=? ORDER BY revision DESC LIMIT 1`).get(boardSid,taskId)
  const review = row => db.prepare(`SELECT revision,passed,evidenceDigest FROM bot_dsh_reviews
    WHERE boardSid=? AND taskId=?`).get(row.boardSid,row.taskId)

  function subject(sid) {
    const row = own(sid)
    check(ref(sid) && row?.sid === sid && row.runtime === 'dsh' && ref(row.peerRef) &&
      positive(row.revision) && typeof row.workspace === 'string' && row.workspace,
    '缺少 DSH 本人签名绑定', 403)
    return row
  }

  // Native task identifiers are local to the root, even for nested workers.
  // Reject ambiguous or unresolved ancestry, including a cycle or workspace hop.
  function member(sid,board) {
    const worker = subject(sid)
    const path = new Set()
    let row = worker
    while (row.sid !== board.sid) {
      check(!path.has(row.sid) && row.workspace === board.workspace && row.peerRef !== board.peerRef &&
        row.machineId === board.machineId && row.agentNamespace === board.agentNamespace &&
        ref(row.parentSid), '原生团队根或成员不符', 403)
      path.add(row.sid)
      row = subject(row.parentSid)
    }
    return worker
  }

  function principals(boardSid,ownerSid) {
    const board = subject(boardSid)
    check(board.parentSid === null, '需要原生团队负责人', 403)
    const owner = ownerSid === null ? null : member(ownerSid,board)
    return { board, owner }
  }

  const current = (row,board,owner) => row.boardRef === board.peerRef &&
    row.boardVersion === board.revision && row.ownerRef === (owner?.peerRef ?? null) &&
    row.ownerVersion === (owner?.revision ?? null)
  const finished = row => row.status === 'completed' && row.action === 'complete' &&
    row.claimRevision !== null && row.ownerSid === row.actorSid && row.ownerSid !== row.boardSid
  const result = (row,duplicate) => ({
    taskId:row.taskId, revision:row.revision, status:row.status,
    reviewable:finished(row) && !review(row) && last(row.boardSid,row.taskId).revision === row.revision,
    duplicate, grantsExecution:false,
  })

  function observeNativeTask(input) {
    exact(input,['boardSid','actorSid','ownerSid','taskId','previousRevision','revision','action','status','at'])
    const { boardSid, actorSid, ownerSid, taskId, previousRevision, revision, action, status, at } = input
    check(ref(boardSid) && ref(actorSid) && (ownerSid === null || ref(ownerSid)) && taskKey(taskId) &&
      positive(previousRevision) && positive(revision) && revision === previousRevision + 1 &&
      positive(at) && at <= clock()+30_000, '无效的 DSH 任务事件')
    return atomic(db, () => {
      const { board, owner } = principals(boardSid,ownerSid)
      const actor = member(actorSid,board)
      const row = { boardSid, taskId, revision, action, status, at,
        boardRef:board.peerRef, boardVersion:board.revision,
        actorSid, actorRef:actor.peerRef, actorVersion:actor.revision,
        ownerSid, ownerRef:owner?.peerRef ?? null, ownerVersion:owner?.revision ?? null }
      const known = db.prepare(`SELECT * FROM bot_dsh_steps WHERE boardSid=? AND taskId=?
        AND revision=?`).get(boardSid,taskId,revision)
      if (known) {
        check(Object.entries(row).every(([k,v])=>known[k] === v), 'DSH 同一任务版本的回执冲突', 409)
        return result(known,true)
      }
      const prior = last(boardSid,taskId)
      check(!prior || (revision > prior.revision && at >= prior.at && prior.status !== 'deleted'),
        'DSH 任务已删除或版本倒退', 409)
      const previous = prior?.revision === previousRevision ? prior : null
      check(transition(row,previous), 'DSH 任务状态与操作不符', 409)
      // A gap cannot preserve an earlier claim. Keep the late native fact
      // so stale completions cannot be reviewed after a later revision.
      const retained = previous?.status === 'in_progress' && current(previous,board,owner) &&
        ['edit','set_dependencies','complete'].includes(action)
      row.claimRevision = action === 'claim' && actorSid !== boardSid ? revision :
        retained ? previous.claimRevision : null
      db.prepare(`INSERT INTO bot_dsh_steps(boardSid,taskId,revision,action,status,at,boardRef,boardVersion,
        actorSid,actorRef,actorVersion,ownerSid,ownerRef,ownerVersion,claimRevision)
        VALUES ($boardSid,$taskId,$revision,$action,$status,$at,$boardRef,$boardVersion,$actorSid,
          $actorRef,$actorVersion,$ownerSid,$ownerRef,$ownerVersion,$claimRevision)`).run(row)
      return result(row,false)
    })
  }

  function view(sid,row) {
    const { boardSid, taskId, revision, status, ownerSid, at } = row
    const { board, owner } = principals(boardSid,ownerSid)
    const decision = review(row)
    const reviewed = decision?.revision === revision
    const reviewable = !decision && finished(row) && current(row,board,owner)
    return { source:'dsh', boardSid, taskId, revision, status, ownerSid, at,
      claimed:row.claimRevision !== null, reviewable, canReview:reviewable && sid === boardSid,
      reviewed, passed:reviewed ? !!decision.passed : null, grantsExecution:false }
  }

  // Only the latest revision is visible. An earlier owner cannot query the
  // assignment history, and a busy board cannot evict a pending review.
  function nativeTaskFor(sid,input) {
    exact(input,['boardSid','taskId','revision'])
    const { boardSid, taskId, revision } = input
    check(ref(boardSid) && taskKey(taskId) && positive(revision), '需要具体的 DSH 任务版本')
    const caller = subject(sid)
    const row = last(boardSid,taskId)
    if (row?.revision !== revision ||
      !((row.boardSid === sid && row.boardRef === caller.peerRef) ||
        (row.ownerSid === sid && row.ownerRef === caller.peerRef))) return null
    return view(sid,row)
  }

  function nativeTasksFor(sid) {
    const caller = subject(sid)
    const rows = db.prepare(`SELECT s.* FROM bot_dsh_steps s
      WHERE ((s.boardSid=? AND s.boardRef=?) OR (s.ownerSid=? AND s.ownerRef=?))
        AND NOT EXISTS (SELECT 1 FROM bot_dsh_steps x WHERE x.boardSid=s.boardSid
          AND x.taskId=s.taskId AND x.revision>s.revision)
      ORDER BY s.at DESC,s.rowid DESC LIMIT 50`).all(sid,caller.peerRef,sid,caller.peerRef)
    return rows.map(row => view(sid,row))
  }

  // The host authenticates the live reviewer and evidence. Its optional
  // synchronous guard rechecks the authoritative board at the write boundary.
  function reviewNativeTask(reviewerSid,input,verifyCurrent) {
    exact(input,['boardSid','taskId','revision','passed','evidenceRef'])
    const { boardSid, taskId, revision, passed, evidenceRef } = input
    check(ref(boardSid) && taskKey(taskId) && positive(revision) && typeof passed === 'boolean' &&
      identifier(evidenceRef), '需要任务版本、独立验收结论及证据编号')
    check(boardSid === reviewerSid, '仅本队负责人可以验收', 403)
    return atomic(db, () => {
      const row = last(boardSid,taskId)
      check(row?.revision === revision && finished(row), '缺少本人连续领取和完成凭证', 409)
      const { board, owner } = principals(boardSid,row.ownerSid)
      check(current(row,board,owner) && board.peerRef !== owner.peerRef, '任务归属或角色版本已变化', 409)
      const previous = review(row)
      const proof = digest(['dsh.review-proof/1',evidenceRef])
      if (previous) {
        check(previous.revision === revision && previous.passed === Number(passed) &&
          previous.evidenceDigest === proof, '该原生任务已经有独立验收结论', 409)
      } else {
        const at = clock()
        if (verifyCurrent !== undefined) {
          const state = Object.freeze({boardSid,taskId,revision,ownerSid:row.ownerSid,at:row.at})
          check(typeof verifyCurrent === 'function' && verifyCurrent(state) === true,
            '原生 DSH 任务状态已变化或无法核实', 409)
          const live = principals(boardSid,row.ownerSid)
          check(current(row,live.board,live.owner) && last(boardSid,taskId)?.revision === revision,
            '验收时任务归属或角色版本已变化', 409)
        }
        db.prepare(`INSERT INTO bot_dsh_reviews(boardSid,taskId,revision,passed,evidenceDigest,at)
          VALUES (?,?,?,?,?,?)`).run(boardSid,taskId,revision,Number(passed),proof,at)
        // A new revision or a different evidence label cannot mint another
        // outcome for the same native board task, even after a reopen.
        observeOutcome({ source:'dsh', evidenceRef:digest(['dsh.task/1',boardSid,taskId]),
          worker:owner.peerRef, reviewer:board.peerRef, passed, at })
      }
      return { source:'dsh', boardSid, taskId, revision, workerSid:owner.sid,
        passed, duplicate:!!previous, grantsExecution:false }
    })
  }

  return Object.freeze({ observeNativeTask, nativeTasksFor, nativeTaskFor, reviewNativeTask })
}
