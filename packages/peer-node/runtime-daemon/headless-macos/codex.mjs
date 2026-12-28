import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const bin = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'

function config(model, url, dir) {
  return `model = ${JSON.stringify(model)}
model_provider = "loopback"
model_reasoning_effort = "xhigh"
sandbox_mode = "read-only"
approval_policy = "never"
web_search = "disabled"
project_doc_max_bytes = 0
project_root_markers = []
cli_auth_credentials_store = "file"
mcp_oauth_credentials_store = "file"
check_for_update_on_startup = false
model_instructions_file = ${JSON.stringify(join(dir,'direct.txt'))}

[model_providers.loopback]
name = "Local loopback"
base_url = ${JSON.stringify(url)}
wire_api = "responses"
env_key = "LOCAL_CODEX_PLACEHOLDER"
requires_openai_auth = false
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0

[features]
apps = false
plugins = false
hooks = false
shell_tool = false
shell_snapshot = false
unified_exec = false
memories = false
browser_use = false
browser_use_external = false
computer_use = false
image_generation = false
view_image = false
mcp_connection_sharing = false
api_key_model_discovery = false
model_catalog_in_context = false
skip_host_skill_discovery = true
multi_agent_v2 = false
sleep_tool = false
goals = false
request_permissions_tool = false
enable_request_compression = false
daemon_auto_start = false
system_proxy_fallback = false
unbounded_connection_retries = false

[agents]
enabled = false
[analytics]
enabled = false
[feedback]
enabled = false
[history]
persistence = "none"
`
}

function decoder() {
  let id, started = false, text, done = false
  return row => {
    if (done) throw Error('Trailing event')
    const {type,item} = row
    if (type === 'thread.started' && !id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(row.thread_id)) {
      id = row.thread_id
    } else if (type === 'turn.started' && id && !started) {
      started = true
    } else if (type === 'item.completed' && item?.type === 'agent_message' && started &&
        text === undefined && typeof item.text === 'string' && item.text.trim()) {
      text = item.text
    } else if (type === 'item.completed' && item?.type === 'error' && item.severity === 'warning') {
      return // Never include warning text or paths.
    } else if (type === 'turn.completed' && started && text) {
      done = true
      return {type,id,text,usage:row.usage}
    } else throw Error('Unexpected Codex event')
    return {type}
  }
}

export const codex = {
  project,
  version:'0.180.0-alpha.5.1',
  artifacts:[[bin,'f1216cc853fff4bb8a82febef6aa2b6f5569741df1d35fd69c778127b9e1e268']],
  timeout:300000,
  async prepare({root,home,tmp,port,url,localKey,text,model}) {
    const dir = join(root,'codex')
    await mkdir(dir,{mode:0o700})
    await writeFile(join(dir,'direct.txt'),'Use only the supplied text. Reply directly in plain text. No tools are available.',{mode:0o600})
    await writeFile(join(dir,'config.toml'),config(model,url,dir),{mode:0o600})
    return {
      bin, input:text, read:decoder(),
      env:{HOME:home,CODEX_HOME:dir,TMPDIR:tmp,PATH:'/usr/bin:/bin',SHELL:'/bin/sh',LOCAL_CODEX_PLACEHOLDER:localKey},
      args:['--no-daemon','exec','--strict-config','--ephemeral','--skip-git-repo-check','--ignore-rules',
        '--no-subagents','--no-read-memories','--web-search','disabled','--sandbox','read-only',
        '--effort','xhigh','--model',model,'--json','-'],
      profile:`(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote ip "localhost:${port}"))
(deny file-read*)
(allow file-read* (subpath "/usr") (subpath "/System") (subpath "/dev")
 (subpath "/private/etc") (subpath "/etc") (literal "/private") (literal "/private/tmp")
 (subpath "/private/var/run") (subpath "/var/run") (literal "/")
 (literal (param "BIN")) (subpath (param "ROOT")))
(deny mach-lookup (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))
(deny file-write*)
(allow file-write* (subpath (param "ROOT")) (literal "/dev/null"))
(deny process-exec)
(allow process-exec (literal (param "BIN")))`,
    }
  },
}

