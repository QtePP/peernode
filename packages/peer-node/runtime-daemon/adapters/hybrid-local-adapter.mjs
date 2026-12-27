// Hybrid local+cloud RuntimeAdapter for PeerNode runtime-daemon.
//
// Execution policy (per turn):
//   1. Local inference first (llama-server / ollama / ds4 / generic OpenAI-compatible),
//      bounded by localTimeoutMs via AbortController and a per-backend concurrency semaphore.
//   2. If the local backend is unhealthy (health probe failed / circuit breaker open),
//      errors, or times out -> fall back to cloud gemini-neon-task and record fallbackReason
//      (local_unhealthy | local_timeout | local_error).
//   3. If local inference succeeds and qcEnabled -> gemini-neon-task acts as QC judge and
//      returns a structured verdict { pass, score, reason, revisedReply? }.
//        - pass && score >= qcMinScore  -> deliver local reply   (executionPath local+qc_pass)
//        - otherwise                    -> revisedReply or cloud  (executionPath local+qc_fallback,
//                                          fallbackReason qc_rejected)
//
// Secrets: the cloud API key is only read from options/env and sent as a Bearer header.
// It is never logged, never placed in receipts, health or metrics.
import {
  DEFAULT_GEMINI_MODEL,
  appendSessionExchange,
  extractAssistantContent,
  getSessionMessages,
  resolveGeminiGatewayConfig,
} from '../contract.mjs'

export const LOCAL_BACKEND_DEFAULTS = Object.freeze({
  // Mac pilot endpoint (workflow-spec v0.1 §0): llama-server serving Qwen3.6-27B, alias qwen3.6-27b.
  'llama-server': 'http://127.0.0.1:18080/v1',
  ollama: 'http://127.0.0.1:11434/v1',
  // ds4 / generic endpoints have no verified default port on the Mac: localBaseUrl is required.
})

export const HYBRID_RECEIPT_SCHEMA = 'peernode.hybrid-qc-receipt/1'

const num = (v, d) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? d : Number(v))
const bool = (v, d) => (v === undefined || v === null ? d : !(v === false || v === 'false' || v === 0 || v === '0'))

export function createSemaphore(limit, { maxQueue = Infinity } = {}) {
  const cap = Math.max(1, Number(limit) || 1)
  let active = 0
  let maxObserved = 0
  let rejected = 0
  const queue = []
  return {
    get limit() { return cap },
    get active() { return active },
    get queued() { return queue.length },
    get maxObserved() { return maxObserved },
    get rejected() { return rejected },
    async acquire() {
      if (active >= cap) {
        if (queue.length >= maxQueue) {
          rejected += 1
          const err = new Error(`concurrency queue full (limit ${cap}, maxQueue ${maxQueue})`)
          err.code = 'QUEUE_FULL'
          throw err
        }
        await new Promise(resolve => queue.push(resolve))
      }
      active += 1
      if (active > maxObserved) maxObserved = active
    },
    release() {
      active = Math.max(0, active - 1)
      const next = queue.shift()
      if (next) next()
    },
    async run(fn) {
      await this.acquire()
      try { return await fn() } finally { this.release() }
    },
  }
}

// Shared per-backend semaphores so several hybrid nodes pointing at the same local
// server (same GPU/MPS) share one concurrency budget.
const sharedBackendLimiters = new Map()
export function getSharedBackendLimiter(key, limit) {
  const k = String(key)
  if (!sharedBackendLimiters.has(k)) sharedBackendLimiters.set(k, createSemaphore(limit))
  return sharedBackendLimiters.get(k)
}

function emptyTokens() { return { prompt: 0, completion: 0, total: 0 } }
function addUsage(acc, usage) {
  if (!usage || typeof usage !== 'object') return
  const p = Number(usage.prompt_tokens ?? usage.prompt ?? usage.input_tokens ?? 0) || 0
  const c = Number(usage.completion_tokens ?? usage.completion ?? usage.output_tokens ?? 0) || 0
  const t = Number(usage.total_tokens ?? usage.total ?? (p + c)) || 0
  acc.prompt += p
  acc.completion += c
  acc.total += t
}
function normUsage(usage) {
  const t = emptyTokens()
  addUsage(t, usage)
  return usage ? t : null
}

