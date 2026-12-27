// Groups are evidence about cooperation. They cannot authorize execution,
// create a parent edge or move memory between agents.
import { atomic, check } from './store.mjs'
import { exact, identifier } from './bot-context.mjs'
import { createHash } from 'node:crypto'

const ref = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function installCollaboration(db) {
  db.exec(`
    CREATE TABLE bot_teams (
      source TEXT NOT NULL, teamId TEXT NOT NULL, observed INTEGER NOT NULL,
      digest TEXT NOT NULL, PRIMARY KEY(source,teamId)
    ) STRICT;
    CREATE TABLE bot_members (
      source TEXT NOT NULL, teamId TEXT NOT NULL, sid TEXT NOT NULL,
      peerRef TEXT NOT NULL, role TEXT NOT NULL,
      PRIMARY KEY(source,teamId,sid), UNIQUE(source,teamId,peerRef),
      FOREIGN KEY(source,teamId) REFERENCES bot_teams(source,teamId)
    ) STRICT;
    CREATE INDEX bot_memberships ON bot_members(sid,peerRef);
    CREATE TABLE bot_invites (
      id TEXT PRIMARY KEY, teamId TEXT NOT NULL, lead TEXT NOT NULL REFERENCES bots(sid),
      member TEXT NOT NULL REFERENCES bots(sid), leadVersion INTEGER NOT NULL,
      memberVersion INTEGER NOT NULL, status TEXT NOT NULL, changed INTEGER NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX active_invitation ON bot_invites(teamId,lead,member)
      WHERE status IN ('invited','joined');
    CREATE TABLE bot_outcomes (
      source TEXT NOT NULL, evidenceRef TEXT NOT NULL, worker TEXT NOT NULL,
      reviewer TEXT NOT NULL, passed INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(source,evidenceRef)
    ) STRICT;
    CREATE INDEX bot_credits ON bot_outcomes(worker,source);
    PRAGMA user_version=4;`)
}

