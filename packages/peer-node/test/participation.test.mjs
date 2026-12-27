// Public APIs only. All participants, bindings and databases are disposable.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSessionBots, sessionBotId } from '../lib/session-bots.mjs'
import { cooperationSpec, openParticipation, readParticipation, discoverParticipants } from '../lib/participation.mjs'

function fixture(t) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'peer-participation-')))
  const file = join(workspace, 'local.sqlite')
  const handles = []
  t.after(() => {
    for (const h of handles) h.close()
    rmSync(workspace, { recursive: true, force: true })
  })
  const members = ['alpha', 'beta', 'gamma'].map((id, i) => ({
    id, address: 'n_' + String(i).repeat(43),
  }))
  const context = (sessionId, rows = members) => ({
    runtime: 'codex', workspace, sessionId, serverId: 'test-relay', members: rows,
  })
  const sid = id => sessionBotId(context(id))
  const prefix = id => sid(id).slice(0, 12)
  const read = (id, rows) => readParticipation(file, context(id, rows))
  function open(id, options = {}) {
    const h = openParticipation({
      file, context: context(id), validate: () => true,
      authorize: ({ sid: caller, memberSids }) => caller === sid(id) && memberSids.includes(caller),
      ...options,
    })
    handles.push(h)
    return h
  }
  function inspect(fn) {
    const core = openSessionBots({ file })
    try { return fn(core) } finally { core.close() }
  }
  const ref = (h, id) => list(h).candidates.find(c => c.sidPrefix === prefix(id)).memberRef
  return { workspace, file, members, context, sid, prefix, read, open, inspect, ref }
}

function restricted(result) {
  assert.equal(result.grantsExecution, false)
  assert.equal(result.grantsChannel, false)
  return result
}
const list = h => restricted(h.call({ action: 'list' }))
const invite = (h, memberRef, extra = {}) => restricted(h.call({
  action: 'invite', teamId: 'project', requestId: 'invite-1', memberRef, ...extra,
}))
const respond = (h, offer, action = 'accept') => restricted(h.call({ action, invitationId: offer.id }))

test('Codex declarations omit review and never offer task execution or identity selection', () => {
  const { name, inputSchema: schema } = cooperationSpec()
  assert.equal(name, 'peernode_cooperate')
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.required, ['action'])
  assert.deepEqual(schema.properties.action.enum, ['list', 'invite', 'accept', 'decline', 'withdraw', 'leave', 'available', 'hide'])
  assert.ok(!('taskId' in schema.properties) && !('sid' in schema.properties))
  const extended = cooperationSpec({ review: true }).inputSchema
  assert.ok(extended.properties.action.enum.includes('review'))
  assert.equal(extended.properties.revision.minimum, 1)
})

test('discovery is scoped to other verified sessions, without exposing private references', t => {
  const f = fixture(t)
  assert.equal(f.read('alpha'), null)
  assert.equal(existsSync(f.file), false)
  assert.throws(() => f.open('alpha', { validate: () => false }))
  assert.equal(existsSync(f.file), false)
  const h = f.open('alpha', { context: f.context('alpha', f.members.slice(0, 2)) })
  const me = list(h)
  assert.equal(me.sidPrefix, f.prefix('alpha'))
  assert.equal(me.candidates.length, 1)
  assert.equal(me.candidates[0].sidPrefix, f.prefix('beta'))
  assert.equal(me.candidates[0].relation, 'participant')
  assert.match(me.candidates[0].memberRef, /^[0-9a-f]{64}$/)
  assert.deepEqual([me.local, me.invitations, me.tasks, me.evidence], [[], [], [], []])
  for (const hidden of [f.workspace, f.sid('alpha'), f.sid('beta'), f.prefix('gamma'),
    ...f.members.flatMap(m => [m.id, m.address])]) assert.equal(JSON.stringify(me).includes(hidden), false)
  const before = readFileSync(f.file)
  const view = restricted(f.read('alpha'))
  assert.ok(!Object.hasOwn(view, 'candidates'))
  assert.equal(f.read('gamma'), null)
  assert.deepEqual(readFileSync(f.file), before)
  assert.equal(f.ref(f.open('gamma'), 'beta'), me.candidates[0].memberRef)
  assert.throws(() => invite(h, f.sid('beta')))
  assert.throws(() => invite(h, f.prefix('beta')))
})

