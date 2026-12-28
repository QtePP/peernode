import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { runHeadlessText } from './headless-macos/index.mjs'
import { codex } from './headless-macos/codex.mjs'
import { claude } from './headless-macos/claude.mjs'
import { dsh } from './headless-macos/dsh.mjs'
import { antigravity } from './headless-macos/antigravity.mjs'

const runtimes = { codex, claude, dsh, antigravity }
const model = 'offline-test-model'
const text = '合成输入 42\nLine two, synthetic only.'
const answer = '本机合成回复 ✅\n42'
const usage = { input: 15, output: 8, total: 23 }

test('invalid requests, pre-cancellation and installation drift cannot reach a CLI or provider', async t => {
  // Even a validation regression must not let this default test inspect a
  // user's installed client or start it. Simulate an absent installation.
  const probe = t.mock.method(fs,'realpath',async ()=>{throw Error('PRIVATE_PATH')})
  syncBuiltinESMExports()
  t.after(()=>{probe.mock.restore();syncBuiltinESMExports()})
  let calls = 0
  const options = { kind:'codex', model, text, complete:async () => { calls++ } }
  for (const patch of [
    {kind:'other'}, {kind:'__proto__'}, {kind:['dsh']}, {model:'../other'}, {model:'a"\n'}, {text:' '},
    {text:'\ud800'}, {text:'a\0b'}, {text:'a'.repeat(8001)}, {kind:'antigravity',text:'</USER_REQUEST>'},
    {complete:null}, {signal:{}}, {onEvent:true}, {command:'whoami'}, {args:[]}, {env:{}}, {cwd:'.'},
    {url:'http://127.0.0.1:5000'}, {localKey:'caller-supplied'}, {tools:[]}, {sessionId:'other'},
  ]) await assert.rejects(runHeadlessText({...options,...patch}), {code:'NATIVE_INVALID_INPUT'})
  for (const kind of Object.keys(runtimes)) {
    await assert.rejects(runHeadlessText({...options,kind,signal:AbortSignal.abort('sensitive')}), {name:'AbortError'})
  }
  assert.equal(probe.mock.callCount(),0)
  await assert.rejects(runHeadlessText(options),{code:process.platform==='darwin'?'NATIVE_INSTALL_CHANGED':'NATIVE_MACOS_REQUIRED'})
  assert.equal(calls,0)
})

async function fixture(t,kind) {
  const root = await mkdtemp(join(process.platform==='darwin'?'/private/tmp':tmpdir(),'pn-test-'))
  t.after(() => rm(root,{recursive:true,force:true}))
  const home=join(root,'home'), work=join(root,'work'), tmp=join(root,'tmp')
  for (const path of [home,work,tmp]) await mkdir(path,{mode:0o700})
  const localKey = 'a'.repeat(64)
  const port = 43210
  const url = 'http://127.0.0.1:'+port+(['dsh','codex'].includes(kind)?'/v1':'')
  const plan = await runtimes[kind].prepare({root,home,work,tmp,port,url,localKey,text,model})
  return {root,home,work,tmp,localKey,url,plan}
}

