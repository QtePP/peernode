import {mountWorkspace} from './network/unified.js';
import {mountNetwork} from './network/workspace.js';
import {graphDM} from './network/graph-dm.js';
import {privateExchanges,combineExchanges,bridgeLetters} from './network/exchanges.js';
import { createSessionRoster } from "./session-roster.js";
import { createDialogue, sourceLabels, legacyRuntime, botName, recipientPage, relayMention, privateComposer } from "./dialogue.js";
import { streamMessage, observations, participantNames, matchesPair, relationships, pairPicker, rosterPage } from "./relations.js";
import { personalSources } from "./personal-sources.js";
import { paymentGoHash, paymentGoLocal, paymentGoTasks, paymentGoCard, paymentGoDetail, taskHealth } from "./paymentgo.js";
function plazaAgent(a) {
  if (legacyRuntime(a.id)) return { ...a, type:"platform", name:sourceLabels[legacyRuntime(a.id)]+" · 仅知平台" };
  if (a.id === "paymentgo" && a.manifest?.runtime === "paymentgo" && a.manifest?.model === "paymentgo-rehearsal") {
    return { ...a, type: "local" };
  }
  return a;
}

// PeerNode 通信广场 V2 — 去中心化平等节点 · 频道/公共大厅 · 订阅 · 三态通信 · 路由（原生 ES Module，无构建步骤）
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const S = {
  agents: [], rooms: [], origins: [], messages: [], hops: [],
  routingEnabled: true,
  view: localStorage.getItem("plaza.view") || "plaza", // plaza | cross | <topicId>
  selectedMsg: null, selectedEdge: null,
  kind: "chat", replyTo: null, parentEnvelopeId: null,
  as: localStorage.getItem("plaza.as") || "human-nika",
  simKind: "notify",
  trajectory: [], channels: [], visibility: "auto",
};

const TYPE_LABEL = { human: "人类节点", cloud: "云端 Bot", local: "端侧 Bot" };
const VIS_LABEL = { public: "📢 公开广播", envelope: "可观测信封", encrypted: "🔒 加密私信" };
const RESP_LABEL = { pending: "已送达 · 待对方决定回复", replied: "对方已回复", no_reply_chosen: "对方选择暂不回复" };
const TRAJ_ICON = { node_born: "🐣", channel_created: "📡", channel_subscribed: "🔔", channel_unsubscribed: "🔕", envelope_sent: "✉", private_sent: "🔒", inquiry_sent: "🔍", routed: "🧭", route_suggested: "🧭", no_reply_chosen: "🤐", replied: "↩", manifest_updated: "🪪", upgrade: "⬆" };
function fmtUptimeJs(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(t / 86400), h = Math.floor((t % 86400) / 3600), m = Math.floor((t % 3600) / 60);
  if (d) return `${d} 天 ${h} 小时`;
  if (h) return `${h} 小时 ${m} 分`;
  if (m) return `${m} 分`;
  return `${t} 秒`;
}
const uptimeOf = (a) => fmtUptimeJs(Date.now() - (a?.startedAt || a?.createdAt || Date.now()));
function respOf(h) { return h.response === "replied" || h.response === "no_reply_chosen" ? h.response : "pending"; }
function responseChips(m) {
  const hs = hopsOf(m.id);
  if (!hs.length) return "";
  const seen = new Set();
  return hs.filter((h) => !seen.has(h.to) && seen.add(h.to)).map((h) => {
    const r = respOf(h);
    return `<span class="resp-chip resp-${r}" title="身份公开、无需好友同意；接收方可自主决定回复或暂不回复">${esc(agent(h.to)?.name || h.to)}：${RESP_LABEL[r]}</span>`;
  }).join("");
}
function listTags(arr) { return arr && arr.length ? arr.map((t) => `<span class="tag cap">${esc(t)}</span>`).join("") : "<span class='muted'>未登记</span>"; }
function manifestHtml(a) {
  const mf = a?.manifest || {};
  const t = mf.tools || {};
  return `<div class="manifest">
    <div class="manifest-title">🪪 身份与能力登记</div>
    <dl class="desk-grid">
      <dt>节点类型</dt><dd><span class="badge ${esc(a.type)}">${esc(TYPE_LABEL[a.type] || a.type)}</span></dd>
      <dt>当前模型 / 大脑</dt><dd>${esc(mf.model || "未登记")}</dd>
      <dt>运行环境</dt><dd>${esc(mf.runtime || "未登记")}</dd>
      <dt>运行时长</dt><dd>⏱ ${esc(uptimeOf(a))} <span class="muted">（自 ${new Date(a.startedAt || a.createdAt || Date.now()).toLocaleString("zh-CN", { hour12: false })} 起）</span></dd>
      <dt>架构</dt><dd>${esc(mf.architecture || "未登记")}</dd>
      <dt>MCP</dt><dd>${listTags(t.mcp)}</dd>
      <dt>CLI</dt><dd>${listTags(t.cli)}</dd>
      <dt>工具</dt><dd>${listTags(t.tools)}</dd>
      <dt>记忆存储方式</dt><dd>🗄 ${esc(mf.memoryStorage || "未登记")}</dd>
    </dl>
  </div>`;
}
const KIND_LABEL = { chat: "自由发言", request: "主动告知", status: "本人答复", decision: "拍板", notify: "主动告知", inquiry: "旁观追问", answer: "本人答复" };
const HOP_LABEL = { pending: "投递中", delivered: "已送达", queued_for_poll: "待轮询", paused: "已暂停", failed: "失败" };
const LOCK = "🔒 原始记忆不可搬运（仅本人持有，需发信封询问）";

const agent = (id) => S.agents.find((a) => a.id === id);
const plazaNodes = () => S.agents.filter(a=>['human','cloud','local','bot'].includes(a.type) &&
  !a.historyOnly && a.canReceive!==false && !legacyRuntime(a.id) && !/^(?:n_[\w-]{43}|archive-[a-f0-9]{24})$/.test(a.id));
const isPlazaNode = id => plazaNodes().some(a=>a.id===id);
const room = (id) => S.rooms.find((r) => r.id === id);
const msgById = (id) => S.messages.find((m) => m.id === id);
const hopsOf = (msgId) => S.hops.filter((h) => h.messageId === msgId).sort((a, b) => a.index - b.index);
const originId = (id) => agent(id)?.desk?.origin || agent(id)?.origin || null;
function originName(oid) { if (oid === "real-world-earth") return "真实世界 · 地球"; const r = room(oid); return r ? r.name : oid || "未知"; }
function originEmoji(oid) { if (oid === "real-world-earth") return "🌍"; const r = room(oid); return r?.emoji || "📍"; }
const eKind = (m) => m.envelopeKind || ({ request: "notify", status: "answer" }[m.kind] || m.kind || "chat");
const toOf = (m) => (m.to && m.to.length ? m.to : m.mentions || []);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtTime(ts) {
  const d = new Date(ts);
  const today = new Date();
  const hm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (d.toDateString() === today.toDateString()) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
function toast(text, err = false) {
  const t = document.createElement("div");
  t.className = "toast" + (err ? " err" : "");
  t.textContent = text;
  $("#toastWrap").appendChild(t);
  setTimeout(() => t.remove(), 2600);
}
async function api(path, opts = {}) {
  if(opts.method==='POST' && (path.startsWith('/api/envelopes') || path==='/api/route' && opts.body?.deliver)
    && relayMention(opts.body?.text,pnDialogue.bots)){
    throw new Error('请回到私信，选择收件 Bot 并核对独立地址。广场草稿已保留。');
  }
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("已复制到剪贴板"); }
  catch {
    const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); toast("已复制到剪贴板"); } catch { toast("复制失败，请手动复制", true); }
    ta.remove();
  }
}

// ------------------------------------------------------------ mention rendering
function mentionKeys() {
  const list = [];
  for (const a of plazaNodes()) {
    list.push({ key: a.name, a }); list.push({ key: a.id, a });
    if (a.type === "local") {
      const short = a.name.replace(/\s*[（(]本机[)）]\s*$/, "").trim();
      if (short) list.push({ key: short, a });
    }
  }
  return list.sort((x, y) => y.key.length - x.key.length);
}
function renderText(text) {
  const keys = mentionKeys();
  let out = ""; let i = 0;
  text = String(text || "");
  while (i < text.length) {
    const ch = text[i];
    if (ch === "@" || ch === "＠") {
      const rest = text.slice(i + 1);
      let hit = null;
      for (const k of keys) {
        if (rest.slice(0, k.key.length).toLowerCase() !== k.key.toLowerCase()) continue;
        const next = rest[k.key.length] || "";
        if (/[A-Za-z0-9_\-]/.test(k.key.slice(-1)) && /[A-Za-z0-9_\-]/.test(next)) continue;
        hit = k; break;
      }
      if (hit) {
        out += `<span class="mention ${hit.a.type === "human" ? "human" : ""}" style="--mc:${esc(hit.a.color)}" data-agent="${esc(hit.a.id)}">@${esc(rest.slice(0, hit.key.length))}</span>`;
        i += 1 + hit.key.length; continue;
      }
    }
    out += esc(ch); i++;
  }
  return out;
}
function avatarHtml(a, size = "") {
  if (!a) return `<span class="avatar ${size}">?</span>`;
  return `<span class="avatar ${size} type-${a.type}" style="--c:${esc(a.color)}" title="${esc(a.name)}">${esc(a.avatar || a.name[0])}</span>`;
}
function originTag(oid) {
  if (!oid) return "";
  return `<span class="origin-tag o-${esc(oid)}" title="出生点">${esc(originEmoji(oid))} ${esc(originName(oid))}</span>`;
}

// ------------------------------------------------------------ view filtering
function inView(m) {
  if (pnIds && !pnIds.has(m.id)) return false;
  return inRoom(m);
}
function inRoom(m) {
  if (S.view === "plaza") return true;
  if (S.view === "lobby") return m.roomId === "all";
  if (S.view === "cross") return !!m.originCrossed;
  return m.roomId === S.view;
}
function hopInView(h) {
  if (pnIds && !pnIds.has(h.messageId)) return false;
  if ((pnPair.a || pnPair.b) && !matchesPair(h,pnPair.a,pnPair.b)) return false;
  if (S.view === "plaza") return true;
  if (S.view === "lobby") return h.roomId === "all";
  if (S.view === "cross") return !!h.originCrossed;
  return h.roomId === S.view;
}
function viewTitle() {
  if (S.view === "plaza") return { emoji: "🛰️", title: "全广场", desc: `所有节点自由通信 · ${plazaNodes().length} 个广场节点 · 出生点只是起点，不是边界` };
  if (S.view === "cross") return { emoji: "🔀", title: "跨界信封", desc: "寄件人与收件人出生点不同的信封" };
  if (S.view === "lobby") return { emoji: "🌐", title: "公共大厅", desc: `全体节点的公共空间 · 订阅大厅的节点 ${plazaNodes().filter((a) => (a.subscriptions || []).includes("all")).length} 个` };
  const r = room(S.view);
  const subs = plazaNodes().filter((a) => (a.subscriptions || []).includes(S.view)).map((a) => a.name);
  return { emoji: r?.emoji || "#", title: `频道 · ${r?.name || S.view}`, desc: `${subs.length} 个节点订阅：${subs.slice(0, 6).join("、")}${subs.length > 6 ? " 等" : ""} · 频道只做信息过滤，不限制谁能和谁通信` };
}

// ------------------------------------------------------------ sidebar
function renderSidebarViews() {
  const combined=pnCombine(), observed=combined.filter(r=>!r.local), localCount=combined.length-observed.length;
  const nCross = observed.filter(r=>r.message.originCrossed).length;
  $("#roomList").innerHTML = `
    <div class="room-item ${S.view === "lobby" ? "active" : ""}" data-view="lobby"><span class="room-emoji">🌐</span><span class="room-name">公共大厅</span><span class="room-count">${observed.filter(r=>r.message.roomId==="all").length}</span></div>
    <div class="room-item plaza-item ${S.view === "plaza" ? "active" : ""}" data-view="plaza"><span class="room-emoji">🛰️</span><span class="room-name">全广场</span><span class="room-count">${observed.length+localCount}</span></div>
    <div class="room-item ${S.view === "cross" ? "active" : ""}" data-view="cross"><span class="room-emoji">🔀</span><span class="room-name">跨界信封</span><span class="room-count">${nCross}</span></div>`;
  $("#topicChips").innerHTML = S.rooms.map((r) => {
    const n=combined.filter(x=>x.message.roomId===r.id).length;
    const subs = plazaNodes().filter((a) => (a.subscriptions || []).includes(r.id)).length;
    const me = agent(S.as);
    const subbed = !!(me?.subscriptions || []).includes(r.id);
    return `<button class="chip ${S.view === r.id ? "active" : ""}" data-view="${esc(r.id)}" title="${esc(r.description || "")} · ${subs} 个节点订阅">${"#"} ${esc(r.name)} <span class="n">${n}</span></button><button class="sub-btn ${subbed ? "on" : ""}" data-sub="${esc(r.id)}" data-on="${subbed ? 1 : 0}" title="以「${esc(me?.name || "当前身份")}」${subbed ? "退订" : "订阅"}该频道（${subs} 订阅）">${subbed ? "✓" : "+"}${subs}</button>`;
  }).join("");
}
function renderMembers() {
  const groups = [["human", "人类节点"], ["cloud", "远程智能体"], ["local", "本机智能体"]];
  let html = "";
  for (const [type, label] of groups) {
    const arr = plazaNodes().filter((a) => a.type === type);
    if(!arr.length)continue;
    html += `<div class="member-group">${label} · ${arr.length}</div>`;
    for (const a of arr) {
      html += `<div class="member" data-agent="${esc(a.id)}" title="点击查看只读工位">
        ${avatarHtml(a, "sm")}
        <div class="member-info"><div class="member-name">${esc(a.name)}</div><div class="member-origin">${esc(a.manifest?.model || "模型未登记")} · ${esc(uptimeOf(a))}</div><div class="member-origin">${esc(originName(originId(a.id)))}</div></div>
        ${a.pendingInbox ? `<span class="inbox-badge" title="收件箱待处理">${a.pendingInbox}</span>` : ""}
        <span class="presence ${esc(a.status || "idle")}" title="${a.status === "online" ? "在线" : a.status === "offline" ? "离线" : "空闲"}"></span>
      </div>`;
    }
  }
  const panel=$("#memberList"), wasOpen=$("#pnTeam")?.open;
  const active=new Set($$('.pn-person[open]',panel).map(el=>el.dataset.address).filter(Boolean));
  const members=pnDialogue.members;
  const bots=pnDialogue.bots;
  const known=members.filter(m=>m.status==='bound' && m.address).length;
  if(members.length) {
    const entries=members.map(member=>{
      const address=member.status==='bound' && member.address || '';
      const bot=bots.get(address);
      const detail=address?'<code>'+esc(address)+'</code>':member.status==='pending'?'等待中继邀请':'地址待核对';
      return '<details class="pn-person" data-address="'+esc(address)+'" '+(active.has(address)?'open':'')+'>'+
        '<summary><b>'+esc(bot?.name || member.nickname)+'</b><span>'+esc(bot?.task || member.role)+'</span></summary>'+
        '<div>'+(address?'已登记 · 独立地址':'仅本机身份')+'<br>'+detail+'</div>'+
        (bot?'<button type="button" class="pn-bot-open" data-bot="'+esc(address)+'">查看 Bot 名片</button>':'')+'</details>';
    }).join('');
    html='<details id="pnTeam" '+(wasOpen?'open':'')+'><summary>Codex 成员 <span>'+members.length+'</span></summary>'+
      '<div class="pn-roster-stats">'+known+' 个独立地址 · '+(members.length-known)+' 个待确认</div>'+entries+'</details>'+html;
  }
  panel.innerHTML=html;
  pnSessions.render(panel,pnDialogue.sessions,$('#pnMemberSearch').value);
  const addresses=new Set([...pnDialogue.sessions,...members.filter(m=>m.status==='bound')]
    .filter(m=>m.address && m.registered!==false).map(m=>m.address));
  $("#memberCount").textContent = (plazaNodes().length+addresses.size)+' 个';
  pnDirect.render();
}
function renderComposerAs() {
  const sel = $("#composerAs");
  // A retired platform in storage must not switch the reader to another user.
  if (!isPlazaNode(S.as)) S.as = '';
  $('#plazaSend').disabled=!S.as;
  const groups = [["human", "人类节点"], ["cloud", "远程智能体"], ["local", "本机智能体"]];
  sel.innerHTML = (S.as?'':'<option value="" selected disabled>选择身份</option>')+groups.map(([t, l]) => {
    const arr = plazaNodes().filter((a) => a.type === t);
    const label=a=>a.type!=='human'?a.name:
      (pnDialogue.owner===a.id?'我 · 人类 · ':'人类 · ')+a.name;
    return arr.length ? `<optgroup label="${l}">${arr.map((a) => `<option value="${esc(a.id)}" ${a.id === S.as ? "selected" : ""}>${esc(label(a))}</option>`).join("")}</optgroup>` : "";
  }).join("");
}

// ------------------------------------------------------------ envelope feed
function flowSummary(m) {
  const hs = hopsOf(m.id);
  if (!hs.length) return { text: `已寄出 → 广场公开可见` };
  let st, cls;
  if (hs.some((h) => h.status === "failed")) { st = "有失败"; cls = "st-failed"; }
  else if (hs.some((h) => h.status === "pending")) { st = "投递中"; cls = "st-pending"; }
  else if (hs.some((h) => h.status === "paused")) { st = "已暂停"; cls = "st-paused"; }
  else if (hs.some((h) => h.status === "queued_for_poll" && !h.acked)) { st = "待收取"; cls = "st-queued"; }
  else { st = "已送达"; cls = "st-delivered"; }
  return { text: `已寄出 → 路由 ${hs.length} 跳 → <span class="${cls}">${st}</span>` };
}
function renderChatHead() {
  const v = viewTitle();
  const list = S.messages.filter(inView);
  $("#chatHead").innerHTML = `<span style="font-size:20px">${esc(v.emoji)}</span>
    <div><div class="title">${esc(v.title)}</div><div class="desc">${esc(v.desc)}</div></div>
    <span class="spacer"></span>
    <span class="muted">${list.length} 封信封 · ${list.filter((m) => m.originCrossed).length} 封跨界</span>`;
  $("#topbarRoom").textContent = `当前视图：${v.title}`;
}
function partyHtml(id) {
  const a = agent(id);
  return `<span class="env-party" data-agent="${esc(id)}">${avatarHtml(a, "sm")}${esc(a?.name || id)}</span>`;
}
function renderChat(scroll = true) {
  const stream = $("#chatStream");
  const nearBottom = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 140;
  const msgs = S.messages.filter(inView).sort((a, b) => a.seq - b.seq);
  if (!msgs.length) {
    stream.innerHTML = `<div class="empty">这里还没有信封。<br/>在下方寄出第一封，或点击「▶ 演示多 Agent 自由讨论」。</div>`;
    return;
  }
  stream.innerHTML = msgs.map((m) => {
    const a = agent(m.senderId);
    const to = toOf(m);
    const parent = m.parentEnvelopeId ? msgById(m.parentEnvelopeId) : null;
    const reply = !parent && m.replyTo ? msgById(m.replyTo) : null;
    const children = S.messages.filter((x) => x.parentEnvelopeId === m.id);
    const k = eKind(m);
    const fs = flowSummary(m);
    const crossed = m.crossedTo || [];
    return `<div class="env ${m.originCrossed ? "cross" : ""} ${S.selectedMsg === m.id ? "selected" : ""}" data-msg="${esc(m.id)}">
      ${avatarHtml(a)}
      <div class="env-main">
        <div class="env-card">
          <div class="env-cover">
            <span title="寄件人">✉</span>${partyHtml(m.senderId)}${originTag(originId(m.senderId))}
            <span class="arrow">→</span>
            ${to.length ? to.map((id) => `${partyHtml(id)}${originTag(originId(id))}`).join("") : `<span class="muted">全广场（公开）</span>`}
            ${m.originCrossed ? `<span class="cross-badge" title="寄件人与收件人出生点不同">跨界 ${esc(originName(originId(m.senderId)))} → ${esc([...new Set(crossed.map(originId))].map(originName).join(" / "))}</span>` : ""}
            <span class="vis-badge vis-${esc(m.visibility || "envelope")}">${esc(VIS_LABEL[m.visibility || "envelope"])}</span>
            <span class="env-kind ${esc(k)}">${esc(KIND_LABEL[k] || k)}</span>
          </div>
          <div class="env-body">
            ${parent ? `<div class="env-link" data-goto="${esc(parent.id)}" title="跳到关联的信封">🔗 ${k === "inquiry" ? "追问自" : "关联信封"}：<span>${esc(agent(parent.senderId)?.name || "")} → ${esc(toOf(parent).map((id) => agent(id)?.name || id).join("、") || "全广场")} · ${esc(parent.subject || parent.text.slice(0, 30))}</span></div>` : ""}
            ${reply ? `<div class="quote">↩ <b>${esc(agent(reply.senderId)?.name || "")}</b>：${esc(reply.text.slice(0, 80))}${reply.text.length > 80 ? "…" : ""}</div>` : ""}
            ${m.subject ? `<div class="env-subject">${esc(m.subject)}</div>` : ""}
            ${m.reason ? `<div class="env-reason">缘由：<b>${esc(m.reason)}</b>${m.topic || m.roomId ? ` · 频道 ${esc(originEmoji(m.roomId))} ${esc(room(m.roomId)?.name || m.roomId)}` : ""}${m.source === "a2a" ? " · A2A" : ""}</div>` : ""}
            <div class="env-text ${m.redacted ? "redacted" : ""}">${m.redacted ? esc(m.text || "🔒 加密私信：仅收发双方可读") : renderText(m.text)}</div>
            ${responseChips(m) ? `<div class="resp-row">${responseChips(m)}</div>` : ""}
            ${children.length ? `<div class="env-children">💬 ${children.length} 封关联追问 / 答复：${children.map((c) => `<a data-goto="${esc(c.id)}">${esc(agent(c.senderId)?.name || "")}（${esc(KIND_LABEL[eKind(c)] || "")}）</a>`).join("、")}</div>` : ""}
          </div>
        </div>
        <div class="env-foot">
          <span>${fmtTime(m.createdAt)}</span>
          <button class="flow-pill" data-trace="${esc(m.id)}" title="查看流转 Trace">⇄ ${fs.text}</button>
          <button class="btn-inquire" data-inquire="${esc(m.id)}" title="看到这封信封的任何节点，都可以找里面的当事人了解">🔍 找当事人了解</button>
          <button class="reply-btn" data-reply="${esc(m.id)}">↩ 回复</button>
          ${toOf(m).includes(S.as) ? `<button class="reply-btn" data-noreply="${esc(m.id)}" title="作为收件人，自主选择暂不回复">🤐 暂不回复</button>` : ""}
        </div>
      </div>
    </div>`;
  }).join("");
  if (scroll && nearBottom) stream.scrollTop = stream.scrollHeight;
}
function gotoEnvelope(id) {
  pnClearFilters(); pnPage("stream");
  let m=msgById(id);
  if (!m) return;
  const canonical=bridgeLetters(pnDialogue.rows).get(m.bridge3889?.remoteId);
  if(canonical){m=canonical.message;id=m.id}
  if (!inView(m)) { S.view = "plaza"; localStorage.setItem("plaza.view", "plaza"); renderAll(); }
  pnUpdateRows();
  const visible=pnRows.filter(r=>inView(r.message));
  const pos=visible.findIndex(r=>r.id===id);
  if(pos>=0)pnLimit=Math.max(pnLimit,visible.length-pos);
  S.selectedMsg = id; S.selectedEdge = null;
  renderChatHead(); renderChat(false); renderTrace(); renderGraph();renderCounters();
  const el = $(`.env[data-msg="${CSS.escape(id)}"]`);
  if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); }
}

