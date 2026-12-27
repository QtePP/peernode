// Last check inside the review guard. Supply a fresh, read-only native DSH
// connection. An earlier caller snapshot cannot see later WAL commits.
// No task body, owner name, messages or tool inputs are selected.
import {isAbsolute,normalize} from 'node:path'

const sessionId = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(s)
const positive = n => Number.isSafeInteger(n) && n > 0
const offset = n => Number.isSafeInteger(n) && n >= 0

function boardFor(db,workspace,root,owner,at) {
  const session = db.prepare(`
    SELECT head_segment_id AS segment, inherited_count AS inherited,
      json_extract(header,'$.createdAt') AS born, json_extract(header,'$.origin') AS origin,
      json_extract(header,'$.parentSession') AS parent
    FROM sessions WHERE session_id=? AND json_valid(header)
      AND json_extract(header,'$.id')=session_id AND json_extract(header,'$.cwd')=?
    LIMIT 2`)
  const seen = new Set()
  let ownerBorn
  for (let id=owner; sessionId(id) && !seen.has(id);) {
    seen.add(id)
    const rows=session.all(id,workspace)
    if (rows.length!==1) return null
    const record=rows[0]
    if (!positive(record.born) || record.born>at) return null
    if (id===owner) ownerBorn=record.born
    if (id===root) return record.parent===null && record.origin!=='subagent' ? {...record,ownerBorn} : null
    if (record.origin!=='subagent') return null
    at=record.born
    id=record.parent
  }
  return null
}

// Native segment offsets are absolute. Ignore a fork's inherited prefix
// and the old branch past each cut, but keep the root's own earlier steps.
function ranges(db,board) {
  if (!offset(board.inherited)) return null
  const segment=db.prepare('SELECT parent_id AS parent,base_seq AS start FROM segments WHERE segment_id=?')
  const seen=new Set(), result=[]
  let id=board.segment, end=Number.MAX_SAFE_INTEGER
  while (offset(id) && !seen.has(id)) {
    seen.add(id)
    const row=segment.get(id)
    if (!row || !offset(row.start) || row.start>end) return null
    result.push([id,Math.max(row.start,board.inherited),end])
    if (row.start<=board.inherited) return result.reverse()
    id=row.parent
    end=row.start
  }
  return null
}

// Do not filter by the expected revision, status or owner. A later row may
// invalidate the earlier completion. Unreadable rows cannot be ruled out.
const boardEvents=`
  WITH candidates AS (
    SELECT seq,time,CASE WHEN codec=0 AND json_valid(data) THEN data END AS value
    FROM events WHERE segment_id=? AND seq>=? AND seq<? AND type='team/task'
  )
  SELECT seq,time,
    json_type(value,'$.version')='integer' AND json_extract(value,'$.version')=2 AS v2,
    json_extract(value,'$.teamId')=? AS onBoard,
    json_type(value,'$.task.id')='text' AND length(json_extract(value,'$.task.id'))>0 AS hasId,
    json_extract(value,'$.task.id')=? AS sameTask,
    CASE WHEN json_type(value,'$.task.revision')='integer' THEN json_extract(value,'$.task.revision') END AS revision,
    CASE WHEN json_type(value,'$.task.status')='text' THEN json_extract(value,'$.task.status') END AS status,
    CASE WHEN json_type(value,'$.task.ownerId')='text' THEN json_extract(value,'$.task.ownerId')
         WHEN json_type(value,'$.task.ownerId') IS NOT NULL THEN '' END AS owner
  FROM candidates ORDER BY seq`

function verify(db,{workspace,rootSessionId,ownerSessionId,taskId,revision,at}) {
  if (typeof workspace!=='string' || !isAbsolute(workspace) || normalize(workspace)!==workspace ||
      !sessionId(rootSessionId) || !sessionId(ownerSessionId) || rootSessionId===ownerSessionId ||
      typeof taskId!=='string' || !/^task-[1-9]\d{0,15}$/.test(taskId) || !positive(Number(taskId.slice(5))) ||
      !positive(revision) || !positive(at)) return false
  const board=boardFor(db,workspace,rootSessionId,ownerSessionId,at)
  const spans=board && ranges(db,board)
  if (!spans) return false

  const select=db.prepare(boardEvents)
  let last=null
  for (const span of spans) {
    for (const row of select.iterate(...span,rootSessionId,taskId)) {
      if (!row.v2 || !row.onBoard || !row.hasId) return false
      if (!row.sameTask) continue
      if (!offset(row.seq) || !positive(row.time) || row.time<board.born ||
          row.revision!==(last?.revision??0)+1 || row.revision>revision ||
          (last && (row.seq<=last.seq || row.time<last.time))) return false
      if (row.status==='pending') {
        if (row.owner!==null) return false
      } else if (row.status==='in_progress') {
        if (!last || last.status==='completed' || !sessionId(row.owner) ||
            (row.owner===ownerSessionId && row.time<board.ownerBorn)) return false
      } else if (row.status==='completed') {
        if (last?.status!=='in_progress' || last.owner!==row.owner) return false
      } else return false // tombstone or unknown native state
      last=row
    }
  }
  return last?.status==='completed' && last.owner===ownerSessionId && last.revision===revision && last.time===at
}

export function dshTaskProof(db,request) {
  try {
    if (db.isTransaction) return verify(db,request)
    db.exec('BEGIN')
    try { return verify(db,request) } finally { db.exec('ROLLBACK') }
  } catch { return false }
}