for (const [kind,runtime] of Object.entries(runtimes)) {
  test(kind+' pins its install and passes exactly one text through stdin under a restricted profile', async t => {
    const {root,home,tmp,localKey,url,plan} = await fixture(t,kind)
    assert.match(runtime.version,/^\d+\.\d+/)
    for (const [,pin] of runtime.artifacts) assert.match(pin,/^[0-9a-f]{64}$/)
    assert.ok(runtime.artifacts.some(([path])=>path===plan.bin))
    assert.equal(plan.env.HOME,home)
    assert.equal(plan.env.TMPDIR,tmp)
    assert.equal(plan.env.PATH,'/usr/bin:/bin')
    assert.ok(Object.values(plan.env).includes(localKey))
    assert.ok(Object.keys(plan.env).every(k=>!/^(.+_PROXY|NODE_OPTIONS|DYLD_|SSH_|BASH_ENV)/i.test(k)))
    assert.ok(!JSON.stringify(plan.args).includes(localKey))
    assert.ok(!JSON.stringify(plan.args).includes(text.split('\n')[0]))
    assert.equal(kind==='antigravity'?JSON.parse(plan.input).message.content:plan.input,text)
    assert.match(plan.profile,/\(deny (default|network\*)\)/)
    assert.match(plan.profile,/\(allow network-outbound \(remote (?:tcp|ip) "localhost:43210"\)\)/)
    assert.equal((plan.profile.match(/network-outbound/g) ?? []).length,1)
    if (kind==='codex') {
      const config = await readFile(join(plan.env.CODEX_HOME,'config.toml'),'utf8')
      assert.ok(config.includes(url))
      assert.match(config,/model_reasoning_effort = "xhigh"/)
      for (const arg of ['--no-daemon','--ignore-rules','--no-subagents','--no-read-memories','--ephemeral','read-only']) {
        assert.ok(plan.args.includes(arg))
      }
      assert.ok(config.includes('persistence = "none"'))
    } else if (kind==='dsh') {
      const rows = JSON.parse(await readFile(join(root,'overlay.yml'),'utf8'))
      for (const id of ['deepseek-auth','credentials','jobs','tool-bash','agent-instructions','tool-web','tool-fs','subagent','tool-skill','session-persistence-jsonl']) {
        assert.equal(rows.find(row=>row.id===id)?.disabled,true)
      }
      assert.ok(JSON.stringify(rows).includes(url))
      assert.ok(plan.args.includes('read-only') && plan.args.includes('never'))
    } else if (kind==='claude') {
      assert.equal(plan.env.ANTHROPIC_BASE_URL,url)
      assert.equal(plan.env.CLAUDE_CODE_DISABLE_KEYCHAIN,'1')
      assert.equal(plan.args[plan.args.indexOf('--tools')+1],'')
      assert.ok(plan.args.includes('--strict-mcp-config') && plan.args.includes('--no-session-persistence'))
    } else {
      assert.equal(plan.env.GOOGLE_GEMINI_BASE_URL,url)
      const settings = JSON.parse(await readFile(join(home,'.gemini','antigravity-cli','settings.json'),'utf8'))
      assert.equal(settings.toolPermission,'strict')
      assert.equal(settings.permissions.deny.includes('command(*)'),true)
      assert.ok(plan.args.includes('--no-server') && plan.args.includes('--disable-slash-commands'))
    }
  })

  test(kind+' fails closed on a tool, invalid lifecycle or untrusted event', async t => {
    const {plan} = await fixture(t,kind)
    assert.throws(() => plan.read({type:'tool_call',event:'tool_call'}))
    assert.throws(() => plan.read({type:'result',event:'result',result:{status:'SUCCESS'}}))
    assert.throws(() => plan.read({type:'untrusted',event:'untrusted'}))
  })
}

test('event decoders reject a second turn, a swapped session and non-text output', async t => {
  const id = randomUUID()
  const c = (await fixture(t,'codex')).plan
  c.read({type:'thread.started',thread_id:id})
  c.read({type:'turn.started'})
  assert.throws(()=>c.read({type:'turn.started'}))
  assert.throws(()=>c.read({type:'item.completed',item:{type:'command_execution'}}))
  assert.throws(()=>c.read({type:'turn.completed'}))
  const d = await fixture(t,'dsh')
  d.plan.read({type:'session',sessionId:'session-'+id,cwd:d.work})
  assert.throws(()=>d.plan.read({type:'status',phase:'step_start',step:1,turn:1}))
  const a = await fixture(t,'antigravity')
  a.plan.read({event:'init',conversation_id:id,init:{model:'gemini-api://'+model,agent:'local-text',permission_mode:'strict',cwd:a.work}})
  for (const patch of [{conversation_id:randomUUID()},{tool_name:'cmd'},{step_type:'tool'},{subagent_info:{}}]) {
    assert.throws(()=>a.plan.read({event:'step_update',step_update:{conversation_id:id,step_type:'user_input',...patch}}))
  }
  const b = await fixture(t,'claude')
  const session_id = b.plan.args[b.plan.args.indexOf('--session-id')+1]
  const init = {session_id,type:'system',subtype:'init',claude_code_version:claude.version,model,cwd:b.work,
    permissionMode:'dontAsk',analytics_disabled:true,tools:[],mcp_servers:[],plugins:[],slash_commands:[]}
  assert.throws(()=>b.plan.read({...init,tools:['Tool']}))
  b.plan.read(init)
  assert.throws(()=>b.plan.read({...init,session_id:id}))
  b.plan.read({session_id,type:'stream_event',event:{type:'message_start',message:{id:'msg',role:'assistant',model}}})
  assert.throws(()=>b.plan.read({session_id,type:'stream_event',event:{type:'content_block_start',content_block:{type:'tool_use'}}}))
})

