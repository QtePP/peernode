import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const app = '/Applications/DeepSeek Harness.app/Contents'
const bin = join(app,'Resources/runtime/cli/bin/dsh')
const provider = 'peernode-loopback'
const protocol = 'openai-completions'

// These row names come from the pinned app.asar dsh-base/cordis.patch.yml.
// Updating DSH requires reviewing the row inventory before changing the pin.
// "tools" and its registry provide empty services to AgentLoop. No tool
// providers are loaded. Native permission presets depend on a shell service.
const disabled = `
tool-plugin-manager plugin-manager hmr deepseek-llm-api-extensions session-log-deepseek
typert typert-loader typert-gateway remote-access session-title auxiliary-model
auxiliary-model-session-title auxiliary-model-timeline-report auxiliary-model-translation
auxiliary-model-auto-review session-title-llm user-questions plugin-package-inventory-deepseek
jobs config-editor settings authorization deepseek-account deepseek-auth credentials
session-persistence-jsonl attachment-local session-query-sqlite session-search-sqlite
working-directory working-directory-context storage storage-json storage-domain
session-projection-cache otel session-telemetry-otel cli-account session-environment
pwsh-sandbox shell-env tool-bash tool-pwsh tool-jobs fs-observation-policy tool-fs
tool-fs-search agent-instructions skill skill-filesystem tool-skill upstream-skills
commands command-feedback goal goal-round-driver command-goal plan-mode token-meter
compaction-basic command-compact subagent agent-team tool-agent-team subagent-spawn-in-process
subagent-fork-in-process tool-subagent-control tool-subagent tool-subagent-fork ptc-runtime
timeout-policy spill-local spill-policy session-checkpoint-policy tool-result-pruner
image-offload tool-todo tool-goal repeat-tool-reminder web web-search-deepseek web-deepseek-api
web-fetch-http tool-web mcp-resources tool-registry-ptc llm-deepseek llm-deepseek-account
`.trim().split(/\s+/).map(id => ({ id, disabled: true }))
function overlay(model, url) {
  const route = {
    api:protocol, apiKeyEnv:'PEERNODE_LOOPBACK_TOKEN', baseURL:url,
    defaultMaxTokens:4096, retryPolicy:{mode:'normal',maxRetries:0},
    compat:{supportsDeveloperRole:false,supportsStore:false,maxTokensField:'max_tokens'},
    models:[{id:model,contextWindow:131072}],
  }
  return JSON.stringify([...disabled,
    {id:'agent-default-model',config:{provider,model}},
    {id:'llm-pi-ai',config:{providers:{[provider]:route}}},
    {id:'system-prompt',config:{includeHarnessIdentity:true,includeRuntimeContext:false,personaPrefix:'',personaSuffix:''}},
  ])
}

function decoder(work) {
  const phases = ['turn_start','step_start','step_end','turn_end']
  let id, step = 0, done = false
  return row => {
    if (done) throw Error('Trailing event')
    const {type,phase,reason,sessionId} = row
    if (type === 'session' && !id && row.cwd === work && /^session-[0-9a-f-]{36}$/.test(sessionId)) {
      id = sessionId
    } else if (type === 'status' && id && phase === phases[step] && step < phases.length &&
        row.turn === 1 && (!phase.startsWith('step') || row.step === 1) &&
        (phase !== 'turn_end' || reason?.kind === 'completed')) {
      step++
      return {type:phase}
    } else if (id && (type === 'thinking' || type === 'text')) {
      return // Drop text deltas and any hidden reasoning.
    } else if (type === 'final' && id && sessionId === id && step === phases.length &&
        reason?.kind === 'completed' && typeof row.text === 'string' && row.text.trim()) {
      done = true
      return {type,id,text:row.text}
    } else throw Error('Unexpected DSH event')
    return {type}
  }
}

export const dsh = {
  version:'0.4.0-rc.1',
  artifacts:[
    [bin,'40b68f325593278f02a6e8192a2426636fe71123e4baf531daa6cedcfc5979cb'],
    [join(app,'Resources/app.asar'),'3df38dc9b5eb5fd27ea56d1ba717ead25df3bddac53868b2055bdf530fb4c0d9'],
    [join(app,'MacOS/DeepSeek Harness'),'986b66cea38d5912637dfeb22a61a677e2c52bfae8e7390c55d7bb9fb044b281'],
  ],
  timeout:180000,
  async prepare({root,home,work,tmp,port,url,localKey,text,model}) {
    const dir = join(root,'dsh')
    const file = join(root,'overlay.yml')
    await mkdir(dir,{mode:0o700})
    await writeFile(file,overlay(model,url),{mode:0o600})
    return {
      bin, input:text, read:decoder(work),
      env:{HOME:home,TMPDIR:tmp,DSH_HOME:dir,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',
        USER:'peernode',DSH_TELEMETRY_DISABLED:'1',DSH_PERMISSION_MODE:'read-only',PEERNODE_LOOPBACK_TOKEN:localKey},
      args:['--profile','headless','--patch',file,'--json','--permission-mode','read-only','--approval-policy','never','-'],
      // The pinned launcher uses /bin/sh, dirname, uname and the bundled
      // Electron binary with ELECTRON_RUN_AS_NODE. It never opens a window.
      profile:`(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote ip "localhost:${port}"))
(deny file-read*)
(allow file-read* (subpath "/usr") (subpath "/System") (subpath "/dev") (subpath "/bin")
 (literal "/private/var/select/sh") (subpath "/private/etc") (subpath "/etc") (literal "/private") (literal "/private/tmp")
 (subpath "/private/var/run") (subpath "/var/run") (literal "/") (literal "/Applications")
 (literal "/Applications/DeepSeek Harness.app") (subpath "${app}") (subpath (param "ROOT")))
(deny file-write*)
(allow file-write* (subpath (param "HOME")) (subpath (param "TMP")) (subpath (param "DSH")) (literal "/dev/null"))
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))
(deny process-exec)
(allow process-exec (literal (param "BIN")) (literal "/bin/sh") (literal "/bin/bash") (literal "/usr/bin/dirname")
 (literal "/usr/bin/uname") (literal "${app}/MacOS/DeepSeek Harness"))`,
    }
  },
}
