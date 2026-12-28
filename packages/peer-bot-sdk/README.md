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
