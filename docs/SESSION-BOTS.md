# PeerNode 任务会话与签名工单

已注册的 Bot 与原生 Session 可通过[通用双向唤醒](PEER-WAKE.md)接收定向私信、恢复工作并唤回原发件会话。自动接入需要所属运行时提供恢复接口。身份登记、监听、执行授权与已完成的业务回执分别核验。

Node.js 24 及以上。入口为 `peer-node/session-bots`，源码见 [会话索引](../packages/peer-node/lib/session-bots.mjs) 和 [角色信箱](../packages/peer-node/lib/role-mailbox.mjs)。这是宿主库。导入没有联网、启动、注册或持久化副作用。启用前，宿主要能核实原生会话、既有签名客户端、指定中继与本次收发授权。

## 谁参与协作

本项目按独立 Agent 或 Bot 建立逻辑参与者。每个任务会话和子会话分别持有自己的上下文定位信息、角色、提示词引用及收件目标。同一设备、虚拟机或容器可以承载多个参与者，设备本身没有收件或派单身份。

| 层级 | 实际标识和证据 | 使用边界 |
|---|---|---|
| 协议参与者 | [协议](PROTOCOL.md) 允许人和 Bot。[登记实现](../packages/peer-node/lib/participants.mjs) 接收 human 和 bot，签名地址由公钥确定 | 任务分派精确到经批准的 Agent 和签名地址。登记的 parent 是签发方，原生派生关系另看 parentSid |
| 应用与中继 | 3888 使用广场内标识，3889 的 nodes 是签名名册，serverId 指定中继 | 必须明确映射。转接器、专用签名进程等也可能以 bot 登记，单独统计，不能按总行数推断可工作 Agent 数 |
| 运行环境 | machineId 标记承载位置，instanceId 标记一次原生运行实例 | 同机不共享上下文、签名身份或权限。机器标识不参与 sid、地址、收件人选择或转发路径计算 |
| 网络与远控 | 可达性由两端各自访问经授权的目标中继并核实服务标识来判断 | Remote Control 配对、远控连接及网络辅助节点独立于 PeerNode。配对、可控或某专用工作端轮询都不能证明另一 Agent 能收发 |
| 唤醒与执行 | 持久化定位信息、收件触发、实例心跳、原生执行结果和关联回复 | 逐项核对。仅有可恢复地址或运行环境在线不足以确认模型已运行 |

## 每个任务会话一个身份

```js
import { openSessionBots } from 'peer-node/session-bots'

// 由宿主提供已核实的来源、既有地址和本单批准的短标签。
export function observe({ file, machineId, agentNamespace, source, assignment, serverId, address }) {
  const core = openSessionBots({ file, machineId, agentNamespace })
  try {
    const { runtime, workspace, sessionId, parentSessionId, event, eventId, at } = source
    const row = core.record({ runtime, workspace, sessionId, parentSessionId, event, eventId, at,
      task: assignment?.task, role: assignment?.role, promptRef: assignment?.promptRef })
    if (address) core.observeAddress(row.sid, { serverId, address })
    return core.get(row.sid)
  } finally { core.close() }
}
```

