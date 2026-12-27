import { setTimeout as sleep } from 'node:timers/promises'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { Controller, problem } from './controller.mjs'

const busy = () => problem('busy', 'Skydive is reserved by another operation. Nothing was queued. Only the original caller may continue a pending task with its run_id.')
const missing = () => problem('unknown_run', 'Use the run_id of your own latest task on this connection.')

// One helper owns both the OS lock and all UI calls, even when the client
// stops waiting. Losing the pipe cannot leave a second, unlocked writer.
export class Helper {
  constructor(path, args = ['--session']) {
    // Never pass the PeerNode identity, relay settings or model credentials to the native helper.
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
    for (const key of ['HOME', 'USER', 'LANG', 'TMPDIR']) {
      if (process.env[key]) env[key] = process.env[key]
    }
    this.child = spawn(path, args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
    this.closed = new Promise(resolve => this.child.once('close', resolve))
    this.lines = createInterface({ input: this.child.stdout })[Symbol.asyncIterator]()
    this.child.on('error', () => {})
    this.child.stdin.on('error', () => {})
  }

  async next(ms = 20000) {
    const timer = setTimeout(() => this.child.kill('SIGKILL'), ms)
    try {
      const line = await this.lines.next()
      if (line.done) throw problem('native_failed', 'Lost the Jumpmaster helper. Check Skydive before retrying.')
      const result = JSON.parse(line.value)
      if (result.error) throw problem(result.error.code, result.error.message)
      return result
    } finally {
      clearTimeout(timer)
    }
  }

  static async once(path, args, signal) {
    signal?.throwIfAborted()
    const child = new Helper(path, args)
    const cancel = () => child.child.stdin.end()
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      return await child.next(10000)
    } finally {
      signal?.removeEventListener('abort', cancel)
      await child.close(false)
    }
  }

  async acquire() {
    if ((await this.next()).outcome !== 'guarded_v2') throw problem('lock', 'Missing session acknowledgment.')
  }

  async call(action, data, signal) {
    signal?.throwIfAborted()
    // During a native submission, cancellation ends only our helper. A
    // partially entered draft or a task that already started needs review.
    const detach = () => { if (this.child.exitCode === null) this.child.kill('SIGTERM') }
    signal?.addEventListener('abort', detach, { once: true })
    try {
      this.child.stdin.write(JSON.stringify({ action, ...data }) + '\n')
      return await this.next()
    } finally { signal?.removeEventListener('abort', detach) }
  }

  async close(clean) {
    this.child.stdin.end(clean ? 'finish\n' : '')
    await this.closed
  }
}

export class Session {
  constructor(factory, observer) {
    this.observer = observer
    this.disconnect = new AbortController()
    this.factory = factory
    this.ctl = new Controller((...args) => this.call(...args))
  }

  call(action, data, signal) {
    if (!this.helper || this.closed) throw problem('disconnected', 'MCP client disconnected.')
    return this.helper.call(action, data, signal)
  }

  get pending() {
    const run = this.ctl.last
    return run && !run.done && !run.stopped ? run : null
  }

  async release(clean) {
    const helper = this.helper
    this.helper = null
    await helper?.close(clean)
  }

  async close() {
    this.closed = true
    this.disconnect.abort()
    this.monitor?.abort()
    await this.release(false)
    this.ctl.last = null
  }

  watch() {
    const monitor = this.monitor = new AbortController()
    monitor.finished = (async () => {
      try {
        while (this.pending && !monitor.signal.aborted) {
          const result = await this.ctl.follow(this.pending, 60, monitor.signal)
          if (result.outcome === 'usage_paused') await sleep(1000, undefined, { signal: monitor.signal })
          if (result.outcome === 'unknown' && this.pending) throw problem('unknown', 'Lost activity tracking.')
        }
        if (!monitor.signal.aborted) await this.release(!this.ctl.last?.done?.interrupted)
      } catch {
        if (!monitor.signal.aborted) {
          // A failed helper must not be replaced and used to observe an
          // unrelated run. A future owner checks the crash marker instead.
          this.ctl.last = null
          await this.release(false)
        }
      }
    })()
  }

  async status(id, signal) {
    if (id && this.ctl.last?.id !== id) throw missing()
    return this.observer('status', {}, signal)
  }

  async perform(action, args, operation, signal) {
    if (this.closed) throw busy()
    const outer = signal ? AbortSignal.any([signal, this.disconnect.signal]) : this.disconnect.signal
    outer.throwIfAborted()
    if (action === 'status') return this.status(args.run_id, outer)
    const requireCurrent = () => {
      if (args.run_id && this.ctl.last?.id !== args.run_id) throw missing()
      if (['steer', 'stop', 'wait'].includes(action) && !args.run_id) throw missing()
      if (['steer', 'stop'].includes(action) && !this.pending) throw missing()
      if (this.pending && args.run_id !== this.pending.id) throw busy()
    }
    requireCurrent()
    if (this.active) {
      // A stop may interrupt *observation* of the current run only. Drain
      // the previous read before writing Stop to the one shared native pipe.
      const prior = this.active
      if (action !== 'stop' || prior.action === 'stop' || prior.stopping ||
          this.ctl.writing || this.pending?.id !== args.run_id) throw busy()
      prior.stopping = true
      prior.cancel.abort()
      await prior.finished.promise
      if (this.active || this.closed) throw busy()
      requireCurrent()
    }
    if (action === 'wait' && this.ctl.last?.done) return this.ctl.last.done
    const active = this.active = { action, cancel: new AbortController(), finished: Promise.withResolvers() }
    const scope = AbortSignal.any([outer, active.cancel.signal])
    let clean = false
    try {
      if (this.monitor) {
        this.monitor.abort()
        await this.monitor.finished
        this.monitor = null
      }
      requireCurrent()
      if (action === 'wait' && this.ctl.last?.done) return this.ctl.last.done
      scope.throwIfAborted()
      if (!this.helper) {
        this.helper = this.factory()
        await this.helper.acquire()
      }
      requireCurrent()
      scope.throwIfAborted()
      const result = await operation(scope)
      clean = !result?.interrupted
      return result
    } catch (error) {
      if (active.stopping && this.pending?.id) {
        return { submitted: true, run_id: this.pending.id, outcome: 'stop_requested' }
      }
      if (['interrupted','native_failed','stop_unconfirmed'].includes(error.code) && this.pending) {
        return this.ctl.detach(this.pending, error.code)
      }
      throw error
    } finally {
      try {
        if (this.pending && !this.closed) {
          if (!active.stopping) this.watch()
        } else await this.release(clean)
      } finally {
        this.active = null
        active.finished.resolve()
      }
    }
  }
}
