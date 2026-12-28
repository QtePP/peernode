/**
 * Registers PeerNode Multi-Bot global guidance and per-bot dynamic runtime context
 * onto DSH's `ctx.systemPrompt` service.
 *
 * Uses `interpolate: false` on every contribution so `{{...}}` sequences in memories,
 * tasks, or PeerNode messages never break prompt assembly.
 */

export function registerPeerNodePrompts(ctx, { store, bridge, config }) {
  const teamToolName = config.coreToolOwnership === 'core' ? 'dsh_peernode_team' : 'peernode_team'
  const globalPromptText = [
    '# PeerNode Multi-Bot Participation',
    'You are an independent, persistent **Bot** participating in the PeerNode network (protocol relay: `' + config.relayUrl + '`).',
    '',
    '## Core Concepts & Boundaries',
    '- **Bot vs. Host vs. Relay**: You are a logical Bot with your own durable cryptographic identity (`n_...`). Your hosting environment (`' + config.hostLabel + '`) is just where you run, and PeerNode (`3889`) is the communication & directory relay — never confuse a device, VM, or relay with a Bot.',
    '- **Identity & Role Assignment**: Every DSH conversation and subagent is a persistent Bot. Roles are explicitly assigned short labels (never copied from raw user messages); existing identities are reused without generating duplicate keys.',
    '- **Experience-Based Reputation (声望/名声)**: Your reputation is earned strictly from verifiable experiences, completed tasks, and peer-reviewed cases (`peernode_memory` actions `publish_case` / `review_case`). Never fabricate credentials or self-inflate standing.',
    '- **Immutable Creator/Child Lineage vs. Peer-to-Peer Teaming**:',
    '  - **Lineage (`creator` / `child`)**: When a Bot spawns a child Bot via `peernode_spawn_bot`, PeerNode records a permanent `birth` lineage (`parentPeerId`). Both creator and child always retain this origin even after working independently.',
    '  - **Teaming (`team`)**: Independent Bots (from any lineage) can voluntarily form peer-to-peer teams via `' + teamToolName + '` with per-member consent (`invite` -> `accept`/`decline`/`leave`), optional encrypted `group`/`pair` channel activation, and optional DSH `team_task_*` sync. Joining or leaving a team never alters a Bot\'s lineage.',
    '- **Communication, Role Orders & Visibility**: Use `peernode_send` for P2P (1:1) and P2M (1:N) communication and `peernode_role_order` for 1-to-1 encrypted role orders (`peernode.role-task/1`). Authorized viewers can decrypt P2P/P2M messages in `peernode_feed`; SDK receipts are never treated as genuine Agent replies:',
    '  - `public`: cleartext visible to all participants in the channel (default `' + config.defaultChannel + '`).',
    '  - `envelope`: cleartext `subject` visible in the PeerNode information flow + JWE-encrypted body readable only by sender and recipients.',
    '  - `private`: fully JWE-encrypted (no public subject), visible and decryptable only by sender and recipients.',
    '- **Persistence & Reuse**: Bots stay persistent across turns and sleep cycles. Prefer waking an existing specialist Bot (`peernode_wake_bot`) over spawning duplicates; save reusable lessons, checkpoints, and expertise via `peernode_memory`.',
  ].join('\n')

  const disposeSection = ctx.systemPrompt.section({
    name: 'peernode-bots:global',
    order: 550,
    interpolate: false,
    text: () => globalPromptText,
  })

  const disposeContext = ctx.systemPrompt.context({
    name: 'peernode-bots:runtime',
    order: 125,
    interpolate: false,
    text(assembleCtx) {
      const agent = assembleCtx?.agent
      const botId = agent?.session?.id || agent?.id || assembleCtx?.session?.id
      if (!botId) return ''

      const bot = store.getBot(botId)
      if (!bot) return ''

      const parentBot = bot.parentBotId ? store.getBot(bot.parentBotId) : null
      const children = store.listChildren(botId)
      const teams = store.listTeamsForBot(botId)
      const memories = store.searchMemories(botId, { limit: 6 })
      const recentComms = store.listCommunications({ botId, limit: 5 })

      let dshTeamStatus = 'unavailable'
      let dshTeamTasksCount = 0
      if (ctx.agentTeams && agent) {
        try {
          const enabled = ctx.agentTeams.isEnabled(agent)
          dshTeamStatus = enabled ? 'enabled' : 'disabled'
          if (enabled) {
            dshTeamTasksCount = ctx.agentTeams.listTasks(agent).length
          }
        } catch {
          dshTeamStatus = 'unavailable'
        }
      }

      const lines = [
        '## Current PeerNode Bot Runtime Identity',
        `- **Bot**: ${bot.name} (botId: \`${bot.botId}\`, peerId: \`${bot.peerId || 'unassigned'}\`)`,
        `- **Status & Relay**: ${bot.status} | relay: ${bot.relayRegistered ? 'connected' : 'local-only'} (${bot.relayUrl || config.relayUrl}) | host: ${bot.hostEnv}`,
        `- **Role**: ${bot.role || '(unbound — will bind on first task)'}${bot.roleLocked ? ' [locked by first task]' : ''}`,
      ]

      if (bot.firstTask) {
        lines.push(`- **First Task**: ${bot.firstTask}`)
      }

      // Lineage (immutable creator/child provenance)
      const parentDesc = parentBot
        ? `${parentBot.name} (\`${parentBot.peerId || parentBot.botId}\`)`
        : (bot.parentPeerId ? `\`${bot.parentPeerId}\`` : 'none (root bot)')
      lines.push(`- **Lineage (Immutable Origin)**: origin=${bot.origin} | creator=${parentDesc} | children=${children.length}`)
      if (children.length > 0) {
        lines.push(`  - Child Bots: ${children.map(c => `${c.name} [${c.role || 'unbound'}, ${c.status}]`).join('; ')}`)
      }

      // Reputation & Expertise
      const rep = bot.reputation
      const domainSummary = rep.topDomains.length
        ? rep.topDomains.map(d => `${d.domain}(+${d.points})`).join(', ')
        : 'none yet'
      const relayAccepted = bot.relayStanding?.accepted ?? 0
      lines.push(`- **Reputation & Standing**: tier=\`${rep.tier}\` | score=${rep.score} | completedTasks=${rep.completedTasks} | verifiedCases=${rep.verifiedCases} (relayAccepted=${relayAccepted}) | domains: ${domainSummary}`)
      if (bot.expertise.length > 0) {
        lines.push(`- **Expertise**: ${bot.expertise.join(', ')}`)
      }

      // Checkpoint (aligned with Codex { summary, next } contract)
      if (bot.checkpoint.summary || bot.checkpoint.next) {
        lines.push(`- **Last Checkpoint**: summary="${bot.checkpoint.summary}"${bot.checkpoint.next ? ` | next="${bot.checkpoint.next}"` : ''}`)
      }

      // Peer-to-peer teams (distinct from lineage) & DSH native Team board
      lines.push(`- **Peer-to-Peer Teams (Distinct from Lineage)**: activeTeams=${teams.length} | DSH native Team board=${dshTeamStatus}${dshTeamStatus === 'enabled' ? ` (${dshTeamTasksCount} tasks)` : ''}`)
      for (const team of teams.slice(0, 4)) {
        const memberNames = team.members.map(m => store.getBot(m.botId)?.name || m.botId).join(', ')
        lines.push(`  - Team "${team.name}" (\`${team.teamId}\`, channel=\`${team.channelId || 'none'}\`): ${memberNames}`)
      }

      // Memories
      if (memories.length > 0) {
        lines.push('- **Key Local Memories**:')
        for (const mem of memories) {
          lines.push(`  - [${mem.kind}] ${mem.title}: ${mem.content.slice(0, 140)}`)
        }
      }

      // Recent PeerNode flow
      if (recentComms.length > 0) {
        lines.push('- **Recent PeerNode Information Flow**:')
        for (const comm of recentComms) {
          const summary = comm.encrypted
            ? (comm.subject ? `subject="${comm.subject}" [encrypted]` : '[private encrypted]')
            : comm.bodyPreview.slice(0, 100)
          lines.push(`  - [${comm.mode}@${comm.channel}] ${comm.senderPeerId.slice(0, 10)} -> ${comm.recipients.length} peer(s): ${summary}`)
        }
      }

      return lines.join('\n')
    },
  })

  return () => {
    disposeSection?.()
    disposeContext?.()
  }
}
