const $ = selector => document.querySelector(selector);
const filters = { all: "全部订单", waiting: "待确认", sent: "已回信" };
const states = { queued: "排队中", running: "执行中", waiting: "待确认", review: "待验收", ready: "待回信", sent: "已回信", cancelled: "已取消", blocked: "待核查" };
const pools = { inference: "推理", screen: "屏幕", container: "容器", contract: "共享契约" };
const modes = { solo: "单人处理", review: "初审与复查", parallel: "并行分工", contract: "按依赖交接", modules: "按模块分工", shared: "共享契约" };
const shapes = { local: "单模块", independent: "模块相互独立", dependent: "模块间有依赖", dag: "模块依赖图" };
const reasons = {
  rules: "用核准的本地规则计算，保留独立验收", observed: "依据同类任务的单人对照选择",
  boundary: "按模块边界和依赖关系分配任务", reuse: "采用已核验的同类经验", protected: "保留关键依赖的交接",
  guard: "任务要求独立复查", fixed: "固定编队对照", solo: "单人对照",
};
const number = new Intl.NumberFormat("zh-CN");
const date = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const dialog = $("dialog");
let snapshot, expiryTimer, request = 0, filter = "all";

function element(name, text) {
  const el = document.createElement(name);
  if (text !== undefined) el.textContent = text;
  return el;
}

function resourceName(name) {
  const [kind, label] = name.split(":");
  return label ? pools[kind] + " " + label : pools[kind];
}

function renderPools(resources) {
  const list = $("#pools");
  list.replaceChildren();
  for (const [key, { capacity, used, available }] of Object.entries(resources)) {
    const pool = element("div");
    const progress = element("progress");
    progress.max = Math.max(1, capacity);
    progress.value = used;
    progress.setAttribute("aria-label", resourceName(key) + "占用");
    pool.append(element("strong", resourceName(key)), element("span", used + " / " + capacity),
      progress, element("small", "可用 " + available));
    list.append(pool);
  }
  if (!list.childElementCount) list.textContent = "未配置资源池";
}

function formationRow(decision) {
  const row = element("tr");
  row.className = "formation-row";
  row.id = "formation-" + decision.key;
  const cell = element("td");
  cell.colSpan = 6;
  const mixed = decision.generation === 3 && decision.mode === "parallel" && decision.reason === "observed";
  const shared = decision.mode === "shared";
  const title = element("h3", mixed ? "组合分工" : modes[decision.mode]);
  title.append(element("small", shapes[decision.shape]));
  const facts = element("dl");
  for (const [label, value, unit] of [
    [shared ? "模型调用" : "执行角色", decision.roles, shared ? " 次" : " 个"], ["策略代次", decision.generation, ""],
    ["已核验案例", decision.acceptedExamples, " 条"], ["用时", decision.elapsedMs, " 毫秒"],
    ["Token 用量", decision.tokens, ""],
  ]) {
    const fact = element("div");
    fact.append(element("dt", label), element("dd", value === null ? "未记录" : number.format(value) + unit));
    facts.append(fact);
  }
  cell.append(title, element("p", mixed ? "按各子任务的验收记录分配给独立执行者和本地契约" : reasons[decision.reason]), facts);
  if (decision.links.length) {
    const links = element("ul");
    links.setAttribute("aria-label", "角色间的交接方向与项数");
    for (const { from, to, items } of decision.links) {
      const link = element("li");
      link.append(element("span", "角色 " + from + " → 角色 " + to), element("span", "交接 " + items + " 项"));
      links.append(link);
    }
    if (decision.links.length > 6) links.tabIndex = 0;
    cell.append(element("h4", "角色交接"), links);
  } else {
    cell.append(element("p", shared ? "已按本机规则核对输入，无需模型转述。" :
      decision.mode === "parallel" ? "各自提交结果，交给独立验收方。" : "没有角色间的交接记录。"));
  }
  row.append(cell);
  return row;
}

function formationToggle(row, decision, label) {
  const button = element("button");
  button.type = "button";
  button.className = "formation-toggle";
  let detail;
  function sync() {
    button.textContent = detail ? "收起编队" : "查看编队";
    button.setAttribute("aria-expanded", String(Boolean(detail)));
    button.setAttribute("aria-label", button.textContent + " " + label);
  }
  button.onclick = () => {
    if (detail) {
      detail.remove();
      detail = null;
      button.removeAttribute("aria-controls");
    } else {
      detail = formationRow(decision);
      row.after(detail);
      button.setAttribute("aria-controls", detail.id);
    }
    sync();
  };
  sync();
  return button;
}

