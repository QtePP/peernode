import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { openRelay } from '../../peer-node/lib/relay.mjs'
import { createIdentity } from '../../peer-node/web/identity.js'
import { openSessionBots } from '../../peer-node/lib/session-bots.mjs'
import { singleOrderGrant } from '../../../integration/test/host-grant.mjs'

import { apply } from '../index.js'
import { classifyFeedMessage } from '../src/peernode-bridge.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Handle the signed requests in memory. Never start a listener or forward
// unknown URLs. Keep real signing, transport validation and SQLite storage.
function inProcessRelay(t) {
  const relay = openRelay({ directory: ':memory:' })
  const url = 'https://relay.invalid'
  t.after(() => relay.close())
  t.mock.method(globalThis, 'fetch', async (input, options = {}) => {
    if (input === url + '/v1/info' && (options.method ?? 'GET') === 'GET') {
      return Response.json(relay.info)
    }
    assert.equal(input, url + '/v1')
    assert.equal(options.method, 'POST')
    assert.equal(new Headers(options.headers).get('content-type'), 'application/jose')
    try {
      return Response.json(await relay.handle(options.body, options.signal))
    } catch (error) {
      if (!Number.isInteger(error.status)) throw error
      return Response.json({ error: error.message }, { status: error.status })
    }
  })
  return { url }
}

function createFakeDshContext() {
  const listeners = new Map()
  const tools = new Map()
  const sections = []
  const contexts = []
  const disposers = []
  const liveAgents = new Map()
  const dshTasks = []
  const wakeCalls = []
  const activationCalls = []

  const ctx = {
    on(event, fn) {
      const list = listeners.get(event) || []
      list.push(fn)
      listeners.set(event, list)
      return () => {
        const cur = listeners.get(event) || []
        listeners.set(event, cur.filter(item => item !== fn))
      }
    },
    async emitAsync(event, ...args) {
      for (const fn of listeners.get(event) || []) {
        await fn(...args)
      }
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => cleanup?.()
    },
    agents: {
      list: () => [...liveAgents.values()],
      get: (id) => liveAgents.get(id),
    },
    sessions: {
      get: (id) => liveAgents.get(id)?.session,
    },
    systemPrompt: {
      section(def) {
        sections.push(def)
        return () => {}
      },
      context(def) {
        contexts.push(def)
        return () => {}
      },
    },
    tools: {
      register(def) {
        const toolName = def['name']
        tools.set(toolName, def)
        return () => tools.delete(toolName)
      },
    },
    subagents: {
      async startActivation(spec) {
        activationCalls.push(spec)
        return {
          childId: spec.childId,
          name: spec['name'],
          result: Promise.resolve({ output: [], stopReason: 'completed' }),
          async dispose() {},
        }
      },
      async sendMessage(sender, targetId, content) {
        wakeCalls.push({ via: 'subagents.sendMessage', senderId: sender['id'], targetId, content })
        return 'msg-subagent-1'
      },
    },
    sessionController: {
      async prompt(req) {
        wakeCalls.push({ via: 'sessionController.prompt', req })
        return { accepted: true }
      },
    },
    agentTeams: {
      isEnabled: () => true,
      listTasks: () => [...dshTasks],
      async createTask(_caller, req) {
        const task = { id: `dsh-task-${dshTasks.length + 1}`, ...req, status: 'pending' }
        dshTasks.push(task)
        return task
      },
    },
  }

  return {
    ctx,
    tools,
    sections,
    contexts,
    liveAgents,
    dshTasks,
    wakeCalls,
    activationCalls,
    disposeAll() {
      for (const fn of disposers) fn()
    },
  }
}

