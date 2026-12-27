// A host-owned capability for one signed local node. No registration, native
// process, relay call or desktop permission check happens at module load.
import { createHash } from 'node:crypto'
import { access, constants } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Session, Helper } from './session.mjs'
import { problem } from './controller.mjs'

const binary = fileURLToPath(new URL('./output/skydive-bridge', import.meta.url))
const isNode = /^n_[A-Za-z0-9_-]{43}$/
const isRun = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const fields = {
  status: [], run: ['instruction', 'requestId', 'waitSeconds'],
  steer: ['runId', 'instruction', 'requestId', 'waitSeconds'],
  wait: ['runId', 'waitSeconds'], stop: ['runId'],
}
const invalid = () => problem('invalid_arguments', '请检查 CUA 工具参数。')

function argumentsFor(action, input) {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).some(k => !fields[action].includes(k))) throw invalid()
  const { instruction, requestId, runId, waitSeconds } = input
  if (fields[action].includes('runId') && !(typeof runId === 'string' && isRun.test(runId))) throw invalid()
  if (fields[action].includes('instruction') && (
    typeof instruction !== 'string' || !instruction.trim() || instruction.includes('\0') || instruction.length > 8000 ||
    typeof requestId !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(requestId))) throw invalid()
  if (waitSeconds !== undefined && (!Number.isInteger(waitSeconds) ||
      waitSeconds < (action === 'wait' ? 1 : 0) || waitSeconds > 25)) throw invalid()
  return Object.freeze({ ...input })
}

// The demo is a deterministic fake desktop. It never handles the instruction,
// launches a process, or returns anything from the actual Mac.
let demoOwner = null
function demoSession() {
  const owner = Symbol('demo desktop')
  let phase = 'idle', due = 0, sequence = 0
  const call = async action => {
    if (phase === 'working' && Date.now() >= due) phase = 'idle'
    if (action === 'run' || action === 'steer') {
      sequence++
      phase = 'working'
      due = Date.now() + 1500
    }
    if (action === 'stop') phase = 'idle'
    if (action === 'read') return { overlays: [{ lines: sequence ? ['模拟桌面回执 ' + sequence] : [] }] }
    return {
      state: { installed: true, running: true, activity: phase, locked: false, hasDraft: false,
        composer: 'text', accessibility: true, screenRecording: true },
      reservation: { status: demoOwner ? 'occupied' : 'free' },
    }
  }
  return new Session(() => ({
    acquire() {
      if (demoOwner) throw problem('busy', '模拟桌面正由其他任务使用。')
      demoOwner = owner
    },
    call,
    close() { if (demoOwner === owner) demoOwner = null },
  }), call)
}

// Some relay rows with kind=bot are transports or signing services only.
const excluded = new Set(['vm', 'host', 'device', 'remote-control', 'relay', 'signer', 'virtual-machine',
  'machine', 'agent-transport', 'historical-probe', 'paymentgo', 'paymentgo-grokbuild', 'memosea', 'Den Den Mushi · 电话虫',
  'Grok Bot · Mac 签名端', 'Node.js (isolated signer)', 'Node.js + Freehand (isolated)', 'MemoSea 本机采集器'])
async function isLocalBot(client, nodeId, signal) {
  const { node } = await client.call({ op: 'self' }, { signal })
  return node?.id === nodeId && node.kind === 'bot' && node.env === 'local' && !excluded.has(node.runtime)
}

