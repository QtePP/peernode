// Host-only projection of independent Hive acceptances. The host supplies a
// trusted read snapshot, an in-memory core, and the verified registry mapping.
// No default workspace, application paths, registration, or account lookup.
import { createHash } from 'node:crypto'
import fs, { constants } from 'node:fs'
import { isAbsolute, join, parse, resolve, sep } from 'node:path'
import { sessionBotId, signedBotId } from '../../lib/session-bots.mjs'

const check = ok => { if (!ok) throw Error('HIVE_BINDING_MISMATCH') }
const isThread = value => typeof value === 'string' &&
  /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|thr_[a-zA-Z0-9_-]{1,120})$/.test(value)
const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const safePart = p => typeof p === 'string' && !!p && !p.startsWith('.') &&
  !/[\\/:\x00-\x1f\x7f]|[. ]$/.test(p)

// Discovery and task assignment never imply team membership. A restricted
// native participant can have reviewed work without holding an execution role.
function receiptActors({ core, live, directory, refs, workspace, memberKey }, hive, rows) {
  const native = new Map(), owners = new Map(), resolved = new Map()
  const legacyOwners = new Map(), keys = new Map(), threads = new Map()
  function bind(map, key, value) {
    map.set(key, map.has(key) && map.get(key) !== value ? null : value)
  }
  function indexKey(thread) {
    if (!isThread(thread) || keys.has(thread)) return
    const key = memberKey(hive, thread)
    check(typeof key === 'string' && key.length > 0)
    keys.set(thread, key)
    bind(threads, key, thread)
  }
  for (const [key, ref] of refs) if (isDigest(ref)) bind(legacyOwners, ref, key)
  for (const [sid, row] of live.native) {
    if (row.runtime !== 'codex') continue
    const thread = row.sessionId
    indexKey(thread)
    bind(native, thread, { sid, row })
    if (typeof row.address !== 'string' || !/^n_[\w-]{43}$/.test(row.address)) {
      native.set(thread, null)
      continue
    }
    bind(owners, signedBotId(live.serverId, row.address), thread)
  }
  // Reject colliding legacy keys before processing even the first receipt.
  for (const row of rows) {
    indexKey(row.author)
    indexKey(row.reviewer)
  }
  function lookup(thread) {
    const key = keys.get(thread)
    if (!key || threads.get(key) !== thread) return
    const old = refs.get(key)
    // A legacy-only reviewer must have a unique trusted reference. An invalid
    // native registration can never fall back to a nickname or registry alias.
    if (!native.has(thread)) {
      if (isDigest(old) && legacyOwners.get(old) === key && !owners.has(old)) return old
      return
    }
    const binding = native.get(thread)
    if (!binding) return
    const { sid, row } = binding, entry = directory.get(sid)
    // Hosts may provide an already verified session binding instead of the
    // registration column. Never accept a provisional enrollment.
    const bound = row.registration === undefined
      ? row.source === 'session' && row.serverId === live.serverId
      : row.registration === 'bound'
    if (!bound || row.sid !== sid || row.workspace !== workspace || row.archived || row.historical ||
        (row.serverId !== undefined && row.serverId !== live.serverId) ||
        entry?.sid !== sid || entry.kind !== 'agent' || entry.runtime !== 'codex' ||
        entry.source !== 'session' || entry.archived || entry.serverId !== live.serverId ||
        (entry.workspace !== undefined && entry.workspace !== workspace) ||
        (entry.sessionId !== undefined && entry.sessionId !== thread) ||
        entry.address !== row.address || sessionBotId(row) !== sid) return
    const ref = signedBotId(live.serverId, row.address)
    if (owners.get(ref) !== thread || (refs.has(key) && old !== ref) ||
        (legacyOwners.has(ref) && legacyOwners.get(ref) !== key)) return
    let bot
    try { bot = core.restore(sid) } catch { return }
    if (bot.sid === sid && bot.runtime === 'codex' && bot.sessionId === thread &&
        bot.workspace === workspace && bot.peerRef === ref) return ref
  }
  return thread => {
    if (!resolved.has(thread)) resolved.set(thread, lookup(thread))
    return resolved.get(thread)
  }
}

// Only an accepted file below <workspace>/<evidenceRoot>/<job>/ is eligible.
// Authorize components before filesystem access. Keep errors and bytes local.
function evidenceMatches({ job, file, hash }, workspace, root, io) {
  if (typeof file !== 'string' || file.length > 320 ||
      (file.includes('\\') && file.includes('/'))) return false
  const parts = (sep === '\\' ? file.replaceAll('\\', '/') : file).split('/')
  if (parts.length < root.length + 2 || parts[root.length] !== job ||
      !root.every((name, i) => parts[i] === name) || !parts.every(safePart)) return false
  const path = join(workspace, ...parts)
  try {
    if (io.realpathSync(path) !== path) return false
    const st = io.lstatSync(path)
    if (!st.isFile() || st.nlink !== 1 || !Number.isSafeInteger(st.size) ||
        st.size <= 0 || st.size > 8 * 1024 * 1024 ||
        (process.getuid && st.uid !== process.getuid())) return false
    const same = s => s.dev === st.dev && s.ino === st.ino && s.size === st.size &&
      s.ctimeMs === st.ctimeMs && s.mtimeMs === st.mtimeMs && s.nlink === 1
    const fd = io.openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!same(io.fstatSync(fd))) return false
      const digest = createHash('sha256'), buf = Buffer.allocUnsafe(Math.min(st.size, 65536))
      for (let left = st.size; left > 0;) {
        const n = io.readSync(fd, buf, 0, Math.min(left, buf.length), null)
        if (!n) return false
        digest.update(buf.subarray(0, n))
        left -= n
      }
      return digest.digest('hex') === hash && same(io.fstatSync(fd)) &&
        io.realpathSync(path) === path && same(io.lstatSync(path))
    } finally { io.closeSync(fd) }
  } catch { return false }
}