test('Safe defaults: no auto-connect, no key generation, no user-message role leakage, fail-closed auth, no core tool name collision', async (t) => {
  const peerNodeDir = path.resolve(__dirname, '../../peer-node')
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-peernode-bots-safe-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  const dsh = createFakeDshContext()
  const plugin = apply(dsh.ctx, {
    relayUrl: 'http://127.0.0.1:1', // intentionally unreachable to prove no auto-connect
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'bots.sqlite'),
    peerNodePackageDir: peerNodeDir,
    hostLabel: 'dsh-safe-test',
  })
  t.after(() => dsh.disposeAll())

  const { store: botStore, bridge, config } = plugin

  // 1. Default config is fail-closed and avoids colliding with core's peernode_directory / peernode_team
  assert.equal(config.autoConnect, false)
  assert.equal(config.allowKeyGeneration, false)
  assert.equal(config.allowAutoFollow, false)
  assert.equal(config.autoSyncProfile, false)
  assert.equal(config.allowTeamAnnouncements, false)
  assert.equal(config.requireAuthorization, true)
  assert.equal(config.coreToolOwnership, 'core')

  assert.deepEqual(
    [...dsh.tools.keys()].sort(),
    [
      'dsh_peernode_directory',
      'dsh_peernode_team',
      'peernode_feed',
      'peernode_memory',
      'peernode_role_order',
      'peernode_send',
      'peernode_spawn_bot',
      'peernode_wake_bot',
    ],
  )
  assert.equal(dsh.tools.has('peernode_directory'), false)
  assert.equal(dsh.tools.has('peernode_team'), false)

  // 2. agent/created registers local Bot only — does not auto-connect or generate keys on disk
  const aliceAgent = { id: 'sess-safe-alice', name: 'SafeAlice', session: { id: 'sess-safe-alice', cwd: tmpDir } }
  dsh.liveAgents.set(aliceAgent['id'], aliceAgent)
  await dsh.ctx.emitAsync('agent/created', { agent: aliceAgent, source: 'startup' })

  const aliceBot = botStore.getBot('sess-safe-alice')
  assert.equal(aliceBot.peerId, null)
  assert.equal(aliceBot.relayRegistered, false)
  assert.equal(fs.existsSync(path.join(tmpDir, 'identities')), false)

  // 3. Raw user/message text is NEVER copied into role or synced to relay profile
  await dsh.ctx.emitAsync('session/event', aliceAgent.session, {
    type: 'user/message',
    ['data']: { content: [{ type: 'text', text: 'Private secret user prompt that must never become role or relay profile' }] },
  })
  const aliceAfterMsg = botStore.getBot('sess-safe-alice')
  assert.equal(aliceAfterMsg.role, '')
  assert.equal(aliceAfterMsg.roleLocked, false)
  assert.equal(aliceAfterMsg.firstTask, '')

  // 4. Local directory read works without relay/auth, while relay_query / send / feed / team-create / role-order fail closed
  const localDir = await dsh.tools.get('dsh_peernode_directory').execute({}, { agent: aliceAgent })
  assert.equal(localDir.relayConnected, false)
  assert.equal(localDir.count, 1)

  await assert.rejects(
    () => dsh.tools.get('dsh_peernode_directory').execute({ queryRelay: true }, { agent: aliceAgent }),
    (err) => err.code === 'AUTHORIZATION_REQUIRED',
  )
  await assert.rejects(
    () => dsh.tools.get('peernode_send').execute({ mode: 'public', text: 'blocked' }, { agent: aliceAgent }),
    (err) => err.code === 'AUTHORIZATION_REQUIRED',
  )
  await assert.rejects(
    () => dsh.tools.get('peernode_feed').execute({}, { agent: aliceAgent }),
    (err) => err.code === 'AUTHORIZATION_REQUIRED',
  )
  await assert.rejects(
    () => dsh.tools.get('dsh_peernode_team').execute({ action: 'create', name: 'BlockedTeam' }, { agent: aliceAgent }),
    (err) => err.code === 'AUTHORIZATION_REQUIRED',
  )
  await assert.rejects(
    () => dsh.tools.get('peernode_role_order').execute({ to: 'Bob', taskId: 'task-1', role: 'auditor', task: 'audit' }, { agent: aliceAgent }),
    (err) => err.code === 'AUTHORIZATION_REQUIRED',
  )

  // 5. Missing identity fails closed when allowKeyGeneration is false (no key file created)
  await assert.rejects(
    () => bridge.ensureIdentity('sess-safe-alice'),
    (err) => err.code === 'IDENTITY_MISSING_KEYGEN_DISABLED',
  )
  assert.equal(fs.existsSync(path.join(tmpDir, 'identities')), false)

  // 6. SDK receipt classification unit check (#632 receipt vs reply candidate)
  const sdkReceipt = classifyFeedMessage(
    { id: 'm-632', parentId: 'm-631', requestId: 'pee1-receipt-631', receipt: true },
    JSON.stringify({ schema: 'peernode.receipt/1', status: 'received' }),
  )
  assert.equal(sdkReceipt.isReceipt, true)
  assert.equal(sdkReceipt.isAgentReply, false)
  assert.equal(sdkReceipt.messageKind, 'receipt')

  const realReply = classifyFeedMessage(
    { id: 'm-625', parentId: 'm-624', requestId: 'dsh-reply-1' },
    'Verified findings attached.',
  )
  assert.equal(realReply.isReceipt, false)
  // No original metadata: a parent ID alone cannot establish the reverse edge.
  assert.equal(realReply.isAgentReply, false)
  assert.equal(realReply.executionConfirmed, false)
})

