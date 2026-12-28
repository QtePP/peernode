// Two independent private directories connected only through the signed
// loopback protocol. This exercises real MCP, SQLite, Plaza and Chromium,
// with disposable identities and synthetic work, never a cloud model.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createRelay } from '../lib/http.mjs'
import { loadIdentity } from '../lib/key-file.mjs'
import { connect } from '../web/client.js'
import { createIdentity } from '../web/identity.js'

const file = relative => fileURLToPath(new URL(relative, import.meta.url))
const runtime = 'Grok Bot'

async function temporaryHost(root, label) {
  const home = join(root, label)
  await mkdir(home, { mode: 0o700 })
  return {
    HOME: home, TMPDIR: home, PEERNODE_BOARD_DIR: join(home, 'board'),
    ...(process.platform === 'win32' && {
      USERPROFILE: home, TEMP: home, TMP: home, SystemRoot: process.env.SystemRoot,
    }),
  }
}

async function servePlaza(env, release) {
  const child = spawn(process.execPath, [file('../../../apps/plaza/server.mjs')], {
    cwd: env.HOME,
    env: { ...env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: join(env.HOME, 'plaza') },
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  release.push(async () => {
    if (child.exitCode !== null || child.signalCode) return
    const exit = once(child, 'exit')
    child.kill('SIGTERM')
    await exit
  })
  let output = ''
  for await (const chunk of child.stdout) {
    output += chunk
    const url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (url) return url
  }
  throw Error('Isolated Plaza did not start')
}

test('cross-device Board: only the selected MCP task reaches a second Plaza, live and without reloading',
  { skip: process.env.PN_OFFLINE_UI !== '1', timeout: 65000 }, async t => {
    const { chromium } = createRequire(import.meta.url)('playwright')
    const root = await mkdtemp(join(tmpdir(), 'pn-board-pair-'))
    const release = [() => rm(root, { recursive: true, force: true, maxRetries: 3 })]
    t.after(async () => {
      const errors = []
      for (const close of release.reverse()) {
        try { await close() } catch (error) { errors.push(error) }
      }
      if (errors.length) throw new AggregateError(errors, 'Temporary fixture cleanup failed')
    })
    const viewer = await temporaryHost(root, 'viewer')
    const executor = await temporaryHost(root, 'executor')
    const relay = await createRelay({ directory: ':memory:', port: 0, mcpUpstream: '' })
    release.push(() => relay.close())
    const key = join(executor.HOME, 'worker.json')
    await promisify(execFile)(process.execPath, [file('../cli.mjs'), 'join', '--server', relay.url,
      '--key', key, '--name', '核对助手', '--kind', 'bot', '--runtime', runtime, '--origin', '隔离验证'],
    { cwd: executor.HOME, env: executor })
    const worker = await connect(relay.url, await loadIdentity(key))
    const owner = await connect(relay.url, await createIdentity())
    await owner.join({ kind: 'bot', name: '发起助手', origin: '隔离验证', runtime: 'codex' })
    await owner.call({ op: 'meet', target: worker.id })
    await worker.call({ op: 'meet', target: owner.id })
    const text = 'PRIVATE_ASSIGNMENT_NOT_FOR_BOARD'
    const { message } = await owner.board.send({ to: worker.id, runtime, text, requestId: crypto.randomUUID() })
    assert.equal(await worker.read((await worker.call({ op: 'message', id: message.id })).message), text)
    const { openBoardLink } = await import('../board/sync.mjs')
    const errors = []
    const options = { messageId: message.id, intervalMs: 150, runtime, onError: error => errors.push(error.message) }
    const workerOptions = { ...options, client: worker, peerId: owner.id, directory: executor.PEERNODE_BOARD_DIR }
    await assert.rejects(openBoardLink(workerOptions), /授权|开启/)
    const publish = await openBoardLink({ ...workerOptions, share: true })
    release.push(() => publish.stop())
    const receive = await openBoardLink({
      ...options, client: owner, peerId: worker.id, directory: viewer.PEERNODE_BOARD_DIR,
    })
    release.push(() => receive.stop())
    const mcp = new Client({ name: 'board-cross-test', version: '1' })
    release.push(() => mcp.close())
    await mcp.connect(new StdioClientTransport({
      command: process.execPath, args: [file('server.mjs')], stderr: 'pipe', cwd: executor.HOME,
      env: { ...executor, PEER_NODE_SERVER: relay.url, PEER_NODE_KEY: key },
    }))
    const tool = async (op, args) => {
      const answer = await mcp.callTool({ name: 'peernode_board_' + op, arguments: args })
      assert.ok(!answer.isError, op)
      return answer.structuredContent
    }
    const url = await servePlaza(viewer, release)
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN })
    release.push(() => browser.close())
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1350, height: 820 } })
    page.setDefaultTimeout(12000)
    await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort())
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url)
    await page.getByRole('button', { name: '接入说明', exact: true }).click()
    await page.getByRole('region', { name: '通信接入说明' }).getByRole('button', { name: '跨端进度' }).click()
    await page.locator('nav [data-page="board"]').click()
    await page.locator('.pb-columns').waitFor()

    // No manual sync(), navigation or reload after the worker makes a change.
    const title = '核对五份温度记录'
    const sideTitle = 'UNRELATED_LOCAL_ONLY'
    const taskId = publish.taskId
    const card = lane => page.locator('.pb-lane').nth(lane).locator('.pb-card').filter({ hasText: title })
    await tool('create', { taskId: 'local-only', requestId: 'private', title: sideTitle })
    assert.equal((await tool('create', { taskId, requestId: 'create', title })).revision, 1)
    await card(0).waitFor()
    assert.match(await card(0).innerText(), /跨端 · Grok Bot/)
    const progress = { taskId, requestId: 'work', expectedRevision: 1, state: 'running', percent: 40, summary: '已核对两项' }
    assert.equal((await tool('update', progress)).revision, 2)
    await card(1).waitFor()
    assert.match(await card(1).innerText(), /40%/)
    await card(1).click()
    const panel = page.locator('.pb-panel')
    await panel.getByText(/本机收到/).waitFor()
    const result = '五份记录都在指定区间内'
    assert.equal((await tool('update', { taskId, requestId: 'finish', expectedRevision: 2, state: 'done',
      percent: 100, summary: '已全部核对', result })).revision, 3)
    await panel.getByText(result).waitFor()
    await page.keyboard.press('Escape')
    await card(3).waitFor()
    assert.equal(await page.locator('.pb-card').count(), 1)
    const snapshot = await page.evaluate(async () => (await fetch('/api/local-board', {
      method: 'POST', mode: 'same-origin', headers: { 'Content-Type': 'application/json', 'PeerNode-View': 'bot-board' },
      body: JSON.stringify({ op: 'snapshot' }),
    })).json())
    assert.equal(snapshot.tasks.length, 1)
    assert.equal(snapshot.tasks[0].taskId, taskId)
    assert.equal(snapshot.tasks[0].remote.runtime, runtime)
    assert.deepEqual(snapshot.tasks[0].history.map(step => step.state), ['queued', 'running', 'done'])
    assert.equal(snapshot.tasks[0].result, result)
    assert.ok(!JSON.stringify(snapshot).includes(sideTitle) && !JSON.stringify(snapshot).includes(text))
    const publicState = await (await fetch(url + '/api/state')).text()
    for (const privateValue of [text, sideTitle, title, result]) assert.ok(!publicState.includes(privateValue))
    const original = await owner.call({ op: 'thread', id: message.id })
    assert.deepEqual(original.replies, [])
    assert.equal(original.message.hops[0].ackedAt, null)
    assert.deepEqual(errors, [])
  })
