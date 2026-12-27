import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRelay } from '../lib/http.mjs'
import { openOrderDesk } from '../lib/order-desk.mjs'
import { createOrderRuntime } from '../lib/order-runtime.mjs'
import { createAdaptiveOrderRuntime, publicFormation } from '../lib/adaptive-orders.mjs'
import { fingerprint, initialPolicy } from '../lib/organization-policy.mjs'
import { connect } from '../web/client.js'
import { createIdentity } from '../web/identity.js'

// Only the test callback, clock, quota and current-step samples are synthetic.
// Real PeerNode signatures and the production order ledger are exercised.
// No workspace, provider, credential store, task corpus or model is loaded.
const model = 'fixture-model'
const provider = 'fixture-provider'
const worker = 'fixture-worker'
const pool = 'inference:dsh'
const contract = fingerprint('isolated-organization-fixture')
const privateText = 'fixture-only-' + randomUUID()
const privateReply = 'draft-only-' + randomUUID()

async function setup(t, capacity = 1, directory = ':memory:') {
  const invite = randomUUID()
  const relay = await createRelay({ directory: ':memory:', port: 0, invite, mcpUpstream: '' })
  const f = { now: Date.now(), authorized: true, calls: [], records: [], stages: [], reads: [], samples: [], quotaChecks: [] }
  t.after(async () => {
    try {
      if (f.desk) {
        try { assert.equal(f.desk.resources()[pool].used, 0) } finally { f.desk.close() }
      }
    } finally { await relay.close() }
  })
  assert.match(relay.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const [sourceKey, expertKey] = await Promise.all([createIdentity(), createIdentity()])
  const [source, expert] = await Promise.all([sourceKey, expertKey].map(key => connect(relay.url, key)))
  await Promise.all([source, expert].map((client, i) => client.join({
    kind: 'bot', name: 'test-' + i, origin: 'isolated', invite,
  })))
  await source.call({ op: 'meet', target: expert.id })
  f.source = source
  f.expert = expert.id
  f.serverId = expert.info.serverId
  const open=()=>openOrderDesk({ directory, client: expert, identity: expertKey, allow: [source.id],
    limits: { [pool]: capacity }, authorize: sender => f.authorized && sender === source.id, clock: () => f.now })
  f.desk=open()
  f.reopen=()=>{f.desk.close();f.desk=open()}
  f.offer = async (text = privateText) => {
    const orderId = randomUUID()
    const { message } = await source.sendOrder({
      to: expert.id, requestId: orderId, order: { type: 'ORDER', orderId, action: 'create', text },
    })
    const { status, order, duplicate } = await f.desk.intake(message.id)
    assert.equal(status, 'queued')
    assert.equal(duplicate, false)
    assert.equal(order.orderId, orderId)
    assert.equal(order.revision, 1)
    assert.equal((await expert.call({ op: 'inbox' })).messages.length, 0)
    return { ...order, messageId: message.id }
  }
  return f
}

const item = (id, module, dependsOn = [], tools = []) => ({
  id, module, dependsOn, requires: ['classify'], tools,
})
const goal = (items = [item('a', 'left')]) => ({
  domain: 'fixture', goal: 'synthetic operation', acceptance: 'independent', items,
})
const parallel = () => goal([item('a', 'left'), item('b', 'right')])
const linked = () => goal([item('a', 'left'), item('b', 'right', ['a'])])
const quota = f => ({ scope: pool, model, provider, source: 'synthetic-only', status: 'known', remaining: 4,
  measuredAt: f.now, expiresAt: f.now + 10_000 })
const step = f => ({ provider, status: 'local', scope: 'current-step', visibleCount: 0, omittedCount: 0,
  observation: { model, transport: 'DSH', observedAt: f.now, toolCount: 0, tools: [] } })
const sample = (patch = {}) => ({
  model, text: privateReply, sessionId: randomUUID(), runId: randomUUID(),
  inferenceCalls: 1, toolCalls: 0, stopReason: 'completed', truncated: false, inputTokens: 7, outputTokens: 3,
  ...patch,
})

function options(f, overrides = {}) {
  return {
    expert: f.expert, serverId: f.serverId, model, provider, contract, clock: () => f.now,
    capacity: 2, roleLimit: 2, taskTokens: 32, timeoutMs: 2000,
    recipes: [{ id: 'narrow', revision: 2, verified: true, available: true,
      tools: ['catalog'], capabilities: ['classify', 'review'], domains: ['fixture'] }],
    allowedTools: ['catalog'],
    resolveGoal: () => goal(),
    select: () => ({ policy: initialPolicy }),
    authorize(input) { f.stages.push(input); return true },
    readQuota({ force }) { f.quotaChecks.push(force); return quota(f) },
    readStep(input) { f.samples.push(input); return step(f) },
    readEvidence({ slot, tool, item }) { f.reads.push([slot, tool, item]); return { fact: 'synthetic' } },
    async execute({ blueprint, invoke, beforeMessage }) {
      for (const role of blueprint.roles) {
        await beforeMessage('source', role.id)
        await invoke(role.id, 16, async args => { f.calls.push(args); return sample() })
      }
      return privateReply
    },
    record(value) { f.records.push(value) },
    ...overrides,
  }
}

const adaptive = (f, overrides) => createAdaptiveOrderRuntime(options(f, overrides))
const run = (f, order, runtime, signal) => f.desk.execute({ key: order.key, worker, runtime, signal })
const current = (f, order) => f.desk.list().find(r => r.key === order.key)
const actions = (f, order) => f.desk.events(order.key).map(e => e.action)
const inbox = async (f, order) => (await f.source.call({ op: 'thread', id: order.messageId })).replies
async function blocked(f, order) {
  assert.equal(current(f, order).state, 'blocked')
  assert.equal(f.desk.resources()[pool].used, 0)
  assert.deepEqual(actions(f, order), ['create', 'claim', 'intent', 'uncertain'])
  await assert.rejects(f.desk.deliver(order.key), { status: 409 })
  assert.equal((await inbox(f, order)).length, 0)
}

test('adaptive adapter requires explicit host collaborators and a complete local scope', async t => {
  const f = await setup(t)
  const config = options(f)
  for (const key of ['authorize','execute','select','resolveGoal','readEvidence','record','readStep','readQuota']) {
    assert.throws(() => createAdaptiveOrderRuntime({ ...config, [key]: undefined }), { code: 'invalid_organization' })
  }
  for (const patch of [{ expert: 'invalid' }, { serverId: '' }, { contract: 'fake' }, { timeoutMs: 0 },
    { taskTokens: -1 }, { capacity: 0 }, { roleLimit: 65 }, { authorize: true }]) {
    assert.throws(() => createAdaptiveOrderRuntime({ ...config, ...patch }), { code: 'invalid_organization' })
  }
  const runtime = createAdaptiveOrderRuntime(config)
  assert.equal(runtime.once, true)
  assert.deepEqual(runtime.needs, [pool])
  assert.ok(Object.isFrozen(runtime) && Object.isFrozen(runtime.needs))
  // A mailbox body alone, even with a current checker, cannot address an activation.
  for (const fields of [{}, { expert: f.expert, serverId: f.serverId, assertCurrent: () => true }]) {
    await assert.rejects(runtime.run({ text: privateText, ...fields }), { code: 'unverified_order' })
  }
  assert.deepEqual(f.quotaChecks, [])
  assert.deepEqual(f.calls, [])
})

test('native intake pins identity, body, effect, and reviewed output without publishing private data', async t => {
  const f = await setup(t)
  const text = JSON.stringify({ model: 'untrusted', tools: ['external'], baseline: 'solo', key: 'fake', body: privateText })
  const order = await f.offer(text)
  let input, after, pin
  const config = options(f, {
    resolveGoal(value) { input = value; return goal([item('a', 'left', [], ['catalog'])]) },
    async execute({ task, blueprint, read, invoke, beforeMessage }) {
      assert.ok(Object.isFrozen(task) && Object.isFrozen(blueprint.roles[0]))
      assert.equal(blueprint.grantsExecution, false)
      assert.equal(blueprint.roles[0].template, 'narrow')
      assert.equal(blueprint.roles[0].revision, 2)
      assert.equal(blueprint.mode, 'solo')
      assert.deepEqual(blueprint.roles[0].tools, ['catalog'])
      assert.equal(f.desk.resources()[pool].used, 1)
      await beforeMessage('source', 'w1')
      const facts = await read('w1', 'catalog', 'a')
      assert.deepEqual(facts, { fact: 'synthetic' })
      assert.ok(Object.isFrozen(facts))
      const result = await invoke('w1', 16, async args => {
        f.calls.push(args)
        assert.deepEqual(Object.keys(args).sort(), ['maxTokens', 'signal'])
        assert.equal(args.maxTokens, 16)
        return sample()
      })
      await beforeMessage('w1', 'judge')
      after = { invoke, read, beforeMessage }
      return result.text
    },
  })
  const runtime = createAdaptiveOrderRuntime(config)
  config.recipes[0].revision = 17
  config.allowedTools.push('external')
  const settled = await run(f, order, runtime)
  assert.equal(settled.status, 'review')
  assert.equal(settled.model, model)
  assert.deepEqual(settled.usage, { input_tokens: 7, output_tokens: 3 })
  assert.deepEqual(actions(f, order), ['create','claim','intent','applied','submit'])
  assert.equal(f.desk.resources()[pool].used, 0)
  assert.deepEqual(f.stages.map(s => s.stage), ['plan','formation','message','read','invoke','message','submit'])
  assert.ok(f.stages.every(s => Object.isFrozen(s) && Object.isFrozen(s.pin) && s.pin === input.pin))
  pin = input.pin
  assert.deepEqual(input, { text, pin: {
    expert: f.expert, serverId: f.serverId, contract, key: order.key, revision: order.revision,
    effectId: pin.effectId, messageId: order.messageId, orderId: order.orderId, worker,
  } })
  assert.match(pin.effectId, /^[a-f0-9-]{36}$/)
  assert.equal(f.samples.length, 2)
  assert.equal(f.samples[0].turnId, f.samples[1].turnId)
  assert.deepEqual(f.reads, [['w1', 'catalog', 'a']])
  assert.equal(f.calls.length, 1)
  assert.equal(f.quotaChecks.at(-1), true)
  assert.equal(f.records.length, 1)
  for (const promise of [after.invoke('w1', 8, () => assert.fail()), after.read('w1','catalog','a'),
    after.beforeMessage('judge','source')]) await assert.rejects(promise, { code: 'closed' })
  const preview = await f.desk.inspect(order.key)
  assert.equal(preview.reply, privateReply)
  await assert.rejects(f.desk.deliver(order.key), { status: 409 })
  assert.equal((await inbox(f, order)).length, 0)
  assert.throws(() => f.desk.accept({ ...preview, reviewer: worker }), { status: 409 })
  assert.throws(() => f.desk.accept({ ...preview, reviewer: 'audit', reviewId: randomUUID() }), { status: 409 })
  const receipt = f.records[0]
  const expectedActivity = fingerprint([pin.effectId, pin.messageId])
  const expectedDigest = fingerprint([pin.messageId, pin.revision, privateReply])
  const args = { receipt, order: current(f, order), serverId: f.serverId, expert: f.expert,
    verifiedEffect: (activity, digest) => activity === expectedActivity && digest === expectedDigest }
  const view = publicFormation(args)
  assert.deepEqual(f.desk.snapshot().formations,[view])
  assert.ok(Object.isFrozen(view))
  assert.equal(view.roles, 1)
  assert.equal(view.tokens, 10)
  for (const field of [f.expert, f.serverId, privateText, privateReply, pin.effectId, pin.messageId, 'catalog', 'narrow']) {
    assert.ok(!JSON.stringify(view).includes(field))
  }
  for (const changed of [{ receipt: structuredClone(receipt) }, { expert: f.source.id }, { serverId: randomUUID() },
    { order: { ...args.order, revision: 2 } }, { order: { ...args.order, key: randomUUID() } },
    { order: { ...args.order, state: 'queued' } }, { verifiedEffect: () => false }, { verifiedEffect: () => 1 }]) {
    assert.throws(() => publicFormation({ ...args, ...changed }), { code: 'unverified_projection' })
  }
  const approved = f.desk.accept({ ...preview, reviewer: 'audit' })
  assert.equal(approved.state, 'ready')
  const sent = await f.desk.deliver(order.key)
  assert.equal((await f.desk.deliver(order.key)).duplicate, true)
  const messages = await inbox(f, order)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].id, sent.replyId)
  assert.equal(messages[0].parentId, order.messageId)
  assert.deepEqual(JSON.parse(await f.source.read(messages[0])), {
    type: 'ORDER_RESULT', orderId: order.orderId, revision: 1, text: privateReply,
  })
  assert.equal((await f.source.call({ op: 'ack', id: sent.replyId })).id, sent.replyId)
  assert.equal((await f.desk.intake(order.messageId)).duplicate, true)
  assert.equal((await run(f, order, runtime)).status, 'idle')
  assert.equal(f.calls.length, 1)
})

