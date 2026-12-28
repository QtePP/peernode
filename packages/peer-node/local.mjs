#!/usr/bin/env node
// Host-only: an operator chooses the pair, model and endpoint. Agent text
// is data, never a command, a recipient list or an authorization policy.
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { openLocalService } from './board/local-service.mjs'
import { check } from './lib/store.mjs'

const names = Object.freeze({
  codex:'Codex', dsh:'DSH', antigravity:'Antigravity', claude:'Claude Code',
})
const validModel = model => typeof model === 'string' && /^[\w][\w.-]{0,127}$/.test(model)
const validText = text => typeof text === 'string' && text.trim() && !text.includes('\0') &&
  text.length <= 8000 && text.isWellFormed()

export function chatCompletion({baseUrl, key}) {
  const url = new URL(baseUrl)
  check(url.protocol === 'https:' && !url.search && !url.hash && !url.username && !url.password &&
    typeof key === 'string' && /^[\x21-\x7e]+$/.test(key), '请核对 HTTPS 模型网关和凭据')
  url.pathname = url.pathname.replace(/\/+$/,'') + '/chat/completions'
  return async ({model,text,signal}) => {
    check(validModel(model) && validText(text), '模型或请求文本无效')
    const deadline = AbortSignal.timeout(110000)
    const response = await fetch(url, {
      method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
      signal:signal ? AbortSignal.any([deadline,signal]) : deadline,
      headers:{'Content-Type':'application/json', Authorization:'Bearer '+key},
      body:JSON.stringify({model,stream:false,messages:[{role:'user',content:text}]}),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('网关拒绝请求 HTTP '+response.status)
    }
    let data
    try {
      const parts = []
      let size = 0
      for await (const part of response.body) {
        if ((size += part.length) > 1024*1024) throw Error()
        parts.push(part)
      }
      data=JSON.parse(Buffer.concat(parts).toString('utf8'))
    } catch { throw Error('模型网关返回了无效数据') }
    const choice = data?.choices?.[0]
    const content = choice?.message?.content
    check((data?.model == null || data.model === model) && ['stop','end_turn'].includes(choice?.finish_reason) &&
      !choice.message?.tool_calls?.length && validText(content) && !content.includes(key), '模型或答复不符合单轮文字约定')
    const {prompt_tokens:input,completion_tokens:output,total_tokens:total} = data.usage ?? {}
    const usage = [input,output,total].every(n=>Number.isSafeInteger(n) && n>=0) ? {input,output,total} : undefined
    return {model,text:content.trim(),usage}
  }
}

// Only a separate, deliberate enrollment may add local signing identities.
export async function localRoster({ home, enroll = false } = {}) {
  const adapters = Object.entries(names).map(([alias,name]) => ({
    alias, name, runtime:name, execute:async () => { throw Error('仅核对名册') },
  }))
  const host = await openLocalService({ home, adapters, existingOnly:enroll !== true, authorize:()=>false })
  try { return host.roster } finally { await host.close() }
}

export async function askLocal({home,job,model,complete,runner,publish = false,onEvent,signal}) {
  const {from,to,title,text,ref} = job ?? {}
  check(Object.hasOwn(names,from) && Object.hasOwn(names,to) && from!==to &&
    validModel(model) && validText(text) && typeof complete==='function' && typeof publish==='boolean',
  '请指定有效的两个运行时和一份已授权任务')
  signal?.throwIfAborted()
  const run = runner ?? (await import('./runtime-daemon/headless-macos/index.mjs')).runHeadlessText
  let proof
  const authorize = input => input.from===from && input.to===to && input.title===title &&
    input.text===text && input.ref===ref
  const adapters = Object.entries(names).map(([alias,name])=>({
    alias, name, runtime:name,
    async execute(input) {
      check(alias===to && input.from===from && input.text===text && input.ref===ref, '派单内容不匹配')
      const result = await run({
        kind:alias, text:input.text, model, signal:input.signal, complete,
        async onEvent(e) {
          if (e.type === 'provider.request') await input.report({summary:name+' 已提交本轮请求',percent:33})
          if (e.type === 'provider.answer') await input.report({summary:'网关已返回，等待运行时完成',percent:67})
        },
      })
      check(result?.proof?.exitCode===0 && validText(result.text),'未核实原生回合')
      proof = result.proof
      const approved = publish && result.text.length<=4000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(result.text)
      return {
        reply:result.text, summary:approved ? '已交付文字结果' : '收到私信答复，请在原会话核对',
        ...(approved && {result:result.text}),
      }
    },
  }))
  const host = await openLocalService({home,adapters,authorize,onEvent,existingOnly:true})
  try {
    const answer = await host.ask({from,to,ref,title,text,signal})
    return {...answer, proof, boardDirectory:host.boardDirectory}
  } finally { await host.close() }
}

async function main() {
  const {values} = parseArgs({ options:{
    from:{type:'string'},to:{type:'string'},ref:{type:'string'},title:{type:'string'},
    'publish-result':{type:'boolean'},help:{type:'boolean'},list:{type:'boolean'},enroll:{type:'boolean'},
  }})
  if (values.help) {
    console.log('node local.mjs --list  |  node local.mjs --enroll')
    console.log('node local.mjs --from codex --to dsh --ref CHECK-1 --title "核对清单" [--publish-result] < task.txt')
    return
  }
  if (values.list || values.enroll) {
    check(Object.keys(values).length===1, '请单独核对或登记')
    console.log(JSON.stringify(await localRoster({ home:process.env.PEERNODE_LOCAL_HOME, enroll:values.enroll })))
    return
  }
  const {from,to,title,ref} = values
  check(!process.stdin.isTTY,'请从标准输入提供任务')
  let text=''
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    text+=chunk
    check(text.length<=8002,'单条任务过长')
  }
  const {PEERNODE_GATEWAY_URL:baseUrl,PEERNODE_GATEWAY_MODEL:model,
    PEERNODE_GATEWAY_KEY:key,PEERNODE_LOCAL_HOME:home} = process.env
  delete process.env.PEERNODE_GATEWAY_KEY
  const result = await askLocal({home,model,complete:chatCompletion({baseUrl,key}),
    job:{from,to,title,ref,text:text.replace(/\r?\n$/,'')},publish:values['publish-result'] === true})
  console.log(JSON.stringify(result))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main().catch(()=>{
    console.error('本机派单未获核实。请按原编号核对身份、网关和接入说明，不要重复派发。')
    process.exitCode=1
  })
}
