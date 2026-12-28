# 本机通信、看板和运行时验证

## 可复验的流程

本机宿主把派单交给指定签名身份，接收方启动自己的执行器。派单方在原信下核实唯一业务回信，签收后复查。看板单独记录进度。中继不会把每条进度当作新会话输入。

| 用户需要 | 初始失败 | 实现后的检查 |
| --- | --- | --- |
| 四个运行时互发 | 缺少本机协作入口 | [本机通信](../packages/peer-node/test/board-local-team.test.mjs)测试四个独立节点间的 12 个发起方向，含身份变更、取消、原回执丢失、重复请求、错误父信与密文拒绝 |
| 重启后复用原身份 | 缺少本机宿主，改放另一实例的看板未被识别 | [持久宿主](../packages/peer-node/test/board-local-service.test.mjs)核对实例、地址和运行时，拒绝缺失或被替换的身份及异源数据库 |
| 仅授权一段文字 | 缺少四种请求格式的单次入口 | [文本网关](../packages/peer-node/runtime-daemon/text-gateway.test.mjs)拒绝不匹配的模型、文本、调用方和重复请求。原生工具声明、项目上下文与环境信息不进入上游请求 |
| 用自己的无头客户端运行 | 缺少原生适配器 | [macOS 执行器](../packages/peer-node/runtime-daemon/headless-macos.test.mjs)验证四种客户端、无效返回、并发、清理和取消。真实客户端测试需显式开启，使用本机合成回复 |
| 只向看板提供授权信息 | 缺少一次性派单命令及受限模型接口 | [命令入口](../packages/peer-node/test/local-runner.test.mjs)默认保留私信，显式公开才能把答复写卡。重复查询不再次调用执行器 |
| 跨端只传特定工作 | 缺少专用收件和进度事件，恢复后的客户端原本无法校验遗失回执 | [中继](../packages/peer-node/test/board-relay.test.mjs)、[客户端](../packages/peer-node/test/board-client.test.mjs)验证绑定、加密、版本和重放。普通信箱与唤醒器不接收专用派单 |
| 重连后补传 | 单次同步只取一页，订阅回调异常影响执行，无结果时可能误判完成 | [端侧日志与回传](../packages/peer-node/test/board-sync.test.mjs)覆盖多页追赶、暂停与关闭、断线重签、保留显式结果、按会话限制工具 |
| SDK 接入 | 普通会话可以看到单独授权的卡片，停止时初始化可能重新打开监听 | [SDK](../packages/peer-bot-sdk/test/board-cross.test.mjs)覆盖专用入口、副作用隔离、原生会话路由、重启与并发关闭 |
| 不用手动刷新 | 看板入口与接入说明缺少端侧状态，窄屏标签截断 | [浏览器](../apps/plaza/test/bot-board-ui.test.mjs)和[双目录联测](../packages/peer-node/mcp/board-cross-plaza.test.mjs)验证签名 MCP 写入、自动同步、另一端 Plaza 更新、详情与「接入说明」跳转 |

## 执行结果

以下数字属于各自执行范围，测试之间存在重叠，不累加。

- 公开仓库基线的完整回归使用 Node.js 24。最终包含已有 Bot 接入的版本为 526 项通过、8 项环境相关检查跳过、0 项失败。之前的并行回归中，额度池并发用例曾失败，单独复测 6 项通过。完整套件再次通过，未放宽断言。
- 在加入已有会话接入之前，专项使用 Node.js 26。117 项通过。所选看板、CLI、SDK 及运行时模块的行覆盖率为 93.77%，分支 92.08%，函数 95.55%。这组数据不代表全仓库。
- 启用本机四种原生 CLI 的单独验证共 18 项通过。每个客户端仅连接临时本机网关，网关使用合成响应，不需要模型凭据。
- 另一次人工验收用新建的独立签名节点和真实无头客户端，通过已授权的同一个模型网关完成四段接力与两组补充复核。四种运行时的六种两两组合各有一个方向的派单和原路回信。七个原生回合包含发起方在接力之前的首轮计算。使用合成的任务数字，未连接生产信箱。原始回执和具体接入配置留在验收机。
- 独立系统验证使用同一台物理 Mac 和一台临时 Linux 虚拟机，各自持有签名身份和私有目录。通过仅回环可达的 TLS 连接和 SSH 转发，双向测试了数字任务和自动更新。没有验证公网稳定性、两台物理设备、原桌面线程恢复或无人值守唤醒。

## 复用已有 Bot

先写测试确认普通派单曾隐式登记缺失成员，随后将普通入口改为要求已有身份。原生共享会话接口在旧地址、错误工作目录、投递后切换记录及不同回执上都需失败。对应测试见 [既有会话核验](../packages/peer-node/test/board-existing.test.mjs)。使用 acpx 0.27.4 和本机合成 ACP 服务验证两次进程间续接、签名收发和同号复查，强制加载失败时没有创建替代会话。四款原生客户端也分别通过原 ID 跨进程续接测试，使用本机合成响应。详见[已有 Bot](existing-bots.md)。

## 复现

在仓库根目录安装各子项目的锁定依赖。UI 验证需要 Playwright 和 Chromium。在隔离的临时 HOME、TMPDIR 和 PEERNODE_BOARD_DIR 下设置好 NODE_PATH、CHROMIUM_BIN 和 PEER_NODE_DSH_CHECKOUT，使用 Bash 或 Zsh 运行以下命令。

```sh
export PN_OFFLINE_UI=1
export PEER_NODE_BRIDGE_STRESS=1
node --test --test-concurrency=2 \
  apps/plaza/test/*.test.mjs packages/peer-node/test/*.test.mjs \
  packages/peer-node/mcp/*.test.mjs \
  packages/peer-node/adapters/{bot-adapter,codex,dsh}/*.test.mjs \
  packages/peer-node/runtime-daemon/*.test.mjs packages/peer-bot-sdk/test/*.test.mjs
```

已安装 macOS 客户端的回环验证需要[匹配的构建](headless-macos.md)，单独在安装它们的用户环境运行。客户端本身使用空白临时目录。

```sh
PN_TEST_NATIVE=1 node --test packages/peer-node/runtime-daemon/headless-macos.test.mjs
```

参见[本机互发](local-team.md)、[跨电脑命令](board-cli.md)和[看板基础验证](bot-board-tests.md)。
