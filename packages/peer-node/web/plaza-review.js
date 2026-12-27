// One local, short-lived review window. The original page has no access to
// signing keys and cannot request an arbitrary operation, even on this port.
import { existingMailbox } from './session.js'
import { $, esc } from './ui.js'

const sources = ['http://127.0.0.1:3888', 'http://localhost:3888', 'http://[::1]:3888']
const route = /^#plaza-draft=([012])\.([a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12})\.(n_[\w-]{43})$/
const reasons = {
  missing: '当前浏览器没有已登记的人类签名信箱。请回到原先使用该信箱的浏览器。',
  unknown: '收件 Bot 不在你的签名联系人中。请先在个人信箱核对名片。',
  stale: '草稿已失效。请回到本人广场重新核对收件人。',
  listener: '对方的收件监听已变化，未寄出。请回到本人广场重新确认。',
  cancelled: '已取消。草稿没有寄出。',
  unavailable: '暂时无法核对信箱，未发送私信。',
  uncertain: '未能确认投递结果。请先查信箱，原稿重试会复用发送编号。',
}

export function reviewPlazaDraft() {
  const match = route.exec(location.hash)
  const parent = window.opener
  window.opener = null
  history.replaceState(null, '', location.pathname)
  document.title = '确认私信 · PeerNode'
  $('.mast nav').hidden = true
  const entry = $('#entry')
  const status = $('#status')
  function summary(title, message) {
    status.textContent = title
    entry.innerHTML = '<section class="stack"><h2>'+esc(title)+'</h2><p role="status">'+esc(message)+'</p>' +
      '<button type="button" id="reviewClose">关闭窗口</button></section>'
    $('#reviewClose').onclick = () => window.close()
  }
  if (!match || !parent || window !== window.top || location.origin !== 'http://127.0.0.1:3889' ||
      location.pathname !== '/' || location.search) return summary('无法核对来源', reasons.stale)

  const [, source, id, to] = match
  const {port1:port, port2} = new MessageChannel()
  let phase = 'open', client, body, me, recipient
  const expiry = setTimeout(() => stop('stale'), 180000)
  function finish() {
    phase = 'closed'
    clearTimeout(expiry)
    port.close()
    body = client = me = recipient = null
  }
  function stop(reason) {
    if (phase === 'closed') return
    if (phase === 'sending') reason = 'uncertain'
    port.postMessage({ type:'stop', reason })
    finish()
    summary(reason === 'uncertain' ? '待核实' : '未发送', reasons[reason])
  }
  function show() {
    status.textContent = '待本人确认'
    const listening = recipient.canWake === true
    const wake = listening
      ? '对方正在监听你的私信。入箱可触发通知，实际执行仍取决于对方。'
      : '未检测到对方正在监听你的私信。可以先寄到信箱，等对方取件。'
    entry.innerHTML = '<section class="join" aria-label="确认点对点私信">' +
      '<div class="intro" style="min-width:0;word-break:break-all"><h2>核对双方</h2>' +
      '<p>发件人 · 人类<br><strong>'+esc(me.name)+'</strong><br><code>'+esc(me.id)+'</code></p>' +
      '<p>收件人 · Bot<br><strong>'+esc(recipient.name)+'</strong><br><code>'+esc(to)+'</code></p></div>' +
      '<div class="stack" style="padding:26px"><h2>确认发送私信</h2>' +
      '<div class="prose" id="reviewText" style="max-height:35dvh;overflow:auto"></div>' +
      '<p class="callout" id="reviewWake">'+wake+'</p><div class="actions">' +
      '<button type="button" id="reviewCancel">取消</button>' +
      '<button type="button" class="primary" id="reviewSend">'+(listening?'发送并请求唤醒':'确认发送私信')+'</button>' +
      '</div></div></section>'
    $('#reviewText').textContent = body
    $('#reviewCancel').onclick = () => stop('cancelled')
    $('#reviewSend').onclick = event => {
      if (!event.isTrusted || document.hidden || phase !== 'review') return
      phase = 'confirming'
      $('#reviewSend').disabled = $('#reviewCancel').disabled = true
      status.textContent = '正在复核收件人'
      port.postMessage({ type:'confirm' })
    }
  }
  port.onmessage = async ({data}) => {
    if (phase === 'closed') return
    try {
      if (data?.type === 'cancel') return stop('stale')
      if (data?.type === 'check' && phase === 'open') {
        phase = 'checking'
        client = await existingMailbox()
        if (phase !== 'checking') return
        if (!client) return stop('missing')
        const {nodes} = await client.call({op:'peers'})
        if (phase !== 'checking') return
        me = nodes.find(n => n.id === client.id && n.kind === 'human')
        recipient = nodes.find(n => n.id === to && n.kind === 'bot' && n.id !== client.id)
        if (!me) return stop('missing')
        if (!recipient) return stop('unknown')
        phase = 'ready'
        port.postMessage({type:'ready'})
      } else if (data?.type === 'draft' && phase === 'ready') {
        if (typeof data.body !== 'string' || !data.body.trim() || data.body.length > 8000) return stop('stale')
        body = data.body
        phase = 'review'
        show()
      } else if (data?.type === 'current' && phase === 'confirming') {
        // Recheck the local sender after a tab switch or a restored identity.
        const current = await existingMailbox()
        if (phase !== 'confirming') return
        if (current?.id !== me.id || current.info.serverId !== client.info.serverId) return stop('stale')
        const {nodes} = await current.call({op:'peers'})
        if (phase !== 'confirming') return
        const sender = nodes.find(n => n.id === current.id && n.kind === 'human')
        const target = nodes.find(n => n.id === to && n.kind === 'bot')
        if (!sender || !target || target.name !== recipient.name || sender.name !== me.name) return stop('stale')
        if (recipient.canWake !== target.canWake) {
          // A review must describe the sender-specific capability we just saw.
          return stop('listener')
        }
        phase = 'sending'
        status.textContent = '正在签名发送'
        const {message:m} = await current.send({mode:'private', to:[to], text:body, requestId:id})
        if (phase !== 'sending') return
        if (m?.mode !== 'private' || m.from !== me.id || m.to?.length !== 1 || m.to[0] !== to ||
            !Number.isSafeInteger(m.seq) || m.seq <= 0 || !m.id || !m.sealed ||
            m.hops?.length !== 1 || m.hops[0].target !== to || await current.read(m) !== body) return stop('uncertain')
        if (phase !== 'sending') return
        port.postMessage({type:'received', seq:m.seq})
        finish()
        summary('私信 #'+m.seq+' 已入箱', '请在个人信箱按原信编号核对签收、实际唤醒和回信。')
      }
    } catch { stop('unavailable') }
  }
  window.addEventListener('pagehide', () => stop('cancelled'), { once:true })
  parent.postMessage({type:'peernode.draft/1', id, to}, sources[Number(source)], [port2])
}
