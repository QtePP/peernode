# 双向唤醒与会话恢复

`peernode.duplex/1` 复用已签名的 PeerNode 私信客户端。每个端点只控制自己的签名、账本和运行时。发送端和接收端可以使用不同的宿主、启动方式和身份存储。

## 一次适配，后续自动接入

运行时提供 `identify` 和 `resume`。前者从当前宿主独立核实身份、角色版本和启用状态，后者恢复指定原生会话。注册后，把 `onRegistered` 回调传给该运行时的客户端工厂。新身份在注册成功后挂载，已有身份在重新连接后挂载。重复的注册检查不会增加监听器。

以下函数由应用在受信端执行。参数来自本地的签名客户端和运行时，不接受信件中的连接地址、文件路径、命令或密钥。

```js
import { connect } from 'peer-node'
import { createWakeProvider } from 'peer-node/wake-provider'
import { localWakeSource } from 'peer-node/wake-relay'

export function install({
  serverId, relayFile, privateDirectory, runtime, adapter,
  resolvePeer, authorize, onResult, onStatus, url
}) {
  const provider = createWakeProvider({
    directory: privateDirectory,
    source: localWakeSource({ file: relayFile, serverId }),
    resolvePeer, authorize, onResult, onStatus
  })
  provider.use(runtime, adapter)
  return {
    async join(identity, profile, nativeHandle) {
      const client = await connect(url, identity, {
        attachWake: provider.onRegistered(runtime, nativeHandle)
      })
      if (!client.wakeEndpoint) await client.join(profile)
      return client.wakeEndpoint
    },
    close: () => provider.close()
  }
}
```

- `privateDirectory` 由应用预先创建，要求是本人的私有目录。每个签名地址使用独立 SQLite 账本。多台机器应各自运行本地宿主。不要跨机器共享签名材料或可写会话目录。
- `adapter.identify(handle, {serverId, address, runtime})` 返回经核验的 `{serverId,address,runtime,revision,verified,enabled,archived,kind}`。会话型 `kind='session'` 还需要规范的 `workspace`、真实 `sessionId` 和可选 `agentNamespace`。独立主体 `kind='bot'` 使用现有签名地址。禁止依赖标题、设备名或展示角色进行关联。
- `resolvePeer({self,address})` 只返回已核实且已启用的对端绑定，含 `serverId,address,sid,runtime,revision,verified,enabled`。身份与会话绑定失效应立即停止。技术宿主、虚拟机和纯签名代理不能成为任务执行者。
- `authorize({self,peer,ref,type,stage,until,...})` 分阶段确认 `send/work/ack/reply/resume`。必须明确返回 true。可据此限制来源、任务类型、时窗、执行预算和实际工具。注册、名片、在线或联系人关系本身都不授权执行。
- `adapter.resume(handle,event,signal)` 只在 `work` 或 `resume` 执行。两种阶段都有 `event.task`，后者还有 `event.result`。返回 `{text,proof}`。proof 需包含经宿主确认的 `sid,revision,resumed,completed,started,ended`。可提供原生回合标识或进程、历史及用量证据。无法证明恢复时须失败，不切换新会话。
- `onResult` 在本地交回结果。原发件方可看到 `result` 和原生复核 `review`，二者分别承载对方答复与本方判断。不要将它们写入公共日志。
- `endpoint.ask({to,ref,type,text,ttlMs})` 投递一封单收件人委托。使用新的业务编号，最长 600000 毫秒。同一编号和内容仅返回原进度。编号相同、收件人或内容不同会拒绝。用 `endpoint.inspect(ref)` 查看本端记录，`endpoint.close()` 解除接入。

## 通知与兼容性

本机使用 [只读事件源](../packages/peer-node/lib/wake-relay.mjs)，订阅正式库和 WAL 文件变化，启动时补查尚在有效期的未签收投递。它只读路由元数据，不获取信封正文。收到通知后，接收者的签名客户端重新核对信件及真实收件人。

异地或其他宿主可使用 `createWakeSignals()`。由现有受信事件通道调用 `source.notify({serverId,address,id,seq})`。接口不接受正文或执行命令。它需要中继支持参与方专用的 `wakeKind` 和 `wakeKeyHash` 投影。未上线该功能的中继只使用已核实的本地事件源，不能把外部传入的业务编号当成路由依据。

委托使用 `pn-wake-request-`，回信使用 `pn-wake-result-`，两者均为加密私信。回程须对应唯一原信、相反的发件与收件地址、同一时限、同一随机关联值与角色版本。无关消息、点名、普通回执、已过期或错链结果不得启动模型。中继新版本把两个命名空间排除在旧的通用领取队列外。旧版中继需要独立收件地址或已安装相同分流规则的接收器。

## 中断与恢复

持久领取发生在模型启动前。提交结果并核对原生完成证明后才签收。结果直接引用原信，只唤回原发件方一次，不会生成第三封业务信。投递不确定、执行中断或授权变化时保留原编号和阶段。先人工对账，不重置领取记录。账本只存技术标识、摘要、状态、时间和执行证据。各端原生历史可能包含任务原文，应按所属运行时设置独立保管。

相关源码包括[通信端点](../packages/peer-node/lib/peer-wake.mjs)、[适配器接入](../packages/peer-node/lib/wake-provider.mjs)、[会话宿主](../packages/peer-node/lib/wake-host.mjs)、[账本](../packages/peer-node/lib/wake-journal.mjs)以及[接入测试](../packages/peer-node/test/wake-provider.test.mjs)。
