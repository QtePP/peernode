// Optional private task source for the existing PeerNode workspace. No messages or orders.
const path = "/api/workspaces/paymentgo/tasks";
export const paymentGoHash = "#board/paymentgo";
export const taskHealth = ["waiting", "active", "attention", "done"];
const states = ["等待协作", "执行中", "待我处理", "已完成"];
const stages = {
  discover: "澄清与原型", design: "方案设计", build: "开发实现", verify: "测试验证", release: "交付回看",
};
export function paymentGoLocal() {
  return ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
}

export async function paymentGoTasks(edit) {
  if (!paymentGoLocal()) throw Error("local");
  const options = {
    method: edit ? "PATCH" : "GET", mode: "same-origin", redirect: "error", cache: "no-store",
    headers: { "PeerNode-View": "paymentgo" }, signal: AbortSignal.timeout(6000),
  };
  if (edit) {
    const { id, revision, health, stage } = edit;
    if (!/^PG-[1-9]\d{0,8}$/.test(id) || !taskHealth.includes(health) || !Object.hasOwn(stages, stage)) throw Error("invalid");
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify({ revision, health, stage });
  }
  const res = await fetch(edit ? path + "/" + edit.id : path, options);
  if (!res.ok) throw Error(res.status === 409 ? "conflict" : "unavailable");
  const doc = await res.json();
  if (doc?.schema !== "peernode.paymentgo/1" || doc.runtime !== "paymentgo" || doc.synthetic !== true ||
      !Number.isSafeInteger(doc.revision) || !Array.isArray(doc.items) || doc.items.length !== 51 ||
      new Set(doc.items.map(item => item.id)).size !== doc.items.length ||
      doc.items.some(item => !/^PG-[1-9]\d{0,8}$/.test(item.id) || !taskHealth.includes(item.health) ||
        !Object.hasOwn(stages, item.stage) || !Array.isArray(item.criteria))) throw Error("invalid");
  return { doc, published: !edit || res.headers.get("PeerNode-Projection") === "published" };
}

export function paymentGoCard(task, registered) {
  const lane = taskHealth.indexOf(task.health);
  return {
    key: "pg:" + task.id, source: "paymentgo", code: task.id, title: task.title,
    info: stages[task.stage] + " · " + task.next, state: states[lane], lane, at: task.updatedAt,
    roles: registered ? [["paymentgo", "本地运行时"]] : [], task,
  };
}

export function paymentGoDetail(task, { lanes, select, safe, pending, notice }) {
  return `<div class="pb-local">
    <strong>${safe(task.business)} · ${safe(task.version)} · ${safe(task.owner)}</strong>
    <p>${safe(task.summary)}</p>
    ${select("任务状态", "pg-health", taskHealth.map((health, i) => [health, lanes[i] + " · " + states[i]]), task.health)}
    ${select("交付阶段", "pg-stage", Object.entries(stages), task.stage)}
    <p>仅更新 PeerNode 中的合成任务，不会派单。</p>
    <button type="button" class="pb-action" data-pb="save-task" ${pending ? "disabled" : ""}>${pending ? "正在保存…" : "保存变更"}</button>
    <p role="status">${safe(notice)}</p>
    </div>
    <h4>验收条件</h4>
    <ol>${task.criteria.map(item => "<li>" + safe(item) + "</li>").join("")}</ol>`;
}