function renderOrders() {
  const { orders, stale } = snapshot;
  const formations = new Map((snapshot.formations ?? []).map(f => [f.key, f]));
  for (const button of $("#filters").children) {
    const state = button.dataset.state;
    const count = state === "all" ? orders.length : orders.filter(row => row.state === state).length;
    button.textContent = filters[state] + " " + count;
    button.setAttribute("aria-pressed", String(state === filter));
  }
  const rows = $("#rows");
  rows.replaceChildren();
  // Extend short codes on collisions, including across the current filter.
  let width = 8;
  while (width < 36 && new Set(orders.map(row => row.key.slice(0, width))).size !== orders.length) width += 4;
  for (const order of orders) {
    if (filter !== "all" && order.state !== filter) continue;
    const { key, orderId, state, revision, resources, updatedAt } = order;
    const row = element("tr");
    const id = element("th", orderId);
    const code = key.slice(0, width);
    id.scope = "row";
    id.append(element("small", code));
    const status = element("span", states[state]);
    status.dataset.status = state;
    const cell = element("td");
    cell.append(status);
    const decision = formations.get(key);
    if (decision && revision === decision.revision && updatedAt === decision.updatedAt) {
      cell.append(formationToggle(row, decision, orderId + " " + code));
    }
    const action = element("td");
    if (state === "waiting") {
      const button = element("button", "查看确认方式");
      button.className = "btn";
      button.disabled = stale;
      button.setAttribute("aria-label", "查看确认方式 " + orderId + " " + code);
      button.onclick = () => showGuide(order, code);
      action.append(button);
    }
    row.append(id, element("td", "v" + revision), cell, element("td", resources.map(resourceName).join("、") || "无"),
      element("td", date.format(updatedAt)), action);
    rows.append(row);
  }
  $("#empty").textContent = filter === "all" ? "还没有订单。接单后请生成新快照并刷新。" : "暂无" + filters[filter] + "的订单";
  $("#empty").hidden = Boolean(rows.childElementCount);
}

function expire() {
  request++;
  dialog.close();
  snapshot.stale = true;
  $("#notice").textContent = "快照已超过 5 分钟。请在专家端重新生成，再刷新以查看确认方式。";
  renderOrders();
}

async function showGuide(order, code) {
  if (Date.now() >= snapshot.expiresAt) return expire();
  const id = ++request;
  try {
    const response = await fetch("/api/orders/" + order.key + "/confirmation", {
      headers: { "If-Match": order.etag }, cache: "no-store", redirect: "error",
    });
    if (!response.ok) throw new Error();
    const { fields, expiresAt } = await response.json();
    if (id !== request) return;
    if (Date.now() >= Math.min(expiresAt, snapshot.expiresAt)) return expire();
    $("#guideHeading").textContent = order.orderId + " · " + code + " 的确认方式";
    $("#fields").replaceChildren();
    for (const [name, value] of Object.entries(fields)) {
      $("#fields").append(element("dt", name), element("dd", value));
    }
    dialog.showModal();
  } catch {
    if (id === request) $("#notice").textContent = "无法核实本次等待。请刷新快照，核对订单版本和等待编号。";
  }
}

async function refresh() {
  const id = ++request;
  clearTimeout(expiryTimer);
  dialog.close();
  $("#refresh").disabled = true;
  $("#snapshot").hidden = true;
  $("#expert").textContent = "专家订单";
  $("#time").textContent = "";
  $("#notice").textContent = "正在读取本机快照…";
  try {
    const response = await fetch("/api/orders", { cache: "no-store", redirect: "error" });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (id !== request) return;
    snapshot = data;
    $("#expert").textContent = data.expert;
    $("#time").textContent = "快照生成于 " + date.format(data.generatedAt);
    $("#notice").textContent = "";
    renderPools(data.resources);
    $("#snapshot").hidden = false;
    const remaining = data.expiresAt - Date.now();
    if (data.stale || remaining <= 0) return expire();
    renderOrders();
    // Local expiry only. No background requests, SSE, or persistent client storage.
    expiryTimer = setTimeout(expire, remaining);
  } catch {
    $("#notice").textContent = "快照不可用。请检查本机访问权限与快照文件后刷新。";
  } finally {
    $("#refresh").disabled = false;
  }
}

for (const button of $("#filters").children) {
  button.onclick = () => { request++; filter = button.dataset.state; renderOrders(); };
}
$("#refresh").onclick = refresh;
$("#close").onclick = () => dialog.close();
dialog.onclose = () => $("#fields").replaceChildren();
refresh();
