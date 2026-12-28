import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createRelay } from '../lib/http.mjs'
import { runBoardCommand } from '../board/cli.mjs'
import { openBotBoard } from '../board/store.mjs'

const path = name => fileURLToPath(new URL('../' + name, import.meta.url))
const cli = path('cli.mjs')
const runtime = 'Grok Bot'
const privateText = 'PRIVATE_TASK'
const redacted = /PRIVATE_TASK|PRIVATE_RESULT|PRIVATE_TITLE|signPrivate|boxPrivate|boxKey|signKey|ciphertext|sealed/

// A different private identity, directory and child process on each side.
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'pn-board-cli-'))
  const relay = await createRelay({ directory: join(home, 'relay'), port: 0, mcpUpstream: '' })
  const cleanup = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    await relay.close()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  function side(name) {
    const key = join(home, name + '.json')
    const dir = join(home, name)
    const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, PEERNODE_BOARD_DIR: dir,
      ...(process.platform === 'win32' && {
        USERPROFILE: home, TEMP: home, TMP: home, SystemRoot: process.env.SystemRoot,
      }) }
    const argv = args => [cli, ...args, '--key', key, '--server', relay.url]
    async function run(args, input = '', failure = false) {
      const result = await new Promise(resolve => {
        const child = execFile(process.execPath, argv(args), { cwd: home, env, timeout: 10000 },
          (error, out, err) => resolve({ code: error?.code ?? 0, out, err }))
        child.stdin.end(input)
      })
      assert.doesNotMatch(result.out + result.err, redacted)
      assert.equal(result.code, failure ? 1 : 0, result.err)
      if (failure) {
        assert.equal(result.out, '')
        return JSON.parse(result.err).error
      }
      return JSON.parse(result.out)
    }

    function stream(args) {
      const child = spawn(process.execPath, argv([...args, '--intervalMs', '150']), {
        cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let err = ''
      child.stderr.on('data', chunk => { err += chunk })
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
      const closed = once(child, 'close')
      const stop = async () => {
        if (child.exitCode === null && !child.signalCode) child.kill(process.platform === 'win32' ? 'SIGTERM' : 'SIGINT')
        const [code] = await closed
        assert.doesNotMatch(err, redacted)
        if (process.platform !== 'win32') assert.equal(code, 0, err)
      }
      cleanup.push(stop)
      return { stop, async next() {
        const { value, done } = await lines.next()
        assert.equal(done, false, err || 'board client stopped unexpectedly')
        assert.doesNotMatch(value, redacted)
        return JSON.parse(value)
      } }
    }

    async function mcp() {
      const require = createRequire(new URL('../mcp/package.json', import.meta.url))
      const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
      const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
      const client = new Client({ name: 'board-cli-test', version: '1' })
      cleanup.push(() => client.close())
      await client.connect(new StdioClientTransport({ command: process.execPath,
        args: [path('mcp/server.mjs')], env: { ...env, PEER_NODE_SERVER: relay.url, PEER_NODE_KEY: key },
        stderr: 'pipe' }))
      return async (op, args) => {
        const result = await client.callTool({ name: 'peernode_board_' + op, arguments: args })
        assert.ok(!result.isError)
        return result.structuredContent
      }
    }
    return { run, stream, dir, mcp }
  }
  const owner = side('owner')
  const bot = side('worker')
  const enrol = async (which, name, rt) => (await which.run(['join', '--name', name, '--origin', '隔离', '--runtime', rt])).node.id
  const requester = await enrol(owner, '委派方', 'codex')
  const target = await enrol(bot, '接收方', runtime)
  await owner.run(['meet', '--target', target])
  await bot.run(['meet', '--target', requester])
  const send = ['board-send', '--to', target, '--runtime', runtime, '--requestId', crypto.randomUUID()]
  const sent = await owner.run(send, privateText + '\n')
  assert.equal(sent.id, requester)
  assert.equal(sent.peer, target)
  const { messageId } = sent
  assert.ok(messageId)
  const scope = ['--messageId', messageId, '--runtime', runtime, '--peer']
  const watch = ['board-watch', ...scope, target]
  const share = ['board-share', ...scope, requester, '--share']
  const close = ['board-close', ...scope, target]
  return { owner, bot, requester, target, send, sent, messageId, watch, share, close }
}