test('the original order view restores the applied layout and refuses stale or revoked data', async t=>{
  const directory=realpathSync(mkdtempSync(join(tmpdir(),'pn-formation-')))
  const f=await setup(t,1,directory)
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const order=await f.offer()
  assert.equal(f.desk.snapshot().formations,undefined)
  const result=await run(f,order,adaptive(f))
  assert.equal(result.status,'review')
  const [first]=f.desk.snapshot().formations
  assert.equal(first.key,order.key)
  assert.equal(first.tokens,10)
  f.reopen()
  assert.deepEqual(f.desk.snapshot().formations,[first])
  const before=await f.desk.inspect(order.key)
  f.now+=10
  f.desk.return({...before,reviewer:'different-reviewer'})
  const blocked=f.desk.snapshot()
  assert.equal(blocked.orders[0].state,'blocked')
  assert.equal(blocked.formations[0].updatedAt,f.now)
  f.authorized=false
  assert.equal(f.desk.snapshot().formations,undefined)
  f.authorized=true
  const {message}=await f.source.sendOrder({to:f.expert,requestId:randomUUID(),
    order:{type:'ORDER',orderId:order.orderId,action:'revise',revision:1,text:'new synthetic version'}})
  await f.desk.intake(message.id)
  f.reopen()
  assert.equal(f.desk.snapshot().formations,undefined)
  assert.equal(f.desk.snapshot().orders[0].revision,2)
})

