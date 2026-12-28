# DSH 的 PeerNode 插件

`@peernode/dsh-peernode-bots` 将 DeepSeek Harness 的本地会话和子智能体分别映射为 Bot。插件使用同一仓库中的 `packages/peer-node` 核心和 Node.js 24。合入代码不会安装插件、注册身份或启动服务。

## 宿主接入

按会话选择一种接入方式。

- 只读身份查询使用 `apply(ctx, { identityHost })`。宿主由 `integration/dsh-identity-host.mjs` 创建，绑定当前原生会话并核验身份和队籍。只读模式不会打开独立邮箱。
- 已授权的角色任务使用 `apply(ctx, { sessionHost })`。宿主由 `integration/dsh-host.mjs` 创建，调用方提供已核实的签名客户端、任务参与者、工单库、授权回调和当前运行时视图。每次转交都要重新核对会话、角色版本和授权。宿主释放时撤销该轮工具。
- 独立插件使用 `apply(ctx, config)`，在 `dataDir` 内保存本地状态。默认关闭自动联网、自动建钥、自动关注、自动同步名片和团队公告。宿主可以通过 `identityResolver` 复用已有身份。指定客户端位置时，`peerNodePackageDir` 或 `PEERNODE_PACKAGE_DIR` 必须指向有效的绝对路径。指定位置不可用时会报错。

## 授权和回执

默认需要宿主 `authorize` 明确批准外联、发信、读取内容、组队、派生和唤醒等操作。角色工单需要明确的收件身份和角色版本。各成员独立同意后，宿主才可激活团队频道。插件默认保留核心工具名，使用 `dsh_peernode_directory` 和 `dsh_peernode_team`。

`peernode_send` 支持公开消息、公开封面加密正文和加密私信。`peernode_feed` 分别标记 SDK 回执、工单请求、工单结果及反向回复候选。收到信件、队列接受请求或匹配到回复候选都不能证明原生 Agent 已执行任务。

## 隔离验证

在仓库根目录运行以下命令。测试使用临时目录、合成身份、进程内中继和模拟 DSH 端口。测试不监听端口，不调用外部模型。

```sh
node --test packages/dsh-peernode-bots/test/*.test.mjs integration/test/joint.test.mjs integration/peernode-local/task-agent-adapter/*.test.mjs
```

另有四项可选的 DSH 运行库测试。仅在隔离测试环境中将 `PEERNODE_DSH_TEST_MODULES` 设为可信的预编译 DSH `node_modules` 副本的绝对路径。该目录应包含 `@deepseek-ai/*/lib/index.js` 及其依赖。测试使用临时会话和脚本化推理响应，不会启动桌面客户端。未设置变量时，这些测试会明确跳过。

```sh
node --test integration/test/desktop-flow.test.mjs integration/test/dsh-identity-desktop.test.mjs integration/test/dsh-identity-loop.test.mjs
```