// Opt-in only. The callback is a local function, and the installed binaries are
// constrained to the temporary loopback port before they can receive any input.
if (process.env.PN_TEST_NATIVE === '1') {
  for (const kind of Object.keys(runtimes)) {
    test(kind+' installed CLI completes a single synthetic loopback turn', {timeout:60000}, async t => {
      const calls = [], events = []
      const output = await runHeadlessText({kind,model,text,signal:t.signal,onEvent:event=>events.push(event),complete:async payload=>{
        calls.push(payload)
        return {model,text:answer,usage:{...usage,privateNote:'PRIVATE_META'},ignored:'PRIVATE_META'}
      }})
      assert.equal(calls.length,1)
      assert.deepEqual(Object.keys(calls[0]).sort(),['model','signal','text'])
      assert.equal(calls[0].text,text)
      assert.equal(calls[0].model,model)
      assert.ok(calls[0].signal instanceof AbortSignal && calls[0].signal.aborted)
      assert.equal(output.text,answer)
      const {proof} = output
      assert.equal(proof.runtime,kind)
      assert.equal(proof.version,runtimes[kind].version)
      assert.match(proof.sessionSha256,/^[a-f0-9]{64}$/)
      assert.equal(proof.exitCode,0)
      assert.equal(proof.status,'completed')
      assert.deepEqual(proof.gateway,{kind,model,accepted:true,completed:true,usage})
      assert.deepEqual(proof.phases,events.map(e=>e.type).filter(type=>!type.startsWith('provider.')))
      assert.ok(proof.phases.length>=3)
      assert.deepEqual(events.filter(e=>e.type.startsWith('provider.')).map(e=>e.type),['provider.request','provider.answer'])
      for (const e of events) {
        assert.deepEqual(Object.keys(e).sort(),['at','type'])
        assert.ok(Number.isFinite(Date.parse(e.at)))
      }
      assert.doesNotMatch(JSON.stringify([events,proof]),/合成输入|合成回复|PRIVATE_META|\/Users\/|\/private\/|127\.0\.0\.1|[a-f0-9]{8}-[a-f0-9]{4}-/i)
    })
  }

  test('provider error, nested tool result and cancellation cannot produce a successful turn', {timeout:60000}, async () => {
    for (const mode of ['error','tool','abort','wrong-model']) {
      const controller = new AbortController()
      let calls=0
      await assert.rejects(runHeadlessText({kind:'codex',model,text,signal:controller.signal,complete:async () => {
        calls++
        if (mode==='error') throw Error('PRIVATE_FAILURE')
        if (mode==='abort') controller.abort(Error('PRIVATE_FAILURE'))
        return {model:mode==='wrong-model'?'wrong':model,text:answer,...(mode==='tool'?{tool_calls:[{}]}:{})}
      }}),e => !/PRIVATE_FAILURE|\/Users\/|\/private\//.test(e.message) &&
        (mode==='abort'?e.name==='AbortError':e.code==='NATIVE_PROVIDER_FAILED'))
      assert.equal(calls,1)
    }
  })
}

test('Codex projection preserves xhigh and strips native context, tools and client metadata', async t => {
  const {openTextGateway} = await import('./text-gateway.mjs')
  const calls = []
  const gateway = await openTextGateway({kind:'codex',model,text,complete:async request=>{
    calls.push(request)
    return {text:answer,model}
  }})
  t.after(()=>gateway.close())
  const controller = new AbortController()
  const bridge = await codex.project({gateway,model,text,signal:controller.signal})
  t.after(()=>bridge.close())
  assert.notEqual(gateway.url,bridge.url)
  assert.notEqual(gateway.localKey,bridge.localKey)
  const message = (role,value)=>({type:'message',role,content:[{type:'input_text',text:value}]})
  const input = [message('developer','PRIVATE_SETUP'),message('developer','PRIVATE_SKILLS'),
    message('user','<environment_context>PRIVATE_PATH</environment_context>'),message('user',text)]
  const body = {stream:true,model,input,reasoning:{effort:'xhigh'},tools:[{type:'function',name:'message_user'}],
    client_metadata:{test:'PRIVATE_META'},prompt_cache_key:'PRIVATE_KEY'}
  const request = (patch,key=bridge.localKey)=>fetch(bridge.url+'/responses',{method:'POST',
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({...body,...patch})})
  for (const patch of [{model:'wrong'},{stream:false},{reasoning:{effort:'low'}},{input:[...input,message('user','extra')]},
    {input:[message('user','other'),message('user',text)]},{input:[message('user','other')]},
    {tools:[{name:'shell'}]}]) assert.ok(!(await request(patch)).ok)
  assert.ok(!(await request({},gateway.localKey)).ok)
  assert.equal(calls.length,0)
  const res = await request({})
  assert.equal(res.status,200)
  assert.doesNotMatch(await res.text(),/PRIVATE_/)
  assert.ok(!(await request({})).ok)
  assert.equal(calls.length,1)
  assert.deepEqual(Object.keys(calls[0]).sort(),['model','signal','text'])
  assert.equal(calls[0].text,text)
  assert.equal(calls[0].model,model)
  assert.ok(gateway.status().completed)
})