test('absence of a positive stage decision, a changed expert or relay, and a revoked sender forbid execution', async t => {
  const f = await setup(t)
  for (const override of [{ expert: f.source.id }, { serverId: randomUUID() }]) {
    const order = await f.offer()
    await assert.rejects(run(f, order, adaptive(f, override)), { code: 'unverified_order' })
    await blocked(f, order)
  }
  for (const [stage, decision] of [['plan', 1], ['formation', { allowed: true }], ['message', false], ['invoke', undefined]]) {
    const order = await f.offer()
    let refused = false
    const runtime = adaptive(f, {
      authorize: input => {
        if (input.stage !== stage) return true
        refused = true
        return decision
      },
    })
    await assert.rejects(run(f, order, runtime), { code: ['message', 'invoke'].includes(stage) ? 'organization_stopped' : 'runtime_failed' })
    assert.equal(refused, true)
    await blocked(f, order)
  }
  assert.equal(f.calls.length, 0)
  assert.equal(f.records.length, 0)
  const order = await f.offer()
  f.authorized = false
  assert.equal((await run(f, order, adaptive(f))).status, 'idle')
  assert.equal(current(f, order).state, 'queued')
  assert.throws(() => actions(f, order), { status: 403 })
  f.authorized = true
  assert.deepEqual(actions(f, order), ['create'])
})

