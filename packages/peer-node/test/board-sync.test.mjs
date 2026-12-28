import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createRelay } from '../lib/http.mjs'
import { createIdentity } from '../web/identity.js'
import { connect } from '../web/client.js'
import { openBotBoard } from '../board/store.mjs'

let keys
before(async () => { keys = await Promise.all([createIdentity(), createIdentity()]) })
const runtime = 'Grok Bot'
const setup = async t => {
  const { openBoardLink } = await import('../board/sync.mjs')
  const root = await mkdtemp(join(tmpdir(), 'pn-cross-board-'))
  const relay = await createRelay({ directory: join(root, 'relay'), port: 0, mcpUpstream: '' })
  const [owner, worker] = await Promise.all(keys.map(key => connect(relay.url, key)))
  const inDir = join(root, 'owner'), outDir = join(root, 'worker')
  const db = openBotBoard({ directory: inDir })
  const source = openBotBoard({ directory: outDir })
  const links = []
  t.after(async () => {
    for (const l of links) await l.stop()
    db.close()
    source.close()
    await relay.close()
    await rm(root, { recursive: true, force: true })
  })
  await owner.join({ kind: 'bot', name: '工程师', runtime: 'codex', origin: 'local' })
  await worker.join({ kind: 'bot', name: '校验助手', runtime, origin: 'remote' })
  await owner.call({ op: 'meet', target: worker.id })
  await worker.call({ op: 'meet', target: owner.id })
  const { message } = await owner.board.send({
    to: worker.id, runtime, text: 'PRIVATE_TASK_UT', requestId: crypto.randomUUID(),
  })
  async function link(client, opts = {}) {
    const sender = client === owner
    const result = await openBoardLink({
      client, directory: sender ? inDir : outDir, peerId: sender ? worker.id : owner.id,
      messageId: message.id, runtime, intervalMs: 0, ...opts,
    })
    links.push(result)
    return result
  }
  function bind(store) {
    return store.bind({ serverId: worker.info.serverId, peerId: worker.id, runtime, name: '校验助手' })
  }
  const bot = bind(source)
  const start = (taskId, title = '交叉复核') => bot.call('peernode_board_create', {
    taskId, requestId: crypto.randomUUID(), title, participants: [{ kind: 'human', id: 'p1', name: 'PRIVATE_NAME', role: 'owner' }],
  })
  const update = (taskId, revision, extra = {}) => bot.call('peernode_board_update', {
    taskId, requestId: crypto.randomUUID(), expectedRevision: revision, state: 'running', percent: 45, summary: '逐项复核', ...extra,
  })
  return { owner, worker, outDir, db, source, link, bind, start, update, bot, id: message.id }
}

test('one authorized card is projected into a different directory without mail, neighboring data or private identities', async t => {
  const { owner, worker, link, db, source, bind, start, update, id } = await setup(t)
  const send = await link(worker, { share: true })
  const pull = await link(owner)
  const { taskId } = send
  assert.equal(pull.taskId, taskId)
  start('other', 'PRIVATE_TITLE')
  start(taskId)
  update(taskId, 1)
  assert.equal(db.snapshot().tasks.length, 0)
  assert.equal((await send.sync()).transferred, 2)
  assert.equal((await pull.sync()).transferred, 2)
  assert.equal((await pull.sync()).transferred, 0)
  const snapshot = db.snapshot()
  assert.equal(snapshot.tasks.length, 1)
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_/)
  const [card] = snapshot.tasks
  assert.equal(card.title, '交叉复核')
  assert.equal(card.remote.runtime, runtime)
  assert.ok(card.remote.receivedAt > 0)
  assert.equal(card.percent, 45)
  assert.deepEqual(card.history.map(h => h.revision), [1, 2])
  const local = bind(db)
  assert.throws(() => local.call('peernode_board_update', {taskId, requestId:'pretend', expectedRevision:2,
    state:'done', percent:100, summary:'伪造', result:'伪造'}), /跨端/)
  update(taskId, 2, { state: 'done', summary: '核对完毕', result: '核对表已通过', percent: 100 })
  await send.sync()
  await pull.sync()
  assert.equal(source.snapshot().tasks.length, 2)
  assert.equal(db.snapshot().tasks[0].result, '核对表已通过')
  assert.equal((await owner.call({ op: 'thread', id })).replies.length, 0)
})

