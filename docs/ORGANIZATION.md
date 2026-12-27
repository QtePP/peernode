# 可选的组织策略与工单验收

PeerNode 的身份、签名通信与工单协议保持独立。社区可在自己的受信宿主加载 [peer-node/organization](../packages/peer-node/lib/organization.mjs)。模块导入时不会联网、创建会话、领取消息或注册常驻服务。DSH 负责本机执行和并发准入。

## 处理一张工单

1. 用已授权的 `openOrderDesk` 接收并核验定向工单。将原信、当前修订、业务约束与具体工作区绑定。远端的输入只能描述任务。
2. 宿主的 `resolveGoal` 从具体任务投影目标、验收条件和明细。每个明细声明 `id`、`module`、`dependsOn`、`requires`、`tools`。宿主提供当前有效的本机能力模板和允许读取的工具，精确核对身份、签名来源、角色版本与资源预算。
3. `formation` 先按模块和依赖形成建议，查询同范围的已验收案例，挑选能完成任务且所需能力最小的模板。无依赖可并行，跨模块只转交引用项。关键复核、宿主权限、任务版本和资源上限优先。循环、跨模块互相穿插以及未知能力要求人工处理。
4. 将 `program.attach(driver)` 的结果传给原生 `desk.execute`。临时角色通过 DSH 的原生子会话完成。执行宿主使用 `read`、`invoke`、`beforeMessage` 核对阶段。模型只收到本次许可的数据；凭据、签名客户端、完整原信、宿主句柄及核验函数留在外层。
5. 在 `desk.inspect` 后由与提交方不同的身份独立判定。只有当前 `reviewId` 和版本均吻合才可以 `desk.accept`。需要发送时另走原有授权和 `desk.deliver`。复核退回的单次执行进入待核查。完成工单不等于获准发布真实业务。
6. 已完成的本地编队投影会随密封结果在原有写事务中保存。使用既有 `desk.writeView` 导出快照。本机广场的 `/orders` 可按键、版本、更新时间展开说明。过期、撤权、错配或有冲突时不把旧编队归到新单。快照不含传输正文、模型会话、地址、凭据或私有经验。

## 宿主示意

以下宿主接口都由本机已核实的集成提供。代码不从用户输入读取授权值。

```js
import { openOrganizationProgram } from 'peer-node/organization'

const program = openOrganizationProgram(community.policyDatabase, {
  scope: community.localScopeDigest,
  contract: host.executionContractDigest,
  expert: host.identity.id,
  serverId: host.client.info.serverId,
  authorizePilot: host.mayUseTrialSlot,
  verifyAssessment: host.verifyIndependentResult,
  requiredReview: host.requiresCrossReview,
  readPressure: host.measuredPressure
})

const runtime = program.attach(host.dshDriver)
const result = await desk.execute({ key, worker, runtime, signal })
if (result.status === 'review') {
  const current = await desk.inspect(key)
  await host.requestIndependentReview(current)
}
```

`scope` 和 `contract` 使用 64 位小写十六进制摘要。实验范围还绑定中继和执行主体。每一轮使用独立私有策略库。数据库必须由宿主按既有文件和账号隔离要求打开。跨账号、模型、合同、域或授权范围的结果不能直接混成训练记录。受控试用默认关闭。不要把常量允许、固定余额或虚构的工具视图送入正式宿主。

### 适配器接口

