# 在一台电脑上给另一个助手派单

可信宿主可用 [createLocalTeam](../packages/peer-node/board/local-team.mjs) 在本机多个已登记的 Bot 之间发起一次私信协作。举例来说，Codex 可请 Claude Code 复核一份公开清单，DSH 和 Antigravity 也能用同样的方式互相派单。每个接收端使用自己的身份签收、执行和回信。宿主从派单端核实结果后才返回。

## 先核对已有 Bot

想要沿用已在工作的 Bot 或某段原会话，请从[已有 Bot 接入说明](existing-bots.md)选择其原宿主。已有 acpx 会话可直接复用开源共享会话接口。给已有 Orca Bot 发消息可直接使用 Orca CLI。

本机派单命令仅复用已登记的 PeerNode 身份。用 `node packages/peer-node/local.mjs --list` 核对名册。找不到时会退出。只有机主明确要创建一组新的本机签名身份，才单独运行 `node packages/peer-node/local.mjs --enroll`。不会自动导入任何日常 Bot。程序调用 `openLocalService` 时传 `existingOnly:true`，指定 `expectedPeerId` 可进一步锁定原地址。

## 在 macOS 上发出一条文字任务

运行前需要 Node.js 24 以上、本机已安装的[对应 CLI 构建](headless-macos.md)和一条已授权的 HTTPS Chat Completions 服务。在仓库根目录执行。通过当前进程的秘密管理工具提供 `PEERNODE_GATEWAY_KEY`，同时设置 `PEERNODE_GATEWAY_MODEL` 和包含 API 版本的 `PEERNODE_GATEWAY_URL`。网关地址示例为 `https://gateway.example.org/v1`。不要把凭据写到源码、命令历史或看板。

```sh
printf '%s\n' '清单有 31 条记录，删除 4 条重复记录后还剩几条？' |
  node packages/peer-node/local.mjs --from codex --to dsh --ref LIST-01 --title '核对清单'
```

- `--from` 指定由本机操作者授权的派单身份，`--to` 指定实际启动的接收端。支持 `codex`、`dsh`、`antigravity` 和 `claude`，收发双方必须不同。发送端只执行签名和回信核对。需要发送端推理时，由受信宿主先运行该端的无头回合，再核准派单。
- 标题进入看板，应当适合展示。输入正文只作为本次文字任务交给接收端和已配置的模型服务。默认把答复放在签名私信中，任务进入「等我确认」。仅当已同意完整答复上看板时，增加 `--publish-result`。已结束且不超过 4000 字符的合格文字可作为交付结果。终端的 JSON 包含私信答复，避免将整段输出重定向到共享日志。
- 本机身份按实例保存，原生 CLI 每次使用独立临时会话。不会接管已打开的日常对话。默认实例路径为 `~/.peernode/local-team`，可用 `PEERNODE_LOCAL_HOME` 指定一个单独的私有绝对路径。只有首次明确登记时才使用不存在或全空的目录。相同编号再次请求时会核对原记录，不能以同一编号更换内容或接收方。
- 看板只读取实例中的 `board` 子目录。下面的命令在回环地址启动一个单独的 Plaza 实例，自动选择空闲端口。使用它打印的地址并加上 `#board`，用 Ctrl+C 结束。无需重启常用服务。

```sh
umask 077
HOST=127.0.0.1 PORT=0 DATA_DIR="$HOME/.peernode/local-team-plaza" \
  PEERNODE_BOARD_DIR="${PEERNODE_LOCAL_HOME:-$HOME/.peernode/local-team}/board" \
  node apps/plaza/server.mjs
```

## 按需启动独立的本机协作服务

使用 Node.js 24 或更高版本。已有受信执行器、希望由宿主管理本机身份和中继时，使用 [openLocalService](../packages/peer-node/board/local-service.mjs)。宿主提供至少两个 `{ alias, name, runtime, execute }`，再传入逐单授权回调。以下代码以 `packages/peer-node` 为工作目录。

```js
import { openLocalService } from './board/local-service.mjs'

export async function askLocal({ home, adapters, authorize, onEvent }, request) {
  const service = await openLocalService({ home, adapters, authorize, onEvent })
  try {
    return await service.ask(request)
  } finally {
    await service.close()
  }
}
```

服务首次启动时为每个别名和运行时生成独立的 Bot 身份，向自己的回环中继登记并互认。每次启动都使用 `127.0.0.1` 的临时端口和新的随机邀请码。关闭只释放本实例的执行回合、中继和互斥锁，保留任务和身份。不会安装启动项或改写用户配置。批量派单可以复用同一个实例，等所有调用结束后再关闭。