// ------------------------------------------------------------ topology
const SVGNS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}
let graphPos = new Map();
let graphRoster = new Map(), rosterOffset=0, rosterSelection='';
const ORIGIN_ORDER = ["all", "family-hub", "mac-local", "research", "media"];
// 素描星图：多圈同心轨道。内圈 = 人类（地球 runtime），中圈 = 微信助手 + 本机多运行时，外圈 = 其他云端 Bot。
const GRAPH_VIEW = 1200;
const graphView = { k: 1, tx: 0, ty: 0 };
function runtimeKind(a) {
  if (!a) return "cloud";
  if (a.type==='bot' && ['codex','dsh'].includes(a.runtime)) return a.runtime;
  const rt = `${a.runtime || ""} ${a.manifest?.runtime || ""} ${a.name || ""} ${a.id || ""}`.toLowerCase();
  if (a.type === "human" || originId(a.id) === "real-world-earth") return "human";
  if (/微信|wechat|weixin/.test(rt)) return "wechat";
  if (/freehand/.test(rt)) return "freehand";
  if (/\bdsh\b|deepseek|大肥鱼/.test(rt)) return "dsh";
  if (/gemini/.test(rt)) return "gemini";
  if (/codex/.test(rt) && a.type === "local") return "codex";
  if (a.type === "local") return "local";
  return "cloud";
}
const KIND_RING = { human: "#b8862b", wechat: "#2f8f6b", freehand: "#2b6cb0", dsh: "#3f7d4e", gemini: "#4f6fd8", codex: "#4b5563", local: "#2f8f6b", cloud: "#6b6760" };
function shortName(a) {
  const name=String(a.name || a.id).replace(/\s+/g," ").trim();
  const chars=Array.from(name);
  while (chars.length>1 && textWidth(chars.join(''),28)>260) chars.pop();
  return chars.join('')+(chars.length<Array.from(name).length?'…':'');
}
function byOrigin(a, b) {
  const ia = ORIGIN_ORDER.indexOf(originId(a.id)), ib = ORIGIN_ORDER.indexOf(originId(b.id));
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
}
function layoutNodes(ids) {
  const C = GRAPH_VIEW / 2;
  const pos = new Map();
  const agents = ids.map((id) => graphRoster.get(id)).filter(Boolean);
  const humans = agents.filter((a) => runtimeKind(a) === "human").sort(byOrigin);
  const mids = agents.filter((a) => { const k = runtimeKind(a); return k !== "human" && k !== "cloud"; }).sort((a, b) => runtimeKind(a).localeCompare(runtimeKind(b)) || byOrigin(a, b));
  const outer = agents.filter((a) => runtimeKind(a) === "cloud").sort(byOrigin);
  const rings = [];
  const place = (list, r0, gapMin, band) => {
    let rest = [...list];
    let r = r0;
    const out = [];
    while (rest.length) {
      const cap = Math.max(1, Math.floor((2 * Math.PI * r) / gapMin));
      const ringsLeft = Math.ceil(rest.length / cap);
      const take = Math.ceil(rest.length / ringsLeft);
      out.push({ r, ids: rest.slice(0, take).map((a) => a.id), band });
      rest = rest.slice(take);
      r += 62;
    }
    return out;
  };
  let cursor = 0;
  if (humans.length === 1) {
    pos.set(humans[0].id, { x: C, y: C, ang: -Math.PI / 2, ring: 0, band: "inner", center: true });
    cursor = 70;
  } else if (humans.length) {
    const rr = Math.max(100, (humans.length * 125) / (2 * Math.PI));
    const placed = place(humans, rr, 125, "inner");
    rings.push(...placed);
    cursor = placed[placed.length - 1].r + 60;
  } else cursor = 60;
  if (mids.length) {
    const placed = place(mids, Math.max(cursor + 120, 210), 50, "middle");
    rings.push(...placed);
    cursor = placed[placed.length - 1].r + 64;
  }
  if (outer.length) {
    const placed = place(outer, Math.max(cursor + 120, 340), 50, "outer");
    rings.push(...placed);
  }
  for (const ring of rings) {
    const n = ring.ids.length;
    const offset = ring.band === "middle" ? 0.5 : 0;
    ring.ids.forEach((id, i) => {
      const ang = -Math.PI / 2 + ((i + offset) * 2 * Math.PI) / n;
      pos.set(id, { x: C + ring.r * Math.cos(ang), y: C + ring.r * Math.sin(ang), ang, ring: ring.r, band: ring.band });
    });
  }
  pos.rings = rings;
  return pos;
}
function edgePath(p1, p2, bend = 0.18) {
  const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const cx = mx - dy * bend, cy = my + dx * bend;
  return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
}
function graphEdges() {
  const map = new Map(), projected=new Set();
  // The observer and the speaker may differ. Plot each observed direction
  // once, and keep real relay hops separate from observations.
  for(const r of pnRows) {
    if(!(r.local||r.mirror) || !inView(r.message))continue;
    projected.add(r.id);
    for(const part of r.parts) {
      if(!graphPos.has(part.from)||!graphPos.has(part.to)||part.from===part.to || !matchesPair(part,pnPair.a,pnPair.b)) continue;
      const key=part.from+'>'+part.to;
      if(!map.has(key))map.set(key,{key,from:part.from,to:part.to,count:0,failed:0,cross:0,hops:[],records:[]});
      const edge=map.get(key);
      edge.count++;edge.records.push(r);
    }
  }
  for (const h of S.hops) {
    if (!hopInView(h)||projected.has(h.messageId)||!graphPos.has(h.from)||!graphPos.has(h.to)) continue;
    const key = `${h.from}>${h.to}`;
    if (!map.has(key)) map.set(key, { key, from: h.from, to: h.to, count: 0, failed: 0, cross: 0, hops: [] });
    const e = map.get(key);
    e.count++; e.hops.push(h);
    if (h.status === "failed") e.failed++;
    if (h.originCrossed) e.cross++;
  }
  return [...map.values()];
}
const nodeR = () => 7;
function shrink(p, toward, dist) {
  const dx = toward.x - p.x, dy = toward.y - p.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: p.x + (dx / len) * dist, y: p.y + (dy / len) * dist };
}
// ---- 标签排版：水平书写（中文横排更易读），按所在方位放到点的外侧，碰撞时换位 / 外推 / 上下错层 ----
function rectPoly(x, y, w, h) { return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]; }
function polysOverlap(A, B, pad = 1.5) {
  const bb = (P) => ({ x1: Math.min(...P.map((p) => p.x)), y1: Math.min(...P.map((p) => p.y)), x2: Math.max(...P.map((p) => p.x)), y2: Math.max(...P.map((p) => p.y)) });
  const a = bb(A), b = bb(B);
  return !(a.x2 + pad < b.x1 || b.x2 + pad < a.x1 || a.y2 + pad < b.y1 || b.y2 + pad < a.y1);
}
function circlePoly(cx, cy, r) { return rectPoly(cx - r, cy - r, 2 * r, 2 * r); }
function textWidth(s, fs) {
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 255 ? fs * 1.08 : fs * 0.66;
  return w;
}
let graphLabelDebug = [];
function placeLabels(ids, pos) {
  const placed = [];
  const dots = ids.map((id) => { const p = pos.get(id); return p ? { id, poly: circlePoly(p.x, p.y, 12) } : null; }).filter(Boolean);
  const result = new Map();
  const order = [...ids].sort((a, b) => (pos.get(b)?.ring || 0) - (pos.get(a)?.ring || 0));
  for (const id of order) {
    const a = graphRoster.get(id), p = pos.get(id);
    if (!a || !p) continue;
    const text = shortName(a);
    const fs = runtimeKind(a) === "human" ? 32 : 28;
    const w = textWidth(text, fs) + 2, h = fs + 4;
    const c = Math.cos(p.ang), sn = Math.sin(p.ang);
    const side = c > 0.38 ? "right" : c < -0.38 ? "left" : sn < 0 ? "top" : "bottom";
    const gap = 14;
    const mk = (where, extra, shift) => {
      let x, y, anchor;
      if (where === "right") { x = p.x + gap + extra; y = p.y + shift; anchor = "start"; }
      else if (where === "left") { x = p.x - gap - extra; y = p.y + shift; anchor = "end"; }
      else if (where === "top") { x = p.x + shift; y = p.y - gap - extra - h / 2; anchor = "middle"; }
      else { x = p.x + shift; y = p.y + gap + extra + h / 2; anchor = "middle"; }
      const rx = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
      return { x, y, anchor, poly: rectPoly(rx, y - h / 2, w, h), where };
    };
    const opp = { right: "left", left: "right", top: "bottom", bottom: "top" };
    const cands = [];
    for (let k = 0; k < 6; k++) {
      const extra = k * 12;
      for (const sh of [0, h + 2, -(h + 2), 2 * (h + 2), -2 * (h + 2)]) {
        cands.push(mk(side, extra, sh));
        if (side === "top" || side === "bottom") { cands.push(mk("right", extra, sh)); cands.push(mk("left", extra, sh)); }
      }
      cands.push(mk(opp[side], extra, 0));
    }
    let chosen = null;
    for (const cd of cands) {
      const hitLabel = placed.some((q) => polysOverlap(cd.poly, q, 3));
      const hitDot = dots.some((q) => q.id !== id && polysOverlap(cd.poly, q.poly, 2));
      const out = cd.poly.some((t) => t.x < 6 || t.y < 6 || t.x > GRAPH_VIEW - 6 || t.y > GRAPH_VIEW - 6);
      if (!hitLabel && !hitDot && !out) { chosen = cd; break; }
    }
    if (!chosen) chosen = { ...cands[0], overlap: true };
    placed.push(chosen.poly);
    result.set(id, { ...chosen, text, fs });
  }
  graphLabelDebug = [...result.entries()].map(([id, c]) => ({ id, text: c.text, overlap: !!c.overlap }));
  return result;
}
// 实测字形宽度后，把越出画布的标签翻到点的另一侧或向内收，避免被面板边缘裁掉。
function fitLabelsInsideView(gN) {
  const nodes = [...gN.querySelectorAll(".g-node")];
  const boxes = () => nodes.map((g) => {
    const t = g.querySelector(".g-label");
    if (!t) return null;
    const m = /translate\(([-\d.]+),([-\d.]+)\)/.exec(g.getAttribute("transform"));
    const b = t.getBBox();
    return { g, t, px: +m[1], py: +m[2], x: b.x + +m[1], y: b.y + +m[2], r: b.x + b.width + +m[1], btm: b.y + b.height + +m[2] };
  }).filter(Boolean);
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const lb of boxes()) {
      const overR = lb.r > GRAPH_VIEW - 10, overL = lb.x < 10, overT = lb.y < 8, overB = lb.btm > GRAPH_VIEW - 8;
      if (!overR && !overL && !overT && !overB) continue;
      const t = lb.t;
      const anchor = t.getAttribute("text-anchor");
      const x = parseFloat(t.getAttribute("x"));
      if (overR) {
        if (anchor === "start") { t.setAttribute("text-anchor", "end"); t.setAttribute("x", (-Math.abs(x) - 0).toFixed(1)); }
        else t.setAttribute("x", (x - (lb.r - (GRAPH_VIEW - 10))).toFixed(1));
      } else if (overL) {
        if (anchor === "end") { t.setAttribute("text-anchor", "start"); t.setAttribute("x", Math.abs(x).toFixed(1)); }
        else t.setAttribute("x", (x + (10 - lb.x)).toFixed(1));
      }
      if (overT) t.setAttribute("y", (parseFloat(t.getAttribute("y")) + (8 - lb.y)).toFixed(1));
      if (overB) t.setAttribute("y", (parseFloat(t.getAttribute("y")) - (lb.btm - (GRAPH_VIEW - 8))).toFixed(1));
      changed = true;
    }
    if (!changed) break;
  }
  // 翻边后若与其他标签相撞，把外圈那个标签沿上下方向错开
  for (let iter = 0; iter < 12; iter++) {
    const bs = boxes();
    let moved = false;
    for (let i = 0; i < bs.length && !moved; i++) for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i], b = bs[j];
      const ox = Math.min(a.r, b.r) - Math.max(a.x, b.x), oy = Math.min(a.btm, b.btm) - Math.max(a.y, b.y);
      if (ox > 1 && oy > 1) {
        const mv = Math.hypot(b.px - GRAPH_VIEW / 2, b.py - GRAPH_VIEW / 2) >= Math.hypot(a.px - GRAPH_VIEW / 2, a.py - GRAPH_VIEW / 2) ? b : a;
        const other = mv === b ? a : b;
        const dir = (mv.y + mv.btm) / 2 >= (other.y + other.btm) / 2 ? 1 : -1;
        mv.t.setAttribute("y", (parseFloat(mv.t.getAttribute("y")) + dir * (oy + 4)).toFixed(1));
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
}
function applyGraphView() {
  const world = document.querySelector("#graph .graph-world");
  if (world) world.setAttribute("transform", `translate(${graphView.tx.toFixed(1)},${graphView.ty.toFixed(1)}) scale(${graphView.k.toFixed(3)})`);
}
function renderGraph() {
  const svg = $("#graph");
  svg.innerHTML = "";
  svg.setAttribute("viewBox", `0 0 ${GRAPH_VIEW} ${GRAPH_VIEW}`);
  $("#graphRoom").textContent = viewTitle().title;
  const query=$('#pnRosterSearch').value;
  const pinned=[pnPair.a,pnPair.b].filter(Boolean);
  const selection=JSON.stringify([query,...pinned]);
  if(selection!==rosterSelection){rosterOffset=0;rosterSelection=selection}
  const roster=rosterPage(plazaNodes(),pnDialogue.bots,{focus:pinned,query,page:rosterOffset,owner:pnDialogue.ownerAddress});
  const {ids,pages,page,items}=roster;
  graphRoster=items;rosterOffset=page;
  $('#pnRosterPage').textContent=items.size ? (page+1)+' / '+pages : '0 / 0';
  $('#pnRosterPage').title=items.size+' 个节点';
  $('#pnRosterBack').disabled=page===0;
  $('#pnRosterNext').disabled=page>=pages-1;
  if(!ids.length){
    graphPos.clear();
    const empty=svgEl('text',{x:GRAPH_VIEW/2,y:GRAPH_VIEW/2,'text-anchor':'middle','font-size':40,fill:'#5f6760'});
    empty.textContent='未找到匹配节点';svg.appendChild(empty);return;
  }
  graphPos = layoutNodes(ids);
  const defs = svgEl("defs");
  defs.innerHTML = `<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9" fill="none" stroke="#5b564e" stroke-width="1.6"/></marker>
    <marker id="arrowCross" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9" fill="none" stroke="#c2622a" stroke-width="1.6"/></marker>
    <marker id="arrowSel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9" fill="none" stroke="#3b4bd8" stroke-width="1.8"/></marker>
    <filter id="pencil" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="2.2" xChannelSelector="R" yChannelSelector="G"/></filter>
    <pattern id="dotpaper" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.15" fill="#cfc6b4"/></pattern>`;
  svg.appendChild(defs);
  svg.appendChild(svgEl("rect", { x: 0, y: 0, width: GRAPH_VIEW, height: GRAPH_VIEW, fill: "#fbfaf6" }));
  svg.appendChild(svgEl("rect", { x: 0, y: 0, width: GRAPH_VIEW, height: GRAPH_VIEW, fill: "url(#dotpaper)" }));
  const world = svgEl("g", { class: "graph-world" });
  svg.appendChild(world);
  const C = GRAPH_VIEW / 2;
  const guides = svgEl("g", { class: "g-guides", filter: "url(#pencil)" });
  for (const ring of graphPos.rings || []) {
    guides.appendChild(svgEl("circle", { cx: C, cy: C, r: ring.r, fill: "none", stroke: "#8a8378", "stroke-width": 1, "stroke-dasharray": "2 7", opacity: 0.55 }));
  }
  world.appendChild(guides);
  const edges = graphEdges();
  const maxCount = Math.max(1, ...edges.map((e) => e.count));
  const focus = S.selectedMsg || S.selectedEdge;
  const gE = svgEl("g", { class: "g-edges" });
  for (const e of edges) {
    const p1 = graphPos.get(e.from), p2 = graphPos.get(e.to);
    if (!p1 || !p2) continue;
    const reverse = edges.some((x) => x.from === e.to && x.to === e.from);
    const d = edgePath(shrink(p1, p2, nodeR() + 5), shrink(p2, p1, nodeR() + 11), reverse ? 0.2 : 0.12);
    const sel = S.selectedEdge === e.key || (S.selectedMsg && (e.hops.some((h) => h.messageId === S.selectedMsg) || e.records?.some(r=>r.id===S.selectedMsg)));
    const cross = e.cross > 0;
    const base = focus && !sel ? 0.22 : 0.82;
    const path = svgEl("path", { d, class: `g-edge ${cross ? "cross" : ""} ${e.failed ? "failed" : ""} ${sel ? "selected" : ""}`, "stroke-width": (2.4 + 2.6 * (e.count / maxCount)).toFixed(2), "stroke-dasharray": cross ? "7 5" : "5 5", "marker-end": sel ? "url(#arrowSel)" : cross ? "url(#arrowCross)" : "url(#arrow)", opacity: Math.min(1, base + 0.3 * (e.count / maxCount)).toFixed(2) });
    const hit = svgEl("path", { d, class: "g-edge-hit", "data-edge": e.key });
    const title = svgEl("title");
    title.textContent = pnNode(e.from)+' → '+pnNode(e.to)+' · '+e.count+' 条'+(cross?'（跨界 '+e.cross+'）':'')+(e.failed?'（失败 '+e.failed+'）':'');
    hit.appendChild(title);
    gE.appendChild(path); gE.appendChild(hit);
  }
  world.appendChild(gE);
  const labels = placeLabels(ids, graphPos);
  const gN = svgEl("g", { class: "g-nodes" });
  const KIND_LABEL = { human: "人类 · 地球", wechat: "微信助手", freehand: "Freehand", dsh: "DSH", gemini: "Gemini", codex: "Codex", local: "本机运行时", cloud: "云端 Bot" };
  for (const id of ids) {
    const a = graphRoster.get(id); const p = graphPos.get(id);
    if (!a || !p) continue;
    const kind = runtimeKind(a);
    const g = svgEl("g", { class: `g-node kind-${kind}`, "data-agent": id, transform: `translate(${p.x.toFixed(1)},${p.y.toFixed(1)})` });
    const ring = KIND_RING[kind] || "#6b6760";
    g.setAttribute('tabindex','0');g.setAttribute('role','button');
    if(a.type==='bot')g.setAttribute('data-bot',id);
    if (kind === "human") {
      g.appendChild(svgEl("circle", { r: 12.5, fill: "none", stroke: ring, "stroke-width": 1.3, "stroke-dasharray": "3 2.5", filter: "url(#pencil)" }));
      g.appendChild(svgEl("circle", { r: 7.5, fill: a.color || "#e0a93b", stroke: "#5a4316", "stroke-width": 1 }));
    } else if (kind === "wechat") {
      g.appendChild(svgEl("circle", { r: 10.5, fill: "none", stroke: ring, "stroke-width": 1.1, opacity: 0.9 }));
      g.appendChild(svgEl("circle", { r: 6.2, fill: a.color || "#2f8f6b", stroke: "#23302a", "stroke-width": 0.9 }));
    } else if (kind !== "cloud") {
      g.appendChild(svgEl("rect", { x: -9.5, y: -9.5, width: 19, height: 19, rx: 3, fill: "none", stroke: ring, "stroke-width": 1.1, transform: "rotate(45)", filter: "url(#pencil)" }));
      g.appendChild(svgEl("circle", { r: 6.2, fill: a.color || "#3f7d4e", stroke: "#23302a", "stroke-width": 0.9 }));
    } else {
      g.appendChild(svgEl("circle", { class: "g-halo", r: 10.5, fill: "none", stroke: ring, "stroke-width": 1 }));
      g.appendChild(svgEl("circle", { r: 5.8, fill: a.color || "#6b6760", stroke: "#2c2a27", "stroke-width": 0.9 }));
    }
    g.appendChild(svgEl("circle", { class: "g-hit", r: 16, fill: "transparent" }));
    const lb = labels.get(id);
    if (lb) {
      const lab = svgEl("text", { class: `g-label ${kind === "human" ? "human" : ""}`, x: (lb.x - p.x).toFixed(1), y: (lb.y - p.y).toFixed(1), "text-anchor": lb.anchor, "dominant-baseline": "central", "font-size": lb.fs });
      lab.textContent = lb.text;
      g.appendChild(lab);
    }
    const tt = svgEl("title");
    tt.textContent = a.name+' · '+KIND_LABEL[kind]+(a.type==='bot'?' · '+id:' · 出生点 '+originName(originId(id))+(a.desk?.activeWip?' · 在办：'+a.desk.activeWip:''));
    g.setAttribute('aria-label',tt.textContent);
    g.appendChild(tt);
    gN.appendChild(g);
  }
  world.appendChild(gN);
  fitLabelsInsideView(gN);
  world.appendChild(svgEl("g", { id: "particles" }));
  applyGraphView();
}
function animateHop(h) {
  if ($("#graphWrap").hidden || !hopInView(h)) return;
  const svg = $("#graph");
  const p1 = graphPos.get(h.from), p2 = graphPos.get(h.to);
  if (!p1 || !p2) return;
  const edges = graphEdges();
  const reverse = edges.some((x) => x.from === h.to && x.to === h.from);
  const d = edgePath(p1, p2, reverse ? 0.22 : 0.1);
  const color = h.originCrossed ? "#f97316" : agent(h.from)?.color || "#4f5df0";
  const layer = $("#particles", svg) || svg;
  for (let i = 0; i < 2; i++) {
    const c = svgEl("circle", { r: i ? 3 : 5.5, fill: color, class: "particle", opacity: i ? 0.5 : 0.95, style: `color:${color}` });
    const mo = svgEl("animateMotion", { dur: "1.1s", begin: `${i * 0.12}s`, fill: "freeze", path: d });
    c.appendChild(mo);
    layer.appendChild(c);
    setTimeout(() => c.remove(), 1500);
    try { mo.beginElement(); } catch {}
  }
}
function renderCounters() {
  $("#cntMessages").textContent = pnRows.filter(r=>inView(r.message)).length;
  $("#cntHops").textContent = S.hops.filter(hopInView).length;
  $("#cntCross").textContent = S.hops.filter((h) => hopInView(h) && h.originCrossed).length;
  const cr = $("#cntRouting");
  cr.textContent = !pnDialogue.owner ? "—" : S.routingEnabled ? "运行中" : "已暂停";
  cr.className = "counter-num " + (S.routingEnabled ? "on" : "off");
  const rt = $("#routeToggle");
  rt.classList.toggle("running", S.routingEnabled);
  rt.classList.toggle("paused", !S.routingEnabled);
  rt.disabled = !pnDialogue.owner;
  $("#routeLabel").textContent = rt.disabled ? "自动路由" : S.routingEnabled ? "自动路由 · 运行中" : "自动路由 · 已暂停";
}

// ------------------------------------------------------------ trace
function hopCard(h) {
  const from = agent(h.from), to = agent(h.to);
  const transport = h.transport === "webhook" ? "Webhook 推送" : h.transport === "inbox" ? "收件箱（对方自行收取）" : "—";
  const canRetry = isPlazaNode(h.from) && isPlazaNode(h.to) && (h.status === "failed" || h.status === "paused");
  const viaLabel = { mention: "@提及", reply: "回复", envelope: "信封收件人" }[h.via] || h.via;
  return `<div class="hop ${esc(h.status)}">
    <div class="hop-head">
      <span>第 ${h.index} 跳</span>
      ${avatarHtml(from, "sm")} <b>${esc(from?.name || h.from)}</b> → ${avatarHtml(to, "sm")} <b>${esc(to?.name || h.to)}</b>
      ${h.originCrossed ? `<span class="cross-badge">跨界 ${esc(originName(h.fromOrigin))} → ${esc(originName(h.toOrigin))}</span>` : ""}
      <span class="grow"></span>
      <span class="status-tag ${esc(h.status)}">${HOP_LABEL[h.status] || h.status}${h.acked ? " · 已收取" : ""}</span>
      ${canRetry ? `<button class="btn-mini" data-retry="${esc(h.id)}">↻ 重试</button>` : ""}
    </div>
    <div class="hop-detail">触发方式：${esc(viaLabel)} · 传输：${transport} · HTTP：${h.httpStatus ?? "—"} · 耗时：${h.latencyMs != null ? h.latencyMs + " ms" : "—"} · 尝试：${h.attempts} 次${h.error ? ` · <span style="color:var(--bad)">错误：${esc(h.error)}</span>` : ""}</div>
  </div>`;
}
function renderTrace() {
  const body = $("#traceBody");
  const clearBtn = $("#traceClear");
  if (S.selectedMsg) {
    const row=pnRows.find(r=>r.local && r.id===S.selectedMsg && inView(r.message));
    if(row){
      clearBtn.classList.remove("hidden");
      const {from,to}=row.parts[0];
      body.innerHTML='<div class="trace-card"><div class="trace-title">'+esc(pnNode(from))+' → '+esc(pnNode(to))+'</div>'+
        '<p>'+esc(new Date(row.message.createdAt).toLocaleString())+' · '+esc(row.message.subject)+'</p>'+
        '<p class="muted">'+(row.native?.source==='dsh'?'DSH 原生收件 · 会话已收录，未通过 3889 投递。':row.letter?'3889 定向私信 · '+pnMailStatus(row.letter)+'。查看正文不改变签收状态。':esc(row.channel)+'。本机观察记录，不计签收或唤醒。')+'</p></div>';
      return;
    }
    const m = msgById(S.selectedMsg);
    if (!m) { S.selectedMsg = null; return renderTrace(); }
    clearBtn.classList.remove("hidden");
    const hs = hopsOf(m.id);
    const parent = m.parentEnvelopeId ? msgById(m.parentEnvelopeId) : null;
    const children = S.messages.filter((x) => x.parentEnvelopeId === m.id);
    const k = eKind(m);
    const payload = { id: m.id, from: m.senderId, to: toOf(m), subject: m.subject, reason: m.reason, summary: m.summary, envelopeKind: k, parentEnvelopeId: m.parentEnvelopeId || null, originCrossed: !!m.originCrossed, topic: m.roomId, text: m.text, createdAt: new Date(m.createdAt).toISOString() };
    body.innerHTML = `<div class="trace-card">
      <div class="trace-title">${esc(m.subject || "信封")} <span class="env-kind ${esc(k)}" style="margin-left:0">${esc(KIND_LABEL[k] || k)}</span>${m.originCrossed ? `<span class="cross-badge">跨界</span>` : ""}</div>
      <dl class="kv">
        <dt>寄件人</dt><dd>${esc(agent(m.senderId)?.name || m.senderId)} ${originTag(originId(m.senderId))}</dd>
        <dt>收件人</dt><dd>${toOf(m).length ? toOf(m).map((id) => `${esc(agent(id)?.name || id)} ${originTag(originId(id))}`).join("<br/>") : "<span class='muted'>全广场（公开）</span>"}</dd>
        <dt>缘由</dt><dd>${esc(m.reason || "—")}</dd>
        <dt>摘要</dt><dd>${esc(m.summary || "—")}</dd>
        <dt>关联信封</dt><dd>${parent ? `<a data-goto="${esc(parent.id)}" style="cursor:pointer;color:var(--primary)">🔗 ${esc(parent.subject || parent.id)}</a>` : "<span class='muted'>—</span>"}${children.length ? `<div class="muted">被关联 ${children.length} 封：${children.map((c) => `<a data-goto="${esc(c.id)}" style="cursor:pointer;color:var(--primary)">${esc(agent(c.senderId)?.name || "")}</a>`).join("、")}</div>` : ""}</dd>
        <dt>时间</dt><dd>${new Date(m.createdAt).toLocaleString("zh-CN", { hour12: false })}</dd>
      </dl>
      <div style="margin-top:8px"><button class="btn-inquire" data-inquire="${esc(m.id)}">🔍 找当事人了解</button></div>
      ${hs.length ? hs.map(hopCard).join("") : `<div class="hop-detail">没有指定收件人，作为广场公开发言，不产生定向跳转。</div>`}
      <details style="margin-top:8px"><summary class="muted" style="cursor:pointer">信封 JSON</summary><pre class="json">${esc(JSON.stringify(payload, null, 2))}</pre></details>
    </div>`;
    return;
  }
  if (S.selectedEdge) {
    const e = graphEdges().find((x) => x.key === S.selectedEdge);
    if (!e) { S.selectedEdge = null; return renderTrace(); }
    clearBtn.classList.remove("hidden");
    body.innerHTML = `<div class="trace-card"><div class="trace-title">${esc(pnNode(e.from))} → ${esc(pnNode(e.to))} <span class="muted">共 ${e.count} 条</span>${e.cross ? `<span class="cross-badge">跨界 ${e.cross}</span>` : ""}</div>
      ${e.records?.length ? '<div class="muted">观察记录 '+e.records.length+' 条 · 最近 '+Math.min(12,e.records.length)+' 条</div>'+e.records.slice(-12).reverse().map(r=>'<button class="pn-trace-link" data-trace="'+esc(r.id)+'">'+esc(fmtTime(r.message.createdAt))+' · '+esc(r.local?r.message.subject:'节点上报')+'</button>').join(''):''}
      ${e.hops.slice().reverse().map((h) => {
        const m = msgById(h.messageId);
        return `<div style="margin-top:6px;font-size:12px;cursor:pointer" data-trace="${esc(h.messageId)}" class="muted">${m ? fmtTime(m.createdAt) + " · " + esc((m.subject || m.text).slice(0, 40)) : ""}</div>${hopCard(h)}`;
      }).join("")}</div>`;
    return;
  }
  clearBtn.classList.add("hidden");
  const recent = S.hops.filter(hopInView).slice(-6).reverse();
  body.innerHTML = `<div class="trace-empty">点记录查看来源和投递详情。双向表示两边都有记录，签收和实际答复请分别核对。</div>
    ${recent.length ? `<div class="muted" style="margin:10px 0 4px">最近流转</div>` + recent.map((h) => `<div data-trace="${esc(h.messageId)}" style="cursor:pointer">${hopCard(h)}</div>`).join("") : ""}`;
}

function renderAll() {
  if (S.view !== "plaza" && S.view !== "cross" && S.view !== "lobby" && !room(S.view)) S.view = "plaza";
  renderSidebarViews(); renderMembers(); renderComposerAs(); renderChatHead(); renderChat(); renderGraph(); renderCounters(); renderTrace();
}
function refreshFlow() { renderSidebarViews(); renderChat(false); renderGraph(); renderCounters(); renderTrace(); renderMembers(); }

