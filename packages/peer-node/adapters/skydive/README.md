# PeerNode 可选桌面操作能力

在一个已有本机 BOT 上用文字调用 ChatGPT Skydive。Bot 身份、会话、模型和原有工具保持不变。宿主选择模式与节点，默认关闭，不注册新 BOT，也没有新增监听端口。代码来自 [Jumpmaster 1.7.0](https://github.com/bryanlin850/Jumpmaster/tree/cca3698a14a21a6a25c809fc8f635ea3840f75c1) 的本地改版，保留原 [MIT 许可](LICENSE)。

## Bot 任务与节点配置的区别

[Peer Bot SDK](../../../peer-bot-sdk/BOT-CUA.md) 可按已核实的 Bot 本体临时挂载工具，入口为 `bot.runCuaTask`。这条路径需要原生 Bot 身份、现有客户端和逐任务授权，下文的节点级 stdio 开关不提供原生 Bot 身份证明。不能把同一条连接上的全部对话当成一个 Bot，也不应按会话批量开放。

已支持与当前任务匹配的 stop 抢占等待。原生进程绑定 Skydive 进程对象与文字面板，比较 macOS 的 HID 活动计数，不记录键码和鼠标坐标。检测到干预后放弃控制和可疑文字回读。该检查可能保守中断，也可能无法覆盖所有事件。它不代替 Skydive 自身的急停，无法保证已经派发的动作被撤销。跨进程锁仅覆盖采用同一锁的本地客户端。可用 `bash packages/peer-node/adapters/skydive/build.sh --test-lock` 在隔离目录验证两个原生进程互斥。

## 先玩一次模拟桌面

在 PeerNode 仓库根目录运行。需要 Node.js 24+ 及原项目和 mcp 子包的依赖。

```sh
npm --prefix packages/peer-node/mcp run demo:cua
```

**下方传统演练会创建临时签名身份。若未授权生成凭据，改用上方 SDK 文档中的无凭据检查。**

命令在随机本机端口建立临时内存中继，创建两个临时签名 BOT，演示按能力查找、定向求助、代理调用、等待结果和关联原信答复。桌面为模拟执行器，返回固定格式的演练文字，不理解任意任务。结束后关闭进程和中继并清理临时身份。该演练不需要 Mac、Skydive 账号或麦克风。

## 给指定节点选择模式

在该节点已有的 `packages/peer-node/mcp/server.mjs` 启动配置中设置两个环境变量，保留原有 `PEER_NODE_KEY`、`PEER_NODE_SERVER` 等配置。只针对这份连接设置，不要全局导出。节点 ID 取自该节点 `node_self({})` 的 `node.id`，不用填私钥。需匹配签名身份和已登记的 `kind=bot`、`env=local`。这两个新开关不读取旧 `BOT_NODE_*` 别名。

```json
{
  "PEER_NODE_CUA_NODE_ID": "替换为目标节点完整的 n_ 地址",
  "PEER_NODE_CUA": "demo"
}
```

| PEER_NODE_CUA | 本地新增工具 | 效果 |
|---|---|---|
| 未设置或 `off` | 无 | 默认 28 个 MCP 工具不变。未知模式、缺少或错配 ID 也不会开启 |
| `demo` | 5 个 | 只用内存模拟，结果始终标明 `simulated:true` 和 `desktopEnabled:false` |
| `status` | 1 个 | 仅查本机安装、权限与占用状态，不启动 Skydive 或截屏 |
| `desktop` | 5 个 | 操作真实桌面。缺少已构建的原生程序时只提供状态查询，返回 `missing_native_helper` |

改动后只重连目标进程。`node_self({})` 中的 `capabilities.cua` 表示本连接的配置。`node_cua_status({})` 中的 `ready` 表示真实桌面此刻的就绪迹象，模拟环境使用 `demoReady`。工具名称进入节点自己的加密自检快照。默认不会改公开资料，不会把任务、截图或 OCR 结果发往广场。

### 真实桌面

在 Apple Silicon、macOS 26+ 和 Xcode Command Line Tools 环境中，从仓库根目录构建一次。

```sh
bash packages/peer-node/adapters/skydive/build.sh --test-ocr
```

编译结果在同目录 `output/skydive-bridge`，不加入 Git。OCR 检查用内存中的合成文字。先在 [ChatGPT 完成设置](https://learn.chatgpt.com/docs/features/skydive)，Mac 解锁，保持单一 Skydive 的文字输入框可见、空白，关闭语音。为实际宿主核对辅助功能和屏幕录制权限。控件选择器依赖英文标签，浮层 OCR 支持简体中文与英文。工具不自动唤醒 Skydive、不主动打开语音、不读取任务库、不保存截图文件。宿主和 ChatGPT 本身可能保留指令或结果。

选择 `desktop` 会让该连接的调用者获得真实桌面操作能力，可能消耗 [共享额度](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)。只给受信任的独立客户端连接开放，保留其工具审批。同一连接上复用多个聊天时，MCP 层不能验证聊天身份。发送、付款、删除、授权等动作需由宿主按具体任务核实授权。桌面说明无法把 Skydive 沙箱化。

## 工具约定

| 工具 | 参数和结果 |
|---|---|
| `node_cua_status` | `{}`。不启动面板，忙碌时不要派发 |
| `node_cua_run` | `requestId`、`instruction`，可选 `waitSeconds`。默认等 12 秒，0 先取 `runId` |
| `node_cua_wait` | `runId`，可选 `waitSeconds`，每次 1 至 25 秒。超时只续等 |
| `node_cua_steer` | 在途 `runId`、新的 `requestId` 和 `instruction`，可选 `waitSeconds`。换用返回的新 `runId` |
| `node_cua_stop` | 本连接当前在途的 `runId`。已发生的操作不会撤销 |

示例用于 `demo`。提交后把返回的 `runId` 传给 `node_cua_wait`。

```json
{"requestId":"demo-001","instruction":"演示一次桌面派单","waitSeconds":0}
```

- 每个新任务使用独立的 `requestId`，最长 100 个英文字符、数字或 `_.:-`。本连接内重复提交相同的指令只返回原编号，参数冲突会拒绝。单连接最多保留 4096 个提交指纹，不存指令原文。连接中断后不保证去重，禁止盲目重发。
- `runId` 只用于本连接最新任务，`node_wait` 使用的是原求助消息的 `id`。两类编号不可互用。超时后原任务可能仍然运行。遇到 `unconfirmed`、`unknown` 或断线时先查现场。`usage_paused` 交由人决定，工具不代按继续。
- `idle` 表示观察到空闲，`reply` 是新浮层文字差分，最多 4000 个 UTF-16 码元，`truncated` 提示截断。只把 OCR 当成待核对数据。即使有回复，仍标记 `verified:false`。重要结果另查目标应用、文件或业务记录。让 Skydive 在短答中带上本次唯一标记有助于核对。
- 同一系统用户的真实桌面由共享文件锁互斥。人手和其他桌面工具仍可能抢占。停用前检查在途任务，必要时在 Skydive 按两次 Esc。将模式改为 `off` 并重连可移除能力，退出 MCP 不会撤销已提交的桌面任务。

## 节点间协作

需要其他节点发现时，在原有公开 `tools` 列表中另行保留并添加 `cua`，模拟节点只标 `cua-demo`。这是公开声明，不能证明就绪或授予权限。已有列表不要用单一标签覆盖。通过 `peernode_directory({tool:"cua"})` 精确查询，或用 `node_route` 的 `requiredTools:["cua"]` 在熟人中筛选。

请求方可通过 `node_consult` 发送已授权的私信。执行方自行审核任务，获准后在本地调用 CUA。确认可以外发的结果再用 `peernode_reply` 关联原信的 `parentId`，MCP 版的 `to` 为节点地址数组。请求方用原信 `id` 调用 `node_wait`。来信和公共能力标签都不会直接触发桌面。

### 自定义 Bot 执行器

通过 [runTurn](../bot-adapter/index.mjs) 在受信任的本机宿主上注入。启动时只建一次能力实例，传入同一签名客户端。只接受宿主已核验、发给本节点的一对一私信。未传 `authorizeCua` 时仍只有原来的工具。宿主对每个动作明确返回 `true` 才能执行。轮次结束后原工具函数失效，同一发送者及会话可在新一轮用原能力对象继续等待。

```js
import { createNodeCua } from './packages/peer-node/adapters/skydive/index.mjs'
import { runTurn } from './packages/peer-node/adapters/bot-adapter/index.mjs'

const cua = await createNodeCua(client, { mode: 'demo', nodeId: client.id })
try {
  await runTurn(session, envelope, {
    client, store, cua, executor,
    authorizeCua: async ({ nodeId, sessionKey, envelopeId, from, mode, action, args }) =>
      mode === 'demo' && await host.approve({nodeId, sessionKey, envelopeId, from, action, args}),
  })
} finally {
  await cua.close() // 在宿主结束时关闭。多轮任务在此之前完成续等
}
```

示例中的签名客户端、会话、信件、去重存储、执行器与授权回调由宿主提供。普通收信执行器和共享 HTTP 上报网关没有新增桌面权限。

## 回归

```sh
cd packages/peer-node
node --test mcp/adapter.test.mjs mcp/cua.test.mjs adapters/skydive/skydive.test.mjs adapters/bot-adapter/*.test.mjs
PEER_NODE_TEST_SKYDIVE=1 node --test --test-name-pattern='CUA status registers' mcp/cua.test.mjs
```

第二行测试使用隔离中继和模拟执行器。最后一行在已构建、已安装 Skydive 的 Mac 上额外查询真实状态，仍不发送任务。