test('unassigned participants independently consent, survive restart and can leave', t => {
  const f = fixture(t)
  const a = f.open('alpha')
  const b = f.open('beta')
  const c = f.open('gamma')
  const offer = invite(a, f.ref(a, 'beta'))
  assert.equal(offer.status, 'invited')
  assert.deepEqual(offer.confirmed, [])
  assert.equal(list(a).invitations[0].mine, false)
  assert.equal(list(b).invitations[0].mine, true)
  assert.deepEqual(list(c).invitations, [])
  assert.throws(() => respond(a, offer))
  assert.throws(() => respond(c, offer))
  assert.throws(() => respond(b, offer, 'withdraw'))
  a.close(); b.close(); c.close()
  assert.throws(() => list(b))
  const resumed = f.open('beta')
  assert.equal(list(resumed).invitations[0].invitationId, offer.id)
  const joined = respond(resumed, offer)
  assert.equal(joined.status, 'joined')
  assert.equal(joined.confirmed[0].role, 'member')
  assert.equal(respond(resumed, offer).duplicate, true)
  resumed.close()
  assert.equal(f.read('alpha').local[0].role, 'lead')
  assert.equal(f.read('beta').local[0].size, 2)
  assert.deepEqual(f.read('gamma').local, [])
  f.inspect(core => {
    for (const id of ['alpha', 'beta']) {
      const row = core.get(f.sid(id))
      assert.equal(row.roleSource, 'default')
      assert.equal(core.reputation(row.sid).status, 'unrated')
      assert.throws(() => core.resolveTarget({
        sid: row.sid, revision: row.revision, serverId: 'test-relay',
        address: f.members.find(m => m.id === id).address,
      }))
    }
  })
  assert.throws(() => respond(f.open('gamma'), offer, 'leave'))
  assert.equal(respond(f.open('beta'), offer, 'leave').status, 'left')
  assert.deepEqual(f.read('alpha').local, [])
  assert.deepEqual(f.read('beta').local, [])
  assert.throws(() => respond(f.open('beta'), offer))
})

test('read-only discovery never creates the authority store or mutates an existing file',t=>{
  const f=fixture(t)
  const ro=f.open('alpha',{readOnly:true})
  assert.equal(list(ro).candidates.length,2)
  assert.throws(()=>invite(ro,f.ref(ro,'beta')),{status:403})
  assert.throws(()=>readFileSync(f.file),{code:'ENOENT'})
  ro.close()
  const sender=f.open('alpha')
  const id=invite(sender,f.ref(sender,'beta'))
  respond(f.open('beta'),id)
  const before=readFileSync(f.file)
  const session=f.open('alpha',{readOnly:true})
  assert.equal(list(session).local.length,1)
  assert.throws(()=>respond(session,id,'withdraw'),{status:403})
  session.close()
  assert.deepEqual(readFileSync(f.file),before)
})

test('Codex resume retains the first verified creation observation without trusting a changed parent',t=>{
  const f=fixture(t)
  const proof={runtime:'codex',source:'codex.spawn',workspace:f.workspace,sessionId:'beta',
    parentSessionId:'alpha',created:200,evidenceRef:'a'.repeat(64)}
  const family=(p=proof)=>f.members.map(m=>m.id==='beta'?{...m,parent:'alpha',proof:p}:m)
  const open=(p,readOnly=false)=>f.open('alpha',{context:f.context('alpha',family(p)),readOnly})
  const sender=open()
  const offer=invite(sender,f.ref(sender,'beta'))
  sender.close()
  const updated={...proof,evidenceRef:'b'.repeat(64)}
  const resumed=open(updated)
  assert.deepEqual(list(resumed).createdChildren,[f.prefix('beta')])
  assert.equal(list(resumed).invitations[0].invitationId,offer.id)
  const reread=open(updated,true)
  assert.equal(list(reread).createdChildren.length,1)
  reread.close()
  f.inspect(core=>assert.equal(core.lineage(f.sid('beta')).creationRef,proof.evidenceRef))
  assert.throws(()=>open({...updated,parentSessionId:'gamma'}),{status:409})
  assert.throws(()=>open({...updated,runtime:'dsh'}),{status:409})
})