/**
 * Supply the full subjectSid only from a verified native caller. evidenceRoot
 * is a nonempty array of host-approved public directory names, relative to
 * the canonical workspace. refs maps trusted memberKey(hive, thread) values
 * to signed peer references. The adapter only selects from db.
 *
 * With no subjectSid this is a metadata comparison. It never reads evidence,
 * calls observeOutcome or credits a participant. For a current self-view use
 * a fresh in-memory core so missing or changed files cannot inherit old credit.
 */
export function observeHiveOutcomes({
  db, core, live, directory, refs, subjectSid, workspace, memberKey, evidenceRoot,
}, io = fs) {
  check(typeof workspace === 'string' && isAbsolute(workspace) && resolve(workspace) === workspace &&
    workspace !== parse(workspace).root && typeof memberKey === 'function' &&
    typeof live?.serverId === 'string' && live.serverId.length > 0)
  const scoped = subjectSid !== undefined
  const subject = scoped ? live.native.get(subjectSid) : undefined
  const thread = subject?.sessionId
  if (scoped) check(isDigest(subjectSid) && subject?.runtime === 'codex' && subject.sid === subjectSid &&
    isThread(thread) && subject.workspace === workspace && sessionBotId(subject) === subjectSid &&
    Array.isArray(evidenceRoot) && evidenceRoot.length > 0 && [...evidenceRoot].every(safePart))
  const root = scoped ? [...evidenceRoot] : null
  const hive = db.prepare('SELECT hive FROM project WHERE id=1').get()?.hive
  check(typeof hive === 'string' && hive.length > 0)
  const query = db.prepare(`SELECT j.author,j.reviewer,j.hash,e.seq,e.at
      ${scoped ? ',j.name AS job,j.file' : ''}
    FROM jobs j
    JOIN events e ON e.seq=(SELECT max(seq) FROM events WHERE job=j.name AND action='accept')
    JOIN events s ON s.seq=(SELECT max(seq) FROM events WHERE job=j.name AND action='submit')
    JOIN events w ON w.seq=(SELECT max(seq) FROM events WHERE job=j.name AND action='claim' AND seq<s.seq)
    JOIN events r ON r.seq=(SELECT max(seq) FROM events WHERE job=j.name AND action='claim' AND seq<e.seq)
    WHERE j.phase='done' AND j.reviewer<>j.author AND s.actor=j.author AND e.actor=j.reviewer
      AND w.actor=j.author AND r.actor=j.reviewer AND r.seq>s.seq
      AND NOT EXISTS(SELECT 1 FROM events WHERE job=j.name AND action='accept' AND seq<>e.seq)
      AND NOT EXISTS(SELECT 1 FROM events WHERE job=j.name AND seq>e.seq)
      AND NOT EXISTS(SELECT 1 FROM events WHERE job=j.name AND action IN ('release','wait')
        AND ((seq>w.seq AND seq<s.seq) OR (seq>r.seq AND seq<e.seq)))
      AND NOT EXISTS(SELECT 1 FROM events WHERE job=j.name AND action IN ('revise','return') AND seq>w.seq)
      AND length(j.hash)=64 ${scoped ? 'AND j.author=?' : ''}`)
  const rows = scoped ? query.all(thread) : query.all()
  const actor = receiptActors({ core, live, directory, refs, workspace, memberKey }, hive, rows)
  let matched = 0, duplicate = 0, needsRecheck = 0
  const workers = new Set()
  for (const row of rows) {
    const worker = actor(row.author), reviewer = actor(row.reviewer)
    if (!worker || !reviewer || worker === reviewer || !isDigest(row.hash) ||
        !Number.isSafeInteger(row.seq) || row.seq <= 0 ||
        !Number.isSafeInteger(row.at) || row.at <= 0 || row.at > Date.now() + 30000) continue
    if (scoped) {
      if (!evidenceMatches(row, workspace, root, io)) { needsRecheck++; continue }
      const evidenceRef = createHash('sha256').update(JSON.stringify(['hive', hive, row.seq, row.hash])).digest('hex')
      const result = core.observeOutcome({ source: 'hive', worker, reviewer, evidenceRef, passed: true, at: row.at })
      duplicate += Number(result.duplicate)
    }
    matched++
    workers.add(worker)
  }
  return {
    accepted: rows.length, matched, unmatched: rows.length - matched, distinctAuthors: workers.size,
    duplicate, credited: scoped ? matched - duplicate : 0, needsRecheck,
    verification: scoped ? 'subject-content' : 'metadata-only',
  }
}