test('the CLI never prints unverified relay metadata, error details or unrelated inbox entries', async () => {
  const id = 'n_' + 'a'.repeat(43)
  const info = { boardProtocol: 1, serverId: crypto.randomUUID() }
  const mail = { id: crypto.randomUUID(), from: 'n_' + 'b'.repeat(43), mode: 'private', seq: 1,
    to: [id], boardRuntime: runtime, text: privateText }
  const list = (detail = {}, messages = [mail]) => runBoardCommand('board-inbox', {}, async () =>
    ({ id, info, call: async () => ({ messages }), ...detail }))
  assert.doesNotMatch(JSON.stringify(await list()), redacted)
  await assert.rejects(list({ info: { serverId: info.serverId } }), /升级/)
  await assert.rejects(list({ call: async () => { throw Error(privateText) } }), /看板操作未获核实/)
  await assert.rejects(list({}, [{ ...mail, to: [mail.from] }]), /收件/)
  await assert.rejects(list({}, [{ ...mail, boardRuntime: undefined }]), /专用派单/)
  await assert.rejects(list({ info: { ...info, serverId: privateText } }), /身份/)
})

test('CLI board mail has one recipient, a stable retry ID and no plaintext, implicit receipt or implicit grant', async t => {
  const { owner, bot, requester, target, send, sent, messageId, watch, share, close } = await fixture(t)
  assert.equal((await owner.run(send, privateText)).duplicate, true)
  await owner.run(send, 'different', true)
  await owner.run([...send, '--text', privateText], '', true)
  await owner.run(send.slice(0, -2), privateText, true)
  await owner.run(send, '', true)
  await owner.run(['board-send', '--to', target + ',' + requester, ...send.slice(3)], privateText, true)
  const list = () => bot.run(['board-inbox'])
  assert.deepEqual((await list()).messages, [{ messageId, seq: sent.seq, from: requester }])
  assert.deepEqual((await bot.run(['inbox'])).messages, [])
  await bot.run([...share.slice(0, -1), '--once'], '', true)
  await bot.run([...watch.slice(0, -1), requester, '--once'], '', true)
  await owner.run(['board-share', ...watch.slice(1), '--share', '--once'], '', true)
  await owner.run([...watch, '--once', '--intervalMs', '100'], '', true)
  await owner.run([...watch, '--intervalMs', '0'], '', true)
  await owner.run([...close.slice(0, -1), requester], '', true)
  assert.equal(existsSync(bot.dir), false)
  const published = await bot.run([...share, '--once'])
  assert.equal(published.id, target)
  assert.equal(published.taskId, 'x-' + messageId)
  assert.equal(published.direction, 'publish')
  assert.equal((await owner.run([...watch, '--once'])).transferred, 0)
  assert.equal((await list()).messages.length, 1)
  assert.equal((await owner.run(close)).closed, true)
  await bot.run([...share, '--once'], '', true)
})

test('a live pair of CLIs follows only the shared MCP task, resumes after Ctrl+C, and stops on explicit close',
  { timeout: 30000, skip: !existsSync(path('mcp/node_modules/@modelcontextprotocol/sdk')) && 'install mcp dependencies first' },
  async t => {
    const { owner, bot, watch, share, close, messageId } = await fixture(t)
    const publishing = bot.stream(share)
    const receiving = owner.stream(watch)
    const { taskId } = await publishing.next()
    assert.equal(taskId, 'x-' + messageId)
    assert.equal((await receiving.next()).direction, 'receive')
    const tool = await bot.mcp()
    await tool('create', { taskId: 'other', requestId: 'other', title: '不可共享' })
    await tool('create', { taskId, requestId: 'create', title: 'PRIVATE_TITLE' })
    await tool('update', { taskId, requestId: 'progress', expectedRevision: 1,
      state: 'running', percent: 60, summary: '正在核对' })
    let report
    do { report = await receiving.next() } while (report.revision < 2)
    assert.equal(report.state, 'running')
    await receiving.stop()
    await publishing.stop()
    await tool('update', { taskId, requestId: 'finish', expectedRevision: 2,
      state: 'done', summary: '已交付', result: 'PRIVATE_RESULT', percent: 100 })
    assert.equal((await bot.run([...share, '--once'])).transferred, 1)
    const last = await owner.run([...watch, '--once'])
    assert.equal(last.revision, 3)
    assert.equal(last.state, 'done')
    assert.equal((await owner.run([...watch, '--once'])).transferred, 0)
    const db = openBotBoard({ directory: owner.dir })
    try {
      const { tasks } = db.snapshot()
      assert.equal(tasks.length, 1)
      assert.equal(tasks[0].result, 'PRIVATE_RESULT')
    } finally { db.close() }
    assert.equal((await owner.run(close)).closed, true)
    await bot.run([...share, '--once'], '', true)
  })