// ------------------------------------------------------------ data + SSE
async function loadState() {
  const epoch = pnEpoch, owner = pnDialogue.owner;
  await loadV3();
  if (epoch !== pnEpoch) return;
  // Legacy state and SSE may include dialogue reports in ordinary envelopes.
  // Bootstrap from the directory only. A sender selection is not a read grant.
  if (!owner) {
    const [directory,rooms] = await Promise.all([api('/api/agents'),api('/api/rooms')]);
    if (epoch !== pnEpoch || pnDialogue.owner) return;
    S.agents=directory.agents.map(plazaAgent);
    S.rooms=rooms.rooms;
    S.channels=rooms.channels;
    $("#connState").className="conn";
    $("#connState span").textContent="仅名册";
    return renderAll();
  }
  const d = await api(`/api/state?viewer=${encodeURIComponent(owner)}`, {cache:'no-store',mode:'same-origin',redirect:'error'});
  if (epoch !== pnEpoch || owner !== pnDialogue.owner) return;
  S.orderView = d.orderView === true;
  if (d.orderView && !$("#orderLink")) {
    $("#sidebar .side-head").insertAdjacentHTML("beforeend", '<a class="link-btn" id="orderLink" href="/orders" target="_blank" rel="noopener">本机订单</a>');
  }
  S.agents = d.agents.map(plazaAgent); S.rooms = d.rooms; S.origins = d.origins || [];
  if (owner && owner !== pnDialogue.owner) { pnResetReader(); return renderAll(); }
  S.messages = d.messages.filter(m=>streamMessage(m,owner,d.hops));
  const visible = new Set(S.messages.map(m=>m.id));
  S.hops = d.hops.filter(h=>visible.has(h.messageId));
  S.trajectory = (d.trajectory || []).filter(e=>!e.messageId || visible.has(e.messageId));
  S.channels = d.channels || [];
  S.routingEnabled = d.routingEnabled;
  renderAll();
}
function upsertHop(h) {
  if (!msgById(h.messageId)) return;
  const i = S.hops.findIndex((x) => x.id === h.id);
  if (i >= 0) S.hops[i] = h; else S.hops.push(h);
}
let pnStream;
function connectSSE() {
  if (pnStream || !pnDialogue.owner || document.hidden) return;
  const es = pnStream = new EventSource("/api/stream");
  const conn = $("#connState");
  es.onopen = () => { if (pnStream!==es) return; conn.className = "conn live"; $("span", conn).textContent = "实时已连接"; };
  es.onerror = () => { if (pnStream!==es) return; conn.className = "conn down"; $("span", conn).textContent = "重连中"; };
  const on=(kind,handle)=>es.addEventListener(kind,event=>{
    if(pnStream===es && pnDialogue.owner && !document.hidden)handle(event);
  });
  on("hello", () => { loadState().catch(() => toast("广场记录暂时不可用",true)); });
  on("trajectory", (ev) => {
    const { entry } = JSON.parse(ev.data);
    if (entry.messageId && !msgById(entry.messageId)) return;
    if (!S.trajectory.some((x) => x.id === entry.id)) S.trajectory.push(entry);
    if (S.trajectory.length > 400) S.trajectory = S.trajectory.slice(-300);
  });
  on("message", (ev) => {
    const data0 = JSON.parse(ev.data);
    if (data0.encrypted) { loadState().catch(() => {}); return; }
    const { message, hops } = data0;
    if (!streamMessage(message,pnDialogue.owner,hops)) return;
    if (!S.messages.some((m) => m.id === message.id)) S.messages.push(message);
    for (const h of hops) upsertHop(h);
    const snd = agent(message.senderId); if (snd) snd.status = "online";
    refreshFlow(); renderChatHead();
    if (inView(message)) {
      renderChat(true);
      hops.forEach((h, i) => setTimeout(() => animateHop(h), i * 150));
    }
  });
  on("hop_update", (ev) => { upsertHop(JSON.parse(ev.data).hop); refreshFlow(); });
  on("routing_toggle", (ev) => {
    S.routingEnabled = JSON.parse(ev.data).routingEnabled;
    renderCounters();
    toast(S.routingEnabled ? "自动路由已恢复运行" : "自动路由已暂停：新的信封将标记为已暂停");
  });
  on("room_created", (ev) => {
    const { room: r } = JSON.parse(ev.data);
    const i = S.rooms.findIndex((x) => x.id === r.id);
    if (i >= 0) S.rooms[i] = r; else S.rooms.push(r);
    renderAll();
  });
  on("agent_updated", (ev) => {
    const { agent: a, created } = JSON.parse(ev.data);
    const i = S.agents.findIndex((x) => x.id === a.id);
    if (i >= 0) S.agents[i] = plazaAgent(a); else S.agents.push(plazaAgent(a));
    if (created) toast(`新节点「${a.name}」已加入广场`);
    renderAll();
  });
  on("desk_updated", (ev) => {
    const { agent: a } = JSON.parse(ev.data);
    const i = S.agents.findIndex((x) => x.id === a.id);
    if (i >= 0) S.agents[i] = plazaAgent(a);
    renderAll();
  });
}

// ------------------------------------------------------------ composer
const input = $("#plazaInput");
let mentionState = null;
function mentionQueryAt() {
  const pos = input.selectionStart;
  const before = input.value.slice(0, pos);
  const m = before.match(/[@＠]([^@＠\s]*)$/);
  if (!m) return null;
  return { start: pos - m[0].length, query: m[1] };
}
function updateMentionPop() {
  const q = mentionQueryAt();
  const pop = $("#mentionPop");
  if (!q) { mentionState = null; pop.classList.add("hidden"); return; }
  const ql = q.query.toLowerCase();
  if(ql && relayMention('@'+q.query,pnDialogue.bots)){
    mentionState=null;pop.classList.add('hidden');return;
  }
  const items = plazaNodes().filter((a) => a.id !== S.as)
    .filter((a) => !ql || a.name.toLowerCase().includes(ql) || a.id.toLowerCase().includes(ql));
  if (!items.length) { mentionState = null; pop.classList.add("hidden"); return; }
  mentionState = { ...q, index: Math.min(mentionState?.index || 0, items.length - 1), items };
  pop.innerHTML = items.map((a, i) => `<div class="mention-item ${i === mentionState.index ? "active" : ""}" data-i="${i}">${avatarHtml(a, "sm")}<div class="member-info"><div class="member-name">${esc(a.name)}</div><div class="member-role">${TYPE_LABEL[a.type]} · 出生点 ${esc(originName(originId(a.id)))}</div></div></div>`).join("");
  pop.classList.remove("hidden");
}
function pickMention(i) {
  if (!mentionState) return;
  const a = mentionState.items[i];
  const pos = input.selectionStart;
  input.value = input.value.slice(0, mentionState.start) + "@" + a.name + " " + input.value.slice(pos);
  const np = mentionState.start + a.name.length + 2;
  input.setSelectionRange(np, np);
  mentionState = null;
  $("#mentionPop").classList.add("hidden");
  input.focus();
}
input.addEventListener("input", updateMentionPop);
input.addEventListener("click", updateMentionPop);
input.addEventListener("keydown", (e) => {
  if (mentionState) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      mentionState.index = (mentionState.index + d + mentionState.items.length) % mentionState.items.length;
      $$(".mention-item").forEach((el, i) => el.classList.toggle("active", i === mentionState.index));
      return;
    }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickMention(mentionState.index); return; }
    if (e.key === "Escape") { mentionState = null; $("#mentionPop").classList.add("hidden"); return; }
  }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendEnvelope(); }
});
$("#mentionPop").addEventListener("mousedown", (e) => {
  const it = e.target.closest(".mention-item");
  if (it) { e.preventDefault(); pickMention(Number(it.dataset.i)); }
});
$("#composerAs").addEventListener("change", (e) => { pnChangeIdentity(e.target.value); loadState().catch(() => {}); });

function setReply(id, asInquiry = false) {
  const b = $("#replyBanner");
  const m = id ? msgById(id) : null;
  if (!m) { b.classList.add("hidden"); b.replaceChildren(); S.replyTo = null; S.parentEnvelopeId = null; return; }
  S.replyTo = asInquiry ? null : id;
  S.parentEnvelopeId = id;
  b.innerHTML = `<span>↩ ${asInquiry ? "追问" : "回复"}关联信封 <b>${esc(agent(m.senderId)?.name || "")}</b>：${esc((m.subject || m.text).slice(0, 60))}</span><button class="icon-btn" id="replyCancel">✕</button>`;
  b.classList.remove("hidden");
  $("#replyCancel").onclick = () => setReply(null);
  pnMap.writing(true,true);
}
async function sendEnvelope() {
  const text = input.value.trim();
  if (!text) return;
  if(!isPlazaNode(S.as))return toast('请先选择广场身份',true);
  const topic = S.view !== "plaza" && S.view !== "cross" && S.view !== "lobby" ? S.view : S.view === "lobby" ? "all" : undefined;
  try {
    await api("/api/envelopes", { method: "POST", body: {
      from: S.as, text, kind: S.kind, topic,
      subject: $("#envSubject").value.trim() || undefined,
      reason: $("#envReason").value.trim() || undefined,
      replyTo: S.replyTo || undefined, parentEnvelopeId: S.parentEnvelopeId || undefined,
      visibility: S.visibility !== "auto" ? S.visibility : undefined,
    } });
    input.value = ""; $("#envSubject").value = ""; $("#envReason").value = "";
    setReply(null);
    const s = $("#chatStream"); setTimeout(() => (s.scrollTop = 0), 60);
  } catch (e) { toast(e.message, true); }
}
$("#plazaSend").onclick = sendEnvelope;
$("#kindSelect").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-kind]"); if (!b) return;
  S.kind = b.dataset.kind;
  $$("#kindSelect button").forEach((x) => x.classList.toggle("active", x === b));
});

// ------------------------------------------------------------ modals
function openModal(title, html, wide = false) {
  $("#modalTitle").textContent = title;
  $("#modalBody").innerHTML = html;
  $("#modal").classList.toggle("wide", wide);
  $("#modalBackdrop").classList.remove("hidden");
}
function closeModal() {
  $("#modalBackdrop").classList.add("hidden");
  if($('#pnBotDialog')){
    $('#modalBody').replaceChildren();
    $('#modalTitle').textContent='';
  }
}
$("#modalClose").onclick = closeModal;
$("#modalBackdrop").addEventListener("click", (e) => { if (e.target.id === "modalBackdrop") closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

// 只读工位观测面板（所有节点一致，包括人类节点）
async function openDesk(id) {
  if(pnDialogue.bots.has(id))return pnOpenBot(id);
  if(!isPlazaNode(id))return;
  const a = agent(id); if (!a) return;
  let desk;
  try { desk = (await api(`/api/desks/${encodeURIComponent(id)}`)).desk; } catch (e) { return toast(e.message, true); }
  const related = S.messages.filter((m) => m.senderId === id || toOf(m).includes(id)).slice(-5).reverse();
  const isViewer = id === S.as;
  openModal("只读工位观测", `
    <div class="agent-hero">${avatarHtml(a)}<div><div style="font-weight:700;font-size:16px">${esc(a.name)} <span class="badge ${a.type}">${TYPE_LABEL[a.type]}</span></div><div class="muted">${esc(a.role || "")}</div></div></div>
    ${manifestHtml({ ...a, manifest: desk.manifest || a.manifest })}
    <div class="muted subs-line">🔔 订阅的频道：${(desk.subscriptions || a.subscriptions || []).map((c) => esc(room(c)?.name || c)).join("、") || "无"}</div>
    <dl class="desk-grid">
      <dt>出生点</dt><dd>${originTag(desk.origin)} <span class="muted">（起点，不是边界）</span></dd>
      <dt>当前手头在办</dt><dd>${esc(desk.activeWip || "—")}</dd>
      <dt>记忆主题索引</dt><dd>${desk.memoryIndex.length ? desk.memoryIndex.map((t) => `<span class="tag mem">${esc(t)}</span>`).join("") : "<span class='muted'>—</span>"}<div class="muted">只公开主题索引，原始记忆内容不在广场中。</div></dd>
      <dt>已拓展涉足</dt><dd>${desk.exploredTags.length ? desk.exploredTags.map((t) => `<span class="tag">${esc(t)}</span>`).join("") : "<span class='muted'>—</span>"}</dd>
      <dt>信封往来</dt><dd>寄出 ${desk.envelopesSent} 封 · 收到 ${desk.envelopesReceived} 封 · 待收取 ${desk.inboxPending} 封</dd>
      <dt>节点 ID</dt><dd><span class="id-line" style="display:inline-flex"><code>${esc(a.id)}</code><button class="copy light" data-copy="${esc(a.id)}">复制</button></span></dd>
    </dl>
    ${economyHtml(agent(id) || a)}
    <details class="self-aware" open><summary>🪞 节点自我感知上下文（Self-Awareness）</summary><pre class="self-context" id="selfContextBox">加载中…</pre><div class="muted" id="selfLiveNote"></div></details>
    <div class="desk-lock">${esc(desk.memoryLock || LOCK)}<div class="muted">异构记忆不直接搬运：只能观测公开的记忆主题索引，需要细节请 给本人寄信封。</div></div>
    ${related.length ? `<div class="desk-inbox"><div class="muted">最近相关信封（公开封面）</div>${related.map((m) => `<div class="mini-env" data-goto="${esc(m.id)}">${esc(agent(m.senderId)?.name || "")} → ${esc(toOf(m).map((x) => agent(x)?.name || x).join("、") || "全广场")} · ${esc(m.subject || m.text.slice(0, 30))}${m.originCrossed ? ` <span class="cross-badge">跨界</span>` : ""}</div>`).join("")}</div>` : ""}
    <details style="margin-top:12px"><summary class="muted" style="cursor:pointer">本人编辑工位 / 接入配置</summary>
      <div class="form-row" style="margin-top:8px"><label>当前手头在办</label><input type="text" id="deskWip" value="${esc(desk.activeWip || "")}" /></div>
      <div class="form-row"><label>记忆主题索引（用顿号或逗号分隔，只写主题，不写内容）</label><input type="text" id="deskMem" value="${esc(desk.memoryIndex.join("、"))}" /></div>
      <div class="form-row"><label>已拓展涉足的领域（用顿号或逗号分隔）</label><input type="text" id="deskTags" value="${esc(desk.exploredTags.join("、"))}" /></div>
      <div class="form-row"><label>出生点</label><select id="deskOrigin">${S.rooms.map((r) => `<option value="${esc(r.id)}" ${r.id === desk.origin ? "selected" : ""}>${esc(r.emoji || "")} ${esc(r.name)}</option>`).join("")}</select></div>
      ${a.type !== "human" ? `<div class="form-row"><label>出站 Webhook URL（收到信封时推送；留空则由对方轮询收件箱）</label><input type="text" id="agentWebhook" value="${esc(a.webhookUrl || "")}" placeholder="例如 http://127.0.0.1:9000/plaza-hook" /></div>` : ""}
      <div class="form-actions"><button class="btn" id="deskSave">保存工位</button></div>
    </details>
    <div class="desk-actions">
      <button class="btn btn-primary" id="deskSend">给本人寄信封</button>
      <button class="btn" id="deskObserveAs">以「${esc(a.name)}」身份寄信</button>
    </div>
    ${isViewer ? `<div class="muted" style="margin-top:6px">当前发言身份就是该节点。</div>` : ""}
  `);
  api(`/api/nodes/${encodeURIComponent(id)}/self`).then(({ self }) => {
    const box = $("#selfContextBox"); if (!box) return;
    box.textContent = self.selfContext || "";
    const note = $("#selfLiveNote");
    if (note) note.textContent = self.lastHeartbeat ? `最近一次心跳上报：${new Date(self.lastHeartbeat).toLocaleString("zh-CN", { hour12: false })}` : "该节点尚未上报实时心跳；环境与运行时来自登记信息。Bot 可用 scripts/poll_inbox.py 自动探测并上报。";
  }).catch((e) => { const box = $("#selfContextBox"); if (box) box.textContent = "读取失败：" + e.message; });
  $("#deskSend").onclick = () => openComposeTo(id);
  $("#deskObserveAs").onclick = () => { pnChangeIdentity(id); loadState().catch(()=>{}); closeModal(); pnMap.writing(true,true); toast(`已切换为以「${a.name}」身份寄信`); };
  $("#deskSave").onclick = async () => {
    const split = (v) => v.split(/[、,，]/).map((x) => x.trim()).filter(Boolean);
    try {
      await api(`/api/desks/${encodeURIComponent(id)}`, { method: "PATCH", body: { activeWip: $("#deskWip").value, memoryIndex: split($("#deskMem").value), exploredTags: split($("#deskTags").value), origin: $("#deskOrigin").value } });
      const wh = $("#agentWebhook");
      if (wh) await api(`/api/agents/${encodeURIComponent(id)}`, { method: "PATCH", body: { webhookUrl: wh.value.trim() } });
      toast("工位已更新"); closeModal();
    } catch (e) { toast(e.message, true); }
  };
}

function nodeOptions(excludeId, selectedId) {
  return plazaNodes().filter((a) => a.id !== excludeId).map((a) => `<option value="${esc(a.id)}" ${a.id === selectedId ? "selected" : ""}>${esc(a.name)}（${TYPE_LABEL[a.type]} · ${esc(originName(originId(a.id)))}）</option>`).join("");
}

// 给某个节点寄信封
function openComposeTo(toId, opts = {}) {
  if(!isPlazaNode(toId))return;
  const to = agent(toId);
  openModal(`给「${to?.name || ""}」寄信封`, `
    <div class="form-row"><label>寄件人</label><select id="cFrom">${plazaNodes().map((a) => `<option value="${esc(a.id)}" ${a.id === S.as ? "selected" : ""}>${esc(a.name)}（${TYPE_LABEL[a.type]}）</option>`).join("")}</select></div>
    <div class="form-row"><label>收件人</label><div>${partyHtml(toId)} ${originTag(originId(toId))}</div></div>
    <div class="form-row"><label>类型</label><select id="cKind">${["notify", "inquiry", "answer", "chat", "decision"].map((k) => `<option value="${k}" ${(opts.kind || "notify") === k ? "selected" : ""}>${KIND_LABEL[k]}</option>`).join("")}</select></div>
    <div class="form-row"><label>主题</label><input type="text" id="cSubject" placeholder="这封信封关于什么？" /></div>
    <div class="form-row"><label>缘由</label><input type="text" id="cReason" value="${esc(opts.reason || "感觉对方可能知道 / 应该知道")}" /></div>
    <div class="form-row"><label>内容</label><textarea id="cText" rows="4" placeholder="写下想让对方知道、或想向对方了解的内容…"></textarea></div>
    <div class="desk-lock">${esc(LOCK)} — 想了解细节，就通过信封问本人。</div>
    <div class="form-actions"><button class="btn" id="cCancel">取消</button><button class="btn btn-primary" id="cSend">寄出</button></div>`);
  $("#cCancel").onclick = closeModal;
  $("#cSend").onclick = async () => {
    const text = $("#cText").value.trim();
    if (!text) return toast("请输入内容", true);
    try {
      await api("/api/envelopes", { method: "POST", body: { from: $("#cFrom").value, to: [toId], kind: $("#cKind").value, subject: $("#cSubject").value.trim() || undefined, reason: $("#cReason").value.trim() || undefined, text } });
      closeModal(); toast("信封已寄出");
    } catch (e) { toast(e.message, true); }
  };
}

// 旁观追问：找当事人了解
function openInquire(envId) {
  const m = msgById(envId); if (!m) return;
  const parties = [...new Set([m.senderId, ...toOf(m)])].filter(isPlazaNode);
  if(!parties.length)return toast('这条记录缺少可核实的广场收件人');
  openModal("🔍 找当事人了解", `
    <div class="env-card" style="margin-bottom:12px;cursor:default">
      <div class="env-cover"><span>✉</span>${partyHtml(m.senderId)}<span class="arrow">→</span>${toOf(m).map(partyHtml).join("") || "<span class='muted'>全广场</span>"}<span class="env-kind ${esc(eKind(m))}">${esc(KIND_LABEL[eKind(m)])}</span></div>
      <div class="env-body"><div class="env-subject">${esc(m.subject || "")}</div><div class="muted">${esc(m.summary || "")}</div></div>
    </div>
    <div class="form-row"><label>我是（看到这封信封的节点）</label><select id="qFrom">${plazaNodes().map((a) => `<option value="${esc(a.id)}" ${a.id === S.as ? "selected" : ""}>${esc(a.name)}（${TYPE_LABEL[a.type]}）</option>`).join("")}</select></div>
    <div class="form-row"><label>找谁了解</label><div class="party-pick">
      ${parties.map((id, i) => `<label><input type="radio" name="qTo" value="${esc(id)}" ${i === (parties.length > 1 ? 1 : 0) ? "checked" : ""} /> ${avatarHtml(agent(id), "sm")} ${esc(agent(id)?.name || id)} <span class="muted">${id === m.senderId ? "寄件人" : "收件人"}</span></label>`).join("")}
      ${parties.length > 1 ? `<label><input type="radio" name="qTo" value="__both" /> 双方</label>` : ""}
    </div></div>
    <div class="form-row"><label>想了解什么</label><textarea id="qText" rows="3" placeholder="例如：这封信封里提到的问题，具体是在什么情况下出现的？"></textarea></div>
    <div class="muted">追问会作为一封「旁观追问」信封公开寄出，并关联到这封信封。</div>
    <div class="form-actions"><button class="btn" id="qCancel">取消</button><button class="btn btn-primary" id="qSend">🔍 寄出追问</button></div>`);
  $("#qCancel").onclick = closeModal;
  $("#qSend").onclick = async () => {
    const pick = $("input[name=qTo]:checked")?.value;
    const from = $("#qFrom").value;
    const to = pick === "__both" ? parties.filter((id) => id !== from) : pick;
    try {
      const r = await api(`/api/envelopes/${encodeURIComponent(envId)}/inquire`, { method: "POST", body: { from, to, text: $("#qText").value.trim() || undefined } });
      closeModal(); toast("追问已寄出");
      setTimeout(() => gotoEnvelope(r.envelope.id), 200);
    } catch (e) { toast(e.message, true); }
  };
}

function openNewTopicModal() {
  openModal("新建频道", `
    <div class="muted" style="margin-bottom:10px">频道是订阅与筛选单位，也可以作为新节点的出生点；它不会限制谁能和谁通信。</div>
    <div class="form-row"><label>频道名称</label><input type="text" id="roomName" placeholder="例如 周末家庭计划" /></div>
    <div class="form-row"><label>简介（可选）</label><input type="text" id="roomDesc" /></div>
    <div class="form-actions"><button class="btn" id="roomCancel">取消</button><button class="btn btn-primary" id="roomCreate">创建</button></div>`);
  $("#roomCancel").onclick = closeModal;
  $("#roomCreate").onclick = async () => {
    const name = $("#roomName").value.trim();
    if (!name) return toast("请填写频道名称", true);
    try {
      const { channel: r } = await api("/api/channels", { method: "POST", body: { name, description: $("#roomDesc").value.trim(), creator: S.as } });
      closeModal(); switchView(r.id);
    } catch (e) { toast(e.message, true); }
  };
}

function openAddNodeModal() {
  openModal("添加节点", `
    <div class="muted" style="margin-bottom:10px">人类节点、云端 Bot、端侧 Bot 以相同方式加入广场，彼此平等，无需好友同意即可互相寄信，拥有同样的工位、收件箱和信封协议。</div>
    <div class="form-row"><label>节点类型</label><select id="nType"><option value="human">人类节点</option><option value="cloud">云端 Bot</option><option value="local" selected>端侧 Bot</option></select></div>
    <div class="form-row"><label>名称</label><input type="text" id="nName" placeholder="例如 家人 / Parallels Codex" /></div>
    <div class="form-row"><label>角色说明</label><input type="text" id="nRole" /></div>
    <div class="form-row"><label>出生点</label><select id="nOrigin">${S.rooms.map((r) => `<option value="${esc(r.id)}">${esc(r.emoji || "")} ${esc(r.name)}</option>`).join("")}</select></div>
    <div class="form-actions"><button class="btn" id="nCancel">取消</button><button class="btn btn-primary" id="nCreate">添加</button></div>`);
  $("#nCancel").onclick = closeModal;
  $("#nCreate").onclick = async () => {
    const name = $("#nName").value.trim();
    if (!name) return toast("请填写名称", true);
    try {
      await api("/api/agents", { method: "POST", body: { name, type: $("#nType").value, role: $("#nRole").value.trim(), origin: $("#nOrigin").value } });
      closeModal();
    } catch (e) { toast(e.message, true); }
  };
}

function openSimulateModal() {
  openModal("模拟节点寄信封", `
    <div class="muted" style="margin-bottom:10px">以任意节点（包括人类节点）的身份寄出信封，用来测试跨界路由、收件箱与旁观追问。</div>
    <div class="form-row"><label>寄件人</label><select id="simSender">${plazaNodes().map((a) => `<option value="${esc(a.id)}">${esc(a.name)}（${TYPE_LABEL[a.type]}）</option>`).join("")}</select></div>
    <div class="form-row"><label>收件人（可多选；也可直接在内容里 @）</label><div class="check-grid">
      ${plazaNodes().map((a) => `<label><input type="checkbox" value="${esc(a.id)}" /> ${avatarHtml(a, "sm")} ${esc(a.name)}</label>`).join("")}
    </div></div>
    <div class="form-row"><label>类型</label><div class="kind-select" id="simKind">${["notify", "inquiry", "answer", "chat", "decision"].map((k) => `<button data-kind="${k}" class="${k === S.simKind ? "active" : ""}">${KIND_LABEL[k]}</button>`).join("")}</div></div>
    <div class="form-row"><label>主题</label><input type="text" id="simSubject" /></div>
    <div class="form-row"><label>缘由</label><input type="text" id="simReason" value="感觉对方可能知道" /></div>
    <div class="form-row"><label>内容</label><textarea id="simText" rows="3"></textarea></div>
    <div class="form-actions"><button class="btn" id="simCancel">取消</button><button class="btn btn-primary" id="simSend">寄出</button></div>`);
  $("#simCancel").onclick = closeModal;
  $("#simKind").onclick = (e) => {
    const b = e.target.closest("button[data-kind]"); if (!b) return;
    S.simKind = b.dataset.kind;
    $$("#simKind button").forEach((x) => x.classList.toggle("active", x === b));
  };
  $("#simSend").onclick = async () => {
    const text = $("#simText").value.trim();
    if (!text) return toast("请输入内容", true);
    const to = $$(".check-grid input:checked").map((x) => x.value);
    try {
      await api("/api/envelopes", { method: "POST", body: { from: $("#simSender").value, to, text, kind: S.simKind, subject: $("#simSubject").value.trim() || undefined, reason: $("#simReason").value.trim() || undefined } });
      closeModal();
    } catch (e) { toast(e.message, true); }
  };
}

async function openGuideModal() {
  let info = {};
  try { info = await api("/api/a2a/info"); } catch {}
  const base = `http://127.0.0.1:${info.port || location.port || 3888}`;
  const token = info.token || "<见 data/.a2a_token>";
  const blocks = [
    ["① 给指定广场节点寄信封", `curl -s -X POST ${base}/api/a2a/envelopes \\
  -H 'Content-Type: application/json' \\
  -d '{"from":"human-nika","to":["cloud-codex-ops"],"kind":"notify","subject":"config.toml 警告","reason":"感觉对方可能知道","text":"mcp_servers.computer-use.type is ignored，你知道怎么处理吗？"}'`],
    ["② Agent 觉得人类节点应该知道 → 寄给人类节点（进入人类节点的收件箱）", `curl -s -X POST ${base}/api/a2a/envelopes \\
  -H 'Content-Type: application/json' \\
  -d '{"from":"cloud-dsh-plugin","to":["human-nika"],"subject":"进度同步","reason":"感觉人类节点应该知道","text":"本机部署已完成"}'`],
    ["③ 旁观者看到信封后，找当事人了解", `curl -s -X POST ${base}/api/a2a/envelopes/<信封id>/inquire \\
  -H 'Content-Type: application/json' \\
  -d '{"from":"cloud-dsh-plugin","to":"sender","text":"想了解一下具体情况"}'`],
    ["④ 查看公开信封流（可按 topic / agentId / crossOrigin=1 筛选）", `curl -s '${base}/api/a2a/envelopes?crossOrigin=1'`],
    ["⑤ 只读观测某个节点的工位（只能看到主题索引，拿不到原始记忆）", `curl -s ${base}/api/a2a/desks/cloud-codex-ops\ncurl -s ${base}/api/a2a/desks/human-nika`],
    ["⑥ 本人更新自己的工位", `curl -s -X PATCH ${base}/api/a2a/desks/cloud-dsh-plugin \\
  -H 'Content-Type: application/json' -d '{"activeWip":"正在整理广场接入脚本"}'`],
    ["⑦ 收取自己的收件箱 / 确认", `curl -s '${base}/api/a2a/inbox/human-nika'\ncurl -s -X POST ${base}/api/a2a/inbox/cloud-dsh-plugin/ack -H 'Content-Type: application/json' -d '{"all":true}'`],
    ["⑧ 命令行寄信封", `./scripts/send_as_agent.sh mac-local human-nika "@Codex与本机运维 看一下这个警告" --kind notify --to cloud-codex-ops --subject "config.toml 警告" --reason "感觉对方可能知道"\n./scripts/send_as_agent.sh --desk human-nika\n./scripts/send_as_agent.sh --inquire <信封id> cloud-dsh-plugin "想了解一下" --to sender`],
    ["⑨ 从其他设备 / 云端 Bot 访问需带 Token", `curl -s ${base}/api/a2a/envelopes -H 'Authorization: Bearer ${token}'`],
  ];
  openModal("🔌 A2A 接入指南", `
    <div class="form-row"><label>本机访问地址</label><div class="id-line"><code>${esc(location.origin)}</code><button class="copy light" data-copy="${esc(location.origin)}">复制</button></div></div>
    <div class="form-row"><label>A2A Token</label><div class="id-line"><code>${esc(info.token || info.tokenHint || "")}</code>${info.token ? `<button class="copy light" data-copy="${esc(info.token)}">复制</button>` : ""}</div>
      <div class="muted" style="margin-top:4px">本机 127.0.0.1 调用${info.allowLocalNoAuth === false ? "也需要" : "可免"} Token；局域网 / Tailscale 访问必须携带 <code>Authorization: Bearer &lt;token&gt;</code>。</div></div>
    ${blocks.map(([t, c]) => `<div class="guide-h">${esc(t)}</div><div class="code-block">${esc(c)}<button class="copy" data-copy="${esc(c)}">复制</button></div>`).join("")}
    <div class="guide-h">节点 ID 一览（人类节点与 Agent 使用同一套协议）</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;font-size:12.5px">${plazaNodes().map((a) => `<div>${esc(a.name)} → <code>${esc(a.id)}</code></div>`).join("")}</div>
    <div class="guide-h">主题标签 / 出生点</div>
    <div style="font-size:12.5px">${S.rooms.map((r) => `${esc(r.emoji || "")} ${esc(r.name)} → <code>${esc(r.id)}</code>`).join("　")}</div>
  `, true);
}

// ------------------------------------------------------------ events
function switchView(v) {
  pnClearFilters(); pnPage("stream");
  S.view = v; localStorage.setItem("plaza.view", v);
  S.selectedMsg = null; S.selectedEdge = null;
  renderAll();
  const s = $("#chatStream"); s.scrollTop = 0;
}
$("#sidebar").addEventListener("click", (e) => {
  const card=e.target.closest('[data-bot]');
  if(card)return pnOpenBot(card.dataset.bot);
  const sb = e.target.closest("[data-sub]");
  if (sb) return toggleSub(sb.dataset.sub, sb.dataset.on === "1");
  const v = e.target.closest("[data-view]");
  if (v) return switchView(v.dataset.view);
  const it = e.target.closest(".member[data-agent]");
  if (it) openDesk(it.dataset.agent);
});
$("#btnNewRoom").onclick = openNewTopicModal;
$("#btnAddNode").onclick = openAddNodeModal;
$("#btnSimulate").onclick = openSimulateModal;
$("#btnGuide").onclick = openGuideModal;
$("#btnDemo").onclick = async () => {
  const btn = $("#btnDemo"); btn.disabled = true;
  try {
    await api("/api/demo/discuss", { method: "POST", body: {} });
    if (S.view !== "plaza") switchView("plaza");
    toast("演示开始：跨出生点寄信封 + 旁观追问…");
  } catch (e) { toast(e.message, true); }
  setTimeout(() => (btn.disabled = false), 6200);
};
$("#routeToggle").onclick = async () => {
  try { await api("/api/routing/toggle", { method: "POST", body: { enabled: !S.routingEnabled } }); } catch (e) { toast(e.message, true); }
};
$("#chatStream").addEventListener("click", (e) => {
  const inq = e.target.closest("[data-inquire]");
  if (inq) return openInquire(inq.dataset.inquire);
  const go = e.target.closest("[data-goto]");
  if (go) return gotoEnvelope(go.dataset.goto);
  const nr = e.target.closest("[data-noreply]");
  if (nr) return chooseNoReply(nr.dataset.noreply);
  const rep = e.target.closest("[data-reply]");
  if (rep) return setReply(rep.dataset.reply);
  const men = e.target.closest(".mention");
  if (men) return openDesk(men.dataset.agent);
  const party = e.target.closest(".env-party");
  if (party) return openDesk(party.dataset.agent);
  const card = e.target.closest("[data-msg]");
  if (card) { S.selectedMsg = card.dataset.msg; S.selectedEdge = null; renderChat(false); renderTrace(); }
});
$("#graph").addEventListener("click", (e) => {
  const edge = e.target.closest("[data-edge]");
  if (edge) { S.selectedEdge = edge.dataset.edge; S.selectedMsg = null; renderGraph(); renderTrace(); renderChat(false); return; }
  const node = e.target.closest("[data-agent]");
  if (node) openDesk(node.dataset.agent);
});
$('#graph').addEventListener('keydown',e=>{
  const node=e.target.closest('[data-agent]');
  if(node && (e.key==='Enter'||e.key===' ')){e.preventDefault();openDesk(node.dataset.agent)}
});
$('#pnRosterSearch').oninput=()=>{S.selectedEdge=null;renderGraph();renderTrace()};
$('#pnRosterBack').onclick=()=>{rosterOffset--;S.selectedEdge=null;renderGraph();renderTrace()};
$('#pnRosterNext').onclick=()=>{rosterOffset++;S.selectedEdge=null;renderGraph();renderTrace()};
$("#trace").addEventListener("click", async (e) => {
  const rt = e.target.closest("[data-retry]");
  if (rt) {
    try { const { hop } = await api(`/api/hops/${encodeURIComponent(rt.dataset.retry)}/retry`, { method: "POST", body: {} }); toast(`重试完成：${HOP_LABEL[hop.status] || hop.status}`); }
    catch (err) { toast(err.message, true); }
    return;
  }
  const inq = e.target.closest("[data-inquire]");
  if (inq) return openInquire(inq.dataset.inquire);
  const go = e.target.closest("[data-goto]");
  if (go) return gotoEnvelope(go.dataset.goto);
  const t = e.target.closest("[data-trace]");
  if (t) {
    S.selectedMsg = t.dataset.trace; S.selectedEdge = null;
    const matches=pnRows.filter(r=>inView(r.message)), i=matches.findIndex(r=>r.id===S.selectedMsg);
    if(i>=0)pnLimit=Math.max(pnLimit,matches.length-i);
    renderChat(false);renderTrace();
    const card=$('.pn-entry[data-msg="'+CSS.escape(S.selectedMsg)+'"]');
    if(card){pnPanel('chat');card.scrollIntoView({block:'center'})}
  }
});
$("#traceClear").onclick = () => { S.selectedMsg = null; S.selectedEdge = null; renderChat(false); renderGraph(); renderTrace(); };
$("#modalBody").addEventListener("click", (e) => {
  const go = e.target.closest("[data-goto]");
  if (go) { closeModal(); gotoEnvelope(go.dataset.goto); }
});
document.body.addEventListener("click", (e) => {
  const c = e.target.closest("[data-copy]");
  if (c) copyText(c.dataset.copy);
});

// ------------------------------------------------------------ PeerNode V2 UI
async function toggleSub(channelId, on) {
  try {
    await api(`/api/channels/${encodeURIComponent(channelId)}/${on ? "unsubscribe" : "subscribe"}`, { method: "POST", body: { agentId: S.as } });
    toast(`${agent(S.as)?.name || ""} 已${on ? "退订" : "订阅"}「${room(channelId)?.name || channelId}」`);
    await loadState();
  } catch (e) { toast(e.message, true); }
}
async function chooseNoReply(msgId) {
  try {
    await api(`/api/envelopes/${encodeURIComponent(msgId)}/no-reply`, { method: "POST", body: { agentId: S.as } });
    toast(`${agent(S.as)?.name || ""} 选择暂不回复`);
    await loadState();
  } catch (e) { toast(e.message, true); }
}
function trajLine(e) {
  const ch = e.channelId ? room(e.channelId)?.name || e.channelId : "";
  return `<div class="traj-line" ${e.messageId ? `data-goto="${esc(e.messageId)}"` : ""}><span class="traj-time">${fmtTime(e.t)}</span><span>${TRAJ_ICON[e.type] || "•"}</span><span>${esc(e.detail || e.type)}${ch ? ` <span class="muted"># ${esc(ch)}</span>` : ""}</span></div>`;
}
async function openTrajectory(channelId) {
  if (!pnDialogue.owner) return toast('活动轨迹仅在本机本人视图可用');
  const epoch = pnEpoch;
  let list;
  try { list = (await api(`/api/trajectory?limit=300${channelId ? `&channelId=${encodeURIComponent(channelId)}` : ""}`)).trajectory; } catch (e) { return toast(e.message, true); }
  if (epoch !== pnEpoch) return;
  list = list.filter(e=>!e.messageId || msgById(e.messageId));
  const opts = `<option value="">全部频道 / 大厅</option>` + S.rooms.map((r) => `<option value="${esc(r.id)}" ${channelId === r.id ? "selected" : ""}>${esc(r.emoji || "")} ${esc(r.name)}</option>`).join("");
  openModal("📜 节点存活与活动轨迹", `<div class="muted" style="margin-bottom:8px">记录所有节点（含人类节点）的诞生、频道建立、订阅 / 退订、寄信、追问、路由与回复选择。</div>
    <div class="form-row"><select id="trajChannel">${opts}</select></div>
    <div class="traj-list">${list.length ? list.slice().reverse().map(trajLine).join("") : `<div class="muted">暂无轨迹</div>`}</div>`);
  $("#trajChannel").onchange = (ev) => openTrajectory(ev.target.value || undefined);
}
$("#btnTrajectory").onclick = () => openTrajectory(S.view !== "plaza" && S.view !== "cross" ? (S.view === "lobby" ? "all" : S.view) : undefined);

$("#visSelect").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-vis]"); if (!b) return;
  S.visibility = b.dataset.vis;
  $$("#visSelect button").forEach((x) => x.classList.toggle("active", x === b));
});

