// One local headless text turn. Each Harness retains its own client protocol.
// The trusted host receives exactly the pre-approved message and model, never
// the client's system context, filesystem hints, tool definitions or headers.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes, randomUUID } from 'node:crypto'

const contracts = {
  claude: { path:'/v1/messages', key:'x-api-key' },
  codex: { path:'/v1/responses', base:'/v1' },
  dsh: { path:'/v1/chat/completions', base:'/v1' },
  antigravity: { key:'x-goog-api-key' },
}
function accepts(kind, body, model, text) {
  if (kind === 'antigravity') {
    const user = body.contents?.[0]
    return body.contents?.length === 1 && user?.role === 'user' && user.parts?.length === 1 &&
      !/<\/?USER_REQUEST>/i.test(text) &&
      user.parts[0].text?.startsWith('<USER_REQUEST>\n' + text + '\n</USER_REQUEST>')
  }
  if (body.stream !== true || body.model !== model) return false
  const input = kind === 'codex' ? body.input : body.messages
  if (!Array.isArray(input) || input.length < 1 || input.length > 2) return false
  if (input.length === 2 && (kind !== 'dsh' || input[0]?.role !== 'system')) return false
  const user = input.at(-1)
  if (user?.role !== 'user') return false
  const parts = user.content
  if (typeof parts === 'string') return parts === text
  if (!Array.isArray(parts) || !parts.length) return false
  if (parts.length > 1 && (kind !== 'claude' ||
      parts.slice(0,-1).some(p => p.type !== 'text' || !p.text?.startsWith('<system-reminder>')))) return false
  const part = parts.at(-1)
  return part.type === (kind === 'codex' ? 'input_text' : 'text') && part.text === text
}

function streamText(res, kind, { model, text, usage }) {
  const input = usage?.input, output = usage?.output
  const total = usage?.total ?? (usage && input + output)
  if (usage && ![input,output,total].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error('Invalid usage')
  const id = randomUUID().replaceAll('-', '')
  res.writeHead(200, { 'Content-Type':'text/event-stream', 'Cache-Control':'no-store' })
  const send = data => res.write('data: ' + JSON.stringify(data) + '\n\n')
  if (kind === 'claude') {
    const event = (type, data) => {
      res.write('event: ' + type + '\n')
      send({type, ...data})
    }
    event('message_start',{message:{type:'message', role:'assistant', id:'msg_'+id, model,
      content:[], stop_reason:null, stop_sequence:null, usage:{ input_tokens:input ?? 0, output_tokens:0 }}})
    event('content_block_start',{index:0,content_block:{type:'text',text:''}})
    event('content_block_delta',{index:0,delta:{type:'text_delta',text}})
    event('content_block_stop',{index:0})
    event('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:output ?? 0}})
    event('message_stop')
  } else if (kind === 'codex') {
    const item = {id:'msg_'+id,type:'message',role:'assistant',status:'completed',
      content:[{type:'output_text',text,annotations:[]}]}
    send({type:'response.output_item.done',output_index:0,item})
    send({type:'response.completed',response:{id:'resp_'+id,model,status:'completed',output:[item],
      usage:usage && {input_tokens:input,output_tokens:output,total_tokens:total}}})
  } else if (kind === 'antigravity') {
    send({candidates:[{content:{role:'model',parts:[{text}]},index:0,finishReason:'STOP'}],modelVersion:model,
      usageMetadata:usage && {promptTokenCount:input,candidatesTokenCount:output,totalTokenCount:total}})
  } else {
    const chunk = {id:'chatcmpl-'+id,object:'chat.completion.chunk',created:Math.floor(Date.now()/1000),model}
    send({...chunk,choices:[{index:0,delta:{role:'assistant',content:text},finish_reason:null}]})
    send({...chunk,choices:[{index:0,delta:{},finish_reason:'stop'}],
      usage:usage && {prompt_tokens:input,completion_tokens:output,total_tokens:total}})
    res.write('data: [DONE]\n\n')
  }
  res.end()
}

export async function openTextGateway({ kind, model, text, complete, signal }) {
  signal?.throwIfAborted()
  if (!Object.hasOwn(contracts,kind) || typeof complete !== 'function' ||
      typeof model !== 'string' || !/^[\w][\w.-]{0,127}$/.test(model) ||
      typeof text !== 'string' || !text.trim() || text.length > 8000 || !text.isWellFormed()) {
    throw Error('Invalid text gateway configuration')
  }
  const { key, path, base='' } = contracts[kind]
  const route = path ?? '/v1beta/models/'+model+':streamGenerateContent?alt=sse'
  const localKey = randomBytes(32).toString('hex')
  const stop = new AbortController()
  const lifetime = signal ? AbortSignal.any([stop.signal, signal]) : stop.signal
  let accepted = false, completed = false, closed, port
  const server = createServer(async (req,res)=>{
    const fail = status => res.writeHead(status, {'Cache-Control':'no-store'}).end()
    if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== '127.0.0.1:'+port ||
        req.headers.origin || req.headers['sec-fetch-site']) return fail(403)
    if (kind === 'claude' && req.method === 'HEAD' && req.url === '/') return fail(204)
    if (req.method !== 'POST' || (req.url !== route && !(kind === 'claude' && req.url === route+'?beta=true')) ||
        (key ? req.headers[key] !== localKey : req.headers.authorization !== 'Bearer '+localKey)) return fail(403)
    if (accepted || lifetime.aborted) return fail(409)
    try {
      const parts = []
      let size = 0
      for await (const chunk of req) {
        if ((size += chunk.length) > 2*1024*1024) return fail(413)
        parts.push(chunk)
      }
      const body=JSON.parse(Buffer.concat(parts).toString('utf8'))
      if (!accepts(kind,body,model,text)) return fail(422)
    } catch { return fail(400) }
    if (accepted || lifetime.aborted) return fail(409)
    accepted = true
    try {
      const result = await complete({model,text,signal:lifetime})
      lifetime.throwIfAborted()
      if (result?.model !== model || typeof result.text !== 'string' || !result.text.trim() ||
          result.text.length > 8000 || !result.text.isWellFormed()) return fail(502)
      streamText(res,kind,result)
      completed = true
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
      signal?.removeEventListener('abort',close)
      stop.abort()
      closed = new Promise(resolve=>server.close(resolve))
      server.closeAllConnections()
    }
    return closed
  }
  if (signal?.aborted) { await close(); signal.throwIfAborted() }
  signal?.addEventListener('abort',close,{once:true})
  return {url:'http://127.0.0.1:'+port+base,localKey,close,status:()=>({kind,model,accepted,completed})}
}
