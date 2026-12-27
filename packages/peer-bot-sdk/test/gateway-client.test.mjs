import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createPeerBot,
  createServerApiClient,
  defineBotAdapter,
} from '../src/index.mjs'

test('createServerApiClient calls 3892 report APIs and 3893 dispatch APIs with Bearer auth', async () => {
  const requests = []
  const mockFetch = async (url, init = {}) => {
    requests.push({
      url,
      method: init.method || 'GET',
      auth: init.headers?.Authorization || null,
      body: init.body ? JSON.parse(init.body) : null,
    })
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ ok: true, url })
      },
    }
  }

  const api = createServerApiClient({
    reportUrl: 'http://127.0.0.1:3892',
    dispatchUrl: 'http://127.0.0.1:3893',
    reportToken: 'tok-report',
    fetchImpl: mockFetch,
  })

  await api.registerNode({ slug: 'codex-1', runtime: 'codex', humanSlug: 'human-nika' })
  await api.reportTurn({ humanSlug: 'human-nika', botSlug: 'codex-1', userMessage: 'hi', botReply: 'ok', turnId: 't1' })
  await api.listDirectory({ kind: 'human' })
  await api.dispatch({ tasks: [{ slug: 'codex-1', prompt: 'run check' }] })

  assert.equal(requests.length, 4)
  assert.equal(requests[0].url, 'http://127.0.0.1:3892/v1/register')
  assert.equal(requests[0].auth, 'Bearer tok-report')
  assert.equal(requests[1].url, 'http://127.0.0.1:3892/v1/report-turn')
  assert.equal(requests[1].body.observerType, 'agent_observed')
  assert.equal(requests[2].url, 'http://127.0.0.1:3892/v1/directory?kind=human')
  assert.equal(requests[3].url, 'http://127.0.0.1:3893/dispatch')
  assert.equal(requests[3].body.tasks[0].slug, 'codex-1')
})

test('createPeerBot auto-registers and auto-reports completed turns when reportUrl is configured', async () => {
  const calls = []
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null })
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({ ok: true, receiptId: 'rcpt_server_1' })
      },
    }
  }

  const client = {
    id: 'n_bot_auto_000000000000000000000000000000001',
    async join(profile) { return { created: true, node: { id: this.id, ...profile } } },
    async call() { return { ok: true, nodes: [] } },
    async send(msg) { return { message: { id: 'm1', ...msg }, duplicate: false } },
  }

  const bot = createPeerBot({
    client,
    human: {
      schema: 'peernode.human-binding/1',
      peerId: 'n_NY863TiluY5V7XXO-TyJwENIc500zK9YBVLMckIJ2Uw',
      name: '测试用户',
      kind: 'human',
      runtime: 'earth',
      origin: 'earth',
      boundAt: new Date().toISOString(),
    },
    humanSlug: 'human-nika',
    reportUrl: 'http://127.0.0.1:3892',
    reportToken: 'secret',
    fetchImpl: mockFetch,
    profile: { slug: 'dsh-feiyu', name: 'feiyu', runtime: 'dsh', office: '执行官' },
    adapter: defineBotAdapter({
      name: 'dsh',
      runtime: 'dsh',
      async runTurn(_session, env) {
        return { reply: `ack:${env.text}` }
      },
    }),
  })

  const res = await bot.handleEnvelope({
    id: 'env-100',
    mode: 'private',
    from: 'n_NY863TiluY5V7XXO-TyJwENIc500zK9YBVLMckIJ2Uw',
    text: '同步上报测试',
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'http://127.0.0.1:3892/v1/register')
  assert.equal(calls[1].url, 'http://127.0.0.1:3892/v1/report-turn')
  assert.equal(calls[1].body.turnId, 'turn-dsh-feiyu-env-100')
  assert.equal(calls[1].body.observerType, 'agent_observed')
  assert.equal(res.turnReport.receiptId, 'rcpt_server_1')
})
