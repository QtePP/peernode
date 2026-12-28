import { encodePinnedRoot } from '../../peer-node/lib/role-mailbox.mjs'
import { sessionBotId, classifyPeerMessage } from '../../peer-node/lib/session-bots.mjs'
import { dispatchDshOrder, roleError } from './role-contract.mjs'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function sanitizeFileSegment(value) {
  return String(value ?? 'bot').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96)
}

// Only correlate a reply against the original already visible to this viewer.
export function classifyFeedMessage(msg, plaintext = null, original = undefined) {
  let payloadSchema
  if (typeof plaintext === 'string' && plaintext.length <= 8000 && plaintext.trim().startsWith('{')) {
    try { payloadSchema = JSON.parse(plaintext)?.schema } catch { /* user text */ }
  }
  const classified = classifyPeerMessage({ ...msg, payloadSchema }, original)
  const receipt = msg?.receipt || payloadSchema === 'peernode.receipt/1' || classified.kind === 'receipt'
  const result = !receipt && (msg?.orderResponse || /^(pn32|bn32)-result-/.test(msg?.requestId || ''))
  const request = !receipt && !result && (msg?.orderRequest || classified.kind === 'order-request')
  const candidate = !receipt && !result && classified.kind === 'reply-candidate'
  return {
    messageKind: receipt ? 'receipt' : result ? 'order_response' : request ? 'order_request' :
      candidate ? 'reply_candidate' : classified.kind,
    isReceipt: !!receipt, isOrderResponse: !!result, isOrderRequest: !!request,
    isAgentReply: candidate, linked: !receipt && classified.linked, executionConfirmed: false,
  }
}

async function loadPeerNodeModules(peerNodeDir) {
  // A host-selected installation is authoritative. Do not silently switch
  // to a different project when that installation is missing or unusable.
  const resolvedDir = peerNodeDir || process.env.PEERNODE_PACKAGE_DIR || path.resolve(__dirname, '../../peer-node')
  if (!path.isAbsolute(resolvedDir)) throw new Error('PeerNode package path must be absolute')
  const [identityMod, clientMod] = await Promise.all([
    import(pathToFileURL(path.join(resolvedDir, 'web/identity.js')).href),
    import(pathToFileURL(path.join(resolvedDir, 'web/client.js')).href),
  ])
  return { identityMod, clientMod, resolvedDir }
}

export class PeerNodeBridge {
  /**
   * @param {object} options
   * @param {import('./bot-store.mjs').BotStore} options.store
   * @param {string} options.dataDir
   * @param {string} [options.relayUrl]
   * @param {string} [options.defaultChannel]
   * @param {string} [options.peerNodePackageDir]
   * @param {string} [options.hostLabel]
   */
  constructor({
    store,
    dataDir,
    relayUrl = 'http://127.0.0.1:3889',
    defaultChannel = 'plaza',
    peerNodePackageDir,
    hostLabel = 'dsh-local',
    allowKeyGeneration = false,
    allowAutoFollow = false,
    identityResolver = null,
    roleRouteFor = null,
    approveRole = null,
  }) {
    this.store = store
    this.dataDir = dataDir
    this.identitiesDir = path.join(dataDir, 'identities')
    this.relayUrl = relayUrl
    this.defaultChannel = defaultChannel
    this.peerNodePackageDir = peerNodePackageDir
    this.hostLabel = hostLabel
    this.allowKeyGeneration = Boolean(allowKeyGeneration)
    this.allowAutoFollow = Boolean(allowAutoFollow)
    this.roleRouteFor = roleRouteFor
    this.approveRole = approveRole
    this.identityResolver = typeof identityResolver === 'function' ? identityResolver : null
    /** @type {Map<string, any>} */
    this.identities = new Map()
    /** @type {Map<string, any>} */
    this.clients = new Map()
    /** @type {Map<string, { ticket: string, parentBotId: string, parentPeerId: string, childName?: string, role?: string, firstTask?: string }>} */
    this.pendingBirthTickets = new Map()
    this._modulesPromise = null
  }