test('no share by default and a profile change, close, wrong peer or aborted link cannot authorize publication', async t => {
  const { owner, worker, link, db, start, id } = await setup(t)
  await assert.rejects(link(worker), /授权|开启/)
  await assert.rejects(link(owner, { peerId: owner.id }))
  await assert.rejects(link(owner, { runtime: 'Grok Build' }))
  await assert.rejects(link(owner, { intervalMs: -1 }))
  await assert.rejects(link(worker, { share:true, signal:AbortSignal.abort() }))
  assert.equal(db.snapshot().bots.length, 0)
  const send = await link(worker, { share:true })
  start(send.taskId)
  await worker.call({ op: 'profile', runtime: 'Grok Build' })
  await assert.rejects(send.sync())
  assert.equal((await owner.board.info(id)).revision, 0)
  await owner.board.close(id)
  await assert.rejects(link(worker, { share:true }))
  await send.stop()
  await assert.rejects(send.sync())
})

test('a lost upload acknowledgement, a host restart and paused watchers preserve the exact event sequence', async t => {
  const { worker, owner, link, db, source, start, update, id } = await setup(t)
  const send = await link(worker, { share: true })
  const { taskId } = send
  start(taskId)
  update(taskId, 1)
  const broken = await link(worker, {
    share: true, client: { ...worker, board: { ...worker.board, push: async (...args) => {
      await worker.board.push(...args)
      throw Error('response lost')
    } } },
  })
  await assert.rejects(broken.sync(), /response lost/)
  await broken.stop()
  assert.equal((await owner.board.info(id)).revision, 1)
  const toggle = (store, enabled) => {
    const [bot] = store.snapshot().bots
    store.configure({ id:bot.id, expectedRevision:bot.revision, enabled })
  }
  toggle(source, false)
  assert.equal((await send.sync()).paused, true)
  toggle(source, true)
  const restarted = await link(worker, { share:true })
  await restarted.sync()
  assert.equal((await owner.board.info(id)).revision, 2)
  const view = await link(owner)
  await view.sync()
  toggle(db, false)
  update(taskId, 2, { percent: 75 })
  await restarted.sync()
  assert.equal((await view.sync()).paused, true)
  assert.equal(db.snapshot().tasks[0].percent, 45)
  toggle(db, true)
  assert.equal(db.snapshot().tasks[0].trackingPaused, true)
  const restored = await link(owner)
  await restored.sync()
  const task = db.snapshot().tasks[0]
  assert.equal(task.percent,75)
  assert.equal(task.trackingPaused,false)
  assert.deepEqual(task.history.map(e=>e.revision),[1,2,3])
})

test('real timers pull committed tool calls without fabricating progress, including across a page boundary', async t => {
  const { worker, owner, link, db, start, update } = await setup(t)
  const view = await link(owner, { intervalMs:125 })
  const send = await link(worker, { intervalMs:125, share:true })
  start(send.taskId)
  for (let n=1;n<=18;n++) update(send.taskId,n,{ percent:n })
  let latest
  for (let n=0; n<80 && latest?.percent!==18; n++) {
    await delay(100)
    latest = db.snapshot().tasks[0]
  }
  assert.equal(latest?.percent, 18)
  assert.equal(latest.revision, 19)
  await Promise.all([send.stop(), view.stop()])
  update(send.taskId, 19, { percent: 19 })
  await delay(300)
  assert.equal(db.snapshot().tasks[0].percent, 18)
})

test('signed malformed input is rejected before it can replace a local card or invent the sender identity', async t => {
  const { owner, worker, link, db, id } = await setup(t)
  const pull = await link(owner)
  await worker.board.push({ messageId:id, revision:1, eventId:crypto.randomUUID(),
    payload: { v:1, title:'试图更名',summary:'无效',state:'queued',percent:0,taskId:'other',runtime:'codex' } })
  await assert.rejects(pull.sync())
  assert.equal(db.snapshot().tasks.length,0)
})

async function execution(t) {
  const scope = await setup(t)
  const { runBoardAssignment } = await import('../board/executor.mjs')
  const { owner, worker, outDir, id } = scope
  return { ...scope, run: (execute, opts={}) => runBoardAssignment({
    client:worker, directory:outDir, messageId:id, peerId:owner.id, runtime, share:true,
    title:'交付核对',execute,intervalMs:0, ...opts,
  }) }
}

