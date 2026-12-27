// An optional, single-purpose PaymentGo executor. A worker cannot call MCP tools
// or dispatch jobs. The job submission socket is available only to the local uid.
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve, isAbsolute } from 'node:path'
import { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, realpathSync, readFileSync, unlinkSync } from 'node:fs'
import { once } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { createPaymentGoWorker } from './paymentgo-worker.mjs'
import { verifyIdentity } from '../web/identity.js'
import { connect } from '../web/client.js'
import { loadIdentity } from '../lib/key-file.mjs'

const WORKER_LEASE = 35000
const STARTUP_GRACE = 60000
const RETRY_DELAYS = [120000, 300000, 600000, 900000]
const WAKE_RESULTS = new Set(['opened', 'blocked', 'unavailable', 'failed', 'unknown'])

// The VM holds no relay key. Only its verified polls renew the host-side
// machine address, and a suspended VM naturally drops out of presence.
async function relayLease(config, available) {
  if (!config.relayPeerId) return {}
  if (typeof config.relayKeyFile !== 'string' || !isAbsolute(config.relayKeyFile) ||
      !config.relayKeyFile.endsWith('/identities/paymentgo-grokbuild.json')) throw Error('Invalid machine binding')
  const identity = await loadIdentity(config.relayKeyFile)
  if (identity.id !== config.relayPeerId) throw Error('Unexpected machine identity')
  let client, renewed = 0, busy = false, closed = false
  return {
    async onPoll(now) {
      if (closed || busy || now - renewed < 25000) return
      busy = true
      try {
        if (!client) {
          const c = await connect('http://127.0.0.1:3889', identity, {signal: AbortSignal.timeout(3000)})
          if (c.info.serverId !== config.serverId) return
          client = c
        }
        // An indefinitely running process must not rely on an old ownership
        // check after a relay-side reassignment.
        const { node } = await client.call({op:'self'}, {signal:AbortSignal.timeout(3500)})
        if (node.id !== config.relayPeerId || node.kind !== 'bot' || node.runtime !== 'paymentgo-grokbuild' ||
            !config.ownerPeerId || node.ownerPeerId !== config.ownerPeerId || node.env !== 'cloud') return
        if (closed || !available() || Date.now() - now >= WORKER_LEASE) return
        const result = await client.call({op:'presence',status:'online'}, {signal:AbortSignal.timeout(3500)})
        if (result.online || result.ok) renewed = now
      } catch { client = undefined } finally { busy = false }
    },
    close() { closed = true },
    lastRenewal() { return renewed },
  }
}

const trusted = st => st.uid === process.getuid() && !(st.mode & 0o077)
function privateDir(path) {
  const st = lstatSync(path)
  return st.isDirectory() && trusted(st) && realpathSync(path) === path
}

function readFile(file, size) {
  const st = lstatSync(file)
  if (!st.isFile() || st.nlink !== 1 || !trusted(st) || st.size > size || realpathSync(file) !== file)
    throw Error('Untrusted runtime file')
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (opened.ino !== st.ino || opened.dev !== st.dev || opened.ctimeMs !== st.ctimeMs) throw Error('Changed runtime file')
    const data = readFileSync(fd)
    if (data.length !== st.size || fstatSync(fd).ctimeMs !== st.ctimeMs) throw Error('Changed runtime file')
    return JSON.parse(data.toString('utf8'))
  } finally { closeSync(fd) }
}

// Recovery never marks a worker available. Even a successful external wake
// must be followed by a fresh signed poll before any job can be delivered.
function recovery(workerId, serverId, onOffline) {
  const started = Date.now()
  let lastPollAt = 0, due = started + STARTUP_GRACE, consecutive = 0
  let wakeAttempts = 0, lastWakeAt = 0, lastWakeResult = 'unknown', active
  return {
    poll(now) {
      lastPollAt = now
      due = now + WORKER_LEASE
      consecutive = 0
      active?.abort()
    },
    async check() {
      const now = Date.now()
      if (!onOffline || active || now < due) return
      active = new AbortController()
      due = now + RETRY_DELAYS[Math.min(consecutive, RETRY_DELAYS.length - 1)]
      lastWakeAt = now
      wakeAttempts++
      try {
        const result = await onOffline({
          workerId, serverId, lastPollAt, offlineSince:lastPollAt || started, attempt:++consecutive,
          reason:lastPollAt ? 'disconnected' : 'startup', signal:active.signal,
        })
        lastWakeResult = WAKE_RESULTS.has(result) ? result : 'unknown'
      } catch {
        lastWakeResult = active.signal.aborted ? 'unknown' : 'failed'
      } finally {
        active = undefined
      }
    },
    status() { return { wakeAttempts, lastWakeAt, lastWakeResult, wakeInFlight:!!active } },
    close() { active?.abort() },
  }
}

