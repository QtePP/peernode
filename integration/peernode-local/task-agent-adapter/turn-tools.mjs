// This module has no client, credentials, CLI or registration side effects.
// Only the owning host can supply a scoped registry for the exact turn.
import { AsyncLocalStorage } from 'node:async_hooks'

// Carry the original tool name across awaited host approvals. In particular,
// permission for the core dispatch tool cannot revive a revoked DSH alias.
const invoking = new AsyncLocalStorage()
export function assertActiveTool() { invoking.getStore()?.() }
const busy=new WeakSet()
const check=(ok,code)=>{if(!ok) throw Error(code)}
const service=(ctx,name)=>typeof ctx.get==='function'?ctx.get(name):ctx[name]

function sameAgent(agent,target,scopeOf) {
  const ctx=agent?.ctx,session=agent?.session
  check(ctx && session && scopeOf(ctx)===agent &&
    agent.id===target.sessionId && session.id===target.sessionId &&
    session.header?.cwd===target.workspace &&
    service(ctx,'agents')?.get(agent.id)===agent && service(ctx,'sessions')?.get(session.id)===session &&
    (target.parentSessionId
      ? session.header.origin==='subagent' && session.header.parentSession===target.parentSessionId
      : session.header.origin!=='subagent'),'WRONG_AGENT')
}

// Use the actual Agent's Cordis context. Never register on a profile/global
// context, replace an existing tool, or lift an existing step restriction.
async function installDsh({resolveAgent,scopeOf},binding,undo) {
  const {target,definitions,call,signal,available}=binding
  const agent=await resolveAgent(target,signal)
  const verify=()=>sameAgent(agent,target,scopeOf)
  verify()
  check(!busy.has(agent),'AGENT_TOOLS_BUSY')
  busy.add(agent)
  undo.push(()=>busy.delete(agent))
  const registry=service(agent.ctx,'tools')
  check(typeof registry?.register==='function' && typeof registry.get==='function','TOOL_HOST_REQUIRED')
  for(const {name} of definitions) {
    check(!registry.get(name,agent) && !registry.get(name),'TOOL_NAME_COLLISION')
  }
  const tools=definitions.map(({name,description,inputSchema})=>({
      name,description,parameters:inputSchema,
      output:{schema:{},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},
      async execute(args,exec) {
        check(exec?.agent===agent,'WRONG_AGENT')
        verify()
        exec.signal?.throwIfAborted()
        if(exec.toolSet?.view) check(exec.toolSet.view(agent).has(name),'TOOL_NOT_IN_STEP')
        const value=await call(name,args)
        exec.signal?.throwIfAborted()
        verify()
        return value
      }
    }))
  // Desktop 0.3.0-rc.5 inherits registrations down the agent tree. A
  // per-scope source keeps the declarations themselves private to this Agent.
  if(typeof registry.include==='function') {
    const dispose=registry.include({
      get:(name,scope)=>scope===agent && available(name)?tools.find(d=>d.name===name):undefined,
      getAll:scope=>scope===agent?tools.filter(d=>available(d.name)):[]
    })
    check(typeof dispose==='function','MOUNT_UNCONFIRMED')
    undo.push(dispose)
  } else {
    // The newer SDK exposes per-step activation instead of include().
    check(typeof registry.resolve==='function','NO_AGENT_SCOPING')
    for(const definition of tools) {
      signal?.throwIfAborted()
      verify()
      const dispose=registry.register(definition,{
        when:step=>step.agent===agent && available(definition.name)
      })
      check(typeof dispose==='function','MOUNT_UNCONFIRMED')
      undo.push(dispose)
    }
  }
  for(const tool of tools) check(registry.get(tool.name,agent)===tool,'MOUNT_UNCONFIRMED')
  verify()
}

async function installHost({mountTools},binding,undo) {
  const receipt=await mountTools(binding)
  if(typeof receipt?.dispose==='function') undo.push(()=>receipt.dispose())
  const {target,effectId,definitions}=binding
  check(typeof receipt?.dispose==='function' && receipt.sessionId===target.sessionId &&
    receipt.effectId===effectId && Array.isArray(receipt.names) &&
    receipt.names.length===definitions.length && definitions.every(d=>receipt.names.includes(d.name)),
    'MOUNT_UNCONFIRMED')
}

// Keep schema, availability checks and execution in the same turn. Only
// declarative schemas and a revocable call surface cross the host boundary.
export async function withTurnTools(host,turn,execute) {
  const {botTools,signal,effectId,assertCurrent}=turn
  signal?.throwIfAborted()
  if(!botTools) return execute()
  const target=Object.freeze({...turn.target})
  const definitions=structuredClone(botTools.definitions)
  check(Array.isArray(definitions) && typeof botTools.call==='function','INVALID_TOOL_SET')
  if(!definitions.length) return execute()
  const allowed=new Set(definitions.map(d=>d.name))
  check(allowed.size===definitions.length && definitions.every(d=>/^peernode_[a-z_]+$/.test(d.name) &&
    d.inputSchema?.type==='object' && typeof d.description==='string'),'INVALID_TOOL_SET')
  const dsh=target.runtime==='dsh'
  check(dsh?typeof host.resolveAgent==='function'&&typeof host.scopeOf==='function':
    typeof host.mountTools==='function','TOOL_HOST_REQUIRED')
  check(effectId && target.sid && target.sessionId && Number.isSafeInteger(target.revision),'MISSING_TURN_SCOPE')
  let open=true,mounted=false
  const verify=()=>{
    check(open,'TOOL_SCOPE_CLOSED')
    signal?.throwIfAborted()
    assertCurrent?.()
  }
  verify()
  // The core also checks the revision and the step-specific available()
  // predicate at call time. A tool newly added mid-turn is never picked up.
  if(allowed.has('peernode_self')) {
    const self=await botTools.call('peernode_self',{})
    check(self.sid===target.sid && self.revision===target.revision && self.runtime===target.runtime,
      'TOOL_BINDING_MISMATCH')
  }
  const call=async(name,args)=>{
    verify()
    check(mounted,'TOOLS_NOT_MOUNTED')
    check(allowed.has(name) && botTools.names.includes(name),'TOOL_NOT_IN_STEP')
    const recheck=()=>{
      verify()
      check(available(name),'TOOL_NOT_IN_STEP')
    }
    const result=await invoking.run(recheck,()=>botTools.call(name,args))
    verify()
    return result
  }
  const available=name=>open && !signal?.aborted && allowed.has(name) && botTools.names.includes(name)
  const binding=Object.freeze({target,effectId,signal,available,definitions:Object.freeze(
    definitions.map(d=>Object.freeze(d))),call})
  const undo=[]
  try {
    verify()
    if(dsh) await installDsh(host,binding,undo)
    else await installHost(host,binding,undo)
    verify()
    mounted=true
    const result=await execute()
    verify()
    return result
  } finally {
    open=false
    let failed=false
    for(const dispose of undo.reverse()) {
      try {await dispose()} catch {failed=true}
    }
    check(!failed,'TOOL_CLEANUP_UNCONFIRMED')
  }
}