test('old, wrong or exhausted DSH samples cannot activate a worker, including changes after planning', async t => {
  const f = await setup(t)
  for (const invalid of [{ status: 'unknown' }, { model: 'foreign' }, { provider: 'other' }, { scope: 'inference' },
    { measuredAt: f.now - 60_000 }, { measuredAt: f.now + 1 }, { expiresAt: f.now }, { remaining: 0 },
    { source: undefined }, { source: ' ' }, { source: 'missing\0source' }, { source: 'x'.repeat(161) }]) {
    const order = await f.offer()
    await assert.rejects(run(f, order, adaptive(f, { readQuota: () => ({ ...quota(f), ...invalid }) })), { code: 'quota' })
    assert.equal(current(f, order).state, 'queued')
    assert.deepEqual(actions(f, order), ['create'])
    assert.equal(f.desk.resources()[pool].used, 0)
  }
  {
    // Negative timestamps can look fresh close to the clock's epoch.
    const order = await f.offer()
    const runtime = adaptive(f, {
      clock: () => 10,
      readQuota: () => ({ ...quota(f), measuredAt: -1, expiresAt: 500 }),
    })
    await assert.rejects(run(f, order, runtime), { code: 'quota' })
    assert.deepEqual(actions(f, order), ['create'])
    assert.equal(f.desk.resources()[pool].used, 0)
  }
  {
    // The initial and post-claim observations are good. Revoke only at the
    // per-invocation check, after planning and before the model boundary.
    const order = await f.offer()
    let polls = 0
    const runtime = adaptive(f, {
      readQuota({ force }) {
        if (!force && ++polls === 3) return { ...quota(f), remaining: 0 }
        return quota(f)
      },
    })
    await assert.rejects(run(f, order, runtime), { code: 'organization_stopped' })
    assert.equal(polls, 3)
    await blocked(f, order)
  }
  for (const invalid of [s => { s.observation.observedAt -= 60_000 }, s => { s.omittedCount = 1 },
    s => { s.observation.transport = 'other' }, s => { s.observation.model = 'changed' }, s => {
      s.visibleCount = s.observation.toolCount = 1
      s.observation.tools = ['catalog'] // evidence permits no native model tools
    }]) {
    const order = await f.offer()
    let snapshots = 0
    const runtime = adaptive(f, {
      readStep() {
        const view = step(f)
        if (++snapshots === 2) invalid(view)
        return view
      },
    })
    await assert.rejects(run(f, order, runtime), { code: 'organization_stopped' })
    assert.equal(snapshots, 2)
    await blocked(f, order)
  }
  assert.equal(f.calls.length, 0)
  assert.equal(f.records.length, 0)
})

