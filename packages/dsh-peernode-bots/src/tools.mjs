/**
 * Registers PeerNode Multi-Bot tools onto DSH's `ctx.tools` service.
 *
 * Design rules:
 * - Zero overlap with DSH built-in `team_task_*`, `subagent`, `list_agents`, `send_message`.
 * - Zero overlap with PeerNode Codex adapter (`adapters/codex`).
 * - Reuses DSH `ctx.agentTeams`, `ctx.subagents`, and `ctx.sessionController` when present.
 * - Never creates credentials, webhooks, or elevates permissions.
 */

function resolveCallerBotId(exec, store, ctx) {
  const agent = exec?.agent
  const botId = agent?.session?.id || agent?.id || exec?.sessionId
  if (!botId || agent?.id !== botId || agent.session?.id !== botId ||
      ctx.agents?.get(botId) !== agent || ctx.sessions?.get(botId) !== agent.session)
    throw new Error('WRONG_DSH_AGENT')
  if (!store.getBot(botId)) {
    store.upsertBot({
      botId,
      name: agent?.name || `bot-${String(botId).slice(-6)}`,
      status: 'idle',
      workspace: agent.session.header?.cwd || agent.session.cwd || '',
    })
  }
  return { botId, agent }
}

function makeTool({ name, description, parameters, execute, render }) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: render || ((_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }]),
    },
    execute,
  }
}

