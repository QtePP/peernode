import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createPeerBot, createDshBotAdapter, createCodexBotAdapter } from '../src/index.mjs'

const supported = { skip: Number(process.versions.node.split('.')[0]) < 24 || !process.getBuiltinModule('node:sqlite') }
const hidden = 'PRIVATE_TEST_MESSAGE'
const native = (runtime, runner) => runtime === 'dsh'
  ? createDshBotAdapter({ agentLoop: runner })
  : createCodexBotAdapter({ runner })

async function setup(t, runtime, runner) {
  const { createRelay } = await import('../../peer-node/lib/http.mjs')
  const { connect } = await import('../../peer-node/web/client.js')
  const { createIdentity } = await import('../../peer-node/web/identity.js')
  const { openBotBoard } = await import('../../peer-node/board/store.mjs')
  const root = await mkdtemp(join(tmpdir(), 'pn-sdk-cross-'))
  const relay = await createRelay({ directory: join(root, 'relay'), port: 0, mcpUpstream: '' })
  const [sender, receiver] = await Promise.all([createIdentity(), createIdentity()].map(async key => connect(relay.url, await key)))
  const from = join(root, 'from'), to = join(root, 'to')
  const viewer = openBotBoard({ directory: from }), actor = openBotBoard({ directory: to })
  const registration = { humanBindingFile:join(root, 'none.json') }
  const reports = []
  const master = createPeerBot({
    ...registration, client: sender, adapter: native('codex', async () => assert.fail()),
    profile:{name:'派单助手', runtime:'codex'}, boardDirectory:from,
  })
  const bot = createPeerBot({
    ...registration, client: receiver, adapter: native(runtime, runner),
    profile: { name:'复核助手', runtime }, boardDirectory:to,
    serverApi: { registerNode: async () => {}, reportTurn: async obj => reports.push(obj) },
    bridge: async message => reports.push(message),
  })
  t.after(async () => {
    await Promise.all([master.stop(), bot.stop()])
    viewer.close()
    actor.close()
    await relay.close()
    await rm(root, { recursive:true, force:true })
  })
  await Promise.all([master.init(), bot.init()])
  await sender.call({ op:'meet', target:receiver.id })
  await receiver.call({ op:'meet', target:sender.id })
  const spec = { to:receiver.id, runtime, requestId:crypto.randomUUID(), text:hidden, intervalMs:100 }
  const execute = (link, options = {}) => bot.runBoardAssignment({
    messageId:link.messageId, peerId:sender.id, title:'核对版本', share:true, ...options,
  })
  const original = link => sender.call({ op:'thread',id:link.messageId })
  return { sender,receiver,viewer,actor,master,bot,reports,spec,execute,original }
}

async function until(fn) {
  for (let i=0; i<40; i++) {
    if (fn()) return
    await delay(100)
  }
  assert.ok(fn(), 'owner watcher did not receive the committed revision')
}

test('a dedicated assignment never enters the ordinary SDK handler, even with forged options', supported, async t => {
  let calls = 0
  const { bot, sender, actor, reports } = await setup(t, 'dsh', async () => { calls++; return 'unexpected' })
  const message = { id:'untrusted', from:sender.id, mode:'private', text:hidden, boardRuntime:'dsh', share:true }
  const { outcome } = await bot.handleEnvelope(message, { emitReceipt:false, share:true, boardTask:{ taskId:'x-test' } })
  assert.equal(outcome.reason,'reserved_board')
  assert.equal(calls,0)
  assert.deepEqual(reports,[])
  assert.deepEqual(actor.snapshot().tasks,[])
})

for (const runtime of ['dsh','codex']) {
  test('SDK ' + runtime + ' shares only the assigned card while the native turn is running', supported, async t => {
    let turns = 0, retained
    const { master, spec, execute, original, viewer, actor, reports, bot } = await setup(t, runtime, async ctx => {
      const { prompt,session,envelope,tools,boardTask } = ctx
      turns++
      assert.equal(prompt,hidden)
      assert.equal(envelope.boardRuntime,runtime)
      assert.equal(envelope.id,link.messageId)
      assert.equal(session.sessionKey,'board:' + link.taskId)
      assert.equal(session.turns,0)
      assert.deepEqual(ctx.history,[])
      assert.deepEqual(Object.keys(tools).sort(), ['peernode_board_get','peernode_board_update'])
      assert.match(ctx.systemPrompt || ctx.systemContext, /peernode_board_update/)
      assert.deepEqual(boardTask, { taskId:link.taskId,revision:2 })
      const current = await tools.peernode_board_get({taskId:link.taskId})
      assert.equal(current.task.state,'running')
      await assert.rejects(tools.peernode_board_get({taskId:'other'}))
      const next = {taskId:link.taskId,requestId:'step-check',expectedRevision:2,state:'running',summary:'核对中',percent:60}
      await assert.rejects(tools.peernode_board_update({...next,taskId:'another'}))
      await tools.peernode_board_update(next)
      await until(() => viewer.snapshot().tasks[0]?.percent === 60)
      retained = tools.peernode_board_get
      await tools.peernode_board_update({
        ...next,requestId:'step-done',expectedRevision:3,state:'done',summary:'已完成',percent:100,result:'内容一致',
      })
      return { reply:'PRIVATE_REPLY', summary:'PRIVATE_SUMMARY' }
    })
    const link = await master.dispatchBoardTask(spec)
    const result = await execute(link)
    assert.equal(result.duplicate,false)
    assert.equal(result.taskId,link.taskId)
    assert.equal(result.state,'done')
    assert.equal(result.revision,4)
    await until(() => viewer.snapshot().tasks[0]?.state === 'done')
    assert.equal(viewer.snapshot().tasks.length,1)
    assert.equal(actor.snapshot().tasks.length,1)
    assert.equal(viewer.snapshot().tasks[0].result,'内容一致')
    assert.doesNotMatch(JSON.stringify(viewer.snapshot()),/PRIVATE_/)
    assert.deepEqual(reports,[])
    assert.equal((await original(link)).message.hops[0].ackedAt,null)
    assert.equal((await original(link)).replies.length,0)
    assert.equal((await execute(link)).duplicate,true)
    assert.equal(turns,1)
    assert.equal(bot.store.list()[0].turns,1)
    await assert.rejects(retained({taskId:link.taskId}))
    await master.stop()
    await assert.rejects(link.sync())
    await assert.rejects(master.dispatchBoardTask(spec))
  })
}