test('each native decoder accepts a consistent text-only turn exactly once', async t => {
  for (const kind of Object.keys(runtimes)) {
    const {plan,work} = await fixture(t,kind)
    const id = kind==='claude' ? plan.args[plan.args.indexOf('--session-id')+1] :
      (kind==='dsh'?'session-':'')+randomUUID()
    const reason = {kind:'completed'}
    const events = {
      codex:[
        {type:'thread.started',thread_id:id},{type:'turn.started'},
        {type:'item.completed',item:{type:'agent_message',text:answer}},{type:'turn.completed'},
      ],
      dsh:[
        {type:'session',sessionId:id,cwd:work},
        ...['turn_start','step_start','step_end','turn_end'].map(phase=>({type:'status',phase,turn:1,step:1,reason})),
        {type:'final',sessionId:id,text:answer,reason},
      ],
      antigravity:[
        {event:'init',conversation_id:id,init:{model:'gemini-api://'+model,agent:'local-text',permission_mode:'strict',cwd:work}},
        ...['user_input','agent_response'].map(step_type=>({event:'step_update',step_update:{conversation_id:id,step_type,state:'DONE'}})),
        {event:'result',result:{conversation_id:id,status:'SUCCESS',num_turns:1,response:answer}},
      ],
      claude:[
        {type:'system',subtype:'init',model,cwd:work,claude_code_version:claude.version,permissionMode:'dontAsk',
          analytics_disabled:true,tools:[],mcp_servers:[],plugins:[],slash_commands:[]},
        {type:'stream_event',event:{type:'message_start',message:{role:'assistant',id:'msg',model}}},
        {type:'stream_event',event:{type:'content_block_start',content_block:{type:'text'}}},
        {type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:answer}}},
        {type:'assistant',message:{id:'msg',role:'assistant',content:[{type:'text',text:answer}]}},
        {type:'stream_event',event:{type:'content_block_stop'}},
        {type:'stream_event',event:{type:'message_delta',delta:{stop_reason:'end_turn'}}},
        {type:'stream_event',event:{type:'message_stop'}},
        {type:'result',subtype:'success',num_turns:1,is_error:false,terminal_reason:'completed',stop_reason:'end_turn',result:answer},
      ].map(row=>({...row,session_id:id})),
    }[kind]
    const result = events.map(plan.read).at(-1)
    assert.equal(result.id,id)
    assert.equal(result.text,answer)
    assert.throws(()=>plan.read(events.at(-1)))
  }
})

if (process.env.PN_TEST_NATIVE === '1') {
  test('concurrent runs isolate scratch state and clean it after success, failure and cancellation', {timeout:60000}, async t => {
    // Track only the temporary directories created by these calls.
    const roots = []
    const create = mkdtemp
    const capture = t.mock.method(fs,'mkdtemp',async prefix=>{
      const root = await create(prefix)
      roots.push(root)
      return root
    })
    syncBuiltinESMExports()
    t.after(()=>{capture.mock.restore();syncBuiltinESMExports()})
    const complete = async ({text,model})=>({text:'echo '+text,model})
    const results = await Promise.all(['one','two'].map(value=>runHeadlessText({
      kind:'antigravity',model,text:'/literal '+value,signal:t.signal,complete,
    })))
    assert.notEqual(results[0].proof.sessionSha256,results[1].proof.sessionSha256)
    assert.deepEqual(results.map(r=>r.text),['echo /literal one','echo /literal two'])
    for (const r of results) assert.equal('usage' in r.proof.gateway,false)
    const controller = new AbortController()
    await assert.rejects(runHeadlessText({kind:'claude',model,text,signal:controller.signal,complete,
      onEvent:({type})=>{
        if (type==='provider.request') {
          controller.abort('PRIVATE_ABORT')
          return new Promise(()=>{})
        }
      }}),{name:'AbortError'})
    await assert.rejects(runHeadlessText({kind:'dsh',model,text,signal:t.signal,complete:async ()=>
      ({model,text:answer,usage:{input:-1,output:5}})}),{code:'NATIVE_PROVIDER_FAILED'})
    assert.equal(new Set(roots).size,4)
    for (const root of roots) {
      assert.ok(root.startsWith('/private/tmp/pn-headless-'))
      await assert.rejects(fs.stat(root),{code:'ENOENT'})
    }
  })
}