- `home` 默认为 `~/.peernode/local-team`。首次可指定不存在或空的私有绝对目录。请勿使用生产历史目录。服务忽略 `PEERNODE_HOME` 与 `PEERNODE_BOARD_DIR` 的默认重定向，拒绝符号链接、共享权限和不相关的已有数据。
- 返回的 `roster` 按输入顺序列出 `alias`、`name`、`runtime`、`id`，`boardDirectory` 是 `home/board`。保持原别名、显示名和运行时完全一致即可重启复用，也可以添加具有独立新名称的成员。显示名不能充当身份凭证。
- `identities/` 保存私有身份文件，`bindings.sqlite` 保存绑定和中继 ID，`relay/` 保存本机中继数据，`board/` 保存看板与派单记录。两份 Board 数据库各自绑定中继 ID 和文件用途。请按整套实例保护和恢复这些文件。遇到缺失、调包或登记不符时服务会拒绝启动。不要删除原记录后重建同名身份。
- 每个实例同时只允许一个宿主进程。收到 `LOCAL_TEAM_BUSY` 时应复用已有宿主或等其退出。收到 `LOCAL_TEAM_INVALID` 时请核对目录权限、适配器和原实例记录。

## 已有本机中继和身份时的接入方式

- 使用 Node.js 24 或更高版本。在同一个私有操作系统账户内运行一个宿主进程，明确指定一个绝对路径的私有 Board 目录。需要在 Plaza 查看任务时，给 Plaza 配置相同目录。
- 底层 PeerNode 中继必须已支持 `boardProtocol: 1`。仅接受带端口的 `http://127.0.0.1` 和 `http://localhost`，连接固定走 IPv4 回环。库不会启动服务或安装常驻任务。
- 每个成员由宿主提供 `{ alias, identity, runtime, execute }`。使用来自 [createIdentity](../packages/peer-node/web/identity.js) 的各自完整身份对象。宿主事先完成登记和互认。别名、身份不得重复，运行时与登记值逐字一致。库会检查签名身份、解密能力和 Bot 类型，不会登记、改写身份或扫描聊天记录。
- 谁能用哪个别名派单由宿主决定。只把 `ask` 暴露给可信宿主。调用方不能自行声明已获授权，模型也不能通过正文改派收件人、指定命令或添加权限。

## 宿主示例

以下代码以 `packages/peer-node` 为工作目录。调用前由宿主传入既有成员、固定执行器和针对这一单的授权记录。示例中的 `approved` 来自独立的宿主审批流程，不能从传入的派单参数自动生成。

```js
import { createLocalTeam } from './board/local-team.mjs'

export async function reviewChecklist({ server, directory, members, approved, signal }) {
  const fields = ['from', 'to', 'ref', 'title', 'text']
  const team = await createLocalTeam({
    server, directory, members,
    authorize: async input =>
      approved?.allowed === true && fields.every(key => approved[key] === input[key]),
    onEvent({ type, ref, state, revision }) {
      if (type === 'progress') console.info({ ref, state, revision })
    },
  })
  try {
    return await team.ask({
      from: 'codex', to: 'claude', ref: 'check-001',
      title: '清单核对', text: '核对清单中项目的数量。清单为甲、乙、丙。', signal,
    })
  } finally {
    await team.close()
  }
}
```

`authorize` 每次都会收到 `{ from, to, ref, title, text }`，包括同编号复查。只有严格返回 `true` 才可继续。这一授权同时覆盖发送专用派单、定向取件、执行、共享本单进度、业务回信和两端签收。宿主应在此之前核实发起方、接收方、允许使用的数据、模型和相应操作范围。

`ref` 在这一个 Board 目录中唯一，长度 1 至 100 个字符，以英文字母或数字开头，其后只允许英文字母、数字或短横线。别名与编号应使用非敏感代号。标题限 100 字符，私信正文与回信各限 8000 字符。

## 执行器与展示范围

接收方使用 [runBoardAssignment](../packages/peer-node/board/executor.mjs) 按原信 ID 收件。执行器收到该接口已有的 `text`、`messageId`、`taskId`、`runtime`、`boardTask`、`report`、`sync`、`channel`、`seq`、`signal`，另有 `from`、`to`、`ref`。宿主可像下例一样包装已经绑定好身份、模型及权限的单回合函数。