export function collaboration({ db, own, clock }) {
  const find = sid => db.prepare('SELECT sid,parentSid,revision,runtime,peerRef,role FROM bots WHERE sid=?').get(sid)
  function lineage(sid) {
    const me = own(sid)
    const birth = db.prepare('SELECT sid,requestId,at FROM bot_creations WHERE childSid=?').get(sid)
    check(!birth || birth.sid === me.parentSid, '创建记录和原生父关系不一致', 409)
    const ancestors = []
    let parent = me.parentSid
    while (parent) {
      const row = find(parent)
      ancestors.push({ sid: parent, resolved: !!row })
      parent = row?.parentSid
    }
    const children = db.prepare('SELECT sid FROM bots WHERE parentSid=? ORDER BY created,sid').all(sid)
    return { sid, creatorSid: me.parentSid, created: me.created,
      origin: birth ? 'verified-creation' : me.parentSid ? 'native-parent' : 'unknown',
      creationRef: birth ? hash([birth.sid,birth.requestId,birth.at]) : null,
      ancestors, children: children.map(r => r.sid) }
  }

  // Snapshot projected by the actual, trusted team provider. No registration
  // names or task titles are used to infer membership.
  function observeTeam({ source, teamId, at, members }) {
    check(['codex','dsh'].includes(source) && identifier(teamId) && Array.isArray(members) &&
      Number.isSafeInteger(at) && at > 0 && at <= clock() + 30_000, '需要原生团队快照')
    const entries = members.map(({ sid, peerRef, role }) => {
      check(ref(sid) && ref(peerRef) && ['lead','member','teammate','participant','reviewer'].includes(role),
        '缺少已核实的成员身份')
      return { sid, peerRef, role }
    }).sort((a,b) => a.sid.localeCompare(b.sid))
    check(new Set(entries.map(m => m.sid)).size === entries.length &&
      new Set(entries.map(m => m.peerRef)).size === entries.length, '重复成员')
    const digest = hash(entries)
    return atomic(db, () => {
      for (const e of entries) {
        const bot = find(e.sid)
        check(bot ? bot.peerRef === e.peerRef && bot.runtime === source : e.sid === e.peerRef,
          '原生团队与签名身份不符', 409)
      }
      const previous = db.prepare('SELECT * FROM bot_teams WHERE source=? AND teamId=?').get(source, teamId)
      check(!previous || at > previous.observed || (at === previous.observed && digest === previous.digest),
        '原生团队快照已过期', 409)
      db.prepare(`INSERT INTO bot_teams VALUES (?,?,?,?) ON CONFLICT(source,teamId)
        DO UPDATE SET observed=excluded.observed,digest=excluded.digest`).run(source, teamId, at, digest)
      if (previous?.digest !== digest) {
        db.prepare('DELETE FROM bot_members WHERE source=? AND teamId=?').run(source, teamId)
        const insert = db.prepare('INSERT INTO bot_members VALUES (?,?,?,?,?)')
        for (const m of entries) insert.run(source, teamId, m.sid, m.peerRef, m.role)
      }
      return { source, teamId, count: entries.length, unchanged: previous?.digest === digest, grantsExecution: false }
    })
  }

  function teams(sid) {
    const me = own(sid)
    const native = db.prepare(`SELECT source,teamId,observed,role FROM bot_members JOIN bot_teams USING(source,teamId)
      WHERE sid=? AND peerRef=? ORDER BY source,teamId`).all(sid, me.peerRef)
    for (const team of native) {
      team.members = db.prepare('SELECT sid,role FROM bot_members WHERE source=? AND teamId=? ORDER BY sid')
        .all(team.source, team.teamId)
    }
    const offers = db.prepare(`SELECT i.id,i.teamId,i.lead,i.member,i.status,i.changed,
      a.revision=i.leadVersion AND b.revision=i.memberVersion valid
      FROM bot_invites i JOIN bots a ON a.sid=i.lead JOIN bots b ON b.sid=i.member
      WHERE i.member=? OR i.lead=? ORDER BY i.changed DESC`).all(sid, sid)
    const local = new Map()
    for (const {teamId, lead, status, valid} of offers) {
      const key = JSON.stringify([teamId,lead])
      if (!valid || status !== 'joined' || local.has(key)) continue
      const members = db.prepare(`SELECT i.member sid FROM bot_invites i
        JOIN bots a ON a.sid=i.lead JOIN bots b ON b.sid=i.member
        WHERE i.teamId=? AND i.lead=? AND i.status='joined'
          AND a.revision=i.leadVersion AND b.revision=i.memberVersion ORDER BY i.member`).all(teamId,lead)
      local.set(key, { teamId, lead, members:[lead,...members.map(m=>m.sid)] })
    }
    return { native, local:[...local.values()],
      offers: offers.map(({valid,...r}) => ({ ...r, current: !!valid })), grantsExecution: false }
  }

  // Local mutual consent only. Recheck both current versions, including when
  // responding after a restart. Native team writes belong to the native host.
  function teamAction(sid, revision, input) {
    const { action, invitationId } = input
    return atomic(db, () => {
      const me = own(sid)
      check(me.peerRef && me.role && me.revision === revision, '团队操作身份已变化', 409)
      if (action === 'invite') {
        exact(input, ['action','memberSid','teamId','requestId'])
        const { memberSid, teamId, requestId } = input
        check(identifier(teamId) && identifier(requestId) && ref(memberSid) && sid !== memberSid, '邀请目标无效')
        const other = find(memberSid)
        check(other?.peerRef && other.role, '未核实被邀请人')
        const existing = teams(sid).native.find(t => t.members.some(m => m.sid === memberSid))
        if (existing) return { source: existing.source, teamId: existing.teamId, status: 'existing' }
        const id = hash([sid, requestId])
        const prior = db.prepare('SELECT * FROM bot_invites WHERE id=?').get(id)
        if (prior) {
          check(prior.member === memberSid && prior.teamId === teamId && prior.leadVersion === revision &&
            prior.memberVersion === other.revision, '邀请编号冲突', 409)
          return { id, status: prior.status, duplicate: true }
        }
        db.prepare(`UPDATE bot_invites SET status='expired',changed=? WHERE teamId=? AND lead=? AND member=?
          AND (leadVersion<>? OR memberVersion<>?) AND status IN ('invited','joined')`)
          .run(clock(), teamId, sid, memberSid, revision, other.revision)
        check(!db.prepare(`SELECT 1 FROM bot_invites WHERE teamId=? AND lead=? AND member=?
          AND status IN ('invited','joined')`).get(teamId,sid,memberSid), '已有邀请或成员关系', 409)
        db.prepare("INSERT INTO bot_invites VALUES (?,?,?,?,?,?,'invited',?)")
          .run(id, teamId, sid, memberSid, revision, other.revision, clock())
        return { id, status: 'invited', duplicate: false }
      }
      exact(input, ['action','invitationId'])
      check(ref(invitationId) && ['accept','decline','leave','withdraw'].includes(action), '团队操作无效')
      const offer = db.prepare('SELECT * FROM bot_invites WHERE id=?').get(invitationId)
      check(offer && (action === 'withdraw' ? offer.lead : offer.member) === sid, '无权替他人决定', 403)
      const status = { accept:'joined', decline:'declined', leave:'left', withdraw:'withdrawn' }[action]
      if (offer.status === status) return { id: invitationId, status, duplicate: true }
      check(offer.status === (action === 'leave' ? 'joined' : 'invited') &&
        offer.leadVersion === find(offer.lead).revision && offer.memberVersion === find(offer.member).revision,
      '团队或角色版本已变化', 409)
      db.prepare('UPDATE bot_invites SET status=?,changed=? WHERE id=?').run(status, clock(), invitationId)
      return { id: invitationId, status, duplicate: false }
    })
  }

  // Only host-verified evidence may be imported. There is no model-facing
  // score writer and no points for invitation, acknowledgement or ancestry.
  function observeOutcome({ source, evidenceRef, worker, reviewer, passed, at }) {
    check(['hive','dsh','relay'].includes(source) && identifier(evidenceRef) &&
      ref(worker) && ref(reviewer) && worker !== reviewer && typeof passed === 'boolean' &&
      Number.isSafeInteger(at) && at > 0 && at <= clock()+30_000, '缺少独立验收凭证')
    const result = db.prepare('INSERT OR IGNORE INTO bot_outcomes VALUES (?,?,?,?,?,?)')
      .run(source, evidenceRef, worker, reviewer, Number(passed), at)
    if (!result.changes) check(db.prepare(`SELECT 1 FROM bot_outcomes WHERE source=? AND evidenceRef=?
      AND worker=? AND reviewer=? AND passed=? AND at=?`).get(source,evidenceRef,worker,reviewer,Number(passed),at),
    '验收凭证冲突', 409)
    return { duplicate: !result.changes }
  }
  function reputation(sid) {
    check(ref(sid), '需要具体的参与者标识')
    // An address-only catalog entry has no native context. Its signed
    // fingerprint is still a stable key for public project receipts.
    const row = find(sid)
    const evidence = db.prepare(`SELECT source,count(*) total,sum(passed) passed,count(distinct reviewer) reviewers,
      max(at) latest FROM bot_outcomes WHERE worker=? GROUP BY source ORDER BY source`).all(row ? row.peerRef : sid)
    const lessons = db.prepare(`SELECT count(*) approved FROM bot_notes WHERE sid=? AND reuse=1`).get(sid).approved
    return { sid, evidence, reviewedLessons: lessons, status: evidence.length ? 'reviewed' : 'unrated' }
  }
  return { lineage, observeTeam, teams, teamAction, observeOutcome, reputation }
}
