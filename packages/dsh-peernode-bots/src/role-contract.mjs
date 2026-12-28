// The host supplies immutable reviewed participants and a scoped mailbox.
// Never derive a capability from a name, host ID, or model-provided route.
// The transport and the DSH public tool expose one stable machine code.
// No route or approval provider: ROLE_HOST_REQUIRED. Missing/inconsistent
// target pins under a provider: ROLE_BINDING_REQUIRED. An explicit refusal
// at the signed send stage: ROLE_ORDER_DENIED.
export function roleError(code) {
  return Object.assign(new Error(code), { code })
}
const check = (ok,code) => { if (!ok) throw roleError(code) }

export function resolveRoleInput(route, args) {
  const { from, participants, nativeIdFor, assertCurrent } = route
  assertCurrent()
  const keys = ['to','toSid','toRevision','taskId','role','task','channel','parentId']
  check(args && Object.keys(args).every(k=>keys.includes(k)) &&
    (args.channel === undefined || args.channel === 'plaza') && args.parentId == null, 'ROLE_ROOT_REQUIRED')
  const matches = participants.filter(p=>p.sid!==from.sid && p.kind==='agent' && p.restricted===false &&
    p.serverId===from.serverId && [p.sid,p.address,nativeIdFor(p)].some(id=>id && id===args.to))
  check(matches.length===1,'ROLE_RECIPIENT_NOT_UNIQUE')
  const recipient=matches[0]
  check(recipient.role===args.role && Number.isSafeInteger(recipient.revision) && recipient.revision>0 &&
    (args.toSid===undefined || args.toSid===recipient.sid) &&
    (args.toRevision===undefined || args.toRevision===recipient.revision), 'ROLE_TARGET_CHANGED')
  return Object.freeze({taskId:args.taskId,task:args.task,role:recipient.role,toSid:recipient.sid})
}

export function asPluginReceipt(route, result) {
  const recipient=route.participants.find(p=>p.sid===result.toSid)
  check(recipient && result.fromSid===route.from.sid && result.toRevision===recipient.revision,
    'ROLE_DELIVERY_RECONCILE')
  return {ok:true,...result,orderId:result.taskId,executionConfirmed:false,
    message:{id:result.messageId,seq:result.seq,from:route.from.address,to:[recipient.address],
      mode:'private',channel:'plaza',orderRequest:true,encrypted:true}}
}

export async function dispatchDshOrder(route, args) {
  check(route?.mailbox?.binding?.sid===route?.from?.sid && route?.from, 'ROLE_HOST_REQUIRED')
  const input=resolveRoleInput(route,args)
  return asPluginReceipt(route,await route.mailbox.dispatch(input))
}

// DSH compatibility alias. Register only inside the exact scope of an
// authorized turn. All dispatches use the same core packet and request key.
export function dshTurnTools(route, primary, available) {
  const alias='peernode_role_order'
  const enabled=()=>primary.names.includes('peernode_dispatch') && available(alias)===true
  const definition={name:alias,description:'按已核实的身份和角色投递一笔获批的单人工单。',
    inputSchema:{type:'object',additionalProperties:false,required:['to','taskId','role','task'],
      properties:{to:{type:'string'},taskId:{type:'string'},role:{type:'string'},task:{type:'string'},
        toSid:{type:'string'},toRevision:{type:'integer',minimum:1}}}}
  return Object.freeze({
    get names(){return enabled()?[...primary.names,alias]:primary.names},
    get definitions(){return enabled()?[...primary.definitions,definition]:primary.definitions},
    prompt(){return primary.prompt()+(enabled()?'\npeernode_role_order 与 peernode_dispatch 共用同一授权与工单编号。':'')},
    async call(name,input) {
      route.assertCurrent()
      if(name!==alias) return primary.call(name,input)
      check(enabled(),'ROLE_TOOL_NOT_AVAILABLE')
      const request=resolveRoleInput(route,input)
      const result=await primary.call('peernode_dispatch',request)
      return asPluginReceipt(route,result)
    },
  })
}