test('host reads, permissions, messages, and dependencies are limited to the assigned role', async t => {
  const f = await setup(t)
  const withEvidence = () => goal([item('a','left',[],['catalog']), item('b','right',['a'])])
  for (const { operation, reads = 0 } of [
    { operation: ({ read }) => read('w1','catalog','b') },
    { operation: ({ read }) => read('w1','file','a') },
    { operation: ({ read }) => read('w2','catalog','b') },
    { operation: async ({ read }) => {
      await read('w1','catalog','a')
      await read('w1','catalog','a')
    }, reads: 1 },
    { operation: ({ beforeMessage }) => beforeMessage('w2','w1') },
    { operation: ({ beforeMessage }) => beforeMessage('source','unknown') },
    { operation: ({ invoke }) => invoke('w2', 16, () => { f.calls.push('premature'); return sample() }) },
  ]) {
    const order = await f.offer()
    const start = f.reads.length
    const runtime = adaptive(f, {
      resolveGoal: withEvidence,
      async execute(args) {
        try { await operation(args) } catch { /* a swallowed failure cannot authorize submission */ }
        return privateReply
      },
    })
    await assert.rejects(run(f, order, runtime), { code: 'organization_stopped' })
    assert.equal(f.reads.length - start, reads)
    await blocked(f, order)
  }
  const denied = await f.offer()
  const runtime = adaptive(f, {
    resolveGoal: withEvidence,
    authorize: input => input.stage !== 'read',
    execute: ({ read }) => read('w1', 'catalog', 'a'),
  })
  await assert.rejects(run(f, denied, runtime), { code: 'organization_stopped' })
  assert.equal(f.reads.length, 1)
  assert.equal(f.calls.length, 0)
  assert.equal(f.records.length, 0)
})

test('unavailable, unauthorized and unsupported plans do not reach the trusted executor', async t => {
  const f = await setup(t)
  const choices = [
    { recipes: [{ ...options(f).recipes[0], available: false }] },
    { recipes: [{ ...options(f).recipes[0], verified: false }] },
    { resolveGoal: () => goal([item('a', 'left', [], ['unknown'])]) },
    { resolveGoal: linked, select: () => ({ baseline: 'solo', protect: true }) },
    { resolveGoal: () => goal([item('a', 'left'), item('b', 'right'), item('c', 'third')]), roleLimit: 3 },
    { select: () => ({ knowledge: { contract, policyId: fingerprint(initialPolicy), recall() {} } }) },
  ]
  let executions = 0
  for (const decision of choices) {
    const order = await f.offer()
    const runtime = adaptive(f, { ...decision, execute: () => { executions++; return privateReply } })
    await assert.rejects(run(f, order, runtime), { code: 'runtime_failed' })
    await blocked(f, order)
  }
  assert.equal(executions, 0)
  assert.equal(f.records.length, 0)
})

