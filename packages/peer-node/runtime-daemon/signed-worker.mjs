// A cloud queue renews this machine's real relay session on verified polls.
// The daemon only observes that session and consumes mail for the pinned bot.
import { lstatSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadIdentity } from '../lib/key-file.mjs'
import { DEFAULT_RELAY_LEASE_MS } from '../registry-heartbeat/heartbeat.mjs'

const runtime = 'paymentgo-grokbuild'
const peer = id => typeof id === 'string' && /^n_[A-Za-z0-9_-]{43}$/.test(id)
export function signedWorkerSpec(spec) {
  return spec?.presenceMode === 'signed-worker' || ((spec?.slug === runtime || spec?.runtime === runtime) &&
    (spec.presenceMode !== undefined || spec.expectedServerId !== undefined || spec.expectedPeerId !== undefined))
}

export async function restoreSignedWorker(spec, identitiesDir, relayUrl, connectImpl) {
  const {expectedPeerId, expectedServerId, ownerPeerId} = spec
  const path = join(identitiesDir, runtime + '.json')
  if (spec.presenceMode !== 'signed-worker' || spec.slug !== runtime || spec.runtime !== runtime ||
      spec.env !== 'cloud' || spec.adapter !== 'custom-cli' || spec.mode !== 'stdio' ||
      !peer(expectedPeerId) || !peer(ownerPeerId) || ownerPeerId === expectedPeerId ||
      typeof expectedServerId !== 'string' || !expectedServerId.trim() ||
      spec.identity !== undefined || (spec.identityFile !== undefined && resolve(spec.identityFile) !== path) ||
      !relayUrl || spec.connectToRelay === false || (spec.relayUrl !== undefined && spec.relayUrl !== relayUrl))
    throw Error('Invalid signed worker configuration')
  const initial = lstatSync(path)
  const intact = () => {
    const st = lstatSync(path)
    return st.isFile() && st.nlink === 1 && st.ino === initial.ino && st.dev === initial.dev &&
      st.ctimeMs === initial.ctimeMs && realpathSync(path) === join(realpathSync(identitiesDir), runtime + '.json')
  }
  if (!intact()) throw Error('Invalid signed worker identity file')
  const identity = await loadIdentity(path)
  if (identity.id !== expectedPeerId) throw Error('Unexpected signed worker identity')
  const client = await connectImpl(relayUrl,identity,{signal:AbortSignal.timeout(4000)})
  const leaseMs = Math.min(DEFAULT_RELAY_LEASE_MS,client.info?.leaseMs ?? DEFAULT_RELAY_LEASE_MS)
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw Error('Invalid worker lease')
  const interval = Math.max(100, Math.min(15000, Math.floor(leaseMs / 4)))
  let leaseExpiresAt=null, lastSuccessAt=null, lastFailureAt=null, consecutiveFailures=0, totalFailures=0
  let timer, inFlight, stopped=false, verified=false
  const controller = new AbortController()
  async function observe() {
    const start = Date.now()
    try {
      if (stopped || !intact() || client.id !== expectedPeerId || client.info?.serverId !== expectedServerId)
        throw Error('Signed worker binding mismatch')
      const {node,now} = await client.call({op:'self'}, {
        signal:AbortSignal.any([controller.signal,AbortSignal.timeout(4000)]),
      })
      if (stopped || !intact() || client.info?.serverId !== expectedServerId || client.id !== expectedPeerId ||
          node?.id !== expectedPeerId || node.kind !== 'bot' || node.runtime !== runtime ||
          node.env !== 'cloud' || node.ownerPeerId !== ownerPeerId) throw Error('Unverified worker')
      verified=true
      lastSuccessAt=start
      consecutiveFailures=0
      // self does not extend presence. Cap remaining time using the relay clock,
      // conservatively counting the round trip against the remaining lease.
      const observed = node.online === true && Number.isSafeInteger(now) && Number.isSafeInteger(node.lastSeen) &&
        node.lastSeen >= 0 && node.lastSeen <= now
      leaseExpiresAt = observed ? start + Math.max(0, leaseMs - (now - node.lastSeen)) : null
      return node
    } catch {
      verified=false
      leaseExpiresAt=null
      lastFailureAt=Date.now()
      consecutiveFailures++
      totalFailures++
      throw Error('Signed worker identity is not verified')
    }
  }
  const verify = () => inFlight ??= observe().finally(() => { inFlight=undefined })
  const node = await verify()
  const presence = {
    mode:'signed-worker',
    verify,
    canReceive() { return !stopped && verified },
    start() {
      timer=setInterval(() => { void verify().catch(() => {}) },interval)
      timer.unref?.()
    },
    snapshot() {
      let state='offline'
      if (!stopped && !verified) state='degraded'
      else if (!stopped && leaseExpiresAt !== null) state=Date.now() < leaseExpiresAt ? 'online' : 'expired'
      return {mode:'signed-worker', state, leaseMs, leaseExpiresAt, lastSuccessAt,
        lastFailureAt, consecutiveFailures, totalFailures}
    },
    async stop() {
      stopped=true
      clearInterval(timer)
      controller.abort()
      await inFlight?.catch(() => {})
    },
  }
  return {identity,client,presence,registration:{node,peerId:expectedPeerId,created:false}}
}
