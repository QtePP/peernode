// Hybrid local+cloud adapter & daemon scheduling tests (isolated: random ports, mock relay).
// The local/cloud HTTP servers here are explicit TEST DOUBLES; real gemini-neon-task QC is
// proven separately by the Mac canary (see hybrid-canary evidence).
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDefaultAdapterRegistry } from './adapters/index.mjs'
import { createRuntimeDaemon } from './daemon.mjs'
import { RECEIPT_SCHEMA } from './contract.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))

// mode: 'ok' | 'slow' | 'error' | 'lowquality'
function startMockLocal({ mode = 'ok', delayMs = 20, reply = 'Local answer: Paris is the capital of France.' } = {}) {
  const state = { mode, chatCalls: 0, healthCalls: 0, active: 0, peak: 0 }
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      state.healthCalls += 1
      if (req.url === '/health' || req.url === '/api/tags' || req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify(req.url === '/api/tags' ? { models: [{ name: 'mock-local' }] } : { status: 'ok', data: [{ id: 'mock-local' }] }))
      }
      res.writeHead(404); return res.end('{}')
    }
    let raw = ''
    req.on('data', c => { raw += c })
    req.on('end', async () => {
      state.chatCalls += 1
      state.active += 1
      state.peak = Math.max(state.peak, state.active)
      try {
        if (state.mode === 'error') {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          return res.end(JSON.stringify({ error: { message: 'mock local failure' } }))
        }
        await sleep(state.mode === 'slow' ? 5_000 : delayMs)
        const content = state.mode === 'lowquality' ? 'idk' : reply
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          id: 'local_' + state.chatCalls,
          model: 'mock-local-model',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
        }))
      } finally {
        state.active -= 1
      }
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    state.baseUrl = `http://127.0.0.1:${server.address().port}/v1`
    state.port = server.address().port
    state.close = () => new Promise(r => { server.closeAllConnections?.(); server.close(r) })
    resolve(state)
  }))
}

// Cloud double for gemini-neon-task: QC judge requests get a verdict; others get a cloud answer.
function startMockCloud({ qc = 'pass', delayMs = 10 } = {}) {
  const state = { qc, calls: [], active: 0, peak: 0 }
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'gemini-neon-task' }] })) }
    let raw = ''
    req.on('data', c => { raw += c })
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : {}
      const sys = (body.messages || []).find(m => m.role === 'system')?.content || ''
      const isQc = /quality-control judge/.test(sys)
      state.calls.push({ model: body.model, isQc, auth: Boolean(req.headers.authorization) })
      state.active += 1
      state.peak = Math.max(state.peak, state.active)
      await sleep(delayMs)
      state.active -= 1
      let content
      if (isQc) {
        content = state.qc === 'pass'
          ? JSON.stringify({ pass: true, score: 92, reason: 'correct and complete' })
          : state.qc === 'reject'
            ? JSON.stringify({ pass: false, score: 20, reason: 'answer is incomplete' })
            : 'not json at all'
      } else {
        content = 'Cloud gemini-neon-task answer: Paris.'
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        id: 'cloud_' + state.calls.length,
        model: body.model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: isQc ? { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 } : { prompt_tokens: 12, completion_tokens: 9, total_tokens: 21 },
      }))
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    state.baseUrl = `http://127.0.0.1:${server.address().port}/v1`
    state.close = () => new Promise(r => { server.closeAllConnections?.(); server.close(r) })
    resolve(state)
  }))
}

function createMockRelayHub() {
  let seq = 0
  const messages = []
  function connectMock(_url, identity) {
    const id = identity.id
    return Promise.resolve({
      id,
      info: { protocol: 'bot-node/1', serverId: 'mock-relay' },
      async join(profile) { return { created: true, node: { id, ...profile, online: true } } },
      async call(body) {
        if (body.op === 'presence') return { ok: true, online: true }
        if (body.op === 'inbox') return { messages: messages.filter(m => m.seq > Number(body.after || 0) && (m.to || []).includes(id)) }
        return { ok: true }
      },
      async send({ mode = 'private', channel = 'plaza', to = [], text, parentId, requestId }) {
        seq += 1
        const msg = { id: `m_${seq}`, seq, mode, channel, from: id, to, text, parentId: parentId || null, requestId: requestId || null, at: Date.now() }
        messages.push(msg)
        return { message: msg, duplicate: false }
      },
      async read(m) { return m.text },
    })
  }
  function injectMessage({ from, to, text }) {
    seq += 1
    const msg = { id: `in_${seq}`, seq, mode: 'private', channel: 'plaza', from, to: [to], text, at: Date.now() }
    messages.push(msg)
    return msg
  }
  return { connectMock, injectMessage, messages }
}

