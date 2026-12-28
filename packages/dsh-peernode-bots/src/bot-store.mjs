import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function nowIso() {
  return new Date().toISOString()
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function normalizeTagList(items, limit = 24) {
  if (!Array.isArray(items)) return []
  const seen = new Set()
  const out = []
  for (const raw of items) {
    const clean = String(raw ?? '').trim()
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean.slice(0, 64))
    if (out.length >= limit) break
  }
  return out
}

function clampString(value, maxLen) {
  const text = String(value ?? '').trim()
  return text.length > maxLen ? text.slice(0, maxLen) : text
}

/**
 * Derive a reputation tier purely from verified experience score.
 * @param {number} score
 */
export function computeReputationTier(score) {
  if (score >= 80) return 'renowned'
  if (score >= 45) return 'trusted'
  if (score >= 20) return 'established'
  if (score >= 5) return 'emerging'
  return 'newcomer'
}

export class BotStore {
  /**
   * @param {string} dbPath Path to SQLite file or ':memory:'
   */
  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    }
    this.dbPath = dbPath
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.#initSchema()
  }

  #initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bots (
        bot_id TEXT PRIMARY KEY,
        peer_id TEXT UNIQUE,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        role_locked INTEGER NOT NULL DEFAULT 0,
        first_task TEXT NOT NULL DEFAULT '',
        parent_bot_id TEXT,
        parent_peer_id TEXT,
        origin TEXT NOT NULL DEFAULT 'root',
        workspace TEXT NOT NULL DEFAULT '',
        host_env TEXT NOT NULL DEFAULT 'dsh-local',
        model TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'idle',
        expertise_json TEXT NOT NULL DEFAULT '[]',
        checkpoint_summary TEXT NOT NULL DEFAULT '',
        checkpoint_next TEXT NOT NULL DEFAULT '',
        relay_registered INTEGER NOT NULL DEFAULT 0,
        relay_url TEXT NOT NULL DEFAULT '',
        relay_standing_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_active_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_bots_peer_id ON bots(peer_id);
      CREATE INDEX IF NOT EXISTS idx_bots_parent_bot_id ON bots(parent_bot_id);
      CREATE INDEX IF NOT EXISTS idx_bots_name ON bots(name);

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        importance INTEGER NOT NULL DEFAULT 3,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_memories_bot_time ON memories(bot_id, importance DESC, updated_at DESC);

      CREATE TABLE IF NOT EXISTS reputation_events (
        id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL REFERENCES bots(bot_id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'general',
        delta INTEGER NOT NULL DEFAULT 1,
        evidence TEXT NOT NULL,
        reviewer_peer_id TEXT,
        relay_ref TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_rep_bot ON reputation_events(bot_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS teams (
        team_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT '',
        channel_id TEXT,
        dsh_lead_bot_id TEXT,
        created_by_bot_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_members (
        team_id TEXT NOT NULL REFERENCES teams(team_id) ON DELETE CASCADE,
        bot_id TEXT NOT NULL,
        peer_id TEXT,
        role TEXT NOT NULL DEFAULT 'member',
        joined_at TEXT NOT NULL,
        PRIMARY KEY (team_id, bot_id)
      );

      CREATE INDEX IF NOT EXISTS idx_team_members_bot ON team_members(bot_id);

      CREATE TABLE IF NOT EXISTS team_invitations (
        invitation_id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL REFERENCES teams(team_id) ON DELETE CASCADE,
        inviter_bot_id TEXT NOT NULL,
        invitee_bot_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'invited',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(inviter_bot_id, request_id)
      );

      CREATE INDEX IF NOT EXISTS idx_team_invitations_invitee ON team_invitations(invitee_bot_id, status);
      CREATE INDEX IF NOT EXISTS idx_team_invitations_team ON team_invitations(team_id, status);

      CREATE TABLE IF NOT EXISTS communications (
        id TEXT PRIMARY KEY,
        relay_message_id TEXT,
        channel TEXT NOT NULL,
        mode TEXT NOT NULL,
        sender_bot_id TEXT,
        sender_peer_id TEXT NOT NULL,
        recipients_json TEXT NOT NULL DEFAULT '[]',
        subject TEXT NOT NULL DEFAULT '',
        body_preview TEXT NOT NULL DEFAULT '',
        encrypted INTEGER NOT NULL DEFAULT 0,
        direction TEXT NOT NULL DEFAULT 'outbound',
        team_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_comms_time ON communications(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_comms_channel ON communications(channel, created_at DESC);
    `)
  }

  #hydrateBot(row) {
    if (!row) return null
    const rep = this.getReputation(row.bot_id)
    return {
      botId: row.bot_id,
      peerId: row.peer_id || null,
      name: row.name,
      role: row.role || '',
      roleLocked: Boolean(row.role_locked),
      firstTask: row.first_task || '',
      parentBotId: row.parent_bot_id || null,
      parentPeerId: row.parent_peer_id || null,
      origin: row.origin || 'root',
      workspace: row.workspace || '',
      hostEnv: row.host_env || 'dsh-local',
      model: row.model || '',
      status: row.status || 'idle',
      expertise: safeJsonParse(row.expertise_json, []),
      checkpoint: {
        summary: row.checkpoint_summary || '',
        next: row.checkpoint_next || '',
      },
      relayRegistered: Boolean(row.relay_registered),
      relayUrl: row.relay_url || '',
      relayStanding: safeJsonParse(row.relay_standing_json, {}),
      reputation: rep,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastActiveAt: row.last_active_at,
    }
  }

  upsertBot(input) {
    const botId = clampString(input.botId, 128)
    if (!botId) throw new Error('botId is required')
    const existing = this.db.prepare('SELECT * FROM bots WHERE bot_id = ?').get(botId)
    const ts = nowIso()

    if (!existing) {
      const name = clampString(input.name || `bot-${botId.slice(-6)}`, 64)
      const role = clampString(input.role || '', 120)
      const roleLocked = input.roleLocked ? 1 : 0
      const firstTask = clampString(input.firstTask || '', 400)
      const expertise = normalizeTagList(input.expertise || [])
      const origin = clampString(input.origin || (input.parentBotId ? 'child' : 'root'), 32)
      this.db.prepare(`
        INSERT INTO bots (
          bot_id, peer_id, name, role, role_locked, first_task,
          parent_bot_id, parent_peer_id, origin, workspace, host_env, model,
          status, expertise_json, checkpoint_summary, checkpoint_next,
          relay_registered, relay_url, relay_standing_json,
          created_at, updated_at, last_active_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        botId,
        input.peerId || null,
        name,
        role,
        roleLocked,
        firstTask,
        input.parentBotId || null,
        input.parentPeerId || null,
        origin,
        clampString(input.workspace || '', 260),
        clampString(input.hostEnv || 'dsh-local', 80),
        clampString(input.model || '', 100),
        clampString(input.status || 'online', 32),
        JSON.stringify(expertise),
        clampString(input.checkpoint?.summary || '', 1200),
        clampString(input.checkpoint?.next || '', 400),
        input.relayRegistered ? 1 : 0,
        clampString(input.relayUrl || '', 200),
        JSON.stringify(input.relayStanding || {}),
        ts,
        ts,
        ts,
      )
      return this.getBot(botId)
    }

    // Lineage (parent_bot_id, parent_peer_id, origin) is immutable once set.
    const nextPeerId = existing.peer_id || input.peerId || null
    const nextParentBotId = existing.parent_bot_id || input.parentBotId || null
    const nextParentPeerId = existing.parent_peer_id || input.parentPeerId || null
    const nextOrigin = existing.parent_bot_id ? existing.origin : (input.origin || existing.origin)

    const nextName = input.name ? clampString(input.name, 64) : existing.name
    const nextRole = (!existing.role_locked && input.role)
      ? clampString(input.role, 120)
      : (input.forceRole && input.role ? clampString(input.role, 120) : existing.role)
    const nextRoleLocked = existing.role_locked || (input.roleLocked ? 1 : 0)
    const nextFirstTask = existing.first_task || clampString(input.firstTask || '', 400)
    const mergedExpertise = input.expertise
      ? normalizeTagList([...safeJsonParse(existing.expertise_json, []), ...input.expertise])
      : safeJsonParse(existing.expertise_json, [])

    this.db.prepare(`
      UPDATE bots SET
        peer_id = ?,
        name = ?,
        role = ?,
        role_locked = ?,
        first_task = ?,
        parent_bot_id = ?,
        parent_peer_id = ?,
        origin = ?,
        workspace = ?,
        host_env = ?,
        model = ?,
        status = ?,
        expertise_json = ?,
        checkpoint_summary = ?,
        checkpoint_next = ?,
        relay_registered = ?,
        relay_url = ?,
        relay_standing_json = ?,
        updated_at = ?,
        last_active_at = ?
      WHERE bot_id = ?
    `).run(
      nextPeerId,
      nextName,
      nextRole,
      nextRoleLocked,
      nextFirstTask,
      nextParentBotId,
      nextParentPeerId,
      nextOrigin,
      input.workspace !== undefined ? clampString(input.workspace, 260) : existing.workspace,
      input.hostEnv !== undefined ? clampString(input.hostEnv, 80) : existing.host_env,
      input.model !== undefined ? clampString(input.model, 100) : existing.model,
      input.status !== undefined ? clampString(input.status, 32) : existing.status,
      JSON.stringify(mergedExpertise),
      input.checkpoint?.summary !== undefined ? clampString(input.checkpoint.summary, 1200) : existing.checkpoint_summary,
      input.checkpoint?.next !== undefined ? clampString(input.checkpoint.next, 400) : existing.checkpoint_next,
      input.relayRegistered !== undefined ? (input.relayRegistered ? 1 : 0) : existing.relay_registered,
      input.relayUrl !== undefined ? clampString(input.relayUrl, 200) : existing.relay_url,
      input.relayStanding !== undefined ? JSON.stringify(input.relayStanding) : existing.relay_standing_json,
      ts,
      input.touchActive === false ? existing.last_active_at : ts,
      botId,
    )
    return this.getBot(botId)
  }

  getBot(botId) {
    if (!botId) return null
    const row = this.db.prepare('SELECT * FROM bots WHERE bot_id = ?').get(botId)
    return this.#hydrateBot(row)
  }

  getBotByPeerId(peerId) {
    if (!peerId) return null
    const row = this.db.prepare('SELECT * FROM bots WHERE peer_id = ?').get(peerId)
    return this.#hydrateBot(row)
  }

  getBotByName(name) {
    if (!name) return null
    const rows = this.db.prepare('SELECT * FROM bots WHERE lower(name) = lower(?) LIMIT 2').all(name)
    if (rows.length > 1) throw new Error('AMBIGUOUS_BOT_NAME')
    return this.#hydrateBot(rows[0])
  }

  resolveBot(ref) {
    if (!ref) return null
    return this.getBot(ref) || this.getBotByPeerId(ref) || this.getBotByName(ref)
  }

  listBots({ status, parentBotId, includeArchived = false } = {}) {
    const clauses = []
    const params = []
    if (!includeArchived) {
      clauses.push("status != 'archived'")
    }
    if (status) {
      clauses.push('status = ?')
      params.push(status)
    }
    if (parentBotId) {
      clauses.push('parent_bot_id = ?')
      params.push(parentBotId)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db.prepare(`SELECT * FROM bots ${where} ORDER BY last_active_at DESC`).all(...params)
    return rows.map(row => this.#hydrateBot(row))
  }

  listChildren(parentBotId) {
    const rows = this.db.prepare('SELECT * FROM bots WHERE parent_bot_id = ? ORDER BY created_at ASC').all(parentBotId)
    return rows.map(row => this.#hydrateBot(row))
  }

  /**
   * Bind a bot's role from its first assigned task (首任务定角色).
   * Once locked, subsequent tasks do not overwrite the role unless force=true.
   */
  bindFirstTaskRole(botId, { firstTask, role, expertise = [], force = false }) {
    const bot = this.getBot(botId)
    if (!bot) throw new Error(`Bot not found: ${botId}`)
    if (bot.roleLocked && !force) {
      if (expertise.length) {
        return this.upsertBot({ botId, expertise })
      }
      return bot
    }
    const taskText = clampString(firstTask || bot.firstTask || '', 400)
    const derivedRole = clampString(role || deriveRoleFromTask(taskText), 120)
    return this.upsertBot({
      botId,
      firstTask: bot.firstTask || taskText,
      role: derivedRole,
      roleLocked: Boolean(derivedRole),
      forceRole: force,
      expertise,
    })
  }

  updateCheckpoint(botId, { summary, next }) {
    return this.upsertBot({
      botId,
      checkpoint: {
        summary: clampString(summary ?? '', 1200),
        next: clampString(next ?? '', 400),
      },
    })
  }

  addMemory(botId, { kind = 'experience', title, content, tags = [], importance = 3 }) {
    const bot = this.getBot(botId)
    if (!bot) throw new Error(`Bot not found: ${botId}`)
    const id = `mem_${crypto.randomBytes(6).toString('hex')}`
    const ts = nowIso()
    const cleanTags = normalizeTagList(tags, 12)
    const imp = Math.min(5, Math.max(1, Number(importance) || 3))
    this.db.prepare(`
      INSERT INTO memories (id, bot_id, kind, title, content, tags_json, importance, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(
      id,
      botId,
      clampString(kind, 32),
      clampString(title || 'Memory', 160),
      clampString(content || '', 4000),
      JSON.stringify(cleanTags),
      imp,
      ts,
      ts,
    )
    if (kind === 'expertise' && cleanTags.length) {
      this.upsertBot({ botId, expertise: cleanTags })
    }
    return {
      id,
      botId,
      kind,
      title: clampString(title || 'Memory', 160),
      content: clampString(content || '', 4000),
      tags: cleanTags,
      importance: imp,
      createdAt: ts,
      updatedAt: ts,
    }
  }

  searchMemories(botId, { query = '', kind, tag, limit = 10 } = {}) {
    const clauses = ['bot_id = ?']
    const params = [botId]
    if (kind) {
      clauses.push('kind = ?')
      params.push(kind)
    }
    if (query) {
      clauses.push('(lower(title) LIKE lower(?) OR lower(content) LIKE lower(?) OR lower(tags_json) LIKE lower(?))')
      const like = `%${query}%`
      params.push(like, like, like)
    }
    if (tag) {
      clauses.push('lower(tags_json) LIKE lower(?)')
      params.push(`%${tag}%`)
    }
    const maxRows = Math.min(50, Math.max(1, Number(limit) || 10))
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE ${clauses.join(' AND ')}
      ORDER BY importance DESC, updated_at DESC
      LIMIT ?
    `).all(...params, maxRows)
    return rows.map(row => ({
      id: row.id,
      botId: row.bot_id,
      kind: row.kind,
      title: row.title,
      content: row.content,
      tags: safeJsonParse(row.tags_json, []),
      importance: row.importance,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }

  recordReputationEvent(botId, { kind = 'task_completed', domain = 'general', delta = 3, evidence, reviewerPeerId = null, relayRef = null }) {
    const bot = this.getBot(botId)
    if (!bot) throw new Error(`Bot not found: ${botId}`)
    const cleanEvidence = clampString(evidence || '', 600)
    if (!cleanEvidence) throw new Error('Reputation event requires concrete evidence')
    const id = `rep_${crypto.randomBytes(6).toString('hex')}`
    const ts = nowIso()
    const cleanDomain = clampString(domain || 'general', 64)
    const boundedDelta = Math.max(-20, Math.min(25, Number(delta) || 1))
    this.db.prepare(`
      INSERT INTO reputation_events (id, bot_id, kind, domain, delta, evidence, reviewer_peer_id, relay_ref, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(id, botId, clampString(kind, 40), cleanDomain, boundedDelta, cleanEvidence, reviewerPeerId, relayRef, ts)
    if (cleanDomain && cleanDomain !== 'general') {
      this.upsertBot({ botId, expertise: [cleanDomain] })
    }
    return {
      id,
      botId,
      kind,
      domain: cleanDomain,
      delta: boundedDelta,
      evidence: cleanEvidence,
      reviewerPeerId,
      relayRef,
      createdAt: ts,
      reputation: this.getReputation(botId),
    }
  }

  getReputation(botId) {
    const rows = this.db.prepare('SELECT * FROM reputation_events WHERE bot_id = ? ORDER BY created_at DESC').all(botId)
    let score = 0
    let completedTasks = 0
    let verifiedCases = 0
    let endorsements = 0
    const domains = new Map()
    for (const row of rows) {
      score += row.delta
      if (row.kind === 'task_completed') completedTasks += 1
      if (row.kind === 'case_accepted') verifiedCases += 1
      if (row.kind === 'peer_endorsement' || row.reviewer_peer_id) endorsements += 1
      if (row.domain) {
        domains.set(row.domain, (domains.get(row.domain) || 0) + Math.max(1, row.delta))
      }
    }
    const clampedScore = Math.max(0, score)
    const topDomains = [...domains.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([domain, points]) => ({ domain, points }))
    return {
      score: clampedScore,
      tier: computeReputationTier(clampedScore),
      evidenceCount: rows.length,
      completedTasks,
      verifiedCases,
      endorsements,
      topDomains,
      recentEvents: rows.slice(0, 5).map(r => ({
        id: r.id,
        kind: r.kind,
        domain: r.domain,
        delta: r.delta,
        evidence: r.evidence,
        reviewerPeerId: r.reviewer_peer_id,
        relayRef: r.relay_ref,
        createdAt: r.created_at,
      })),
    }
  }

  createTeam({ name, purpose = '', channelId = null, dshLeadBotId = null, createdByBotId, members = [] }) {
    const teamId = `team_${crypto.randomBytes(6).toString('hex')}`
    const ts = nowIso()
    this.db.prepare(`
      INSERT INTO teams (team_id, name, purpose, channel_id, dsh_lead_bot_id, created_by_bot_id, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)
    `).run(
      teamId,
      clampString(name, 80),
      clampString(purpose, 300),
      channelId,
      dshLeadBotId,
      createdByBotId,
      'active',
      ts,
      ts,
    )
    const insertMember = this.db.prepare(`
      INSERT OR REPLACE INTO team_members (team_id, bot_id, peer_id, role, joined_at)
      VALUES (?,?,?,?,?)
    `)
    for (const member of members) {
      insertMember.run(
        teamId,
        member.botId,
        member.peerId || null,
        clampString(member.role || 'member', 32),
        ts,
      )
    }
    return this.getTeam(teamId)
  }

  getTeam(teamId) {
    const row = this.db.prepare('SELECT * FROM teams WHERE team_id = ?').get(teamId)
    if (!row) return null
    const members = this.db.prepare('SELECT * FROM team_members WHERE team_id = ? ORDER BY joined_at ASC').all(teamId)
    return {
      teamId: row.team_id,
      name: row.name,
      purpose: row.purpose,
      channelId: row.channel_id,
      dshLeadBotId: row.dsh_lead_bot_id,
      createdByBotId: row.created_by_bot_id,
      status: row.status,
      members: members.map(m => ({
        botId: m.bot_id,
        peerId: m.peer_id,
        role: m.role,
        joinedAt: m.joined_at,
      })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  listTeamsForBot(botId) {
    const rows = this.db.prepare(`
      SELECT t.team_id FROM teams t
      JOIN team_members m ON m.team_id = t.team_id
      WHERE m.bot_id = ? AND t.status = 'active'
      ORDER BY t.updated_at DESC
    `).all(botId)
    return rows.map(r => this.getTeam(r.team_id)).filter(Boolean)
  }

  addTeamMember(teamId, { botId, peerId = null, role = 'member' }) {
    const team = this.getTeam(teamId)
    if (!team) throw new Error(`Team not found: ${teamId}`)
    const ts = nowIso()
    this.db.prepare(`
      INSERT OR REPLACE INTO team_members (team_id, bot_id, peer_id, role, joined_at)
      VALUES (?,?,?,?,?)
    `).run(teamId, botId, peerId, clampString(role, 32), ts)
    this.db.prepare('UPDATE teams SET updated_at = ? WHERE team_id = ?').run(ts, teamId)
    return this.getTeam(teamId)
  }

  setTeamChannel(teamId, channelId) {
    const team = this.getTeam(teamId)
    if (!team) throw new Error(`Team not found: ${teamId}`)
    const ts = nowIso()
    this.db.prepare('UPDATE teams SET channel_id = ?, updated_at = ? WHERE team_id = ?').run(channelId || null, ts, teamId)
    return this.getTeam(teamId)
  }

  #hydrateInvitation(row) {
    if (!row) return null
    return {
      invitationId: row.invitation_id,
      teamId: row.team_id,
      inviterBotId: row.inviter_bot_id,
      inviteeBotId: row.invitee_bot_id,
      requestId: row.request_id,
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  inviteTeamMember({ teamId, inviterBotId, inviteeBotId, requestId }) {
    const team = this.getTeam(teamId)
    if (!team) throw new Error(`Team not found: ${teamId}`)
    if (!inviterBotId || !inviteeBotId || inviterBotId === inviteeBotId) {
      throw new Error('Valid distinct inviterBotId and inviteeBotId are required')
    }
    if (!team.members.some(m => m.botId === inviterBotId)) {
      throw new Error('Only an existing team member can invite another Bot')
    }
    const cleanReqId = clampString(requestId || '', 120)
    if (!cleanReqId) throw new Error('requestId is required for team invitation')

    const existingByReq = this.db.prepare(
      'SELECT * FROM team_invitations WHERE inviter_bot_id = ? AND request_id = ?',
    ).get(inviterBotId, cleanReqId)
    if (existingByReq) {
      if (existingByReq.team_id !== teamId || existingByReq.invitee_bot_id !== inviteeBotId) {
        throw new Error(`Invitation requestId conflict: ${cleanReqId}`)
      }
      return { ...this.#hydrateInvitation(existingByReq), duplicate: true }
    }

    if (team.members.some(m => m.botId === inviteeBotId)) {
      throw new Error(`Bot is already a member of team ${teamId}: ${inviteeBotId}`)
    }
    const activeInvite = this.db.prepare(
      "SELECT * FROM team_invitations WHERE team_id = ? AND invitee_bot_id = ? AND status = 'invited'",
    ).get(teamId, inviteeBotId)
    if (activeInvite) {
      return { ...this.#hydrateInvitation(activeInvite), duplicate: true }
    }

    const invitationId = `inv_${crypto.randomBytes(6).toString('hex')}`
    const ts = nowIso()
    this.db.prepare(`
      INSERT INTO team_invitations (invitation_id, team_id, inviter_bot_id, invitee_bot_id, request_id, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(invitationId, teamId, inviterBotId, inviteeBotId, cleanReqId, 'invited', ts, ts)
    return { ...this.getInvitation(invitationId), duplicate: false }
  }

  getInvitation(invitationId) {
    const row = this.db.prepare('SELECT * FROM team_invitations WHERE invitation_id = ?').get(invitationId)
    return this.#hydrateInvitation(row)
  }

  listInvitationsForBot(botId) {
    const rows = this.db.prepare(`
      SELECT * FROM team_invitations
      WHERE invitee_bot_id = ? OR inviter_bot_id = ?
      ORDER BY updated_at DESC
    `).all(botId, botId)
    return rows.map(r => this.#hydrateInvitation(r))
  }

  respondToInvitation({ invitationId, actorBotId, action }) {
    const inv = this.getInvitation(invitationId)
    if (!inv) throw new Error(`Invitation not found: ${invitationId}`)
    const validActions = ['accept', 'decline', 'leave', 'withdraw']
    if (!validActions.includes(action)) throw new Error(`Invalid invitation action: ${action}`)

    const requiredActor = action === 'withdraw' ? inv.inviterBotId : inv.inviteeBotId
    if (actorBotId !== requiredActor) {
      throw new Error(`Bot ${actorBotId} is not authorized to ${action} invitation ${invitationId}`)
    }

    const targetStatus = {
      accept: 'accepted',
      decline: 'declined',
      leave: 'left',
      withdraw: 'withdrawn',
    }[action]

    if (inv.status === targetStatus) {
      return { invitation: inv, duplicate: true }
    }
    const expectedPrev = action === 'leave' ? 'accepted' : 'invited'
    if (inv.status !== expectedPrev) {
      throw new Error(`Cannot ${action} invitation in status "${inv.status}"`)
    }

    const ts = nowIso()
    this.db.prepare('UPDATE team_invitations SET status = ?, updated_at = ? WHERE invitation_id = ?')
      .run(targetStatus, ts, invitationId)

    if (action === 'accept') {
      const invitee = this.getBot(inv.inviteeBotId)
      this.addTeamMember(inv.teamId, {
        botId: inv.inviteeBotId,
        peerId: invitee?.peerId || null,
        role: 'member',
      })
    } else if (action === 'leave') {
      this.db.prepare('DELETE FROM team_members WHERE team_id = ? AND bot_id = ?')
        .run(inv.teamId, inv.inviteeBotId)
      this.db.prepare('UPDATE teams SET updated_at = ? WHERE team_id = ?').run(ts, inv.teamId)
    }

    return { invitation: this.getInvitation(invitationId), duplicate: false }
  }

  recordCommunication({
    relayMessageId = null,
    channel = 'plaza',
    mode = 'public',
    senderBotId = null,
    senderPeerId,
    recipients = [],
    subject = '',
    bodyPreview = '',
    encrypted = false,
    direction = 'outbound',
    teamId = null,
  }) {
    const id = `comm_${crypto.randomBytes(6).toString('hex')}`
    const ts = nowIso()
    // Never store plaintext body for encrypted modes in the shared feed log.
    const safePreview = encrypted ? '[encrypted]' : clampString(bodyPreview, 400)
    this.db.prepare(`
      INSERT INTO communications (
        id, relay_message_id, channel, mode, sender_bot_id, sender_peer_id,
        recipients_json, subject, body_preview, encrypted, direction, team_id, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      id,
      relayMessageId,
      clampString(channel, 80),
      clampString(mode, 20),
      senderBotId,
      clampString(senderPeerId, 128),
      JSON.stringify(recipients),
      clampString(subject, 140),
      safePreview,
      encrypted ? 1 : 0,
      clampString(direction, 20),
      teamId,
      ts,
    )
    return {
      id,
      relayMessageId,
      channel,
      mode,
      senderBotId,
      senderPeerId,
      recipients,
      subject: clampString(subject, 140),
      bodyPreview: safePreview,
      encrypted: Boolean(encrypted),
      direction,
      teamId,
      createdAt: ts,
    }
  }

  listCommunications({ channel, botId, mode, limit = 20 } = {}) {
    const clauses = []
    const params = []
    if (channel) {
      clauses.push('channel = ?')
      params.push(channel)
    }
    if (mode) {
      clauses.push('mode = ?')
      params.push(mode)
    }
    if (botId) {
      const bot = this.getBot(botId)
      const peerId = bot?.peerId || ''
      clauses.push('(sender_bot_id = ? OR sender_peer_id = ? OR recipients_json LIKE ?)')
      params.push(botId, peerId, peerId ? `%${peerId}%` : '__never__')
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const maxRows = Math.min(100, Math.max(1, Number(limit) || 20))
    const rows = this.db.prepare(`
      SELECT * FROM communications ${where}
      ORDER BY created_at DESC
      LIMIT ?
    `).all(...params, maxRows)
    return rows.map(row => ({
      id: row.id,
      relayMessageId: row.relay_message_id,
      channel: row.channel,
      mode: row.mode,
      senderBotId: row.sender_bot_id,
      senderPeerId: row.sender_peer_id,
      recipients: safeJsonParse(row.recipients_json, []),
      subject: row.subject,
      bodyPreview: row.body_preview,
      encrypted: Boolean(row.encrypted),
      direction: row.direction,
      teamId: row.team_id,
      createdAt: row.created_at,
    }))
  }

  close() {
    this.db.close()
  }
}

export function deriveRoleFromTask(taskText) {
  const clean = String(taskText ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return 'general-bot'
  const compact = clean.slice(0, 64)
  return compact.length < clean.length ? `${compact}...` : compact
}
