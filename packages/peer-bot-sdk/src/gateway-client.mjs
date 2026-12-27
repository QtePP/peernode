export const DEFAULT_REPORT_API_URL = 'http://127.0.0.1:3892'
export const DEFAULT_DISPATCH_API_URL = 'http://127.0.0.1:3893'

async function requestJson(url, { method = 'GET', token = '', body, timeoutMs = 15_000, fetchImpl = globalThis.fetch } = {}) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = `Bearer ${token}`

  const res = await fetchImpl(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const raw = await res.text()
  let data = null
  try {
    data = raw ? JSON.parse(raw) : null
  } catch {
    data = { raw }
  }
  if (!res.ok) {
    const err = new Error(data?.error || data?.message || `HTTP ${res.status} ${method} ${url}`)
    err.status = res.status
    err.body = data
    throw err
  }
  return data
}

/**
 * Unified PeerNode Server API client for:
 *   - 上报 (Reporting Gateway on 3892 or 3889 /v1/* proxy):
 *       registerNode(), reportTurn(), sendViaGateway(), listDirectory(), reportHealth()
 *   - 下发 (Runtime Daemon on 3893):
 *       dispatchHealth(), listNodes(), activateNodes(), dispatch()
 */
export function createServerApiClient(options = {}) {
  const reportUrl = String(
    options.reportUrl || process.env.PEERNODE_MCP_URL || DEFAULT_REPORT_API_URL
  ).replace(/\/+$/, '')
  const dispatchUrl = String(
    options.dispatchUrl || process.env.PEERNODE_DAEMON_URL || DEFAULT_DISPATCH_API_URL
  ).replace(/\/+$/, '')
  const reportToken = String(options.reportToken ?? process.env.PEERNODE_MCP_TOKEN ?? '').trim()
  const dispatchToken = String(options.dispatchToken ?? process.env.PEERNODE_DAEMON_TOKEN ?? '').trim()
  const timeoutMs = Number(options.timeoutMs || 15_000)
  const fetchImpl = options.fetchImpl || globalThis.fetch

  return {
    reportUrl,
    dispatchUrl,

    // --- 上报平面 (3892 / 3889 /v1/*) ---
    reportHealth() {
      return requestJson(`${reportUrl}/health`, { token: reportToken, timeoutMs, fetchImpl })
    },

    registerNode(payload = {}) {
      return requestJson(`${reportUrl}/v1/register`, {
        method: 'POST',
        token: reportToken,
        body: payload,
        timeoutMs,
        fetchImpl,
      })
    },

    reportTurn(payload = {}) {
      const body = {
        direction: 'roundtrip',
        channel: 'direct',
        visibility: 'envelope',
        observerType: 'agent_observed',
        ...payload,
      }
      return requestJson(`${reportUrl}/v1/report-turn`, {
        method: 'POST',
        token: reportToken,
        body,
        timeoutMs,
        fetchImpl,
      })
    },

    sendViaGateway(payload = {}) {
      return requestJson(`${reportUrl}/v1/send`, {
        method: 'POST',
        token: reportToken,
        body: payload,
        timeoutMs,
        fetchImpl,
      })
    },

    listDirectory(filter = {}) {
      const params = new URLSearchParams()
      if (filter.kind) params.set('kind', String(filter.kind))
      if (filter.runtime) params.set('runtime', String(filter.runtime))
      if (filter.query) params.set('query', String(filter.query))
      const qs = params.toString()
      return requestJson(`${reportUrl}/v1/directory${qs ? `?${qs}` : ''}`, {
        token: reportToken,
        timeoutMs,
        fetchImpl,
      })
    },

    // --- 下发平面 (3893 Runtime Daemon) ---
    dispatchHealth() {
      return requestJson(`${dispatchUrl}/health`, { token: dispatchToken, timeoutMs, fetchImpl })
    },

    listNodes() {
      return requestJson(`${dispatchUrl}/nodes`, { token: dispatchToken, timeoutMs, fetchImpl })
    },

    activateNodes(specs) {
      const body = Array.isArray(specs) ? { nodes: specs } : specs
      return requestJson(`${dispatchUrl}/nodes`, {
        method: 'POST',
        token: dispatchToken,
        body,
        timeoutMs,
        fetchImpl,
      })
    },

    /**
     * 下发并行任务到指定节点：
     *   dispatch({ tasks: [{ slug: 'codex-1', prompt: '...' }] })
     *   或 dispatch({ targets: ['codex-1', 'dsh-1'], prompt: '...' })
     */
    dispatch(payload = {}) {
      return requestJson(`${dispatchUrl}/dispatch`, {
        method: 'POST',
        token: dispatchToken,
        body: payload,
        timeoutMs: Number(options.dispatchTimeoutMs || Math.max(timeoutMs, 120_000)),
        fetchImpl,
      })
    },
  }
}