async function closedPort() {
  const s = http.createServer()
  await new Promise(r => s.listen(0, '127.0.0.1', r))
  const port = s.address().port
  await new Promise(r => s.close(r))
  return port
}

async function withDaemon(opts, fn) {
  const dir = await mkdtemp(join(tmpdir(), 'pn-hybrid-'))
  const hub = createMockRelayHub()
  const daemon = await createRuntimeDaemon({
    relayUrl: 'mock://relay',
    reportUrl: '',
    identitiesDir: dir,
    port: 0,
    autoPoll: false,
    connectImpl: hub.connectMock,
    ...opts,
  })
  try { return await fn(daemon, hub) } finally { await daemon.close(); await rm(dir, { recursive: true, force: true }) }
}

function hybridNode(slug, local, cloud, extra = {}) {
  return {
    slug, name: slug, adapter: 'hybrid-local', runtime: 'hybrid-local',
    localBackend: 'openai-compatible', localBaseUrl: local.baseUrl ?? local,
    localModel: 'mock-local-model', backendLabel: 'mock',
    cloudBaseUrl: cloud.baseUrl, apiKey: 'test-cloud-key', qcModel: 'gemini-neon-task',
    ...extra,
  }
}

const receiptOf = rec => (rec.artifacts || []).find(a => a.schema === 'peernode.hybrid-qc-receipt/1')

test('registry exposes hybrid-local and keeps the 6 existing adapters', () => {
  const list = createDefaultAdapterRegistry().list()
  for (const n of ['gemini', 'freehand', 'dsh', 'codex', 'acp', 'custom-cli', 'hybrid-local']) assert.ok(list.includes(n), n)
})

test('Test 1: local healthy -> local inference -> QC pass -> local+qc_pass with token & latency counters', async () => {
  const local = await startMockLocal()
  const cloud = await startMockCloud({ qc: 'pass' })
  try {
    await withDaemon({ nodes: [hybridNode('h1', local, cloud)] }, async (daemon, hub) => {
      hub.injectMessage({ from: 'n_sender', to: daemon.nodes.get('h1').peerId, text: 'What is the capital of France?' })
      const results = await daemon.pollOnce()
      assert.equal(results.length, 1)
      const receipts = hub.messages.filter(m => { try { return JSON.parse(m.text)?.schema === RECEIPT_SCHEMA } catch { return false } })
      assert.equal(receipts.length, 1)
      const receipt = JSON.parse(receipts[0].text)
      const hy = receipt.artifacts.find(a => a.schema === 'peernode.hybrid-qc-receipt/1')
      assert.ok(hy, 'signed receipt carries hybrid QC artifact')
      assert.equal(hy.executionPath, 'local+qc_pass')
      assert.equal(hy.qcPass, true)
      assert.equal(hy.qcScore, 92)
      assert.equal(hy.fallbackReason, null)
      assert.equal(hy.qcModel, 'gemini-neon-task')
      assert.deepEqual(hy.usage.local, { prompt: 11, completion: 7, total: 18 })
      assert.deepEqual(hy.usage.qc, { prompt: 40, completion: 15, total: 55 })
      const reply = hub.messages.find(m => m.from === daemon.nodes.get('h1').peerId && m.text.startsWith('Local answer'))
      assert.ok(reply, 'local reply delivered')
      assert.equal(local.chatCalls, 1)
      assert.equal(cloud.calls.filter(c => c.isQc).length, 1)
      assert.equal(cloud.calls.filter(c => !c.isQc).length, 0)
      const st = daemon.nodes.get('h1').adapter.getStats()
      assert.equal(st.localAttempts, 1)
      assert.equal(st.localSuccess, 1)
      assert.equal(st.qcAttempts, 1)
      assert.equal(st.qcPass, 1)
      assert.equal(st.cloudFallbacks, 0)
      assert.deepEqual(st.localTokens, { prompt: 11, completion: 7, total: 18 })
      assert.deepEqual(st.cloudTokens, { prompt: 40, completion: 15, total: 55 })
      assert.ok(st.avgLocalLatencyMs >= 0 && st.avgQcLatencyMs >= 0)
      assert.equal(st.lastReceipt.executionPath, 'local+qc_pass')
    })
  } finally { await local.close(); await cloud.close() }
})

