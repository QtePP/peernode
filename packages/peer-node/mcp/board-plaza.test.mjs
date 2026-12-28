// Run explicitly with PN_OFFLINE_UI=1 and Playwright. All four processes use
// temporary data, loopback listeners, and a new Bot. No installed service.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createRelay } from '../lib/http.mjs'

const path = relative => fileURLToPath(new URL(relative, import.meta.url))
async function plaza(t, env) {
  const child = spawn(process.execPath, [path('../../../apps/plaza/server.mjs')], {
    env: { ...env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: join(env.HOME, 'plaza') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode) return
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  })
  let output = ''
  for await (const chunk of child.stdout) {
    output += chunk
    const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (origin) return origin
  }
  throw Error('Plaza did not start')
}

test('live local Board: signed tools → SQLite → Plaza → browser, enable/disable without a restart',
  { skip: process.env.PN_OFFLINE_UI !== '1', timeout: 55000 }, async t => {
    const { chromium } = createRequire(import.meta.url)('playwright')
    const home = await mkdtemp(join(tmpdir(), 'peer-board-e2e-'))
    t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
    const env = {
      HOME: home, PEERNODE_BOARD_DIR: join(home, 'board'),
      ...(process.platform === 'win32' && {
        USERPROFILE: home, TEMP: home, TMP: home, SystemRoot: process.env.SystemRoot,
      }),
    }
    const url = await plaza(t, env)
    const relay = await createRelay({ directory: ':memory:', port: 0 })
    t.after(() => relay.close())
    const key = join(home, 'fixture.json')
    await promisify(execFile)(process.execPath, [path('../cli.mjs'), 'join', '--server', relay.url,
      '--key', key, '--name', '验收助手', '--kind', 'bot', '--origin', '隔离验收'], { env })
    const mcp = new Client({ name: 'board-test', version: '1' })
    t.after(() => mcp.close())
    await mcp.connect(new StdioClientTransport({
      command: process.execPath, args: [path('server.mjs')], stderr: 'pipe',
      env: { ...env, PEER_NODE_SERVER: relay.url, PEER_NODE_KEY: key },
    }))
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN })
    t.after(() => browser.close())
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1350, height: 820 } })
    await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort())
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.setDefaultTimeout(9000)
    const call = (op, args) => mcp.callTool({ name: 'peernode_board_' + op, arguments: args })
    const taskId = 'local-169'
    const task = { taskId, requestId: 'one', title: '检查两组控件的间距', participants: [
      { id: 'person', kind: 'human', role: '发起人', name: '小林' },
    ] }
    assert.equal((await call('create', task)).structuredContent.revision, 1)
    await page.goto(url)
    await page.locator('nav [data-page="board"]').click()
    const card = lane => page.locator('.pb-lane').nth(lane).locator('.pb-card').filter({ hasText: task.title })
    await card(0).waitFor()
    const update = { taskId, requestId: 'two', expectedRevision: 1, state: 'running', percent: 45, summary: '核对中' }
    assert.equal((await call('update', update)).structuredContent.revision, 2)
    await card(1).waitFor()
    assert.match(await card(1).innerText(), /45%/)
    await page.getByRole('button', { name: '助手设置' }).click()
    const toggle = page.getByRole('switch', { name: /验收助手/ })
    await toggle.click()
    await page.locator('button[role=switch][aria-checked=false]').waitFor()
    const review = { ...update, requestId: 'three', expectedRevision: 2, state: 'review', percent: 90, summary: '请确认间距' }
    assert.equal((await call('update', review)).isError, true)
    await toggle.click()
    await page.locator('button[role=switch][aria-checked=true]').waitFor()
    await page.keyboard.press('Escape')
    assert.equal((await mcp.listTools()).tools.filter(x => x.name.startsWith('peernode_board_')).length, 4)
    assert.equal((await call('update', review)).structuredContent.revision, 3)
    await card(2).click()
    assert.match(await page.locator('.pb-panel').innerText(), /小林/)
    const result = '两处间距均为 12 px'
    assert.equal((await call('update', { ...review, state: 'done', percent: 100, summary: '已核对',
      requestId: 'four', expectedRevision: 3, result })).structuredContent.revision, 4)
    await page.locator('.pb-panel').getByText(result).waitFor()
    await page.keyboard.press('Escape')
    await card(3).waitFor()
    // No application data should appear in the ordinary public directory.
    const publicState = await (await fetch(url + '/api/state')).text()
    assert.ok(!publicState.includes(result) && !publicState.includes(task.title))
    assert.deepEqual(errors, [])
  })
