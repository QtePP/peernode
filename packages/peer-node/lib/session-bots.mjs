// Trusted host API. A participant has its own session and mailbox. A host
// can run many participants and its identity never selects a recipient.
import { createHash } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, posix, win32 } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { atomic, check } from './store.mjs'
import { privateEntry, privateSqlitePath } from './fs-security.mjs'
import { isTechnicalRuntime, signedBotId } from './role-mailbox.mjs'
import { botContext, identifier as id, installBotContext, renderContext } from './bot-context.mjs'
import { collaboration, installCollaboration, installRelationships, installNativeBirths } from './bot-collaboration.mjs'
import { attachToolHost } from './bot-tools.mjs'
import { installNativeTasks, nativeTasks } from './native-tasks.mjs'

const isSid = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const states = ['created', 'active', 'idle', 'closed']
const profileFields = ['task', 'role', 'promptRef']
const fields = ['runtime', 'workspace', 'sessionId', 'event', 'at', 'eventId',
  'parentSessionId', 'parentSid', ...profileFields]

function shape(input, keys) {
  check(input && Object.getPrototypeOf(input) === Object.prototype &&
    Object.keys(input).every(k => keys.includes(k)), '无效的会话字段')
}

function validateProfile(input) {
  for (const label of [input.task, input.role]) {
    if (label !== undefined) check(typeof label === 'string' && label.length <= 96 &&
      /^[\p{L}\p{N}][\p{L}\p{N} ._、·，（）()-]*$/u.test(label), '需要公开任务或角色短标签')
  }
  if (input.promptRef !== undefined) check(id(input.promptRef), '需要模板标识')
}

// The namespace belongs to a runtime profile, not a machine. Preserve
// session-bot/1 for every existing unscoped session, on any host.
export function sessionBotId({ runtime, workspace, sessionId }, { agentNamespace } = {}) {
  check((agentNamespace === undefined || id(agentNamespace)) && id(sessionId) &&
    typeof runtime === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(runtime), '无效的代理、运行时或会话标识')
  check(!isTechnicalRuntime(runtime), '承载环境和通信服务不能登记为任务会话')
  check(typeof workspace === 'string' && workspace.length <= 4096 &&
    !/[\p{Cc}\p{Cs}]/u.test(workspace) && !workspace.split(/[\\/]/).some(p => p === '.' || p === '..') &&
    (posix.isAbsolute(workspace) || win32.isAbsolute(workspace) && /^[a-z]:[\\/]/i.test(workspace)),
  '请提供来源机的规范工作目录')
  return hash([...(agentNamespace ? ['session-bot/profile/1', agentNamespace] : ['session-bot/1']),
    runtime, workspace, sessionId])
}

function installMembershipPins(db){
  db.exec(`CREATE TABLE IF NOT EXISTS bot_membership_pins(
    sid TEXT PRIMARY KEY REFERENCES bots(sid),
    profileRevision INTEGER NOT NULL CHECK(profileRevision >= 0)
  ) STRICT;
  PRAGMA user_version=7;`)
}

function installDiscovery(db){
  db.exec(`CREATE TABLE IF NOT EXISTS bot_availability(
    sid TEXT PRIMARY KEY REFERENCES bots(sid), peerRef TEXT NOT NULL,
    revision INTEGER NOT NULL, topic TEXT NOT NULL, until INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS bot_available_scope ON bot_availability(topic,until);
  PRAGMA user_version=8;`)
}

