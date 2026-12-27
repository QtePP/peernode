// Reopen the exact existing cloud agent with Grok Build's own Copy App Link.
// No chat prompts, shell commands, simulated activity, or blanket URL handlers.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const bundleId = 'com.todesktop.230313mzl4w4u92'
const agentPattern = /^bc-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const base = 'cursor://anysphere.cursor-deeplink/background-agent?bcId='

export function grokAgentId(link) {
  if (typeof link !== 'string' || !link.startsWith(base) || link.length !== base.length + 39) return null
  const id = link.slice(base.length)
  return agentPattern.test(id) ? id : null
}

// Called only from the gateway's authenticated worker liveness monitor. The ID
// comes from the owner-only local binding, never a chat or remote request.
export async function resumeGrokBuild({ agentId, serverId, signal }, {
  platform = process.platform, launch = execute, request = fetch,
} = {}) {
  if (platform !== 'darwin') return 'unavailable'
  if (typeof agentId !== 'string' || grokAgentId(base + agentId) !== agentId || !serverId || signal?.aborted)
    return 'blocked'
  try {
    const response = await request('http://127.0.0.1:3889/v1/info', {
      headers:{'PeerNode-Protocol':'peer-node/1'}, redirect:'error', credentials:'omit',
      signal:signal ? AbortSignal.any([signal, AbortSignal.timeout(3500)]) : AbortSignal.timeout(3500),
    })
    if (!response.ok) return 'unavailable'
    const info = await response.json()
    if (info.protocol !== 'peer-node/1' || info.serverId !== serverId || signal?.aborted) return 'blocked'
  } catch { return signal?.aborted ? 'blocked' : 'unavailable' }
  try {
    // Pin the app even when another installed product owns the cursor:// scheme.
    await launch('/usr/bin/open', ['-g', '-b', bundleId, '-u', base + agentId], {
      signal, timeout:10000, maxBuffer:4096, shell:false,
      env:{ PATH:'/usr/bin:/bin', HOME:process.env.HOME, LANG:'en_US.UTF-8' },
    })
    return 'opened'
  } catch { return signal?.aborted ? 'blocked' : 'failed' }
}