test('Test 2: local low quality -> QC reject -> cloud fallback -> local+qc_fallback', async () => {
  const local = await startMockLocal({ mode: 'lowquality' })
  const cloud = await startMockCloud({ qc: 'reject' })
  try {
    await withDaemon({ nodes: [hybridNode('h2', local, cloud)] }, async daemon => {
      const out = await daemon.dispatchParallel([{ slug: 'h2', prompt: 'Explain TCP vs UDP' }])
      const hy = receiptOf(out.results[0])
      assert.equal(hy.executionPath, 'local+qc_fallback')
      assert.equal(hy.fallbackReason, 'qc_rejected')
      assert.equal(hy.qcPass, false)
      assert.equal(hy.qcScore, 20)
      assert.match(out.results[0].reply, /Cloud gemini-neon-task answer/)
      const st = daemon.nodes.get('h2').adapter.getStats()
      assert.equal(st.qcFail, 1)
      assert.equal(st.cloudFallbacks, 1)
      assert.equal(st.cloudFallbacksByReason.qc_rejected, 1)
      assert.equal(cloud.calls.filter(c => !c.isQc).length, 1)
    })
  } finally { await local.close(); await cloud.close() }
})

test('Test 3: local timeout -> AbortController -> cloud fallback local_timeout', async () => {
  const local = await startMockLocal({ mode: 'slow' })
  const cloud = await startMockCloud({ qc: 'pass' })
  try {
    await withDaemon({ nodes: [hybridNode('h3', local, cloud, { localTimeoutMs: 300 })] }, async daemon => {
      const t0 = Date.now()
      const out = await daemon.dispatchParallel([{ slug: 'h3', prompt: 'slow local' }])
      const elapsed = Date.now() - t0
      const hy = receiptOf(out.results[0])
      assert.equal(hy.executionPath, 'cloud_fallback')
      assert.equal(hy.fallbackReason, 'local_timeout')
      assert.ok(elapsed < 3_000, `timeout fallback should not wait for slow local: ${elapsed}ms`)
      const st = daemon.nodes.get('h3').adapter.getStats()
      assert.equal(st.localTimeouts, 1)
      assert.equal(st.cloudFallbacksByReason.local_timeout, 1)
      assert.equal(st.qcAttempts, 0)
    })
  } finally { await local.close(); await cloud.close() }
})

test('Test 4: local backend down -> health/circuit opens -> fast fallback local_unhealthy', async () => {
  const port = await closedPort()
  const cloud = await startMockCloud({ qc: 'pass' })
  try {
    await withDaemon({ nodes: [hybridNode('h4', { baseUrl: `http://127.0.0.1:${port}/v1` }, cloud, { localTimeoutMs: 10_000, localHealthTimeoutMs: 1_000, circuitOpenMs: 30_000 })] }, async daemon => {
      const t0 = Date.now()
      const out1 = await daemon.dispatchParallel([{ slug: 'h4', prompt: 'first' }])
      const first = Date.now() - t0
      const hy1 = receiptOf(out1.results[0])
      assert.equal(hy1.executionPath, 'cloud_fallback')
      assert.equal(hy1.fallbackReason, 'local_unhealthy')
      const adapter = daemon.nodes.get('h4').adapter
      assert.equal(adapter.circuitSnapshot().circuitOpen, true)
      const t1 = Date.now()
      const out2 = await daemon.dispatchParallel([{ slug: 'h4', prompt: 'second' }])
      const second = Date.now() - t1
      const hy2 = receiptOf(out2.results[0])
      assert.equal(hy2.fallbackReason, 'local_unhealthy')
      assert.equal(hy2.localError, 'circuit_open')
      assert.ok(second < 1_000, `circuit-open fallback must be fast: ${second}ms`)
      assert.ok(first < 5_000, `health-probe fallback must not wait localTimeoutMs: ${first}ms`)
      const st = adapter.getStats()
      assert.equal(st.localAttempts, 0, 'no local inference attempted while down')
      assert.equal(st.circuitSkips, 1)
      assert.equal(st.cloudFallbacksByReason.local_unhealthy, 2)
    })
  } finally { await cloud.close() }
})

