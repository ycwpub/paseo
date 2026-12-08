# 运行观测、恢复与输入续接实施计划

覆盖 B03/B10/B04/B05。以下接线来自当前源码研究，未沿用未经核验的历史行为。
实现分四个任务，只有一个源代码写入者；每个任务完成后先规格审查、再质量审查。

## R1：等待原因与无进展

已有 `agent/wait-state.ts` 的 `AgentWaitTracker.sync/event` 管理等待计时，
权限、问题、工具优先。新增功能不得把旧协议 reason enum 扩展为不兼容的值；
保持 `provider`，增加可选 subtype（startup/capacity/limit/preparation/admission）。

- `agent-manager.ts:startPendingForegroundTurn` 的准备、账本准入、session.startTurn
  边界提供明确 phase；pending token 在 native turn ID 前已存在。
- `handleStreamEvent` 在 coalescing 前记录可信进展，过滤 history 和旧 turn。
  updatedAt 不能充当进展时钟，配置、改名、metadata 写入不算模型进展。
- owned `agent/run-liveness.ts` 保存 pending token/native turn、lastProgressAt、
  stalled、notifiedThisTurn。只用一个 daemon-owned timer，时钟可注入；
  问题/权限等待和终态不提醒，进展恢复清除 stalled，但不重新获得提醒额度。
- phase/subtype 变化重置 since；同一原因相同证据不重置，取消/终态清除。
  沉默只代表没有可观察进展，不能推断模型容量或配额。
- `openActiveTurn` 绑定 pending token 到 native turn；terminal disposition 匹配后清除。
  过期 startup Promise 不能重新建立已结束状态。
- Provider 信号仅接受已核验原生结构化事实，例如明确限流分类/HTTP 状态和重试时间。
  当前 event 没有结构化 capacity 事件，必须增加 owned adapter 事实转换；
  保持旧客户端可解析的事件类型，可选 metadata 由内部 tracker 消费。
  OpenCode session.status retry 目前仅转 timeline error 文本，不能把所有 retry 判作 capacity。
- Session 继续通过 `buildAgentPayload` enrichment 投影；App
  `replica-wait-state.ts`/`visible-wait-state.ts`/`AgentWaitIndicator` 展示相同 subtype。
  保留 replica updatedAt guard。
- Lark `LarkConversationTransport.handleAgentEvent` 使用 resolveBindings/sendText 展示
  相同状态与提醒；不展开既有 finished/error/permission attention enum。
  使用明确 feature notification 和现有系统通知展示出口。

测试：phase/subtype 时间、进展恢复但每轮只提醒一次、旧 turn/history、不因配置更新
刷新进展、不将沉默当容量、权限/问题期间暂停、终态及 daemon stop 清理、旧 schema。

## R2：容量确认恢复

新增 owned recovery controller 和单个 AgentManager 原子入口。public
`setAgentModel`、`replaceAgentRun`、`steerAgentRun` 已存在，但不能在 Session 中串联
model change + replace 冒充原子操作。

- 固定 `{agentId, runtimeGeneration, turnId, requestVersion, actionId}`；
  使用现有 private `runForegroundMutation` 同一所有权验证并在每个 await 后重核。
- action 仅对可信容量/限流事实生成：继续等待、一次性换模型、固定模型。
  保存当前策略和模型来源，明确一次性模型覆盖及完成后的恢复所有权。
  并发用户手动改模型后，旧恢复动作不得覆盖其选择。
- 旧按钮、重复回调、新输入、取消、结束、agent 删除都返回明确结果而不重跑。
  持久操作 intent 和 unknown 结果不因重启换 actionId 重放。
- protocol schema、服务 session adapter、CLI 和 App/Lark 确认卡接通。

测试：double click、await 期间新输入/改模型/取消、过期 requestVersion、一次性恢复
不改永久模型、unknown 不重发以及物理操作记录。

## R3：daemon 续接队列

新增 owned `queued-input-store/service/session`，复用原子私有文件和 AgentManager，
不复制现有 composer 队列或连接发送队列。

- stable input ID、revision、agent/turn/generation、冻结 prompt/resource selections/attribution，
  有序 queued/delivering/delivered/unknown，数量和 TTL 上限。
- enqueue RPC 成功仅表示已持久接纳，不等待 60 秒模型启动；响应丢失以相同 ID 查询，
  不能生成新 ID 自动重试。编辑/重排/删除均核 revision，仅 queued 可改内容。
- 从 queued 提交前必须 await persisted delivering intent。确认 native acceptance 后
  写 delivered；worker 重启或提交异常且无法证明未送达则 unknown，禁止自动重放。
- 同一 agent worker 互斥，续接仅递交可证明尚未送达的 queued；steer 绑定 expectedTurnId，
  结果 accepted/unavailable 区分，unknown 不插回 queued。
- 取消和清理保留收据直到 TTL；队列大小拒绝明确，错误不丢失资源或归属。

测试：每个持久化边界重启、双 worker、丢 enqueue/acceptance 响应、同 ID 幂等冲突、
revision race、重排和删 head、steer unavailable/unknown、资源归属及物理 JSON。

## R4：App 所有权迁移与产品接线

当前 App `sendQueuedComposerMessageNow` remove 后每个异常都会 reinsert，
`composer/actions.ts` 使用另一个 fresh submission ID；这在响应未知时可双发。
`HostRuntimeStore.drainQueuedAgentMessage` 在 stopped-running replica 回调自动 drain。

- 新 daemon-owned entry 标明所有权并退出本地自动 drain/manual remove-reinsert 路径。
- 新 capability 一次检测，迁移后只有 daemon 接纳收据是队列事实源；
  旧本地未送达内容显式以 stable ID 移交一次，再标记已迁移。
- 保留当前 queue item 的资源选择；现有自动/manual dispatch callbacks 遗漏资源需补齐。
- App 查询/编辑/排序/删除/steer 与 daemon 同一 revision，展示 unknown 的人工处理入口，
  不给 unknown 提供隐式自动重放。
- namespaced protocol → extension-message-schemas/extension-resource-exports →
  Session 分发 owned adapter → DaemonResourceRpcClient → DaemonClient 薄委托。
- CLI 统一 `paseo` 入口 JSON 操作，App 与 Lark 原入口均完成可见行为验收。

定向回归验证原 App 队列仍可读、daemon-owned 排除、稳定 ID reconciliation、
资源保留、无回插双发、旧 host capability 和新完整入口。