test('three independent role templates join only the referenced inputs under an exact host decision',async t=>{
  const f=await setup(t,2)
  const order=await f.offer()
  let granted
  const config={
    roleLimit:3,taskTokens:48, resolveGoal:()=>goal([
      item('a','build'),item('b','docs'),item('c','release',['a','b'])
    ]),
    approveUnlearnedPlan(request){
      assert.ok(Object.isFrozen(request.blueprint))
      assert.equal(request.pin.key,order.key)
      assert.equal(request.blueprint.mode,'modules')
      assert.deepEqual(request.blueprint.roles.map(r=>r.input),[[],[],['a','b']])
      granted??=request.binding
      return {approved:true,binding:granted}
    },
    verifyHandoff:({edge,receipt})=>({verified:receipt===edge.from,digest:fingerprint(receipt)}),
    async execute({invoke,beforeMessage,confirmHandoff,blueprint}){
      assert.equal(blueprint.maxInFlight,2)
      await Promise.all(['w1','w2'].map(async slot=>{
        await beforeMessage('source',slot)
        await invoke(slot,16,async()=>sample())
        await beforeMessage(slot,'w3')
        await confirmHandoff(slot,'w3',slot)
      }))
      await invoke('w3',16,async()=>sample())
      return privateReply
    }
  }
  assert.equal((await run(f,order,adaptive(f,config))).status,'review')
  const [view]=f.desk.snapshot().formations
  assert.equal(view.roles,3)
  assert.deepEqual(view.links,[{from:1,to:3,items:1},{from:2,to:3,items:1}])
  // A valid approval from another order cannot be carried over.
  const newOrder=await f.offer()
  await assert.rejects(run(f,newOrder,adaptive(f,{...config,
    approveUnlearnedPlan:()=>({approved:true,binding:granted})})))
  await blocked(f,newOrder)
})

test('repeat sends and skipped contracts stop the order before its final submission',async t=>{
  const f=await setup(t,2)
  for(const skip of [false,true]){
    const order=await f.offer()
    const runtime=adaptive(f,{roleLimit:3,taskTokens:48,
      resolveGoal:()=>goal([item('a','a'),item('b','b',['a']),item('c','c',['b'])]),
      approveUnlearnedPlan:({binding})=>({binding,approved:true}),
      verifyHandoff:()=>({verified:false}),
      async execute({invoke,beforeMessage}){
        await invoke('w1',16,async()=>sample())
        if(!skip){await beforeMessage('w1','w2');await beforeMessage('w1','w2')}
        await invoke('w2',16,async()=>sample())
        await invoke('w3',16,async()=>sample())
        return privateReply
      },
    })
    await assert.rejects(run(f,order,runtime))
    await blocked(f,order)
  }
})

test('missing run identity, overconsumption, model errors and malformed boundaries freeze the same revision', async t => {
  const f = await setup(t)
  for (const invalid of [null, { sessionId: '' }, { runId: undefined }, { model: 'unapproved' },
    { inferenceCalls: 2 }, { toolCalls: 1 }, { truncated: true }, { stopReason: 'error' },
    { outputTokens: 0 }, { inputTokens: 14 }, { inputTokens: Number.NaN }]) {
    const order = await f.offer()
    let attempts = 0
    const runtime = adaptive(f, {
      async execute({ invoke }) {
        await invoke('w1', 16, () => {
          attempts++
          if (invalid === null) throw Error('untrusted provider details ' + privateText)
          return sample(invalid)
        })
        return privateReply
      },
    })
    await assert.rejects(run(f, order, runtime), { code: 'organization_stopped' })
    await blocked(f, order)
    assert.equal((await run(f, order, runtime)).status, 'blocked')
    assert.equal(attempts, 1)
  }
  assert.equal(f.records.length, 0)
})