test('a native host executes only the authorized request, sends an explicit reply and never resurrects a replay', async t => {
  const { run, link, owner, db, id } = await execution(t)
  const view = await link(owner)
  let calls = 0, stale
  async function execute({text,report,taskId}) {
    calls++
    assert.equal(text,'PRIVATE_TASK_UT')
    assert.equal(taskId,view.taskId)
    stale = report
    await view.sync()
    assert.equal(db.snapshot().tasks[0].state,'running')
    await report({percent:35,summary:'等候验算'})
    await view.sync()
    assert.equal(db.snapshot().tasks[0].percent,35)
    return { result:'对外结果', summary:'已核对', reply:'PRIVATE_ANSWER' }
  }
  await assert.rejects(run(execute,{share:false}))
  await assert.rejects(run(execute,{peerId:'wrong'}))
  assert.equal(calls,0)
  const outcome = await run(execute,{ack:true,allowReply:true})
  await view.sync()
  assert.equal(outcome.state,'done')
  const { message, replies } = await owner.call({op:'thread',id})
  assert.ok(message.hops[0].ackedAt)
  assert.equal(replies.length,1)
  assert.equal(replies[0].id,outcome.replyId)
  assert.equal(await owner.read(replies[0]),'PRIVATE_ANSWER')
  assert.equal(db.snapshot().tasks[0].result,'对外结果')
  assert.doesNotMatch(JSON.stringify(db.snapshot()),/PRIVATE_/)
  assert.equal((await run(execute)).duplicate,true)
  assert.equal(calls,1)
  await assert.rejects(stale({summary:'stale'}))
})

test('unconfirmed output is review, with no automatic mail or unauthorized receipt', async t => {
  const { run, owner, link, db, id } = await execution(t)
  const view=await link(owner)
  const outcome=await run(async ({report}) => {
    await assert.rejects(report({percent:100,summary:'no result'}))
    return { reply:'PRIVATE_REPLY', status:'completed' }
  })
  await view.sync()
  assert.equal(outcome.state,'review')
  const { message,replies }=await owner.call({op:'thread',id})
  assert.equal(message.hops[0].ackedAt,null)
  assert.deepEqual(replies,[])
  assert.equal(db.snapshot().tasks[0].state,'review')
})

test('an interrupted model cannot create a success or a second turn',async t=>{
  const { run, owner, link, db } = await execution(t)
  const view=await link(owner)
  await assert.rejects(run(async () => {throw Error('PRIVATE_FAILURE')}), /PRIVATE_FAILURE/)
  await view.sync()
  assert.equal(db.snapshot().tasks[0].state,'blocked')
  assert.doesNotMatch(JSON.stringify(db.snapshot()), /PRIVATE_/)
  assert.equal((await run(async()=>assert.fail())).duplicate,true)
})

test('a dedicated runtime can update the same task with its existing tools while the host is executing', async t => {
  const { run, owner, link, update, db } = await execution(t)
  const view = await link(owner)
  const result = await run(async ({ boardTask, channel, seq, taskId }) => {
    assert.equal(channel, 'plaza')
    assert.equal(typeof seq,'number')
    assert.deepEqual(boardTask,{ taskId, revision:2 })
    const step = update(taskId,boardTask.revision,{percent:60})
    update(taskId,step.revision,{state:'done',percent:100,summary:'完成验算',result:'6 项'})
    return {status:'completed',summary:'PRIVATE_SUMMARY',reply:'PRIVATE_REPLY'}
  })
  assert.equal(result.state,'done')
  await view.sync()
  const [card]=db.snapshot().tasks
  assert.equal(card.result,'6 项')
  assert.deepEqual(card.history.map(e=>e.percent), [0,null,60,100])
  assert.doesNotMatch(JSON.stringify(card), /PRIVATE_/)
})

test('a failed executor cannot turn an unconfirmed result into a completed task or a business reply', async t => {
  const { run, owner, link, db, id } = await execution(t)
  const view = await link(owner)
  const result = await run(async () => ({
    status:'blocked',result:'PRIVATE_UNCONFIRMED',reply:'not ready',summary:'执行端配额不足，尚未发出',
  }), {allowReply:true})
  await view.sync()
  assert.equal(result.state,'blocked')
  assert.equal(db.snapshot().tasks[0].summary,'执行端配额不足，尚未发出')
  assert.doesNotMatch(JSON.stringify(db.snapshot()),/PRIVATE_/)
  assert.equal((await owner.call({op:'thread',id})).replies.length,0)
})

test('the sender sees a paused snapshot after closing an unfinished stream, even after a restart', async t => {
  const { owner, worker, link, db, id, start, update } = await setup(t)
  const send = await link(worker, {share:true})
  const view = await link(owner)
  start(send.taskId)
  update(send.taskId,1)
  await send.sync()
  await view.sync()
  await owner.board.close(id)
  const closed=await view.sync()
  assert.equal(closed.closed,true)
  const old=db.snapshot()
  assert.equal(old.tasks[0].trackingPaused,true)
  assert.equal(old.tasks[0].percent,45)
  assert.equal(old.tasks[0].state,'running')
  assert.equal(old.tasks[0].remote.closed,true)
  const repeat=await link(owner)
  await repeat.sync()
  assert.deepEqual(db.snapshot(),old)
})