function storage(file, readOnly) {
  check(!readOnly || file!==':memory:', '只读查询需要已有索引')
  if (file !== ':memory:') {
    check(typeof file === 'string' && isAbsolute(file), '需要独立索引的绝对路径')
    const dir = dirname(file)
    const parent = lstatSync(dir)
    check(parent.isDirectory() && realpathSync(dir) === dir &&
      (!process.getuid || (parent.uid === process.getuid() && !(parent.mode & 0o022))), '需要受信任的索引目录')
    if(readOnly){
      const st=lstatSync(file)
      check(st.isFile()&&st.nlink===1&&realpathSync(file)===file,'需要私有的独立索引文件')
      privateEntry(parent,dir,check,'需要私有的索引目录')
      privateEntry(st,file,check,'需要私有的独立索引文件')
    }else check(privateSqlitePath(dir,basename(file),check,'请复核私有索引权限','索引文件不安全')===file,
      '请提供规范索引位置')
  }
  const db = new DatabaseSync(file, { allowExtension: false, readOnly })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000')
    if(readOnly){
      db.exec('PRAGMA busy_timeout=300; PRAGMA query_only=ON; BEGIN')
      check(db.prepare('PRAGMA application_id').get().application_id===0x504e5342&&
        db.prepare('PRAGMA user_version').get().user_version===8,'需要当前只读参与索引')
      return db
    }
    atomic(db, () => {
      // Reject unrelated databases, including the native hook and relay stores.
      const app = db.prepare('PRAGMA application_id').get().application_id
      if (app === 0x504e5342) {
        const version = db.prepare('PRAGMA user_version').get().user_version
        check([2, 3, 4, 5, 6, 7, 8].includes(version), '会话索引版本不支持')
        if (version === 2) installBotContext(db)
        if (version < 4) installCollaboration(db)
        if (version < 5) installRelationships(db)
        if (version < 6) {installNativeBirths(db);installNativeTasks(db)}
        if (version < 7) installMembershipPins(db)
        if (version < 8) installDiscovery(db)
        return
      }
      check(!app && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get(), '拒绝复用其他数据库')
      db.exec(`
        PRAGMA application_id=0x504e5342;
        PRAGMA user_version=2;
        CREATE TABLE bots (
          sid TEXT PRIMARY KEY, agentNamespace TEXT NOT NULL, machineId TEXT NOT NULL, runtime TEXT NOT NULL,
          workspace TEXT NOT NULL, sessionId TEXT NOT NULL,
          task TEXT, role TEXT, promptRef TEXT, parentSid TEXT, revision INTEGER NOT NULL DEFAULT 1,
          state TEXT NOT NULL, created INTEGER NOT NULL, changed INTEGER NOT NULL,
          observation INTEGER NOT NULL DEFAULT 1, instanceId TEXT, liveUntil INTEGER,
          peerRef TEXT UNIQUE,
          UNIQUE(agentNamespace, runtime, workspace, sessionId)
        ) STRICT;
        CREATE INDEX recent ON bots(changed DESC, sid);
        CREATE TABLE observations (
          eid TEXT PRIMARY KEY, sid TEXT NOT NULL REFERENCES bots(sid), at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE notices (
          messageId TEXT PRIMARY KEY, fromSid TEXT NOT NULL REFERENCES bots(sid),
          toSid TEXT NOT NULL REFERENCES bots(sid), queued INTEGER NOT NULL,
          attempt INTEGER NOT NULL DEFAULT 0, leaseUntil INTEGER, handled INTEGER
        ) STRICT;
        CREATE INDEX inbox ON notices(toSid) WHERE handled IS NULL;`)
      installBotContext(db)
      installCollaboration(db)
      installRelationships(db)
      installNativeBirths(db)
      installNativeTasks(db)
      installMembershipPins(db)
      installDiscovery(db)
    })
    return db
  } catch (error) { db.close(); throw error }
}

function timestamp(value) {
  check(Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER - 300_000, '时间无效')
  return value
}

function validateParent(db, sid, parentSid, allowMissing) {
  check(isSid(parentSid), '无效的父身份')
  if (!allowMissing) check(db.prepare('SELECT 1 FROM bots WHERE sid=?').get(parentSid), '父身份尚未登记')
  // Also catches cycles when a previously absent parent is observed later.
  const cycle = db.prepare(`WITH RECURSIVE chain(id) AS (
    VALUES (?) UNION SELECT b.parentSid FROM bots b JOIN chain c ON b.sid=c.id
    WHERE b.parentSid IS NOT NULL
  ) SELECT 1 FROM chain WHERE id=?`).get(parentSid, sid)
  check(!cycle, '父子关系不能成环', 409)
}