test('a role reservation cannot be spent twice, moved to another role or overdrawn by concurrent calls', async t => {
  const f = await setup(t)
  for (const [mode, expected] of [['oversize',0], ['repeat',1], ['cumulative',1], ['session',2], ['run',2]]) {
    const order = await f.offer()
    let attempts = 0
    const first = sample()
    const activate = () => {
      attempts++
      if (attempts === 1) return first
      return sample(mode === 'session' ? { sessionId: first.sessionId } : { runId: first.runId })
    }
    const runtime = adaptive(f, {
      resolveGoal: parallel,
      async execute({ invoke }) {
        await invoke('w1', mode === 'oversize' ? 33 : 16, activate)
        await invoke(mode === 'repeat' ? 'w1' : 'w2', mode === 'cumulative' ? 17 : 16, activate)
        return privateReply
      },
    })
    await assert.rejects(run(f, order, runtime), { code: 'organization_stopped' })
    await blocked(f, order)
    assert.equal(attempts, expected)
  }
  for (const patch of [{ capacity: 1 }, { taskTokens: 24 }]) {
    const order = await f.offer()
    let started = 0
    const entered = Promise.withResolvers()
    const runtime = adaptive(f, {
      ...patch, resolveGoal: parallel,
      async execute({ invoke }) {
        const first = invoke('w1', 16, async ({ signal }) => {
          started++
          entered.resolve()
          await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
          return sample()
        })
        await entered.promise
        await Promise.all([first, invoke('w2', 16, () => { started++; return sample() })])
        return privateReply
      },
    })
    await assert.rejects(run(f, order, runtime), { code: 'organization_stopped' })
    assert.equal(started, 1)
    await blocked(f, order)
  }
  assert.equal(f.records.length, 0)
})

test('a lost provider cannot keep a lease, make a late submission or wake a duplicate activation', async t => {
  const f = await setup(t)
  const order = await f.offer()
  const lost = Promise.withResolvers()
  let signal, returned = false
  const runtime = adaptive(f, {
    timeoutMs: 100,
    async execute({ invoke }) {
      await invoke('w1', 16, async input => {
        signal = input.signal
        f.calls.push(input)
        // This callback deliberately ignores cancellation until released.
        const data = await lost.promise
        returned = true
        return data
      })
      return privateReply
    },
  })
  try {
    await assert.rejects(run(f, order, runtime), { code: 'organization_stopped' })
    assert.equal(signal?.aborted, true)
    await blocked(f, order)
    assert.equal((await run(f, order, runtime)).status, 'blocked')
  } finally { lost.resolve(sample()) }
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(returned, true)
  assert.equal(f.calls.length, 1)
  assert.equal(f.records.length, 0)
  await blocked(f, order)
})

test('cancellation, revocation and stale authorization deny settlement even after a callback returns', async t => {
  const f = await setup(t)
  for (const mode of ['signal', 'sender', 'expired', 'backwards', 'submit']) {
    const order = await f.offer()
    const control = new AbortController()
    const runtime = adaptive(f, {
      authorize({ stage }) { return !(mode === 'submit' && stage === 'submit') },
      async execute({ invoke }) {
        await invoke('w1', 16, () => {
          f.calls.push(mode)
          if (mode === 'signal') control.abort(Error('synthetic cancellation'))
          if (mode === 'sender') f.authorized = false
          if (mode === 'expired') f.now += 2000
          if (mode === 'backwards') f.now--
          return sample()
        })
        return privateReply
      },
    })
    await assert.rejects(run(f, order, runtime, control.signal), {
      code: mode === 'submit' ? 'runtime_failed' : 'organization_stopped',
    })
    if (mode === 'sender') {
      assert.equal(f.desk.resources()[pool].used, 0)
      assert.throws(() => actions(f, order), { status: 403 })
      f.authorized = true
    }
    await blocked(f, order)
  }
  assert.deepEqual(f.calls, ['signal', 'sender', 'expired', 'backwards', 'submit'])
  assert.equal(f.records.length, 0)
})

test('one failed role cannot be omitted; partial outputs never become an order reply', async t => {
  const f = await setup(t)
  const order = await f.offer()
  const runtime = adaptive(f, {
    resolveGoal: linked,
    async execute({ invoke }) {
      const answer = await invoke('w1', 16, input => { f.calls.push(input); return sample() })
      return answer.text
    },
  })
  await assert.rejects(run(f, order, runtime), { code: 'runtime_failed' })
  assert.equal(f.calls.length, 1)
  assert.equal(f.records.length, 0)
  await blocked(f, order)
})