// Pinned exec sends developer messages, an environment_context message and
// a built-in message_user schema even with tools disabled. Neither credentials
// nor any native headers, fields or client metadata cross this second listener.
function matches(row,model,text) {
  const {input,tools} = row
  if (row.model !== model || row.stream !== true || row.reasoning?.effort !== 'xhigh' ||
      !Array.isArray(input) || !input.length || input.length > 4 ||
      !Array.isArray(tools) || tools.some(tool=>tool.name !== 'message_user')) return false
  const user = input.at(-1)
  if (user.role !== 'user' || user.content?.length !== 1 ||
      user.content[0]?.type !== 'input_text' || user.content[0].text !== text) return false
  return input.slice(0,-1).every((part,i)=>part.role === 'developer' ||
    (i === input.length-2 && part.role === 'user' && part.content?.length === 1 &&
    part.content[0]?.type === 'input_text' && part.content[0].text?.startsWith('<environment_context>')))
}

async function project({gateway,model,text,signal}) {
  signal.throwIfAborted()
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/v1$/.exec(gateway.url)
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) throw Error('Invalid local gateway')
  const localKey = randomBytes(32).toString('hex')
  const payload = JSON.stringify({model,stream:true,store:false,reasoning:{effort:'xhigh'},
    input:[{type:'message',role:'user',content:[{type:'input_text',text}]}],
    tools:[],tool_choice:'none',parallel_tool_calls:false})
  let accepted = false, port, closed
  const server = createServer(async (req,res)=>{
    const fail = status=>res.writeHead(status,{'Cache-Control':'no-store'}).end()
    if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== '127.0.0.1:'+port ||
        req.headers.origin || req.headers['sec-fetch-site'] || req.method !== 'POST' || req.url !== '/v1/responses' ||
        req.headers.authorization !== 'Bearer '+localKey) return fail(403)
    if (accepted || signal.aborted) return fail(409)
    try {
      let bytes = 0
      const chunks = []
      for await (const chunk of req) {
        if ((bytes+=chunk.length) > 4*1024*1024) return fail(413)
        chunks.push(chunk)
      }
      if (!matches(JSON.parse(Buffer.concat(chunks).toString('utf8')),model,text)) return fail(422)
    } catch { return fail(400) }
    if (accepted || signal.aborted) return fail(409)
    accepted = true
    try {
      // No ambient HTTP proxy, redirect handling, or inherited headers. Only
      // openTextGateway renders this response, from allowlisted text fields.
      const stream = await new Promise((resolve,reject)=>{
        const relay = request({host:'127.0.0.1',port:Number(match[1]),path:'/v1/responses',method:'POST',
          agent:false,signal,headers:{Authorization:'Bearer '+gateway.localKey,'Content-Type':'application/json',
            'Content-Length':Buffer.byteLength(payload),Accept:'text/event-stream'}},resolve)
        relay.once('error',reject)
        relay.end(payload)
      })
      if (stream.statusCode !== 200 || stream.headers['content-type'] !== 'text/event-stream') {
        stream.destroy()
        return fail(502)
      }
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
      await pipeline(stream,res,{signal})
    } catch {
      if (!res.headersSent) fail(502)
      else res.destroy()
    }
  })
  server.requestTimeout = 15000
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  port = server.address().port
  function close() {
    if (!closed) {
      signal.removeEventListener('abort',close)
      closed = new Promise(resolve=>server.close(resolve))
      server.closeAllConnections()
    }
    return closed
  }
  if (signal.aborted) {await close(); signal.throwIfAborted()}
  signal.addEventListener('abort',close,{once:true})
  return {url:'http://127.0.0.1:'+port+'/v1',localKey,close}
}
