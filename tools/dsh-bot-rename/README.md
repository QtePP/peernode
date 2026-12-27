# DSH 对话 Bot 命名映射与可回滚改名工具

本工具用于**接收人工逐个核实后的 DSH 对话清点清单**，完成完整性检查、与 Codex/本机 PeerNode 名册的全局去重、多余对话候选记录（仅列清单，绝不删除/归档/打断运行），并导出：

1. 可审阅的映射报告（`review.md`）与机器可读计划（`mapping-plan.json`）；
2. 与 `peer-node/session-bots` 兼容的 1:1 Bot 映射表（`peernode-mapping.json`，含确定性 `sid`、`parentSid`、角色与依据，且明确标记 `connected: false`）；
3. 基于 **DSH 官方改名接口**的默认干跑（`--dry-run`）与可回滚改名执行/回滚日志（`journal.json`）。

> 安全边界：本工具**不读取 `$DSH_HOME/sessions`**、**不直接改写 DSH 私有 SQLite/JSONL 文件**、**不生成或读取私钥**、**不自动向 3889 中继注册或部署插件**。

## 快速使用

### 1. 生成人工清点模板
```sh
node tools/dsh-bot-rename/cli.mjs init-template --out /tmp/dsh-inventory.json
```
逐个核实 DSH 对话后填入 `project`、`sessionId`、`originalTitle`、`proposedName`、`role`、`firstTask`、`rationale`、`identityVerified` 等字段；未确认身份设 `identityVerified: false`（自动标记为“待核实”）。全部清点完成后将 `inventoryComplete` 改为 `true`。

### 2. 校验完整性、与 Codex 全局去重并生成审阅表
```sh
node tools/dsh-bot-rename/cli.mjs plan \
  --input /tmp/dsh-inventory.json \
  --with-local-catalogs \
  --out /tmp/dsh-rename-plan
```
- `--with-local-catalogs`：只读加载本机 `~/Library/Application Support/PeerNode/individuals/catalog.json` 与 `peers/team.json` 做全局去重（不读密钥）。
- 也可用 `--codex <path>` 传入额外的 Codex 清点 JSON/CSV 文件（可多次指定）。
- 若存在 `inventoryComplete !== true`、待核实项、重名冲突或超字节限制（默认 `maxTitleBytes=80`），命令会生成完整审阅报告并以退出码 `2` 阻断批量改名。

### 3. 干跑改名与正式改名（通过官方接口）
```sh
# 默认干跑，不触发任何写入
node tools/dsh-bot-rename/cli.mjs apply \
  --input /tmp/dsh-rename-plan/mapping-plan.json \
  --out /tmp/dsh-rename-journal.json

# 正式执行（需提供官方 DSH 认证会话，或由 Host 插件直接调用 applyRenamePlan 传入 ctx.sessionController.rename）
DSH_SESSION_COOKIE='...' node tools/dsh-bot-rename/cli.mjs apply \
  --input /tmp/dsh-rename-plan/mapping-plan.json \
  --execute \
  --dsh-url http://127.0.0.1:64732 \
  --out /tmp/dsh-rename-journal.json
```

### 4. 回滚改名
```sh
# 干跑回滚
node tools/dsh-bot-rename/cli.mjs rollback --journal /tmp/dsh-rename-journal.json

# 正式回滚（恢复为 originalTitle）
DSH_SESSION_COOKIE='...' node tools/dsh-bot-rename/cli.mjs rollback \
  --journal /tmp/dsh-rename-journal.json \
  --execute \
  --dsh-url http://127.0.0.1:64732
```

## 与 DSH 官方接口及 PeerNode 的衔接

- **DSH 官方改名接口**（DSH `0.3.0-rc.5`）：
  - Host 服务：`ctx.sessionTitle.rename(session, title)`，追加 `source.kind='user'` 的 `session/title` 事件以固定标题，不进入模型上下文、不打断运行中的 turn；
  - Remote RPC：`ctx.sessionController.rename({ sessionId, title })`（`session/rename`），仅接受普通会话，拒绝 `origin='subagent'` 的子代理会话（工具自动将其跳过普通改名并保留在 PeerNode 血缘映射中）。
- **PeerNode 衔接**：导出的 `peernode-mapping.json` 使用与 `packages/peer-node/lib/session-bots.mjs` 完全一致的 `sessionBotId` 哈希规则，可供受信宿主在取得用户明确确认后，按单次授权写入独立 `session-bots` v5 SQLite 索引并与 `@peernode/dsh-peernode-bots` 的 `createDshSessionHost` 对接。
