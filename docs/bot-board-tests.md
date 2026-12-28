# 助手任务看板验证记录

本次从用户使用流程编写测试。用户在会话里交办工作，打开本机 Plaza 查看进度，按助手关闭或恢复自动维护。技术细节留在集成文档，查看任务无需手动导入文件。

## 结果

隔离环境使用临时 Bot、单独的操作系统用户目录、SQLite、随机回环端口和独立的浏览器上下文。实际执行了签名中继、stdio MCP、Plaza HTTP 服务和浏览器间的读写。模型回答和任务内容均为合成输入。

| 验证 | 初始失败 | 通过条件及测试 |
| --- | --- | --- |
| 本机看板 | 初始三个界面测试失败，缺少新的状态、设置和卡片 | [Plaza UI](../apps/plaza/test/bot-board-ui.test.mjs) 覆盖四列、取消历史、角色、交付详情、轮询刷新、切换身份和失权清理 |
| 签名接入 | 合格的 Bot 枚举到 0 个看板工具 | [MCP](../packages/peer-node/mcp/adapter.test.mjs) 验证工具注册、停用即时生效、重新启用、旧客户端和跨 Bot 权限 |
| 存储与读取 | 缺少存储及本机路由，七项测试失败 | [本机存储](../packages/peer-node/test/bot-board.test.mjs) 与 [Plaza 访问](../apps/plaza/test/local-board.test.mjs) 通过版本冲突、重试、同编号隔离、同源限制和本人授权检查 |
| 运行时 | 早期只有三项通信工具，标准执行器丢失任务引用 | [Bot Adapter](../packages/peer-node/adapters/bot-adapter/board.test.mjs) 确认同一发送者对同一工单的后续回合复用卡片。重放不重建，显式交付保留，运行结束默认待核对，异常释放作用域 |
| SDK | 缺少签名登记和执行上下文，三个用例失败 | [SDK](../packages/peer-bot-sdk/test/board.test.mjs) 覆盖工具、任务引用、关闭权限和旧环境降级 |
| 暂停与再次上报 | 停用后仍显示活动状态 | 上次进度单独标记，重复写入或重新开启不会冒充新报告。执行者可补充可展示的标题 |
| 端到端 | 早期只能单独测试原型和工具 | [真实回环联测](../packages/peer-node/mcp/board-plaza.test.mjs) 从建卡到 45%、关闭写入、重新开启、等待确认和最终交付，无需重启客户端。公共状态不含交付物 |

## 复测

先按仓库说明安装 PeerNode 和 MCP 子项目的锁定依赖。启用界面测试需要 Playwright 与 Chromium。下面的命令在仓库根目录执行，使用 Bash 或 Zsh。请用隔离的临时 HOME 和看板目录，并按本机实际安装指定 `NODE_PATH`、`CHROMIUM_BIN` 和 `PEER_NODE_DSH_CHECKOUT`。

```sh
export PN_OFFLINE_UI=1
export PEER_NODE_BRIDGE_STRESS=1
node --test --test-concurrency=3 \
  apps/plaza/test/*.test.mjs \
  packages/peer-node/test/*.test.mjs \
  packages/peer-node/mcp/*.test.mjs \
  packages/peer-node/adapters/{bot-adapter,codex,dsh}/*.test.mjs \
  packages/peer-node/runtime-daemon/*.test.mjs \
  packages/peer-bot-sdk/test/*.test.mjs
```

Node.js 24.24.0 下上述范围共 443 项，435 项通过，0 项失败，8 项跳过。跳过项为 7 个 Windows 专用检查和 1 个需显式开启的真实桌面状态检查。旧版 355 像素宽度的测试在私信编辑器展开时检查了被遮挡的地图。测试现先验证编辑器确实展开，再收起编辑器，分别在切换到看板前和返回后核对地图可见性。

```sh
node --test --test-concurrency=3 --experimental-test-coverage \
  --test-coverage-include='packages/peer-node/board/*.mjs' \
  --test-coverage-include='packages/peer-node/mcp/board.mjs' \
  --test-coverage-include='packages/peer-node/adapters/bot-adapter/board.mjs' \
  --test-coverage-include='apps/plaza/local-board.mjs' \
  --test-coverage-include='packages/peer-bot-sdk/src/task-board.mjs' \
  packages/peer-node/test/bot-board.test.mjs \
  apps/plaza/test/{bot-board-ui,local-board}.test.mjs \
  packages/peer-node/mcp/{adapter,board-plaza}.test.mjs \
  packages/peer-node/adapters/bot-adapter/board.test.mjs \
  packages/peer-bot-sdk/test/board.test.mjs
```

Node.js 26.15.1 的专项运行共 51 项通过。以上列出的新模块行覆盖率为 98.80%，分支覆盖率为 92.15%，函数覆盖率为 100%。未统计浏览器脚本及整个仓库的覆盖率。包含旧 DSH 原生加载器的完整回归采用 Node.js 24，Node.js 26 不接受该加载器使用的 TypeScript transform 选项。

本次验证限于同机接入。没有向外部 Bot、生产环境或云设备发任务，也没有验证跨设备实时同步或授权后的真实业务结果。
