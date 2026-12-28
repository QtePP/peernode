# macOS 单回合纯文本执行器

可信宿主可以用 [runHeadlessText](../packages/peer-node/runtime-daemon/headless-macos/index.mjs) 启动一个安装版 CLI，处理一条已获授权的非敏感文本。每次调用都新建会话。宿主负责选择并授权模型、确认内容适合发送，以及在需要时完成 [PeerNode 派单与签收](local-team.md)。

## 调用方式

使用 Node.js 24 或更高版本。下面的示例以 `packages/peer-node` 为工作目录，使用已安装的 CLI 和本机合成回复，全程无需模型账号。

```js
import { runHeadlessText } from './runtime-daemon/headless-macos/index.mjs'

const { text, proof } = await runHeadlessText({
  kind: 'codex',
  text: '请核对合成清单中的三项。',
  model: 'offline-test-model',
  signal: AbortSignal.timeout(30000),
  onEvent: ({ type, at }) => console.log(at, type),
  complete: async ({ model, signal }) => {
    signal.throwIfAborted()
    return { model, text: '合成清单共三项。' }
  },
})
```

- `kind` 必须为下表中的值。宿主直接传入函数，接口拒绝外部命令、参数、工作目录、地址、密钥、工具、旧会话 ID 等附加选项。
- `text` 必须是非空、格式良好、无 NUL 的 Unicode 字符串，最多 8,000 个 UTF-16 代码单元。Antigravity 还会拒绝嵌入的 `<USER_REQUEST>` 起止标记。适配器不会自动识别内容是否敏感。
- `model` 限 1 至 128 个 ASCII 字母、数字、下划线、点和短横线，首字符须为字母、数字或下划线。请传非敏感的模型标识。
- [单次文本网关](../packages/peer-node/runtime-daemon/text-gateway.mjs) 核对本机请求后，至多调用一次 `complete({ text, model, signal })`。回调只收到预先指定的原文、模型和本次取消信号。宿主应遵守该信号，返回 `{ model, text, usage? }`，其中模型必须一致，回复必须是非空纯文本，长度上限同输入。可选的 `usage` 为 `{ input, output, total? }`，取值均为非负安全整数。拒绝工具调用、错误模型或无效用量。
- 可选的 `onEvent({ type, at })` 只收到经校验的原生阶段名或 `provider.request`、`provider.answer` 以及 ISO 时间。回调应快速完成。取消会关闭监听器并终止本次 CLI。失败不会自动换模型、重试或调用其他账号。

## 已核对的安装版

| kind | 客户端版本 | 最长时限 | 主要限制 |
| --- | --- | --- | --- |
| `codex` | ChatGPT 内置 Codex CLI 0.180.0-alpha.5.1 | 300 秒 | 临时只读 `exec`，禁用守护进程、历史、搜索和子代理，校验 CLI 请求的 `xhigh` |
| `claude` | Claude Code 2.1.142 | 180 秒 | `--bare`、空工具集和设置源、单回合、禁用会话持久化，核对流式文本和最终回复 |
| `dsh` | DeepSeek Harness 0.4.0-rc.1 | 180 秒 | 安装版 headless 入口、只读权限、禁止审批，临时配置停用账号、持久化、工具和任务插件 |
| `antigravity` | agy 1.6.4 | 120 秒 | 独立文本角色、严格权限、关闭共享服务和斜杠命令，拒绝工具与子代理步骤 |

执行前会按适配器内固定的 SHA-256 校验对应安装文件。DSH 同时校验启动脚本、应用包和可执行文件。路径不符、符号链接、文件缺失或字节变化会返回 `NATIVE_INSTALL_CHANGED`。其他构建即使版本号相同也可能被拒绝。升级时需复核命令参数、沙箱规则、事件格式和 DSH 插件清单，再更新对应版本、摘要和回归测试。

## 进程与证据边界

每个子进程使用独立的 `/private/tmp` 私有目录、空工作区、临时 HOME、受限环境和一次性本地凭据。系统沙箱限制文件访问和可启动程序，只允许连接指定的临时回环端口。Antigravity 还需在回环地址启动内嵌监听器。宿主不读已有聊天、登录信息或客户端配置，不启动交互桌面。调用结束后关闭本次监听器并删除临时目录。

Codex 会自动加入环境信息、开发者指令和内置工具声明。子进程只连接本次专用过滤端口，过滤层另用独立凭据向网关重建单条纯文本请求。不会转发工具定义、原始请求头、路径或上下文。沙箱仅在该子进程中阻止系统代理发现，保留全局代理配置。Antigravity 的内置工具声明也会被网关丢弃。所有回复都由文本网关构造成原生文本事件。

成功要求进程正常退出、事件顺序有效、网关已完成、原生最终文本与回调回复一致。仅允许 Antigravity 在输出末尾多加一个换行。返回的 `text` 保留回调原文。`proof` 仅含 `runtime`、`version`、`status`、`exitCode`、`phases`、原生会话标识的 `sessionSha256` 和 `gateway`。网关记录 `kind`、`model`、`accepted`、`completed`，仅在回调提供时记录过滤后的 `usage`。回执不含原生会话 ID、正文、密钥、路径或原始诊断。

这些字段可以核对本次原生进程与本机回调。真实模型推理、上游推理强度、计费、派单身份和业务签收都需宿主另行核验。回调如果已经执行，后续中止或原生输出校验失败仍可能产生上游用量。

## 离线回归

从仓库根目录执行。第一条仅使用合成事件和回环测试服务器。第二条显式运行四个已安装的 CLI，模型回调仍为本机合成函数。

```sh
node --test packages/peer-node/runtime-daemon/headless-macos.test.mjs
PN_TEST_NATIVE=1 node --experimental-test-coverage --test-coverage-include='**/headless-macos/*.mjs' --test packages/peer-node/runtime-daemon/headless-macos.test.mjs
```

本次按单回合调用、隔离、拒绝异常和清理四类需求编写[测试](../packages/peer-node/runtime-daemon/headless-macos.test.mjs)。首次运行因入口缺失报 `ERR_MODULE_NOT_FOUND`。增加 Codex 过滤测试后，缺少 `codex.project` 的版本也按预期失败。实现完成后，默认测试 12 项通过，启用安装版后合计 18 项通过，适配器目录的行、分支和函数覆盖率分别为 99.24%、93.50%、95.92%。安装版测试覆盖四端合成回复、并发会话隔离、取消、失败和临时目录清理。未调用外部模型，未验证其他客户端版本或真实业务派单。