test('explicit approval separates delivery, acknowledgement, a single private reply and a review card', supported, async t => {
  let calls=0
  const { sender,master,spec,execute,original,viewer,reports } = await setup(t,'dsh',async () => {
    calls++
    return {reply:'PRIVATE_REPLY',summary:'PRIVATE_SUMMARY',result:'PRIVATE_RESULT'}
  })
  const link = await master.dispatchBoardTask(spec)
  await assert.rejects(execute(link,{share:false}))
  await assert.rejects(execute(link,{peerId:spec.to}))
  await assert.rejects(execute(link,{signal:AbortSignal.abort()}))
  assert.equal(calls,0)
  const result = await execute(link,{ack:true,allowReply:true})
  assert.equal(result.state,'review')
  await until(() => viewer.snapshot().tasks[0]?.state === 'review')
  const thread = await original(link)
  assert.equal(thread.replies.length,1)
  assert.ok(thread.message.hops[0].ackedAt)
  assert.equal(thread.replies[0].id,result.replyId)
  assert.equal(await sender.read(thread.replies[0]),'PRIVATE_REPLY')
  assert.deepEqual(reports,[])
  assert.doesNotMatch(JSON.stringify(viewer.snapshot()),/PRIVATE_/)
  assert.equal(calls,1)
  const again = await master.dispatchBoardTask(spec)
  assert.equal(again.messageId,link.messageId)
  assert.equal(again.duplicate,true)
  await again.stop()
})

test('disabled or changed hosts cannot execute the assignment and invalid observer options cannot send mail', supported, async t => {
  const { master,spec,execute,original,receiver,actor } = await setup(t,'dsh',async () => assert.fail('unexpected turn'))
  await assert.rejects(master.dispatchBoardTask({...spec,intervalMs:-1}))
  assert.deepEqual((await receiver.call({op:'inbox',boardOnly:true})).messages,[])
  const link = await master.dispatchBoardTask(spec)
  const [self]=actor.snapshot().bots
  actor.configure({id:self.id,enabled:false,expectedRevision:self.revision})
  await assert.rejects(execute(link,{ack:true,allowReply:true}))
  await receiver.call({op:'profile',runtime:'other'})
  await assert.rejects(execute(link))
  const thread = await original(link)
  assert.equal(thread.message.hops[0].ackedAt,null)
  assert.equal(thread.replies.length,0)
  assert.equal(actor.snapshot().tasks.length,0)
})

test('a plain message cannot load the assignment session or read and update a shared task by guessing its ID', supported, async t => {
  const { master, spec, execute, bot, sender, receiver, actor } = await setup(t, 'dsh', async ctx => {
    if (ctx.envelope.boardRuntime) return 'PRIVATE_RESULT'
    assert.deepEqual(ctx.history, [])
    assert.notEqual(ctx.sessionKey, 'board:' + link.taskId)
    assert.notEqual(ctx.boardTask?.taskId, link.taskId)
    const local = await ctx.tools.peernode_board_list()
    assert.ok(local.items.some(c => c.taskId === ctx.boardTask?.taskId))
    assert.ok(!local.items.some(c => c.taskId === link.taskId))
    await assert.rejects(ctx.tools.peernode_board_get({ taskId:link.taskId }))
    await assert.rejects(ctx.tools.peernode_board_update({
      taskId:link.taskId, requestId:'wrong-turn', expectedRevision:3,
      state:'done', percent:100, summary:'unauthorized', result:'unexpected',
    }))
    return '普通会话'
  })
  const link = await master.dispatchBoardTask(spec)
  const { state } = await execute(link)
  assert.equal(state, 'review')
  const { outcome } = await bot.handleEnvelope({
    id:'ordinary-only', from:sender.id, mode:'private', issueId:link.taskId,
    boardTask:{taskId:link.taskId}, text:'普通私信',
  }, { emitReceipt:false })
  assert.equal(outcome.reply, '普通会话')
  assert.equal(bot.store.list().length, 2)
  const linked = actor.snapshot().tasks.find(c => c.taskId === link.taskId)
  assert.equal(linked.state, 'review')
  assert.equal(linked.revision, 3)
  const envelope = { id:link.messageId, boardRuntime:'dsh', from:sender.id, text:'PRIVATE' }
  receiver.wake = async () => ({ status:'active', token:'test', message:envelope })
  receiver.sleep = async () => assert.fail('no side effects')
  assert.deepEqual(await bot.pollOnce(), {status:'reserved_board',processed:false})
})

