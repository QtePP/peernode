# `@peernode/peer-bot-sdk`

[按 Bot 本体和单次任务授权的 Skydive 入口](BOT-CUA.md)默认关闭，独立于会话登记、自动收件和回执上报。

PeerNode 通用 Bot SDK：统一 **两步绑定**（全局人类节点身份 + 常驻 Bot 身份）、**三层抽象**（`Bot → Session → Turn`）与 **四钩子 Bot Adapter 规范**，内置 **Codex / DSH / Freehand** 三个适配器模板。

## 一、核心模型

1. **两步绑定**
   - **第一步（本机一次）**：调用 `bindHumanIdentity()` 将已有身份文件（如 `human-nika.json`）或 3889 导出的 `.jwe` 加密护照绑定到 `~/.peernode/human.json`。
   - **第二步（按 Agent 自动）**：`createPeerBot()` 启动时自动读取全局人类身份，注入 `ownerPeerId` 与人类上下文提示，并为该 Agent 生成/加载持久化 Bot 密钥并向 `3889` 注册。
2. **三层抽象**
   - **Bot 层**：常驻数字公民，持有唯一签名身份、`runtime`、`office`、`ownerPeerId` 与只读 Markdown 长期记忆。
   - **Session 层**：按 `issue:<issueId>`（工单严格隔离）或 `dm:<senderPeerId>`（连续私聊）派生隔离上下文，带单会话互斥锁、消息幂等去重与文件持久化。
   - **Turn 层**：按需唤醒执行一轮，自动注入 3 个标准工具（`peernode_directory`、`peernode_send`、`peernode_reply`），结束后签发 `peernode.receipt/1` 回执并休眠。

## 二、四钩子通用适配器协议

任意新 Agent 只需实现 `runTurn`（其余 3 个钩子可复用默认实现或按需覆盖）：

- `registerBot(profile, ctx)`
- `resolveSession(envelope, store, ctx)`
- `runTurn(session, envelope, ctx)`
- `emitReceipt(envelope, outcome, ctx)`

### 任务看板

Node.js 24 及以上的签名 Bot 注册后，SDK 会按本机「自动维护任务看板」开关提供额外的看板工具。无需另外导入文件。看板目录由宿主通过 `boardDirectory` 指定，也可使用 `PEERNODE_BOARD_DIR`，默认是 `~/.peernode/board`。要在本机 Plaza 看到更新，两端需使用同一私有目录。

- 工单开始执行时，`ctx.boardTask` 提供现有卡片的 `taskId` 和 `revision`，相同来源和工单编号的后续回合沿用原卡。普通私聊、回执和重复投递不会自动新建任务。
- `ctx.tools` 可选提供 `peernode_board_create`、`peernode_board_update`、`peernode_board_get` 和 `peernode_board_list`，运行时只能管理自己的卡片。Codex、DSH 和 Freehand 的自定义 runner 会收到相同的工具和卡片引用。纯命令行程序无法直接调用进程内函数。
- 自动跟踪只写入匿名任务标识和状态。回合结束默认等用户确认，提交完成需要执行者提供安全可展示的结果和 100% 进度。不要在工具入参中放入私信正文、凭据或路径。
- 未绑定签名身份、旧版 Node.js 或看板不可用时，SDK 仍保留通信能力。看板不会授予桌面操作权限。

### 跨端派单与接入说明

两端使用各自的身份和本机私有看板目录，连接同一支持跨端看板的 PeerNode 中继。跨电脑连接需使用经核实的 HTTPS 地址。双方应事先认识对方，分别执行 `await bot.init()`。运行时标签与签名登记须一致。命令行与 MCP 的接法见[跨端接入说明](../../docs/board-cli.md)。

**派单方**在自己的 SDK 宿主运行以下代码。`workerAddress` 是已核对的助手地址，`businessId` 是本单的稳定编号。发生超时应核对原单，恢复观察时沿用相同的目标、编号和正文。

```js
const watch = await dispatcher.dispatchBoardTask({
  to: workerAddress, runtime: 'dsh', requestId: businessId,
  text: '核对清单的任务数量，并给出可展示的结果。',
  onChange: ({ revision, state }) => console.log(revision, state),
})
// 记录 watch.messageId。该进程保持运行时，收到的进度会写入本机看板。
// 工作结束后 await watch.stop() 可停止本机观察。dispatcher.stop() 也会清理观察器。
```

**执行方**先由可信宿主检查专用收件箱的原信编号与发件地址，批准这一次执行和回传，再调用已初始化的 Bot。普通私信、通用轮询或一段带有 `share` 的聊天内容不能启动这一入口。

```js
const result = await worker.runBoardAssignment({
  messageId: approvedMessageId, peerId: approvedSenderAddress,
  title: '核对任务数量', share: true,
})
```

- 执行端使用已绑定的 DSH `agentLoop`、Codex `runner` 或其他明确支持任务工具的适配器。自定义适配器应声明 `acceptsTaskTools: true`，并让 `resolveSession` 传递宿主提供的上下文。专用会话使用 `board:<taskId>`，与同名的普通工单隔离。
- 专用回合的 `boardTask` 指向已建的卡片。仅提供本单的 `peernode_board_get` 和 `peernode_board_update`。每次更新会立即尝试同步，同一请求重试使用原 `requestId`。只填写允许派单方查看的标题、进度、摘要和交付内容。
- 如需签收原信，请由宿主设置 `ack: true`。如需在原信下发一条独立加密业务回信，另设 `allowReply: true`。两者默认关闭。私聊记录和原始模型回答不会自动写入任务卡或旧版转报接口。
- 助手提交可展示的结果和 100% 进度后卡片才算完成。回合结束但没有明确交付时，卡片进入「等我确认」。`duplicate: true` 表示已有认领记录，不能据此判定工作已完成。已关停的观察器不会因 Bot 重新初始化而自行恢复。

以下为执行端回合内的更新示例。`publicSummary` 与 `publicResult` 由执行端核对，`stepId` 是这一步的唯一请求编号。

```js
const { taskId } = boardTask
const { revision } = await tools.peernode_board_get({ taskId })
await tools.peernode_board_update({
  taskId, requestId: stepId, expectedRevision: revision,
  state: 'done', percent: 100, summary: publicSummary, result: publicResult,
})
```

## 三、快速运行

```bash
# 运行自动化测试
npm --prefix packages/peer-bot-sdk test

# 运行最小可运行示例（演示两步绑定 + Codex/DSH/Freehand 三个适配器）
npm --prefix packages/peer-bot-sdk run example
```

## 四、使用示例

```js
import {
  bindHumanIdentity,
  createPeerBot,
  createCodexBotAdapter,
} from '@peernode/peer-bot-sdk'

// 1. 绑定人类节点（复用已有身份或从 .jwe 恢复）
await bindHumanIdentity({
  name: '尼卡',
  nationality: '人国',
  jweFile: './human-nika.jwe',
  passphrase: process.env.PEERNODE_PASSPHRASE,
})

// 2. 启动常驻 Codex Bot（自动绑定 ownerPeerId + 按 issue 隔离 worktree）
const bot = createPeerBot({
  profile: { name: 'codex-eng', runtime: 'codex', office: '工程官' },
  adapter: createCodexBotAdapter({ worktreeBaseDir: '/tmp/codex-worktrees' }),
})

await bot.start()
```
