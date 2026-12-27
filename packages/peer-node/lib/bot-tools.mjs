// Only the runtime host holds a core, transport, templates and creation
// callbacks. Give model code the selected tool declarations and call handler.
import { createHash } from 'node:crypto'
import { atomic, check } from './store.mjs'
import { exact, identifier } from './bot-context.mjs'

const hosts = new WeakMap()
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const declarations = {
  peernode_self: ['核对自己的稳定身份、角色、创建者和独立验收履历。'],
  peernode_recall: ['恢复本单的进度、下一步、经历和已复核经验。'],
  peernode_remember: ['保存获准的本单摘要。lesson 需证据，不能自我复核。',
    ['eventId','kind','summary'], ['next','evidenceRef']],
  peernode_directory: ['查询本单参与者和现有联系人交集，按角色定位。'],
  peernode_dispatch: ['发送获批的定向任务。同角色多人时必须指定 toSid。',
    ['taskId','role','task'], ['toSid']],
  peernode_forward: ['按原信编号和新的获批短说明转交任务，不自动复制原文。',
    ['messageId','role','task'], ['toSid']],
  peernode_create_bot: ['按稳定请求编号请求创建独立原生子会话，指定任务、角色和模板。',
    ['requestId','task','role','promptRef']],
  peernode_team: ['先列出原生团队。邀请时指定 teamId、memberSid、requestId，多人须列出含本人的 memberSids。回应时指定 invitationId。',
    ['action'], ['teamId','memberSid','memberSids','requestId','invitationId']],
}

// Register a tool once. An already mounted implementation must explicitly
// delegate to the core contract; name equality never implies compatibility.
export function planBotTools(registeredNames = [], { coreToolOwnership = 'core' } = {}) {
  check(Array.isArray(registeredNames) && registeredNames.every(n => typeof n === 'string' && n),
    '需要当前步骤的已注册工具名')
  check(['core','plugin'].includes(coreToolOwnership), '需要指定唯一的同名工具提供方')
  const occupied = new Set(registeredNames)
  const names = Object.keys(declarations)
  const shared = ['peernode_directory','peernode_team']
  const reserved = coreToolOwnership === 'plugin' ? shared : []
  return {
    coreToolOwnership, reserved,
    register: names.filter(n => !occupied.has(n) && !reserved.includes(n)),
    conflicts: names.filter(n => occupied.has(n)),
    external: [...occupied].filter(n => !Object.hasOwn(declarations,n)),
  }
}

function definition(name, actions) {
  const [description, required = [], optional = []] = declarations[name]
  const properties = Object.fromEntries([...required,...optional].map(k => [k, { type:'string' }]))
  if (properties.kind) properties.kind.enum = ['progress','experience','lesson']
  if (properties.memberSids) properties.memberSids = { type:'array', items:{type:'string'},
    minItems:2, maxItems:64, uniqueItems:true }
  if (properties.action) properties.action.enum = actions ? ['list','invite','accept','decline','leave','withdraw'] : ['list']
  return { name, description, inputSchema: { type:'object', properties, required:[...required], additionalProperties:false } }
}

export function attachToolHost(core, hooks) {
  hosts.set(core, hooks)
  return core
}

// Consent to a local roster is independent of a job or command grant.
// This is a host boundary, not a model-selectable identity or callback.
export function decideMembership({core,sid,input,authorize}) {
  const host=hosts.get(core)
  check(host&&typeof authorize==='function','缺少队籍宿主',403)
  const user=core.restore(sid)
  const offer=input.action==='invite'?null:core.teams(sid).offers.find(i=>i.id===input.invitationId&&i.current)
  const roster=input.action==='invite'?(input.memberSids??[sid,input.memberSid]):offer?.memberSids
  check(Array.isArray(roster)&&roster.includes(sid),'无法核实成员清单',409)
  const members=Object.freeze([...roster])
  const accepted=host.rosterPin(members,true)
  const request=Object.freeze({...input,...(input.memberSids?{memberSids:members}:{})})
  check(authorize(Object.freeze({sid,members,request,rosterPin:accepted}))===true,'未授权本次队籍操作',403)
  return {...host.teamAction(sid,user.revision,request,accepted,true),grantsChannel:false,grantsExecution:false}
}

