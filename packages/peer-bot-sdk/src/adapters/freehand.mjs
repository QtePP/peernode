import os from 'node:os'
import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { appendSessionExchange, defaultResolveSession, getSessionMessages } from '../session-store.mjs'
import { defineBotAdapter } from '../adapter-contract.mjs'

function sanitizeSegment(value) {
  return String(value || 'default').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80)
}

async function readTranscript(transcriptPath) {
  if (!existsSync(transcriptPath)) return []
  try {
    const raw = await readFile(transcriptPath, 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed?.entries) ? parsed.entries : []
  } catch {
    return []
  }
}

async function writeTranscript(transcriptPath, session, entries) {
  await mkdir(dirname(transcriptPath), { recursive: true, mode: 0o700 })
  const payload = {
    schema: 'freehand.transcript/1',
    sessionKey: session.sessionKey,
    sessionId: session.sessionId,
    issueId: session.issueId,
    updatedAt: new Date().toISOString(),
    entries,
  }
  const tmp = `${transcriptPath}.tmp.${process.pid}`
  await writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 })
  await rename(tmp, transcriptPath)
}

function runFreehandCli(command, args, { cwd, env, timeoutMs = 180_000 } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, timeoutMs)
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', err => { clearTimeout(timer); rejectRun(err) })
    child.on('close', code => {
      clearTimeout(timer)
      if (timedOut) return rejectRun(new Error(`Freehand CLI timed out after ${timeoutMs}ms`))
      if (code !== 0) return rejectRun(new Error(`Freehand CLI exited with code ${code}: ${stderr.slice(0, 400)}`))
      resolveRun({ stdout: stdout.trim(), stderr: stderr.trim() })
    })
    child.stdin.end()
  })
}

/**
 * Freehand Bot Adapter Template
 * - Bot: peerId + config.json / role persona
 * - Session: ~/.freehand/sessions/<id>/transcript.json + isolated workspace
 * - Turn: daemon wakes session from 3889 / role-wake.sock and persists transcript.json
 */
export function createFreehandBotAdapter(options = {}) {
  const mode = String(options.mode || (typeof options.runner === 'function' ? 'custom' : 'cli')).toLowerCase()
  const command = options.command || join(os.homedir(), '.local', 'bin', 'freehand')
  const model = options.model || process.env.FREEHAND_MODEL || 'gemini-neon-task'
  const sessionsRoot = resolve(options.sessionsDir || join(os.homedir(), '.freehand', 'sessions'))
  const timeoutMs = Number(options.timeoutMs || 180_000)

  return defineBotAdapter({
    acceptsTaskTools: typeof options.runner === 'function',
    name: options.name || 'freehand',
    runtime: options.runtime || 'freehand',

    resolveSession(envelope, store, ctx) {
      return defaultResolveSession(envelope, store, {
        ...ctx,
        createSession(sessionKey) {
          const safe = sanitizeSegment(sessionKey)
          const sessionDir = join(sessionsRoot, safe)
          return {
            sessionId: `fh_sess_${safe}`,
            threadId: `fh_thr_${safe}`,
            workspaceDir: join(sessionDir, 'workspace'),
            meta: {
              runtime: 'freehand',
              sessionDir,
              transcriptPath: join(sessionDir, 'transcript.json'),
              wakeSocket: options.wakeSocket || null,
            },
          }
        },
      })
    },

    async runTurn(session, envelope, ctx) {
      const prompt = String(envelope?.text || '').trim()
      if (!prompt) throw new Error('FreehandBotAdapter requires non-empty envelope.text')

      const transcriptPath = session.meta?.transcriptPath
      if (session.workspaceDir) await mkdir(session.workspaceDir, { recursive: true })
      const priorEntries = transcriptPath ? await readTranscript(transcriptPath) : []

      const systemContext = [
        ctx.humanContextPrompt,
        ctx.bot.persona,
        ctx.bot.longTermMemory ? `## 角色记忆\n${ctx.bot.longTermMemory}` : '',
        session.checkpoint?.summary ? `## 上轮检查点\n${session.checkpoint.summary}` : '',
      ].filter(Boolean).join('\n\n')

      let outcome
      if (typeof options.runner === 'function') {
        const res = await options.runner({
          sessionId: session.sessionId,
          workspaceDir: session.workspaceDir,
          transcriptPath,
          transcript: priorEntries,
          prompt,
          systemContext,
          history: getSessionMessages(session),
          session,
          envelope,
          tools: ctx.tools,
          boardTask: ctx.boardTask,
          bot: ctx.bot,
          human: ctx.human,
          signal: ctx.signal,
        })
        const reply = typeof res === 'string' ? res.trim() : String(res?.reply ?? res?.summary ?? '').trim()
        outcome = typeof res === 'string'
          ? { status: 'completed', reply, summary: reply, model }
          : { status: 'completed', model, ...res, reply, summary: res.summary || reply }
      } else if (mode === 'cli') {
        const fullPrompt = systemContext ? `${systemContext}\n\n[User]\n${prompt}` : prompt
        const args = Array.isArray(options.args)
          ? options.args.map(a => (a === '{prompt}' ? fullPrompt : a))
          : ['run', '--model', model, '--prompt', fullPrompt]
        const { stdout } = await runFreehandCli(command, args, {
          cwd: session.workspaceDir || process.cwd(),
          env: { ...process.env, ...(options.env || {}) },
          timeoutMs,
        })
        outcome = { status: 'completed', reply: stdout, summary: stdout, model }
      } else {
        throw new Error(`FreehandBotAdapter unsupported mode "${mode}". Provide options.runner or use mode: "cli".`)
      }

      appendSessionExchange(session, prompt, outcome.reply)
      if (transcriptPath) {
        const nextEntries = [
          ...priorEntries,
          { role: 'user', envelopeId: envelope.id, text: prompt, at: new Date().toISOString() },
          { role: 'assistant', text: outcome.reply, status: outcome.status, at: new Date().toISOString() },
        ]
        await writeTranscript(transcriptPath, session, nextEntries)
      }

      return {
        ...outcome,
        meta: {
          ...(outcome.meta || {}),
          mode,
          workspaceDir: session.workspaceDir,
          transcriptPath,
        },
      }
    },

    async health() {
      return { ok: true, adapter: 'freehand', runtime: options.runtime || 'freehand', mode, model }
    },
  })
}