function originOf(baseUrl) {
  try { return new URL(baseUrl).origin } catch { return String(baseUrl).replace(/\/v1\/?$/, '') }
}

async function fetchJson(fetchImpl, url, { method = 'GET', headers = {}, body, timeoutMs = 2000 } = {}) {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
  const started = Date.now()
  try {
    const res = await fetchImpl(url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    })
    const raw = await res.text()
    let data = null
    try { data = raw ? JSON.parse(raw) : null } catch {}
    return { ok: res.ok, status: res.status, data, raw, latencyMs: Date.now() - started }
  } catch (err) {
    const e = new Error(timedOut ? `timeout after ${timeoutMs}ms` : (err?.cause?.code || err?.code || err?.message || 'fetch failed'))
    e.timedOut = timedOut
    e.latencyMs = Date.now() - started
    throw e
  } finally {
    clearTimeout(timer)
  }
}

// QC verdict parser. Accepts the workflow-spec v0.1 §3.2 contract
//   { verdict: pass|fail|uncertain, score, issues:[{severity,where,detail}], tests_seen, summary }
// and the legacy boolean form { pass, score, reason, revisedReply? }.
// score may be 0..1 (spec) or 0..100; it is normalised to 0..100 in `score`.
export function parseQcVerdict(text) {
  const s = String(text || '').trim()
  const candidates = [s]
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)
  if (fence) candidates.push(fence[1])
  const first = s.indexOf('{')
  const last = s.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(s.slice(first, last + 1))
  for (const c of candidates) {
    try {
      const j = JSON.parse(c)
      if (j && typeof j === 'object' && ('verdict' in j || 'pass' in j || 'score' in j)) {
        let score = Number(j.score)
        const issues = Array.isArray(j.issues) ? j.issues.filter(i => i && typeof i === 'object').map(i => ({
          severity: String(i.severity || '').toLowerCase(), where: String(i.where ?? '').slice(0, 200), detail: String(i.detail ?? '').slice(0, 300),
        })) : []
        const hasBlocker = issues.some(i => i.severity === 'blocker')
        let verdict
        if ('verdict' in j) {
          verdict = String(j.verdict || '').toLowerCase()
          if (!['pass', 'fail', 'uncertain'].includes(verdict)) verdict = 'uncertain'
        } else {
          verdict = (j.pass === true || j.pass === 'true') ? 'pass' : 'fail'
        }
        if (hasBlocker && verdict === 'pass') verdict = 'fail'
        const pass = verdict === 'pass'
        if (!Number.isFinite(score)) score = pass ? 100 : 0
        const scoreScale = score > 0 && score <= 1 ? '0-1' : '0-100'
        const score100 = scoreScale === '0-1' ? score * 100 : score
        return {
          verdict,
          pass,
          incomplete: verdict === 'uncertain',
          score: Math.round(score100 * 100) / 100,
          scoreRaw: Number.isFinite(Number(j.score)) ? Number(j.score) : null,
          scoreScale,
          issues,
          hasBlocker,
          testsSeen: typeof j.tests_seen === 'boolean' ? j.tests_seen : null,
          reason: String(j.summary ?? j.reason ?? '').slice(0, 500),
          ...(typeof j.revisedReply === 'string' && j.revisedReply.trim() ? { revisedReply: j.revisedReply.trim() } : {}),
        }
      }
    } catch {}
  }
  return null
}