export async function paymentGoHost(home = homedir(), { onOffline } = {}) {
  if (process.platform === 'win32') return null
  const dir = join(home, '.peernode')
  const file = join(dir, 'paymentgo-worker.json')
  let config
  try {
    if (!privateDir(dir)) return null
    config = readFile(file, 4096)
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  const { worker, serverId, inputDir } = config
  const autoRenew = config.autoRenew === true
  if (config.enabled === false) return null
  if ((config.autoRenew !== undefined && typeof config.autoRenew !== 'boolean') ||
      (config.enabled !== undefined && typeof config.enabled !== 'boolean')) throw Error('Invalid VM policy')
  if (!autoRenew && (!Number.isSafeInteger(config.expiresAt) || config.expiresAt <= Date.now())) return null
  const expiresAt = autoRenew ? null : Math.min(config.expiresAt, Date.now() + 8 * 3600000)
  if (config.schema !== 'peernode.paymentgo-vm/1' || typeof inputDir !== 'string' ||
      !isAbsolute(inputDir) || resolve(inputDir) !== inputDir || !inputDir.endsWith('/integrations/peernode/input') ||
      !privateDir(inputDir) || !/^[a-f0-9-]{36}$/.test(serverId) || !await verifyIdentity(worker))
    throw Error('Invalid VM binding')
  const socket = join(dir,'paymentgo-worker.sock')
  const input = join(inputDir,'paymentgo.json')
  let closed = false, timer
  const waiters = new Set()
  const observer = recovery(worker.id, serverId, autoRenew && onOffline
    ? event => onOffline({ ...event, agentId: config.grokAgentId }) : undefined)
  // The running host cannot authorize a replacement machine. An operator must
  // re-load that binding explicitly. A deleted/disabled binding fails closed.
  function available() {
    if (closed) return false
    try {
      if ((autoRenew || Date.now() < expiresAt) && privateDir(dir) &&
          isDeepStrictEqual(readFile(file, 4096), config)) return true
    } catch { /* Missing, malformed, or no longer private. */ }
    close()
    return false
  }
  const lease = await relayLease(config, available)
  function verifiedPoll(now) {
    if (!available()) return
    observer.poll(now)
    for (const ready of waiters) ready()
    return lease.onPoll?.(now)
  }
  function waitForPoll(stream) {
    return new Promise(resolve => {
      function ready() {
        waiters.delete(ready)
        clearTimeout(timeout)
        stream.off('close', ready)
        resolve()
      }
      const timeout = setTimeout(ready, 6000)
      waiters.add(ready)
      stream.once('close', ready)
    })
  }
  let last = null
  // A run is synchronous until its first promise (validated, sealed job enqueued).
  // Keep only the pending verification value for the current synchronous call.
  let verification
  const queue = createPaymentGoWorker({
    worker, serverId: serverId + '/paymentgo-worker/v1', leaseMs: autoRenew ? WORKER_LEASE : 45000, onPoll:verifiedPoll,
    readInput: () => {
      if (!privateDir(inputDir)) throw Error('Untrusted task source')
      return readFile(input, 65536)
    },
    expectedReply: (prompt, doc) => {
      if (verification?.revision !== doc.revision || verification?.prompt !== prompt) throw Error('Stale task version')
      return verification.expected
    },
  })
  const send = (stream, value) => { if (!stream.destroyed) stream.end(JSON.stringify(value) + '\n') }
  const local = createServer(stream => {
    stream.setTimeout(19000, () => stream.destroy())
    stream.on('error', () => stream.destroy())
    let line = '', started = false
    stream.setEncoding('utf8')
    stream.on('data', async part => {
      if (started) return stream.destroy()
      line += part
      if (Buffer.byteLength(line) > 12288) return stream.destroy()
      if (!line.includes('\n')) return
      started = true
      try {
        const q = JSON.parse(line)
        if (!available()) throw Error('Binding inactive')
        const state = queue.status()
        if (q.op === 'status') return send(stream, {
          ok:true, ...state, pending:state.pending + waiters.size, waitingForPoll:waiters.size,
          autoRenew, expiresAt, last, relayAt:lease.lastRenewal?.(), ...observer.status(),
        })
        if (q.op !== 'run' || typeof q.expected !== 'string' || !Number.isSafeInteger(q.revision) ||
            state.pending + waiters.size >= 4)
          throw Error('Invalid job')
        // Wait only before dispatch. An interrupted or timed-out job is never
        // re-enqueued; waiting and actual processing share a single budget.
        const deadline = Date.now() + 15000
        if (autoRenew && !state.online) await waitForPoll(stream)
        if (!available() || stream.destroyed || !queue.status().online) throw Error('Worker offline')
        verification = q
        const pending = queue.run(q.prompt, Math.min(15000, deadline - Date.now()))
        verification = undefined
        const result = await pending
        const {reply, ...evidence} = result
        if (!available()) throw Error('Binding inactive')
        last = { ...evidence, finishedAt: Date.now() }
        send(stream, {ok:true, ...last, reply})
      } catch {
        verification = undefined
        send(stream, {ok:false, online:queue.status().online})
      }
    })
  })
  local.maxConnections = 8
  // net.Server normally removes its socket on shutdown. Clean only our own stale socket.
  try {
    const st = lstatSync(socket)
    if (!st.isSocket() || !trusted(st)) throw Error('Unexpected local endpoint')
    const { createConnection } = await import('node:net')
    const probe = createConnection(socket)
    try {
      await once(probe,'connect')
      throw Error('PaymentGo host is already running')
    } catch (err) {
      if (err.code !== 'ECONNREFUSED') throw err
      unlinkSync(socket)
    } finally { probe.destroy() }
  } catch (err) { if (err.code !== 'ENOENT') throw err }
  local.listen(socket)
  await once(local, 'listening')
  chmodSync(socket,0o600)
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    observer.close()
    lease.close?.()
    queue.close()
    for (const ready of waiters) ready()
    if (local.listening) local.close()
  }
  function monitor() {
    if (!available()) return
    if (autoRenew) void observer.check()
    const delay = autoRenew ? 5000 : Math.max(1, Math.min(5000, expiresAt - Date.now()))
    timer = setTimeout(monitor, delay)
    timer.unref()
  }
  monitor()
  return {
    serve(req, res) {
      if (available()) return queue.serve(req, res)
      res.writeHead(410, {'Cache-Control':'no-store'}); res.end()
    },
    close,
  }
}