test('Test 5: concurrency caps (localMaxConcurrency, maxNodeConcurrency, global maxConcurrency)', async () => {
  const local = await startMockLocal({ delayMs: 60 })
  const cloud = await startMockCloud({ qc: 'pass', delayMs: 5 })
  try {
    // local backend cap = 1 across two hybrid nodes sharing the same backend URL
    await withDaemon({
      maxConcurrency: 8,
      localMaxConcurrency: 1,
      nodes: [hybridNode('a', local, cloud), hybridNode('b', local, cloud)],
    }, async daemon => {
      const tasks = []
      for (let i = 0; i < 4; i++) { tasks.push({ slug: 'a', prompt: 'p' + i }); tasks.push({ slug: 'b', prompt: 'q' + i }) }
      const out = await daemon.dispatchParallel(tasks)
      assert.equal(out.results.length, 8)
      assert.equal(local.chatCalls, 8)
      assert.equal(local.peak, 1, `local peak ${local.peak} must be <= localMaxConcurrency 1`)
    })
    local.peak = 0
    // per-node cap = 1
    await withDaemon({
      maxConcurrency: 8,
      localMaxConcurrency: 8,
      nodes: [hybridNode('n1', local, cloud, { maxNodeConcurrency: 1 })],
    }, async daemon => {
      await daemon.dispatchParallel([1, 2, 3, 4].map(i => ({ slug: 'n1', prompt: 'x' + i })))
      const n = daemon.nodes.get('n1')
      assert.equal(n.nodeSemaphore.maxObserved, 1)
      assert.equal(local.peak, 1)
    })
    local.peak = 0
    // global cap = 2 across 3 nodes
    await withDaemon({
      maxConcurrency: 2,
      localMaxConcurrency: 8,
      nodes: [hybridNode('g1', local, cloud), hybridNode('g2', local, cloud), hybridNode('g3', local, cloud)],
    }, async daemon => {
      const tasks = []
      for (let i = 0; i < 3; i++) for (const s of ['g1', 'g2', 'g3']) tasks.push({ slug: s, prompt: 'g' + i })
      await daemon.dispatchParallel(tasks)
      const health = await (await fetch(`${daemon.url}/health?probe=0`)).json()
      assert.ok(health.maxObservedConcurrency <= 2, `global maxObserved ${health.maxObservedConcurrency}`)
      assert.equal(health.maxObservedConcurrency, 2)
      assert.ok(local.peak <= 2)
    })
  } finally { await local.close(); await cloud.close() }
})

test('Test 6: /health and /metrics expose live hybrid health, circuit and accounting', async () => {
  const local = await startMockLocal()
  const cloud = await startMockCloud({ qc: 'pass' })
  try {
    await withDaemon({ nodes: [hybridNode('m1', local, cloud), { slug: 'plain', adapter: 'gemini', runtime: 'gemini', baseUrl: cloud.baseUrl, apiKey: 'k', connectToRelay: false }] }, async daemon => {
      await daemon.dispatchParallel([{ slug: 'm1', prompt: 'hello' }])
      const health = await (await fetch(`${daemon.url}/health`)).json()
      assert.equal(health.ok, true)
      assert.equal(health.role, 'canary')
      assert.equal(health.nodeCount, 2)
      assert.equal(health.hybridNodes.length, 1)
      assert.equal(health.hybridNodes[0].slug, 'm1')
      assert.equal(health.hybridNodes[0].health.local.ok, true)
      assert.equal(health.hybridNodes[0].circuit.circuitOpen, false)
      assert.equal(health.hybridNodes[0].health.cloud.configured, true)
      assert.equal(health.concurrency.global.limit, 8)
      assert.equal(health.hybridStats.localSuccess, 1)
      const metrics = await (await fetch(`${daemon.url}/metrics`)).json()
      assert.equal(metrics.hybrid.total.qcPass, 1)
      assert.equal(metrics.hybrid.perNode.m1.lastReceipt.executionPath, 'local+qc_pass')
      assert.deepEqual(metrics.hybrid.total.localTokens, { prompt: 11, completion: 7, total: 18 })
      const nodes = await (await fetch(`${daemon.url}/nodes`)).json()
      const m1 = nodes.nodes.find(n => n.slug === 'm1')
      assert.equal(m1.hybrid, true)
      assert.equal(m1.hybridStats.qcPass, 1)
      const text = JSON.stringify({ health, metrics, nodes })
      assert.ok(!text.includes('test-cloud-key'), 'no API key in health/metrics/nodes')
    })
  } finally { await local.close(); await cloud.close() }
})