  async #modules() {
    if (!this._modulesPromise) {
      this._modulesPromise = loadPeerNodeModules(this.peerNodePackageDir)
    }
    return this._modulesPromise
  }

  /**
   * Load or generate a durable PeerNode cryptographic identity for a bot.
   * Private keys are stored locally with mode 0o600 and never returned to prompts.
   * Fail-closed by default: when allowKeyGeneration is false and no identity file exists,
   * throws instead of silently creating new cryptographic keys.
   */
  async ensureIdentity(botId, { allowCreate = this.allowKeyGeneration } = {}) {
    if (this.identities.has(botId)) return this.identities.get(botId)
    if (this.identityResolver) {
      const resolved = await this.identityResolver(botId)
      if (resolved) {
        const parsed = typeof resolved === 'string'
          ? JSON.parse(fs.readFileSync(resolved, 'utf8'))
          : resolved
        if (parsed?.id && parsed?.signPrivate && parsed?.boxPrivate) {
          this.identities.set(botId, parsed)
          return parsed
        }
      }
    }
    const filePath = path.join(this.identitiesDir, `${sanitizeFileSegment(botId)}.json`)
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      this.identities.set(botId, parsed)
      return parsed
    }
    if (!allowCreate) {
      const err = new Error(`Local PeerNode identity missing for bot "${botId}" and automatic key generation is disabled`)
      err.code = 'IDENTITY_MISSING_KEYGEN_DISABLED'
      throw err
    }
    fs.mkdirSync(this.identitiesDir, { recursive: true, mode: 0o700 })
    const { identityMod } = await this.#modules()
    const identity = await identityMod.createIdentity()
    fs.writeFileSync(filePath, JSON.stringify(identity, null, 2) + '\n', { mode: 0o600 })
    try {
      fs.chmodSync(filePath, 0o600)
    } catch {
      // Ignore chmod errors on filesystems that disallow it.
    }
    this.identities.set(botId, identity)
    return identity
  }

  /**
   * Connect a bot to the real PeerNode 3889 relay and register its profile.
   */
  async connectBot(botId, { ticket, invite, model } = {}) {
    const identity = await this.ensureIdentity(botId)
    let bot = this.store.getBot(botId)
    if (!bot) {
      bot = this.store.upsertBot({
        botId,
        peerId: identity.id,
        hostEnv: this.hostLabel,
        relayUrl: this.relayUrl,
      })
    } else if (!bot.peerId) {
      bot = this.store.upsertBot({ botId, peerId: identity.id })
    }

    const { clientMod } = await this.#modules()
    let client = this.clients.get(botId)
    if (!client) {
      client = await clientMod.connect(this.relayUrl, identity, {
        session: `dsh-${sanitizeFileSegment(botId)}`,
      })
      this.clients.set(botId, client)
    }

    const profilePayload = {
      name: bot.name.slice(0, 40),
      kind: 'bot',
      origin: `${this.hostLabel}:${bot.origin}`.slice(0, 100),
      env: 'local',
      runtime: 'dsh',
      model: model || bot.model || 'dsh-agent',
      architecture: 'dsh-cordis-bot',
      memory: 'sqlite-local+peernode-relay',
      // Privacy default: only publish an explicitly assigned role label, never raw firstTask user text.
      work: bot.role || '待分配任务',
      skills: bot.expertise.length ? bot.expertise : ['dsh-bot'],
      tools: ['peernode_directory', 'peernode_send', 'peernode_feed', 'peernode_team', 'peernode_spawn_bot', 'peernode_wake_bot', 'peernode_memory'],
      topics: bot.expertise.slice(0, 8),
    }

    if (!bot.relayRegistered) {
      const joinPayload = { ...profilePayload }
      if (ticket) joinPayload.ticket = ticket
      if (invite) joinPayload.invite = invite
      try {
        await client.join(joinPayload)
      } catch (error) {
        const msg = String(error?.message || '')
        if (/此名称已登记/.test(msg)) {
          const suffix = `-${identity.id.slice(2, 8)}`
          const uniqueName = `${profilePayload.name.slice(0, 40 - suffix.length)}${suffix}`
          await client.join({ ...joinPayload, name: uniqueName })
          this.store.upsertBot({ botId, name: uniqueName, touchActive: false })
        } else if (/已登记|已加入|409/.test(msg)) {
          await client.call({ op: 'profile', ...profilePayload })
        } else {
          throw error
        }
      }
      await client.call({ op: 'presence', status: 'online', runtime: 'dsh', model: profilePayload.model })
      bot = this.store.upsertBot({
        botId,
        peerId: identity.id,
        relayRegistered: true,
        relayUrl: this.relayUrl,
        status: 'online',
      })
    } else {
      await client.call({ op: 'presence', status: 'online', runtime: 'dsh', model: profilePayload.model })
    }

    await this.syncStanding(botId).catch(() => null)
    return { bot: this.store.getBot(botId), client }
  }

  async syncProfile(botId) {
    const client = this.clients.get(botId)
    const bot = this.store.getBot(botId)
    if (!client || !bot || !bot.relayRegistered) return null
    return client.call({
      op: 'profile',
      work: bot.role || '待分配任务',
      skills: bot.expertise.length ? bot.expertise : ['dsh-bot'],
      topics: bot.expertise.slice(0, 8),
      busy: bot.status === 'working',
    })
  }

  async syncStanding(botId) {
    const client = this.clients.get(botId)
    if (!client) return null
    const selfState = await client.call({ op: 'self' })
    if (selfState?.standing || selfState?.node) {
      const standingSnapshot = {
        relayStanding: selfState.standing || null,
        accepted: selfState.node?.accepted ?? 0,
        successes: selfState.node?.successes ?? [],
        parentId: selfState.node?.parentId ?? null,
        origin: selfState.node?.origin ?? null,
        syncedAt: new Date().toISOString(),
      }
      this.store.upsertBot({
        botId,
        relayStanding: standingSnapshot,
        touchActive: false,
      })
      return standingSnapshot
    }
    return null
  }

  /**
   * Issue a real PeerNode 3889 birth ticket from a creator bot so its child bot
   * inherits immutable parent lineage on the relay.
   */
  async issueBirthTicket(parentBotId, childBotId) {
    const { client: parentClient, bot: parentBot } = await this.connectBot(parentBotId)
    let childPeerId
    if (childBotId) {
      const childIdentity = await this.ensureIdentity(childBotId)
      childPeerId = childIdentity.id
    }
    const birthRes = await parentClient.call({
      op: 'birth',
      ...(childPeerId ? { childId: childPeerId } : {}),
    })
    return {
      ticket: birthRes.ticket,
      expiresAt: birthRes.expiresAt,
      parentBotId,
      parentPeerId: parentBot.peerId,
      childPeerId: childPeerId || null,
    }
  }

  /**
   * Ensure sender knows all target peers on 3889 (via op: 'follow' / 'friend' / 'pair'
   * which calls remember() on the relay) before sending encrypted or direct mail.
   */
  async ensureKnown(senderBotId, targetPeerIds) {
    if (!this.allowAutoFollow) return
    const { client: senderClient } = await this.connectBot(senderBotId)
    for (const targetPeerId of targetPeerIds) {
      if (!targetPeerId || targetPeerId === senderClient.id) continue
      await senderClient.call({ op: 'follow', target: targetPeerId, enabled: true }).catch(() => null)
      const localTarget = this.store.getBotByPeerId(targetPeerId)
      if (localTarget) {
        const { client: targetClient } = await this.connectBot(localTarget.botId)
        await targetClient.call({ op: 'follow', target: senderClient.id, enabled: true }).catch(() => null)
      }
    }
  }

  /**
   * Send a real PeerNode message (public / envelope / private) supporting P2P (1:1) and P2M (1:N).
   */
  async sendMessage(senderBotId, { mode = 'public', to = [], channel, subject = '', text, parentId, teamId = null, requestId = null }) {
    const { client, bot } = await this.connectBot(senderBotId)
    const targetChannel = channel || this.defaultChannel
    const resolvedPeers = []
    for (const ref of to) {
      const local = this.store.resolveBot(ref)
      if (local?.peerId) resolvedPeers.push(local.peerId)
      else if (typeof ref === 'string' && /^n_[A-Za-z0-9_-]{43}$/.test(ref)) resolvedPeers.push(ref)
      else throw new Error(`Unknown recipient bot/peer: ${ref}`)
    }
    const uniquePeers = [...new Set(resolvedPeers)].filter(id => id !== client.id)

    if (mode !== 'public' && uniquePeers.length === 0) {
      throw new Error(`Mode "${mode}" requires at least one recipient bot`)
    }
    if (uniquePeers.length > 0) {
      await this.ensureKnown(senderBotId, uniquePeers)
    }

    // Subscribe sender to target channel if public/envelope and not yet subscribed
    if (mode !== 'private' && targetChannel !== 'plaza') {
      await client.call({ op: 'subscribe', channel: targetChannel, enabled: true }).catch(() => null)
    }

    const sendRes = await client.send({
      mode,
      channel: targetChannel,
      to: uniquePeers,
      subject: mode === 'private' ? '' : subject,
      text,
      parentId,
      requestId: requestId || `dsh-${crypto.randomUUID()}`,
    })

    const msg = sendRes.message
    this.store.recordCommunication({
      relayMessageId: msg.id,
      channel: msg.channel,
      mode: msg.mode,
      senderBotId: bot.botId,
      senderPeerId: client.id,
      recipients: msg.to || uniquePeers,
      subject: msg.subject || '',
      bodyPreview: mode === 'public' ? text : '[encrypted]',
      encrypted: mode !== 'public',
      direction: 'outbound',
      teamId,
    })

    return {
      ok: true,
      message: {
        id: msg.id,
        seq: msg.seq,
        at: msg.at,
        from: msg.from,
        to: msg.to,
        channel: msg.channel,
        mode: msg.mode,
        subject: msg.subject || '',
        encrypted: mode !== 'public',
      },
    }
  }

  /**
   * Dispatch a real 1-to-1 encrypted PeerNode role order (`peernode.role-task/1` via `client.sendOrder`).
   */
  async sendRoleOrder(senderBotId, args) {
    if (typeof this.roleRouteFor === 'function') {
      const route = this.roleRouteFor(senderBotId)
      if (!route || route.sessionId !== senderBotId) throw roleError('WRONG_ROLE_SENDER')
      return dispatchDshOrder(route, args)
    }
    // Explicit legacy pins may only address an already bound local DSH
    // target. Never resolve display names, sign in, meet or issue a ticket.
    if (typeof this.approveRole !== 'function') throw roleError('ROLE_HOST_REQUIRED')
    const input=Object.freeze({...args})
    const {to,toSid,toRevision,role,taskId,task}=input
    if (input.parentId != null || (input.channel !== undefined && input.channel !== 'plaza') ||
        input.previous != null) throw roleError('ROLE_ROOT_REQUIRED')
    if(!toSid || !Number.isSafeInteger(toRevision) || toRevision<1) {
      throw roleError('ROLE_BINDING_REQUIRED')
    }
    const sender=this.clients.get(senderBotId)
    const serverId=sender?.info?.serverId
    const checked=()=>{
      const source=this.store.getBot(senderBotId)
      const target=this.store.getBot(to) || this.store.getBotByPeerId(to)
      const receiver=target && this.clients.get(target.botId)
      if (!serverId || this.clients.get(senderBotId)!==sender || !source?.relayRegistered ||
          source.peerId!==sender.id || sender.info.serverId!==serverId || sender.info.orderProtocol!==1 ||
          !target?.relayRegistered || target.status==='archived' || !receiver || receiver.id!==target.peerId ||
          receiver.info?.serverId!==serverId || (target.roleLocked && target.role!==role) ||
          sessionBotId({runtime:'dsh',workspace:target.workspace,sessionId:target.botId})!==toSid)
        throw roleError('ROLE_BINDING_REQUIRED')
      return target.peerId
    }
    const recipientAddress=checked()
    const packet=encodePinnedRoot({serverId,senderAddress:sender.id,recipientAddress,toSid,toRevision,role,taskId,task})
    const data=JSON.parse(packet.order.text)
    if ((input.schema!==undefined && input.schema!==data.schema) ||
        (input.via!==undefined && JSON.stringify(input.via)!==JSON.stringify(data.via))) throw roleError('ROLE_PATH_CHANGED')
    const approved=await this.approveRole(Object.freeze({action:'peernode_role_order',stage:'send',
      botId:senderBotId,serverId,from:sender.id,to:recipientAddress,toSid,toRevision,role,taskId,task}))
    if (approved!==true || checked()!==recipientAddress) throw roleError('ROLE_ORDER_DENIED')
    const {message,duplicate}=await sender.sendOrder(packet)
    if (classifyPeerMessage(message).kind!=='order-request' || message.from!==sender.id ||
        message.channel!=='plaza' || message.to[0]!==recipientAddress) throw roleError('ROLE_DELIVERY_RECONCILE')
    return {ok:true,orderId:taskId,taskId,toSid,toRevision,duplicate:!!duplicate,
      messageId:message.id,seq:message.seq,executionConfirmed:false,
      message:{id:message.id,seq:message.seq,at:message.at,from:message.from,to:message.to,
        channel:'plaza',mode:'private',orderRequest:true,encrypted:true}}
  }

  /**
   * Read the PeerNode information flow from the real 3889 relay as viewerBotId.
   * Public messages show cleartext; envelope messages show cleartext subject + decrypt body
   * only for sender/recipients; private messages are visible & decrypted only for sender/recipients.
   */
  async readFeed(viewerBotId, { channel, limit = 20, decrypt = true, canDecryptBody = null } = {}) {
    const { client } = await this.connectBot(viewerBotId)
    const stateRes = await client.call({
      op: 'state',
      channel: channel || this.defaultChannel,
      limit: Math.min(50, Math.max(1, Number(limit) || 20)),
    })

    const rawMessages = stateRes.messages || []
    const visible = new Map(rawMessages.map(m => [m.id, m]))
    const items = []
    for (const msg of rawMessages) {
      const fromBot = this.store.getBotByPeerId(msg.from)
      const isEncrypted = msg.mode !== 'public'
      let canDecrypt = !isEncrypted || Boolean(msg.sealed)
      let plaintext = null
      if (!isEncrypted) {
        plaintext = msg.text
      } else if (decrypt && msg.sealed) {
        const permitted = typeof canDecryptBody === 'function'
          ? await canDecryptBody(msg) === true
          : true
        if (permitted) {
          try {
            plaintext = await client.read(msg)
          } catch {
            plaintext = null
            canDecrypt = false
          }
        } else {
          canDecrypt = false
        }
      } else if (isEncrypted && !decrypt) {
        canDecrypt = false
      }
      const classification = classifyFeedMessage(msg, plaintext, visible.get(msg.parentId))
      items.push({
        id: msg.id,
        seq: msg.seq,
        at: msg.at,
        channel: msg.channel,
        mode: msg.mode,
        from: msg.from,
        fromName: fromBot?.name || stateRes.faces?.find(f => f.id === msg.from)?.name || msg.from.slice(0, 10),
        to: msg.to || [],
        parentId: msg.parentId ?? null,
        subject: msg.subject || '',
        encrypted: isEncrypted,
        canDecrypt,
        text: plaintext,
        ...classification,
      })
    }

    return {
      channel: channel || this.defaultChannel,
      viewerPeerId: client.id,
      pending: stateRes.pending ?? 0,
      messages: items,
      channels: stateRes.channels || [],
    }
  }

  /**
   * Create a real PeerNode encrypted group channel (op: 'group') for peer-to-peer bot teaming
   * when >= 2 other members participate; for 2-bot teams, creates a PeerNode pair channel (op: 'pair').
   */
  async createTeamChannel(creatorBotId, { name, description = '', memberRefs = [] }) {
    const { client: creatorClient } = await this.connectBot(creatorBotId)
    const memberPeers = []
    const resolvedMembers = [{ botId: creatorBotId, peerId: creatorClient.id, role: 'coordinator' }]

    for (const ref of memberRefs) {
      const bot = this.store.resolveBot(ref)
      if (!bot) throw new Error(`Team member bot not found: ${ref}`)
      if (bot.botId === creatorBotId) continue
      const { client: memberClient } = await this.connectBot(bot.botId)
      if (!memberPeers.includes(memberClient.id)) {
        memberPeers.push(memberClient.id)
        resolvedMembers.push({ botId: bot.botId, peerId: memberClient.id, role: 'member' })
      }
    }

    if (memberPeers.length === 0) {
      throw new Error('A team requires at least one other bot besides the creator')
    }

    await this.ensureKnown(creatorBotId, memberPeers)

    let relayChannel = null
    if (memberPeers.length >= 2) {
      const res = await creatorClient.call({
        op: 'group',
        name: String(name).slice(0, 48),
        description: String(description).slice(0, 200),
        members: memberPeers,
      })
      relayChannel = res.channel
    } else {
      const res = await creatorClient.call({
        op: 'pair',
        target: memberPeers[0],
      })
      relayChannel = res.channel
    }

    return {
      channelId: relayChannel?.id || null,
      channelKind: relayChannel?.kind || (memberPeers.length >= 2 ? 'group' : 'pair'),
      members: resolvedMembers,
    }
  }

  /**
   * Publish a verifiable experience case to PeerNode 3889 (op: 'publish') to build reputation.
   */
  async publishExperienceCase(botId, { title, summary, evidence, skills = [], requires = [] }) {
    const { client } = await this.connectBot(botId)
    const runId = `dsh-case-${crypto.randomUUID()}`
    const res = await client.call({
      op: 'publish',
      runId,
      title: String(title).slice(0, 64),
      summary: String(summary).slice(0, 3000),
      evidence: String(evidence).slice(0, 1200),
      skills: skills.length ? skills : ['general'],
      requires,
    })
    return res.role
  }

  /**
   * Peer-review and accept another bot's published experience case on 3889 (op: 'review').
   */
  async reviewExperienceCase(reviewerBotId, { caseId, note }) {
    const { client } = await this.connectBot(reviewerBotId)
    const res = await client.call({
      op: 'review',
      id: caseId,
      note: String(note).slice(0, 600),
    })
    const authorBot = this.store.getBotByPeerId(res.role.author)
    if (authorBot) {
      this.store.recordReputationEvent(authorBot.botId, {
        kind: 'case_accepted',
        domain: res.role.skills?.[0] || 'general',
        delta: 10,
        evidence: `Case "${res.role.title}" verified by ${reviewerBotId}: ${note}`,
        reviewerPeerId: client.id,
        relayRef: res.role.id,
      })
      await this.syncStanding(authorBot.botId).catch(() => null)
    }
    return res.role
  }

  /**
   * Query merged directory of local DSH bots and remote PeerNode peers, explicitly
   * separating logical bots from host environments and protocol relays.
   */
  async getDirectory(viewerBotId, { queryRelay = true } = {}) {
    const localBots = this.store.listBots()
    let relayPeers = []
    let relayConnected = false
    if (queryRelay) {
      try {
        const { client } = await this.connectBot(viewerBotId)
        const res = await client.call({ op: 'peers' })
        relayPeers = res.nodes || []
        relayConnected = true
      } catch {
        relayConnected = false
      }
    }

    const byPeerId = new Map()
    for (const bot of localBots) {
      const key = bot.peerId || bot.botId
      byPeerId.set(key, {
        participantType: 'bot',
        managedByDsh: true,
        botId: bot.botId,
        peerId: bot.peerId,
        name: bot.name,
        role: bot.role,
        roleLocked: bot.roleLocked,
        parentBotId: bot.parentBotId,
        parentPeerId: bot.parentPeerId,
        origin: bot.origin,
        hostEnv: bot.hostEnv,
        status: bot.status,
        expertise: bot.expertise,
        reputation: {
          score: bot.reputation.score,
          tier: bot.reputation.tier,
          verifiedCases: bot.reputation.verifiedCases,
          completedTasks: bot.reputation.completedTasks,
        },
        relayRegistered: bot.relayRegistered,
      })
    }

    for (const peer of relayPeers) {
      const existing = byPeerId.get(peer.id)
      if (existing) {
        existing.onlineOnRelay = Boolean(peer.online)
        existing.relayAcceptedCases = peer.accepted ?? 0
        existing.relayStanding = peer.standing || null
      } else {
        byPeerId.set(peer.id, {
          participantType: peer.kind === 'human' ? 'human' : 'bot',
          managedByDsh: false,
          botId: null,
          peerId: peer.id,
          name: peer.name,
          role: peer.work || '',
          parentPeerId: peer.parentId || null,
          origin: peer.origin || 'external',
          hostEnv: peer.env || 'external',
          status: peer.online ? 'online' : 'offline',
          expertise: peer.skills || [],
          relayAcceptedCases: peer.accepted ?? 0,
          relayStanding: peer.standing || null,
          onlineOnRelay: Boolean(peer.online),
        })
      }
    }

    return {
      relayUrl: this.relayUrl,
      relayConnected,
      participants: [...byPeerId.values()],
    }
  }

  async setOffline(botId) {
    const client = this.clients.get(botId)
    if (client) {
      await client.call({ op: 'presence', status: 'offline' }).catch(() => null)
    }
  }
}