export async function createNodeCua(client, { mode, nodeId } = {}) {
  if (!mode || mode === 'off') return null
  if (!['demo','status','desktop'].includes(mode) || typeof nodeId !== 'string' ||
      !isNode.test(nodeId) || nodeId !== client.id || !await isLocalBot(client, nodeId)) {
    throw problem('unbound', 'CUA 只接受本机明确绑定的 BOT 身份。')
  }
  const simulated = mode === 'demo'
  const built = !simulated && process.platform === 'darwin' && process.arch === 'arm64' &&
    await access(binary, constants.X_OK).then(() => true, () => false)
  const desktop = mode === 'desktop' && built
  const names = Object.freeze((simulated || desktop ? Object.keys(fields) : ['status']).map(k => 'node_cua_' + k))
  const session = simulated ? demoSession() : new Session(
    () => new Helper(binary), (_, __, signal) => Helper.once(binary, ['--status'], signal))
  const meta = Object.freeze({ provider: simulated ? 'demo' : 'skydive', mode, simulated, desktopEnabled: desktop })
  const requests = new Map()
  let owner, closed = false

  async function status(signal) {
    if (!simulated && !built) return { ...meta, ready: false, reason: 'missing_native_helper' }
    const { state, reservation } = await session.status(undefined, signal)
    if (simulated) return { ...meta, ready: false, demoReady: reservation.status === 'free' && state.activity === 'idle', activity: state.activity }
    const ready = !!(desktop && state.installed && state.running && state.screenRecording && state.accessibility &&
      state.locked === false && state.hasDraft === false && state.composer === 'text' &&
      state.activity === 'idle' && reservation.status === 'free')
    return { ...meta, ready, state, reservation }
  }

  // Scope is supplied by the host, never by a model argument or a message.
  async function call(name, input = {}, { signal, scope = 'stdio', authorize } = {}) {
    if (closed || client.id !== nodeId || !names.includes(name) || !scope) throw problem('unavailable', '当前节点未开放此能力。')
    signal?.throwIfAborted()
    const action = name.slice('node_cua_'.length)
    const args = argumentsFor(action, input)
    if (authorize && await authorize(name, args) !== true) throw problem('denied', '宿主未授权本次 CUA 调用。')
    if (closed) throw problem('closed', '连接已经关闭。')
    signal?.throwIfAborted()
    if (action === 'status') return status(signal)
    const { instruction, requestId, runId, waitSeconds } = args
    const submit = action === 'run' || action === 'steer'
    if (desktop && submit && !await isLocalBot(client, nodeId, signal)) throw problem('unbound', '节点已解除绑定。')
    signal?.throwIfAborted()
    if (closed) throw problem('closed', '连接已经关闭。')
    let fingerprint, record
    if (submit) {
      fingerprint = createHash('sha256').update(JSON.stringify([scope,action,runId,instruction])).digest('hex')
      const prior = requests.get(requestId)
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw problem('conflict', 'requestId 与原任务不一致。')
        if (!prior.runId) throw problem('unconfirmed', '此编号已尝试派发，结果待核对。请勿重发。')
        return { ...meta, requestId, runId: prior.runId, duplicate: true, outcome: 'already_submitted', verified: false }
      }
      if (requests.size >= 4096) throw problem('limit', '本连接已达请求上限，请先核对在途任务。')
    }
    if (runId && (owner !== scope || session.ctl.last?.id !== runId)) throw problem('unknown_run', '仅可访问此会话最新任务。')
    const payload = { instruction, run_id: runId, wait_seconds: waitSeconds ?? 12 }
    const result = await session.perform(action, payload, async operationSignal => {
      operationSignal.throwIfAborted()
      if (action === 'wait') return session.ctl.wait(payload, operationSignal)
      if (action === 'stop') return session.ctl.stop()
      const dispatched = () => {
        // Reserve the request just before the native submission, including an
        // uncertain result. Never evict a request to make room for a retry.
        record = { fingerprint }
        requests.set(requestId, record)
      }
      const accepted = id => {
        owner = scope
        record.runId = id
      }
      return session.ctl.submit(action, payload, operationSignal, dispatched, accepted)
    }, signal)
    const lines = result.new_overlay_text
    const text = lines?.join('\n') ?? ''
    return {
      ...meta, requestId, runId: result.run_id ?? runId, outcome: result.outcome, verified: false,
      ...(result.submitted && { submitted: true }),
      ...(result.interrupted && { interrupted: true, reason: result.reason, stoppedConfirmed: false }),
      ...(lines && { reply: text.slice(0,4000), truncated: text.length > 4000,
        evidence: simulated ? 'simulation' : lines.length ? 'overlay_ocr_delta' : 'no_new_text' }),
      ...(result.warning && { warning: 'observation_unavailable' }),
    }
  }
  // A turn gets functions, never the bridge, a client key or desktop settings.
  function forTurn({ client: caller, session: bot, envelope, authorize, signal, onUse }) {
    if (closed || caller !== client || typeof authorize !== 'function' || !signal ||
        !bot?.sessionKey || !envelope?.id || envelope.mode !== 'private' || envelope.bridged ||
        typeof envelope.from !== 'string' || !isNode.test(envelope.from) || envelope.from === nodeId || !Array.isArray(envelope.to) ||
        envelope.to.length !== 1 || envelope.to[0] !== nodeId) return {}
    const stamp = { nodeId, mode, sessionKey: bot.sessionKey, envelopeId: envelope.id, from: envelope.from }
    const scope = JSON.stringify([bot.sessionKey, envelope.from])
    return Object.fromEntries(names.map(name => [name, input => {
      onUse?.()
      return call(name, input, { signal, scope,
        authorize: (action, args) => authorize(Object.freeze({ ...stamp, action, args })),
      })
    }]))
  }

  return Object.freeze({ nodeId, mode, info: meta, names, call, forTurn, async close() {
    if (closed) return
    closed = true
    requests.clear()
    await session.close()
  } })
}