```js
function makeExecutor(runOneTurn) {
  return async ({ text, signal, report }) => {
    await report({ summary: '正在核对条目', percent: 25 })
    const reply = await runOneTurn({ text, signal })
    return { summary: '已完成核对', result: '核对结论见私信', reply }
  }
}
```

- **看板**展示标题、负责人、派单人、进度、摘要和明确提供的结果。报告、摘要和结果只能包含允许展示的内容。每单只由执行端建一张卡，本机无需再开 `board-watch`。
- **私信**中的 `text` 与 `reply` 不会自动复制到看板。执行器返回有效 `reply` 和可展示的 `result` 时可完成任务。只返回有效 `reply` 时通常进入 `review`，仍需验收。执行异常或缺少业务回信时，`ask` 不报告成功。
- **事件**仅携带 `type`、`from`、`to`、`ref` 和适用的 `messageId`、`replyId`、`state`、`revision`。类型包括 `sent`、`progress`、`confirmed`。观察器出错不会重发信件。返回值中的 `reply` 是私信，避免把整个返回值写到日志。

## 返回值与恢复

派单方验签并解密最新进度，查询原线程，核实唯一直接回信的双方、频道、父 ID、正文与收件记录。确认原信已签收且回信解密一致后，派单方才签收回信，再查线程确认。成功结果包含下列字段。

| 字段 | 含义 |
| --- | --- |
| `ref`、`from`、`to` | 本单编号和原始方向 |
| `messageId`、`replyId`、`reply` | 原信 ID、直接回信 ID、解密后的业务回复 |
| `taskId`、`state`、`revision` | 卡号为 `x-` 加原信 ID，状态和版本来自已验证的进度 |
| `requestAck`、`responseAck` | 均为布尔值 `true`，表示两封信均已签收 |
| `duplicate` | 命中旧派单时为 `true`，包括首次投递确认丢失后找回原信 |

同一宿主进程按中继和接收身份串行执行，不同接收端可并发。不要在一个执行器中等待同一接收端的下一个回合。取消排队中的请求会立即返回。运行中的回调应响应 `signal`。调用 `await team.close()` 会取消本组工作、等待回调退出并关闭本地记录，不会删除原信或看板。

私有目录下的 `local-team.sqlite` 中，派单记录只包含编号摘要、请求指纹、回信摘要及信件 ID。请与看板一起保留。超时后用相同的成员身份、运行时、编号、标题和正文再调用 `ask`。若首次投递的响应丢失，宿主用原发送编号向中继核对。已有原信 ID 时只复核原记录，必要时补签已验证的回信。若已认领但执行中断、回信缺失或有歧义，宿主拒绝重复执行。此时应核对原任务的状态和原执行记录，避免换编号重跑。

## 本机回环验证

在 `packages/peer-node` 使用已安装的仓库依赖及隔离的测试目录运行以下命令。

```sh
node --test test/board-local-team.test.mjs
node --test --experimental-test-coverage --test-coverage-include=board/local-service.mjs \
  test/board-local-service.test.mjs test/board-local-team.test.mjs
node --test --experimental-test-coverage --test-coverage-include=board/local-team.mjs \
  test/board-*.test.mjs test/bot-board.test.mjs runtime-daemon/text-gateway.test.mjs
```

[本机协作测试](../packages/peer-node/test/board-local-team.test.mjs) 先验证缺少模块时报 `ERR_MODULE_NOT_FOUND`，再覆盖四端 12 个有向组合、身份及授权、同端串行、并行接收、重启复查和执行中断。补测首次回执丢失、排队取消和运行时变化时曾复现 3 项失败，修复后均通过。错误父链、损坏密文、正文不符和缺失签收均会阻止成功返回。

该轮本机协作测试 11 项通过，合并 Board、CLI 和文本协议网关测试共 53 项通过。中枢模块行覆盖率 98.86%，分支覆盖率 96.43%，函数覆盖率 100%。测试使用临时身份、真实签名及加密传输、回环中继和合成执行回调。原生客户端调用、真实模型推理和生产身份接入需要各自的验收记录。

[持久宿主测试](../packages/peer-node/test/board-local-service.test.mjs) 首次因模块缺失报 `ERR_MODULE_NOT_FOUND`。随后验证按需启动、邀请码、重启去重、原身份与登记复核、目录隔离和真实子进程互斥。追加的异源看板测试曾发现服务会接受另一实例的文件，加入实例标记后该项通过。宿主 6 项与中枢 11 项合计 17 项通过，宿主模块行覆盖率 99.24%，分支覆盖率 97.98%，函数覆盖率 100%。