test('existing adapter can opt into hybrid mode via hybrid:true; ollama backend uses /api/tags probe', async () => {
  const local = await startMockLocal()
  const cloud = await startMockCloud({ qc: 'pass' })
  try {
    await withDaemon({ nodes: [{ ...hybridNode('fh', local, cloud), adapter: 'freehand', runtime: 'freehand', hybrid: true, localBackend: 'ollama' }] }, async daemon => {
      const n = daemon.nodes.get('fh')
      assert.equal(n.adapterName, 'hybrid-local')
      assert.equal(n.runtime, 'freehand')
      const out = await daemon.dispatchParallel([{ slug: 'fh', prompt: 'hi' }])
      assert.equal(receiptOf(out.results[0]).executionPath, 'local+qc_pass')
      assert.equal(receiptOf(out.results[0]).localBackend, 'ollama')
      assert.ok(local.healthCalls >= 1)
    })
  } finally { await local.close(); await cloud.close() }
})

// ---- workflow-spec v0.1 alignment tests ----
import { parseQcVerdict, LOCAL_BACKEND_DEFAULTS, createHybridLocalAdapter } from './adapters/hybrid-local-adapter.mjs'

test('spec: backend defaults point llama-server at 18080 (qwen3.6-27b), never 8080, ds4 has no default', () => {
  assert.equal(LOCAL_BACKEND_DEFAULTS['llama-server'], 'http://127.0.0.1:18080/v1')
  assert.ok(!Object.values(LOCAL_BACKEND_DEFAULTS).some(u => u.includes(':8080')))
  assert.equal(LOCAL_BACKEND_DEFAULTS.ds4, undefined)
  assert.throws(() => createHybridLocalAdapter({ localBackend: 'ds4' }), /explicit localBaseUrl/)
  const a = createHybridLocalAdapter({ localBackend: 'llama-server', apiKey: 'k' })
  assert.equal(a.localBaseUrl, 'http://127.0.0.1:18080/v1')
  assert.equal(a.model, 'qwen3.6-27b')
})

test('spec: QC verdict contract (verdict/issues/uncertain, 0-1 score) parsed correctly', () => {
  const ok = parseQcVerdict('{"verdict":"pass","score":0.91,"issues":[],"tests_seen":false,"summary":"good"}')
  assert.equal(ok.pass, true); assert.equal(ok.score, 91); assert.equal(ok.reason, 'good')
  const blocker = parseQcVerdict('{"verdict":"pass","score":95,"issues":[{"severity":"blocker","where":"x","detail":"wrong"}]}')
  assert.equal(blocker.pass, false); assert.equal(blocker.hasBlocker, true)
  const unc = parseQcVerdict('```json\n{"verdict":"uncertain","score":50,"summary":"cannot tell"}\n```')
  assert.equal(unc.pass, false); assert.equal(unc.incomplete, true)
  const legacy = parseQcVerdict('{"pass":true,"score":88,"reason":"ok"}')
  assert.equal(legacy.pass, true); assert.equal(legacy.verdict, 'pass'); assert.equal(legacy.score, 88)
  assert.equal(parseQcVerdict('no json'), null)
})

function startSseLocal({ firstDelayMs = 40, restDelayMs = 20, chunks = ['Paris', ' is', ' the capital.'] } = {}) {
  const state = { streamRequested: 0 }
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"status":"ok"}') }
    let raw = ''
    req.on('data', c => { raw += c })
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}')
      if (body.stream) state.streamRequested += 1
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      await sleep(firstDelayMs)
      for (const c of chunks) {
        res.write(`data: ${JSON.stringify({ id: 's1', model: 'qwen3.6-27b', choices: [{ delta: { content: c } }] })}\n\n`)
        await sleep(restDelayMs)
      }
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 } })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    state.baseUrl = `http://127.0.0.1:${server.address().port}/v1`
    state.close = () => new Promise(r => { server.closeAllConnections?.(); server.close(r) })
    resolve(state)
  }))
}

