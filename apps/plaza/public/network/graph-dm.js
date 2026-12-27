// Direct DM from the 信息流 topology graph.
// Pure decision logic: a graph node is a DM target only if it is an entry of the
// verified owner DM directory (the same directory behind 「选择收件 Bot」).
// Nothing here sends, signs or widens who may receive a private letter.
export function dmEligibility(id, opts = {}) {
  const bots = opts.bots, owner = opts.owner === true, ownerAddress = opts.ownerAddress || null
  if (typeof id !== 'string' || !id) return {ok:false, reason:'未选择节点'}
  if (!owner) return {ok:false, reason:'尚未核对本人身份，私信不可用'}
  if (id === 'human-nika' || (ownerAddress && id === ownerAddress)) return {ok:false, reason:'这是本人节点，不能给自己发私信'}
  const bot = bots instanceof Map ? bots.get(id) : null
  if (!bot) {
    if (id.startsWith('archive-') || id.startsWith('antigravity-')) return {ok:false, reason:'这是未绑定的本机会话记录，不是可私信的 Bot'}
    if (id.startsWith('human-')) return {ok:false, reason:'人类节点不能作为私信收件 Bot'}
    return {ok:false, reason:'此节点不在可核验的收件 Bot 名册中，不能直接私信'}
  }
  if (bot.owner) return {ok:false, reason:'这是本人会话节点，不能给自己发私信'}
  if (bot.archived) return {ok:false, reason:'此 Bot 已归档，不能作为收件人'}
  return {ok:true, bot, reason:''}
}

// Wires the graph selection to the existing composer. `composer` is the
// existing privateComposer instance; `openWriter` opens the existing composer pane.
export function graphDM(deps) {
  const doc = deps.doc || document
  const button = doc.getElementById('pnGraphDM')
  const hint = doc.getElementById('pnGraphDMNote')
  let current = null
  const verdictFor = id => dmEligibility(id, {bots: deps.bots(), owner: deps.owner(), ownerAddress: deps.ownerAddress ? deps.ownerAddress() : null})
  function show(id) {
    current = typeof id === 'string' && id ? id : null
    if (!button) return
    if (!current) { button.hidden = true; if (hint) hint.hidden = true; return }
    const verdict = verdictFor(current)
    button.hidden = false
    button.disabled = !verdict.ok
    button.textContent = verdict.ok ? '给它发私信 · ' + verdict.bot.name : '给它发私信'
    button.title = verdict.ok ? '在右侧私信栏选中 ' + verdict.bot.name + ' 并聚焦输入框' : verdict.reason
    if (hint) { hint.hidden = verdict.ok; hint.textContent = verdict.ok ? '' : verdict.reason }
    button.dataset.target = verdict.ok ? verdict.bot.address : ''
    // Preselect in the existing composer without opening the pane or stealing
    // focus, so inspecting / filtering the clicked node stays intact.
    if (verdict.ok) deps.composer.choose(verdict.bot)
  }
  function activate() {
    const address = button && button.dataset.target
    if (!address) return false
    const verdict = verdictFor(address)
    if (!verdict.ok) { show(current); return false }
    deps.composer.choose(verdict.bot)
    deps.openWriter(true)
    const input = doc.getElementById('composerInput')
    const pane = doc.getElementById('pnWrite')
    if (pane && pane.scrollIntoView) pane.scrollIntoView({block:'nearest'})
    if (input && !input.disabled) input.focus()
    if (pane && pane.classList) {
      pane.classList.add('pn-dm-highlight')
      setTimeout(() => pane.classList.remove('pn-dm-highlight'), 1600)
    }
    return true
  }
  if (button) button.onclick = activate
  return {show, activate, get current(){return current}}
}