test('Signed in-process relay: reuse, lineage, role orders, encrypted feeds, consent and receipts', async t => {
  const relay = inProcessRelay(t)
  const peerNodeDir = path.resolve(__dirname, '../../peer-node')
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-peernode-bots-auth-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  // Pre-provisioned in-memory identities (simulating existing identities reused without writing new keys)
  const existingIdentities = new Map([
    ['sess-alice', await createIdentity()],
    ['sess-bob', await createIdentity()],
    ['sess-carol', await createIdentity()],
    ['sess-observer', await createIdentity()],
  ])

  const grant = singleOrderGrant()
  const authLog = []
  let denyBobBodyDecrypt = false

  const dsh = createFakeDshContext()
  const plugin = apply(dsh.ctx, {
    relayUrl: relay.url,
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'bots.sqlite'),
    peerNodePackageDir: peerNodeDir,
    hostLabel: 'dsh-test-host',
    autoConnect: false,
    allowKeyGeneration: false, // strictly reuse pre-existing identities, never generate keys on disk
    allowAutoFollow: false,
    roleRouteFor: grant.config.roleRouteFor,
    allowTeamAnnouncements: false,
    requireAuthorization: true,
    identityResolver: (botId) => existingIdentities.get(botId) || null,
    authorize: (req) => {
      authLog.push(req)
      if (req.action === 'peernode_role_order') return grant.config.authorize(req)
      if (denyBobBodyDecrypt && req.action === 'peernode_feed' && req.stage === 'body' && req.botId === 'sess-bob') {
        return false
      }
      return true
    },
  })
  t.after(() => dsh.disposeAll())

  const { store: botStore, bridge } = plugin

  // 1. Register & explicitly connect existing identities (Alice, Bob, Observer)
  const aliceAgent = { id: 'sess-alice', name: 'Alice', session: { id: 'sess-alice', header: { cwd: tmpDir } } }
  const bobAgent = { id: 'sess-bob', name: 'Bob', session: { id: 'sess-bob', header: { cwd: tmpDir } } }
  const observerAgent = { id: 'sess-observer', name: 'Observer', session: { id: 'sess-observer', cwd: tmpDir } }
  dsh.liveAgents.set(aliceAgent['id'], aliceAgent)
  dsh.liveAgents.set(bobAgent['id'], bobAgent)
  dsh.liveAgents.set(observerAgent['id'], observerAgent)

  await plugin.ensureAgentRegistered(aliceAgent, { role: 'Security Lead', connect: true })
  await plugin.ensureAgentRegistered(bobAgent, { role: 'Protocol Reviewer', connect: true })
  await plugin.ensureAgentRegistered(observerAgent, { role: 'Read-Only Observer', connect: true })

  // Verify pre-existing identities were reused and NO key files were created on disk
  assert.equal(botStore.getBot('sess-alice').peerId, existingIdentities.get('sess-alice')['id'])
  assert.equal(botStore.getBot('sess-bob').peerId, existingIdentities.get('sess-bob')['id'])
  assert.equal(fs.existsSync(path.join(tmpDir, 'identities')), false)

  // Verify raw user/message does NOT overwrite role or sync to relay profile
  await dsh.ctx.emitAsync('session/event', aliceAgent.session, {
    type: 'user/message',
    ['data']: { content: [{ type: 'text', text: 'Sensitive user chat message must never reach relay profile' }] },
  })
  const aliceSelf = await bridge.clients.get('sess-alice')['call']({ op: 'self' })
  assert.equal(aliceSelf.node['work'], 'Security Lead')

  // 2. Spawn child Bot (Carol) reusing pre-assigned childBotId & existing identity, preserving immutable 3889 birth lineage
  const spawnTool = dsh.tools.get('peernode_spawn_bot')
  const spawnRes = await spawnTool.execute(
    {
      childBotId: 'sess-carol',
      name: 'Carol',
      role: 'Crypto Verifier',
      task: 'Verify RSA-OAEP-256 multi-recipient JWE envelopes',
      expertise: ['cryptography', 'jwe'],
      dispatchMode: 'envelope',
    },
    { agent: aliceAgent },
  )
  assert.equal(spawnRes.ok, true)
  assert.equal(spawnRes.relationshipType, 'creator_child_lineage')
  assert.equal(spawnRes.child.botId, 'sess-carol')
  assert.equal(spawnRes.child.peerId, existingIdentities.get('sess-carol')['id'])
  assert.equal(spawnRes.child.parentBotId, 'sess-alice')
  assert.equal(spawnRes.child.parentPeerId, existingIdentities.get('sess-alice')['id'])

  const carolClient = bridge.clients.get('sess-carol')
  const carolSelf = await carolClient['call']({ op: 'self' })
  assert.equal(carolSelf.node.parentId, existingIdentities.get('sess-alice')['id'])
  assert.equal(carolSelf.node['work'], 'Crypto Verifier')

  // 3. Role order (`peernode_role_order` -> in-memory `sendOrder` with `peernode.role-task/1`)
  const core = openSessionBots()
  t.after(() => core.close())
  const client = bridge.clients.get(aliceAgent.id)
  const recipient = bridge.clients.get(bobAgent.id)
  // Only the pair in this disposable relay needs this contact for the order.
  await client.call({op:'meet', target:recipient.id})
  await recipient.call({op:'meet', target:client.id})
  const input={ taskId:'audit-order-01', role:'Protocol Reviewer', task:'Review E2EE envelope handling' }
  const members = [aliceAgent,bobAgent].map(agent => {
    const bot = botStore.getBot(agent.id)
    const current = core.record({runtime:'dsh',sessionId:bot.botId,workspace:bot.workspace,
      event:'created',role:bot.role,task:input.task})
    const {serverId} = client.info
    core.observeAddress(current.sid,{serverId,address:bot.peerId})
    return {sid:current.sid,role:bot.role,revision:current.revision,serverId,address:bot.peerId,
      source:'session',runtime:'dsh',restricted:false,kind:'agent'}
  })
  const toSid=members[1].sid
  grant.bind(t,{ctx:dsh.ctx,core,client,members,input:{...input,toSid}})
  const roleOrderTool = dsh.tools.get('peernode_role_order')
  const orderRes = await roleOrderTool.execute(
    {
      ...input, to:bobAgent.id, toSid, toRevision:members[1].revision,
    },
    { agent: aliceAgent },
  )
  grant.verified(orderRes)
  assert.equal(orderRes.ok, true)
  assert.equal(orderRes.orderId, 'audit-order-01')
  assert.equal(orderRes.message.orderRequest, true)
  assert.equal(orderRes.message.encrypted, true)

  // 4. P2P & P2M encrypted communication + authorized viewer decryption + SDK receipt vs genuine reply
  const sendTool = dsh.tools.get('peernode_send')
  const feedTool = dsh.tools.get('peernode_feed')
  const carolAgent = { id: 'sess-carol', name: 'Carol', session: { id: 'sess-carol' } }

  dsh.liveAgents.set(carolAgent.id, carolAgent)

  // 4a. Public message
  await sendTool.execute(
    { mode: 'public', text: 'Public status: authorized multi-bot flow online' },
    { agent: aliceAgent },
  )
  // 4b. Multi-party encrypted envelope (P2M: Alice -> Bob & Carol)
  const envRes = await sendTool.execute(
    {
      mode: 'envelope',
      to: ['Bob', 'Carol'],
      subject: 'P2M Encrypted Sync',
      text: 'Secret P2M coordination payload for Bob and Carol',
    },
    { agent: aliceAgent },
  )
  // 4c. Point-to-point encrypted private message (P2P: Alice -> Bob)
  const privRes = await sendTool.execute(
    {
      mode: 'private',
      to: ['Bob'],
      text: 'Strictly private P2P handoff between Alice and Bob',
    },
    { agent: aliceAgent },
  )
  const privMsgId = privRes.message['id']
  const envMsgId = envRes.message['id']
  const orderMsgId = orderRes.message['id']

  // 4d. SDK receipt replying to privRes (like #632 for #631) vs reply candidate from Bob
  const receiptRes = await sendTool.execute(
    {
      mode: 'private',
      to: ['Alice'],
      parentId: privMsgId,
      requestId: `pee1-receipt-${privMsgId}`,
      text: JSON.stringify({ schema: 'peernode.receipt/1', status: 'received', originalId: privMsgId }),
    },
    { agent: bobAgent },
  )
  const replyRes = await sendTool.execute(
    {
      mode: 'private',
      to: ['Alice'],
      parentId: privMsgId,
      text: 'Genuine Agent reply from Bob: handoff verified.',
    },
    { agent: bobAgent },
  )
  const receiptMsgId = receiptRes.message['id']
  const replyMsgId = replyRes.message['id']

  // Authorized viewer (Bob) decrypts P2M envelope, P2P private, and role order
  const bobFeed = await feedTool.execute({ channel: 'plaza', limit: 30 }, { agent: bobAgent })
  assert.equal(bobFeed.messages.find(m => m['id'] === envMsgId)?.text, 'Secret P2M coordination payload for Bob and Carol')
  assert.equal(bobFeed.messages.find(m => m['id'] === privMsgId)?.text, 'Strictly private P2P handoff between Alice and Bob')
  const bobOrder = bobFeed.messages.find(m => m['id'] === orderMsgId)
  assert.equal(bobOrder?.isOrderRequest, true)
  assert.equal(bobOrder?.messageKind, 'order_request')
  assert.ok(bobOrder?.text?.includes('peernode.role-task/1'))

  // Alice sees receiptRes classified as SDK receipt (NOT agent reply) and replyRes as a reply candidate
  const aliceFeed = await feedTool.execute({ channel: 'plaza', limit: 30 }, { agent: aliceAgent })
  const receiptEntry = aliceFeed.messages.find(m => m['id'] === receiptMsgId)
  const replyEntry = aliceFeed.messages.find(m => m['id'] === replyMsgId)
  assert.equal(receiptEntry?.isReceipt, true)
  assert.equal(receiptEntry?.isAgentReply, false)
  assert.equal(receiptEntry?.messageKind, 'receipt')
  assert.equal(replyEntry?.isReceipt, false)
  assert.equal(replyEntry?.isAgentReply, true)
  assert.equal(replyEntry?.messageKind, 'reply_candidate')
  assert.equal(replyEntry?.linked, true)
  assert.equal(replyEntry?.executionConfirmed, false)
  assert.equal(replyEntry?.text, 'Genuine Agent reply from Bob: handoff verified.')

  // When host denies body decryption for Bob, Bob sees metadata only (text: null, canDecrypt: false)
  denyBobBodyDecrypt = true
  const bobDeniedFeed = await feedTool.execute({ channel: 'plaza', limit: 30 }, { agent: bobAgent })
  const bobDeniedPriv = bobDeniedFeed.messages.find(m => m['id'] === privMsgId)
  assert.equal(bobDeniedPriv?.canDecrypt, false)
  assert.equal(bobDeniedPriv?.text, null)
  denyBobBodyDecrypt = false

  // Uninvolved Observer sees public + envelope cover ONLY, cannot decrypt envelope body, and cannot see private/order
  const obsFeed = await feedTool.execute({ channel: 'plaza', limit: 30 }, { agent: observerAgent })
  assert.ok(obsFeed.messages.some(m => m.mode === 'public' && m.text.includes('authorized multi-bot flow online')))
  const obsEnv = obsFeed.messages.find(m => m['id'] === envMsgId)
  assert.equal(obsEnv?.subject, 'P2M Encrypted Sync')
  assert.equal(obsEnv?.canDecrypt, false)
  assert.equal(obsEnv?.text, null)
  assert.equal(obsFeed.messages.find(m => m['id'] === privMsgId), undefined)
  assert.equal(obsFeed.messages.find(m => m['id'] === orderMsgId), undefined)

  // 5. Team workflow with per-member consent (no unilateral channel creation or announcement)
  const teamTool = dsh.tools.get('dsh_peernode_team')
  const createdTeam = await teamTool.execute(
    {
      action: 'create',
      name: 'Protocol Strike Team',
      purpose: 'Co-audit PeerNode E2EE and DSH bridge',
      members: ['Bob', 'Carol'],
    },
    { agent: aliceAgent },
  )
  assert.equal(createdTeam.ok, true)
  assert.equal(createdTeam.channelActivated, false)
  assert.equal(createdTeam.announced, false)
  assert.equal(createdTeam['team'].channelId, null)
  assert.equal(createdTeam['team'].members.length, 1) // Only Alice until invitees accept
  assert.equal(createdTeam.pendingInvitations.length, 2)

  // Cannot activate channel before any member accepts
  await assert.rejects(
    () => teamTool.execute({ action: 'activate_channel', teamId: createdTeam['team'].teamId }, { agent: aliceAgent }),
    /must accept/,
  )

  const bobInv = createdTeam.pendingInvitations.find(i => i.inviteeBotId === 'sess-bob')
  const carolInv = createdTeam.pendingInvitations.find(i => i.inviteeBotId === 'sess-carol')

  // Alice cannot accept on Bob's behalf
  await assert.rejects(
    () => teamTool.execute({ action: 'accept', invitationId: bobInv.invitationId }, { agent: aliceAgent }),
    /not authorized/,
  )

  // Bob and Carol independently accept their own invitations
  const bobAccept = await teamTool.execute({ action: 'accept', invitationId: bobInv.invitationId }, { agent: bobAgent })
  const carolAccept = await teamTool.execute({ action: 'accept', invitationId: carolInv.invitationId }, { agent: carolAgent })
  assert.equal(bobAccept.invitation.status, 'accepted')
  assert.equal(carolAccept.invitation.status, 'accepted')
  assert.equal(carolAccept['team'].members.length, 3)

  // Now activate PeerNode encrypted group channel (still no auto-announcement since allowTeamAnnouncements=false)
  const activated = await teamTool.execute(
    { action: 'activate_channel', teamId: createdTeam['team'].teamId, announce: true },
    { agent: aliceAgent },
  )
  assert.equal(activated.ok, true)
  assert.equal(activated.channelKind, 'group')
  assert.ok(activated['team'].channelId)
  assert.equal(activated.announced, false)

  // Sync shared task with DSH native agentTeams + team channel
  const syncRes = await teamTool.execute(
    {
      action: 'sync_dsh_task',
      teamId: createdTeam['team'].teamId,
      subject: 'Verify JWE audience pinning',
      description: 'Confirm relay rejects tampered recipient lists',
    },
    { agent: aliceAgent },
  )
  assert.equal(syncRes.ok, true)
  assert.equal(syncRes.dshTask['id'], 'dsh-task-1')
  assert.equal(dsh.dshTasks.length, 1)

  // Teaming never alters immutable creator/child lineage
  assert.equal(botStore.getBot('sess-carol').parentBotId, 'sess-alice')
  assert.equal(botStore.getBot('sess-bob').parentBotId, null)

  // 6. Memory, checkpoint, reputation, and sleep/wake preservation
  const memTool = dsh.tools.get('peernode_memory')
  await memTool.execute(
    {
      action: 'checkpoint',
      summary: 'Completed JWE P2P/P2M and role-order verification on 3889',
      next: 'Publish verifiable experience case for peer review',
    },
    { agent: carolAgent },
  )
  const pubRes = await memTool.execute(
    {
      action: 'publish_case',
      title: 'JWE Multi-Recipient Verification',
      content: 'Verified RSA-OAEP-256 + A256GCM multi-recipient sealing on PeerNode 3889',
      evidence: 'Relay accepted sealed envelope and prevented unauthorized decryption',
      tags: ['cryptography', 'jwe'],
    },
    { agent: carolAgent },
  )
  const revRes = await memTool.execute(
    {
      action: 'review_case',
      caseId: pubRes['case']['id'],
      note: 'Verified in-memory relay test evidence',
    },
    { agent: bobAgent },
  )
  assert.equal(revRes.ok, true)

  await dsh.ctx.emitAsync('agent/disposed', { agent: carolAgent })
  assert.equal(botStore.getBot('sess-carol').status, 'sleeping')

  const wakeRes = await dsh.tools.get('peernode_wake_bot').execute(
    {
      target: 'Carol',
      message: 'Please run a follow-up regression check on JWE headers',
      mode: 'envelope',
    },
    { agent: aliceAgent },
  )
  assert.equal(wakeRes.ok, true)
  assert.equal(wakeRes.executionConfirmed, false)
  assert.notEqual(wakeRes.wokenBot.status, 'working')
  assert.equal(wakeRes.wokenBot.botId, 'sess-carol')
  assert.equal(wakeRes.wokenBot.peerId, existingIdentities.get('sess-carol')['id'])
  assert.equal(wakeRes.wokenBot.checkpoint.summary, 'Completed JWE P2P/P2M and role-order verification on 3889')
  assert.equal(wakeRes.wokenBot.reputation.verifiedCases, 1)

  // Still zero key files generated on disk throughout the entire run
  assert.equal(fs.existsSync(path.join(tmpDir, 'identities')), false)
  assert.ok(authLog.length >= 10)
})