const visible = `sid, machineId, runtime, task, role, parentSid, revision,
  state, created, changed, observation, liveUntil,
  peerRef IS NOT NULL AS addressRecorded,
  promptRef IS NOT NULL AS customPrompt,
  EXISTS(SELECT 1 FROM bots p WHERE p.sid=b.parentSid) AS hasParent,
  (SELECT count(*) FROM notices WHERE toSid=b.sid AND handled IS NULL) AS pending`
const projection = `SELECT ${visible} FROM bots b`

function present(row, at) {
  const { liveUntil, customPrompt, hasParent, addressRecorded, ...data } = row
  const running = row.state === 'idle' || row.state === 'closed' ? false :
    liveUntil > at ? true : null
  return {
    ...data, role: row.role ?? row.task ?? (row.parentSid ? '子任务执行者' : '任务执行者'),
    roleSource: row.role ? 'assigned' : row.task ? 'task' : 'default',
    parentStatus: !row.parentSid ? 'unknown' : hasParent ? 'linked' : 'pending',
    addressRecorded: !!addressRecorded, customPrompt: !!customPrompt, running, heartbeatUntil: liveUntil,
  }
}

export function openSessionBots({ file = ':memory:', readOnly = false, machineId = 'local', agentNamespace, now = Date.now,
  authorizeReview } = {}) {
  check(id(machineId) && (agentNamespace === undefined || id(agentNamespace)) &&
    typeof now === 'function', '无效的来源或时钟')
  const namespace = agentNamespace ?? ''
  const db = storage(file,readOnly)
  // Allow the verified native child, its role, parent and address reference
  // to commit together in the host's child-creation transaction.
  const write = fn => db.isTransaction ? fn() : atomic(db, fn)
  const clock = () => timestamp(now())
  const get = sid => {
    check(isSid(sid), '无效的身份')
    const row = db.prepare(projection + ' WHERE sid=?').get(sid)
    return row ? present(row, clock()) : null
  }
  const own = sid => {
    check(isSid(sid), '无效的身份')
    const row = db.prepare('SELECT * FROM bots WHERE sid=? AND agentNamespace=? AND machineId=?')
      .get(sid, namespace, machineId)
    check(row, '当前宿主和代理范围内没有此会话', 404)
    return row
  }
  function snapshot() {
    const at = clock()
    return db.prepare(projection + ' ORDER BY changed DESC,sid').all().map(row => present(row, at))
  }

  function record(input) {
    shape(input, fields)
    const sid = sessionBotId(input, { agentNamespace })
    const { runtime, workspace, sessionId, event, eventId, at = clock(), parentSessionId } = input
    check(states.includes(event) && (eventId === undefined || id(eventId)), '无效的事件')
    check(timestamp(at) <= clock() + 30_000, '事件时间超前')
    validateProfile(input)
    const byNativeId = parentSessionId !== undefined
    check(!byNativeId || input.parentSid === undefined, '父身份只能指定一次')
    const parent = byNativeId
      ? sessionBotId({ runtime, workspace, sessionId: parentSessionId }, { agentNamespace })
      : input.parentSid
    const eid = hash([sid, event, eventId ?? (event === 'created' ? 'created' : at)])
    return write(() => {
      const row = db.prepare('SELECT * FROM bots WHERE sid=?').get(sid)
      // A second host must not take over a session by replaying lifecycle metadata.
      check(!row || (row.machineId === machineId && row.agentNamespace === namespace),
        '宿主或代理配置已变化，请复核原会话的执行位置', 409)
      if (parent !== undefined && parent !== row?.parentSid) {
        check(!row?.parentSid, '不能替换父身份', 409)
        validateParent(db, sid, parent, byNativeId)
      }
      const duplicate = !!db.prepare('SELECT 1 FROM observations WHERE eid=?').get(eid)
      const stale = !!row && (at < row.changed ||
        (at === row.changed && states.indexOf(event) < states.indexOf(row.state)))
      if (!row) {
        db.prepare(`INSERT INTO bots (sid,agentNamespace,machineId,runtime,workspace,sessionId,task,role,promptRef,
          parentSid,state,created,changed) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          sid, namespace, machineId, runtime, workspace, sessionId, input.task ?? null, input.role ?? null,
          input.promptRef ?? null, parent ?? null, event, at, at)
      } else {
        // A late native spawn edge can fill a gap. Never silently reparent or
        // replace an explicitly assigned profile through lifecycle events.
        const fill = profileFields.filter(k => row[k] === null && input[k] !== undefined && !duplicate && !stale)
        if ((parent && !row.parentSid) || fill.length) {
          db.prepare(`UPDATE bots SET parentSid=coalesce(parentSid,?),task=coalesce(task,?),
            role=coalesce(role,?),promptRef=coalesce(promptRef,?),revision=revision+1 WHERE sid=?`).run(
            parent ?? null, ...profileFields.map(k => fill.includes(k) ? input[k] : null), sid)
        }
        if (!duplicate && event === 'created') {
          db.prepare('UPDATE bots SET created=min(created,?) WHERE sid=?').run(at, sid)
        } else if (!duplicate && !stale) {
          db.prepare(`UPDATE bots SET state=?,changed=?,observation=observation+1,
            instanceId=NULL,liveUntil=NULL WHERE sid=?`).run(event, at, sid)
        }
      }
      if (!duplicate) db.prepare('INSERT INTO observations VALUES (?,?,?)').run(eid, sid, at)
      return { ...get(sid), first: !row, duplicate, stale }
    })
  }

  function assign(sid, patch, revision) {
    shape(patch, profileFields)
    validateProfile(patch)
    check(Object.keys(patch).some(k => patch[k] !== undefined), '没有任务变更')
    return write(() => {
      const row = own(sid)
      check(row.revision === revision, '任务资料已有更新', 409)
      db.prepare(`UPDATE bots SET task=?,role=?,promptRef=?,revision=revision+1 WHERE sid=?`)
        .run(...profileFields.map(k => patch[k] ?? row[k]), sid)
      return get(sid)
    })
  }

  // Anchor only the public binding fingerprint, never a credential or grant.
  // The host rechecks the authoritative roster before every mailbox operation.
  function observeAddress(sid, { address, serverId, issuerAddress }) {
    const ref = signedBotId(serverId, address)
    const issuer = issuerAddress == null ? null : signedBotId(serverId, issuerAddress)
    check(issuer !== ref, '签发人不能是本人', 409)
    return write(() => {
      const row = own(sid)
      check(!issuer || !row.issuerPeerRef || issuer === row.issuerPeerRef, '登记签发人冲突', 409)
      if (row.peerRef) check(row.peerRef === ref, '身份对应的中继或地址已变化', 409)
      else {
        check(!db.prepare('SELECT 1 FROM bots WHERE peerRef=?').get(ref), '地址已关联其他会话', 409)
        db.prepare('UPDATE bots SET peerRef=? WHERE sid=?').run(ref, sid)
      }
      if (issuer && !row.issuerPeerRef)
        db.prepare('UPDATE bots SET issuerPeerRef=? WHERE sid=?').run(issuer, sid)
      return { sid, peerRef: ref, first: !row.peerRef }
    })
  }

  // Resolve only an already observed native session and a unique matching
  // directory row. No calls on the client, fallback by name or provisioning.
  function resolveExisting(input) {
    shape(input, ['runtime','workspace','sessionId','serverId','bindings','client'])
    const { serverId, bindings, client, runtime } = input
    const sid = sessionBotId(input, { agentNamespace })
    const row = own(sid)
    check(row.peerRef && Array.isArray(bindings), '原生会话尚未绑定', 409)
    const matches = bindings.filter(b => b?.sid === sid)
    check(matches.length === 1, '缺少唯一的原生会话映射', 409)
    const [entry] = matches
    const { address } = entry
    check(entry.kind === 'agent' && entry.serverId === serverId && entry.runtime === runtime &&
      (entry.parentSid === undefined || entry.parentSid === row.parentSid) &&
      (entry.peerRef === undefined || entry.peerRef === row.peerRef) &&
      (!entry.machineId || entry.machineId === machineId) && !entry.archived && !entry.signerOnly &&
      !['history','catalog','address-only','profile','signer'].includes(entry.source) &&
      bindings.filter(b => b?.address === address).length === 1 &&
      signedBotId(serverId, address) === row.peerRef, '身份、地址或来源不一致', 409)
    if (client !== undefined) check(client?.id === address && client.info?.serverId === serverId,
      '签名客户端不属于当前 Bot', 403)
    return Object.freeze({ sid, serverId, address, peerRef:row.peerRef, runtime, revision:row.revision,
      role:row.role, restricted:entry.restricted !== false || entry.paused === true ||
        entry.revision !== row.revision || entry.role !== row.role || !row.role || !row.task,
      grantsExecution:false })
  }

  // Identity is observable before a role exists. Never turn failures on the
  // bound path into a local identity, or use a display label as a real role.
  function resolveSelf(input) {
    shape(input, ['runtime','workspace','sessionId','agentNamespace','serverId','bindings','client','archived','roleRevision','pendingParent','projection'])
    const { runtime, workspace, sessionId, serverId, bindings, client } = input
    check(!input.archived && Array.isArray(bindings) &&
      (input.agentNamespace ?? '') === namespace, '本人来源或账户范围不匹配', 403)
    const sid = sessionBotId({ runtime, workspace, sessionId }, { agentNamespace })
    const row = own(sid)
    if (row.peerRef) {
      const resolved = resolveExisting({ runtime, workspace, sessionId, serverId, bindings, client })
      check(resolved.sid === sid && resolved.revision === row.revision, '本人身份已变化', 409)
      const entry = bindings.find(b => b.sid === sid)
      check((entry.revision === undefined || entry.revision === row.revision) &&
        (entry.sessionId === undefined || entry.sessionId === sessionId) &&
        (entry.workspace === undefined || entry.workspace === workspace) &&
        (!row.role || entry.role === undefined || entry.role === row.role), '当前本人绑定已过期', 409)
    } else {
      check(bindings.length === 0 && client === undefined, '原生会话不能冒用签名绑定', 409)
    }
    const roleRevision=input.roleRevision??(row.role ? row.revision : null)
    check(roleRevision===null || (row.role && Number.isSafeInteger(roleRevision)&&roleRevision>0),
      '未核实角色版本',409)
    check(!input.pendingParent || !row.parentSid,'父级状态冲突',409)
    const projection=input.projection??'core'
    check(['core','project-snapshot','native-snapshot','pending','unavailable'].includes(projection),'身份范围未知',409)
    return Object.freeze({sid, runtime, peerRef:row.peerRef, revision:row.revision,roleRevision,
      pendingParent:input.pendingParent===true,projection,
      bindingStatus:row.peerRef ? 'bound' : 'local-only', role:row.role,
      roleSource:row.role ? 'assigned' : 'unassigned', restricted:true, grantsExecution:false})
  }

  // Private host projection. Restoration never spawns a process or loads a key.
  function restore(sid) {
    check(isSid(sid), '无效的身份')
    const row = db.prepare(`SELECT agentNamespace,workspace,sessionId,promptRef,peerRef,${visible}
      FROM bots b WHERE sid=? AND agentNamespace=? AND machineId=?`).get(sid, namespace, machineId)
    check(row, '当前宿主和代理范围内没有此会话', 404)
    return {
      ...present(row, clock()),
      promptRef: row.promptRef ?? (row.parentSid ? 'peernode.child.v1' : 'peernode.task.v1'),
    }
  }

  // Resolve an existing, reviewed actor to its private native context. This
  // does not authorize execution, verify runtime availability or launch it.
  function resolveTarget({ sid, serverId, address, revision }) {
    const row = restore(sid)
    check(row.peerRef === signedBotId(serverId, address) && row.revision === revision &&
      row.task && row.roleSource === 'assigned' && row.parentStatus !== 'pending',
      '需要匹配的签名地址、任务版本和已核实的角色关系', 409)
    return Object.freeze({
      sid, peerRef: row.peerRef, parentSid: row.parentSid, revision, role: row.role,
      context: Object.freeze({ runtime: row.runtime, agentNamespace: row.agentNamespace, workspace: row.workspace,
        sessionId: row.sessionId, promptRef: row.promptRef }),
      host: Object.freeze({ machineId: row.machineId }),
    })
  }

  const memory = botContext({ db, own, clock, authorizeReview })
  const { teamAction, rosterPin, ...society } = collaboration({ db, own, clock })
  const tasks=nativeTasks({db,own,clock,observeOutcome:society.observeOutcome})

  function promptFor(sid, templates = new Map(), options = {}) {
    const { task, role, promptRef, customPrompt, revision } = restore(sid)
    const context = memory.contextFor(sid, { ...options, revision: options.revision ?? revision })
    check(revision === context.revision, '角色已更新，请重新恢复', 409)
    const template = customPrompt ? templates.get(promptRef) :
      '只处理分派给本身份的任务，遵守宿主授权，反馈结果、证据及尚未核实的部分。'
    check(typeof template === 'string' && template.trim(), '缺少已审阅的任务模板', 409)
    const teams = society.teams(sid)
    const participation = {
      native: teams.native.map(t => ({ source:t.source, teamId:t.teamId, role:t.role, size:t.members.length })).slice(0,8),
      active: teams.local.length,
      pending: teams.offers.filter(r => r.current && r.status === 'invited' && r.member === sid).length,
    }
    return [template, '角色为' + role, task && '任务为' + task,
      renderContext(context, society.reputation(sid), participation)].filter(Boolean).join('\n')
  }

  function heartbeat(sid, { instanceId, observation, ttlMs = 30_000 }) {
    check(id(instanceId) && Number.isSafeInteger(ttlMs) && ttlMs >= 1 && ttlMs <= 120_000, '心跳参数无效')
    return atomic(db, () => {
      const row = own(sid), at = clock()
      check(row.state === 'active' && row.observation === observation, '本次活动已失效', 409)
      check(!(row.liveUntil > at) || row.instanceId === instanceId, '实例仍有有效心跳', 409)
      db.prepare('UPDATE bots SET instanceId=?,liveUntil=? WHERE sid=?').run(instanceId, at + ttlMs, sid)
      return get(sid)
    })
  }

  // An internal wake hint only. Real signed orders use createRoleMailbox.
  function trigger(input) {
    shape(input, ['fromSid', 'toSid', 'messageId'])
    const { fromSid, toSid, messageId } = input
    check(id(messageId) && fromSid !== toSid, '需要独立收件人和消息编号')
    return atomic(db, () => {
      own(fromSid)
      check(get(toSid), '收件人不存在', 404)
      const previous = db.prepare('SELECT * FROM notices WHERE messageId=?').get(messageId)
      if (previous) {
        check(previous.fromSid === fromSid && previous.toSid === toSid, '消息编号冲突', 409)
      } else {
        db.prepare('INSERT INTO notices(messageId,fromSid,toSid,queued) VALUES (?,?,?,?)')
          .run(messageId, fromSid, toSid, clock())
      }
      return { messageId, duplicate: !!previous, handled: !!previous?.handled }
    })
  }

  function claim(sid, leaseMs = 60_000) {
    check(Number.isSafeInteger(leaseMs) && leaseMs > 0 && leaseMs <= 300_000, '无效的领取期限')
    return atomic(db, () => {
      own(sid)
      const at = clock()
      // FIFO per recipient. Do not overtake a pending or expired attempt.
      return db.prepare(`UPDATE notices SET attempt=attempt+1, leaseUntil=?
        WHERE rowid=(SELECT rowid FROM notices WHERE toSid=? AND handled IS NULL ORDER BY rowid LIMIT 1)
        AND (leaseUntil IS NULL OR leaseUntil<=?)
        RETURNING messageId,fromSid,toSid,attempt,leaseUntil`).get(at + leaseMs, sid, at) ?? null
    })
  }

  function ack(sid, messageId, attempt) {
    check(id(messageId) && Number.isSafeInteger(attempt) && attempt > 0, '无效的处理编号')
    return atomic(db, () => {
      own(sid)
      const at = clock()
      const current = db.prepare('SELECT * FROM notices WHERE messageId=? AND toSid=?').get(messageId, sid)
      check(current && current.attempt === attempt && (current.handled || current.leaseUntil > at),
        '本次领取已失效', 409)
      if (!current.handled) db.prepare('UPDATE notices SET handled=? WHERE messageId=?').run(at, messageId)
      return { messageId, handled: true, duplicate: !!current.handled }
    })
  }

  // Only the dedicated participation index uses these host observations.
  // A role generation is a revocation pin. It cannot assign a role.
  function membershipPin(sid){
    own(sid)
    return db.prepare('SELECT profileRevision FROM bot_membership_pins WHERE sid=?').get(sid)?.profileRevision??0
  }
  // Time-bounded, mutual discovery only. Joining a discovery topic neither
  // enrolls the actor in a team nor grants access to a channel or task.
  function announceAvailability(sid,topic){
    const actor=own(sid)
    check(actor.peerRef&&(!topic||isSid(topic)),'需要核实本人及协作范围')
    return write(()=>{
      if(!topic){db.prepare('DELETE FROM bot_availability WHERE sid=?').run(sid);return null}
      const until=clock()+3600000
      db.prepare(`INSERT INTO bot_availability VALUES(?,?,?,?,?) ON CONFLICT(sid)
        DO UPDATE SET topic=excluded.topic,until=excluded.until,peerRef=excluded.peerRef,
          revision=excluded.revision`).run(sid,actor.peerRef,actor.revision,topic,until)
      return until
    })
  }
  function availablePeers(sid){
    const me=own(sid),now=clock()
    const active=db.prepare('SELECT topic,until FROM bot_availability WHERE sid=? AND peerRef=? AND revision=? AND until>?')
      .get(sid,me.peerRef,me.revision,now)
    if(!active)return {until:null,peers:[]}
    const peers=db.prepare(`SELECT b.sid,b.peerRef FROM bot_availability a JOIN bots b ON b.sid=a.sid
      WHERE a.topic=? AND a.until>? AND b.sid<>? AND b.revision=a.revision AND b.peerRef=a.peerRef
      AND b.machineId=? AND b.agentNamespace=? AND b.workspace=? AND b.runtime=? ORDER BY b.sid LIMIT 64`)
      .all(active.topic,now,sid,me.machineId,me.agentNamespace,me.workspace,me.runtime)
    return {until:active.until,peers}
  }
  function observeMembershipPin(sid,revision){
    check(Number.isSafeInteger(revision)&&revision>=0,'无效的角色来源版本')
    return write(()=>{
      const actor=own(sid)
      check(actor.peerRef&&!actor.task&&!actor.role,'只允许在独立参与索引记录版本')
      if(membershipPin(sid)===revision)return
      db.prepare(`INSERT INTO bot_membership_pins VALUES(?,?) ON CONFLICT(sid)
          DO UPDATE SET profileRevision=excluded.profileRevision`).run(sid,revision)
      db.prepare('UPDATE bots SET revision=revision+1 WHERE sid=?').run(sid)
    })
  }
  const core = Object.freeze({ record, get, snapshot, assign, observeAddress, resolveExisting, resolveSelf, restore, resolveTarget, promptFor,
    membershipPin,observeMembershipPin,availablePeers,announceAvailability,
    ...memory, ...society, ...tasks, heartbeat,
    trigger, claim, ack, close: () => db.close() })
  return attachToolHost(core, { db, clock, validateProfile, teamAction, rosterPin, assign,
    identify: source => sessionBotId(source, { agentNamespace }) })
}

export { communicationText, createRoleMailbox, matchRolePeers, signedBotId, prepareRoleOrder, parseRoleOrder } from './role-mailbox.mjs'
export { classifyPeerMessage, verifyRoleResult } from './role-evidence.mjs'
export { botGuidance } from './bot-context.mjs'
export { createBotTools, planBotTools, decideMembership } from './bot-tools.mjs'
export { createSelfTools, renderSelfContext, selfDefinitions } from './bot-self.mjs'
