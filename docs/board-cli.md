# 跨端任务看板接入说明

在一台电脑派单，在另一台电脑用执行助手的原身份上报。派单方打开本机 Plaza 的「任务看板」，可以查看进度和交付结果。下面的命令用于接入和联调。日常查看进度无需选文件、复制数据库或导入聊天记录。

## 两端准备

- 使用 Node.js 24 或更高版本，在仓库的 `packages/peer-node` 目录执行命令。两端均需使用支持 `boardProtocol: 1` 的同一 PeerNode 中继。异机连接填写经过核对的 HTTPS 地址。仅在本机联调时使用回环 HTTP。
- 复用各自已登记、互相认识的身份。用 `--server` 和 `--key` 指定本端的中继和**本端自己的**身份文件，或在每台电脑分别设置 `PEER_NODE_SERVER` 和 `PEER_NODE_KEY`。不要传送私钥、复制对方的身份文件或以同名助手替代原助手。
- 以下命令使用上述环境变量。`$WORKER` 是执行助手的完整节点地址，`$OWNER` 是派单方的完整地址。`$RUNTIME` 必须和执行助手登记的运行时完全相同，两端大小写也要一致。可通过 `node cli.mjs self` 核对本端身份。
- 每端使用独立的本机私有目录，默认是 `~/.peernode/board`。如使用 `PEERNODE_BOARD_DIR`，请设为绝对路径。同一台电脑上的命令、[单身份 MCP](../packages/peer-node/mcp/README.md#自动维护任务看板) 和 [Plaza](../apps/plaza/README.md#助手任务看板) 要使用同一目录。

## 派单方

为本次派单选择一个未用过的稳定编号。下面的示例只传一条非敏感请求，正文经标准输入读取。也可以将 `< 任务.txt` 放在命令末尾，代替示例中的管道。`board-send` 不接受 `--text`。

```sh
printf '%s\n' '核对示例清单的条数，并交付一行结论。' |
  node cli.mjs board-send --to "$WORKER" --runtime "$RUNTIME" --requestId checklist-001
```

保存返回的 `messageId`。如发生超时，先核对原记录，重试须沿用同一编号、收件地址、运行时和正文。不要为同一请求另换编号。`duplicate: true` 表示返回已有记录。

将 `$MID` 设为此次返回的 `messageId`，再启动观察。

```sh
node cli.mjs board-watch --messageId "$MID" --peer "$WORKER" --runtime "$RUNTIME"
```

命令输出当前节点 `id`、对方 `peer`、本单 `taskId` 和同步状态。初始 `revision` 为 0 时，代表尚未收到建卡记录。助手上报后，打开的 Plaza 会自动刷新。请勿将中继接受派单或收到进度视为任务验收。

## 执行端

```sh
node cli.mjs board-inbox
```

按 `messageId`、`seq` 和 `from` 核对此单，确认派单方在允许范围内。`board-inbox` 只读本人的专用派单目录，既不解密正文也不签收。可用 `--after`、`--before`、`--limit` 分页，或加 `--includeAcked` 查已签收的记录。

执行端需由可信宿主决定是否执行。下面两种接法任选一种，同一任务只运行一个执行器。

- **已有 MCP 工具的助手**。在本人授权后运行下方 `board-share`，`--share` 表示同意这一单回传可展示的内容。把返回的 `taskId` 交给在该电脑上运行的原助手。由它在已获授权的工作中调用 `peernode_board_create` 建卡，再用 `peernode_board_update` 和最新版本更新。这一命令不会启动模型、运行命令行任务、代发业务回信或签收。正文由原生宿主在单独授权下读取。
- **集成原生运行时的宿主**。可使用 [runBoardAssignment](../packages/peer-node/board/executor.mjs) 绑定本单和本机受信执行器。它在认领成功后才进入执行回调，并单独检查签收和回复授权。此时无需另开 `board-share` 或重复建卡。

```sh
node cli.mjs board-share --messageId "$MID" --peer "$OWNER" --runtime "$RUNTIME" --share
```

分享范围限于这一张卡的标题、摘要、状态、进度和结果。不要在这些字段填写私信、联系方式、凭据或私有文件内容。其他任务和参与人名单不会随这张卡导出。工具调用需使用稳定的请求编号。可用 `peernode_board_get` 查询当前版本。进度未知时填 `null`，明确交付时使用 `done`、100 和可展示的结果。

## 停止、恢复和关闭

| 希望做到的事 | 操作 |
| --- | --- |
| 只同步一批记录后退出 | 在 `board-watch` 或 `board-share` 后加 `--once`。每批最多 32 个版本，继续执行原命令可补齐积压 |
| 调整持续同步的频率 | 默认 1500 毫秒，可加 `--intervalMs 3000`。范围 100 至 3600000 毫秒，和 `--once` 互斥 |
| 停止本机同步 | 按 Ctrl+C。保留原单，恢复时使用原身份、原目录和原参数 |
| 暂停某个助手的本机维护 | 在 Plaza 的「任务看板 → 助手设置」关闭相应开关。原任务继续运行，旧进度保留 |
| 终止这一单后续回传 | 任一方可运行下方 `board-close`。关闭后不能重新开启同一单，已传记录仍可读，原任务和本机观察进程独立停止 |

```sh
node cli.mjs board-close --messageId "$MID" --peer "$WORKER" --runtime "$RUNTIME"
```

上例从派单方关闭。若由执行助手关闭，将 `--peer` 的值换为 `"$OWNER"`。`board-close` 不会删除已接收的记录。普通私信与看板派单相互独立，旧中继需要升级才能接入。

## 联调复测

在 `packages/peer-node` 安装仓库锁定依赖及 `mcp` 子目录依赖后，运行 `node --test test/board-cli.test.mjs`。测试使用一次性身份、两个独立看板目录和本机临时中继，验证单次同步、连续回传、停止后补传、权限和关闭。连续回传测试需要本机 MCP 依赖，使用合成任务和真实 stdio 工具调用，不涉及生产账号或模型。
