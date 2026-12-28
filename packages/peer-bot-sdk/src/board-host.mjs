// Host-only operations. An envelope, model argument or profile cannot supply
// the executor, an alternate client, or the local storage directory.
export function createBoardHost({ profile, adapter, directory, turn }) {
  let lifetime = new AbortController()
  const watchers = new Set()
  let binding

  // A stopped Bot may be initialized again. Its previous tasks keep the old
  // aborted signal and cannot acquire the next registration.
  function begin() {
    if (lifetime.signal.aborted) lifetime = new AbortController()
    return lifetime.signal
  }

  function bind(client, registration) {
    if (registration?.peerId !== client?.id || !client?.board || !client.info?.serverId ||
        (registration.runtime && registration.runtime !== profile.runtime)) return
    binding = { client, id:client.id, serverId:client.info.serverId, runtime:profile.runtime }
  }

  async function verified(external) {
    const signal = external ? AbortSignal.any([lifetime.signal, external]) : lifetime.signal
    signal.throwIfAborted()
    const { client, id, serverId, runtime } = binding ?? {}
    const current = () => client && client.id === id && client.info?.serverId === serverId &&
      client.info.boardProtocol === 1 && profile.runtime === runtime && adapter.runtime === runtime
    if (!current()) throw new Error('请先在支持跨端看板的中继初始化原生 Bot')
    const { node } = await client.call({ op:'self' }, { signal })
    signal.throwIfAborted()
    if (!current() || node?.id !== id || node.kind !== 'bot' || node.runtime !== runtime) {
      throw new Error('助手的签名身份或运行时已变化')
    }
    return { client, id, runtime, signal }
  }

  async function dispatchBoardTask({
    to, runtime, text, requestId, channel, intervalMs = 1500, signal:external, onChange, onError,
  }) {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 100 || intervalMs > 3600000 ||
        (onChange != null && typeof onChange !== 'function') || (onError != null && typeof onError !== 'function')) {
      throw new Error('请先核对看板同步参数')
    }
    const { openBoardLink } = await import('../../peer-node/board/sync.mjs')
    const { client, signal } = await verified(external)
    const { message, duplicate } = await client.board.send({ to, runtime, text, requestId, channel }, { signal })
    const link = await openBoardLink({
      client, directory, peerId:to, runtime, messageId:message.id, intervalMs, signal, onChange, onError,
    })
    function stop() {
      watchers.delete(stop)
      signal.removeEventListener('abort', stop)
      return link.stop()
    }
    watchers.add(stop)
    signal.addEventListener('abort', stop, {once:true})
    if (signal.aborted) await stop()
    signal.throwIfAborted()
    return Object.freeze({ ...link, duplicate:Boolean(duplicate), stop })
  }

  async function runBoardAssignment({
    peerId, messageId, title, share, ack, allowReply, signal:external, onChange,
  }) {
    if (share !== true || adapter.acceptsTaskTools !== true || (onChange != null && typeof onChange !== 'function')) {
      throw new Error('请逐单授权支持看板工具的原生执行器')
    }
    const { runBoardAssignment: run } = await import('../../peer-node/board/executor.mjs')
    const { client, id, runtime, signal } = await verified(external)
    return run({
      client, directory, runtime, peerId, messageId, title, share, ack, allowReply, signal, onChange,
      async execute(assignment) {
        const envelope = {
          id:messageId, seq:assignment.seq, channel:assignment.channel, mode:'private',
          to:[id], from:peerId, senderPeerId:peerId, text:assignment.text,
          issueId:assignment.taskId, boardRuntime:runtime,
        }
        const { outcome } = await turn(envelope, { emitReceipt:false, signal }, assignment)
        // Never forward a runner's private summary, checkpoint or artifacts.
        if (outcome.skipped || outcome.duplicate) return { status:'skipped' }
        return { status:outcome.status, reply:allowReply === true ? outcome.reply : undefined }
      },
    })
  }

  async function close() {
    const pending = [...watchers].map(stop => stop())
    binding = undefined
    lifetime.abort()
    await Promise.all(pending)
  }

  return { begin, bind, close, methods:{ dispatchBoardTask, runBoardAssignment } }
}

// The regular per-turn tools already enforce the current Bot's live identity
// and opt-out. Limit them further to this dispatch and flush each update.
export function assignedTools(board, { taskId, sync }) {
  if (!board) throw new Error('执行端看板已暂停')
  const call = async (name, input) => {
    const args = { ...input }
    if (args.taskId !== taskId) throw new Error('只能操作当前派单的卡片')
    const result = await board.tools[name](args)
    if (name === 'peernode_board_update') await sync()
    return result
  }
  return {
    peernode_board_get: args => call('peernode_board_get', args),
    peernode_board_update: args => call('peernode_board_update', args),
  }
}
