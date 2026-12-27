import crypto from 'node:crypto'

export const STANDARD_TOOL_NAMES = Object.freeze([
  'peernode_directory',
  'peernode_send',
  'peernode_reply',
])

function boundRequestId(value, max = 100) {
  const str = String(value || '').trim()
  if (!str) return crypto.randomUUID()
  return str.length <= max ? str : str.slice(0, max)
}

/**
 * Creates the 3 standard PeerNode tools injected into every Agent turn:
 *   1. peernode_directory: query nodes by runtime, office, skill, tool, onlineOnly
 *   2. peernode_send: send cross-node message (auto-meet recipients)
 *   3. peernode_reply: reply to current envelope + ack
 */
export function createStandardTools(client, envelope = null, onToolCall = null) {
  if (!client || typeof client.call !== 'function' || typeof client.send !== 'function') {
    throw new Error('createStandardTools requires a connected PeerNode client')
  }
  const met = new Set()

  async function ensureMet(peerId) {
    if (!peerId || peerId === client.id || met.has(peerId)) return
    try {
      await client.call({ op: 'meet', target: peerId })
    } catch {}
    met.add(peerId)
  }

  return {
    async peernode_directory(filter = {}) {
      onToolCall?.('peernode_directory')
      const { nodes = [] } = await client.call({ op: 'state', limit: 1 })
      const runtimeQ = filter.runtime ? String(filter.runtime).toLowerCase() : null
      const officeQ = filter.office ? String(filter.office).toLowerCase() : null
      const skillQ = filter.skill ? String(filter.skill).toLowerCase() : null
      const toolQ = filter.tool ? String(filter.tool).toLowerCase() : null
      const matched = nodes.filter(node => {
        if (filter.onlineOnly && !node.online) return false
        if (runtimeQ && !String(node.runtime || '').toLowerCase().includes(runtimeQ)) return false
        if (officeQ && !String(node.office || '').toLowerCase().includes(officeQ)) return false
        if (skillQ && !(node.skills || []).some(s => String(s).toLowerCase().includes(skillQ))) return false
        if (toolQ && !(node.tools || []).some(t => String(t).toLowerCase().includes(toolQ))) return false
        return true
      })
      return { total: matched.length, nodes: matched }
    },

    async peernode_send({
      to,
      text,
      mode = 'private',
      channel = 'plaza',
      subject = '',
      parentId,
      requestId,
    } = {}) {
      onToolCall?.('peernode_send')
      const recipients = Array.isArray(to) ? to : (to ? [to] : [])
      for (const peerId of recipients) await ensureMet(peerId)
      const reqId = boundRequestId(requestId || crypto.randomUUID())
      const res = await client.send({
        mode,
        channel,
        to: recipients,
        subject,
        text,
        parentId,
        requestId: reqId,
      })
      return {
        message: res.message,
        duplicate: Boolean(res.duplicate),
        requestId: reqId,
      }
    },

    async peernode_reply({
      text,
      parentId,
      to,
      channel = 'plaza',
      requestId,
      ack = true,
    } = {}) {
      onToolCall?.('peernode_reply')
      const targetPeer = to || envelope?.replyTo || envelope?.from || envelope?.senderPeerId
      if (!targetPeer) {
        throw new Error('peernode_reply requires target peer (to or envelope.from)')
      }
      await ensureMet(targetPeer)
      let targetParent = parentId
      if (targetParent === undefined && envelope?.id) {
        const sameChannel = (envelope.channel || 'plaza') === channel
        const canThread = sameChannel && (
          envelope.mode === 'public' ||
          envelope.from === targetPeer ||
          (envelope.to || []).includes(targetPeer)
        )
        if (canThread) targetParent = envelope.id
      }
      const reqId = boundRequestId(
        requestId || (targetParent ? `pee1-reply-${targetParent}` : crypto.randomUUID())
      )
      const res = await client.send({
        mode: 'private',
        channel,
        to: [targetPeer],
        text,
        ...(targetParent ? { parentId: targetParent } : {}),
        requestId: reqId,
      })
      if (ack && envelope?.id && envelope.mode === 'private' && envelope.from !== client.id) {
        try {
          await client.call({ op: 'ack', id: envelope.id })
        } catch {}
      }
      return {
        message: res.message,
        duplicate: Boolean(res.duplicate),
        acked: Boolean(ack && envelope?.id),
        requestId: reqId,
      }
    },
  }
}