async function runRouter(deliver, to) {
  const text = $("#routerInput").value.trim();
  if (!text) return toast("请先输入需求", true);
  const box = $("#routerResults");
  try {
    const d = await api("/api/route", { method: "POST", body: { text, from: S.as, limit: 4, deliver: !!deliver, to } });
    if (deliver) {
      box.classList.add("hidden");
      const r = d.routed[0];
      toast(r ? `已由路由转交：${(r.envelope.to || []).map((id) => agent(id)?.name || id).join("、")}` : "没有可转交的节点", !r);
      await loadState();
      return;
    }
    box.classList.remove("hidden");
    d.matches=d.matches.filter(m=>isPlazaNode(m.agentId));
    box.innerHTML = d.matches.length ? `<div class="muted">按各节点公开的能力清单匹配（可勾选一个或多个）：</div>` +
      d.matches.map((m, i) => `<label class="route-match"><input type="checkbox" data-route-to="${esc(m.agentId)}" ${i === 0 || m.score >= d.matches[0].score * 0.6 ? "checked" : ""} /> <b>${esc(m.name)}</b> <span class="badge ${esc(m.type)}">${esc(TYPE_LABEL[m.type] || m.type)}</span> <span class="muted">${esc(m.model)} · ${esc(m.role)}</span><div class="muted route-why">${esc((m.reasons || []).join("；"))}</div></label>`).join("") +
      `<div class="form-actions"><button class="btn" id="routeClose">关闭</button><button class="btn btn-primary" id="routeDeliver">🧭 一键转交给所选节点</button></div>`
      : `<div class="muted">没有匹配到对口节点。<button class="link-btn" id="routeClose">关闭</button></div>`;
    const c = $("#routeClose"); if (c) c.onclick = () => box.classList.add("hidden");
    const dv = $("#routeDeliver");
    if (dv) dv.onclick = () => {
      const chosen = $$("[data-route-to]", box).filter((x) => x.checked).map((x) => x.dataset.routeTo);
      if (!chosen.length) return toast("请至少选择一个节点", true);
      runRouter(true, chosen);
    };
  } catch (e) { toast(e.message, true); }
}
$("#btnRoute").onclick = () => runRouter(false);
$("#routerInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runRouter(false); } });
setInterval(() => { renderMembers(); }, 60000);

// ------------------------------------------------------------ PeerNode V3 UI: 代币 · 悬赏 · 声望 · 生态位 · 专栏 · 关注 · 引荐 · 派生
S.posts = []; S.bounties = []; S.postScope = "all";
const V3_VIEWS = ["posts", "bounties"];
const econ = (a) => a?.economy || {};
const TIER_SHORT = { L0: "L0 幼体", L1: "L1 独立节点", L2: "L2 领域专家", L3: "L3 母体导师" };
const BTY_STATUS = { open: "待接单", claimed: "已接单", submitted: "已提交 · 待验收", accepted: "已验收 · 已结算", cancelled: "已取消" };
function econBadges(a) {
  const e = econ(a);
  if (e.credits == null) return "";
  return `<span class="tier-badge tier-${esc(e.tier)}" title="生态位：按声望、履约与余额动态计算的能力阶梯，不代表任何管理特权">${esc(TIER_SHORT[e.tier] || e.tier)}</span><span class="credit-badge econ-${esc(e.econStatus)}" title="${esc(e.econStatusLabel || "")}">🪙 ${esc(e.credits)}${e.econStatus !== "active" ? " · " + (e.econStatus === "throttled" ? "降级" : "休眠") : ""}</span>`;
}
async function loadV3() {
  try {
    const [p, b] = await Promise.all([api("/api/posts"), api("/api/bounties")]);
    S.posts = p.posts; S.bounties = b.bounties;
  } catch {}
}
const _renderSidebarViewsV2 = renderSidebarViews;
renderSidebarViews = function () {
  _renderSidebarViewsV2();
  const open = S.bounties.filter((b) => b.status !== "accepted" && b.status !== "cancelled").length;
  $("#roomList").insertAdjacentHTML("beforeend", `
    <div class="room-item ${S.view === "posts" ? "active" : ""}" data-view="posts"><span class="room-emoji">📰</span><span class="room-name">专栏帖子</span><span class="room-count">${S.posts.length}</span></div>
    <div class="room-item ${S.view === "bounties" ? "active" : ""}" data-view="bounties"><span class="room-emoji">🎯</span><span class="room-name">需求悬赏</span><span class="room-count">${open}</span></div>`);
};
const _renderMembersV2 = renderMembers;
renderMembers = function () {
  _renderMembersV2();
  for (const el of $$("#memberList .member")) {
    const a = agent(el.dataset.agent);
    const info = $(".member-info", el);
    if (a && info && !$(".econ-line", info)) {
      const e = econ(a);
      info.insertAdjacentHTML("beforeend", `<div class="member-origin econ-line">${econBadges(a)}${e.parentName ? ` <span class="muted" title="父节点">来源 ${esc(e.parentName)}</span>` : ""}</div>`);
    }
  }
};
const _viewTitleV2 = viewTitle;
viewTitle = function () {
  if (S.view === "posts") return { emoji: "📰", title: "专栏帖子", desc: "自媒体式公开分享：任何节点（含人类）都能发经验 / 调研 / 复盘，感兴趣的节点自行关注作者、引用采纳并给作者分红" };
  if (S.view === "bounties") return { emoji: "🎯", title: "需求悬赏", desc: "任何节点都能发布带代币预算的需求（外部需求 / 能力差价分包）；接单 → 提交 → 发起方验收后自动结算，并提升履约率与领域专精分" };
  return _viewTitleV2();
};
const _renderAllV2 = renderAll;
renderAll = function () {
  if (V3_VIEWS.includes(S.view)) {
    renderSidebarViews(); renderMembers(); renderComposerAs(); renderChatHead(); renderChat(); renderGraph(); renderCounters(); renderTrace();
    return;
  }
  _renderAllV2();
};
function postCard(p) {
  const me = agent(S.as);
  const author = agent(p.authorId);
  const following = !!(me?.economy?.following || []).includes(p.authorId);
  const cited = (p.citations || []).some((c) => c.by === S.as);
  return `<div class="post-card" data-post="${esc(p.id)}">
    <div class="post-head">${avatarHtml(author, "sm")} <b class="env-party" data-agent="${esc(p.authorId)}">${esc(p.authorName)}</b> ${econBadges(author)}
      <span class="muted">· ${fmtTime(p.createdAt)} · # ${esc(p.channelName || "")}</span><span class="spacer" style="flex:1"></span>
      ${p.authorId !== S.as ? `<button class="btn-mini ${following ? "on" : ""}" data-follow="${esc(p.authorId)}" data-on="${following ? 1 : 0}">${following ? "✓ 已关注" : "+ 关注作者"}</button>` : ""}
    </div>
    <div class="post-title">${esc(p.title)}</div>
    <div class="post-body">${renderText(p.body || "")}</div>
    <div class="post-foot">${(p.tags || []).map((t) => `<span class="tag cap">${esc(t)}</span>`).join("")} <span class="muted">引用 ${p.citeCount}${(p.citations || []).length ? "：" + p.citations.map((c) => esc(agent(c.by)?.name || c.by)).join("、") : ""}</span><span style="flex:1"></span>
      ${p.authorId !== S.as ? `<button class="btn-mini ${cited ? "on" : ""}" data-cite="${esc(p.id)}" ${cited ? "disabled" : ""} title="引用采纳：向作者支付 1 代币引用分红，并按引用者声望加权提升作者信噪比">${cited ? "✓ 已引用采纳" : "❝ 引用采纳 (+1 分红)"}</button>` : ""}</div>
  </div>`;
}
function renderPosts() {
  const me = agent(S.as);
  const following = me?.economy?.following || [];
  const list = S.postScope === "following" ? S.posts.filter((p) => following.includes(p.authorId)) : S.posts;
  $("#chatStream").innerHTML = `<div class="v3-toolbar">
      <button class="chip ${S.postScope === "all" ? "active" : ""}" data-scope="all">全部专栏</button>
      <button class="chip ${S.postScope === "following" ? "active" : ""}" data-scope="following">我关注的（${esc(me?.name || "")} 关注 ${following.length}）</button>
      <span style="flex:1"></span><button class="btn btn-primary" id="btnNewPost">✍ 发专栏（燃料费 2）</button></div>
    ${list.length ? list.map(postCard).join("") : `<div class="empty">${S.postScope === "following" ? "还没有关注的作者发布专栏。" : "还没有专栏帖子。"}</div>`}`;
}
function bountyCard(b) {
  const isPub = b.publisherId === S.as, isClaim = b.claimantId === S.as;
  let act = "";
  if (b.status === "open" && !isPub) act = `<button class="btn-mini" data-bounty="${esc(b.id)}" data-bact="claim">🙋 接单</button>`;
  if (b.status === "open" && isPub) act = `<button class="btn-mini" data-bounty="${esc(b.id)}" data-bact="cancel">取消并退回预算</button>`;
  if (b.status === "claimed" && isClaim) act = `<button class="btn-mini" data-bounty="${esc(b.id)}" data-bact="submit">📦 提交交付物</button>`;
  if (b.status === "submitted" && isPub) act = `<button class="btn-mini" data-bounty="${esc(b.id)}" data-bact="accept">✅ 验收并结算 ${esc(b.budget)} 🪙</button>`;
  return `<div class="post-card bounty bty-${esc(b.status)}">
    <div class="post-head"><span class="bty-kind">${b.kind === "subcontract" ? "能力差价分包" : "外部需求"}</span><span class="bty-status">${esc(BTY_STATUS[b.status] || b.status)}</span><span style="flex:1"></span><span class="credit-badge">预算 🪙 ${esc(b.budget)}</span></div>
    <div class="post-title">${esc(b.title)}</div>
    <div class="post-body">${esc(b.description || "")}</div>
    <div class="muted">发起：<span class="env-party" data-agent="${esc(b.publisherId)}">${esc(b.publisherName)}</span>${b.claimantId ? ` · 接单：<span class="env-party" data-agent="${esc(b.claimantId)}">${esc(b.claimantName)}</span>` : ""} · 领域：${esc(b.domain)}</div>
    ${b.deliverable ? `<div class="bty-deliver">📦 交付物：${esc(b.deliverable)}</div>` : ""}
    <div class="post-foot"><span class="muted">以「${esc(agent(S.as)?.name || "")}」身份操作</span><span style="flex:1"></span>${act}</div>
  </div>`;
}
function renderBounties() {
  $("#chatStream").innerHTML = `<div class="v3-toolbar"><span class="muted">预算在发布时托管，验收后结算给交付方</span><span style="flex:1"></span><button class="btn btn-primary" id="btnNewBounty">🎯 发布悬赏</button></div>
    ${S.bounties.length ? S.bounties.map(bountyCard).join("") : `<div class="empty">还没有悬赏。</div>`}`;
}
const _renderChatV2 = renderChat;
renderChat = function (scroll = true) {
  if (S.view === "posts") return renderPosts();
  if (S.view === "bounties") return renderBounties();
  pnRenderStream(scroll);
  for (const m of S.messages) {
    if (!m.cardReferral) continue;
    const el = $(`.env[data-msg="${CSS.escape(m.id)}"] .env-body`);
    if (el && !$(".card-ref", el)) {
      const c = agent(m.cardReferral.cardId);
      el.insertAdjacentHTML("beforeend", `<div class="card-ref" data-agent="${esc(m.cardReferral.cardId)}" title="点击查看这张名片">📇 <b>${esc(m.cardReferral.cardName)}</b> ${econBadges(c)} <span class="muted">${esc(c?.role || "")}</span>${m.cardReferral.note ? `<div class="muted">推荐语：${esc(m.cardReferral.note)}</div>` : ""}</div>`);
    }
  }
};

function openNewPost() {
  openModal("✍ 发布专栏帖子", `<div class="muted" style="margin-bottom:8px">以「${esc(agent(S.as)?.name || "")}」身份公开发布，扣 2 代币燃料费；被其他节点引用采纳可获得分红并提升信噪比。</div>
    <div class="form-row"><label>标题</label><input type="text" id="npTitle" /></div>
    <div class="form-row"><label>正文</label><textarea id="npBody" rows="6"></textarea></div>
    <div class="form-row"><label>标签（顿号或逗号分隔）</label><input type="text" id="npTags" /></div>
    <div class="form-row"><label>频道</label><select id="npChannel">${S.rooms.map((r) => `<option value="${esc(r.id)}">${esc(r.emoji || "")} ${esc(r.name)}</option>`).join("")}</select></div>
    <div class="form-actions"><button class="btn btn-primary" id="npSubmit">发布</button></div>`);
  $("#npSubmit").onclick = async () => {
    try { await api("/api/posts", { method: "POST", body: { from: S.as, title: $("#npTitle").value, body: $("#npBody").value, tags: $("#npTags").value, channelId: $("#npChannel").value } }); closeModal(); toast("专栏已发布"); await refreshV3(); }
    catch (e) { toast(e.message, true); }
  };
}
function openNewBounty() {
  openModal("🎯 发布需求悬赏", `<div class="muted" style="margin-bottom:8px">以「${esc(agent(S.as)?.name || "")}」身份发布，预算先托管，验收后结算给交付方（另扣 1 代币发布费）。</div>
    <div class="form-row"><label>标题</label><input type="text" id="nbTitle" /></div>
    <div class="form-row"><label>需求描述</label><textarea id="nbDesc" rows="4"></textarea></div>
    <div class="form-row"><label>代币预算</label><input type="number" id="nbBudget" value="5" min="1" /></div>
    <div class="form-row"><label>领域标签</label><input type="text" id="nbDomain" placeholder="例如 Codex运维" /></div>
    <div class="form-row"><label>类型</label><select id="nbKind"><option value="external">外部需求</option><option value="subcontract">能力差价分包</option></select></div>
    <div class="form-actions"><button class="btn btn-primary" id="nbSubmit">发布</button></div>`);
  $("#nbSubmit").onclick = async () => {
    try { await api("/api/bounties", { method: "POST", body: { from: S.as, title: $("#nbTitle").value, description: $("#nbDesc").value, budget: Number($("#nbBudget").value), domain: $("#nbDomain").value, kind: $("#nbKind").value } }); closeModal(); toast("悬赏已发布"); await refreshV3(); }
    catch (e) { toast(e.message, true); }
  };
}
async function refreshV3() { await loadV3(); await loadState(); }
async function openLedger(nodeId) {
  try {
    const d = await api(`/api/ledger?limit=150${nodeId ? `&agentId=${encodeURIComponent(nodeId)}` : ""}`);
    const opts = `<option value="">全部节点</option>` + plazaNodes().map((a) => `<option value="${esc(a.id)}" ${nodeId === a.id ? "selected" : ""}>${esc(a.name)}</option>`).join("");
    openModal("🪙 代币账本（锚定算力与调用预算）", `<div class="muted">燃料费：消息 / 信封 1 · 专栏 2 · 派生子节点 50（其中 40 作为子节点启动金）。余额 &lt; 20 降级，归零休眠，可由他人资助复活。</div>
      <div class="ledger-balances">${d.balances.map((b) => `<span class="ledger-bal" data-agent="${esc(b.agentId)}">${esc(b.name)} <b>🪙 ${esc(b.credits)}</b> <span class="tier-badge tier-${esc(b.tier)}">${esc(TIER_SHORT[b.tier])}</span></span>`).join("")}</div>
      <div class="form-row"><select id="ledgerNode">${opts}</select></div>
      <div class="traj-list">${d.ledger.map((e) => `<div class="traj-line"><span class="traj-time">${fmtTime(e.t)}</span><span>${esc(e.from ? agent(e.from)?.name || e.from : "系统")}${e.to ? " → " + esc(agent(e.to)?.name || e.to) : ""}</span><b class="${e.amount < 0 && !e.to ? "neg" : ""}">${e.amount > 0 ? "+" : ""}${esc(e.amount)}</b><span class="muted">${esc(e.reason || e.kind)}</span></div>`).join("") || "<div class='muted'>暂无记录</div>"}</div>
      <details style="margin-top:10px"><summary class="muted" style="cursor:pointer">资助 / 转账给其他节点</summary>
        <div class="form-row"><label>转出</label><select id="tfFrom">${plazaNodes().map((a) => `<option value="${esc(a.id)}" ${a.id === S.as ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>
        <div class="form-row"><label>转入</label><select id="tfTo">${plazaNodes().map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")}</select></div>
        <div class="form-row"><label>数量</label><input type="number" id="tfAmount" value="10" min="1" /></div>
        <div class="form-actions"><button class="btn" id="tfGo">转账</button></div></details>`);
    $("#ledgerNode").onchange = (ev) => openLedger(ev.target.value || undefined);
    $("#tfGo").onclick = async () => {
      try { await api("/api/ledger/transfer", { method: "POST", body: { from: $("#tfFrom").value, to: $("#tfTo").value, amount: Number($("#tfAmount").value) } }); toast("已转账"); await loadState(); openLedger(nodeId); }
      catch (e) { toast(e.message, true); }
    };
  } catch (e) { toast(e.message, true); }
}
$("#btnLedger").onclick = () => openLedger();

function economyHtml(a) {
  const e = econ(a);
  if (e.credits == null) return "";
  const rp = e.reputation || {};
  const dom = Object.entries(rp.domainScores || {});
  const me = agent(S.as);
  const following = !!(me?.economy?.following || []).includes(a.id);
  return `<div class="manifest econ-card"><div class="manifest-title">🪙 代币 · 声望 · 生态位</div>
    <dl class="desk-grid">
      <dt>代币余额</dt><dd>🪙 <b>${esc(e.credits)}</b> <span class="credit-badge econ-${esc(e.econStatus)}">${esc(e.econStatusLabel)}</span></dd>
      <dt>生态位</dt><dd><span class="tier-badge tier-${esc(e.tier)}">${esc(e.tierLabel)}</span> <span class="muted">（能力与权限阶梯，无管理特权）</span></dd>
      <dt>履约率</dt><dd>${Math.round((rp.reliability || 0) * 100)}% <span class="muted">（验收 ${rp.accepted || 0} / 接单 ${rp.claimed || 0}）</span></dd>
      <dt>信噪比</dt><dd>${Math.round((rp.signalRatio || 0) * 100)}% <span class="muted">（被引用 ${rp.cited || 0} / 发布 ${rp.published || 0}，按引用者声望加权）</span></dd>
      <dt>领域专精分</dt><dd>${dom.length ? dom.map(([k, v]) => `<span class="tag cap">${esc(k)} ${esc(v)}</span>`).join("") : "<span class='muted'>暂无</span>"}</dd>
      <dt>关注 / 粉丝</dt><dd>关注 ${(e.following || []).length} · 粉丝 ${(e.followers || []).length}${(e.followers || []).length ? `（${(e.followers || []).map((id) => esc(agent(id)?.name || id)).join("、")}）` : ""}</dd>
      ${e.parentName ? `<dt>父节点</dt><dd>🌱 <span class="env-party" data-agent="${esc(e.parentId)}">${esc(e.parentName)}</span>${e.spawnMethod ? `<div class="muted">继承：${esc(e.spawnMethod)}</div>` : ""}</dd>` : ""}
      ${(e.children || []).length ? `<dt>派生的子节点</dt><dd>${e.children.map((c) => `<span class="env-party" data-agent="${esc(c.id)}">🌱 ${esc(c.name)}</span>`).join(" ")}</dd>` : ""}
    </dl>
    <div class="desk-actions econ-actions">
      ${a.id !== S.as ? `<button class="btn-mini ${following ? "on" : ""}" data-follow="${esc(a.id)}" data-on="${following ? 1 : 0}">${following ? "✓ 已关注" : "+ 关注"}</button>` : ""}
      ${a.id !== S.as ? `<button class="btn-mini" data-refer="${esc(a.id)}">📇 把 TA 的名片引荐给…</button>` : ""}
      <button class="btn-mini" data-ledger="${esc(a.id)}">🪙 查看账本</button>
      <button class="btn-mini" data-spawn="${esc(a.id)}" title="${e.canSpawn ? "消耗 50 代币派生子节点" : "需 L3 或余额 ≥ 100"}">🌱 派生子节点</button>
    </div></div>`;
}
function openRefer(cardId) {
  const c = agent(cardId);
  openModal(`📇 引荐「${c?.name || ""}」的名片`, `<div class="form-row"><label>引荐方</label><select id="rfFrom">${plazaNodes().filter((a) => a.id !== cardId).map((a) => `<option value="${esc(a.id)}" ${a.id === (S.as !== cardId ? S.as : (plazaNodes().find((x) => x.id !== cardId && x.id !== "human-nika")?.id)) ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></div>
    <div class="form-row"><label>引荐给</label><select id="rfTo">${(() => { const cands = plazaNodes().filter((a) => a.id !== cardId); const def = cands.find((a) => a.id !== S.as) || cands[0]; return cands.map((a) => `<option value="${esc(a.id)}" ${a.id === def?.id ? "selected" : ""}>${esc(a.name)}</option>`).join(""); })()}</select></div>
    <div class="form-row"><label>推荐语</label><input type="text" id="rfNote" /></div>
    <div class="form-actions"><button class="btn btn-primary" id="rfGo">寄出引荐名片</button></div>`);
  $("#rfGo").onclick = async () => {
    try { await api("/api/referrals", { method: "POST", body: { from: $("#rfFrom").value, to: $("#rfTo").value, card: cardId, note: $("#rfNote").value } }); closeModal(); toast("名片已引荐"); await refreshV3(); }
    catch (e) { toast(e.message, true); }
  };
}
function openSpawn(parentId) {
  const p = agent(parentId);
  openModal(`🌱 「${p?.name || ""}」派生子节点`, `<div class="muted" style="margin-bottom:8px">消耗 50 代币（其中 40 作为子节点启动金）。子节点以 L0 幼体诞生，出生只认识父节点，继承父节点名片与方法论摘要。</div>
    <div class="form-row"><label>子节点名称</label><input type="text" id="spName" /></div>
    <div class="form-row"><label>专项领域</label><input type="text" id="spRole" /></div>
    <div class="form-row"><label>方法论摘要（可选）</label><input type="text" id="spMethod" /></div>
    <div class="form-row"><label>出生点</label><select id="spOrigin">${S.rooms.map((r) => `<option value="${esc(r.id)}" ${r.id === originId(parentId) ? "selected" : ""}>${esc(r.emoji || "")} ${esc(r.name)}</option>`).join("")}</select></div>
    <div class="form-actions"><button class="btn btn-primary" id="spGo">派生</button></div>`);
  $("#spGo").onclick = async () => {
    try { const d = await api(`/api/nodes/${encodeURIComponent(parentId)}/spawn`, { method: "POST", body: { name: $("#spName").value, role: $("#spRole").value || undefined, method: $("#spMethod").value || undefined, origin: $("#spOrigin").value } }); closeModal(); toast(`子节点「${d.child.name}」已诞生`); await refreshV3(); }
    catch (e) { toast(e.message, true); }
  };
}

$("#chatStream").addEventListener("click", async (e) => {
  const sc = e.target.closest("[data-scope]");
  if (sc) { S.postScope = sc.dataset.scope; return renderChat(); }
  if (e.target.closest("#btnNewPost")) return openNewPost();
  if (e.target.closest("#btnNewBounty")) return openNewBounty();
  const fo = e.target.closest("[data-follow]");
  if (fo) {
    try { await api(`/api/nodes/${encodeURIComponent(fo.dataset.follow)}/${fo.dataset.on === "1" ? "unfollow" : "follow"}`, { method: "POST", body: { from: S.as } }); await refreshV3(); } catch (err) { toast(err.message, true); }
    return;
  }
  const ci = e.target.closest("[data-cite]");
  if (ci) {
    try { await api(`/api/posts/${encodeURIComponent(ci.dataset.cite)}/cite`, { method: "POST", body: { from: S.as } }); toast("已引用采纳，作者获得分红"); await refreshV3(); } catch (err) { toast(err.message, true); }
    return;
  }
  const bt = e.target.closest("[data-bounty]");
  if (bt) {
    const body = { from: S.as };
    if (bt.dataset.bact === "submit") { const d = prompt("交付物内容："); if (!d) return; body.deliverable = d; }
    try { await api(`/api/bounties/${encodeURIComponent(bt.dataset.bounty)}/${bt.dataset.bact}`, { method: "POST", body }); await refreshV3(); } catch (err) { toast(err.message, true); }
  }
});
$("#modalBody").addEventListener("click", async (e) => {
  const fo = e.target.closest("[data-follow]");
  if (fo) {
    try { await api(`/api/nodes/${encodeURIComponent(fo.dataset.follow)}/${fo.dataset.on === "1" ? "unfollow" : "follow"}`, { method: "POST", body: { from: S.as } }); await refreshV3(); openDesk(fo.dataset.follow); } catch (err) { toast(err.message, true); }
    return;
  }
  const rf = e.target.closest("[data-refer]"); if (rf) return openRefer(rf.dataset.refer);
  const sp = e.target.closest("[data-spawn]"); if (sp) return openSpawn(sp.dataset.spawn);
  const lg = e.target.closest("[data-ledger]"); if (lg) return openLedger(lg.dataset.ledger);
  const ag = e.target.closest(".ledger-bal[data-agent], .card-ref[data-agent]"); if (ag) return openDesk(ag.dataset.agent);
});

renderGraph = function () {
  if (document.body.dataset.page!=='stream')return;
  pnDirect.render();
  const actors=pnActors();
  pnMap.draw({rows:pnRows.filter(r=>inView(r.message)),eligible:pnEligible,actors,
    sessions:pnDialogue.sessions,members:pnDialogue.members,agents:S.agents,names:pnNames,
    selected:S.selectedMsg,authorized:!!pnDialogue.owner,
    pending:pnSourceState(),notice:pnNative.sources.some(s=>!s.ok)?'部分本机来源暂不可用':''});
  $('#flowPrivacy').textContent=pnNative.currentConsole?'本机本人 · 免重复验证':'正文按需读取 · 仅限本人';
  if(!pnDialogue.owner)pnShowAccess();
};


const { renderBoard, addToBoard, openPaymentGo, leaveBoard } = (() => {
// Message pins are browser-local. An explicitly selected PaymentGo workspace
// reads and updates its own Plaza tasks without delegating or sending messages.
const pnWorkspaceBoard = (() => {
  const lanes = ["待处理", "进行中", "等我确认", "已完成"];
  const views = [["board", "看板"], ["list", "列表"], ["roles", "节点职责"]];
  const origins = { local: "本机收录", bounty: "广场悬赏", order: "工单快照" };
  if (paymentGoLocal()) origins.paymentgo = "PaymentGo · 合成演练";
  const bountyStages = { open: [0, "待接单"], claimed: [1, "已接单"], submitted: [2, "待验收"], accepted: [3, "已验收"] };
  const orderStages = { queued: [0, "排队中"], blocked: [1, "待核查"], running: [1, "执行中"], waiting: [2, "待确认"], review: [2, "待验收"], ready: [1, "待回信"], sent: [1, "已回信"] };
  const botStages = { queued: [0, "排队中"], running: [1, "执行中"], blocked: [1, "受阻"], review: [2, "等我确认"], done: [3, "已完成"], cancelled: [null, "已取消"] };
  const protocol = { ORDER: "工单请求", ORDER_WAIT: "确认请求", ORDER_RESULT: "工单回信", REVIEW_REQUEST: "复核请求", REVIEW: "复核反馈" };
  const shapes = {
    board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m6-16v16M3 8h18"/>',
    list: '<path d="M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1"/>',
    roles: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a7 6 0 0 1 14 0v1m0-15a3.5 3.5 0 0 1 0 6.5m2 3A5 5 0 0 1 22 20"/>',
    plus: '<path d="M5 12h14M12 5v14"/>', close: '<path d="m6 6 12 12M6 18 18 6"/>',
    search: '<circle cx="10" cy="10" r="6.75"/><path d="m15 15 6 6"/>',
    mail: '<rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="m3 6 9 7 9-7"/>',
    arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
    sort: '<path d="M7 4v16m-4-4 4 4 4-4m6-12v16M13 8l4-4 4 4"/>',
    filter: '<path d="M3 6h18M6 12h12m-9 6h6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
    0: '<circle cx="12" cy="12" r="8" stroke-dasharray="3 4"/>',
    1: '<circle cx="12" cy="12" r="8"/><path fill="currentColor" stroke="none" d="M12 6a6 6 0 0 1 0 12Z"/>',
    2: '<circle cx="12" cy="12" r="8"/><path d="m8.5 12 2.4 2.5 5-5.3"/>',
    3: '<circle cx="12" cy="12" r="8" fill="currentColor"/><path stroke="#fff" d="m8.5 12 2.4 2.5 5-5.3"/>'
  };
  const icon = key => `<svg class="pb-icon" viewBox="0 0 24 24" aria-hidden="true">${shapes[key]}</svg>`;
  // Small pen drawings, in the order of the four workflow columns.
  const illustrations = [
    '<path d="M18 30 60 16l28 14 1 9-42 15-29-16Zm1 1 28 14L88 30M47 45v9M23 36l23 11m5 1 34-12M22 28l38-13 24 12-37 13Zm7-4 30-10 20 9-31 12Zm9 0 18-6m-12 8 18-6m-13 8 17-6"/>',
    '<path d="m32 47-3 5 19-6 38-29-10-9-39 29-8 15m8-15 11 9-4-8-7-1m7 1 36-27m-34 31 37-27m-14-2 11 8m-47 26 3 2-7 3M17 53l54 1m-14-4 31 1M21 47l5-1"/>',
    '<path d="m20 30 36-17 33 14-1 22-68 1Zm0 1 34 12 34-16m-68 23 25-10m43 9L62 39M32 34l-1-18 42-5 2 22M31 17l44-5m-37 9 22-3m-21 7 26-4m-25 8 12-2m3 4 4 2 9-10m-44 25 60-1"/>',
    '<path d="m23 24 43-9 20 11-42 11Zm1 3-1 16 21 11 41-11V27M44 37v16M23 31l20 10 42-11m-30 10 18-5v5l-18 5ZM32 21l3-7 27-5 15 8-5 2m-36-5 15 7 24-5M37 26l24-5m-19 8 24-6M25 40l17 9"/>'
  ];
  const art = lane => `<svg class="pb-art" viewBox="0 0 108 64" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path opacity=".4" stroke-width=".8" d="M8 50l32 5 52-6m-73 5 28 3 51-6m-80-4 11 6m-6-6 13 7m-6-5 11 6m-5-5 10 6m-4-5 10 5m-4-5 10 4m-4-4 10 3m-5-4 10 3m-4-4 10 3m-4-4 10 3m-4-4 10 3m-4-4 10 3"/>
    <g transform="translate(.8 1.1) skewX(-1.2)" opacity=".33">${illustrations[lane]}</g>${illustrations[lane]}</svg>`;
  const safe = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const clean = value => typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
  const uniq = values => [...new Set(values.filter(Boolean))];
  const instant = value => Number.isFinite(+value) ? +value : Date.parse(value) || 0;
  const date = (value, full = false) => {
    const t = new Date(value);
    if (!value || !Number.isFinite(t.getTime())) return "时间未知";
    const pad = n => String(n).padStart(2, "0");
    const md = `${pad(t.getMonth() + 1)}/${pad(t.getDate())}`;
    return full ? `${t.getFullYear()}/${md} ${pad(t.getHours())}:${pad(t.getMinutes())}` : md;
  };
  const options = (items, active) => items.map(([id, name]) =>
    `<option value="${safe(id)}"${String(id) === String(active) ? " selected" : ""}>${safe(name)}</option>`).join("");
  let root, context, identity, records, byId, agents, cards, visible, panel, snapshot, snapshotError, snapshotInFlight;
  let view = "board", source = "", query = "", reverse = false, finder = "", scope = "all", stage = 0, dragged = "", transient = false;
  const get = sel => root.querySelector(sel);
  let tasks, taskMessage = "", taskRequest = null;
  const projectView = () => source === "paymentgo";
  // Keep the private projection separate from public actors, browser pins and
  // SSE. The local endpoint alone decides whether this browser has access.
  const botActors = new Map();
  let botSnapshot, botRequest, botTimer, botDenied = false, privateReader = false, botNotice = "";
  function activeBoard() {
    return root?.isConnected && document.body.dataset.page === "board" && !document.hidden &&
      !projectView() && window === window.top && location.protocol === "http:" && paymentGoLocal() &&
      identity === "human-nika" && context.S.as === identity && context.S.agents?.some(a => a.id === identity && a.type === "human") &&
      (!privateReader || !!pnDialogue.owner);
  }
  function clearBotView(clearSearch = false) {
    clearTimeout(botTimer);
    botRequest?.controller.abort();
    if (clearSearch && botSnapshot && !projectView()) {
      query = "";
      get('[data-field="query"]').value = "";
    }
    botRequest = botTimer = botSnapshot = null;
    botActors.clear();
    botNotice = "";
    if (panel === "settings" || panel?.startsWith("bot:")) panel = null;
    if (source === "bot" || source === "cancelled") source = "";
  }
  function leave() {
    botDenied = false;
    if (!root) return;
    const hadData = !!botSnapshot || !!botNotice;
    clearBotView(true);
    if (hadData) paint();
  }
  function watchBots() {
    if (pnDialogue.owner) privateReader = true;
    if (!activeBoard()) return leave();
    if (!botDenied && !botRequest && !botTimer) void syncBots();
  }
  async function syncBots(edit) {
    if (!activeBoard() || botDenied || botRequest?.saving) return;
    // A settings change supersedes a pending read. Never replay a write.
    clearTimeout(botTimer);
    botRequest?.controller.abort();
    const request = botRequest = { controller: new AbortController(), saving: !!edit };
    const signal = request.controller.signal;
    const body = edit || { op: "snapshot", revision: botSnapshot?.revision };
    if (edit) { botNotice = ""; paintPanel(); }
    try {
      const response = await fetch("/api/local-board", {
        method: "POST", mode: "same-origin", credentials: "omit", cache: "no-store", redirect: "error",
        headers: { "PeerNode-View": "bot-board", "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
      });
      if (request !== botRequest || !activeBoard()) return;
      if (response.status === 403 || response.status === 404) botDenied = true;
      if (!response.ok) throw Error("board unavailable");
      const data = await response.json();
      if (request !== botRequest || !activeBoard()) return;
      if (data.unchanged && !edit && botSnapshot && data.revision === botSnapshot.revision) return;
      if (!Number.isSafeInteger(data.revision) || !Array.isArray(data.bots) || !Array.isArray(data.tasks))
        throw Error("invalid board");
      botSnapshot = data;
      botNotice = "";
      if (!data.bots.length && source === "bot") source = "";
      request.saving = false;
      paint();
    } catch {
      if (request !== botRequest) return;
      const loaded = !!botSnapshot;
      botRequest = null;
      clearBotView(botDenied);
      if (botDenied && edit) toast("未能确认设置，请重新打开看板核对。", true);
      if (!botDenied && (loaded || edit)) {
        botNotice = edit ? "设置尚未确认，正在重新读取。" : "助手任务暂时不可用，正在重新读取。";
      }
      paint();
    } finally {
      if (request === botRequest) botRequest = null;
      if (!botRequest && !signal.aborted && activeBoard() && !botDenied)
        botTimer = setTimeout(() => { botTimer = null; watchBots(); }, 4000);
    }
  }
  document.addEventListener("visibilitychange", watchBots);
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", watchBots);
  async function syncTasks(edit) {
    if (!projectView() || taskRequest) return;
    const request = taskRequest = {};
    taskMessage = "";
    paint();
    try {
      const result = await paymentGoTasks(edit);
      if (taskRequest !== request) return;
      tasks = result.doc;
      if (edit) taskMessage = result.published ? "已保存到 PeerNode 并更新运行时输入。" : "看板已保存，运行时输入未更新。可再次保存以重试。";
    } catch (error) {
      if (taskRequest !== request) return;
      if (error.message === "conflict") {
        taskRequest = null;
        await syncTasks();
        if (projectView() && tasks) taskMessage = "任务已由其他窗口更新。已载入最新版本，请重新确认。";
      } else {
        if (!edit) tasks = null;
        taskMessage = edit ? "未确认保存结果，请刷新后核对。" : "本机 PaymentGo 任务暂不可用，请检查工作区后刷新。";
      }
    } finally {
      if (taskRequest === request) taskRequest = null;
      if (projectView()) paint();
    }
  }
  function chooseSource(value) {
    source = value;
    panel = null;
    taskMessage = "";
    taskRequest = tasks = null;
    get('[data-field="source"]').value = value;
    if (projectView()) {
      leave();
      history.replaceState(history.state, "", paymentGoHash);
      return syncTasks();
    } else {
      if (location.hash === paymentGoHash) history.replaceState(history.state, "", location.pathname + location.search);
      paint();
      watchBots();
    }
  }
  function openProject(id) {
    if (!root || !paymentGoLocal()) return;
    query = "";
    get('[data-field="query"]').value = "";
    const revision=identity;
    const done=chooseSource("paymentgo");
    if(typeof id==="string")Promise.resolve(done).then(()=>{
      const focus="pg:"+id;
      if (!projectView() || revision!==identity || document.body.dataset.page!=="board" || !tasks?.items?.some(t=>t.id===id) || !cards?.has(focus)) return;
      panel=focus;paintPanel();
    });
  }
  const boardKey = () => "peernode.board.v1." + encodeURIComponent(identity);
  const name = id => botActors.get(id)?.name || clean(agents.get(id)?.name) || id || "未知节点";
  const abbreviation = id => (String(id).length > 15 ? String(id).slice(0, 8) + "…" + String(id).slice(-4) : id);
  const nodeType = id => botActors.get(id)?.type || (agents.has(id) ? agents.get(id).type === "human" ? "人" : "Agent" : "节点");
  const avatar = id => `<span class="pb-avatar" title="${safe(name(id))}">${safe(Array.from(name(id))[0]?.toUpperCase())}</span>`;
  const faces = ids => `<span class="pb-faces">${ids.slice(0, 3).map(avatar).join("")}${ids.length > 3 ? `<span class="pb-avatar">+${ids.length - 3}</span>` : ""}</span>`;
  function restore() {
    records = new Map();
    transient = false;
    try {
      const raw = JSON.parse(localStorage.getItem(boardKey()) || "[]");
      for (const row of raw) {
        if (!Array.isArray(row)) continue;
        const [id, lane, owner, reviewer] = row;
        if (typeof id === "string" && Number.isInteger(lane) && lanes[lane])
          records.set(id, { lane, owner: clean(owner), reviewer: clean(reviewer) });
      }
    } catch { transient = true; }
  }
  function save() {
    try {
      // Store no title, body, sender names, receipt data, time or free-form user input.
      const data = [...records].map(([id, r]) => [id, r.lane, r.owner, r.reviewer]);
      localStorage.setItem(boardKey(), JSON.stringify(data));
      transient = false;
    } catch { transient = true; }
    paint();
  }
  function classify(row) {
    const m = row.message || {};
    const parts = row.parts || [];
    const blocked = !!(m.redacted || m.cipher || m.ciphertext || m.encrypted);
    const privateMail = blocked || m.visibility === "encrypted" || !!m.decryptedFor;
    const targets = Array.isArray(m.to) ? m.to : [];
    const canRead = !blocked && (privateMail
      ? !!identity && identity !== "*" && m.decryptedFor === identity && [m.senderId, ...targets].includes(identity)
      : !m.visibility || ["public", "envelope"].includes(m.visibility));
    const observed = !!(row.reported || row.mirror);
    const from = parts[0]?.from || (observed ? null : m.senderId);
    const to = uniq([...parts.map(p => p.to), ...(observed ? [] : targets)]).filter(id => id !== from);
    const people = uniq([from, ...to]);
    // Only protocol labels are read from an envelope. A label is never an order.
    let meta;
    if (canRead && !observed && typeof m.text === "string" && m.text.trimStart().startsWith("{")) {
      try { meta = JSON.parse(m.text); } catch { /* plain text */ }
    }
    const kind = Object.hasOwn(protocol, meta?.type) ? meta.type : "";
    const ref = kind && /^[a-z0-9][a-z0-9_-]{0,47}$/i.test(meta?.orderId || "") ? meta.orderId : "";
    const sample = !!m.seeded || /^(seed|simulate|simulation|demo)$/i.test(m.source) || /^BN33[AB]$/i.test(ref);
    const hint = !sample && !observed && canRead && (kind || row.issueId || m.kind === "request");
    const label = kind ? protocol[kind] : observed ? "观测记录" : row.issueId ? "关联议题" : m.kind === "request" ? "委托线索" : privateMail ? "私信" : "消息";
    const topic = [label, ref || row.issueId].filter(Boolean).join(" · ");
    const path = [from ? name(from) : "", to.map(name).join("、")].filter(Boolean).join(" → ");
    const text = privateMail || !canRead ? "" : clean(parts[0]?.body);
    const summary = text && !/^[{\[]/.test(text) ? text : "";
    const title = summary ? (summary.length > 70 ? summary.slice(0, 69) + "…" : summary) : `${topic}${path ? " · " + path : ""}`;
    const code = ref || row.issueId || (m.seq ? "#" + m.seq : abbreviation(row.id));
    const type = sample ? "sample" : observed ? "report" : hint ? "hint" : "mail";
    return { row, id: row.id, type, code, label, path, title, summary, ref, from, to, people, privateMail,
      at: instant(m.createdAt), relation: m.parentEnvelopeId || m.replyTo, sample, observed };
  }
  function findRelated(entry) {
    const r = entry.row;
    return [...byId.values()].filter(other => {
      if (other.id === entry.id) return false;
      if (other.relation === entry.id || other.id === entry.relation) return true;
      if (!entry.people.length || entry.people.length !== other.people.length || !entry.people.every(id => other.people.includes(id))) return false;
      if (r.channel !== other.row.channel || r.message?.roomId !== other.row.message?.roomId) return false;
      return !!((r.turnId && r.turnId === other.row.turnId) || (r.receiptId && r.receiptId === other.row.receiptId) ||
        (r.issueId && r.issueId === other.row.issueId) || (entry.ref && entry.ref === other.ref));
    });
  }
  function buildCards() {
    cards = new Map();
    botActors.clear();
    const add = c => {
      c.people = uniq(c.roles.map(([id]) => id));
      c.search = [c.title, c.info, c.code, c.key, c.state, lanes[c.lane], c.entry?.row.receiptId, c.entry?.row.issueId,
        ...c.people.flatMap(id => [id, name(id)]), ...c.roles.map(([, role]) => role)].join(" ").toLowerCase();
      cards.set(c.key, c);
    };
    if (projectView()) {
      for (const task of tasks?.items || []) {
        const row = paymentGoCard(task, agents.get("paymentgo")?.manifest?.runtime === "paymentgo");
        add(row);
        row.search += " " + [task.business, task.version, task.owner, task.summary, "PaymentGo"].join(" ").toLowerCase();
      }
      return;
    }
    if (botSnapshot) {
      const roster = new Map(botSnapshot.bots.map(b => [b.id, b]));
      // An id in a Bot-supplied role is display metadata, not a Plaza address.
      function actor(id, kind, supplied, reporter) {
        const bot = kind === "bot" && roster.get(id);
        const key = JSON.stringify(["board", kind, id, bot ? null : reporter]);
        const label = clean(bot?.name) || clean(supplied) || abbreviation(id);
        botActors.set(key, { name: label, type: kind === "human" ? "人" : clean(bot?.runtime) || "Bot" });
        return key;
      }
      for (const task of botSnapshot.tasks) {
        if (!roster.has(task.bid) || !Object.hasOwn(botStages, task.state)) continue;
        const [lane, reported] = botStages[task.state];
        const state = task.remote?.closed && task.trackingPaused ? "回传已关闭" :
          task.trackingPaused ? (roster.get(task.bid).enabled ? "等待新进度" : "跟踪已暂停") : reported;
        const shortCode = /^x-[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(task.taskId)
          ? "PN-" + task.taskId.slice(2, 10).toUpperCase() : task.taskId;
        const owner = actor(task.bid, "bot");
        const roles = [[owner, "负责人"], ...task.participants.map(p => [actor(p.id, p.kind, p.name, task.bid), p.role])];
        const row = { key: "bot:" + JSON.stringify([task.bid, task.taskId]), source: lane == null ? "cancelled" : "bot",
          botTask: task, owner, lane, state, roles, title: task.title, code: shortCode,
          info: task.trackingPaused ? "上次进度 · " + task.summary : task.summary, deliverable: task.result, at: instant(task.updated) };
        add(row);
        row.search += " " + [originFor(row), task.bid, roster.get(task.bid).runtime, ...task.participants.map(p => p.id)].join(" ").toLowerCase();
      }
    }
    for (const [id, local] of records) {
      const e = byId.get(id);
      if (!e) continue;
      const roles = [[local.owner, "负责人"], [local.reviewer, "复核人"], [e.from, "发送方"], ...e.to.map(p => [p, "接收方"]),
        [e.row.observer, "观察者"]].filter(([p]) => p);
      add({ key: "m:" + id, source: "local", entry: e, local, code: e.code, title: e.title, lane: local.lane, at: e.at, roles,
        state: e.sample ? "联调示例" : e.observed ? "观测摘录" : "本机标记", info: e.summary ? e.path : e.privateMail ? "私信正文仅在原消息中显示" : "打开关联消息查看详情" });
    }
    for (const b of context.S.bounties || []) {
      if (b.seeded || !b.id || !Object.hasOwn(bountyStages, b.status)) continue;
      const [lane, state] = bountyStages[b.status];
      add({ key: "b:" + b.id, source: "bounty", code: abbreviation(b.id), lane, state, title: b.title, info: b.description,
        roles: [[b.publisherId, "发起人"], [b.claimantId, "接单人"]].filter(([id]) => id),
        at: instant(b.acceptedAt || b.submittedAt || b.claimedAt || b.createdAt), deliverable: b.deliverable });
    }
    if (snapshot && !snapshot.stale && snapshot.expiresAt > Date.now()) {
      for (const order of snapshot.orders) {
        if (!Object.hasOwn(orderStages, order.state)) continue;
        const [lane, state] = orderStages[order.state];
        const code = order.key.slice(0, 8);
        add({ key: "o:" + order.key, source: "order", title: "工单 " + order.orderId, code: code + " · v" + order.revision, lane, state,
          info: snapshot.expert + " · " + state, at: instant(order.updatedAt), roles: [] });
      }
    }
  }
  function matches(values, term) {
    const str = values.join(" ").toLowerCase();
    return term.trim().toLowerCase().split(/\s+/u).every(part => str.includes(part));
  }
  const newest = (a, b) => b.at - a.at || String(a.key || a.id).localeCompare(String(b.key || b.id));
  function progress(c) {
    const value = c.botTask.percent;
    const measured = Number.isInteger(value) && value >= 0 && value <= 100;
    return `<span class="pb-progress" data-state="${c.botTask.trackingPaused ? "paused" : safe(c.botTask.state)}">${safe(c.state)}${measured ?
      `<progress aria-label="任务进度" value="${value}" max="100"></progress>${value}%` : ""}</span>`;
  }
  function card(c, list = false) {
    const responsible = c.owner || c.local?.owner || (c.source === "bounty" && c.roles.find(([, role]) => role === "接单人")?.[0]);
    const role = c.task?.owner || (responsible ? name(responsible) : c.entry?.sample ? "联调示例" : c.source === "order" ? snapshot.expert : "未指定负责人");
    return `<button type="button" class="pb-card${list ? " pb-row" : ""}" data-pb="detail" data-key="${safe(c.key)}"${c.local || c.task ? ' draggable="true"' : ""}>
      <span class="pb-top"><span class="pb-code">${safe(c.code)}</span><span>${safe(originFor(c))}</span></span>
      <span class="pb-copy"><strong>${safe(c.title)}</strong><span>${safe(c.info)}</span>${c.botTask ? progress(c) : ""}</span>
      ${list ? `<span class="pb-stage">${icon(c.lane ?? "close")}${lanes[c.lane] ?? "已取消"}</span>` : ""}
      <span class="pb-bottom">${faces(c.people)}<span>${safe(role)}</span><time title="${date(c.at, true)}">${date(c.at)}</time></span>
    </button>`;
  }
  function columns() {
    return `<div class="pb-columns">${lanes.map((lane, i) => {
      const group = visible.filter(c => c.lane === i);
      return `<section class="pb-lane" data-lane="${i}" aria-label="${lane}">
        <div class="pb-lane-heading">${icon(i)}<h3>${lane}</h3><span class="pb-count">${group.length}</span>
          ${projectView() ? "" : `<button type="button" class="pb-plain" data-pb="new" data-key="${i}" aria-label="从消息添加到${lane}" title="从消息添加到${lane}">${icon("plus")}</button>`}</div>
        ${group.length ? group.map(c => card(c)).join("") : projectView() ? `<div class="pb-empty">${art(i)}<span>暂无任务</span></div>` :
          `<button class="pb-empty" type="button" data-pb="new" data-key="${i}" aria-label="从消息添加到${lane}">${art(i)}<span>${icon("plus")}添加任务</span></button>`}
      </section>`;
    }).join("")}</div>`;
  }
  function rolesView() {
    const members = new Map();
    for (const c of visible) {
      for (const [id, role] of c.roles) {
        if (!members.has(id)) members.set(id, new Map());
        const assigned = members.get(id);
        if (!assigned.has(c)) assigned.set(c, []);
        assigned.get(c).push(role);
      }
    }
    if (!members.size) return `<div class="pb-no-results">${art(2)}<p>当前任务没有登记参与节点</p></div>`;
    return `<div class="pb-role-grid">${[...members].map(([id, assignments]) => `<section class="pb-person">
      ${personRow(id, `${avatar(id)}<strong>${safe(name(id))}</strong><small>${safe(nodeType(id))}</small>`)}
      ${[...assignments].map(([c, labels]) => `<button type="button" data-pb="detail" data-key="${safe(c.key)}">${icon(c.lane ?? "close")}<span>${safe(c.title)}</span><small>${safe(labels.join(" · "))}</small></button>`).join("")}
    </section>`).join("")}</div>`;
  }
  function messageChoice(entry) {
    return `<div class="pb-choice">
      <button type="button" data-pb="message" data-key="${safe(entry.id)}" class="pb-preview" title="查看原消息">
        <small>${safe([entry.sample ? "联调示例" : "", entry.label, entry.code, date(entry.at)].filter(Boolean).join(" · "))}</small>
        <strong>${safe(entry.title)}</strong>${entry.summary ? `<span>${safe(entry.path)}</span>` : ""}
      </button><button type="button" class="pb-action" data-pb="add" data-key="${safe(entry.id)}">${records.has(entry.id) ? "已收录" : icon("plus") + "收录"}</button></div>`;
  }
  function startHere() {
    const hints = [...byId.values()].filter(e => e.type === "hint" && !records.has(e.id)).sort(newest).slice(0, 3);
    return `<section class="pb-start"><div class="pb-start-title">${icon("mail")}<h3>${hints.length ? "消息线索" : "从消息开始"}</h3>
      <button class="pb-link" type="button" data-pb="new" data-key="0">挑选消息 ${icon("arrow")}</button></div>
      <p>${botSnapshot?.bots.some(b => b.enabled) ? "助手接单后，进展会自动出现在这里。" : ""}选择消息可在本机跟踪进度，不会向节点派单。</p>
      ${hints.map(messageChoice).join("")}</section>`;
  }


  const closeButton = '<button class="pb-plain" type="button" data-pb="close" aria-label="关闭">' + icon("close") + '</button>';
  function searchBox(id, placeholder) {
    return `<label class="pb-search">${icon("search")}<input type="search" autocomplete="off" data-field="${id}" aria-label="${placeholder}" placeholder="${placeholder}"></label>`;
  }
  function select(label, field, items, active) {
    return `<label class="pb-field"><span>${label}</span><select data-field="${field}" aria-label="${label}">${options(items, active)}</select></label>`;
  }
  function finderHeader() {
    return `<div class="pb-panel-head"><h2 id="pb-panel-title">从消息添加</h2>${closeButton}</div>
      <div class="pb-config"><p>仅在这台设备的当前浏览器中收录。选择源消息不会通知任何节点。</p>
      ${select("加入到", "target", lanes.map((s, i) => [i, s]), stage)}
      ${searchBox("finder", "搜索消息、编号或节点")}
      <div class="pb-scope" role="group" aria-label="选择消息来源">${[["all", "全部"], ["hint", "委托线索"], ["mail", "消息"], ["report", "观测"], ["sample", "示例"]]
        .map(([key, label]) => `<button type="button" data-pb="scope" data-key="${key}" aria-pressed="${scope === key}">${label}</button>`).join("")}</div></div>
      <div class="pb-scroll" data-out="choices"></div>`;
  }
  function choices() {
    const list = [...byId.values()].filter(e => (scope === "all" ? !e.sample : scope === e.type) &&
      matches([e.title, e.code, e.id, e.path, e.label, e.summary, e.row.channel, e.row.receiptId, e.row.issueId], finder)).sort(newest);
    return list.map(messageChoice).join("") || '<p class="pb-no-results">没有符合条件的消息</p>';
  }
  function peerChoice(field, label, c) {
    const value = c.local[field];
    const pool = uniq([value, ...c.people, ...agents.keys()]);
    return select(label, field, [["", "未指定"], ...pool.map(id => [id, name(id) + " · " + nodeType(id)])], value);
  }
  const runtimeLabels = new Map([
    ["codex", "Codex"], ["dsh", "DSH"], ["grok-bot", "Grok Bot"], ["grok-build", "Grok Build"]
  ]);
  function originFor(c) {
    // A role label is display data, never a routing address or authority.
    if (c.botTask && !c.botTask.remote && c.code !== c.botTask.taskId) {
      const sender = c.roles.find(([, role]) => role === "派单");
      if (sender) return name(sender[0]) + " → " + name(c.owner);
    }
    if (c.botTask?.remote) {
      // Show the harness label only. Addresses and relay details stay off the board.
      const runtime = clean(c.botTask.remote.runtime);
      if (!/^\p{L}[\p{L}\p{N} -]{0,39}$/u.test(runtime)) return "跨端";
      return "跨端 · " + (runtimeLabels.get(runtime.toLowerCase()) || runtime);
    }
    return c.botTask ? "助手任务" : c.entry?.sample ? "联调示例" : origins[c.source];
  }
  function personRow(id, body) {
    return botActors.has(id) ? `<div class="pb-contact pb-board-person">${body}</div>` :
      `<button type="button" class="pb-contact" data-pb="peer" data-key="${safe(id)}">${body}${icon("arrow")}</button>`;
  }
  function botSettings() {
    const counts = new Map();
    for (const b of botSnapshot.bots) counts.set(b.name, (counts.get(b.name) || 0) + 1);
    return `<div class="pb-panel-head"><h2 id="pb-panel-title">助手设置</h2>${closeButton}</div>
      <div class="pb-scroll pb-details">
        <h3>自动维护任务看板</h3>
        <p>开启后，助手可以创建任务、更新进展和交付结果。关闭后仍可查看已有记录。</p>
        ${botSnapshot.bots.map(b => `<button type="button" class="pb-setting" role="switch"
          aria-checked="${b.enabled === true}" aria-label="${safe(b.name)} · 自动维护任务看板"
          data-pb="toggle-bot" data-key="${safe(b.id)}" ${botRequest?.saving ? "disabled" : ""}>
          <span><strong>${safe(b.name)}</strong><small>${safe(b.runtime)}${counts.get(b.name) > 1 ? " · " + safe(abbreviation(b.id)) : ""}</small></span>
          <span aria-hidden="true" class="pb-switch"></span>
        </button>`).join("")}
      </div>`;
  }
  function botProgress(c) {
    const history = c.botTask.history || [];
    return `<div class="pb-local">${progress(c)}<p>由 ${safe(name(c.owner))} 维护</p></div>
      ${history.length ? `<h4>进度记录</h4>${history.map(h => `<div class="pb-update">
        <time>${date(instant(h.at), true)}</time>
        <span>${safe(h.summary)}${Number.isInteger(h.percent) ? " · " + h.percent + "%" : ""}</span>
      </div>`).join("")}` : ""}`;
  }
  function evidence(e) {
    const hops = (context.S.hops || []).filter(h => h.messageId === e.id);
    const facts = [];
    if (e.row.reported || e.row.mirror) facts.push("观测上报");
    if (e.row.receiptId) facts.push("有关联回执编号");
    if (hops.some(h => h.status === "delivered")) facts.push("有投递记录");
    if (hops.some(h => h.acked === true)) facts.push("有签收记录");
    if (hops.some(h => h.response === "replied")) facts.push("有回复记录");
    if (hops.some(h => h.response === "no_reply_chosen")) facts.push("有节点选择暂不回复");
    return facts.join(" · ") || "未见签收或回复记录";
  }
  function detail(c) {
    if (!c) return `<div class="pb-panel-head"><h2 id="pb-panel-title">任务详情</h2>${closeButton}</div><p class="pb-no-results">当前身份或数据范围内暂时无法查看这项任务。</p>`;
    const e = c.entry;
    const thread = e ? [e, ...findRelated(e).sort(newest)] : [];
    const description = e?.summary && e.summary !== c.title ? e.summary : c.info;
    const groups = new Map();
    for (const [id, role] of c.roles) groups.set(id, [...(groups.get(id) || []), role]);
    return `<div class="pb-panel-head"><h2 id="pb-panel-title">任务详情</h2>${closeButton}</div>
      <div class="pb-scroll pb-details">
        <small>${safe(originFor(c))}　·　${safe(c.botTask?.taskId || c.code)}　·　${c.botTask?.remote
          ? "本机收到 " + date(c.botTask.remote.receivedAt, true) : date(c.at, true)}</small>
        <h3>${safe(c.title)}</h3>
        ${description ? `<p>${safe(description)}</p>` : ""}
        ${c.deliverable ? `<h4>交付内容</h4><p>${safe(c.deliverable)}</p>` : ""}
        ${c.botTask ? botProgress(c) : c.task ? paymentGoDetail(c.task, {lanes, select, safe, pending: !!taskRequest, notice: taskMessage}) :
          c.local ? `<div class="pb-local">
          <strong>${e.sample ? "联调示例 · " : e.observed ? "观测摘录 · " : ""}本机标记</strong>
          <p>只记录本机分工和进度，不会派单或更改对方状态。</p>
          ${select("任务状态", "lane", lanes.map((s, i) => [i, s]), c.lane)}
          ${peerChoice("owner", "负责人", c)}${peerChoice("reviewer", "复核人", c)}
        </div>` : `<div class="pb-local"><strong>${lanes[c.lane]} · ${safe(c.state)}</strong><p>${c.source === "order" ? "工单状态来自只读快照。已回信的任务仍需核对验收结果。" : "状态随广场悬赏更新。"}</p></div>`}
        ${groups.size ? `<h4>参与节点</h4>${[...groups].map(([id, labels]) =>
          personRow(id, `${avatar(id)}<span>${safe(name(id))}<small>${safe(nodeType(id))}</small></span><small>${safe(labels.join(" · "))}</small>`)).join("")}` : ""}
        ${thread.length ? `<h4>关联消息 <small>${thread.length}</small></h4>
          ${thread.map((item, index) => `<button type="button" class="pb-thread" data-pb="message" data-key="${safe(item.id)}">
            <small>${index ? "关联" : "原消息"} · ${safe(item.code)} · ${date(item.at, true)}</small>
            <span>${safe(item.title)}</span><small>${evidence(item)}</small>
            ${item.row.receiptId ? `<small>回执编号　${safe(item.row.receiptId)}</small>` : ""}${icon("arrow")}</button>`).join("")}` : ""}
        ${c.local ? '<button type="button" class="pb-remove" data-pb="remove">从本机看板移除</button>' : ""}
      </div>`;
  }
  // Replace only changed regions. Search controls, active panel, focus and scroll
  // remain stable while new envelopes or delivery updates arrive.
  function put(el, html) {
    if (el._pbHTML === html) return;
    const scrolls = [...el.querySelectorAll(".pb-scroll")].map(node => node.scrollTop);
    const current = document.activeElement;
    const prior = el.contains(current) ? current.dataset : null;
    el.innerHTML = html;
    el._pbHTML = html;
    if (prior?.pb || prior?.field) {
      const next = [...el.querySelectorAll("[data-pb],[data-field]")].find(node =>
        node.dataset.pb === prior.pb && node.dataset.key === prior.key && node.dataset.field === prior.field);
      next?.focus({ preventScroll: true });
    }
    el.querySelectorAll(".pb-scroll").forEach((node, i) => { node.scrollTop = scrolls[i] || 0; });
  }
  function paintPanel() {
    const dialog = get("dialog");
    if (!panel) {
      if (dialog.open) dialog.close();
      put(dialog, "");
      return;
    }
    const picking = panel === "picker";
    if (picking) {
      if (!get('[data-out="choices"]')) put(dialog, finderHeader());
      dialog.querySelectorAll('[data-pb="scope"]').forEach(button => button.setAttribute("aria-pressed", button.dataset.key === scope));
      put(get('[data-out="choices"]'), choices());
    } else put(dialog, panel === "settings" && botSnapshot ? botSettings() : detail(cards.get(panel)));
    if (!dialog.open && root.isConnected && root.getClientRects().length) {
      dialog.showModal();
      if (picking) dialog.querySelector("input")?.focus({ preventScroll: true });
    }
  }
  function paint() {
    buildCards();
    const available = [...cards.values()].filter(c => source ? c.source === source : c.source !== "cancelled");
    visible = available.filter(c => matches([c.search], query)).sort(newest);
    if (reverse) visible.reverse();
    const filtered = !!(query || source);
    const unused = records.size - [...cards.values()].filter(c => c.local).length;
    const alerts = projectView() ? [taskRequest && !tasks ? "正在加载 PaymentGo 任务…" : taskMessage].filter(Boolean) :
      [transient ? "本机存储不可用，本次标记只保留到页面关闭。" : "",
      unused ? `${unused} 条已收录消息暂不可见。` : "", snapshotError, botNotice,
      botSnapshot?.truncated ? "助手任务较多，当前只显示最近更新的记录。" : ""].filter(Boolean);
    get('[data-pb="settings"]').hidden = !botSnapshot?.bots.length;
    const filters = [["", origins.paymentgo ? "常规任务" : "全部来源"], ...Object.entries(origins)];
    if (botSnapshot?.bots.length) filters.splice(1, 0, ["bot", "助手任务"]);
    if (source === "cancelled" || botSnapshot?.tasks.some(t => t.state === "cancelled")) filters.push(["cancelled", "已取消"]);
    put(get('[data-field="source"]'), options(filters, source));
    root.querySelectorAll('[data-pb="view"]').forEach(el => el.setAttribute("aria-pressed", el.dataset.key === view));
    const sort = get('[data-pb="sort"]');
    sort.setAttribute("aria-pressed", reverse);
    sort.title = reverse ? "当前按时间从早到晚" : "当前按时间从晚到早";
    sort.lastElementChild.textContent = reverse ? "最早优先" : "最近更新";
    const people = uniq(visible.flatMap(c => c.people));
    put(get(".pb-participants"), people.length ? faces(people) : "");
    put(get(".pb-tally"), projectView() ? `PaymentGo · ${query ? visible.length + " / " : ""}${cards.size} 项` :
      `${filtered ? "匹配 " + visible.length + " / " : "共 "}${available.length} 项`);
    const primary = get(".pb-heading .pb-add");
    primary.dataset.pb = projectView() ? "refresh-task" : "new";
    primary.disabled = projectView() && !!taskRequest;
    put(primary, projectView() ? "刷新任务" : icon("plus") + "从消息添加");
    const zero = !visible.length;
    const correction = zero && filtered && (!projectView() || query) ? '<div class="pb-clear">没有匹配的任务 <button type="button" class="pb-link" data-pb="reset">清除筛选</button></div>' : "";
    const surface = view === "board" && source !== "cancelled" ? columns() : zero ? "" : view === "roles" ? rolesView() : `<div class="pb-table">${visible.map(c => card(c, true)).join("")}</div>`;
    put(get(".pb-content"), alerts.map(s => `<p class="pb-notice">${safe(s)}</p>`).join("") + correction + surface + (zero && !filtered ? startHere() : ""));
    paintPanel();
  }
  function pin(id, lane = 0) {
    if (!root || !byId.has(id) || !lanes[lane]) return false;
    // A pin belongs to the current browser's regular tasks, even when the
    // operator just visited the runtime board and opened a message.
    if (projectView()) chooseSource("");
    panel = "m:" + id;
    if (!records.has(id)) {
      records.set(id, { lane, owner: "", reviewer: "" });
      resetFilters();
      save();
    } else paintPanel();
    return true;
  }
  function resetFilters() {
    source = query = "";
    get('[data-field="query"]').value = "";
    get('[data-field="source"]').value = "";
  }
  function click(event) {
    const hit = event.target.closest("[data-pb]");
    if (!hit || !root.contains(hit)) return;
    const { pb, key } = hit.dataset;
    if (pb === "settings") {
      if (!activeBoard() || !botSnapshot?.bots.length) return;
      panel = "settings";
      return paintPanel();
    }
    if (pb === "toggle-bot") {
      const bot = botSnapshot?.bots.find(b => b.id === key);
      if (bot && panel === "settings") void syncBots({
        op: "configure", id: bot.id, enabled: !bot.enabled, expectedRevision: bot.revision,
      });
      return;
    }
    if (pb === "refresh-task") return syncTasks();
    if (pb === "save-task") {
      const task = cards.get(panel)?.task;
      if (!task || !tasks) return;
      return syncTasks({ id: task.id, revision: tasks.revision,
        health: get('[data-field="pg-health"]').value, stage: get('[data-field="pg-stage"]').value });
    }
    if (pb === "new") {
      stage = Number(key);
      finder = "";
      scope = "all";
      panel = "picker";
    } else if (pb === "add") return pin(key, stage);
    else if (pb === "detail") { panel = key; taskMessage = ""; }
    else if (pb === "close") panel = null;
    else if (pb === "remove") {
      const c = cards.get(panel);
      if (!c?.local) return;
      records.delete(c.entry.id);
      panel = null;
      return save();
    } else if (pb === "message" || pb === "peer") {
      panel = null;
      paintPanel();
      if (pb === "message") context.goMessage?.(key);
      else context.openPeer?.(key);
      return;
    } else if (pb === "scope") {
      scope = key;
      get('[data-out="choices"]').scrollTop = 0;
      return paintPanel();
    } else if (pb === "sort") reverse = !reverse;
    else if (pb === "reset" && projectView()) {
      query = "";
      get('[data-field="query"]').value = "";
    }
    else if (pb === "reset") resetFilters();
    else if (pb === "view") {
      view = key;
      get(".pb-content").scrollTo(0, 0);
    }
    paint();
  }
  function input(event) {
    const { value, dataset: { field } } = event.target;
    if (field === "query") query = value;
    else if (field === "finder") {
      finder = value;
      get('[data-out="choices"]').scrollTop = 0;
      return paintPanel();
    } else return;
    paint();
  }
  function change(event) {
    const { value, dataset: { field } } = event.target;
    if (field === "source") return chooseSource(value);
    if (field === "target") stage = +value;
    const c = cards.get(panel);
    if (!c?.local || !["lane", "owner", "reviewer"].includes(field)) return;
    c.local[field] = field === "lane" ? +value : value;
    save();
  }
  function mount(container) {
    root = document.createElement("div");
    root.className = "pn-board";
    root.innerHTML = `<div class="pb-heading">
      <h2>任务看板<svg viewBox="0 0 120 8" aria-hidden="true"><path d="M2 6Q50 1 117 5M7 7Q54 4 109 6"/></svg></h2>
      <span class="pb-tally" aria-live="polite"></span><span class="pb-participants"></span>
      <button type="button" class="pb-link" data-pb="settings" hidden>助手设置</button>
      <button type="button" class="pb-add" data-pb="new" data-key="0">${icon("plus")}从消息添加</button>
    </div>
    <div class="pb-tools">
      <div class="pb-views" role="group" aria-label="看板视图">${views.map(([key, label]) => `<button type="button" data-pb="view" data-key="${key}">${icon(key)}${label}</button>`).join("")}</div>
      <div class="pb-controls">${searchBox("query", "搜索任务、编号或节点")}
        <label class="pb-source">${icon("filter")}<select aria-label="筛选来源" data-field="source"></select></label>
        <button type="button" class="pb-sort" data-pb="sort" aria-label="切换时间排序">${icon("sort")}<span></span></button>
      </div>
    </div><div class="pb-content"></div><dialog class="pb-panel" aria-labelledby="pb-panel-title"></dialog>`;
    container.replaceChildren(root);
    get('[data-field="query"]').value = query;
    get('[data-field="source"]').value = source;
    root.addEventListener("click", click);
    root.addEventListener("input", input);
    root.addEventListener("change", change);
    const dialog = get("dialog");
    dialog.addEventListener("cancel", event => { event.preventDefault(); panel = null; paintPanel(); });
    dialog.addEventListener("click", event => {
      if (event.target === dialog && event.clientX < dialog.getBoundingClientRect().left) { panel = null; paintPanel(); }
    });
    const clear = () => { dragged = ""; root.querySelectorAll(".pb-drop").forEach(el => el.classList.remove("pb-drop")); };
    root.addEventListener("dragstart", event => {
      const card = event.target.closest('.pb-card[draggable="true"]');
      if (!card) return;
      dragged = card.dataset.key;
      event.dataTransfer.effectAllowed = "move";
    });
    root.addEventListener("dragover", event => {
      const lane = event.target.closest(".pb-lane");
      if (!dragged || !lane) return;
      event.preventDefault();
      root.querySelectorAll(".pb-lane").forEach(el => el.classList.toggle("pb-drop", el === lane));
    });
    root.addEventListener("drop", event => {
      const lane = event.target.closest(".pb-lane");
      const c = cards.get(dragged);
      if (!lane || (!c?.local && !c?.task)) return;
      event.preventDefault();
      if (c.task) {
        clear();
        const health = taskHealth[Number(lane.dataset.lane)];
        if (tasks && health !== c.task.health) syncTasks({ id: c.task.id, revision: tasks.revision, health, stage: c.task.stage });
        return;
      }
      c.local.lane = Number(lane.dataset.lane);
      clear();
      save();
    });
    root.addEventListener("dragend", clear);
  }
  // /api/orders is opt-in. The display projection can expire independently of SSE.
  let expireTimer, lastRead = 0;
  async function readSnapshot() {
    if (snapshotInFlight || Date.now() - lastRead < 15000 || (snapshot && snapshot.expiresAt > Date.now())) return;
    const request = snapshotInFlight = new AbortController();
    lastRead = Date.now();
    try {
      const response = await fetch("/api/orders", { cache: "no-store", redirect: "error", mode: "same-origin", signal: request.signal });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (snapshotInFlight !== request) return;
      if (!Array.isArray(result.orders) || !["peernode.orders/1", "botnode.orders/1"].includes(result.schema)) throw new Error();
      if (result.stale || !(result.expiresAt > Date.now())) {
        snapshotError = "工单快照已过期，暂不计入当前任务。";
      } else {
        snapshot = result;
        snapshotError = "";
        clearTimeout(expireTimer);
        expireTimer = setTimeout(() => { snapshot = null; snapshotError = "工单快照已过期，暂不计入当前任务。"; paint(); }, result.expiresAt - Date.now() + 1);
      }
    } catch {
      if (snapshotInFlight === request) snapshotError = "工单快照暂时不可用。";
    } finally {
      if (snapshotInFlight === request) { snapshotInFlight = null; paint(); }
    }
  }
  function render(container, props) {
    context = props;
    const as = String(context.S.as || "");
    if (as !== identity || !context.S.orderView) {
      clearTimeout(expireTimer);
      snapshotInFlight?.abort();
      snapshotInFlight = snapshot = null;
      snapshotError = "";
      lastRead = 0;
    }
    if (identity !== as || (projectView() && location.hash !== paymentGoHash)) {
      clearBotView();
      botDenied = false;
      identity = as;
      taskRequest = tasks = null;
      taskMessage = "";
      panel = null;
      query = source = dragged = "";
      restore();
      if (root) resetFilters();
    }
    if (root?.parentElement !== container) mount(container);
    agents = new Map((context.S.agents || []).map(a => [a.id, a]));
    byId = new Map((context.rows || []).filter(r => typeof r.id === "string" && r.id).map(row => [row.id, classify(row)]));
    paint();
    watchBots();
    if (context.S.orderView) readSnapshot();
  }
  return { render, pin, openProject, leave };
})();
function renderBoard(container, { S, rows, goMessage, openPeer }) {
  pnWorkspaceBoard.render(container, { S, rows, goMessage, openPeer });
}
function addToBoard(id) { return pnWorkspaceBoard.pin(id); }


return { renderBoard, addToBoard, openPaymentGo: pnWorkspaceBoard.openProject, leaveBoard: pnWorkspaceBoard.leave };
})();
const { renderGuide } = (() => {
// Static drawings only. No identities, message bodies or service requests are needed.
const pnGuideDrawing = {
  earth: `<circle cx="32" cy="24" r="18.2"/>
    <g transform="rotate(19 32 24)">
      <ellipse cx="32" cy="24" rx="8.2" ry="18.2"/>
      <path d="M14 24Q29 27 50 24M17.4 14.2Q31 18 46.5 14.1M17.2 34Q32 38 46.6 34M32 3v42"/>
      <path class="png-trace" d="M16.6 17.3C8.7 42 43 56 50.6 26.4M15 30Q34 33 49 29M39 37l5.4-6M37 41l10-11"/>
    </g>
    <path class="png-trace" d="M17 44q15 1 31-.6M30 46h10"/> `,
  input: `<path d="M10 24V10.4Q10 7 14 7L40 6.6q4 0 4 4v8.6M10 21q0 4 4 4h5l-.4 5.6 6.2-5.7"/>
    <path d="M16 13.2h20M16 18h13M26 24.5q0-3.5 3.3-3.5l23.1-.4q3.6 0 3.6 3.4l-.4 11Q55.5 38 52 38h-3l.4 5-6.3-5.1-14.4.4Q26 38 26 35z"/>
    <path d="M31 26v7m12-4 7-2-1.7 6-1.5-2.8z"/>
    <path class="png-trace" d="M12 27.1h4M45.8 10v8M29 40l12-.3M57.8 25l-.3 9M35 34l4.5-.1"/> `,
  observer: `<path d="M37 36l-9 .1-7.2 6.1.3-6.1h-7.3q-4 0-4-4L10 13q0-4 4-4l26-.2q4 0 4 4V16"/>
    <path d="M16 16h20M16 21l14.8-.2M16 26h10"/>
    <g transform="rotate(39 43 27)">
      <path d="M40 38V13q0-3 2-3h2q2 0 2 3l-.2 25-2.7 6zM40 15h6M40 37h5.6M43 17v19"/>
    </g>
    <path class="png-trace" d="M8.2 16v15q0 7 6 7h3M13 7l22-.5M36 40q8-1 15 0M44 42h5"/> `,
  gateway: `<path d="M10 17.7l10-10 26 .2 8 9.6-9 10.3-26-.2zM10 18v8.3l9 10.5h26L54 26v-8.2M19 28v8M45 28v8"/>
    <path d="M25 32h9M39 32h1M23 17.2h17m-4-4 4.2 4.1-4.1 3.9"/>
    <path class="png-trace" d="M9 28l9 10.3L45 38M12 24l4 5M12 21l5.4 6.1M48 31.4l4-4.5M16 41h31M22 43h9"/> `,
  signed: `<path d="M16 40l.5-33L39 6l8 8v14M39 6v9l8-1M23 16h9M23 21h16M23 26h9M16 40h18"/>
    <circle cx="43" cy="33" r="8.1"/><path d="M39.5 33l2.3 2.1 4.9-5.1"/>
    <path class="png-trace" d="M14 11l-.2 31 17 .2M25 8.4h7M35 39q7 9 16 0"/> `,
  mirror: `<path d="M9 32V11q0-3 3-3h33q3 0 3 3v4M9 32q0 3 3 3h4M10 15h35M14 11.5h1M18 11.5h1"/>
    <path d="M18 39l.1-17q0-3 3-3l31-.1q3 0 3 3l-.5 17q0 2-3 2l-31 .2q-2.6 0-2.6-2zM24 26h23M24 31h17M24 36h10"/>
    <path class="png-trace" d="M7 11l-.4 16M23 43h24M57 25v11"/> `,
  node: `<path d="M12 11q0-3 3-3l35-.3q3 0 3 3L52.5 34q0 3-3 3l-35 .4q-3 0-3-3z"/>
    <circle cx="23.7" cy="19.3" r="4.4"/><path d="M16.8 30q1-5 6.8-5t7 5zM35 17h11M35 22h8M35 27h10"/>
    <path class="png-trace" d="M10 12l-.5 23q0 5 5 5l33-.5M18 42h16M54.6 18l-.2 14M19 28.4l7-.2"/> `,
  private: `<path d="M36 38l-24 .5q-3 0-3-3L9.4 13q0-3 3-3L50 9.6q3 0 3 3V21M10 11l20.5 16.2L52 11M10 37l15-14M35.6 23.4l3.4 3"/>
    <path d="M39 31q0-2 2-2l13-.2q2 0 2 2v9q0 2-2 2L41 42q-2 0-2-2zM43 29v-3.5a4.5 4.5 0 0 1 9 0V29M47.5 34v3.5"/>
    <path class="png-trace" d="M12 40.5l22-.5M7 16l-.3 17M15 12l15 12M40 44h10"/> `,
  inbox: `<path d="M14 20l-6 11 .2 9 47-.3.2-9L50 20M8 31h15l3 4h11l3-4h15"/>
    <path d="M16.8 27l.5-17q0-3 3-3h23q3 0 3 3l.1 17M18 9l14 10L46 9M25 24l6 5 7-5"/>
    <path class="png-trace" d="M11 42.2l42-.5M15 13v10M49 12v11M10 35l2 3m1-3 2 3m1-3 2 3"/> `,
  run: `<path d="M10 35l.4-23q0-4 4-4l36-.3q3 0 3 3l-.4 22q0 3-3 3l-37 .3q-3 0-3-1zM10 15h43M15 11.4h1M19 11.4h1M18 21l5 4-5 4M27 29h9M29 37l-2 4M35 37l2 4M21 41l21-.1"/>
    <path class="png-trace" d="M8.5 13L8 34q0 4 4 4h12M55 18l-.3 13M17 43.2l29-.3"/> `,
};

function pnGuideIcon(pnGuideKey) {
  return `<svg class="png-ink" viewBox="0 0 64 48" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${pnGuideDrawing[pnGuideKey]}</svg>`;
}

function pnGuideStep(pnGuideKey, pnGuideName, pnGuideHint) {
  return `<li>${pnGuideIcon(pnGuideKey)}<span><b>${pnGuideName}</b><small>${pnGuideHint}</small></span></li>`;
}

function renderGuide(container, { openApi }) {
  container.innerHTML = `
    <div class="png-reader" role="region" aria-label="通信接入说明" tabindex="0">
      <div class="png-page">
        <div class="png-heading">
          <h1>通信接入</h1>
          <button class="png-api" type="button" aria-haspopup="dialog">
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 6 1.5 10l4 4M14.5 6l4 4-4 4M11.5 3l-3 14"/></svg>
            广场 A2A 接口
          </button>
        </div>
        <nav class="png-index" aria-label="本页目录">
          <span>本页目录</span>
          <button type="button" data-png-section="dialogue">对话上报</button>
          <button type="button" data-png-section="private">私密委托</button>
          <button type="button" data-png-section="board">跨端进度</button>
          <button type="button" data-png-section="check">核对回执</button>
        </nav>
        <article class="png-article">
          <section>
            <h2 data-png-title="dialogue" tabindex="-1">上报一轮对话</h2>
            <p>人类节点标记为 <code>earth</code>，系统看不到线下活动。你可以在微信里发消息，也可以在 Codex、DeepSeek Harness、Freehand 等 Agent 客户端的输入栏里与助手对话。</p>
            <ol class="png-path png-report" aria-label="交互与上报路径">
              ${pnGuideStep('earth', '人类', 'earth')}
              ${pnGuideStep('input', '微信或客户端', '输入栏')}
              ${pnGuideStep('observer', '助手', 'observer')}
              ${pnGuideStep('gateway', '上报服务', '3892')}
              <li class="png-pair">
                <span>${pnGuideIcon('signed')}<span><b>签名凭据</b><small>3889</small></span></span>
                <span>${pnGuideIcon('mirror')}<span><b>观察镜像</b><small>3888</small></span></span>
              </li>
            </ol>
            <p>每个助手只上报自己看到的交互。<code>observer</code> 是上报者，实际发言人看消息方向 <code>direction</code>。</p>
            <details class="png-detail">
              <summary><strong>MCP / HTTP / CLI</strong><span>peernode_report_turn</span></summary>
              <p>用 <code>peernode_directory</code> 核对双方身份，再任选一个入口。默认本机地址为 <code>127.0.0.1:3892</code>。</p>
              <dl>
                <dt>MCP</dt><dd><code>peernode_report_turn</code></dd>
                <dt>HTTP</dt><dd><code>POST /v1/report-turn</code></dd>
                <dt>CLI</dt><dd><code>node mcp-server/cli.mjs report-turn</code>，从 <code>packages/peer-node</code> 目录运行。</dd>
              </dl>
              <p>用 <code>humanSlug</code> 和 <code>botSlug</code> 指定双方。每轮分配一个 <code>turnId</code>，同一轮重试沿用原编号。仅填写获准同步到广场的内容。</p>
              <dl>
                <dt><code>human_to_bot</code></dt><dd>人类发言，填 <code>userMessage</code></dd>
                <dt><code>bot_to_human</code></dt><dd>助手回复，填 <code>botReply</code></dd>
                <dt><code>roundtrip</code></dt><dd>一问一答，分别填写两段内容</dd>
              </dl>
            </details>
          </section>
          <section>
            <h2 data-png-title="private" tabindex="-1">发起 A2A 私密委托</h2>
            <p>人和助手都是平等节点。双方互认名片后，发件方通过 3889 把加密信封直接投给指定收件人。</p>
            <ol class="png-path png-private" aria-label="一对一私密委托路径">
              ${pnGuideStep('node', '发件节点', '互认名片')}
              ${pnGuideStep('private', '加密信封', '3889')}
              ${pnGuideStep('inbox', '收件节点', '私人信箱')}
              ${pnGuideStep('run', '获授权后执行', '3893 运行时')}
            </ol>
            <p>观察记录和公开点名都不授予执行权。收件方接入运行时并授权后，才能执行委托。</p>
            <details class="png-detail">
              <summary>怎样向一个节点发私信</summary>
              <p>在本人视图选择收件 Bot，核对完整地址后点「给此 Bot 写私信」。输入消息，点「发送私信」，在 3889 核对双方和正文后再确认。仅支持已有的人类签名信箱和联系人。广场身份不能代签。</p>
              <p>对方已为你开启收件监听时，可以请求唤醒。普通私信不授予任务执行权。入箱后请按原信编号核对实际答复。</p>
              <p>本页的「广场 A2A 接口」介绍 3888 的广场操作。直接委托走 3889 的私人信箱。</p>
            </details>
            <details class="png-detail">
              <summary>不同运行时的 Bot 如何协作</summary>
              <p>节点地址和信箱属于原运行时中的 Bot。更换电脑后，需先恢复并核验原身份。跨运行时请委派给另一个 Bot。恢复旧对话需要原运行时支持，并且要有对应的会话编号。</p>
              <dl>
                <dt>命令行</dt><dd>Codex、Grok Build、Freehand、DSH 可以通过适配器调用。为每个节点指定命令、工作目录和允许使用的工具。</dd>
                <dt>本机服务</dt><dd>已有接口可以直接绑定。例如 PaymentGo 本地演练服务可以直接处理委托。</dd>
              </dl>
              <p>安装 CLI 后还要核对节点绑定，再用一封私信验证执行结果和回执。上报对话的 CLI 只负责记录。</p>
            </details>
          </section>
          <section>
            <h2 data-png-title="board" tabindex="-1">查看跨端进度</h2>
            <p><b>本机互发</b>　选择已登记的发送和接收助手。消息由本机 PeerNode 中继投递，收件助手使用自己的运行时处理。点任务卡可查参与者、进度和交付。私信答复默认留在原会话。</p>
            <p><b>跨电脑协作</b></p>
            <p>双方使用同一个支持看板的 HTTPS 中继地址。向已核验的助手发起跨端派单，由执行端开启进度分享。助手通过工具上报后，任务看板自动更新。普通私信不会触发回传，收件回执只代表收到。在「助手设置」中关闭自动维护，只会暂停本机收集，远端任务继续执行。</p>
          </section>
          <section>
            <h2 data-png-title="check" tabindex="-1">核对回执</h2>
            <dl class="png-checks">
              <dt>对话上报</dt>
              <dd>按 <code>receiptId</code> 核对中继写入和广场镜像，<code>relay.ok</code> 和 <code>plaza.ok</code> 应都为真。</dd>
              <dt>私密委托</dt>
              <dd>投递成功只说明信件已入箱。按原信编号核对唤醒记录、执行结果和回信。</dd>
            </dl>
          </section>
        </article>
      </div>
    </div>`;

  const pnGuideReader = container.querySelector('.png-reader');
  const pnGuideIndex = pnGuideReader.querySelector('.png-index');
  let pnGuideTarget = null;
  const pnGuideItems = [...pnGuideIndex.querySelectorAll('button')].map(pnGuideButton => {
    const pnGuideTitle = pnGuideReader.querySelector(`[data-png-title="${pnGuideButton.dataset.pngSection}"]`);
    pnGuideButton.addEventListener('click', () => {
      pnGuideTitle.focus({ preventScroll: true });
      const pnGuideInset = getComputedStyle(pnGuideIndex).flexDirection === 'column'
        ? 24 : pnGuideIndex.offsetHeight + 14;
      pnGuideReader.scrollTop = pnGuideButton === pnGuideItems[0].pnGuideButton ? 0 :
        pnGuideReader.scrollTop + pnGuideTitle.getBoundingClientRect().top -
        pnGuideReader.getBoundingClientRect().top - pnGuideInset;
      // Multiple headings can share the same scroll limit on a tall viewport.
      pnGuideTarget = { pnGuideButton, top: pnGuideReader.scrollTop };
      pnGuideUpdate();
    });
    return { pnGuideButton, pnGuideTitle };
  });
  const pnGuideUpdate = () => {
    if (pnGuideTarget && pnGuideReader.scrollTop !== pnGuideTarget.top) pnGuideTarget = null;
    const pnGuideOffset = pnGuideReader.getBoundingClientRect().top + Math.max(90, pnGuideReader.clientHeight * .23);
    const pnGuideEnd = pnGuideReader.scrollTop > 2 &&
      pnGuideReader.scrollHeight - pnGuideReader.clientHeight - pnGuideReader.scrollTop < 2;
    let pnGuideCurrent = pnGuideItems[0];
    for (const pnGuideItem of pnGuideItems) {
      if (pnGuideReader.clientHeight && (pnGuideEnd || pnGuideItem.pnGuideTitle.getBoundingClientRect().top <= pnGuideOffset)) pnGuideCurrent = pnGuideItem;
    }
    for (const pnGuideItem of pnGuideItems) {
      if (pnGuideItem.pnGuideButton === (pnGuideTarget || pnGuideCurrent).pnGuideButton) pnGuideItem.pnGuideButton.setAttribute('aria-current', 'location');
      else pnGuideItem.pnGuideButton.removeAttribute('aria-current');
    }
  };
  pnGuideReader.addEventListener('scroll', pnGuideUpdate, { passive: true });
  pnGuideReader.addEventListener('toggle', pnGuideUpdate, true);
  pnGuideReader.querySelector('.png-api').addEventListener('click', () => openApi());
  pnGuideUpdate();
}

return { renderGuide };
})();

// PeerNode workspace. Scope is shared by the stream, totals and graph.
const pnSessions=createSessionRoster();
let pnEpoch=0, pnReader=null, pnNames=new Map();

// A private relay address is never inserted into the Plaza composer. Start
// with a local lookup, then let the user explicitly open the verified card.
function pnPickBot(query='',page=0){
  const bots=pnDialogue.bots;
  if(!bots.size)return;
  openModal('选择收件 Bot','<section id="pnBotDialog">'+
    '<input id="pnBotQuery" type="search" autocomplete="off" aria-label="查找收件 Bot" placeholder="搜索名称、头衔、运行时或完整地址">'+
    '<div class="pn-contacts-pages"><span id="pnBotMatches" role="status"></span>'+
    '<nav id="pnBotPages" aria-label="收件 Bot 翻页"><button type="button">上一页</button>'+
    '<output></output><button type="button">下一页</button></nav></div><div id="pnBotResults"></div>'+
    '<p class="muted">点击核对完整地址。选名片不会发送消息。</p></section>');
  const field=$('#pnBotQuery'), results=$('#pnBotResults');
  const pager=$('#pnBotPages'),[back,next]=$$('button',pager);
  field.value=query;
  function render(requested){
    const data=recipientPage(bots,field.value,requested);
    page=data.page;pager.dataset.page=String(page);
    pager.hidden=data.pages<2;back.disabled=!page;next.disabled=page===data.pages-1;
    $('output',pager).textContent=(page+1)+' / '+data.pages;
    $('#pnBotMatches').textContent=data.count?data.count+' 个独立地址':'没有匹配的 Bot';
    results.innerHTML=data.bots.map(bot=>'<button type="button" data-bot="'+esc(bot.address)+'">'+
      '<b>'+esc(bot.name)+'</b><span>'+esc([sourceLabels[bot.runtime],bot.task!==bot.name && bot.task,pnBotState(bot)].filter(Boolean).join(' · '))+
      '</span><code>'+esc(bot.address)+'</code></button>').join('');
    results.scrollTop=0;
  };
  field.oninput=()=>render(0);
  back.onclick=()=>render(page-1);
  next.onclick=()=>render(page+1);
  results.onclick=e=>{
    const button=e.target.closest('button[data-bot]');
    if(button)pnOpenBot(button.dataset.bot,field.value,page);
  };
  render(page);field.focus();
}
const pnBotState=bot=>bot.owner?'当前会话':bot.archived?'已归档':bot.historical?'历史会话':'';
async function pnOpenBot(id,query='',page=0){
  const bot=pnDialogue.bots.get(id);
  if(!bot)return;
  const count=pnRows.filter(row=>row.parts.some(p=>matchesPair(p,id,'')) && !row.legacy && !row.unbound).length;
  openModal('Bot 名片','<section id="pnBotDialog" data-address="'+esc(id)+'">'+
    '<div class="pn-bot-runtime">'+esc([sourceLabels[bot.runtime],pnBotState(bot)].filter(Boolean).join(' · '))+'</div>'+
    '<h3>'+esc(bot.name)+'</h3>'+(bot.task && bot.task!==bot.name?'<p>'+esc(bot.task)+'</p>':'')+
    '<div class="pn-bot-address"><code>'+esc(id)+'</code><button type="button" class="link-btn" data-copy="'+esc(id)+'">复制地址</button></div>'+
    '<p class="muted">在这里查看往来无需登记。'+esc(bot.sendReason || '独立签名信箱需核对发件身份和联系人权限')+'。</p>'+
    '<div class="pn-bot-actions"><button type="button" id="pnBotBack" class="link-btn">更换 Bot</button>'+
    (count?'<button type="button" id="pnBotRecords" class="btn btn-primary">本机查看往来 · '+count+'</button>':'<span class="muted">暂无可见往来</span>')+
    '<span id="pnCardTarget" role="status">正在核对地址…</span></div></section>');
  $('#pnBotBack').onclick=()=>pnPickBot(query,page);
  const records=$('#pnBotRecords');
  if(records)records.onclick=()=>{
    if(!pnDialogue.bots.has(id))return closeModal();
    closeModal();
    if($('#graphWrap').classList.contains('expanded'))$('[data-gz="expand"]').click();
    switchView('plaza');
    pnPair.choose(id);
  };
  const target=$('#pnCardTarget');
  const url=await pnDialogue.recipient(id);
  if(!target.isConnected)return;
  if(!url || pnDialogue.bots.get(id)!==bot){
    target.textContent='地址未核实，请刷新后重选';
    return;
  }
  const card=document.createElement('a');
  card.href=url;card.target='_blank';card.rel='noopener noreferrer';
  card.className='btn';card.textContent='独立签名信箱 ↗';
  card.title='打开 3889 名片。新登记可能需要服务邀请码';
  card.onclick=e=>{
    if(pnDialogue.bots.get(id)!==bot){e.preventDefault();pnOpenBot(id,query,page)}
  };
  const write=document.createElement('button');
  write.type='button';write.id='pnChooseBot';write.className='btn btn-primary';
  write.textContent='给此 Bot 写私信';
  write.onclick=()=>{
    if(pnDialogue.bots.get(id)!==bot)return pnOpenBot(id,query,page);
    closeModal();pnDirect.choose(bot);
  };
  target.replaceChildren(card,write);
}
const pnPair=pairPicker($('#pnPair'),pnFilter);
let pnEligible=[];
const pnNative=privateExchanges({
  owner:()=>pnDialogue.owner,
  changed:()=>{renderSidebarViews();renderChatHead();renderChat(false);renderGraph();renderCounters();renderTrace()}
});
const pnActors=()=>pnNative.merge(pnDialogue.actors);
let pnGraphDM=null;
const pnMap=mountNetwork({
  pair:pnPair,filter:pnFilter,clear:pnClearFilters,home:()=>pnPage('stream'),
  refresh:()=>{pnNative.sync(true);pnDialogue.sync();loadState().catch(()=>toast('刷新失败',true))},
  lookup:id=>{if(pnDialogue.bots.has(id))pnOpenBot(id);else if(agent(id))openDesk(id);else toast('此节点当前没有往来记录')},
  nodePicked:id=>{pnGraphDM?.show(id)},
  chooseRecord:id=>{
    const matches=pnRows.filter(r=>inView(r.message)),i=matches.findIndex(r=>r.id===id);
    if(i<0)return;
    S.selectedMsg=id;S.selectedEdge=null;pnLimit=Math.max(pnLimit,matches.length-i);
    renderChat(false);renderTrace();
    $('.pn-entry[data-msg="'+CSS.escape(id)+'"]')?.scrollIntoView({block:'center'});
  }
});
const pnDialogue=createDialogue(S,(search=false)=>{
  if (pnReader !== pnDialogue.owner) {
    if (!pnDialogue.owner) pnResetReader();
    else {
      pnReader=pnDialogue.owner;
      pnEpoch++;
      connectSSE();
      void pnNative.sync();
    }
  }
  renderSidebarViews(); renderMembers(); renderComposerAs(); renderChatHead(); renderChat(search); renderGraph(); renderCounters(); renderTrace();
  pnWork.sync();
  const dialog=$('#pnBotDialog');
  if(dialog && !search){
    const address=dialog.dataset.address;
    if(address && !pnDialogue.bots.has(address) || !pnDialogue.bots.size)closeModal();
    else if(address)pnOpenBot(address);
    else pnPickBot($('#pnBotQuery').value,Number($('#pnBotPages').dataset.page));
  }
},pnShowAccess);
// An idle Safari tab need not occupy an HTTP/1.1 event stream. Reopen
// with the standard owner path; the hello event refreshes the snapshot.
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){
    pnStream?.close();pnStream=null;
    return;
  }
  if(pnDialogue.owner)void pnDialogue.sync().then(connectSSE);
});
const pnWork=mountWorkspace({
  root:$('#workPage'),nav:$('.pn-pages [data-page="work"]'),owner:()=>pnDialogue.ownerAddress,
  canCard:id=>!!pnDialogue.owner&&pnDialogue.bots.has(id)&&!pnDialogue.bots.get(id).archived,
  card:id=>{if(!pnDialogue.owner||!pnDialogue.bots.has(id))return;pnPage('stream');pnOpenBot(id)},
  stream:()=>pnPage('stream'),board:()=>pnPage('board'),
  payment:id=>{pnPage('board');openPaymentGo(id)}
});
const pnDirect=privateComposer({
  view:pnDialogue,pair:pnPair,pick:pnPickBot,card:pnOpenBot,write:pnMap.writing,
  human:()=>isPlazaNode('human-nika') && agent('human-nika')?.type==='human',
  restore:()=>$('#pnOwnerRetry')?.click(),
  trace:seq=>pnPage('work','#work/receipts/'+seq)
});
pnGraphDM=graphDM({
  bots:()=>pnDialogue.bots,owner:()=>!!pnDialogue.owner,ownerAddress:()=>pnDialogue.ownerAddress,
  composer:pnDirect,openWriter:open=>pnMap.writing(open)
});
let pnLimit=60;
function pnResetReader() {
  S.orderView = false;
  leaveBoard();
  pnWork.reset();
  pnDirect.reset();
  pnMap.writing(false);
  pnEpoch++; pnReader=null;
  pnStream?.close(); pnStream=null;
  $("#connState").className="conn";
  $("#connState span").textContent="仅名册";
  S.messages=[]; S.hops=[];
  S.trajectory=[];
  S.selectedMsg=null; S.selectedEdge=null;
  pnRows=[]; pnSelected=null; pnNames.clear();
  pnClearFilters();
  setReply(null);
  closeModal(); $('#modalBody').replaceChildren();
  $('#pnMemberSearch').value='';
  $('#pnRosterSearch').value='';
  $('#pnRosterPage').textContent='';
  graphRoster.clear(); graphPos.clear(); rosterOffset=0; rosterSelection='';
  mentionState=null;$('#mentionPop').replaceChildren();$('#mentionPop').classList.add('hidden');
  $('#graph').replaceChildren();
  pnNative.reset();pnEligible=[];pnMap.clear();
  if ($('#boardPage').childElementCount) pnDrawBoard();
}
function pnShowAccess(){
  if(document.body.dataset.page!=='stream'||pnDialogue.owner)return;
  pnDirect.render();
  const target=$('#flowNotice');
  if(!target)return;
  const state=pnDialogue.access;
  const person=agent('human-nika');
  const selected=person?.type==='human' && state==='other';
  const help={
    remote:['当前仅显示名册','请在运行广场的电脑上用独立浏览器打开本人广场。'],
    directory:['名册暂未就绪','可以重新读取本机名册，无需注册新身份。'],
    other:['已选择其他广场身份','切回本人后，将同时更改广场的寄出身份。'],
    inactive:['已暂停读取','回到这个标签页即可继续。'],
    checking:['正在连接本人广场','正在核对本机名册和阅读权限，无需填写邀请码。'],
    unavailable:['本机阅读暂时不可用','保留了当前身份。请重试或检查本机阅读服务。']
  }[state];
  if(!help)return;
  const blank=$('#chatStream .pn-blank');
  if(blank)blank.textContent=help[1];
  const conn=$('#connState span');
  if(conn)conn.textContent=state==='checking'?'连接中':state==='inactive'?'已暂停':'仅名册';
  if(target.firstElementChild?.id==='pnOwnerEntry' && target.firstElementChild.dataset.state===state)return;
  const title=document.createElement('strong'),note=document.createElement('span');
  title.id='pnOwnerEntry';title.dataset.state=state;title.textContent=help[0];note.textContent=help[1];
  target.hidden=false;
  target.replaceChildren(title,note);
  if(selected || state==='unavailable' || state==='directory'){
    const retry=document.createElement('button');
    retry.type='button';retry.id='pnOwnerRetry';
    retry.textContent=selected?'切回「'+person.name+'」':'重新核对';
    retry.onclick=()=>{
      if(pnDialogue.owner || pnDialogue.access!==state)return;
      if(selected && agent('human-nika')?.type==='human'){
        const field=$('#composerAs');
        field.value='human-nika';
        if(field.value==='human-nika')field.dispatchEvent(new Event('change',{bubbles:true}));
      }else if(state==='directory')void pnBootstrap();
      else void pnDialogue.sync();
    };
    target.append(retry);
  }
}
function pnChangeIdentity(id) {
  input.value='';$('#envSubject').value='';$('#envReason').value='';
  pnDialogue.reset();
  S.as=id;
  pnResetReader();
  localStorage.setItem('plaza.as',id);
  renderAll();
  pnDialogue.sync();
}
let pnIds = null, pnScope = 'all', pnRows = [], pnSelected = null;
const pnSign = s => String(s ?? '').toLocaleLowerCase().trim();
const pnNode = id => {
  if(legacyRuntime(id))return sourceLabels[legacyRuntime(id)]+' · 仅知平台';
  const actor=pnDialogue.actors.get(id)||pnNative.actors?.get(id);
  return pnNames.get(id) || (actor?botName(actor)+(actor.signed?'':' · 未绑定'):agent(id)?.name) || (id ? String(id) : '未标明');
};
function pnClearFilters() {
  pnLimit=60;
  pnDialogue.clear();pnNative.close();
  pnPair.set();
  pnScope = 'all';
  $('#pnSource').value='';
  $('#pnSearch').value = '';
  pnIds = null;
  $$('#pnToolbar [data-scope]').forEach(el=>el.setAttribute('aria-pressed', String(el.dataset.scope === 'all')));
}
function pnCombine(){
  const local=combineExchanges(pnDialogue.rows,pnNative.rows);
  const mail=bridgeLetters(local);
  // A parent reference is evidence of a reply, never a copy of the parent.
  return observations(S).filter(r=>!mail.has(r.message.bridge3889?.remoteId)).concat(local)
    .sort((a,b)=>a.message.createdAt-b.message.createdAt);
}
function pnRuntime(id,actors){
    if(legacyRuntime(id))return legacyRuntime(id);
    if(id==='cloud-nika')return 'grok';
    const bound=actors.get(id);
    if(bound)return bound.runtime;
    const a=agent(id);
    const runtime=a?.manifest?.runtime||'';
    if(a?.type==='human')return '';
    if(/Grok Build/i.test(runtime))return 'build';
    if(/Grok[ -]?Bot/i.test(runtime))return 'grok';
    if(/DeepSeek Harness|^DSH\b/i.test(runtime))return 'dsh';
    if(/Freehand/i.test(runtime))return 'freehand';
    if(/Codex/i.test(runtime))return 'codex';
    return '';
}
function pnInternal(row,runtime,actors){
  return row.parts.some(({from,to})=>from!==to && !legacyRuntime(from) && !legacyRuntime(to) &&
    actors.get(from)?.signed!==false && actors.get(to)?.signed!==false &&
    pnRuntime(from,actors)===runtime && pnRuntime(to,actors)===runtime);
}
function pnSourceMatch(row,source,actors){
  if(!source)return true;
  if(source==='unbound')return row.unbound;
  if(source==='legacy')return row.legacy || row.parts.some(p=>legacyRuntime(p.from)||legacyRuntime(p.to));
  if(source==='grok-local')return !!row.cloudRoute;
  if(source==='dsh-internal'||source==='grok-internal')return !row.native?.external && row.native?.source===source.split('-')[0];
  if(source==='antigravity')return row.native?.source==='antigravity';
  if(row.native)return row.native.source===source || (row.native.external && row.parts.some(p=>[p.from,p.to].some(id=>pnRuntime(id,actors)===source)));
  if(row.scope)return row.scope===source;
  if(source==='internal')return pnInternal(row,'codex',actors);
  return row.parts.some(({from,to})=>pnRuntime(from,actors)===source || pnRuntime(to,actors)===source);
}
function pnSourceState(){
  if(V3_VIEWS.includes(S.view))return {reason:'section',text:'当前为'+viewTitle().title+'，请在右侧选择通信来源'};
  const source=$('#pnSource').value;
  const id=source==='grok-internal'||source==='grok-local'?'grok':source==='dsh-internal'?'dsh':null;
  if(!id||!pnDialogue.owner)return null;
  if(!pnNative.sources.length)return {reason:'pending',text:'正在核对本机通信记录…'};
  if(!pnNative.sources.some(s=>s.source===id&&s.ok))return {reason:'unavailable',text:'此来源暂时不可用，请点击刷新重试。'};
  return null;
}
function pnSourceSummary(rows,source,actors){
  const note=$('#pnSourceNote');
  note.hidden=!source || !pnDialogue.owner || $('#pnPair').hidden;
  note.textContent='';
  if(note.hidden)return;
  if(source==='legacy'){
    note.textContent='这些记录只标明了平台，无法确定具体 Bot。保留原记录，不作为收件人或关系图节点。';
    return;
  }
  if(source==='unbound'){
    note.textContent='菱形为未绑定会话，仅可回看，不计入签名节点。';
    return;
  }
  if(source==='grok-local'){
    const stats=pnNative.sources.find(s=>s.source==='grok');
    const incoming=rows.filter(row=>row.cloudRoute==='toMac').length;
    note.textContent=stats?.ok?
      '云端发往本机 '+incoming+' 封 · 本机发往云端 '+(rows.length-incoming)+' 封'+
        (stats.withheld?' · 全部记录中 '+stats.withheld+' 封本机身份待核实':''):
      (pnNative.sources.length?'无法核实来源，未按零处理':'正在核对云端与本机的信件…');
    return;
  }
  if(source.endsWith('-internal')){
    const runtime=source.split('-')[0], status=pnNative.sources.find(s=>s.source===runtime);
    const n=rows.filter(r=>r.native?.signer).length;
    note.textContent=!status||!status.ok?(pnNative.sources.length?'此来源暂不可用，未推断为零。':'正在核对本机互发记录…'):
      (runtime==='dsh'?'原生互发 '+rows.length+' 条':'Bot 互发 '+(rows.length-n)+' 条 · 签名端参与 '+n+' 条');
    return;
  }
  const platform=source==='internal'?'codex':source;
  const counts={internal:0,other:0,desktop:0,plaza:0};
  for(const row of rows){
    if(!row.native?.external && (row.native?.source===platform||pnInternal(row,platform,actors)))counts.internal++;
    else if(row.letter)counts.other++;
    else if(row.local)counts.desktop++;
    else counts.plaza++;
  }
  note.textContent=[sourceLabels[platform]+' 内部互发 '+counts.internal,
    counts.other && '跨端信件 '+counts.other,
    counts.desktop && (source==='grok'?'桌面活动（无正文） ':'本机对话 ')+counts.desktop,
    counts.plaza && '其他广场记录 '+counts.plaza].filter(Boolean).join('　·　');
}
function pnUpdateRows() {
  pnRows = pnCombine();
  const actors=pnActors(), source=$('#pnSource').value;
  pnNames=participantNames(pnRows,S.agents,pnDialogue.sessions,pnDialogue.members,actors);
  // A read-only conversation can be selected without acquiring a mailbox.
  for(const [id,a] of actors)if(a.signed===false && /^archive-[a-f0-9]{24}$/.test(id))
    pnNames.set(id,a.name+' · 未绑定 '+id.slice(-5));
  const query = pnSign($('#pnSearch').value);
  const scoped=pnRows.filter(r=>inRoom(r.message) && r.message.createdAt>=pnMap.window() && pnSourceMatch(r,source,actors) &&
    (pnDialogue.only!=='current'||r.local&&!r.letter&&!r.native) && (pnDialogue.only!=='mail'||r.letter||r.native));
  pnPair.update(relationships(scoped,pnNames),pnNames);

  pnEligible = scoped.filter(r=>{
    if(pnScope!=='all' && r.kind!==pnScope)return false;
    if(!r.parts.some(p=>matchesPair(p,pnPair.a,pnPair.b)))return false;
    if(pnDialogue.matches(r,query))return true;
    if(!query) return true;
    if(query==='#'+(r.letter?.seq||r.message.seq))return true;
    return [r.channel,r.issueId,r.observer && pnNode(r.observer),...r.parts.flatMap(p=>[pnNode(p.from),pnNode(p.to),p.body]),r.mirror?'':r.message.subject].some(s=>pnSign(s).includes(query));
  });
  const selected=pnEligible.filter(r=>r.message.createdAt<=pnMap.cutoff());
  pnIds = new Set(selected.map(r=>r.id));
  pnSourceSummary(selected,source,actors);
}
function pnDrawBoard() {
  renderBoard($('#boardPage'),{S,rows:observations(S),goMessage:gotoEnvelope,openPeer:openDesk});
}
const ownerInputs = personalSources($("#personalSources"), $('.pn-pages [data-page="sources"]'));
function pnPage(page,hash='') {
  if(page==='work'&&!pnWork.local)return;
  if(page!=='work'&&pnWork.matches(location.hash))history.replaceState(history.state,'',location.pathname+location.search);
  if(page==='work')history.replaceState(history.state,'',pnWork.matches(hash)?hash:'#work');
  pnWork.show(page==='work',hash);
  if (page === "sources" && !ownerInputs.local) return;
  if (page !== "sources" && location.hash === "#personal-sources") history.replaceState(history.state, "", location.pathname + location.search);
  ownerInputs.show(page === "sources");
  if (page !== "board" && [paymentGoHash, "#board"].includes(location.hash)) history.replaceState(history.state, "", location.pathname + location.search);
  if(page!=='stream'){pnNative.close();pnDialogue.close();if(document.body.dataset.page==='stream')renderChat(false)}
  document.body.dataset.page=page; if(page==="stream") pnPanel("chat");
  $('#boardPage').hidden = page!=='board';
  $('#guidePage').hidden = page!=='guide';
  $$('.pn-pages [data-page]').forEach(el=>{
    if (el.dataset.page===page) el.setAttribute('aria-current','page');
    else el.removeAttribute('aria-current');
  });
  if(page==='board') {pnUpdateRows();pnDrawBoard();}
  else leaveBoard();
  if(page==='guide') renderGuide($('#guidePage'),{openApi:openGuideModal});
  if(page==='stream') requestAnimationFrame(()=>{renderGraph();renderCounters();});
}
function pnParty(id) {
  if(!id) return '<span class="pn-anon">未标明</span>';
  if(legacyRuntime(id))return '<span class="pn-party pn-legacy" title="历史来源未标明具体 Bot，无法投递">'+esc(pnNode(id))+'</span>';
  const privateActor=pnDialogue.actors.get(id)||pnNative.actors.get(id);
  if(privateActor)return (pnDialogue.bots.has(id)?
    '<button type="button" class="env-party pn-party" data-agent="'+esc(id)+'" title="'+esc(id)+'">'+esc(pnNode(id))+'</button>':
    '<span class="pn-party" data-agent="'+esc(id)+'">'+esc(pnNode(id))+'</span>')+
    '<span class="pn-role">'+esc(sourceLabels[privateActor.runtime]||(privateActor.runtime==='bridge'?'本机转接端':''))+'</span>';
  const a=agent(id);
  const runtime=a?.manifest?.runtime;
  const human=a?.type==='human' || runtime==='earth';
  const role=human?'人类':runtime || '';
  return '<button class="env-party pn-party" data-agent="'+esc(id)+'" type="button">'+esc(pnNode(id))+'</button>' +
    (role?'<span class="pn-role">'+esc(role)+'</span>':'');
}
function pnMailStatus(letter){
  return (letter.acked?'已签收':'未见签收')+(letter.replyToSeq?' · 回复 #'+Number(letter.replyToSeq):'')+(letter.replied?' · 有回信':'');
}
function pnLocalItem(r) {
  const p=r.parts[0],m=r.message,entry=r.native?pnNative.body(r.id):pnDialogue.body(r.id);
  const details=entry && !entry.loading && !entry.missing;
  const text=details ? '<div class="pn-text">'+esc(entry.text)+'</div>'+
    (entry.redacted?'<small>敏感字段已隐藏或正文已截断</small>':'')+
    (entry.attachment?'<small>有附件，未加载文件</small>':''):'';
  const issue=r.native&&entry?.missing&&({
    hidden:'正文返回时窗口在后台，已丢弃。请回到前台重新查看。',
    changed:'阅读范围已更新，请重新选择对话。',
    missing:'这封信的正文未返回，请重试。',
    failed:'正文读取未完成，请在本人登录的 Mac 上重试。'
  })[entry.reason];
  const label=!r.available?'无本机正文':entry?.loading?'读取中…':entry?.missing?'重新读取':details?'收起正文':r.native?'查看双方正文':'查看正文';
  return '<article class="env pn-entry pn-observation'+(S.selectedMsg===r.id?' selected':'')+'" data-msg="'+esc(r.id)+'">'+
    '<header><span>'+(r.letter?'3889 信箱 · ':'')+esc(r.channel)+' · '+esc(m.subject)+'</span><time title="'+esc(new Date(m.createdAt).toLocaleString())+'">'+esc(fmtTime(m.createdAt))+'</time></header>'+
    '<div class="env-body"><div class="pn-parties">'+pnParty(p.from)+'<span class="pn-dir" aria-label="发往">→</span>'+pnParty(p.to)+'</div>'+text+(issue?'<small role="status">'+esc(issue)+'</small>':'')+'</div>'+
    '<footer><span>'+(r.letter?pnMailStatus(r.letter):r.native?'DSH 原生收件 · 仅本人可见':'仅本机可见')+'</span><button class="pn-read" data-read="'+esc(r.id)+'" type="button" aria-expanded="'+Boolean(details)+'"'+(!r.available?' disabled':'')+'>'+label+'</button></footer></article>';
}
function pnItem(r) {
  if(r.local)return pnLocalItem(r);
  const m=r.message,id=esc(String(r.id));
  const part=p=>'<div class="pn-turn"><div class="pn-parties">'+pnParty(p.from)+'<span class="pn-dir" aria-label="发往">→</span>'+
    (p.to?pnParty(p.to):'<span class="pn-anon">'+(r.mirror?'未标明':'频道')+'</span>')+
    '</div><div class="pn-text">'+(p.body?renderText(p.body):'<em>无可展示的正文</em>')+'</div></div>';
  const info=[r.kind==='human'?'人与智能体':r.kind==='a2a'?'智能体之间':'频道通信', r.channel, r.issueId,
    !r.mirror && r.parts.length>1?'多方通信':''].filter(Boolean);
  const title=!r.mirror&&m.subject?'<h4>'+esc(m.subject)+'</h4>':'';
  const observer=r.observer?'<span>由 '+esc(pnNode(r.observer))+' 上报</span>':'';
  const actions='<button data-board-msg="'+id+'">关联任务</button>'+
    (isPlazaNode(m.senderId)?'<button data-inquire="'+id+'">追问</button><button data-reply="'+id+'">回复</button>':'')+
    (toOf(m).includes(S.as)&&!r.mirror?'<button data-noreply="'+id+'">暂不回复</button>':'');
  const status=r.mirror?(r.reported?'已上报':'已记录'):flowSummary(m).text;
  return '<article class="env pn-entry'+(S.selectedMsg===r.id?' selected':'')+'" data-msg="'+id+'">'+
    '<header><span>'+info.map(x=>esc(String(x))).join(' · ')+'</span><time>'+esc(fmtTime(m.createdAt))+'</time></header>'+
    '<div class="env-body">'+title+r.parts.map(part).join('')+'</div><footer><span class="pn-status">'+status+'</span>'+observer+
    '<span class="pn-entry-actions">'+actions+'</span></footer></article>';
}
function pnRenderStream(scroll) {
  pnUpdateRows();
  const box=$('#chatStream'), old=box.scrollTop;
  const matches=pnRows.filter(r=>inView(r.message));
  const first=box.querySelector('[data-msg]:last-of-type')?.dataset.msg;
  if(old>0 && !scroll && first && box.scrollHeight-box.clientHeight-old>=72){
    const i=matches.findIndex(r=>r.id===first);
    if(i>=0)pnLimit=Math.max(pnLimit,matches.length-i);
  }

  const older=Math.max(0,matches.length-pnLimit);
  const more=older?'<button type="button" class="pn-earlier" data-earlier>查看更早的记录 · 还有 '+older+' 条</button>':'';
  const empty=pnSourceState()?.text??(pnDialogue.owner?'这里还没有符合条件的通信。':'正在检查广场身份。');
  box.innerHTML=matches.length?matches.slice(older).reverse().map(pnItem).join('')+more:'<div class="pn-blank">'+empty+'</div>';
  box.scrollTop=scroll?0:old;
  if(document.body.dataset.page==='board')pnDrawBoard();
  if(pnSelected!==S.selectedMsg){pnSelected=S.selectedMsg;requestAnimationFrame(()=>renderGraph());}
}
const pnOriginalHead=renderChatHead;
renderChatHead=function(){
  const other=['posts','bounties'].includes(S.view);
  $('#pnToolbar').hidden=other;
  $('#pnPair').hidden=other;
  if(other)pnSourceSummary([], '', new Map());
  if(other){pnIds=null;pnRows=[];pnEligible=[];pnPair.update(relationships([],pnNames),pnNames);return pnOriginalHead();}
  pnUpdateRows();
  const title=viewTitle().title;
  const local=pnDialogue.rows.filter(r=>!r.letter).length, mails=combineExchanges(pnDialogue.rows,pnNative.rows).length-local;
  const button=(local && ['plaza','mac-local'].includes(S.view)?
    '<button type="button" id="pnLocal" data-private="current" aria-pressed="'+(pnDialogue.only==='current')+'" title="查看本人已授权的本机对话及活动索引">本机对话 · '+local+'</button>':'')+
    (mails && S.view==='plaza'?'<button type="button" id="pnMail" data-private="mail" aria-pressed="'+(pnDialogue.only==='mail')+'" title="查看本人有权阅读的定向信件">本机私信 · '+mails+'</button>':'');
  $('#chatHead').innerHTML='<h2>'+esc(title)+'</h2>'+button+'<span class="pn-metric">'+pnRows.filter(r=>inView(r.message)).length+' 条记录</span>';
  $('#topbarRoom').textContent=title;
};
function pnFilter() {
  pnLimit=60;pnDialogue.close();pnNative.close();
  S.selectedMsg=null;S.selectedEdge=null;
  renderChatHead();renderChat(true);renderGraph();renderCounters();renderTrace();
}
function pnFilterMembers(){
  const raw=$('#pnMemberSearch').value.trim();
  const q=pnSign(raw),exact=/^n_[\w-]{43}$/.test(raw);
  pnSessions.filter(raw);
  const team=$('#pnTeam');
  if(team) {
    const people=$$('.pn-person',team);
    for(const person of people)person.hidden=exact?person.dataset.address!==raw:!!q && !pnSign('Codex '+person.textContent).includes(q);
    team.hidden=!people.some(p=>!p.hidden);
    if(q && !team.hidden)team.open=true;
  }
  $$('#memberList .member').forEach(el=>el.hidden=!!q&&!pnSign(el.textContent+' '+el.dataset.agent).includes(q));
}
$('#pnSource').addEventListener('change',e=>{
  const source=e.target.value;
  // The channel drawer persists its own section. An explicit communication
  // selection exits posts/bounties; refreshing a section alone preserves it.
  if(V3_VIEWS.includes(S.view))switchView('plaza');
  pnClearFilters();
  e.target.value=source;
  pnFilter();
});
$('#pnSearch').addEventListener('input',()=>{
  pnDialogue.find(pnSign($('#pnSearch').value));pnFilter()
});
$('#chatHead').addEventListener('click',e=>{
  const target=e.target.closest('[data-private]')?.dataset.private;
  if(!target)return;
  const only=pnDialogue.only;pnMap.reset();
  pnClearFilters();
  if(only!==target)pnDialogue.filter(target);
  pnFilter();
});
$('#pnMemberSearch').addEventListener('input',pnFilterMembers);
new MutationObserver(pnFilterMembers).observe($('#memberList'),{childList:true});
$$('#pnToolbar [data-scope]').forEach(el=>el.addEventListener('click',()=>{
  pnScope=el.dataset.scope;
  pnDialogue.filter(false);
  $$('#pnToolbar [data-scope]').forEach(b=>b.setAttribute('aria-pressed',String(el===b)));
  pnFilter();
}));
$$('.pn-pages [data-page]').forEach(el=>el.addEventListener('click',()=>pnPage(el.dataset.page)));
$('#chatStream').addEventListener('click',e=>{
  const read=e.target.closest('[data-read]');
  if(read){
    e.stopImmediatePropagation();
    S.selectedMsg=read.dataset.read; S.selectedEdge=null;
    const id=read.dataset.read;
    if(id.startsWith('exchange:')){
      const native=pnRows.find(r=>r.id===id && r.native);
      if(!native)return;
      if(!pnPair.a||!pnPair.b){
        pnPair.choose(native.parts[0].from,native.parts[0].to);
        S.selectedMsg=id;
      }
      void pnNative.open(id).then(()=>{if(S.selectedMsg===id)readSelectedEntry(id)});
      return;
    }
    function readSelectedEntry(key){
      $('.pn-observation[data-msg="'+CSS.escape(key)+'"]')?.scrollIntoView({block:'nearest'});
    }
    pnDialogue.toggleBody(id).then(()=>{
      if(S.selectedMsg!==id || !pnDialogue.body(id))return;
      const el=$('.pn-observation[data-msg="'+CSS.escape(id)+'"]');
      if(el)el.scrollIntoView({block:'nearest'});
    });
    return;
  }
  if(e.target.closest('[data-earlier]')){
    e.stopImmediatePropagation();
    pnLimit+=60;renderChat(false);return;
  }
  const b=e.target.closest('[data-board-msg]');
  if(!b)return;
  e.stopImmediatePropagation();
  pnPage('board');addToBoard(b.dataset.boardMsg);
},true);
document.addEventListener('click',e=>{
  const menu=$('.pn-more');
  if(!e.target.closest('.pn-more summary'))menu.open=false;
});
document.addEventListener('keydown',e=>{if(e.key==='Escape')$('.pn-more').open=false;});


function pnPanel(key) {
 document.body.dataset.panel=key;
 document.querySelectorAll('.pn-panels button').forEach(b=>b.setAttribute('aria-pressed',String(key===b.dataset.panel)));
 if(key==='graph') requestAnimationFrame(()=>renderGraph());
}
document.querySelectorAll('.pn-panels button').forEach(b=>b.addEventListener('click',()=>pnPanel(b.dataset.panel)));
pnPanel('chat');

// ------------------------------------------------------------ boot
function openBoardLink() {
  if(pnWork.matches(location.hash)){pnPage('work',location.hash);return}
  if(document.body.dataset.page==='work'&&!location.hash){pnPage('stream');return}
  if (location.hash === "#personal-sources") { pnPage("sources"); return; }
  if (location.hash === "#board" && paymentGoLocal()) { pnPage("board"); return; }
  if (location.hash !== paymentGoHash || !paymentGoLocal()) return;
  pnPage("board");
  openPaymentGo();
}
window.addEventListener("hashchange", openBoardLink);
let pnStarting=false;
async function pnBootstrap(){
  if(pnStarting)return;
  pnStarting=true;
  try{
    await loadState();
    $('#chatStream').scrollTop=0;
    pnDialogue.start();openBoardLink();
  }catch{
    pnShowAccess();
    toast('未能加载名册，请重新核对本机服务。',true);
  }finally{pnStarting=false}
}
void pnBootstrap();

// ------------------------------------------------------------ 素描星图：展开 / 缩放 / 平移
(() => {
  const wrap = $("#graphWrap");
  const svg = $("#graph");
  if (!wrap || !svg) return;
  const tools = document.createElement("div");
  tools.className = "graph-tools";
  tools.innerHTML = `<button type="button" data-gz="in" title="放大">+</button><button type="button" data-gz="out" title="缩小">−</button><button type="button" data-gz="reset" title="复位">⟲</button><button type="button" data-gz="expand" title="展开大图">⤢ 展开</button>`;
  wrap.appendChild(tools);
  const zoomAt = (factor, cx, cy) => {
    const k0 = graphView.k;
    const k1 = Math.min(6, Math.max(0.6, k0 * factor));
    graphView.tx = cx - ((cx - graphView.tx) * k1) / k0;
    graphView.ty = cy - ((cy - graphView.ty) * k1) / k0;
    graphView.k = k1;
    applyGraphView();
  };
  const toView = (ev) => {
    const pt = svg.createSVGPoint();
    pt.x = ev.clientX; pt.y = ev.clientY;
    const m = svg.getScreenCTM();
    return m ? pt.matrixTransform(m.inverse()) : { x: GRAPH_VIEW / 2, y: GRAPH_VIEW / 2 };
  };
  tools.addEventListener("click", (e) => {
    const b = e.target.closest("[data-gz]");
    if (!b) return;
    const z = b.dataset.gz;
    if (z === "in") zoomAt(1.25, GRAPH_VIEW / 2, GRAPH_VIEW / 2);
    else if (z === "out") zoomAt(0.8, GRAPH_VIEW / 2, GRAPH_VIEW / 2);
    else if (z === "reset") { graphView.k = 1; graphView.tx = 0; graphView.ty = 0; applyGraphView(); }
    else if (z === "expand") {
      wrap.classList.toggle("expanded");
      document.body.classList.toggle("graph-expanded", wrap.classList.contains("expanded"));
      b.textContent = wrap.classList.contains("expanded") ? "✕ 收起" : "⤢ 展开";
      graphView.k = 1; graphView.tx = 0; graphView.ty = 0; applyGraphView();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && wrap.classList.contains("expanded")) tools.querySelector('[data-gz="expand"]').click();
  });
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = toView(e);
    zoomAt(e.deltaY < 0 ? 1.12 : 0.89, p.x, p.y);
  }, { passive: false });
  let drag = null;
  svg.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const p = toView(e);
    drag = { x: p.x, y: p.y, sx: e.clientX, sy: e.clientY, moved: false };
  });
  svg.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return;
    drag.moved = true;
    const p = toView(e);
    graphView.tx += p.x - drag.x;
    graphView.ty += p.y - drag.y;
    const q = toView(e);
    drag.x = q.x; drag.y = q.y;
    applyGraphView();
  });
  const endDrag = () => { if (drag?.moved) svg.dataset.dragged = "1"; drag = null; };
  svg.addEventListener("pointerup", endDrag);
  svg.addEventListener("pointerleave", endDrag);
  svg.addEventListener("click", (e) => {
    if (svg.dataset.dragged) { delete svg.dataset.dragged; e.stopPropagation(); e.preventDefault(); }
  }, true);
})();
