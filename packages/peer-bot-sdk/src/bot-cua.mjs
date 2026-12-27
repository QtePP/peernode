// A host-only, task-limited entry point. No enrollment, key creation,
// mailbox handling, account loading, CLI fallback, or transcript export.
import { createHash } from 'node:crypto'
import { createNodeCua } from '../../peer-node/adapters/skydive/index.mjs'

const address = /^n_[A-Za-z0-9_-]{43}$/
const opaque = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/
const valid = (re, value) => typeof value === 'string' && re.test(value)
const refuse = (code) => { throw Object.assign(new Error(code), { code }) }
const fields = ['botId','peerId','serverId','ownerPeerId','runtime']
const exact = (proof, pin) => fields.every(k => proof?.[k] === pin[k])
const taskFields = new Set(['taskId','text','expiresAt','mode','signal'])

// Pin at Bot construction. The caller cannot substitute an identity, a
// resolver or an approval function in model-supplied arguments.
export function botTaskHost({ adapter, client, profile, human, policy }) {
  if (!policy) return null
  const { resolveBot, authorize } = policy
  const pin = Object.freeze(Object.fromEntries(fields.map(key => [key, policy.binding?.[key]])))
  const seen = new Set()
  let active, closed = false

  function checkBinding() {
    if (closed || typeof resolveBot !== 'function' || typeof authorize !== 'function' ||
        !client || client.id !== pin.peerId || client.info?.serverId !== pin.serverId ||
        !valid(address, pin.peerId) || !valid(address, pin.ownerPeerId) || pin.ownerPeerId === pin.peerId ||
        !valid(opaque, pin.serverId) || !valid(opaque, pin.botId) || pin.botId !== profile.botId ||
        profile.env !== 'local' || profile.ownerPeerId !== pin.ownerPeerId ||
        human?.kind !== 'human' || human.peerId !== pin.ownerPeerId ||
        !pin.runtime || adapter.runtime !== pin.runtime || profile.runtime !== pin.runtime ||
        adapter.acceptsTaskTools !== true || typeof client.call !== 'function') refuse('cua_unbound')
  }

  async function run(task) {
    checkBinding()
    if (!task || Object.keys(task).some(k => !taskFields.has(k))) refuse('invalid_task')
    const { taskId, text, expiresAt, mode, signal } = task
    if (!valid(opaque,taskId) || typeof text !== 'string' || !text.trim() || text.length > 8000 ||
        text.includes('\0') || !['demo','status','desktop'].includes(mode) ||
        !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
        expiresAt - Date.now() > 2_147_483_647) refuse('invalid_task')
    if (active) refuse('busy')
    if (seen.has(taskId)) refuse('task_already_attempted')
    const lifetime = new AbortController()
    const lifetimeSignal = signal ? AbortSignal.any([signal,lifetime.signal]) : lifetime.signal
    const expires = setTimeout(() => lifetime.abort(), expiresAt - Date.now())
    // A stalled approval must not keep the task or runner active past its deadline.
    const cancelError = () => Object.assign(new Error('task_interrupted'), {
      code:'task_interrupted', interrupted:true, stoppedConfirmed:false,
    })
    async function bounded(operation) {
      if (lifetimeSignal.aborted) throw cancelError()
      let cancel
      const cancelled = new Promise((_, reject) => {
        cancel = () => reject(cancelError())
        lifetimeSignal.addEventListener('abort',cancel,{once:true})
      })
      try { return await Promise.race([Promise.resolve().then(operation),cancelled]) }
      finally { lifetimeSignal.removeEventListener('abort',cancel) }
    }
    active = lifetime
    const scope = JSON.stringify([pin.serverId,pin.peerId,pin.botId,taskId])
    const key = 'task-' + createHash('sha256').update(scope).digest('hex')
    let bridge, last, uses = 0
    const granted = Object.freeze({ ...pin, taskId, text, expiresAt, mode })
    function current() {
      lifetimeSignal.throwIfAborted()
      if (closed || Date.now() >= expiresAt || active !== lifetime) refuse('cua_expired')
      checkBinding()
    }
    async function verify() {
      current()
      const proof = await resolveBot(pin.botId, lifetimeSignal)
      current()
      // A route, an active lease and a session index do not prove that the
      // native bot, the operator, and the signed relay client are the same pair.
      if (!exact(proof,pin) || proof.source !== 'bot' || proof.unique !== true ||
          proof.active !== true || proof.verified !== true || proof.restricted !== false) refuse('bot_not_verified')
      const {node} = await client.call({op:'self'}, {signal:lifetimeSignal})
      current()
      if (node?.id !== pin.peerId || node?.ownerPeerId !== pin.ownerPeerId ||
          node?.runtime !== pin.runtime || node?.kind !== 'bot' || node.env !== 'local') refuse('relay_mismatch')
    }
    async function approve(action, args) {
      await verify()
      if (await authorize(Object.freeze({...granted, action, args}), lifetimeSignal) !== true) refuse('cua_denied')
      await verify()
      return true
    }
    try {
      await bounded(() => approve('begin',Object.freeze({})))
      bridge = await bounded(async () => {
        const candidate = await createNodeCua(client,{nodeId:pin.peerId,mode})
        if (lifetimeSignal.aborted) { await candidate.close(); throw cancelError() }
        return candidate
      })
      current()
      if (mode === 'desktop' && !bridge.info.desktopEnabled) refuse('desktop_unavailable')
      const tools = Object.freeze(Object.fromEntries(bridge.names.map(name => [name, async (input={}) => {
        current()
        const result = await bridge.call(name,input,{scope,signal:lifetimeSignal,authorize:approve})
        current()
        uses++
        if (name !== 'node_cua_status') last = result
        if (result.interrupted) { lifetime.abort(); throw cancelError() }
        // A reassigned Bot may not receive the previous owner's observation.
        await verify()
        return result
      }])))
      // Ephemeral task context only. Never feed this to resolveSession, the
      // normal store, pollOnce, emitReceipt, sleep, or automatic reporting.
      const context = {sessionKey:key,sessionId:key,threadId:key,turns:0,history:[],messages:[],meta:{}}
      const job = Object.freeze({ id:taskId, text, mode:'local-task' })
      seen.add(taskId)
      const response = await bounded(() => adapter.runTurn(context,job,{
        bot:{ peerId:pin.peerId, profile:Object.freeze({ ...pin }), persona:'', longTermMemory:'' },
        human:null, client:null, humanContextPrompt:'Only the current approved desktop task is in scope. Stop on takeover. Verify outcomes independently.',
        tools, signal:lifetimeSignal,
      }))
      await bounded(verify)
      current()
      return { botId:pin.botId, taskId, mode, simulated: mode==='demo', verified:false, toolCalls:uses,
        outcome:last?.outcome ?? (uses ? 'status_only' : 'no_tool_call'),
        runId:last?.runId, runnerStatus:response?.status ?? null,
        reply:typeof response?.reply === 'string' ? response.reply.slice(0,4000) : '' }
    } finally {
      clearTimeout(expires)
      lifetime.abort()
      try { await bridge?.close() } finally { active = null }
    }
  }
  return Object.freeze({run,close(){ closed=true; active?.abort() }})
}
