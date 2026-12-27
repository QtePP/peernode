import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSessionBots, createBotTools } from 'peer-node/session-bots'

// Generate a private, disposable v4-shaped DB. All identifiers are inert;
// no private material, native sessions, network or running stores are used.
test('v4 keeps profiles and native parents, never infers a creator or group consent, and reopens v8',async t=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'core-upgrade-'))
  const file=join(root,'index.sqlite')
  let core=openSessionBots({file})
  t.after(()=>{ core?.close(); rmSync(root,{recursive:true,force:true}) })
  const serverId='unit-relay'
  function add(n,parentSid) {
    const row=core.record({runtime:'codex',workspace:'/unit',sessionId:'thread'+n,
      event:'created',task:'核对版本',role:'开发',parentSid})
    const address='n_'+String(n).padStart(43,'0')
    core.observeAddress(row.sid,{address,serverId})
    return {sid:row.sid,revision:row.revision,address,serverId}
  }
  const lead=add(1), member=add(2,lead.sid)
  const old=core.restore(member.sid)
  core.remember(member.sid,{revision:1,kind:'progress',eventId:'scope',summary:'核对中'})
  core.close()
  core=null
  const db=new DatabaseSync(file)
  try {
    db.exec(`DROP TABLE bot_availability;
      DROP TABLE bot_membership_pins;
      DROP TABLE bot_native_births;
      DROP TABLE bot_delegations;
      ALTER TABLE bots DROP COLUMN issuerPeerRef;
      ALTER TABLE bot_invites DROP COLUMN roster;
      PRAGMA user_version=4;`)
    db.prepare("INSERT INTO bot_invites VALUES (?,?,?,?,1,1,'joined',?)")
      .run('0'.repeat(64),'scope',lead.sid,member.sid,Date.now())
  } finally {db.close()}
  core=openSessionBots({file})
  assert.equal(core.restore(member.sid).peerRef,old.peerRef)
  assert.equal(core.lineage(member.sid).nativeParentSid,lead.sid)
  assert.equal(core.lineage(member.sid).creatorSid,null)
  assert.equal(core.contextFor(member.sid).latest.summary,'核对中')
  assert.equal(core.teams(member.sid).offers[0].current,false)
  const plan={teamId:'scope',leadSid:lead.sid,memberSids:[lead.sid,member.sid]}
  assert.throws(()=>core.confirmedTeam(lead.sid,plan),{status:409})
  const act=(actor,input)=>createBotTools({core,...actor,authorize:r=>r.action==='peernode_team'}).call('peernode_team',input)
  const invite=await act(lead,{action:'invite',teamId:plan.teamId,memberSid:member.sid,requestId:'new'})
  await act(member,{action:'accept',invitationId:invite.id})
  const confirmed=core.confirmedTeam(lead.sid,plan)
  core.close()
  core=openSessionBots({file})
  assert.deepEqual(core.confirmedTeam(member.sid,plan),confirmed)
  assert.equal(core.teams(lead.sid).local.length,1)
})