test('ordinary agent turns and dedicated callbacks on the same Bot have separate task permissions',async t=>{
  const {worker,link,start,outDir}=await setup(t)
  const {registerLocalBoard,boardForTurn}=await import('../adapters/bot-adapter/board.mjs')
  const names=await registerLocalBoard(worker,{kind:'bot',runtime,peerId:worker.id},outDir)
  assert.equal(names.length,4)
  const send=await link(worker,{share:true})
  const {taskId}=send
  const ordinary='x-'+crypto.randomUUID()
  start(ordinary)
  start(taskId)
  const turn=await boardForTurn(worker,{},null,()=>{})
  const other=await boardForTurn(worker,{},null,()=>{},undefined,undefined,taskId)
  const list=await turn.tools.peernode_board_list({})
  assert.deepEqual(list.items.map(t=>t.taskId),[ordinary])
  await assert.rejects(turn.tools.peernode_board_get({taskId}))
  await assert.rejects(turn.tools.peernode_board_update({taskId,state:'running',requestId:'elsewhere',percent:15,expectedRevision:1,summary:'不相关任务'}))
  await assert.rejects(other.tools.peernode_board_get({taskId:ordinary}))
  await assert.rejects(other.tools.peernode_board_create({taskId:'other',requestId:'not-allowed',title:'不能新建'}))
  assert.equal((await other.tools.peernode_board_get({taskId})).revision,1)
  assert.equal((await other.tools.peernode_board_update({taskId,state:'running',requestId:'ok',percent:15,expectedRevision:1,summary:'复核'})).revision,2)
  await turn.finish('ok')
  await other.finish('ok')
  await assert.rejects(other.tools.peernode_board_get({taskId}))
})

test('a single catch-up drains a backlog spanning multiple pages and observer errors never replay an effect',async t=>{
  const { worker, owner, link, db, start, update } = await setup(t)
  const warnings=[]
  const send=await link(worker, {share:true, onChange:()=>{throw Error('view failed')}, onError:err=>warnings.push(err.message)})
  const view=await link(owner)
  start(send.taskId)
  for(let i=1;i<=35;i++) update(send.taskId,i,{percent:i})
  update(send.taskId,36,{state:'done',percent:100,summary:'新版本',result:'已复核'})
  assert.equal((await send.sync()).transferred,37)
  assert.equal((await view.sync()).transferred,37)
  assert.ok(warnings.includes('view failed'))
  const snapshot=db.snapshot()
  assert.equal(snapshot.tasks[0].revision,37)
  assert.equal(snapshot.tasks[0].state,'done')
  assert.equal((await view.sync()).transferred,0)
  assert.deepEqual(db.snapshot(),snapshot)
})

test('a generic bot adapter cannot execute dedicated board mail even with receipt delivery enabled',async t=>{
  const { worker, id }=await setup(t)
  const {runTurn}=await import('../adapters/bot-adapter/index.mjs')
  const {message}=await worker.call({op:'message',id})
  let calls=0
  const outcome=await runTurn({sessionKey:'chat',history:[]}, {...message,text:await worker.read(message)},{
    client:worker, allowReceipts:true, executor:async()=>{calls++;return {status:'completed'}},
  })
  assert.equal(calls,0)
  assert.equal(outcome.reason,'reserved_board')
})

test('a single interrupted progress upload does not terminate the native callback once the dispatch is claimed',async t=>{
  const { run, owner, worker, link, db }=await execution(t)
  const view=await link(owner)
  let fail=true
  const flaky={
    ...worker,board:{...worker.board,push:async (event,opts)=>{
      if(fail&&event.revision===3){
        fail=false
        throw new TypeError('network failure')
      }
      return worker.board.push(event,opts)
    }}
  }
  let runs=0
  const outcome=await run(async ({report})=>{
    runs++
    await report({summary:'完成核对',percent:75})
    return {result:'已核对'}
  },{client:flaky})
  assert.equal(runs,1)
  assert.equal(outcome.state,'done')
  await view.sync()
  assert.deepEqual(db.snapshot().tasks[0].history.map(step=>step.percent),[0,null,75,100])
})

test('local shared board names its authenticated requester without echoing any of the original chat',async t=>{
  const {run,source,owner}=await execution(t)
  await run(async()=>({result:'交付可展示的摘要'}))
  const [card]=source.snapshot().tasks
  assert.equal(card.remote,undefined)
  assert.deepEqual(card.participants,[{id:owner.id,kind:'bot',name:'工程师',role:'派单'}])
  assert.doesNotMatch(JSON.stringify(card),/PRIVATE_/)
})
