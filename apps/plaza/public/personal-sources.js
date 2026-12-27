// This view is local to the SDK owner. No profile or counts enter Plaza state, URLs or web storage.
const labels = { meetings: "会议", memories: "记忆", people: "人物", timeline_cards: "时间线",
  todos: "待办", transcripts: "转写", wishes: "心愿" };
const format = n => Intl.NumberFormat("zh-CN").format(n);
const text = (tag, value, cls) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.textContent = value;
  return el;
};
const address = peerId => peerId.slice(0, 8) + "…" + peerId.slice(-9);

export function personalSources(root, tab) {
  const local = window === window.top && location.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  let request;
  const call = async (payload, signal) => {
    const res = await fetch("/api/personal-sources", {
      method:"POST", mode:"same-origin", credentials:"omit", cache:"no-store", redirect:"error",
      headers:{"Content-Type":"application/json","PeerNode-View":"personal-sources"},
      body:JSON.stringify(payload), signal:AbortSignal.any([signal, AbortSignal.timeout(4500)]),
    });
    if (!res.ok) throw Error("Unavailable");
    return res.json();
  };
  const clear = () => { request?.abort(); root.replaceChildren(); };
  function render(owner, source) {
    const pane = text("article", "", "ps-paper");
    const header = text("header", "");
    const name = text("h1", owner.name);
    name.append(text("small", "人类节点"));
    const refresh = text("button", "刷新状态");
    refresh.type = "button";
    refresh.addEventListener("click", load);
    header.append(name,refresh);
    pane.append(header, text("code", owner.peerId, "ps-address"));
    const flow = text("div", "", "ps-flow");
    const processor = source.processor;
    for (const [heading, title, note] of [
      ["补充信息源", source.name, source.enabled ? "已启用" : "已暂停"],
      ["专职处理 Bot", processor?.name || "尚未绑定", processor?.verified ? "通道已验证" : "通道待核实"],
      ["归属节点", owner.name, "只归属本人地址"],
    ]) {
      const step = text("section", "");
      step.append(text("small",heading),text("strong",title),text("span",note));
      flow.append(step);
    }
    pane.append(flow);
    const stats = text("section", "", "ps-counts");
    for (const [label, n] of [["来源记录", source.total], ["本人表达", source.self], ["其他语境", source.total-source.self]]) {
      const row = text("div", "");
      row.append(text("strong",format(n)),text("span",label));
      stats.append(row);
    }
    pane.append(stats, text("p","仅明确标注为本人的完整表达计入本人输入。他人的发言、转述和自动摘要单独保留为语境。"));
    const summary = text("section", "", "ps-results");
    const coverage = source.coverage.filter(c=>c.status==="ok").length;
    summary.append(text("h2","同步状态"), text("p",new Date(source.checkedAt).toLocaleString("zh-CN",{hour12:false}) + "　" + coverage + " / 7 类读取正常"));
    const list = text("ul", "");
    for (const {scene,status} of source.coverage) list.append(text("li",(status==="ok"?"✓ ":"待核对 ")+labels[scene]));
    summary.append(list);
    if (processor) {
      summary.append(text("p","已确认 " + (processor.confirmed ?? "未知") + " 批　待确认 " + processor.pending + " 批"));
      const detail = text("details","");
      detail.append(text("summary","核对处理节点地址"),text("p","同步端　"+address(processor.syncPeerId)),
        text("p","专职 Bot　"+address(processor.peerId)));
      summary.append(detail);
    }
    pane.append(summary, text("footer","仅本机显示来源和计数。此页不展示记录正文，也不代发消息。"));
    root.replaceChildren(pane);
  }
  async function load() {
    clear();
    if (!local || root.hidden) return;
    const {signal} = request = new AbortController();
    root.append(text("p","正在核对本机人类身份…","ps-empty"));
    try {
      const owner = await call({op:"owner"},signal);
      const details = await call({op:"sources",peerId:owner.peerId},signal);
      const source = details.sources?.find(row=>row.id==="memosea" && row.kind==="supplement");
      if (owner.peerId !== details.peerId || owner.name !== details.name || !source) throw Error("Mismatch");
      if (!signal.aborted && !root.hidden) render(owner, source);
    } catch {
      if (!signal.aborted) root.replaceChildren(text("p","本机信息源不可用，请检查人类身份绑定。","ps-empty"));
    }
  }
  tab.hidden = !local;
  window.addEventListener("pagehide", clear);
  window.addEventListener("pageshow", event=>{ if(event.persisted && !root.hidden) load(); });
  return {local, show(active) {
    root.hidden = !active;
    if (!active) return clear();
    if (location.hash !== "#personal-sources") history.replaceState(history.state,"","#personal-sources");
    load();
  }};
}