test('independent agents opt into the same topic; no unilateral discovery or implied membership',t=>{
  const f=fixture(t), a=f.open('alpha'), b=f.open('beta'), c=f.open('gamma')
  const discover=id=>discoverParticipants(f.file,{...f.context(id),
    address:f.members.find(a=>a.id===id).address})
  const offer={action:'available',teamId:'board-7'}
  restricted(a.call(offer))
  assert.deepEqual(discover('alpha'),[])
  restricted(c.call({...offer,teamId:'board-8'}))
  assert.deepEqual(discover('gamma'),[])
  restricted(b.call(offer))
  assert.deepEqual(discover('alpha').map(p=>p.sid),[f.sid('beta')])
  assert.deepEqual(discover('beta').map(p=>p.sid),[f.sid('alpha')])
  assert.equal(list(a).local.length,0)
  assert.equal(list(b).creator,null)
  restricted(b.call({action:'hide'}))
  assert.deepEqual(discover('alpha'),[])
  assert.throws(()=>a.call({...offer,sid:f.sid('beta')}))
  assert.throws(()=>a.call({...offer,teamId:'not a public id'}))
  const noGrant=f.open('alpha',{authorize:()=>false})
  assert.throws(()=>noGrant.call(offer),{status:403})
  restricted(b.call(offer))
  const proposed=invite(a,f.ref(a,'beta'))
  respond(b,proposed)
  restricted(a.call({action:'hide'}))
  assert.equal(discover('alpha').length,1)
  assert.equal(f.read('beta').local[0].size,2)
  respond(b,proposed,'leave')
  assert.equal(discover('alpha').length,0)
})

test('a repeated request must retain its entire recipient and team scope', t => {
  const f = fixture(t)
  const a = f.open('alpha'), b = f.open('beta')
  const beta = f.ref(a, 'beta'), gamma = f.ref(a, 'gamma')
  const first = invite(a, beta)
  const duplicate = invite(a, beta)
  assert.equal(duplicate.id, first.id)
  assert.equal(duplicate.duplicate, true)
  assert.throws(() => invite(a, gamma))
  assert.throws(() => invite(a, beta, { teamId: 'another' }))
  assert.throws(() => invite(a, beta, { memberRefs: [beta, gamma] }))
  assert.throws(() => invite(a, beta, { requestId: 'another' }))
  assert.equal(list(b).invitations.length, 1)
  assert.equal(respond(b, first, 'decline').status, 'declined')
  assert.equal(invite(a, beta).status, 'declined')
  assert.throws(() => respond(b, first))
  const next = invite(a, beta, { requestId: 'next' })
  assert.equal(respond(a, next, 'withdraw').status, 'withdrawn')
  assert.throws(() => respond(b, next))
  assert.deepEqual(list(b).invitations, [])
})

test('group acceptance requires the full roster and every participant to consent', t => {
  const f = fixture(t)
  const a = f.open('alpha'), b = f.open('beta'), c = f.open('gamma')
  const beta = f.ref(a, 'beta'), gamma = f.ref(a, 'gamma')
  const first = invite(a, beta, { memberRefs: [beta, gamma] })
  const partial = f.open('beta', { context: f.context('beta', f.members.slice(0, 2)) })
  assert.deepEqual(list(partial).invitations, [])
  assert.throws(() => respond(partial, first))
  assert.deepEqual(respond(b, first).confirmed, [])
  assert.throws(() => invite(a, gamma, { requestId: 'different-roster' }))
  const second = invite(a, gamma, { memberRefs: [gamma, beta], requestId: 'second' })
  assert.throws(() => respond(b, second))
  assert.equal(respond(c, second).confirmed[0].size, 3)
  for (const h of [a, b, c]) assert.equal(list(h).local.length, 1)
  assert.deepEqual(list(partial).local, [])
  respond(b, first, 'leave')
  for (const h of [a, b, c]) assert.deepEqual(list(h).local, [])
})