export function registerPeerNodeTools(ctx, {
  store,
  bridge,
  config,
  spawnChildBot,
  wakeExistingBot,
  assertAuthorized,
  isAuthorized,
}) {
  const disposers = []
  const directoryToolName = config.coreToolOwnership === 'core' ? 'dsh_peernode_directory' : 'peernode_directory'
  const teamToolName = config.coreToolOwnership === 'core' ? 'dsh_peernode_team' : 'peernode_team'

  // 1. directory (dsh_peernode_directory by default so core owns peernode_directory)
  disposers.push(ctx.tools.register(makeTool({
    name: directoryToolName,
    description: 'List PeerNode Bots (local DSH bots and remote PeerNode peers) with their peerId, role, immutable parent lineage, reputation tier, expertise, and online status.',
    parameters: {
      type: 'object',
      properties: {
        includeOffline: {
          type: 'boolean',
          description: 'Include sleeping/offline bots in results (default true).',
        },
        queryRelay: {
          type: 'boolean',
          description: 'Also query live PeerNode 3889 relay peers (requires authorization; default false).',
        },
      },
      additionalProperties: false,
    },
    async execute(args = {}, exec) {
      const { botId } = resolveCallerBotId(exec, store, ctx)
      const wantRelay = args.queryRelay === true
      if (wantRelay) {
        await assertAuthorized({ action: directoryToolName, stage: 'relay_query', botId })
      }
      const dir = await bridge.getDirectory(botId, { queryRelay: wantRelay })
      const includeOffline = args.includeOffline !== false
      const participants = includeOffline
        ? dir.participants
        : dir.participants.filter(p => p.status === 'online' || p.status === 'working' || p.onlineOnRelay)
      return {
        callerBotId: botId,
        relayUrl: dir.relayUrl,
        relayConnected: dir.relayConnected,
        count: participants.length,
        participants,
      }
    },
  })))

  // 2. peernode_send
  disposers.push(ctx.tools.register(makeTool({
    name: 'peernode_send',
    description: 'Send a real PeerNode message (P2P 1:1 or P2M 1:N) in public (cleartext), envelope (cleartext subject + JWE-encrypted body), or private (fully JWE-encrypted) mode.',
    parameters: {
      type: 'object',
      required: ['mode', 'text'],
      properties: {
        mode: {
          type: 'string',
          enum: ['public', 'envelope', 'private'],
          description: 'public=cleartext in channel; envelope=cleartext subject + encrypted body; private=fully encrypted.',
        },
        to: {
          type: 'array',
          items: { type: 'string' },
          description: 'Recipient bot names, botIds, or PeerNode n_... peerIds (required for envelope/private; supports 1 or many for P2P/P2M).',
        },
        channel: {
          type: 'string',
          description: 'Target PeerNode channel ID or name (defaults to plaza).',
        },
        subject: {
          type: 'string',
          description: 'Cleartext subject/cover (required for envelope; must be omitted for private).',
        },
        text: {
          type: 'string',
          description: 'Message body (1 to 8000 characters).',
        },
        parentId: {
          type: 'string',
          description: 'Optional PeerNode message ID to reply to.',
        },
        teamId: {
          type: 'string',
          description: 'Optional teamId if sending within a peer-to-peer bot team.',
        },
        requestId: {
          type: 'string',
          description: 'Optional idempotent requestId for the relay message.',
        },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { botId } = resolveCallerBotId(exec, store, ctx)
      let channel = args.channel
      let recipients = Array.isArray(args.to) ? args.to : []
      if (args.teamId) {
        const team = store.getTeam(args.teamId)
        if (!team) throw new Error(`Team not found: ${args.teamId}`)
        if (!team.members.some(m => m.botId === botId)) {
          throw new Error(`Bot ${botId} is not a member of team ${args.teamId}`)
        }
        if (!channel && team.channelId) channel = team.channelId
        if (recipients.length === 0 && args.mode !== 'public') {
          recipients = team.members
            .filter(m => m.botId !== botId)
            .map(m => m.peerId || m.botId)
        }
      }
      await assertAuthorized({
        action: 'peernode_send',
        botId,
        mode: args.mode,
        to: recipients,
        channel: channel || config.defaultChannel,
        teamId: args.teamId || null,
      })
      return bridge.sendMessage(botId, {
        mode: args.mode,
        to: recipients,
        channel,
        subject: args.subject || '',
        text: args.text,
        parentId: args.parentId,
        teamId: args.teamId || null,
        requestId: args.requestId || null,
      })
    },
  })))

  // 3. peernode_role_order — 1-to-1 encrypted PeerNode role order (peernode.role-task/1 via sendOrder)
  disposers.push(ctx.tools.register(makeTool({
    name: 'peernode_role_order',
    description: 'Dispatch a 1-to-1 encrypted PeerNode role order (peernode.role-task/1 via relay sendOrder) to a specific Bot.',
    parameters: {
      type: 'object',
      required: ['to', 'taskId', 'role', 'task'],
      properties: {
        to: {
          type: 'string',
          description: 'Exact verified native session ID, core sid or signed PeerNode address.',
        },
        taskId: {
          type: 'string',
          description: 'Stable order/task ID (1-48 alphanumeric, underscore, or hyphen characters).',
        },
        role: {
          type: 'string',
          description: 'Target role short label (max 96 chars).',
        },
        task: {
          type: 'string',
          description: 'Approved short task description (max 96 chars).',
        },
        toSid: {
          type: 'string',
          description: 'Optional target sid for cross-check.',
        },
        toRevision: {
          type: 'integer',
          description: 'Optional target role revision.',
        },
        channel: {
          type: 'string',
          description: 'Relay channel (default plaza).',
        },
        parentId: {
          type: 'string',
          description: 'Optional parent message ID.',
        },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { botId } = resolveCallerBotId(exec, store, ctx)
      const input = Object.freeze({ ...args })
      if (typeof bridge.roleRouteFor === 'function' || !config.authorize) {
        await assertAuthorized({ action: 'peernode_role_order', stage:'route', botId,
          to:input.to, toSid:input.toSid, toRevision:input.toRevision,
          taskId:input.taskId, role:input.role, task:input.task })
      }
      resolveCallerBotId(exec, store, ctx)
      return bridge.sendRoleOrder(botId, input)
    },
  })))

  // 4. peernode_feed — Authorized viewers decrypt and view P2P/P2M encrypted message content;
  // SDK receipts are explicitly distinguished from genuine Agent replies.
  disposers.push(ctx.tools.register(makeTool({
    name: 'peernode_feed',
    description: 'Read the PeerNode information flow from the relay. Authorized viewers decrypt and see P2P/P2M encrypted message content; unauthorized viewers never receive plaintext. Distinguishes SDK receipts from genuine Agent replies.',
    parameters: {
      type: 'object',
      properties: {
        channel: {
          type: 'string',
          description: 'Channel ID or name to inspect (defaults to plaza).',
        },
        limit: {
          type: 'integer',
          description: 'Max messages to fetch (1..50, default 20).',
        },
        decrypt: {
          type: 'boolean',
          description: 'Decrypt authorized sealed messages for this bot (default true).',
        },
      },
      additionalProperties: false,
    },
    async execute(args = {}, exec) {
      const { botId } = resolveCallerBotId(exec, store, ctx)
      const targetChannel = args.channel || config.defaultChannel
      await assertAuthorized({
        action: 'peernode_feed',
        stage: 'index',
        botId,
        channel: targetChannel,
      })
      return bridge.readFeed(botId, {
        channel: targetChannel,
        limit: args.limit,
        decrypt: args.decrypt !== false,
        canDecryptBody: (msg) => isAuthorized({
          action: 'peernode_feed',
          stage: 'body',
          botId,
          channel: msg.channel,
          messageId: msg.id,
          mode: msg.mode,
          from: msg.from,
          to: msg.to,
        }),
      })
    },
  })))

  // 5. team (dsh_peernode_team by default so core owns peernode_team)
  // Enforces per-member consent (invite -> accept/decline/leave/withdraw) before creating
  // any PeerNode group/pair channel, and never auto-announces without explicit config + flag.
  disposers.push(ctx.tools.register(makeTool({
    name: teamToolName,
    description: 'Form or manage peer-to-peer Bot teams (distinct from immutable creator/child lineage) with per-member consent (create/invite/accept/decline/leave/withdraw), optional PeerNode encrypted channel activation, and DSH native agentTeams task sync.',
    parameters: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'list', 'invite', 'accept', 'decline', 'leave', 'withdraw', 'activate_channel', 'sync_dsh_task'],
          description: 'list=view teams/invitations & DSH team board; create=create local team (optional initial invitations, no unilateral channel/announcement); invite/accept/decline/leave/withdraw=per-member consent workflow; activate_channel=create PeerNode group/pair channel for accepted members; sync_dsh_task=sync task to DSH agentTeams.',
        },
        name: {
          type: 'string',
          description: 'Team name (required for create).',
        },
        purpose: {
          type: 'string',
          description: 'Shared team objective (for create).',
        },
        members: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional other Bot names, botIds, or peerIds to send pending invitations to (requires each member to accept).',
        },
        member: {
          type: 'string',
          description: 'Target Bot name, botId, or peerId (for invite).',
        },
        requestId: {
          type: 'string',
          description: 'Stable idempotency ID (for invite).',
        },
        invitationId: {
          type: 'string',
          description: 'Invitation ID (for accept/decline/leave/withdraw).',
        },
        announce: {
          type: 'boolean',
          description: 'Send a private formation notice in the team channel after activate_channel (requires allowTeamAnnouncements=true; default false).',
        },
        teamId: {
          type: 'string',
          description: 'Existing teamId (for invite/activate_channel/sync_dsh_task).',
        },
        subject: {
          type: 'string',
          description: 'Shared task title (for sync_dsh_task).',
        },
        description: {
          type: 'string',
          description: 'Shared task acceptance criteria (for sync_dsh_task).',
        },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { botId, agent } = resolveCallerBotId(exec, store, ctx)

      if (args.action === 'list') {
        const teams = store.listTeamsForBot(botId)
        const invitations = store.listInvitationsForBot(botId)
        let dshBoard = { enabled: false, tasks: [] }
        if (ctx.agentTeams && agent) {
          try {
            const enabled = ctx.agentTeams.isEnabled(agent)
            dshBoard = {
              enabled,
              tasks: enabled ? ctx.agentTeams.listTasks(agent) : [],
            }
          } catch {
            dshBoard = { enabled: false, tasks: [] }
          }
        }
        return {
          botId,
          relationshipNote: 'Teams are voluntary peer-to-peer collaborations and remain separate from immutable creator/child lineage.',
          teams,
          invitations,
          dshAgentTeams: dshBoard,
        }
      }

      if (args.action === 'create') {
        if (!args.name) throw new Error('Team name is required')
        await assertAuthorized({ action: teamToolName, stage: 'create', botId, name: args.name })
        const creator = store.getBot(botId)
        const team = store.createTeam({
          name: args.name,
          purpose: args.purpose || '',
          channelId: null,
          dshLeadBotId: botId,
          createdByBotId: botId,
          members: [{ botId, peerId: creator?.peerId || null, role: 'coordinator' }],
        })

        const memberRefs = Array.isArray(args.members) ? args.members : []
        const pendingInvitations = []
        for (let i = 0; i < memberRefs.length; i += 1) {
          const target = store.resolveBot(memberRefs[i])
          if (!target) throw new Error(`Team member bot not found: ${memberRefs[i]}`)
          if (target.botId === botId) continue
          const inv = store.inviteTeamMember({
            teamId: team.teamId,
            inviterBotId: botId,
            inviteeBotId: target.botId,
            requestId: `${team.teamId}-init-${i}-${target.botId}`,
          })
          pendingInvitations.push(inv)
        }
        return {
          ok: true,
          relationshipType: 'peer_team',
          channelActivated: false,
          announced: false,
          team,
          pendingInvitations,
        }
      }

      if (args.action === 'invite') {
        if (!args.teamId || !args.member || !args.requestId) {
          throw new Error('teamId, member, and requestId are required for invite')
        }
        const target = store.resolveBot(args.member)
        if (!target) throw new Error(`Team member bot not found: ${args.member}`)
        await assertAuthorized({
          action: teamToolName,
          stage: 'invite',
          botId,
          teamId: args.teamId,
          inviteeBotId: target.botId,
        })
        const invitation = store.inviteTeamMember({
          teamId: args.teamId,
          inviterBotId: botId,
          inviteeBotId: target.botId,
          requestId: args.requestId,
        })
        return { ok: true, invitation }
      }

      if (['accept', 'decline', 'leave', 'withdraw'].includes(args.action)) {
        if (!args.invitationId) throw new Error(`invitationId is required for ${args.action}`)
        await assertAuthorized({
          action: teamToolName,
          stage: args.action,
          botId,
          invitationId: args.invitationId,
        })
        const result = store.respondToInvitation({
          invitationId: args.invitationId,
          actorBotId: botId,
          action: args.action,
        })
        return {
          ok: true,
          ...result,
          team: store.getTeam(result.invitation.teamId),
        }
      }

      if (args.action === 'activate_channel') {
        if (!args.teamId) throw new Error('teamId is required for activate_channel')
        const team = store.getTeam(args.teamId)
        if (!team) throw new Error(`Team not found: ${args.teamId}`)
        if (!team.members.some(m => m.botId === botId)) {
          throw new Error(`Bot ${botId} is not an accepted member of team ${args.teamId}`)
        }
        const acceptedOthers = team.members.filter(m => m.botId !== botId).map(m => m.botId)
        if (acceptedOthers.length === 0) {
          throw new Error('At least one invited member must accept before activating a PeerNode team channel')
        }
        await assertAuthorized({
          action: teamToolName,
          stage: 'activate_channel',
          botId,
          teamId: team.teamId,
          acceptedMembers: team.members.map(m => m.botId),
        })
        const relayGroup = await bridge.createTeamChannel(botId, {
          name: team.name,
          description: team.purpose || '',
          memberRefs: acceptedOthers,
        })
        for (const m of relayGroup.members) {
          store.addTeamMember(team.teamId, m)
        }
        const updatedTeam = store.setTeamChannel(team.teamId, relayGroup.channelId)
        let announced = false
        if (args.announce === true && config.allowTeamAnnouncements === true) {
          const peerRecipients = relayGroup.members
            .filter(m => m.botId !== botId && m.peerId)
            .map(m => m.peerId)
          if (relayGroup.channelId && peerRecipients.length > 0) {
            await bridge.sendMessage(botId, {
              mode: 'private',
              channel: relayGroup.channelId,
              to: peerRecipients,
              text: `Peer-to-peer team "${updatedTeam.name}" channel activated.`,
              teamId: updatedTeam.teamId,
            })
            announced = true
          }
        }
        return {
          ok: true,
          channelKind: relayGroup.channelKind,
          announced,
          team: updatedTeam,
        }
      }

      if (args.action === 'sync_dsh_task') {
        if (!args.teamId || !args.subject || !args.description) {
          throw new Error('teamId, subject, and description are required for sync_dsh_task')
        }
        const team = store.getTeam(args.teamId)
        if (!team) throw new Error(`Team not found: ${args.teamId}`)
        if (!team.members.some(m => m.botId === botId)) {
          throw new Error(`Bot ${botId} is not an accepted member of team ${args.teamId}`)
        }
        await assertAuthorized({
          action: teamToolName,
          stage: 'sync_dsh_task',
          botId,
          teamId: team.teamId,
          subject: args.subject,
        })
        let dshTask = null
        if (ctx.agentTeams && agent && ctx.agentTeams.isEnabled(agent)) {
          dshTask = await ctx.agentTeams.createTask(agent, {
            subject: args.subject,
            description: args.description,
          })
        }
        const peerRecipients = team.members
          .filter(m => m.botId !== botId && m.peerId)
          .map(m => m.peerId)
        let relayMsg = null
        if (team.channelId && peerRecipients.length > 0) {
          relayMsg = await bridge.sendMessage(botId, {
            mode: 'private',
            channel: team.channelId,
            to: peerRecipients,
            text: `[Team Task] ${args.subject}\n${args.description}${dshTask?.id ? `\nDSH Team Task ID: ${dshTask.id}` : ''}`,
            teamId: team.teamId,
          })
        }
        return {
          ok: true,
          teamId: team.teamId,
          dshTask,
          relayMessage: relayMsg?.message || null,
        }
      }

      throw new Error(`Unsupported ${teamToolName} action: ${args.action}`)
    },
  })))

  // 5. peernode_spawn_bot — Creator/child lineage with real PeerNode birth ticket
  disposers.push(ctx.tools.register(makeTool({
    name: 'peernode_spawn_bot',
    description: 'Spawn a new persistent child Bot with immutable creator/child lineage via a real PeerNode birth ticket, bind its first-task role, and dispatch the task through PeerNode.',
    parameters: {
      type: 'object',
      required: ['name', 'task'],
      properties: {
        name: {
          type: 'string',
          description: 'Short name for the child Bot (e.g. protocol-auditor).',
        },
        childBotId: {
          type: 'string',
          description: 'Optional pre-assigned child Bot ID (for reusing a pre-provisioned identity).',
        },
        role: {
          type: 'string',
          description: 'Explicit initial role (otherwise derived from first task and locked).',
        },
        task: {
          type: 'string',
          description: 'First task to assign to the child Bot (binds its role).',
        },
        expertise: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional initial domain expertise tags.',
        },
        dispatchMode: {
          type: 'string',
          enum: ['envelope', 'public', 'private'],
          description: 'PeerNode visibility mode for the task dispatch message (default envelope).',
        },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { botId, agent } = resolveCallerBotId(exec, store, ctx)
      return spawnChildBot({
        parentBotId: botId,
        parentAgent: agent,
        childBotId: args.childBotId,
        name: args.name,
        role: args.role,
        task: args.task,
        expertise: args.expertise || [],
        dispatchMode: args.dispatchMode || 'envelope',
      })
    },
  })))

  // 6. peernode_wake_bot — Wake an existing persistent Bot preserving memory & reputation
  disposers.push(ctx.tools.register(makeTool({
    name: 'peernode_wake_bot',
    description: 'Wake an existing persistent Bot (idle or sleeping) by name, botId, or peerId and deliver a follow-up task through PeerNode without creating a duplicate Bot.',
    parameters: {
      type: 'object',
      required: ['target', 'message'],
      properties: {
        target: {
          type: 'string',
          description: 'Target Bot name, botId, or PeerNode peerId.',
        },
        message: {
          type: 'string',
          description: 'Message or follow-up task to deliver.',
        },
        mode: {
          type: 'string',
          enum: ['envelope', 'private', 'public'],
          description: 'PeerNode message mode (default envelope).',
        },
        subject: {
          type: 'string',
          description: 'Optional cover subject for envelope/public mode.',
        },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { botId, agent } = resolveCallerBotId(exec, store, ctx)
      return wakeExistingBot({
        senderBotId: botId,
        senderAgent: agent,
        target: args.target,
        message: args.message,
        mode: args.mode || 'envelope',
        subject: args.subject,
      })
    },
  })))

  // 7. peernode_memory — Local context, expertise, checkpoints, and verifiable reputation cases
  disposers.push(ctx.tools.register(makeTool({
    name: 'peernode_memory',
    description: 'Manage this Bot\'s persistent memory, expertise, checkpoint (aligned with Codex {summary, next}), and experience-based reputation (including PeerNode publish_case / review_case).',
    parameters: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['record', 'search', 'checkpoint', 'record_experience', 'publish_case', 'review_case', 'reputation'],
          description: 'Operation to perform.',
        },
        kind: {
          type: 'string',
          enum: ['task', 'experience', 'lesson', 'expertise', 'context', 'decision'],
          description: 'Memory kind (for record/search).',
        },
        title: { type: 'string', description: 'Title for memory or experience case.' },
        content: { type: 'string', description: 'Body content for memory or summary for publish_case.' },
        evidence: { type: 'string', description: 'Verifiable evidence for record_experience or publish_case.' },
        domain: { type: 'string', description: 'Domain tag for reputation/experience.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Tags or skills.' },
        importance: { type: 'integer', description: 'Importance 1..5 (default 3).' },
        query: { type: 'string', description: 'Search keyword (for search).' },
        summary: { type: 'string', description: 'Checkpoint summary (max 1200 chars).' },
        next: { type: 'string', description: 'Checkpoint next step (max 400 chars).' },
        caseId: { type: 'string', description: 'PeerNode case ID to review (for review_case).' },
        note: { type: 'string', description: 'Peer review note (for review_case).' },
        limit: { type: 'integer', description: 'Max results for search.' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { botId } = resolveCallerBotId(exec, store, ctx)

      switch (args.action) {
        case 'record': {
          const memory = store.addMemory(botId, {
            kind: args.kind || 'experience',
            title: args.title || 'Recorded Memory',
            content: args.content || '',
            tags: args.tags || [],
            importance: args.importance || 3,
          })
          if (config.autoSyncProfile) {
            await bridge.syncProfile(botId).catch(() => null)
          }
          return { ok: true, memory }
        }

        case 'search': {
          const memories = store.searchMemories(botId, {
            query: args.query || '',
            kind: args.kind,
            limit: args.limit || 10,
          })
          return { botId, count: memories.length, memories }
        }

        case 'checkpoint': {
          const bot = store.updateCheckpoint(botId, {
            summary: args.summary ?? args.content ?? '',
            next: args.next ?? '',
          })
          return { ok: true, botId, checkpoint: bot.checkpoint }
        }

        case 'record_experience': {
          const event = store.recordReputationEvent(botId, {
            kind: 'task_completed',
            domain: args.domain || args.tags?.[0] || 'general',
            delta: 4,
            evidence: args.evidence || args.content || args.title || '',
          })
          if (args.title || args.content) {
            store.addMemory(botId, {
              kind: 'experience',
              title: args.title || `Completed ${event.domain} experience`,
              content: args.content || event.evidence,
              tags: [event.domain, ...(args.tags || [])],
              importance: 4,
            })
          }
          if (config.autoSyncProfile) {
            await bridge.syncProfile(botId).catch(() => null)
          }
          return { ok: true, event }
        }

        case 'publish_case': {
          await assertAuthorized({ action: 'peernode_memory', stage: 'publish_case', botId, title: args.title || '' })
          const published = await bridge.publishExperienceCase(botId, {
            title: args.title || 'Verified Experience',
            summary: args.content || args.summary || '',
            evidence: args.evidence || '',
            skills: args.tags?.length ? args.tags : [args.domain || 'general'],
          })
          store.recordReputationEvent(botId, {
            kind: 'case_published',
            domain: published.skills?.[0] || args.domain || 'general',
            delta: 3,
            evidence: `Published PeerNode case "${published.title}" (${published.id})`,
            relayRef: published.id,
          })
          return { ok: true, case: published, reputation: store.getReputation(botId) }
        }

        case 'review_case': {
          if (!args.caseId || !args.note) {
            throw new Error('caseId and note are required for review_case')
          }
          await assertAuthorized({ action: 'peernode_memory', stage: 'review_case', botId, caseId: args.caseId })
          const reviewed = await bridge.reviewExperienceCase(botId, {
            caseId: args.caseId,
            note: args.note,
          })
          return { ok: true, reviewed }
        }

        case 'reputation': {
          await bridge.syncStanding(botId).catch(() => null)
          const bot = store.getBot(botId)
          return {
            botId,
            peerId: bot?.peerId || null,
            name: bot?.name || botId,
            reputation: bot?.reputation || store.getReputation(botId),
            relayStanding: bot?.relayStanding || {},
          }
        }

        default:
          throw new Error(`Unsupported peernode_memory action: ${args.action}`)
      }
    },
  })))

  return () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        // Ignore dispose errors during teardown.
      }
    }
  }
}