test('board work requires an initialized Bot with a matching tool-aware runtime', supported, async () => {
  const profile = { name:'独立助手',runtime:'codex' }
  const options = { adapter:createCodexBotAdapter({runner:async () => assert.fail('unexpected execution')}),profile }
  const bot = createPeerBot(options)
  await assert.rejects(bot.dispatchBoardTask({}), /初始化/)
  await assert.rejects(bot.runBoardAssignment({ share:true }), /初始化/)
  const cli = createPeerBot({ ...options, adapter:createCodexBotAdapter() })
  await assert.rejects(cli.runBoardAssignment({ share:true }), /授权/)
  assert.equal(bot.peerId,null)
  assert.equal(cli.peerId,null)
})

test('a stopped or aborted watcher may be reopened on the original delivery without dispatching another turn', supported, async t => {
  const { master,spec,execute,receiver,viewer } = await setup(t,'dsh', async () => 'PRIVATE_RESULT')
  const controller = new AbortController()
  const first = await master.dispatchBoardTask({ ...spec, signal:controller.signal })
  controller.abort()
  await assert.rejects(first.sync())
  await execute(first)
  await delay(220)
  assert.equal(viewer.snapshot().tasks.length,0)
  const second = await master.dispatchBoardTask(spec)
  assert.equal(second.duplicate,true)
  assert.equal(second.messageId,first.messageId)
  await until(() => viewer.snapshot().tasks[0]?.state === 'review')
  const { messages } = await receiver.call({ op:'inbox',boardOnly:true })
  assert.equal(messages.length,1)
  await second.stop()
})

test('an explicit re-init keeps the same Bot but cannot reactivate the old watcher or replay old work', supported, async t => {
  let calls = 0
  const { master, spec, execute, bot, viewer } = await setup(t, 'codex', async () => {
    calls++
    return 'PRIVATE_REPLY'
  })
  const oldIds = [master.peerId, bot.peerId]
  const old = await master.dispatchBoardTask(spec)
  await execute(old)
  await old.sync()
  await Promise.all([master.stop(), bot.stop()])
  await assert.rejects(old.sync())
  await assert.rejects(execute(old))
  await Promise.all([master.init(), bot.init()])
  assert.deepEqual([master.peerId, bot.peerId], oldIds)
  await assert.rejects(old.sync())
  assert.equal((await execute(old)).duplicate, true)
  const next = await master.dispatchBoardTask({ ...spec, requestId:crypto.randomUUID() })
  assert.notEqual(next.messageId, old.messageId)
  assert.equal((await execute(next)).state,'review')
  await until(() => viewer.snapshot().tasks.length === 2)
  assert.equal(calls,2)
})

test('a changed relay or peer address cannot dispatch under the old SDK authority', supported, async t => {
  const { master, sender, spec, receiver } = await setup(t,'codex',async () => assert.fail())
  const identity = sender.id
  sender.id = receiver.id
  await assert.rejects(master.dispatchBoardTask(spec))
  sender.id = identity
  const server = sender.info.serverId
  sender.info.serverId = crypto.randomUUID()
  await assert.rejects(master.dispatchBoardTask(spec))
  sender.info.serverId = server
  await sender.call({ op:'profile',runtime:'dsh' })
  await assert.rejects(master.dispatchBoardTask(spec))
  assert.deepEqual((await receiver.call({op:'inbox',boardOnly:true})).messages,[])
})

test('stop during initialization cannot revive a watcher or start the ordinary polling loop', supported, async () => {
  const registered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let polls = 0
  const bot = createPeerBot({
    client:{ id:'fixture', call:async () => ({}), wake:async () => { polls++ } },
    human:{ peerId:'test-owner' },
    pollIntervalMs:200,
    profile:{ name:'复核助手',runtime:'dsh' },
    adapter:{
      name:'fixture', runtime:'dsh',
      async registerBot() {
        registered.resolve()
        await release.promise
        return {peerId:'fixture'}
      },
      async runTurn() { assert.fail('unexpected model call') },
    },
  })
  const starting=bot.start()
  await registered.promise
  const stopping=bot.stop()
  release.resolve()
  try {
    await Promise.all([starting,stopping])
    await delay(300)
    assert.equal(polls,0)
    await assert.rejects(bot.dispatchBoardTask({}))
  } finally { await bot.stop() }
})