test('reuse a verified native team only when it covers every proposed participant', t => {
  const f = fixture(t)
  const members = ['alpha', 'beta'].map(id => ({ sid: f.sid(id) }))
  const a = f.open('alpha', { teamFor: () => [{ source: 'codex', members }] })
  const beta = f.ref(a, 'beta'), gamma = f.ref(a, 'gamma')
  const existing = invite(a, beta)
  assert.equal(existing.status, 'existing')
  assert.equal(existing.source, 'codex')
  assert.equal(existing.created, false)
  assert.deepEqual(f.read('beta').invitations, [])
  assert.deepEqual(f.read('alpha').local, [])
  assert.equal(invite(a, beta, { requestId: 'expanded', memberRefs: [beta, gamma] }).status, 'invited')
  assert.equal(list(a).invitations.length, 1)
})

test('model input cannot select another identity, grant, task, evidence or review', t => {
  const f = fixture(t)
  const context = f.context('alpha')
  const actor = f.open('alpha', { context })
  context.sessionId = 'beta'
  assert.equal(list(actor).sidPrefix, f.prefix('alpha'))
  for (const input of [
    { action: 'list', sid: f.sid('beta') }, { action: 'list', sessionId: 'beta' },
    { action: 'list', role: 'lead' }, { action: 'list', grantsExecution: true },
    { action: 'list', proof: {} }, { action: 'assign' }, { action: 'dispatch' },
    { action: 'review', revision: 1, taskId: 'job', passed: true },
  ]) assert.throws(() => actor.call(input))
  assert.throws(() => actor.observe({ workspace: f.workspace, actorSessionId: 'alpha' }))
  assert.throws(() => f.open('absent'))
  assert.throws(() => f.open('alpha', { context: f.context('alpha', [f.members[0], f.members[0]]) }))
  const changed = [{ ...f.members[0], address: f.members[1].address }, f.members[1]]
  assert.throws(() => f.open('alpha', { context: f.context('alpha', changed) }))
  const switched = f.context('alpha', [{ ...f.members[0], address: 'n_' + 'z'.repeat(43) }])
  assert.throws(() => f.open('alpha', { context: switched }))
  assert.throws(() => readParticipation(f.file, switched))
})

test('authorization must remain live during a decision and cannot be borrowed from others', t => {
  const f = fixture(t)
  const a = f.open('alpha')
  const offer = invite(a, f.ref(a, 'beta'))
  assert.throws(() => respond(f.open('beta', { authorize: undefined }), offer))
  assert.throws(() => respond(f.open('beta', { authorize: () => Promise.resolve(true) }), offer))
  let live = true
  const b = f.open('beta', {
    validate: () => live,
    authorize({ action, sid, memberSids }) {
      assert.equal(sid, f.sid('beta'))
      assert.equal(action, 'accept')
      assert.deepEqual(new Set(memberSids), new Set([f.sid('alpha'), f.sid('beta')]))
      live = false
      return true
    },
  })
  assert.throws(() => respond(b, offer))
  assert.throws(() => list(b))
  assert.equal(f.read('beta').invitations[0].status, 'invited')
  assert.deepEqual(f.read('alpha').local, [])
})

test('role revision changes invalidate old consent and prevent stale invitation replays', t => {
  const f = fixture(t)
  const a = f.open('alpha'), b = f.open('beta')
  const beta = f.ref(a, 'beta')
  const original = invite(a, beta)
  respond(b, original)
  assert.equal(f.read('alpha').local.length, 1)
  f.inspect(core => {
    const id = f.sid('beta')
    core.assign(id, { role: 'reviewer' }, core.get(id).revision)
  })
  assert.deepEqual(f.read('alpha').local, [])
  assert.deepEqual(f.read('beta').invitations, [])
  assert.throws(() => respond(f.open('beta'), original))
  assert.throws(() => invite(a, beta))
  const fresh = invite(a, beta, { requestId: 'reconfirm' })
  assert.equal(fresh.status, 'invited')
  assert.equal(respond(f.open('beta'), fresh).status, 'joined')
})

