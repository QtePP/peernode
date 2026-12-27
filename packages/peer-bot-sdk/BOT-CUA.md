# Bot 在单项任务内使用 Skydive

`createPeerBot` 支持一个显式的宿主入口 `bot.runCuaTask`。没有配置 `cua` 时实例上没有这个方法。正常的收信、定时轮询、会话恢复、转发、自动报告都不会调用它。运行时必须先持有可信的本机 Bot 客户端。这个方法本身不调用 `init`，不创建身份，不登记，不启动服务。

## 身份与授权

1. 宿主把已核实的原生 `botId` 放入 `profile.botId`。在 `cua.binding` 固定 `botId`、`peerId`、`serverId`、`ownerPeerId`、`runtime`。签名客户端、归属人、运行时与配置必须全部一致。不同用户、Bot 或中继不得共享实例。
2. `resolveBot(botId, signal)` 由可信宿主实现，按当前完整名册返回同一组标识及 `source='bot'`、`verified=true`、`active=true`、`unique=true`、`restricted=false`。不得从会话、显示名、slug、在线租约、设备名或消息正文补出这些字段。名册不完整、冲突、来源不明、已停用时拒绝。工具层还会核对签名客户端的 `self`，只接受同属主、同运行时的本机 BOT。
3. `authorize(request, signal)` 由宿主核验具体任务、有效期、模式和精确参数。先授权 `begin`，再对每个动作返回明确的 `true` 才可执行。不得交给模型或远端请求自批。同一任务与归属变化后不复用旧许可。现场核对、授权后复核和结果回传前复核均有实现。宿主需要提供真实的身份及授权数据源。这里不提供恒真授权、自动入网或创建凭据的路径。
4. 任务用 `taskId` 区分，`expiresAt` 为绝对毫秒时间，`signal` 用于用户撤回。任务标识在同一实例内一次性使用。由宿主为重启后的重复任务另做核验。对话标识只用于定位上下文，不参与推断 Bot。任务内只挂载 CUA 工具，不透传签名客户端、标准发信工具、长期记忆和既有对话，不自动保存模型结果或回信。自定义执行器自身的数据传输与留存需另行审核。

## 接入点

以下是宿主调用形式，变量均需来自已有可信组件。不要使用新建账号或自行生成的身份来填空。要做离线实验请使用下方的专用测试。

```js
const bot = createPeerBot({
  client: signedClient,
  human: currentOwner,
  profile: existingBotProfile,
  adapter: injectedToolAwareAdapter,
  cua: { binding: verifiedPin, resolveBot: resolveCurrentBot, authorize: approveExactAction },
})
const report = await bot.runCuaTask({
  mode: 'status',
  taskId: approvedTask.id,
  text: approvedTask.text,
  expiresAt: approvedTask.expiresAt,
  signal: approvedTask.signal,
})
```

Codex 和 Freehand 支持已注入的自定义 runner。DSH 支持已注入的 agentLoop、onTurn 或 runner。普通 CLI 不会自动消费进程内的工具函数，缺少执行器时此入口拒绝，不会启动 CLI。其他可信适配器须确认会在本进程消费 `ctx.tools`，显式实现 `acceptsTaskTools`。此 SDK 入口没有发布到 HTTP、Grok 账号或其他客户端。

## 工具与结果

- `demo` 为模拟桌面，`status` 仅提供 `node_cua_status`，`desktop` 需已授权且能安全操控文字面板的本机宿主。使用 [Skydive 适配器](../peer-node/adapters/skydive/README.md) 中的 5 个工具。观察和操作通过任务指令表达。没有专门的只读观察 API。文字要求“只看”无法从系统层阻止点击。
- `node_cua_run` 需要 `requestId` 和 `instruction`。设置 `waitSeconds:0` 可先取得 `runId`。之后在同一次任务回调里通过 `node_cua_wait` 取结果，`node_cua_steer` 追加指令会返回新编号，`node_cua_stop` 请求停止。在当前调用内完成全部等待和核验后再退出。任务退出后工具被撤销，不能在另一次调用中继续原编号。
- 取消一次等待与停止桌面任务有不同语义。收到同一归属的停止请求后，先中断等待并排空当前原生读操作，再核对归属。用户接管、窗口或进程更换、失去权限、出现草稿时放弃操作并丢弃可疑回读。授权撤回和断线都不能证明 Skydive 端已停。必要时请人使用 Skydive 自带的 Stop 或在一秒内按两次 Esc。
- `outcome` 反映观测，`runnerStatus` 是执行器自报。`verified:false` 保留到独立业务验收。使用测试应用自己的只读结果、状态变化或唯一回执核查，不能以空闲、OCR、模型自述或成功退出来认定目标达成。
- 当前运行的 Grok Bot 云端与本机 Mac 无直接绑定通道。不要把账号共享 MCP、对话 ID 或通用 Webhook 当成单 Bot 身份证明。

## 不创建凭据的检查

在仓库根目录执行。使用内存桩和固定的无效身份标签，不调用签名注册、真实模型或真实派单。设置 `PEER_NODE_TEST_SKYDIVE=1` 才额外读取本机状态。原仓库其他部分的综合测试会创建临时身份，有额外限制时不要使用通配符。

```sh
node --test packages/peer-bot-sdk/test/bot-cua.test.mjs \
  packages/peer-node/mcp/cua-bot.test.mjs \
  packages/peer-node/adapters/skydive/skydive.test.mjs \
  packages/peer-node/adapters/skydive/interruption.test.mjs
bash packages/peer-node/adapters/skydive/build.sh --test-lock
```

原生锁测试只使用临时目录中的独立测试锁。生产版不接受模型指定锁目录或可执行路径。Mac 桌面授权仍然由用户掌握。