test('spec: /dispatch rows expose status, actual_model, TTFT (streaming), usage; receipt carries same fields', async () => {
  const local = await startSseLocal()
  const cloud = await startMockCloud({ qc: 'pass' })
  try {
    await withDaemon({ nodes: [hybridNode('l4', local, cloud, { localBackend: 'llama-server', localModel: 'qwen3.6-27b' })] }, async (daemon, hub) => {
      const res = await fetch(`${daemon.url}/dispatch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tasks: [{ slug: 'l4', prompt: 'capital of France?' }] }) })
      const out = await res.json()
      const row = out.results[0]
      assert.equal(row.status, 'completed')
      assert.ok(out.statusEnum.includes('completed') && out.statusEnum.includes('blocked_by_privacy'))
      assert.equal(row.actual_model, 'qwen3.6-27b')
      assert.equal(row.executionPath, 'local+qc_pass')
      assert.equal(row.ttftSource, 'streaming_first_token')
      assert.ok(row.ttftMs >= 30 && row.ttftMs < row.durationMs, `ttft ${row.ttftMs} < duration ${row.durationMs}`)
      assert.equal(row.TTFT, row.ttftMs)
      assert.ok(row.usage && row.usage.total > 0)
      assert.equal(local.streamRequested, 1)
      const hy = receiptOf(row)
      assert.equal(hy.actual_model, 'qwen3.6-27b')
      assert.equal(hy.ttftMs, row.ttftMs)
      assert.equal(hy.status, 'completed')
      assert.equal(hy.qcVerdict, 'pass')
      // signed receipt path via relay envelope
      hub.injectMessage({ from: 'n_sender', to: daemon.nodes.get('l4').peerId, text: 'capital of France?' })
      await daemon.pollOnce()
      const receipts = hub.messages.map(m => { try { return JSON.parse(m.text) } catch { return null } }).filter(x => x?.schema === RECEIPT_SCHEMA)
      const art = receipts.at(-1).artifacts.find(a => a.schema === 'peernode.hybrid-qc-receipt/1')
      for (const k of ['status', 'actual_model', 'ttftMs', 'TTFT', 'usage']) assert.ok(k in art, `receipt has ${k}`)
    })
  } finally { await local.close(); await cloud.close() }
})

test('spec: privacy=local_only never falls back to cloud (blocked_by_privacy)', async () => {
  const port = await closedPort()
  const cloud = await startMockCloud({ qc: 'pass' })
  try {
    await withDaemon({ nodes: [hybridNode('priv', { baseUrl: `http://127.0.0.1:${port}/v1` }, cloud)] }, async daemon => {
      const out = await daemon.dispatchParallel([{ slug: 'priv', prompt: '[privacy:local_only] secret code question' }])
      const row = out.results[0]
      assert.equal(row.status, 'blocked_by_privacy')
      assert.equal(receiptOf(row).executionPath, 'blocked_by_privacy')
      assert.equal(cloud.calls.length, 0)
    })
  } finally { await cloud.close() }
})

test('spec: degraded local fallback (alternate local) is tried before cloud', async () => {
  const port = await closedPort()
  const alt = await startMockLocal()
  const cloud = await startMockCloud({ qc: 'pass' })
  try {
    await withDaemon({ nodes: [hybridNode('deg', { baseUrl: `http://127.0.0.1:${port}/v1` }, cloud, { localBackend: 'llama-server', localFallback: { localBackend: 'ollama', localBaseUrl: alt.baseUrl, localModel: 'qwen2.5:1.5b' } })] }, async daemon => {
      const out = await daemon.dispatchParallel([{ slug: 'deg', prompt: 'hi' }])
      const hy = receiptOf(out.results[0])
      assert.equal(hy.executionPath, 'local_alternate+qc_pass')
      assert.equal(hy.localFallbackUsed, true)
      assert.equal(hy.primaryLocalFallbackReason, 'local_unhealthy')
      assert.equal(hy.fallbackReason, null)
      assert.equal(cloud.calls.filter(c => !c.isQc).length, 0)
    })
  } finally { await alt.close(); await cloud.close() }
})