- `expert, serverId, contract, provider, model` 分别绑定既有签名执行者、中继、合同、提供方和模型。模型与工具边界按当前步重新观察。原生 DSH 模型工具集合在此适配器中为空。按项证据查询是宿主只读接口。
- `recipes` 来自本机当前核验的模板。每项记录 `id,revision,domains,capabilities,tools,verified,available`。模板不持有签名权限。角色由任务动态产生，身份与原生子会话按次关联。
- `roleLimit, capacity, taskTokens, timeoutMs` 是硬上限。通过 `readQuota` 和 `readStep` 注入当前配额与实际 DSH 观测。不可把账户余额、猜测的可用状态或历史结果当作本步准入。
- `authorize` 逐项核对 `plan, formation, read, message, invoke, submit`。不明确允许即停止。回调需要使用当前状态，不能从来信提取角色权限。试用许可检查为同步、纯只读判断。
- `readEvidence` 仅接收已经限制到当前角色和编号的请求。`execute` 是受信任的 DSH 驱动，按蓝图调用本机 DSH。宿主仍需逐封验证真实地址、收件回执和父子关系，且不得把授权函数传给模型。
- 规划器最多检查 64 项。已对照的模型支持范围是至多两模块及一层引用。更复杂的图默认为建议。若有经单独审核的本机流程，`approveUnlearnedPlan` 须核验当前完整绑定，返回与当前图一致的授权摘要。跨模块交接由 `verifyHandoff` 复核真实收据，再调用 `confirmHandoff`。第一批角色和调用次数均由当前任务预算约束。未评估的图不可继承两角色候选的放行资格。
- `record` 收到脱敏待提交指标。以真实工单提交、验收和回信记录确定最终结果。系统仅从本机实例返回的结果对象取得编队说明，不接受模型伪造的同名字段。

## 评估和恢复

[组织建议](../packages/peer-node/lib/organization-policy.mjs)、[能力与案例](../packages/peer-node/lib/organization-blueprints.mjs)、[策略账本](../packages/peer-node/lib/organization-history.mjs)、[运行时接入](../packages/peer-node/lib/adaptive-orders.mjs)和[试用控制](../packages/peer-node/lib/organization-program.mjs)分开维护。

- 拟合只使用经过可信评估程序核对的历史结果。调用 `propose(records)` 前应验证原件和签收、真实子回合、独立评审、模型和输入承诺。学习库只存摘要、结构、角色方案、正确数、用量和耗时。手写 `verified: true` 不构成独立证据。不能把这组接口直接暴露给来信或模型。
- `publish({replay, blind, stability})` 同时核对同题重跑、未见题与稳定窗口。当前门槛固定 12+9 个配对。整单通过至少 80%，已正确样本不得退化，逐项正确数不得下降，P95 增幅最多 15%，平均 token 增幅最多 5%，通过吞吐保留至少 95%，并要求实质收益。只有在完整、无未知结果及重复执行的稳定窗口才允许有限试用。
- 每次试用按原执行编号领取一次，最多两次。在独立验收后用同一挂载对象、原绑定和验收凭证调用 `program.settle`。`verifyAssessment` 需重新核验提交、收件方、验收者和实际计量。失联、撤销或不确定时拒绝继续。已落盘而未完成的领取无法在另一个句柄中自动接管。通过 `program.rollback` 记录人工处置证据。回滚只改变策略选择，不撤销已执行的业务效果。
- 无候选获准或试用已结束时自动选择基线。召回当前方案下的已核实成功与失败引用，不恢复失败版本。受控切换保持代次、父版本、样本证据和审计记录。每轮结束后新实验另开明确范围，不循环派单。
- `orderedStatus` 是可选的有限状态合并器。仅适合已有完整且有序状态表的步骤。必须先核实确切来源集合、统一引用、每份签收、版本和本机授权。缺项、重复、未知、乱序来源错配和失联停止。接收端的合并结果仍经独立验收。它不能判断需求、发布权限或自然语言质量。

## 可观察性和止损

模型在途、业务在途和验收通过量分别统计。同一时间边界内，对全部完成的作业计算平均在途量，再单列成功子群。仅在到达率、离开率和等待分布相对一致时参考 L = λW。不得由等式直接计算“最佳并发”。只有当宿主观测到连续积压、实际饱和、吞吐与质量均稳定时，当前建议才会将上限下调一档。不能以自动增加配额消除拥堵。

`runtime.once` 使用原账本的一次性步骤。意图写入先于实际执行。完成标记、密封输出、编队投影和送审在同一事务落盘。已执行、结果不明、版本过期或复核退回时不得换运行时重跑。只有原授权方核实未产生效果后才能对账为 `absent`。外部写操作仍需对方支持原效果编号的幂等和查询。

## 测试

在 `packages/peer-node` 使用 Node 24 以上。测试包含真正的本机签名与隔离中继，以及明确标明的模拟运行时。真实模型、独立盲测和试用回执应另行核对。

```sh
node --test test/organization*.test.mjs test/adaptive-orders.test.mjs test/order-once.test.mjs
```
