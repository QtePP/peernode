import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { appendSessionExchange, defaultResolveSession, getSessionMessages } from '../session-store.mjs'
import { defineBotAdapter } from '../adapter-contract.mjs'

function sanitizeSegment(value) {
  return String(value || 'default').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80)
}

function runCodexCli(command, args, { cwd, env, timeoutMs = 180_000 } = {}) {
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
      if (timedOut) return rejectRun(new Error(`Codex CLI timed out after ${timeoutMs}ms`))
      if (code !== 0) return rejectRun(new Error(`Codex CLI exited with code ${code}: ${stderr.slice(0, 400)}`))
      resolveRun({ stdout: stdout.trim(), stderr: stderr.trim() })
    })
    child.stdin.end()
  })
}

/**
 * Codex Bot Adapter Template
 * - Bot: peerId + role AGENTS.md / read-only experience memory
 * - Session: Codex thread_id (resume) + isolated per-issue workspace/worktree
 * - Turn: wake thread with human identity anchor & 3 standard PeerNode tools
 */
export function createCodexBotAdapter(options = {}) {
  const mode = String(options.mode || (typeof options.runner === 'function' ? 'custom' : 'cli')).toLowerCase()
  const command = options.command || 'codex'
  const model = options.model || process.env.CODEX_MODEL || 'gpt-5-codex'
  const worktreeBaseDir = options.worktreeBaseDir ? resolve(options.worktreeBaseDir) : null
  const timeoutMs = Number(options.timeoutMs || 180_000)

  return defineBotAdapter({
    acceptsTaskTools: typeof options.runner === 'function',
    name: options.name || 'codex',
    runtime: options.runtime || 'codex',

    resolveSession(envelope, store, ctx) {
      return defaultResolveSession(envelope, store, {
        ...ctx,
        createSession(sessionKey, _env, route) {
          const safe = sanitizeSegment(sessionKey)
          const workspaceDir = worktreeBaseDir
            ? join(worktreeBaseDir, route.kind === 'issue' ? `worktree-${safe}` : `dm-${safe}`)
            : (options.cwd ? resolve(options.cwd) : null)
          return {
            sessionId: `codex_sess_${safe}`,
            threadId: `codex_thr_${safe}`,
            workspaceDir,
            meta: { runtime: 'codex', isolatedWorktree: Boolean(worktreeBaseDir && route.kind === 'issue') },
          }
        },
      })
    },

    async runTurn(session, envelope, ctx) {
      const prompt = String(envelope?.text || '').trim()
      if (!prompt) throw new Error('CodexBotAdapter requires non-empty envelope.text')
      if (session.workspaceDir && options.ensureWorkspaceDir !== false) {
        await mkdir(session.workspaceDir, { recursive: true })
      }
      const systemContext = [
        ctx.humanContextPrompt,
        ctx.bot.persona,
        ctx.bot.longTermMemory ? `## 只读经验库\n${ctx.bot.longTermMemory}` : '',
        session.checkpoint?.summary ? `## 上轮检查点\n${session.checkpoint.summary}` : '',
      ].filter(Boolean).join('\n\n')

      if (typeof options.runner === 'function') {
        const res = await options.runner({
          threadId: session.threadId,
          workspaceDir: session.workspaceDir,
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
        const reply = typeof res === 'string' ? res : String(res?.reply ?? res?.summary ?? '').trim()
        appendSessionExchange(session, prompt, reply)
        if (res && typeof res === 'object' && res.threadId) session.threadId = res.threadId
        return typeof res === 'string'
          ? { status: 'completed', reply, summary: reply, model, meta: { mode: 'custom', threadId: session.threadId, workspaceDir: session.workspaceDir } }
          : { status: 'completed', model, ...res, reply, summary: res.summary || reply }
      }

      if (mode === 'cli') {
        const fullPrompt = systemContext ? `${systemContext}\n\n[User]\n${prompt}` : prompt
        const args = Array.isArray(options.args)
          ? options.args.map(a => (a === '{prompt}' ? fullPrompt : a === '{threadId}' ? session.threadId : a))
          : ['exec', '--skip-git-repo-check', ...(model ? ['-m', model] : []), fullPrompt]
        const { stdout } = await runCodexCli(command, args, {
          cwd: session.workspaceDir || process.cwd(),
          env: { ...process.env, ...(options.env || {}) },
          timeoutMs,
        })
        appendSessionExchange(session, prompt, stdout)
        return {
          status: 'completed',
          reply: stdout,
          summary: stdout,
          model,
          meta: { mode: 'cli', command, threadId: session.threadId, workspaceDir: session.workspaceDir },
        }
      }

      throw new Error(`CodexBotAdapter unsupported mode "${mode}". Provide options.runner or use mode: "cli".`)
    },

    async health() {
      return { ok: true, adapter: 'codex', runtime: options.runtime || 'codex', mode, model }
    },
  })
}
