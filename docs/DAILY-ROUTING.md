# 从任务记录中选择协作方式

这是 [组织策略](ORGANIZATION.md) 的本地可选扩展。使用 `peer-node/organization`，把它放在已验签的工单与现有 DSH 执行器之间。它不接管邮箱或生产设置。执行与发送都需要宿主的当次授权。

## 输入和分工

- `routeFeatures` 只处理宿主确认的能力版本摘要、工作项数量、独立性、强制复核和已注册契约的版本。材料正文、会话标题、账号和题号不进入模型选择器。不要将未核实的来信字段当作能力。
- `routeOptions` 返回该结构允许的方案。有强制复核约束时仅允许团队。没有可验证的本地契约时不提供确定性执行。缺少原定的能力就停止，不借用其他身份。
- 单干保留全部必要上下文。组队在目标独立时按模块并行；单项问题可以采用初稿加复核。合并时用不变的工作项标识对齐，不能把角色位置当成输入顺序。
- 共享契约必须是宿主已经核准的确定性实现。允许它直接处理有明确规则的事实。使用 `createSharedOrderRuntime` 经过核验、归并、独立判断、送审；保持原生 `once` 对账保护。只占 `contract:local`，模型调用和推理用量均为零。其它有模型步骤仍由 DSH 负责。
- `reduceReports` 核查连续区段、计数守恒、最慢项范围、整数精度和平局规则。宿主还要确认源文件摘要、报告总数和完整尾段。缺失字段、来源不符、数据过期或不能判定时不能把未知写成零。

## 学习

```js
import { openRouteBook, routeFeatures, routeOptions, recommendRoute } from 'peer-node/organization'

const book = openRouteBook(privateDatabase, { scope: experimentDigest })
const features = routeFeatures({
  skill: approvedSkillDigest,
  workUnits: independentItems.length,
  independent: independentItems.length > 1,
  sharedContract: verifiedContractDigest
})
const version = book.fit(reviewedTrainingMeasurements)
const proposed = recommendRoute({
  scope: experimentDigest, features, policy: version,
  requiredVersion: version.id, available: routeOptions(features)
})
```

宿主对每个原始任务用同一预算和同一验收标准执行适用的对照组。学习记录至少包含 `scope, caseRef, evidence, features, route, ms, calls, tokens, pass, correct, total, verified, independentGrade, duplicates, failedStop`。结果摘要来自独立复核与签收凭据，同一任务各组必须齐全且一次。宿主必须实际复算，不能把模型声明的成功当作证明。原始信件、通话、工具参数、附件和密钥都不要写入策略库。

每个范围至少六个配对样本。相对单干，候选不能丢掉已正确工单，逐项正确数不能下降。优先比较整单验收，检查每份通过任务的时间和 token 成本、通过吞吐和尾延迟。完全无成功时平均成功成本不可定义，不能把快速失败当作节省。共享契约需要全对。没有稳定的替代收益时保留基线作实验对照。对没有可靠成功记录的业务，使用上层准入转人工，不能凭这条回退建议直接执行。

`recommendRoute` 是离线建议。它不会执行动作。候选冻结后才能打开来源和模型可见输入均独立的验证材料。调用者必须在任何对照路径开始前固定该单选择，记录本次版号、依据和可用能力。独立评审按逐单回归、真实耗时、成本和稳定性分组核准，不能仅凭汇总通过率。

## 核准范围、重开与回滚

`openRouteBook` 使用当前社区独立的私有 SQLite。版本、压缩测量、决策摘要分别追加。重开时可用 `read` 根据原始投影重新拟合并比对版号，`history` 复算审计链。不要使用服务的正式中继库当作试验库。

1. 评估未通过时调用 `book.mark(version.id, 'reject', proofDigest)`。
2. 仅在宿主已独立验证受限范围和当前授权时，用 `admit-lab` 记录此次隔离试用。调用 `suggest` 前仍须由宿主核对具体能力分组、当前授权、时限和剩余次数。试用标记不批准其他分组或生产流量。
3. 达到限额、撤权、退化或失联时停止，用 `rollback` 记录恢复凭据。未复核的结果按原效果编号对账。拒绝或恢复后，原策略不能再由 `suggest` 选取。所有建议都带 `grantsExecution: false`。

## 组合型工单

`composeEvidence` 接收已核查的单项训练记录及新的同题单干、自动路径对照记录。对于已验证的独立子任务，`choose` 可以将不同专长安排为不同执行者。缺乏覆盖、已有跨项依赖、失去必要能力或无可靠收益时返回待核查。这里的单项记录不能证明组合流程有同样的整单成功率。

当返回两种不同方法时，`createAdaptiveOrderRuntime` 通过 `composition`、`verifyComponent` 和 `evaluateComponent` 接收已确认的方案。模型角色仅使用 `invoke`；规则执行者只允许对本槽位 `read` 返回的完整已核验材料执行 `compute`。混合工单同时保留推理和本地契约两个资源位。独立签名、逐角色授权、回执、合同摘要、已注册处理器和最新任务版本都要核对。最终判断及回信继续走原工单台。

可在 `packages/peer-node` 离线复核实现边界。

```sh
node --test test/organization-routing.test.mjs test/organization-composition.test.mjs test/organization-shared.test.mjs
```

这些测试涵盖选择、隔离、撤销和止损。真实模型表现、业务泛化和生产部署必须另行举证。