test('external role versions invalidate both the read projection and future consent without granting work', t=>{
  const f=fixture(t)
  const lead=f.open('alpha'), member=f.open('beta')
  const offer=invite(lead,f.ref(lead,'beta'))
  assert.equal(respond(member,offer).status,'joined')
  const before=f.read('alpha')
  assert.equal(before.local.length,1)
  assert.match(before.local[0].teamId,/^pn\.[a-f0-9]{24}$/)
  assert(!JSON.stringify(before.local).includes('project'))
  const changed=f.members.map(m=>m.id==='alpha'?{...m,roleRevision:4}:m)
  assert.equal(f.read('beta',changed).local.length,0)
  const next=f.open('beta',{context:f.context('beta',changed)})
  assert.equal(list(next).local.length,0)
  assert.throws(()=>respond(next,offer))
  f.inspect(core=>{
    assert.equal(core.membershipPin(f.sid('alpha')),4)
    assert.equal(core.get(f.sid('alpha')).roleSource,'default')
    assert.equal(core.get(f.sid('alpha')).task,null)
  })
})

test('a roster revision changed during approval voids the attempted acceptance', t => {
  const f = fixture(t)
  const a = f.open('alpha')
  const offer = invite(a, f.ref(a, 'beta'))
  let approved = 0
  const b = f.open('beta', {
    authorize({ action }) {
      assert.equal(action, 'accept')
      f.inspect(core => {
        const sid = f.sid('alpha')
        core.assign(sid, { role: 'coordinator' }, core.get(sid).revision)
      })
      ++approved
      return true
    },
  })
  assert.throws(() => respond(b, offer), { status: 409 })
  assert.equal(approved, 1)
  assert.deepEqual(f.read('beta').local, [])
  assert.deepEqual(f.read('alpha').invitations, [])
  assert.throws(() => respond(f.open('beta'), offer))
})

test('invalid audience selections cannot create or modify invitations', t => {
  const f = fixture(t)
  const a = f.open('alpha'), b = f.open('beta')
  const beta = f.ref(a, 'beta'), gamma = f.ref(a, 'gamma')
  const alpha = f.ref(b, 'alpha')
  assert.throws(() => invite(a, alpha))
  for (const memberRefs of [[], [beta, beta], [gamma], [beta, alpha], [beta, f.sid('gamma')]]) {
    assert.throws(() => invite(a, beta, { memberRefs }))
  }
  assert.deepEqual(list(a).invitations, [])
  const offer = invite(a, beta)
  assert.throws(() => b.call({ action: 'accept', invitationId: offer.id, memberRef: gamma }))
  assert.throws(() => b.call({ action: 'accept', invitationId: offer.id, sid: f.sid('alpha') }))
  assert.equal(list(b).invitations[0].status, 'invited')
})

test('verified creation survives a separate team lifecycle; parent metadata alone never proves birth', t => {
  const f = fixture(t)
  f.members[1].parent = 'alpha'
  const unverified = f.open('beta')
  assert.equal(list(unverified).creator, null)
  unverified.close()
  f.members[1].proof = {
    runtime: 'codex', workspace: f.workspace, sessionId: 'beta', parentSessionId: 'alpha',
    source: 'codex.spawn', created: 100, evidenceRef: 'a'.repeat(64),
  }
  const a = f.open('alpha'), b = f.open('beta'), c = f.open('gamma')
  assert.equal(list(b).creator, f.prefix('alpha'))
  assert.deepEqual(list(a).createdChildren, [f.prefix('beta')])
  const invitation = invite(c, f.ref(c, 'beta'))
  respond(b, invitation)
  assert.equal(list(b).creator, f.prefix('alpha'))
  respond(b, invitation, 'leave')
  assert.equal(f.read('beta').storedCreator, f.sid('alpha'))
  assert.equal(list(b).local.length, 0)
  assert.deepEqual(list(b).evidence, [])
})