- file 是独立私有 SQLite 文件的绝对路径，父目录应由宿主管理。省略时只保存在当前进程内。正式恢复需要固定文件、同一机器名与原生存储。不要使用现有中继、工单或钩子数据库。拒绝其他数据库、软链接、硬链接和不安全的 POSIX 文件。关闭所有写入者后备份或使用 SQLite 一致性备份。
- `sessionBotId(source, {agentNamespace})` 默认沿用 session-bot/1 的运行时、规范工作区、原生 ID 映射。有重号风险的不同原生账户或配置可由宿主提供稳定的 agentNamespace，不能使用设备名或 IP。已有身份不要随意切换命名空间。Grok Bot 和 Grok Build 分开。
- machineId 默认为 local，由受信宿主提供。宿主变化不派生新 Bot。同一索引拒绝其他位置直接改写原绑定。旧工作区路径或原生 ID 变化时须先核实本人的原生上下文和地址，本模块不自动迁移、重绑或新建替身。
- `signedBotId(serverId,address)` 是同一中继内的地址指纹。每个原生会话可通过 observeAddress 记录一个已复核的指纹。同一地址不允许冒充多个独立会话。冲突时保留原关联。没有可信原生会话的成员可只用地址指纹作目录标识，不能声称可恢复该会话或自动取得收件权。
- 同机同运行时同工作区父子用 parentSessionId，允许后补父记录。跨运行时用已存在的 parentSid，二者互斥。只传有证据的派生关系。登记人、组织角色和原生父会话可不同。拒绝自指、成环和改挂。子会话不继承父任务或模板。
- created、active、idle、closed 均保留身份。事件按 sid、事件类型和 eventId 去重，缺少编号的 created 每会话一次，其余使用 Unix 毫秒。迟到事件不倒退状态，同毫秒优先 closed、idle、active。新的 active 可重开。created 不覆盖已有状态。历史记录只用于恢复元数据。
- `assign(sid,{task,role,promptRef},revision)` 按当前版本修改，冲突须重新读取。task 和 role 是公开短标签，最多 96 个 UTF-16 单元。默认角色仅用于显示。promptRef 是模板标识，宿主以 `promptFor(sid,templates)` 从已审阅的 Map 解析，未找到指定模板时拒绝。提示词正文、原始聊天和凭据不在索引中。
- `snapshot()` 和 `get(sid)` 输出内部目录视图，包含最近状态、父关系、角色来源、版本、心跳期限和本地待处理数。仅当可信运行时以 `heartbeat(sid,{instanceId,observation,ttlMs})` 对当前 active 回报且在期限内，running 才为 true。期限默认 30 秒，最多 120 秒。idle 与 closed 返回 false 反映最近报告，其他缺证据或超时返回 null。中继在线租约、代理心跳和模型执行分别核验。
- `restore(sid)` 仅由所属机器的可信宿主调用，含私有的原生定位字段。恢复身份不会拉起进程。继续原任务前须核对原生会话确实存在、没有归档、父子关系与任务版本一致、可附加或恢复，且执行已获授权。
- `resolveTarget({sid,serverId,address,revision})` 通过持久索引核对指定的 Bot、签名地址、已分派角色和版本。返回 context 原生上下文定位与 host 承载信息。调用方还应查验实时归档、父会话和可执行情况。仅保存上下文定位，原文与模型上下文留在各自运行时。

## 用已有签名中继通信

由宿主传入已有 [客户端](../packages/peer-node/web/client.js) 和对应签名信箱的 [工单库](BN32.md)。跨机使用同一可达且已授权的中继，远程客户端走 HTTPS，SQLite、原生路径、密钥和执行环境各留本机。此功能不打开端口，也不建立跨中继联邦。

```js
import { createRoleMailbox } from 'peer-node/session-bots'

export function hostMailbox({ client, desk, serverId, participants, approve }) {
  return createRoleMailbox({ client, desk, serverId, bindings: participants, authorize: approve })
}
```

1. participants 只含本单已核实的本人和对端，每项为 `{sid,address,role,kind,revision?,serverId?,restricted?}`。仅 agent 可参与收发。memory、service、受限、暂停和归档项只供查看。宿主须在每次授权前后复核名册和任务版本，不把其他人的权限交给工作进程。
2. `await mailbox.discover()` 查询当前签名者的已有联系人，用 `matchRolePeers` 与本单映射作交集。relayOnline 是中继侧状态，canWake 仅表示有相应的等待者，均不能保证专用工单自动被取走。匹配多位同角色成员时指定 toSid。
3. `dispatch({taskId,role,task,toSid?})` 投递专用单人加密 ORDER。taskId 是 1 至 48 位字母、数字、下划线或连字符，以字母或数字开头。task 是获准分享的任务短说明。按同一发件人和任务编号去重。目标或要求变化需要新的决策，不能静默改投。
4. `pending({after,limit})` 分页读取候选编号，无自动签收。Webhook 通知只能提示取件，须在本人的候选页重新核对编号与序号。也可由宿主按需拉取。普通私信、回信、群发、转接通知和回执不触发任务。不要让其他收件程序抢先签收该地址的专用工单。
5. `receive(messageId)` 核准单封解密后验证协议、当前收件 sid、角色、版本、直接来源和路径。再由 desk.intake 复查发件人、落库并签收。返回的 order.key 交给获准的宿主执行器。签收、执行、复核、回复、对方阅读分别记录。既有工单库负责恢复未完成的签收和已领取工单。不要把通用 desk.collect 直接当作角色入口。
6. `forward({messageId,role,task,toSid?})` 需要获准读取原单并单独批准下一跳的短说明。只带任务号、收件标识及其版本、角色、此次说明、上封信指纹和路径指纹。拒绝重复路径和超过五跳的转发。最初来源与此前路径是上游声明，可信签名只覆盖直接发信者。回执按每一跳分别核验，不自动回传或扩散原信。
7. authorize 回调接收 action、stage、from、to 以及该阶段已有的 messageId、taskId、role、task。dispatch 使用 send，receive 使用 read 和 intake，forward 使用 read 和 send。只有明确返回 true 才继续。缺少授权时拒绝。宿主另行审批执行及回复。

