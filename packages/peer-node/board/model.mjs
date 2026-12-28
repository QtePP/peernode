// The same schema describes MCP inputs and validates calls made directly by
// a runtime adapter. The host supplies the actor, never a tool argument.
import { check } from '../lib/store.mjs'

const id = { type: 'string', maxLength: 80, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$' }
const text = maxLength => ({ type: 'string', minLength: 1, maxLength })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false,
})
const participants = {
  type: 'array', maxItems: 24,
  items: object({ id, kind: { type: 'string', enum: ['bot', 'human'] }, role: text(48), name: text(64) },
    ['id', 'kind', 'role']),
}
const stages = {
  queued: '待处理', running: '进行中', blocked: '受阻', review: '等我确认', done: '已完成', cancelled: '已取消',
}
const write = { taskId: id, requestId: id }
const state = { type: 'string', enum: Object.keys(stages) }
const percent = { anyOf: [{ type: 'integer', minimum: 0, maximum: 100 }, { type: 'null' }] }
const positive = { type: 'integer', minimum: 1 }
const tool = (op, description, inputSchema) => ({ name: 'peernode_board_' + op, description, inputSchema })

export const boardTools = [
  tool('create', '为自己已接下的工作建卡。只写可展示的标题、摘要和分工，不传私聊原文或凭证。已有关联卡时请更新原卡。',
    object({ ...write, title: text(100), summary: text(500), participants }, ['taskId', 'requestId', 'title'])),
  tool('update', '更新自己负责的任务。可为自动卡片补充不含私聊内容的简短标题，重试用原 requestId。进度未知填 null。需要本人确认用 review，等待依赖用 blocked。done 需要 100 和可展示的结果。',
    object({ ...write, expectedRevision: positive, state, percent, title: text(100), summary: text(500), result: text(4000), participants },
      ['taskId', 'requestId', 'expectedRevision', 'state', 'percent', 'summary'])),
  tool('get', '读取自己的任务、进度历史与当前版本。', object({ taskId: id })),
  tool('list', '按最近更新时间读取自己负责的任务。', object({
    offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 100 },
  }, [])),
]

function validate(value, schema) {
  const valid = ok => check(ok, '看板参数无效')
  if (schema === percent) {
    if (value !== null) validate(value, schema.anyOf[0])
    return
  }
  switch (schema.type) {
    case 'object':
      valid(value && typeof value === 'object' && !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value)))
      valid(schema.required.every(k => Object.hasOwn(value, k)))
      for (const [key, field] of Object.entries(value)) {
        valid(Object.hasOwn(schema.properties, key))
        validate(field, schema.properties[key])
      }
      break
    case 'array':
      valid(Array.isArray(value) && value.length <= schema.maxItems)
      for (const item of value) validate(item, schema.items)
      valid(new Set(value.map(p => p.id)).size === value.length)
      break
    case 'string':
      valid(typeof value === 'string' && value.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value))
      if (schema.maxLength) valid(value.length <= schema.maxLength)
      if (schema.pattern) valid(new RegExp(schema.pattern).test(value))
      if (schema.enum) valid(schema.enum.includes(value))
      break
    case 'integer':
      valid(Number.isSafeInteger(value) && value >= schema.minimum && value <= (schema.maximum ?? Infinity))
      break
    default: valid(false)
  }
}

export function validateCall(name, args) {
  const def = boardTools.find(t => t.name === name)
  check(def, '未知看板操作')
  validate(args, def.inputSchema)
}

export function advance(bid, previous, args, at) {
  check(!args.participants?.some(p => p.id === bid), '负责人已在任务中')
  if (!previous) {
    return {
      bid, taskId: args.taskId, title: args.title, revision: 1, at, updated: at, state: 'queued',
      summary: args.summary ?? '等待开始', participants: args.participants ?? [], percent: 0,
    }
  }
  check(previous.revision === args.expectedRevision, '任务已更新，请先读取最新状态', 409)
  check(!['done', 'cancelled'].includes(previous.state), '任务已结束', 409)
  check(args.state !== 'queued' || (previous.state === 'queued' && args.percent === 0), '不能退回队列')
  check(previous.percent == null || previous.percent === 0 ||
    (args.percent !== null && args.percent >= previous.percent), '进度不可回退')
  const done = args.state === 'done'
  check(done === (args.percent === 100) && done === Boolean(args.result), '只有完成且附交付结果时可填 100%')
  return {
    ...previous, updated: Math.max(at, previous.updated), revision: previous.revision + 1,
    title: args.title ?? previous.title, state: args.state, summary: args.summary, percent: args.percent,
    participants: args.participants ?? previous.participants, ...(done && { result: args.result }),
  }
}

// Only structured data and a fixed set of components leave the tool. Surface
// identity includes the Bot so the same local task number can safely recur.
export function boardMessages(task, full) {
  const version = '1.0'
  const surfaceId = 'board-' + task.bid + '-' + task.taskId
  const keys = ['title', 'progress', 'summary', 'involvement', 'result']
  const components = [{ id: 'root', component: 'Column', children: keys }, ...keys.map(id =>
    ({ id, component: 'Text', text: { '@path': '/task/' + id } }))]
  const involvement = [{ id: task.bid, role: '负责' }, ...task.participants]
    .map(p => p.role + ' · ' + (p.name || p.id)).join('　')
  const value = {
    ...task, id: task.taskId, owner: task.bid, result: task.result || '', involvement,
    progress: stages[task.state] + (task.percent === null ? '' : ' · ' + task.percent + '%'),
  }
  const catalogId = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
  const messages = full ? [
    { version, createSurface: { surfaceId, catalogId } },
    { version, updateComponents: { surfaceId, components } },
  ] : []
  return [...messages, { version, updateDataModel: { surfaceId, path: '/task', value } }]
}