test('one native lease admits one order, then a returned reviewed submission remains blocked', async t => {
  const f = await setup(t)
  const first = await f.offer(), second = await f.offer()
  const pause = Promise.withResolvers(), entered = Promise.withResolvers()
  const runtime = adaptive(f, {
    resolveGoal: linked,
    async execute({ blueprint, beforeMessage, invoke }) {
      assert.equal(blueprint.mode, 'contract')
      await beforeMessage('source', 'w1')
      await invoke('w1', 16, async input => {
        f.calls.push(input)
        entered.resolve()
        await pause.promise
        return sample()
      })
      await beforeMessage('source', 'w2')
      await beforeMessage('w1', 'w2')
      await invoke('w2', 16, input => { f.calls.push(input); return sample() })
      await beforeMessage('w2', 'judge')
      return privateReply
    },
  })
  const active = run(f, first, runtime)
  try {
    await entered.promise
    assert.equal(f.desk.resources()[pool].used, 1)
    assert.equal((await run(f, second, runtime)).status, 'limited')
    assert.equal(current(f, second).state, 'queued')
    assert.equal((await run(f, first, runtime)).status, 'idle')
    assert.equal(f.calls.length, 1)
  } finally { pause.resolve() }
  const result = await active
  assert.equal(result.status, 'review')
  assert.deepEqual(result.usage, { input_tokens: 14, output_tokens: 6 })
  assert.equal(f.records[0].decision.tokens, 20)
  assert.deepEqual(f.records[0].decision.links, [{ from: 1, to: 2, items: 1 }])
  assert.equal(f.desk.resources()[pool].used, 0)
  const stale = await f.desk.inspect(first.key)
  assert.equal(f.desk.return({ ...stale, reviewer: 'independent' }).state, 'blocked')
  assert.throws(() => f.desk.accept({ ...stale, reviewer: 'other' }), { status: 409 })
  assert.equal((await run(f, first, runtime)).status, 'blocked')
  assert.equal(f.calls.length, 2)
  assert.equal((await run(f, second, runtime)).status, 'review')
  assert.equal(f.calls.length, 4)
  assert.equal(new Set(f.records.map(r => r.activity)).size, 2)
  assert.equal((await inbox(f, first)).length, 0)
})

test('ordinary DSH runtime stays opt-in, unmodified, and releasable after an ordinary failed callback', async t => {
  const f = await setup(t)
  const order = await f.offer()
  const ordinary = runTurn => createOrderRuntime({
    name: 'dsh', model, provider, authorized: true, risk: 'guarded', clock: () => f.now,
    tools: [], readQuota: () => quota(f), readStep: () => step(f), runTurn,
  })
  const fail = ordinary(async () => { throw Error('private callback failure') })
  assert.notEqual(fail.once, true)
  await assert.rejects(run(f, order, fail), { code: 'runtime_failed' })
  assert.equal(current(f, order).state, 'queued')
  assert.deepEqual(actions(f, order), ['create','claim','release'])
  const runtime = ordinary(async request => {
    f.calls.push(request)
    return { providerModel: model, reply: privateReply, summary: 'fixture', next: '' }
  })
  assert.equal((await run(f, order, runtime)).status, 'review')
  assert.equal(f.calls.length, 1)
  for (const key of ['key', 'effectId', 'expert', 'serverId', 'worker']) assert.ok(!Object.hasOwn(f.calls[0], key))
  assert.equal(f.calls[0].messages.at(-1).id, order.messageId)
  const preview = await f.desk.inspect(order.key)
  assert.equal(f.desk.return({ ...preview, reviewer: 'other' }).state, 'queued')
  assert.deepEqual(actions(f, order), ['create','claim','release','claim','submit','return'])
  assert.equal((await inbox(f, order)).length, 0)
})

test('a stalled initial quota observation stops before taking a lease; failures expose no raw provider details', async t => {
  const f = await setup(t)
  const order = await f.offer()
  const missing = Promise.withResolvers()
  const runtime = adaptive(f, { timeoutMs: 35, readQuota: () => missing.promise })
  const settled = run(f, order, runtime).then(
    () => 'unexpected execution',
    error => error.code,
  )
  let outcome, timer
  try {
    outcome = await Promise.race([settled, new Promise(resolve => { timer = setTimeout(() => resolve('pending'), 300) })])
  } finally {
    clearTimeout(timer)
    missing.reject(Error('synthetic quota failure'))
    await settled
  }
  assert.equal(outcome, 'quota')
  assert.deepEqual(actions(f, order), ['create'])
  const broken = adaptive(f, { readQuota() { throw Error(privateText) } })
  await assert.rejects(run(f, order, broken), error => !!error.code && !error.message.includes(privateText))
  assert.equal(f.calls.length, 0)
  assert.deepEqual(actions(f, order), ['create'])
})