进程间仅需本机提示时，`trigger({fromSid,toSid,messageId})` 记录引用，`claim(sid,leaseMs)` 按收件人顺序领取，`ack(sid,messageId,attempt)` 只确认本地处理。过期可重新领取，旧领取次数失效。不会签收真实私信。跨机请用上述签名工单。

## 验证与边界

从 packages/peer-node 运行 `PEERNODE_SESSION_INDEX="$SESSION_INDEX" node --test test/session-bots.test.mjs`。SESSION_INDEX 应为本人既有钩子索引的绝对路径。测试重算现有标识，按当前 CODEX_THREAD_ID 读取本线程事件，在临时目录关闭并重开索引，结束即清理。缺少实况输入会明确跳过。不生成测试身份。通过仅证明对应的元数据和持久化路径。

[Codex 官方钩子说明](https://learn.chatgpt.com/docs/hooks) 将 SessionEnd 限定于主线程。[DSH 会话事件](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.md) 包括提交后通知与回滚移除。[Freehand 配置说明](https://github.com/microsoft/FreeHand/blob/main/docs/config.md) 需结合安装版本核对事件。[Grok Bot 的 Webhook](https://docs.grok.com/grok-bot/routine-triggers#webhooks) 需要实际例程和路由，不能从名册推断已启用。此库没有实现平台登录、监听器部署、跨机网络开放或对任何模型的常驻保证。

## 私有任务记忆、团队和声望

本模块通过每次调用 promptFor 注入共同说明和本人工作记录。宿主应按原生会话、角色版本和独立工单范围恢复。第 4 版核心索引兼容第 2、3 版，升级时新增任务记忆、创建请求、团队和项目履历表。沿用原始登记器的会话标识，不修改该登记器的数据库。

- [bot-context.mjs](../packages/peer-node/lib/bot-context.mjs) 提供 contextFor、remember 和 reviewLesson。进度、经历、候选经验分别保存。跨单复用需要同一个 Bot、同一角色、独立复核身份、证据和宿主批准。未复核的经验不会注入为结论。
- [bot-collaboration.mjs](../packages/peer-node/lib/bot-collaboration.mjs) 按已核实的原生关系返回 lineage。observeTeam 导入已有团队的成员快照。teams 分开返回原生团队、已加入的本地团队和邀请。成员资格不授予执行或上下文读取权。reputation 按独立验收凭证统计本人项目履历。仅宿主可以导入证据，不能从在线时长、派生关系、工具自评或通信数量获得声望。正式中继的领域表现继续使用原来的 work_receipts 和 standing。
- [bot-tools.mjs](../packages/peer-node/lib/bot-tools.mjs) 导出 createBotTools。宿主绑定 core、sid、revision、serverId、address、taskId，按需提供 templates、mailbox、authorize、available、nativeTeam、createChild 和 resolveChild。把 definitions 与当步可用工具取交集，给本人注入 prompt()，按名称通过 call 调用。工具端不持有宿主客户端。优先复用原生团队。共享私有索引的成员可邀请、接受、拒绝和退出。创建请求先落盘，原生创建结果不明确时只复查原请求。没有签名地址时仅保留独立原生身份。
- 信箱 flow 查询受限的原信索引，flowBody 通过宿主的 readVisible 读取本人已获准查看的指定正文。授权不足或未接入阅读器时默认拒绝。不读 Bot 私有记忆、不自动签收、不写公共频道。
