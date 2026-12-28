import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

const version = '2.1.142'
const bin = join(homedir(),'.local/share/claude/versions',version)

function decoder(id,work,model) {
  let initialized = false, messageId, stopReason, stopped = false, done = false
  let partial = '', assistant = ''
  return row => {
    if (done || row.session_id !== id) throw Error('Unexpected Claude session')
    const {type,event:e,message} = row
    if (type === 'system' && row.subtype === 'init' && !initialized && row.claude_code_version === version &&
        row.model === model && row.cwd === work && row.permissionMode === 'dontAsk' && row.analytics_disabled === true &&
        ['tools','mcp_servers','plugins','slash_commands'].every(k=>Array.isArray(row[k]) && !row[k].length)) {
      initialized = true
      return {type:'init'}
    }
    if (!initialized) throw Error('Missing Claude initialization')
    if (type === 'system' && row.subtype === 'status' && row.status === 'requesting') return {type:'status'}
    if (type === 'stream_event' && !stopped) {
      if (e.type === 'message_start' && !messageId && e.message?.role === 'assistant' &&
          e.message.id && e.message.model === model) messageId = e.message.id
      else if (!messageId) throw Error('Missing Claude message')
      else if (e.type === 'content_block_start' && e.content_block?.type === 'text') return
      else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta' && typeof e.delta.text === 'string') {
        partial += e.delta.text
        return
      } else if (e.type === 'content_block_stop') return
      else if (e.type === 'message_delta') {
        stopReason = e.delta?.stop_reason
        return
      } else if (e.type === 'message_stop') stopped = true
      else throw Error('Unexpected Claude stream')
      return {type:e.type}
    }
    if (type === 'assistant' && messageId && !row.isApiErrorMessage && !row.error &&
        message?.id === messageId && message.role === 'assistant' &&
        message.content?.every(c=>c.type === 'text' && typeof c.text === 'string')) {
      assistant += message.content.map(c=>c.text).join('')
      return {type}
    }
    if (type === 'result' && row.subtype === 'success' && row.is_error === false && row.num_turns === 1 &&
        row.terminal_reason === 'completed' && !row.permission_denials?.length && row.stop_reason === 'end_turn' &&
        stopped && stopReason === 'end_turn' && partial.trim() && partial === assistant && partial === row.result) {
      done = true
      return {type,id,text:row.result}
    }
    throw Error('Unexpected Claude event')
  }
}

export const claude = {
  version,
  artifacts:[[bin,'772021afa051160b97e04d379738df84d4cacd311e8c199a325fb013b3eaa448']],
  timeout:180000,
  async prepare({home,work,tmp,port,url,localKey,text,model}) {
    const id = randomUUID()
    return {
      bin, input:text, read:decoder(id,work,model),
      env:{HOME:home,TMPDIR:tmp,CLAUDE_CODE_TMPDIR:tmp,CLAUDE_CONFIG_DIR:join(home,'.claude'),
        PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8',CLAUDE_CODE_SIMPLE:'1',
        DISABLE_AUTOUPDATER:'1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
        DISABLE_TELEMETRY:'1',DISABLE_ERROR_REPORTING:'1',CLAUDE_CODE_DISABLE_KEYCHAIN:'1',
        CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS:'1',MAX_THINKING_TOKENS:'0',
        CLAUDE_CODE_MAX_RETRIES:'0',CLAUDE_CODE_DISABLE_1M_CONTEXT:'1',
        ANTHROPIC_API_KEY:localKey,ANTHROPIC_BASE_URL:url},
      args:['--bare','--print','--session-id',id,'--model',model,'--no-session-persistence',
        '--disable-slash-commands','--tools','','--strict-mcp-config','--setting-sources','',
        '--no-chrome','--permission-mode','dontAsk','--system-prompt','Answer the current user message only.',
        '--output-format','stream-json','--verbose','--include-partial-messages','--max-turns','1'],
      profile:`(version 1)
(deny default)
(allow process-exec (literal (param "BIN")))
(allow file-read* (literal (param "BIN")) (literal (param "CWD"))
 (subpath "/usr/lib") (subpath "/usr/share") (subpath "/System/Library")
 (subpath "/Library/Apple") (subpath "/private/var/db/dyld")
 (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/null")
 (literal "/") (literal "/private/etc/localtime") (subpath "/private/var/db/timezone")
 (subpath (param "HOME")))
(allow file-write* (subpath (param "HOME")) (subpath (param "TMP")) (literal "/dev/null"))
(allow file-read* (subpath (param "TMP")))
(allow sysctl-read)
(allow process-info* (target self))
(allow network-outbound (remote ip "localhost:${port}"))`,
    }
  },
}
