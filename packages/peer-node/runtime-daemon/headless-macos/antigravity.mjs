import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const bin = join(homedir(),'.local/bin/agy')
const agent = 'local-text'
const definition = `---
name: local-text
description: One text-only task
tools: []
excludeDefaultComponents: true
---
Respond only with text in the requested format. Never use tools.
`

function decoder(uri,work) {
  let id, user = false, reply = false, done = false
  return row => {
    if (done) throw Error('Trailing event')
    const {event,init,step_update:step,result} = row
    if (event === 'init' && !id && typeof row.conversation_id === 'string' && row.conversation_id &&
        init?.model === uri && init.agent === agent && init.permission_mode === 'strict' && init.cwd === work) {
      id = row.conversation_id
    } else if (event === 'step_update' && id && step?.conversation_id === id &&
        !step.tool_name && !step.tool_info && !step.subagent_info && ['user_input','agent_response'].includes(step.step_type)) {
      if (step.state === 'DONE') {
        if (step.step_type === 'user_input') user = true
        else reply = true
      }
    } else if (event === 'result' && id && user && reply && result?.conversation_id === id &&
        result.status === 'SUCCESS' && result.num_turns === 1 && typeof result.response === 'string' && result.response.trim()) {
      done = true
      return {type:event,id,text:result.response}
    } else throw Error('Unexpected Antigravity event')
    return {type:event}
  }
}

export const antigravity = {
  version:'1.6.4',
  artifacts:[[bin,'13582618a5470511c1fdecfb77f725757076785defb807e6803a06413e43f926']],
  timeout:120000,
  async prepare({home,work,tmp,port,url,localKey,text,model}) {
    const uri = 'gemini-api://'+model
    const config = join(home,'.gemini','antigravity-cli')
    const agents = join(home,'.gemini','config','agents')
    for (const path of [config,agents]) await mkdir(path,{recursive:true,mode:0o700})
    const settings = {
      modelProvider:'gemini',agentMode:'',disableSlashCommands:true,toolPermission:'strict',
      allowNonWorkspaceAccess:false,sharedServer:'off',historySize:0,
      permissions:{deny:['read_file(*)','write_file(*)','read_url(*)','execute_url(*)','download_url(*)','command(*)','mcp(*)']},
      customModelsConfig:{customModels:{[model]:{modelName:uri,label:model,modelFeatures:{supportsToolCalls:false}}}},
    }
    await writeFile(join(config,'settings.json'),JSON.stringify(settings),{mode:0o600})
    await writeFile(join(agents,agent+'.md'),definition,{mode:0o600})
    return {
      bin, input:JSON.stringify({event:'user',message:{content:text}})+'\n', read:decoder(uri,work),
      env:{HOME:home,TMPDIR:tmp,XDG_CONFIG_HOME:join(home,'.config'),XDG_CACHE_HOME:join(home,'.cache'),
        TERM:'dumb',NO_COLOR:'1',PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',GEMINI_API_KEY:localKey,GOOGLE_GEMINI_BASE_URL:url},
      args:['--agent',agent,'--no-server','--disable-slash-commands','--model',uri,
        '--input-format','stream-json','--output-format','stream-json','--print-timeout','120s'],
      // Even --no-server needs an embedded, loopback-only local listener.
      profile:`(version 1)
(allow default)
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:${port}"))
(deny file-read*)
(allow file-read* (subpath "/usr") (subpath "/System") (subpath "/dev")
 (subpath "/private/etc") (subpath "/etc") (literal "/private") (literal "/private/tmp")
 (subpath "/private/var/run") (subpath "/var/run") (literal "/")
 (literal (param "BIN")) (subpath (param "HOME")))
(deny file-write*)
(allow file-write* (literal "/dev/null") (subpath (param "HOME")))
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))
(deny process-exec)
(allow process-exec (literal (param "BIN")))`,
    }
  },
}
