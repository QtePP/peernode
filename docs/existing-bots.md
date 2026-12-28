# 用无头入口联系已有 Bot

先核对原宿主和 Bot，再决定是向主会话投递，还是续接一段指定对话。工作目录、模型名和显示名都不能单独证明身份。对已运行的会话应使用原宿主的队列，避免两个进程同时写入一份历史。

## 选择已有入口

| 当前 Bot 在哪里 | 接入方式 |
| --- | --- |
| Orca | 在原宿主用 `orca bot list --json` 核对完整 Bot ID 与所用 Agent。由已授权的 Orca 发件方用 `orca orchestration send --to bot:<id> --type question --subject '<主题>' --body-file <文件> --json` 投递到 Home Chat。要指定已有聊天时，另传 `--chat <原聊天 ID>`。核对原消息 ID 的回信。参考 [Bots](https://orca.dev/docs/bots)、[Orchestration](https://orca.dev/docs/cli/orchestration) 和 [无界面服务](https://orca.dev/docs/remote-servers)。 |
| 现有 acpx 共享会话 | 用宿主原来的 [acpx/runtime](https://github.com/openclaw/acpx/blob/main/docs/shared-sessions.md) 连接。PeerNode 只查找并核验已有记录，请见下方的 `askExistingAcp`。 |
| 自有 PeerNode 宿主 | 通过 [createLocalTeam](local-team.md#已有本机中继和身份时的接入方式) 复用已授权的独立签名客户端身份和已有执行器。已初始化的本机实例可用 `node packages/peer-node/local.mjs --list` 核对。此命令不会添加成员。 |
| 只有原生 CLI 的持久会话 | 由该会话的受信宿主使用下方的原生命令。先核对原配置、工作目录、会话可用性与授权，不在错误的 ID 上尝试发送。 |

## 开源共享会话接口

适用条件为发件方与接收方已经在同一 PeerNode 本机实例登记，目标会话也已在原 acpx 宿主中存在。宿主提供经过审核的绑定，包含接收方 `alias` 和 `runtime`、acpx 的 `agent`、`cwd`、`sessionKey`、`acpxRecordId`、`backendSessionId`，以及原生提供方返回的 `agentSessionId`（如有）。这些值由机主绑定，不能从消息正文接受。

以下示例供已有集成使用。`sender` 和 `recipient` 是经过核验的完整名册项，`job` 只含 `from`、`to`、`ref`、`title`、`text`。`authorize` 必须对本单返回 `true`。运行时的模型、工具和授权取决于原宿主，调用前核实允许的网关与历史处理范围。

```js
import { askExistingAcp } from './packages/peer-node/board/existing.mjs'

export async function deliver({ home, sender, recipient, binding, job, runtime, authorize, signal }) {
  return askExistingAcp({ home, sender, recipient, binding, job, runtime, authorize, signal })
}
```

`runtime` 由原宿主通过 `createSharedAcpRuntime` 提供。已用 `acpx@0.27.4` 验证。此接入不安装依赖、不添加 Bot、不执行 `ensureSession`、不切换原模型，也不会关闭已有会话。仅确实拥有客户端生命周期的宿主可在结束时调用 `shutdown()`。

PeerNode 在提交前与任务后均调用 `findSession` 和 `getStatus`，检查记录、工作目录、提供方 ID 和关闭状态。投递使用 `startTurn`，以原信 ID 为请求 ID。仅收集回答正文，要求正常结束且最后请求 ID 一致。回复以私信交付，卡片保留「等我确认」。改名、绑定不符、加载失败或结果不明时应核对原单，不改派、不静默新建。

## 原生会话入口

| 运行时 | 精确续接形式 |
| --- | --- |
| [Codex](https://developers.openai.com/codex/noninteractive) | `codex exec --json resume <threadId> -` |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/bundle/headless) | `dsh --profile headless --session-id <sessionId> --json --permission-mode read-only --approval-policy never -` |
| [Antigravity](https://antigravity.google/docs/cli/conversations/) | `agy --conversation <conversationId> --print --output-format stream-json`，配合原角色与原目录 |
| [Claude Code](https://code.claude.com/docs/en/headless) | `claude --resume <sessionId> --print --output-format stream-json --verbose` |

表格只描述如何寻址。执行前还需要保留对应的原生数据目录和持久化设置，并由原宿主限制工具与授权。避免使用 `--last`、不带 ID 的 `--continue` 或按最新活动时间选择。Antigravity 的桌面绑定与 CLI 对话应分别核对。DSH 的桌面、headless 和自定义子会话也不保证能直接互换。

原生续接可能把历史上下文一并送到模型。不能为了切换到另一条网关而默认转发旧会话。若只获准使用本次文字，可使用[单回合接口](headless-macos.md)，它保留本机 Bot 身份，单独新开原生临时会话。

## 验证范围

- [签名接入测试](../packages/peer-node/test/board-existing.test.mjs)核对目标、丢失的绑定、错误 ID、关闭的会话、晚到回执、失败回合和同号复查。
- 实际的 acpx 包与隔离的 ACP 测试服务联合运行。已存在的测试记录在进程切换后保留原会话，成功回信一次。强制加载失败时未创建新会话。
- 四个安装版 CLI 各自通过了临时会话的跨进程续接，使用本地合成模型。没有将用户已有业务会话自动重定向到其他网关。