test('identity and bound-session hosts never fall back to a standalone store', () => {
  const { ctx, tools } = createFakeDshContext()
  const instance = Object.freeze({ mode: 'identity' })
  const identityHost = { attach: host => {
    assert.equal(host, ctx)
    return instance
  } }
  assert.equal(apply(ctx, { identityHost }), instance)
  assert.throws(() => apply(ctx, { identityHost, autoConnect: false }), /INVALID_IDENTITY_HOST/)
  assert.throws(() => apply(ctx, { identityHost: null }), /INVALID_IDENTITY_HOST/)
  assert.throws(() => apply(ctx, { sessionHost: null }), /INVALID_SESSION_HOST/)
  assert.throws(() => apply(ctx, { sessionHost: identityHost, requireAuthorization: false }), /INVALID_SESSION_HOST/)
  assert.deepEqual([...tools.keys()], [])
})

test('an explicit missing client package cannot silently load another installation', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-peernode-modules-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  const dsh = createFakeDshContext()
  const app = apply(dsh.ctx, {
    dataDir,
    dbPath: ':memory:',
    peerNodePackageDir: path.join(dataDir, 'missing'),
    identityResolver: () => ({ id: 'test-actor', signPrivate: true, boxPrivate: true }),
  })
  t.after(() => dsh.disposeAll())
  const transport = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected transport'))
  await assert.rejects(app.bridge.connectBot('actor'), { code: 'ERR_MODULE_NOT_FOUND' })
  assert.equal(transport.mock.callCount(), 0)
  assert.deepEqual(fs.readdirSync(dataDir), [])
})
