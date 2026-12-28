// Trusted host entry point. No user-supplied binaries, ports, environment,
// credentials, working directories or session identifiers are accepted.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { openTextGateway } from '../text-gateway.mjs'
import { antigravity } from './antigravity.mjs'
import { claude } from './claude.mjs'
import { codex } from './codex.mjs'
import { dsh } from './dsh.mjs'

const runtimes = {antigravity,claude,codex,dsh}
const keys = ['kind','model','text','complete','signal','onEvent']
const issue = code => Object.assign(Error(code),{code})
const aborted = () => Object.assign(issue('NATIVE_ABORTED'),{name:'AbortError'})

async function verifyInstallation(runtime,signal) {
  for (const [path,pin] of runtime.artifacts) {
    signal.throwIfAborted()
    if (await realpath(path) !== path) throw issue('NATIVE_INSTALL_CHANGED')
    const hash = createHash('sha256')
    for await (const block of createReadStream(path,{signal})) hash.update(block)
    if (hash.digest('hex') !== pin) throw issue('NATIVE_INSTALL_CHANGED')
  }
}

// Stop a stalled observer on cancellation. Neither observer errors nor raw CLI
// stdout/stderr are safe to include in public error messages.
async function observe(fn,type,signal) {
  if (!fn) return
  signal.throwIfAborted()
  let stop
  const cancelled = new Promise((_,reject)=>{ stop=()=>reject(aborted()) })
  signal.addEventListener('abort',stop,{once:true})
  try {
    await Promise.race([Promise.resolve().then(()=>fn({type,at:new Date().toISOString()})),cancelled])
  } finally {
    signal.removeEventListener('abort',stop)
  }
}

async function execute(plan,{root,work,home,tmp},signal,publish) {
  const params = {BIN:plan.bin,ROOT:root,CWD:work,HOME:home,TMP:tmp,DSH:join(root,'dsh')}
  const defs = Object.entries(params).flatMap(([name,value])=>['-D',name+'='+value])
  signal.throwIfAborted()
  const child = spawn('/usr/bin/sandbox-exec',[...defs,'-p',plan.profile,plan.bin,...plan.args],
    {cwd:work,env:plan.env,stdio:['pipe','pipe','ignore']})
  const closed = new Promise(resolve => child.once('close',(code,signal)=>resolve({code,signal})))
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  let failed = false, result, pending = '', bytes = 0
  const fail = () => { failed=true; stop() }
  child.once('error',fail)
  child.stdin.once('error',fail)
  child.stdout.once('error',fail)
  signal.addEventListener('abort',stop,{once:true})
  const read = async line => {
    if (!line.trim()) return
    if (result) throw issue('NATIVE_TRAILING_EVENT')
    const event = plan.read(JSON.parse(line))
    if (!event) return
    if (event.id && event.text) result = event
    await publish(event.type)
  }
  try {
    child.stdin.end(plan.input)
    for await (const chunk of child.stdout.setEncoding('utf8')) {
      signal.throwIfAborted()
      if ((bytes += Buffer.byteLength(chunk)) > 4*1024*1024) throw issue('NATIVE_OUTPUT_LIMIT')
      const lines = (pending+chunk).split('\n')
      pending = lines.pop()
      for (const line of lines) await read(line)
    }
    await read(pending)
    const status = await closed
    signal.throwIfAborted()
    if (failed || status.code !== 0 || status.signal || !result) throw issue('NATIVE_INCOMPLETE')
    return {...result,exitCode:status.code}
  } finally {
    signal.removeEventListener('abort',stop)
    stop()
    await closed
  }
}

function textReply(result,model) {
  if (result?.model !== model || typeof result.text !== 'string' || !result.text.trim() ||
      result.text.length > 8000 || !result.text.isWellFormed() ||
      ['tool_calls','toolCalls','function_call','tools'].some(key=>result[key]!=null)) {
    throw issue('NATIVE_PROVIDER_FAILED')
  }
  const reply = {model,text:result.text}
  if (result.usage != null) {
    const {input,output,total} = result.usage
    if (![input,output,total ?? input+output].every(n=>Number.isSafeInteger(n) && n>=0)) {
      throw issue('NATIVE_PROVIDER_FAILED')
    }
    reply.usage = total == null ? {input,output} : {input,output,total}
  }
  return reply
}

