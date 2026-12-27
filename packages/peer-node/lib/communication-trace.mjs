// Read-only transport evidence for trusted local hosts. No discovery, content,
// checkpoints or model claims. Supply one read transaction and one pinned pair.
const validAddress = v => typeof v === 'string' && /^n_[A-Za-z0-9_-]{43}$/.test(v)
const timestamp = v => Number.isSafeInteger(v) && v > 0
const ordinary = key => typeof key === 'string' && key.length > 0 && key.length <= 100 &&
  !/^(?:plaza3888-|(?:bn|pn)32-(?:order|result)-)/.test(key)
function requireValue(ok, code) { if (!ok) throw Object.assign(Error(code), { code }) }

export function readCommunicationTrace(db, { serverId, sender, recipient, requestId, id }) {
  requireValue(validAddress(sender) && validAddress(recipient) && sender !== recipient &&
    typeof serverId === 'string' && serverId.length > 0 && ordinary(requestId) &&
    (id === undefined || (typeof id === 'string' && id.length > 0)), 'INVALID_TRACE_SCOPE')
  requireValue(db.prepare("SELECT value FROM settings WHERE key='id'").get()?.value === serverId, 'WRONG_RELAY')

  // Search by the relay's actual deduplication key. A match elsewhere must
  // not be mistaken for permission to send the same reference again.
  const rows = db.prepare(`SELECT seq,id,at,parentId,channel,mode,sender,requestId
    FROM messages WHERE sender=? AND requestId=? LIMIT 2`).all(sender, requestId)
  if (!rows.length && id === undefined) return { status: 'not-sent' }
  const [root] = rows
  requireValue(rows.length === 1 && (id === undefined || root.id === id) &&
    root.parentId === null && root.channel === 'plaza', 'ORIGINAL_MISMATCH')
  const deliveries = db.prepare('SELECT target,ackedAt FROM delivery WHERE message=? LIMIT 2')
  const attempts = db.prepare(`SELECT started,ended,status FROM turns
    WHERE incoming=? AND node=? AND peer=? ORDER BY started,rowid`)
  function stage(m, to) {
    const hops = deliveries.all(m.id)
    requireValue(m.mode === 'private' && m.channel === root.channel && ordinary(m.requestId) &&
      hops.length === 1 && hops[0].target === to && timestamp(m.at) && timestamp(m.seq),
    'NOT_DIRECT')
    const { ackedAt } = hops[0]
    requireValue(ackedAt === null || (timestamp(ackedAt) && ackedAt >= m.at), 'BAD_ACK_TIME')
    const turns = attempts.all(m.id, to, m.sender).map(({ started, ended, status }) => {
      requireValue(timestamp(started) && started >= m.at &&
        ((status === 'active' && ended === null) ||
         (['blocked', 'done'].includes(status) && timestamp(ended) && ended >= started)), 'BAD_TURN')
      return { started, ended, status }
    })
    return { id: m.id, seq: m.seq, deliveredAt: m.at, ackedAt, turns }
  }
  const request = stage(root, recipient)
  const children = db.prepare(`SELECT seq,id,at,parentId,channel,mode,sender,requestId
    FROM messages WHERE sender=? AND parentId=? ORDER BY seq LIMIT 2`).all(recipient, root.id)
  requireValue(children.length <= 1, 'MULTIPLE_REPLIES')
  const [child] = children
  if (child) requireValue(child.seq > root.seq && child.at >= root.at && child.id !== root.id, 'INVALID_REPLY')
  const reply = child ? stage(child, sender) : null
  const status = !reply ? (request.ackedAt ? 'acknowledged' : 'delivered')
    : !request.ackedAt ? 'root-unacknowledged' : !reply.ackedAt ? 'replied' : 'both-acknowledged'
  return { status, request, reply }
}
