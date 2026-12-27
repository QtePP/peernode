// Groups are evidence about cooperation. They cannot authorize execution,
// create a parent edge or move memory between agents.
import { atomic, check } from './store.mjs'
import { exact, identifier } from './bot-context.mjs'
import { createHash } from 'node:crypto'
import { opaque } from './order-wire.mjs'
import { classifyPeerMessage } from './role-evidence.mjs'
import { signedBotId } from './role-mailbox.mjs'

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

export function installRelationships(db) {
  db.exec(`
    ALTER TABLE bots ADD COLUMN issuerPeerRef TEXT;
    ALTER TABLE bot_invites ADD COLUMN roster TEXT;
    CREATE TABLE bot_delegations (
      owner TEXT NOT NULL REFERENCES bots(sid), messageId TEXT NOT NULL,
      taskId TEXT NOT NULL, fromSid TEXT NOT NULL, toSid TEXT NOT NULL,
      fromRef TEXT NOT NULL, toRef TEXT NOT NULL, targetRevision INTEGER NOT NULL,
      previous TEXT, stage TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(owner,messageId)
    ) STRICT;
    CREATE INDEX bot_delegation_history ON bot_delegations(owner,at DESC);
    PRAGMA user_version=5;`)
}

export function installNativeBirths(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS bot_native_births (
    child TEXT PRIMARY KEY REFERENCES bots(sid), creator TEXT NOT NULL REFERENCES bots(sid),
    childRef TEXT NOT NULL, creatorRef TEXT NOT NULL, source TEXT NOT NULL,
    evidenceRef TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, CHECK(child <> creator)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS native_birth_creator ON bot_native_births(creator,created);
  CREATE INDEX IF NOT EXISTS bot_parent ON bots(parentSid);
  PRAGMA user_version=6;`)
}

export function collaboration({ db, own, clock }) {
  const find = sid => db.prepare('SELECT sid,parentSid,revision,runtime,peerRef,role FROM bots WHERE sid=?').get(sid)
  // Only a trusted native adapter can submit a proof. A display name, an
  // invitation, or a parent id on its own never produces a birth receipt.
  function observeNativeCreation(childSid, proof) {
    exact(proof,['runtime','workspace','sessionId','parentSessionId','created','evidenceRef','source'])
    const {runtime,workspace,sessionId,parentSessionId,created,evidenceRef,source}=proof
    check((runtime==='dsh'&&source==='dsh.subagent'||runtime==='codex'&&source==='codex.spawn')&&
      ref(evidenceRef)&&Number.isSafeInteger(created)&&created>0&&created<=clock()+30000,'无效的原生创建记录')
    return atomic(db,()=>{
      const child=own(childSid),parent=own(child.parentSid)
      check(child.sid!==parent.sid&&child.runtime===runtime&&parent.runtime===runtime&&
        child.sessionId===sessionId&&parent.sessionId===parentSessionId&&
        child.workspace===workspace&&parent.workspace===workspace&&child.peerRef&&parent.peerRef&&
        child.peerRef!==parent.peerRef,'创建双方的原生关系或签名引用不匹配',409)
      const fields=[child.sid,parent.sid,child.peerRef,parent.peerRef,source,evidenceRef,created]
      const result=db.prepare('INSERT OR IGNORE INTO bot_native_births VALUES (?,?,?,?,?,?,?)').run(...fields)
      if(!result.changes)check(db.prepare(`SELECT 1 FROM bot_native_births WHERE child=? AND creator=?
        AND childRef=? AND creatorRef=? AND source=? AND evidenceRef=? AND created=?`).get(...fields),
        '原生创建凭证冲突',409)
      return {childSid,creatorSid:parent.sid,source,duplicate:!result.changes,grantsExecution:false}
    })
  }
  function lineage(sid) {
    const me = own(sid)
    const birth = db.prepare('SELECT sid,requestId,at FROM bot_creations WHERE childSid=?').get(sid)
    check(!birth || birth.sid === me.parentSid, '创建记录和原生父关系不一致', 409)
    const verified=db.prepare('SELECT * FROM bot_native_births WHERE child=?').get(sid)
    check(!verified || (me.parentSid===verified.creator && me.peerRef===verified.childRef &&
      find(verified.creator)?.peerRef===verified.creatorRef),'创建凭证与现有绑定不一致',409)
    const ancestors = []
    let parent = me.parentSid
    while (parent) {
      const row = find(parent)
      ancestors.push({ sid: parent, resolved: !!row })
      parent = row?.parentSid
    }
    const children = db.prepare(`SELECT b.sid,
      EXISTS (SELECT 1 FROM bot_creations c WHERE c.childSid=b.sid AND c.sid=b.parentSid) OR
      EXISTS (SELECT 1 FROM bot_native_births n WHERE n.child=b.sid AND n.creator=b.parentSid AND
        n.childRef=b.peerRef AND n.creatorRef=?) AS verified
      FROM bots b WHERE b.parentSid=? ORDER BY b.created,b.sid`).all(me.peerRef,sid)
    return { sid, nativeParentSid:me.parentSid, creatorSid:birth||verified?me.parentSid:null,
      issuerPeerRef:me.issuerPeerRef, created:verified?.created??me.created,
      origin: birth||verified ? 'verified-creation' : me.parentSid ? 'native-parent' : 'unknown',
      creationSource:verified?.source??(birth?'host.request':null),
      creationRef:verified?.evidenceRef??(birth?hash([birth.sid,birth.requestId,birth.at]):null),
      ancestors, children:children.map(r=>r.sid), createdChildren:children.filter(r=>r.verified).map(r=>r.sid) }
  }

  // Record one direct order leg only. The previous-hop digest is a claim,
  // not permission to read that letter or proof of who created the worker.
  function recordDelegation(sid, { serverId, from, to, message, taskId, previous = null, stage }) {
    check(ref(from?.sid) && ref(to?.sid) && from.sid !== to.sid &&
      ((stage === 'delivered' && sid === from.sid) || (stage === 'intake' && sid === to.sid)) &&
      typeof taskId === 'string' && opaque.test(taskId) && (previous === null || ref(previous)) &&
      Number.isSafeInteger(to.revision) && to.revision > 0 &&
      classifyPeerMessage(message).kind === 'order-request' && message.channel === 'plaza' &&
      message.from === from.address && message.to[0] === to.address, '无效的直接委托凭证', 409)
    const fromRef = signedBotId(serverId, from.address), toRef = signedBotId(serverId, to.address)
    const args = [sid,message.id,taskId,from.sid,to.sid,fromRef,toRef,to.revision,previous,stage,message.at]
    return atomic(db, () => {
      const me = own(sid)
      check(me.peerRef === (sid === from.sid ? fromRef : toRef), '委托身份不符', 409)
      for (const [participant, expected] of [[from,fromRef],[to,toRef]]) {
        const known = find(participant.sid)
        if (known) check(known.peerRef === expected, '对端身份冲突', 409)
      }
      const result = db.prepare('INSERT OR IGNORE INTO bot_delegations VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(...args)
      if (!result.changes) check(db.prepare(`SELECT 1 FROM bot_delegations WHERE owner=? AND messageId=?
        AND taskId=? AND fromSid=? AND toSid=? AND fromRef=? AND toRef=? AND targetRevision=?
        AND previous IS ? AND stage=? AND at=?`).get(...args), '原信编号的委托记录冲突', 409)
      return { messageId:message.id, stage, duplicate:!result.changes }
    })
  }

  // Bind a host ticket to the exact recorded intake, including sender
  // and recipient fingerprints. Do not search a truncated activity list.
  function verifyIntake(sid, {messageId,taskId,fromSid,toRevision}, senderRef) {
    const me=own(sid)
    check(ref(fromSid) && ref(senderRef) && typeof messageId==='string' && identifier(taskId) &&
      me.revision===toRevision && db.prepare(`SELECT 1 FROM bot_delegations WHERE owner=? AND messageId=?
        AND taskId=? AND fromSid=? AND toSid=? AND fromRef=? AND toRef=? AND targetRevision=? AND stage='intake'`)
        .get(sid,messageId,taskId,fromSid,sid,senderRef,me.peerRef,toRevision),
    '未核实原始收件记录',409)
    return true
  }

  function delegations(sid, { limit = 50 } = {}) {
    own(sid)
    check(Number.isSafeInteger(limit) && limit > 0 && limit <= 200, '无效的委托记录条数')
    return db.prepare(`SELECT messageId,taskId,fromSid,toSid,targetRevision,previous,stage,at
      FROM bot_delegations WHERE owner=? ORDER BY at DESC,rowid DESC LIMIT ?`).all(sid,limit)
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

  function rosterFor(memberSids, consentOnly=false) {
    check(Array.isArray(memberSids) && memberSids.length >= 2 && memberSids.length <= 64 &&
      memberSids.every(ref) && new Set(memberSids).size === memberSids.length, '团队需要唯一成员清单')
    return JSON.stringify([...memberSids].sort().map(sid => {
      const member = find(sid)
      check(member?.peerRef && (consentOnly||member.role), '成员需要独立身份和已分派角色', 409)
      return { sid, revision:member.revision, peerRef:member.peerRef }
    }))
  }

  function currentRoster(roster) {
    // Earlier invitations did not state the complete audience. Do not infer
    // consent for a new group or grant channel access during an upgrade.
    return !!roster && JSON.parse(roster).every(m => {
      const row = find(m.sid)
      return row?.peerRef === m.peerRef && row.revision === m.revision
    })
  }

  function confirmedTeam(sid, { teamId, leadSid, memberSids }) {
    return atomic(db, () => {
      own(sid)
      const roster = rosterFor(memberSids)
      check(identifier(teamId) && memberSids.includes(sid) && memberSids.includes(leadSid),
        '本人和负责人必须在本次成员清单内', 403)
      const members = db.prepare(`SELECT member FROM bot_invites WHERE teamId=? AND lead=?
        AND status='joined' AND roster=?`).all(teamId,leadSid,roster)
      const joined = new Set([leadSid,...members.map(m=>m.member)])
      check(joined.size === memberSids.length && memberSids.every(id=>joined.has(id)),
        '整组成员尚未按当前角色版本确认', 409)
      return { teamId, leadSid, memberSids:[...joined].sort(), rosterRef:hash([teamId,leadSid,roster]),
        grantsExecution:false, grantsChannel:false }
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
    const offers = db.prepare(`SELECT i.id,i.teamId,i.lead,i.member,i.status,i.changed,i.roster
      FROM bot_invites i
      WHERE i.member=? OR i.lead=? ORDER BY i.changed DESC`).all(sid, sid)
      .map(({roster,...r})=>({ ...r, current:currentRoster(roster),
        memberSids:roster ? JSON.parse(roster).map(m=>m.sid) : [] }))
    const local = new Map()
    for (const {teamId, lead, status, current, memberSids} of offers) {
      const key = JSON.stringify([teamId,lead])
      if (!current || status !== 'joined' || local.has(key)) continue
      const roster = rosterFor(memberSids,true)
      const joined = db.prepare(`SELECT count(*) n FROM bot_invites WHERE teamId=? AND lead=?
        AND status='joined' AND roster=?`).get(teamId,lead,roster).n
      if (joined === memberSids.length-1) local.set(key,{teamId, lead, members:memberSids})
    }
    return { native, local:[...local.values()], offers, grantsExecution: false }
  }

  // Local mutual consent only. Recheck both current versions, including when
  // responding after a restart. Native team writes belong to the native host.
  function teamAction(sid, revision, input, approvedRoster, consentOnly=false) {
    const { action, invitationId } = input
    return atomic(db, () => {
      const me = own(sid)
      check(me.peerRef && (consentOnly||me.role) && me.revision === revision, '团队操作身份已变化', 409)
      if (action === 'invite') {
        exact(input, ['action','memberSid','memberSids','teamId','requestId'])
        const { memberSid, teamId, requestId } = input
        check(identifier(teamId) && identifier(requestId) && ref(memberSid) && sid !== memberSid, '邀请目标无效')
        const other = find(memberSid)
        check(other?.peerRef && (consentOnly||other.role), '未核实被邀请人')
        const intended = input.memberSids ?? [sid,memberSid]
        const roster = rosterFor(intended,consentOnly)
        check(approvedRoster === hash(roster), '批准后成员版本已变化', 409)
        check(intended.includes(sid) && intended.includes(memberSid), '邀请与清单不一致')
        const id = hash([sid, requestId])
        const prior = db.prepare('SELECT * FROM bot_invites WHERE id=?').get(id)
        if (prior) {
          check(prior.member === memberSid && prior.teamId === teamId && prior.roster === roster,
            '邀请编号冲突', 409)
          return { id, status: prior.status, duplicate: true }
        }
        const existing = teams(sid).native.find(t => intended.every(id=>t.members.some(m=>m.sid===id)))
        if (existing) return { source: existing.source, teamId: existing.teamId, status: 'existing' }
        const active = db.prepare(`SELECT id,roster FROM bot_invites WHERE teamId=? AND lead=?
          AND status IN ('invited','joined')`).all(teamId,sid)
        for (const row of active) {
          if (!currentRoster(row.roster))
            db.prepare("UPDATE bot_invites SET status='expired',changed=? WHERE id=?").run(clock(),row.id)
          else check(row.roster === roster, '变更成员范围需要新团队编号和重新确认', 409)
        }
        check(!db.prepare(`SELECT 1 FROM bot_invites WHERE teamId=? AND lead=? AND member=?
          AND status IN ('invited','joined')`).get(teamId,sid,memberSid), '已有邀请或成员关系', 409)
        db.prepare("INSERT INTO bot_invites VALUES (?,?,?,?,?,?,'invited',?,?)")
          .run(id, teamId, sid, memberSid, revision, other.revision, clock(),roster)
        return { id, status: 'invited', duplicate: false }
      }
      exact(input, ['action','invitationId'])
      check(ref(invitationId) && ['accept','decline','leave','withdraw'].includes(action), '团队操作无效')
      const offer = db.prepare('SELECT * FROM bot_invites WHERE id=?').get(invitationId)
      check(offer && (action === 'withdraw' ? offer.lead : offer.member) === sid, '无权替他人决定', 403)
      check(currentRoster(offer.roster) && approvedRoster === hash(offer.roster),
        '邀请范围或成员版本已变化', 409)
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
  const rosterPin = (members, consentOnly=false) => hash(rosterFor(members,consentOnly))
  return { lineage, observeNativeCreation, recordDelegation, delegations, verifyIntake, observeTeam, teams, confirmedTeam, teamAction, rosterPin,
    observeOutcome, reputation }
}