export async function runHeadlessText(options) {
  const {kind,text,model,complete,signal,onEvent} = options ?? {}
  if (!options || Object.keys(options).some(k=>!keys.includes(k)) ||
      typeof kind !== 'string' || !Object.hasOwn(runtimes,kind) || typeof complete !== 'function' ||
      (signal != null && !(signal instanceof AbortSignal)) || (onEvent != null && typeof onEvent !== 'function') ||
      typeof model !== 'string' || !/^[\w][\w.-]{0,127}$/.test(model) ||
      typeof text !== 'string' || !text.trim() || text.length>8000 || text.includes('\0') || !text.isWellFormed() ||
      (kind==='antigravity' && /<\/?USER_REQUEST>/i.test(text))) throw issue('NATIVE_INVALID_INPUT')
  if (signal?.aborted) throw aborted()
  if (process.platform !== 'darwin') throw issue('NATIVE_MACOS_REQUIRED')

  const runtime = runtimes[kind]
  const stop = new AbortController()
  const timer = AbortSignal.timeout(runtime.timeout)
  const lifetime = AbortSignal.any([stop.signal,timer,...(signal?[signal]:[])])
  const phases = []
  let root, gateway, bridge, reply, providerFailed = false, stage = 'NATIVE_INSTALL_CHANGED'
  const publish = async type => {
    if (!type.startsWith('provider.')) phases.push(type)
    await observe(onEvent,type,lifetime)
  }
  try {
    await verifyInstallation(runtime,lifetime)
    stage = 'NATIVE_SETUP_FAILED'
    root = await mkdtemp('/private/tmp/pn-headless-')
    if (await realpath(root) !== root) throw issue(stage)
    const home = join(root,'home')
    const parent = kind==='antigravity' ? home : root
    const dirs = {root,home,work:join(parent,'work'),tmp:join(parent,'tmp')}
    for (const dir of [home,dirs.work,dirs.tmp]) await mkdir(dir,{mode:0o700})
    gateway = await openTextGateway({kind,text,model,signal:lifetime,complete:async request => {
      try {
        await publish('provider.request')
        request.signal.throwIfAborted()
        reply = textReply(await complete(request),model)
        request.signal.throwIfAborted()
        await publish('provider.answer')
        return reply
      } catch {
        providerFailed = true
        stop.abort()
        throw issue('NATIVE_PROVIDER_FAILED')
      }
    }})
    if (runtime.project) bridge = await runtime.project({gateway,model,text,signal:lifetime})
    const {url,localKey} = bridge ?? gateway
    const port = Number(new URL(url).port)
    if (url !== 'http://127.0.0.1:'+port+(['dsh','codex'].includes(kind)?'/v1':'') ||
        port<1024 || port>65535 || !/^[a-f0-9]{64}$/.test(localKey)) throw issue(stage)
    const plan = await runtime.prepare({...dirs,port,url,localKey,text,model})
    stage = 'NATIVE_PROCESS_FAILED'
    const result = await execute(plan,dirs,lifetime,publish)
    const status = gateway.status()
    stage = 'NATIVE_OUTPUT_MISMATCH'
    if (!status.accepted || !status.completed || !reply ||
        (result.text !== reply.text && !(kind==='antigravity' && result.text === reply.text+'\n'))) throw issue(stage)
    if (kind==='codex' && reply.usage && (reply.usage.input !== result.usage?.input_tokens ||
        reply.usage.output !== result.usage?.output_tokens)) throw issue(stage)
    if (reply.usage) status.usage = reply.usage
    return { text:reply.text, proof:{
      runtime:kind,version:runtime.version,status:'completed',exitCode:result.exitCode,phases,
      sessionSha256:createHash('sha256').update(result.id).digest('hex'),gateway:status,
    }}
  } catch {
    if (signal?.aborted) throw aborted()
    if (timer.aborted) throw issue('NATIVE_TIMEOUT')
    throw issue(providerFailed?'NATIVE_PROVIDER_FAILED':stage)
  } finally {
    stop.abort()
    await Promise.all([bridge?.close(),gateway?.close()])
    if (root) await rm(root,{recursive:true,force:true,maxRetries:3}).catch(()=>{throw issue('NATIVE_CLEANUP_FAILED')})
  }
}