export function createBotTools({ core, sid, revision, serverId, address, taskId, templates,
  mailbox, authorize, createChild, resolveChild, nativeTeam, available, registeredNames = [], coreToolOwnership = 'core' }) {
  const host = hosts.get(core)
  check(host && (taskId === undefined || identifier(taskId)), '需要受信的任务宿主')
  const { db, clock, validateProfile, teamAction, identify } = host
  const scope = Object.freeze({ revision, taskId })
  const pin = Object.freeze({ sid, revision, address, serverId })
  const current = () => core.resolveTarget(pin)
  const target = current()
  const actions = typeof authorize === 'function'
  const names = ['peernode_self','peernode_recall','peernode_team']
  if (actions) {
    names.push('peernode_remember')
    if (typeof createChild === 'function' && typeof resolveChild === 'function') names.push('peernode_create_bot')
  }
  function checkMailbox() {
    const b = mailbox?.binding
    check(b && b.sid === sid && b.address === address && b.serverId === serverId &&
      b.role === target.role && b.revision === revision, '信箱与本次执行目标不一致', 409)
  }
  if (mailbox && actions) {
    checkMailbox()
    names.push('peernode_directory','peernode_dispatch','peernode_forward')
  }
  const plan = () => planBotTools(typeof registeredNames === 'function' ? registeredNames() : registeredNames,
    { coreToolOwnership })
  const visible = () => {
    const { register } = plan()
    return names.filter(name => register.includes(name) && (!available || available(name) === true))
  }
  const canUse = name => {
    current()
    check(visible().includes(name), '工具未在本轮开放', 403)
  }
  async function approve(name, input, team) {
    canUse(name)
    check(actions && await authorize(Object.freeze({ action: name, sid, taskId, revision, input, team })) === true,
      '操作未获本次授权', 403)
    canUse(name)
  }
  function note(eventId, summary, evidenceRef) {
    core.remember(sid, { ...scope, eventId, kind:'experience', summary, evidenceRef })
  }

  async function spawn(input) {
    exact(input, ['requestId','role','task','promptRef'])
    const { requestId, role, task, promptRef } = input
    check(identifier(requestId) && role && task && identifier(promptRef), '需要独立子任务、角色和模板')
    validateProfile(input)
    const template = templates?.get(promptRef)
    check(typeof template === 'string' && template.trim(), '需要已审阅的子任务模板')
    await approve('peernode_create_bot', input)
    const fingerprint = hash([revision, taskId, role, task, promptRef, template])
    const operation = Object.freeze({ ...input, parentSid:sid, parentRevision:revision, context:'fresh' })
    const prior = atomic(db, () => {
      current()
      const saved = db.prepare('SELECT * FROM bot_creations WHERE sid=? AND requestId=?').get(sid,requestId)
      if (saved) check(saved.fingerprint === fingerprint, '子任务创建编号冲突', 409)
      else db.prepare(`INSERT INTO bot_creations(sid,requestId,revision,taskId,fingerprint,at)
        VALUES (?,?,?,?,?,?)`).run(sid,requestId,revision,taskId ?? '',fingerprint,clock())
      return saved
    })
    // After a crash or timeout, re-resolve the original request. Never spawn
    // twice merely because the host did not return a receipt.
    if (!prior) {
      canUse('peernode_create_bot')
      await createChild(operation)
    }
    canUse('peernode_create_bot')
    const source = await resolveChild(operation)
    canUse('peernode_create_bot')
    if (!source) return { requestId, sid:prior?.childSid ?? null, status:'unconfirmed', duplicate:!!prior }
    check(source.requestId === requestId && source.parentSid === sid &&
      (source.parentSessionId === undefined || source.parentSessionId === target.context.sessionId) &&
      source.verified === true && !source.archived && Number.isSafeInteger(source.created),
    '未核实原生派生关系', 409)
    const { runtime, workspace, sessionId, created } = source
    const child = { runtime, workspace, sessionId, event:'created', at:created,
      parentSid:sid, role, task, promptRef }
    const childSid = identify(child)
    check(childSid !== sid && (!prior?.childSid || prior.childSid === childSid), '子任务身份已变化', 409)
    const result = atomic(db, () => {
      current()
      const existing = core.get(childSid)
      check(!existing || (existing.parentSid === sid || !existing.parentSid) &&
        (!existing.task || existing.task === task) &&
        (existing.roleSource !== 'assigned' || existing.role === role), '不能接管其他任务', 409)
      core.record(child)
      const saved = core.restore(childSid)
      check(saved.parentSid === sid && (!saved.customPrompt || saved.promptRef === promptRef),
        '原生资料与委托不符', 409)
      if (saved.roleSource !== 'assigned' || !saved.task || !saved.customPrompt)
        host.assign(childSid, { role, task, promptRef }, saved.revision)
      if (source.address) {
        check(source.serverId === serverId && source.address !== address, '子任务需要自己的签名地址')
        core.observeAddress(childSid, { address:source.address, serverId, issuerAddress:source.issuerAddress })
      }
      const status = db.prepare(`UPDATE bot_creations SET childSid=? WHERE sid=? AND requestId=?
        AND (childSid IS NULL OR childSid=?)`).run(childSid,sid,requestId,childSid)
      check(status.changes, '子任务创建结果冲突', 409)
      return core.get(childSid)
    })
    note('child.' + hash(requestId), '已核实独立子任务的原生派生关系', childSid)
    return { requestId, sid: childSid, parentSid: sid, revision:result.revision, duplicate:!!prior,
      status:result.addressRecorded ? 'address-matched' : 'native-only', wakeVerified:false }
  }

  async function call(name, args = {}) {
    canUse(name)
    check(args && Object.getPrototypeOf(args) === Object.prototype, '参数无效')
    const input = Object.freeze({ ...args, ...(Array.isArray(args.memberSids)
      ? { memberSids:Object.freeze([...args.memberSids]) } : {}) })
    switch (name) {
      case 'peernode_self':
        exact(input, [])
        return { sid, peerRef:target.peerRef, revision, taskId, role:target.role, task:core.get(sid).task,
          runtime:target.context.runtime,
          lineage:core.lineage(sid), reputation:core.reputation(sid) }
      case 'peernode_recall':
        exact(input, [])
        return core.contextFor(sid,scope)
      case 'peernode_remember':
        exact(input,['eventId','kind','summary','next','evidenceRef'])
        await approve(name,input)
        return core.remember(sid,{ ...input,...scope })
      case 'peernode_create_bot':
        return spawn(input)
      case 'peernode_team': {
        if (input.action === 'list') {
          exact(input,['action'])
          return core.teams(sid)
        }
        const existing = input.action === 'invite' ? null :
          core.teams(sid).offers.find(o => o.id === input.invitationId && o.current)
        if (input.action !== 'invite') check(existing, '邀请不存在或已过期', 409)
        const intended = existing?.memberSids ?? input.memberSids ?? [sid,input.memberSid]
        check(Array.isArray(intended) && intended.includes(sid), '成员清单无效')
        const team = Object.freeze({ teamId:existing?.teamId ?? input.teamId, rosterPin:host.rosterPin(intended),
          leadSid:existing?.lead ?? sid, memberSids:Object.freeze([...intended]) })
        await approve(name,input,team)
        if (input.action === 'invite' && nativeTeam) {
          const other = core.get(input.memberSid)
          if (other?.runtime === target.context.runtime && ['codex','dsh'].includes(other.runtime)) {
            const found = await nativeTeam({ sid, memberSid:other.sid, runtime:other.runtime, memberSids:team.memberSids })
            canUse(name)
            if (found?.status === 'existing') {
              check(identifier(found.teamId) && (intended.length === 2 ||
                intended.every(id=>found.memberSids?.includes(id))), '原生团队未覆盖全部成员', 409)
              return { status:'existing', source:other.runtime, teamId:found.teamId }
            }
            check(found?.status === 'unavailable', '原生团队状态待核对', 409)
          }
        }
        return teamAction(sid, revision, input, team.rosterPin)
      }
      case 'peernode_directory':
        exact(input, [])
        await approve(name,input)
        checkMailbox()
        {
          const contacts = await mailbox.discover()
          canUse(name)
          return contacts.map(({sid,role,restricted,relayOnline})=>({sid,role,restricted,relayOnline}))
        }
      case 'peernode_dispatch':
      case 'peernode_forward': {
        await approve(name,input)
        checkMailbox()
        const method = name === 'peernode_dispatch' ? 'dispatch' : 'forward'
        const result = await mailbox[method](input)
        current()
        check(result.fromSid === sid, '投递身份待核对', 409)
        note('mail.' + result.messageId, method === 'dispatch' ? '任务已投递，待核对处理结果' : '任务已转发，待核对处理结果', result.messageId)
        return result
      }
      default: check(false, '工具没有开放', 403)
    }
  }
  return Object.freeze({
    get conflicts() { current(); return plan().conflicts },
    get names() { current(); return visible() },
    get definitions() { current(); return visible().map(name => definition(name,actions)) },
    prompt() {
      current()
      return core.promptFor(sid,templates,scope) + '\n当前可用的 PeerNode 工具为 ' + visible().join('、')
    },
    call,
  })
}