export function createHybridLocalAdapter(options = {}) {
  const backend = String(options.localBackend || options.backend || 'llama-server').toLowerCase()
  const resolvedLocalBaseUrl = options.localBaseUrl || LOCAL_BACKEND_DEFAULTS[backend]
  if (!resolvedLocalBaseUrl) throw new Error(`hybrid-local backend "${backend}" requires an explicit localBaseUrl (no verified default endpoint)`)
  const localBaseUrl = String(resolvedLocalBaseUrl).replace(/\/+$/, '')
  const localModel = String(options.localModel || (backend === 'ollama' ? 'qwen2.5:1.5b' : backend === 'llama-server' ? 'qwen3.6-27b' : options.model || 'local-model'))
  const localApiKey = String(options.localApiKey || '')
  const localTimeoutMs = Math.max(1, num(options.localTimeoutMs, 15_000))
  const localHealthTimeoutMs = Math.max(1, num(options.localHealthTimeoutMs, 2_000))
  const localMaxTokens = num(options.localMaxTokens ?? options.maxTokens, 512)
  const healthTtlMs = Math.max(0, num(options.healthTtlMs, 5_000))
  const circuitFailureThreshold = Math.max(1, num(options.circuitFailureThreshold, 1))
  const circuitOpenMs = Math.max(0, num(options.circuitOpenMs, 30_000))
  const qcEnabled = bool(options.qcEnabled, true)
  const qcMinScore = num(options.qcMinScore, 70)
  const qcTimeoutMs = Math.max(1, num(options.qcTimeoutMs, 15_000))
  const fallbackOnQcFail = bool(options.fallbackOnQcFail, true)
  const cloudTimeoutMs = Math.max(1, num(options.cloudTimeoutMs, 60_000))
  const cloudProbe = bool(options.cloudProbe, false)
  const streamForTtft = bool(options.streamForTtft, true)
  const privacyDefault = options.privacy === 'local_only' ? 'local_only' : 'normal'
  // Optional degraded local fallback (e.g. Ollama qwen2.5:1.5b) tried before any cloud fallback.
  const localFallback = options.localFallback && options.localFallback.localBaseUrl ? {
    localBackend: String(options.localFallback.localBackend || 'ollama'),
    localBaseUrl: String(options.localFallback.localBaseUrl).replace(/\/+$/, ''),
    localModel: String(options.localFallback.localModel || 'qwen2.5:1.5b'),
    timeoutMs: Math.max(1, num(options.localFallback.timeoutMs, localTimeoutMs)),
  } : null
  const cloud = resolveGeminiGatewayConfig({
    baseUrl: options.cloudBaseUrl || options.baseUrl,
    apiKey: options.apiKey,
    model: options.qcModel || options.cloudModel,
  }, options.env || process.env)
  const qcModel = String(options.qcModel || cloud.model || DEFAULT_GEMINI_MODEL)
  const cloudModel = String(options.cloudModel || cloud.model || DEFAULT_GEMINI_MODEL)
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const systemPrompt = options.systemPrompt || 'You are a PeerNode runtime agent node. Answer helpfully, accurately and concisely.'
  const localMaxConcurrency = Math.max(1, num(options.localMaxConcurrency, 2))
  const limiter = options.localLimiter || getSharedBackendLimiter(`${backend}|${localBaseUrl}`, localMaxConcurrency)
  const label = options.backendLabel || null // e.g. 'mock' for explicitly labelled test servers

  const stats = {
    localAttempts: 0, localSuccess: 0, localTimeouts: 0, localErrors: 0,
    localHealthFailures: 0, circuitSkips: 0,
    qcAttempts: 0, qcPass: 0, qcFail: 0, qcErrors: 0,
    cloudFallbacks: 0,
    localFallbackAttempts: 0, localFallbackSuccess: 0,
    privacyBlocked: 0,
    qcIncomplete: 0,
    cloudFallbacksByReason: { local_unhealthy: 0, local_timeout: 0, local_error: 0, qc_rejected: 0, qc_error: 0 },
    localTokens: emptyTokens(), cloudTokens: emptyTokens(),
    localLatencyTotalMs: 0, localLatencyCount: 0,
    qcLatencyTotalMs: 0, qcLatencyCount: 0,
    turns: 0,
    lastReceipt: null,
  }
  const circuit = { healthy: null, lastCheckedAt: null, consecutiveFailures: 0, circuitOpenUntil: null, lastError: null, lastProbe: null }

  function circuitOpen(now = Date.now()) {
    return circuit.circuitOpenUntil !== null && now < circuit.circuitOpenUntil
  }
  function markLocalFailure(reason) {
    circuit.consecutiveFailures += 1
    circuit.healthy = false
    circuit.lastError = reason
    if (circuit.consecutiveFailures >= circuitFailureThreshold) circuit.circuitOpenUntil = Date.now() + circuitOpenMs
  }
  function markLocalHealthy(probe) {
    circuit.healthy = true
    circuit.consecutiveFailures = 0
    circuit.circuitOpenUntil = null
    circuit.lastError = null
    circuit.lastProbe = probe
  }

  async function probeLocal() {
    const origin = originOf(localBaseUrl)
    const paths = backend === 'ollama'
      ? [`${origin}/api/tags`, `${localBaseUrl}/models`]
      : [`${origin}/health`, `${localBaseUrl}/models`]
    const attempts = []
    for (const url of paths) {
      try {
        const r = await fetchJson(fetchImpl, url, { timeoutMs: localHealthTimeoutMs })
        attempts.push({ url, status: r.status, latencyMs: r.latencyMs })
        if (r.ok) {
          const models = Array.isArray(r.data?.models) ? r.data.models.map(m => m.name || m.id || m.model).filter(Boolean)
            : Array.isArray(r.data?.data) ? r.data.data.map(m => m.id).filter(Boolean) : undefined
          return { ok: true, url, status: r.status, latencyMs: r.latencyMs, ...(models ? { models: models.slice(0, 20) } : {}), attempts }
        }
      } catch (err) {
        attempts.push({ url, error: err.message, latencyMs: err.latencyMs })
      }
    }
    return { ok: false, attempts }
  }

  async function probeCloud() {
    const configured = Boolean(cloud.apiKey)
    if (!cloudProbe || !configured) return { configured, baseUrl: cloud.baseUrl, model: cloudModel, probed: false }
    try {
      const r = await fetchJson(fetchImpl, `${cloud.baseUrl}/models`, {
        timeoutMs: localHealthTimeoutMs,
        headers: { Authorization: `Bearer ${cloud.apiKey}` },
      })
      return { configured, baseUrl: cloud.baseUrl, model: cloudModel, probed: true, ok: r.ok, status: r.status, latencyMs: r.latencyMs }
    } catch (err) {
      return { configured, baseUrl: cloud.baseUrl, model: cloudModel, probed: true, ok: false, error: err.message }
    }
  }

  async function healthCheck({ force = false } = {}) {
    const now = Date.now()
    let local
    if (circuitOpen(now)) {
      local = { ok: false, skipped: 'circuit_open' }
    } else if (!force && circuit.lastCheckedAt !== null && now - circuit.lastCheckedAt < healthTtlMs && circuit.healthy !== null) {
      local = { ok: circuit.healthy, cached: true }
    } else {
      local = await probeLocal()
      circuit.lastCheckedAt = Date.now()
      if (local.ok) markLocalHealthy(local.url)
      else {
        stats.localHealthFailures += 1
        markLocalFailure('health_probe_failed')
      }
    }
    const cloudHealth = await probeCloud()
    return {
      ok: Boolean(local.ok) || cloudHealth.configured,
      adapter: 'hybrid-local',
      localBackend: backend,
      ...(label ? { backendLabel: label } : {}),
      localBaseUrl,
      localModel,
      local: { ...local, healthy: circuit.healthy },
      cloud: cloudHealth,
      circuit: circuitSnapshot(),
      checkedAt: Date.now(),
    }
  }

  function circuitSnapshot() {
    return {
      healthy: circuit.healthy,
      lastCheckedAt: circuit.lastCheckedAt,
      consecutiveFailures: circuit.consecutiveFailures,
      circuitOpenUntil: circuit.circuitOpenUntil,
      circuitOpen: circuitOpen(),
      lastError: circuit.lastError,
      failureThreshold: circuitFailureThreshold,
      openMs: circuitOpenMs,
    }
  }

  // Chat call with optional SSE streaming so TTFT (time to first output token) can be measured.
  async function chat(baseUrl, { apiKey, model, messages, timeoutMs, maxTokens, temperature, responseFormat, stream = false }) {
    const headers = { 'Content-Type': 'application/json' }
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
    const started = Date.now()
    const wrapErr = (err) => {
      const e = new Error(timedOut ? `timeout after ${timeoutMs}ms` : (err?.cause?.code || err?.code || err?.message || 'fetch failed'))
      e.timedOut = timedOut
      e.latencyMs = Date.now() - started
      return e
    }
    try {
      let res
      try {
        res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
            ...(typeof temperature === 'number' ? { temperature } : {}),
            ...(responseFormat ? { response_format: responseFormat } : {}),
          }),
          signal: controller.signal,
        })
      } catch (err) { throw wrapErr(err) }
      const ctype = String(res.headers?.get?.('content-type') || '')
      if (stream && res.ok && ctype.includes('text/event-stream') && res.body) {
        let ttftMs = null
        let content = ''
        let reasoning = ''
        let usage = null
        let respModel = null
        let id = null
        let buf = ''
        const decoder = new TextDecoder()
        const handleLine = (line) => {
          const t = line.trim()
          if (!t.startsWith('data:')) return
          const payload = t.slice(5).trim()
          if (!payload || payload === '[DONE]') return
          let j
          try { j = JSON.parse(payload) } catch { return }
          if (j.model) respModel = j.model
          if (j.id) id = j.id
          if (j.usage) usage = j.usage
          const delta = j.choices?.[0]?.delta || {}
          const piece = typeof delta.content === 'string' ? delta.content : ''
          const rpiece = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : ''
          if ((piece || rpiece) && ttftMs === null) ttftMs = Date.now() - started
          content += piece
          reasoning += rpiece
        }
        try {
          for await (const chunk of res.body) {
            buf += decoder.decode(chunk, { stream: true })
            let idx
            while ((idx = buf.indexOf('\n')) >= 0) {
              handleLine(buf.slice(0, idx))
              buf = buf.slice(idx + 1)
            }
          }
          buf += decoder.decode()
          if (buf) handleLine(buf)
        } catch (err) { throw wrapErr(err) }
        const text = content.trim() || reasoning.trim()
        return {
          content: text, model: respModel || model, usage, latencyMs: Date.now() - started, id,
          ttftMs, ttftSource: ttftMs === null ? 'unavailable' : 'streaming_first_token',
        }
      }
      let raw
      try { raw = await res.text() } catch (err) { throw wrapErr(err) }
      let data = null
      try { data = raw ? JSON.parse(raw) : null } catch {}
      if (!res.ok) {
        const msg = data?.error?.message || data?.message || String(raw || '').slice(0, 200) || `HTTP ${res.status}`
        const e = new Error(`HTTP ${res.status}: ${msg}`)
        e.latencyMs = Date.now() - started
        throw e
      }
      const msgObj = data?.choices?.[0]?.message || {}
      const content = extractAssistantContent(msgObj.content) || extractAssistantContent(msgObj.reasoning_content)
      const latencyMs = Date.now() - started
      return {
        content, model: data?.model || model, usage: data?.usage || null, latencyMs, id: data?.id || null,
        // Non-streaming: first token time cannot be observed; full completion latency is an upper bound.
        ttftMs: latencyMs, ttftSource: 'non_streaming_upper_bound',
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async function callLocal(messages) {
    await limiter.acquire()
    const started = Date.now()
    stats.localAttempts += 1
    try {
      const r = await chat(localBaseUrl, {
        apiKey: localApiKey,
        model: localModel,
        messages,
        timeoutMs: localTimeoutMs,
        maxTokens: localMaxTokens,
        temperature: options.localTemperature,
        stream: streamForTtft,
      })
      if (!r.content) throw new Error('local backend returned empty assistant content')
      stats.localSuccess += 1
      addUsage(stats.localTokens, r.usage)
      markLocalHealthy(circuit.lastProbe)
      return r
    } catch (err) {
      if (err.timedOut) stats.localTimeouts += 1
      else stats.localErrors += 1
      markLocalFailure(err.timedOut ? 'local_timeout' : 'local_error')
      err.fallbackReason = err.timedOut ? 'local_timeout' : 'local_error'
      throw err
    } finally {
      stats.localLatencyTotalMs += Date.now() - started
      stats.localLatencyCount += 1
      limiter.release()
    }
  }

  async function callCloud(messages, { model = cloudModel, timeoutMs = cloudTimeoutMs, maxTokens = 1024, responseFormat } = {}) {
    if (!cloud.apiKey) throw new Error('cloud gemini-neon-task requires GEMINI_NEON_GATEWAY_API_KEY (or apiKey option)')
    const r = await chat(cloud.baseUrl, { apiKey: cloud.apiKey, model, messages, timeoutMs, maxTokens, responseFormat, stream: streamForTtft })
    addUsage(stats.cloudTokens, r.usage)
    return r
  }

  async function runQc(userText, localReply) {
    stats.qcAttempts += 1
    const started = Date.now()
    try {
      const r = await callCloud([
        {
          role: 'system',
          content: 'You are a strict quality-control judge. Evaluate whether the candidate answer correctly, completely and safely answers the user request. Respond with ONLY a JSON object: {"verdict": "pass" | "fail" | "uncertain", "score": number 0-100, "issues": [{"severity": "blocker" | "major" | "minor", "where": string, "detail": string}], "tests_seen": boolean, "summary": string, "revisedReply": string (optional, a corrected answer)}. Use verdict "uncertain" if you cannot judge.',
        },
        { role: 'user', content: `USER REQUEST:\n${userText}\n\nCANDIDATE ANSWER:\n${localReply}` },
      ], { model: qcModel, timeoutMs: qcTimeoutMs, maxTokens: 800, temperature: 0 })
      const verdict = parseQcVerdict(r.content)
      if (!verdict) {
        stats.qcErrors += 1
        stats.qcIncomplete += 1
        return { error: 'qc_unparseable_verdict', raw: String(r.content || '').slice(0, 200), usage: r.usage, latencyMs: Date.now() - started, model: r.model }
      }
      // spec §3.2: verdict == pass AND no blocker; uncertain is incomplete and never a pass.
      const passed = verdict.pass === true && !verdict.incomplete && !verdict.hasBlocker && verdict.score >= qcMinScore
      if (verdict.incomplete) { stats.qcIncomplete += 1; stats.qcFail += 1 }
      else if (passed) stats.qcPass += 1
      else stats.qcFail += 1
      return { verdict, passed, usage: r.usage, latencyMs: Date.now() - started, model: r.model }
    } catch (err) {
      stats.qcErrors += 1
      stats.qcIncomplete += 1
      return { error: err.timedOut ? 'qc_timeout' : `qc_error: ${err.message}`.slice(0, 300), latencyMs: Date.now() - started, model: qcModel }
    } finally {
      stats.qcLatencyTotalMs += Date.now() - started
      stats.qcLatencyCount += 1
    }
  }

  function recordFallback(reason) {
    stats.cloudFallbacks += 1
    stats.cloudFallbacksByReason[reason] = (stats.cloudFallbacksByReason[reason] || 0) + 1
  }

  async function executeTurn({ prompt, session, envelope }) {
    const userText = String(prompt || '').trim()
    const privacy = envelope?.privacy === 'local_only' || /^\s*\[privacy:local_only\]/.test(userText) ? 'local_only' : privacyDefault
    if (!userText) throw new Error('HybridLocalAdapter requires a non-empty prompt')
    const turnStart = Date.now()
    stats.turns += 1
    const history = getSessionMessages(session, options.maxHistoryMessages || 20)
    const messages = [
      { role: 'system', content: systemPrompt },
      ...history,
      { role: 'user', content: userText },
    ]

    let fallbackReason = null
    let localError = null
    let localResult = null
    let localLatencyMs = null
    const healthStarted = Date.now()

    if (circuitOpen()) {
      stats.circuitSkips += 1
      fallbackReason = 'local_unhealthy'
      localError = 'circuit_open'
    } else {
      const stale = circuit.lastCheckedAt === null || Date.now() - circuit.lastCheckedAt >= healthTtlMs || circuit.healthy === false
      if (stale) {
        const probe = await probeLocal()
        circuit.lastCheckedAt = Date.now()
        if (probe.ok) markLocalHealthy(probe.url)
        else {
          stats.localHealthFailures += 1
          markLocalFailure('health_probe_failed')
          fallbackReason = 'local_unhealthy'
          localError = 'health_probe_failed'
        }
      }
    }
    const healthLatencyMs = Date.now() - healthStarted

    if (!fallbackReason) {
      const t0 = Date.now()
      try {
        localResult = await callLocal(messages)
      } catch (err) {
        fallbackReason = err.fallbackReason || 'local_error'
        localError = String(err.message || err).slice(0, 300)
      }
      localLatencyMs = Date.now() - t0
    }

    let reply = null
    let executionPath = null
    let model = null
    let qc = null
    let cloudResult = null
    let delivered = null // result object that produced the delivered reply
    let actualBackend = null
    let alternate = null

    // Optional degraded local backend (e.g. Ollama) before any cloud fallback.
    if (!localResult && fallbackReason && localFallback) {
      stats.localFallbackAttempts += 1
      const t0 = Date.now()
      try {
        const probe = await fetchJson(fetchImpl, `${originOf(localFallback.localBaseUrl)}${localFallback.localBackend === 'ollama' ? '/api/tags' : '/health'}`, { timeoutMs: localHealthTimeoutMs })
        if (!probe.ok) throw new Error(`alternate local health HTTP ${probe.status}`)
        const r = await chat(localFallback.localBaseUrl, { model: localFallback.localModel, messages, timeoutMs: localFallback.timeoutMs, maxTokens: localMaxTokens, stream: streamForTtft })
        if (!r.content) throw new Error('alternate local backend returned empty content')
        alternate = { ...r, latencyMs: Date.now() - t0, primaryFallbackReason: fallbackReason }
        stats.localFallbackSuccess += 1
        addUsage(stats.localTokens, r.usage)
      } catch (err) {
        alternate = null
        localError = `${localError || ''}; alternate ${localFallback.localBackend} failed: ${err.message}`.slice(0, 300)
      }
    }
    const effectiveLocal = localResult || alternate

    if (effectiveLocal && !qcEnabled) {
      reply = effectiveLocal.content
      model = effectiveLocal.model
      delivered = effectiveLocal
      executionPath = alternate ? 'local_alternate_only' : 'local_only'
    } else if (effectiveLocal) {
      qc = await runQc(userText, effectiveLocal.content)
      if (qc.passed) {
        reply = effectiveLocal.content
        model = effectiveLocal.model
        delivered = effectiveLocal
        executionPath = alternate ? 'local_alternate+qc_pass' : 'local+qc_pass'
      } else {
        const reason = qc.error ? (qc.verdict?.incomplete ? 'qc_incomplete' : 'qc_error') : (qc.verdict?.incomplete ? 'qc_incomplete' : 'qc_rejected')
        if (!fallbackOnQcFail && !qc.error && !qc.verdict?.incomplete) {
          reply = effectiveLocal.content
          model = effectiveLocal.model
          delivered = effectiveLocal
          executionPath = 'local+qc_fail_delivered'
        } else if (qc.verdict?.revisedReply) {
          reply = qc.verdict.revisedReply
          model = qc.model
          executionPath = 'local+qc_fallback'
          fallbackReason = reason
          actualBackend = 'gemini-neon-gateway'
          recordFallback(reason)
        } else {
          fallbackReason = reason
        }
      }
    }
    if (effectiveLocal && delivered) actualBackend = alternate ? localFallback.localBackend : backend

    let turnStatus = 'completed'
    if (reply === null && privacy === 'local_only') {
      // spec R7: privacy == local_only never escalates to cloud.
      stats.privacyBlocked += 1
      reply = '[blocked_by_privacy] 本地后端不可用或质检未通过；privacy=local_only 任务不上云，转人工处理。'
      model = null
      executionPath = 'blocked_by_privacy'
      turnStatus = 'blocked_by_privacy'
      actualBackend = null
    }
    if (reply === null) {
      // Cloud fallback: local failed/unhealthy, or QC rejected without revisedReply.
      recordFallback(fallbackReason)
      const t0 = Date.now()
      cloudResult = await callCloud(messages)
      cloudResult.latencyMs = Date.now() - t0
      if (!cloudResult.content) throw new Error('cloud gemini-neon-task returned empty assistant content')
      reply = cloudResult.content
      model = cloudResult.model
      delivered = cloudResult
      actualBackend = 'gemini-neon-gateway'
      executionPath = effectiveLocal ? 'local+qc_fallback' : 'cloud_fallback'
    }
    if (executionPath === 'local+qc_fallback' && !cloudResult && !actualBackend) actualBackend = 'gemini-neon-gateway'

    appendSessionExchange(session, userText, reply)
    const latencyMs = Date.now() - turnStart
    const localSide = effectiveLocal || null
    const ttftMs = delivered?.ttftMs ?? null
    const usageAll = {
      local: normUsage(localResult?.usage),
      ...(alternate ? { localAlternate: normUsage(alternate.usage) } : {}),
      qc: normUsage(qc?.usage),
      cloud: normUsage(cloudResult?.usage),
    }
    const totalUsage = emptyTokens()
    for (const u of [localResult?.usage, alternate?.usage, qc?.usage, cloudResult?.usage]) addUsage(totalUsage, u)
    const receipt = {
      schema: HYBRID_RECEIPT_SCHEMA,
      status: turnStatus,
      executionPath,
      actual_model: model,
      actualModel: model,
      actualBackend,
      executorMachine: actualBackend === 'gemini-neon-gateway' ? 'cloud:gemini-neon-gateway' : (actualBackend ? 'mac-local' : null),
      privacy,
      ttftMs,
      TTFT: ttftMs,
      ttftSource: delivered?.ttftSource ?? null,
      localTtftMs: localSide?.ttftMs ?? null,
      localBackend: backend,
      ...(label ? { backendLabel: label } : {}),
      localBaseUrl,
      localModel,
      qcModel,
      cloudModel,
      qcEnabled,
      qcScore: qc?.verdict?.score ?? null,
      qcVerdict: qc?.verdict?.verdict ?? (qc?.error ? 'incomplete' : null),
      qcIssues: qc?.verdict?.issues ?? [],
      qcTestsSeen: qc?.verdict?.testsSeen ?? null,
      qcPass: qc ? Boolean(qc.passed) : null,
      localFallbackUsed: Boolean(alternate),
      localFallbackBackend: alternate ? localFallback.localBackend : null,
      localFallbackModel: alternate ? localFallback.localModel : null,
      qcReason: qc?.verdict?.reason ?? qc?.error ?? null,
      qcRevisedUsed: Boolean(qc?.verdict?.revisedReply && executionPath === 'local+qc_fallback' && !cloudResult),
      fallbackReason: ['local+qc_pass', 'local_only', 'local_alternate+qc_pass', 'local_alternate_only'].includes(executionPath) ? null : fallbackReason,
      primaryLocalFallbackReason: alternate ? alternate.primaryFallbackReason : null,
      localError,
      latencyMs,
      localLatencyMs,
      healthLatencyMs,
      qcLatencyMs: qc?.latencyMs ?? null,
      cloudLatencyMs: cloudResult?.latencyMs ?? null,
      usage: usageAll,
      usageTotal: totalUsage,
      at: new Date().toISOString(),
    }
    stats.lastReceipt = receipt
    return {
      status: turnStatus,
      reply,
      summary: reply,
      model,
      usage: cloudResult?.usage || localResult?.usage || null,
      artifacts: [receipt],
      meta: { hybrid: receipt },
    }
  }

  function getStats() {
    return {
      ...stats,
      cloudFallbacksByReason: { ...stats.cloudFallbacksByReason },
      localTokens: { ...stats.localTokens },
      cloudTokens: { ...stats.cloudTokens },
      avgLocalLatencyMs: stats.localLatencyCount ? Math.round(stats.localLatencyTotalMs / stats.localLatencyCount) : null,
      avgQcLatencyMs: stats.qcLatencyCount ? Math.round(stats.qcLatencyTotalMs / stats.qcLatencyCount) : null,
      localLimiter: { limit: limiter.limit, active: limiter.active, queued: limiter.queued, maxObserved: limiter.maxObserved },
    }
  }

  return {
    name: 'hybrid-local',
    runtime: options.runtime || 'hybrid-local',
    model: localModel,
    mode: 'hybrid',
    hybrid: true,
    localBackend: backend,
    localBaseUrl,
    healthCheck,
    health: () => healthCheck(),
    getStats,
    circuitSnapshot,
    executeTurn,
  }
}
