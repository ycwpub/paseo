# 用量与告警实施计划

全范围设计中 B01/B02 的实现分成三个连续切片。各切片先失败测试、实现、规格审查、
质量审查，再进入依赖它的切片。未授权提交、推送、重启 6767 或真实渠道外发。

## U1：账本分析和费用周期

新增职责独立的 `server/usage/usage-analytics.ts`、`monthly-budget.ts` 及对应测试。
扩展既有 `invocation-ledger.ts` 的版本 1 状态，新增字段均可选，旧账本正常读取。

- 查询支持起止 UTC 日期（左闭右开）、provider/model/bot/user/workspace/agent/session
  筛选、日趋势、维度分组和会话排行，排行数量有上限。不查价格表，不估算缺失费用。
- 归属增加可选 model；usage 增加可选缓存写入 token。只有存在数值的字段才贡献总量；
  明确提供缺失 usage、未定价、缺失 model 等覆盖信息，保留数据起点与 5000 行上限。
- 月预算为正数 USD，阈值为最多 16 个不重复百分比，UTC 自然月周期。支持配置读取、
  设置、清除以及最近告警读取；明确告警并非事前硬停止。
- 月度费用采用与账本写入同一事务的持久累计值，已有账本首次迁移只累计仍保留的记录，
  标记覆盖起点；后续更新只按调用已计入值的差额调整，finish 重复调用不重复计费。
  删除历史调用不影响已经记入本月的费用。保留最多 24 个周期。
- 每个预算配置版本/周期/阈值最多一个持久告警，先记意图再通过通知出口投递；
  未知投递不可自动再次外发。配置修改不重复发送此前已经跨越的同周期阈值。
  读取接口可显示通知待呈现状态。告警记录有数量和时间上限。
- 原调用次数限额、并发锁恢复、admission refund 和终态语义保持。
- 定向测试覆盖跨日筛选、未知价格、缓存分布、排名、重复快照、重复 finish、
  更新费用差额、预算跨月、重启去重、行淘汰后的费用、旧账本和并发写入。

## U2：原生 usage 归一化与 daemon 查询

核对 Claude/Codex/ACP/OpenCode/Pi/OMP 原生统计口径再接线；不得猜测未知协议。
会话累计值使用明确基线及持久 cursor 计算跨轮次差额，重复样本不增加，
累计回退标记新统计世代，缺少可靠基线标记未知，重启继续同一 cursor。
不把 context window 使用量算成计费用量。缓存写入值仅在原生返回时记录。

新增纯协议 `usage/usage-messages.ts`，dotted RPC request/response，新增 capability。
服务按既有扩展机制注册查询/预算/告警操作；客户端在 feature-owned module
提供调用方法，入口一次 capability gate。daemon 创建与停止生命周期接通；
告警在既有通知出口呈现并携带持久 alert ID。保留各 Provider 现有 UI 快照语义。

定向测试包括各原生口径、累计重复/回退/重启、旧轮次事件，以及真实服务
request/response 与新旧客户端兼容。

## U3：CLI 与 App

`paseo tool usage` 保留 ls/limit/unlimit，增加 report（筛选、日期、分组、
排行）与 budget（get/set/clear/alerts）操作，全部可输出 JSON，输入严格校验。
复用 server 的分析和预算服务，不在 CLI 复制统计逻辑。

新增 App 统计与预算页面，设置入口与路由为薄接线。提供日期/归属筛选、
日趋势、Token/缓存分布、会话排行、数据来源/覆盖提示、预算阈值编辑和告警历史。
UI 为中文，支持移动端和桌面；有 loading/error/unsupported/empty 状态。
不依赖纯下拉选项或占位按钮宣称功能完成。

验证 CLI 子进程 JSON 操作及物理账本；App 行为测试验证筛选、保存与错误展示；
隔离 daemon 与浏览器实际操作在全范围运行验收阶段执行。

## 当前源码接线图

- `server/bootstrap.ts:1418` 创建 `createAgentInvocationAccounting`，同一对象注入
  AgentManager 并 attach，stop 已 flush 写入。统计服务沿用其 ledger。
- `server/usage/agent-invocation-accounting.ts` 负责 beforeStart/afterStart、临时事件、
  终态和 turnId 关联，beforeStart 可从 `agent.config`/`runtimeInfo` 冻结实际模型。
- 协议追加到 `protocol/src/extension-message-schemas.ts` 两个 schema 列表。
  `messages.ts` 已有固定 spread 点，新增查询无需再次扩展中央 message union。
  新 `usageAnalytics` feature 为 server_info 的可选布尔字段。
- Session 构造时已有 paseoHome，可通过 feature-owned `UsageSession` 访问同一个
  跨进程锁账本，无需再次维护缓存或 ledger。使用 `dispatchInboundMessage`
  已有分发链的单个薄接线，沿用 Session 的鉴权、限并发、rpc_error 和 requestId。
- 客户端沿用 `daemon-resource-rpc-client.ts` 的 `FeatureRpcRequest`，
  新建独立 `usage-rpc-client.ts`；DaemonClient 仅公开薄委托方法。
  服务响应有明确字段 schema，不能用 unknown 掩盖数据契约。
- App 沿用 `useHostRuntimeClient`、serverInfo.features 与 React Query 模式。
  `utils/host-feature-routes.ts` 扩展 usage section，新增 Expo 入口；
  `screens/settings/settings-feature-routes.tsx` 和 feature navigation 负责路由，
  所有统计与预算表单业务在 `usage/` 目录。
- 通知复用 `utils/os-notifications.ts` 的展示出口；告警 ID 是持久键。
  所有客户端读历史均可见告警，只有原子认领呈现的一方触发系统通知；
  认领后崩溃标记 unknown，不因重连或另一客户端再外发。

## 原生口径核对记录

1. Pi `usage-poller.ts` 从 `getSessionStats()` 读取 input/output/cacheRead/cost，
   是会话累计值；`rpc-types.ts:110` 还定义 cacheWrite。OMP 同类统计也定义 cacheWrite。
   启动模型调用前读取基线，轮内每个样本对固定基线计算差额，覆盖式更新调用账本；
   UI 的累计快照保持不变。无法读取基线时不能把整个旧会话记给新轮次。
2. Codex `toAgentUsage` 当前只读取 tokenUsage.last，服务同时提供 total。
   last 的 context window 字段用于 UI；计费统计应以 total 的明确 cursor 差额为源，
   首个未知恢复基线不能默认为零。未知 session 前缀计入 coverage，后续可靠差额可计入。
   当前实际 `codex-cli 0.169.0` 已执行原生 `app-server generate-json-schema`，
   `ThreadTokenUsageUpdatedNotification` 必有 threadId/turnId/tokenUsage.total/last；
   Breakdown 还提供可选 `cacheWriteInputTokens`，只有实际样本携带时才记录缓存写入，
   不把 schema default 0 当作原生证据。该协议没有金额字段，
   ThreadReadResponse 也不提供用量基线。完整导出在
   `/tmp/paseo-botmux-codex-0.169-schema`，导出日志
   `/tmp/paseo-botmux-codex-schema-export.log`；不以 thread.read 成功冒充恢复基线。
3. Claude `buildResultUsage` 收集 result 的 usage 与 total_cost_usd，
   stream 中部分 usage 仅是 context window，不能算作计費 Token。
   cache_creation_input_tokens 的原生值可增加缓存写入分布。须核对 result 费用是否
   跨轮累计，再决定该字段的基线，不能根据字段名称假定它是本轮费用。
   当前安装 SDK 0.3.246 `sdk.d.ts:4643–4720` 已明确：`total_cost_usd` 与
   `modelUsage` 是 query 生命周期累计值，streaming-input 跨轮累计，resume 的新 query
   从零开始，`/clear` 重置；crash/startup error 可返回零值。`usage` 是主 Agent
   本轮值，排除 Task/sidechain/辅助调用。统计应优先按 `modelUsage` 各模型累计
   字段和费用的 query generation 差额，UI 的原 usage 快照保持。
   `claude/agent.ts:3218` 复用 `ensureQuery()`，不能把每条 result 的累计费用
   直接记到每轮。缺少 modelUsage 时标记仅主循环覆盖，不宣称完整 Token 统计。
   当前独立 worktree 中的 `ModelUsage` 同文件 1288 起实际提供
   `costBasis?: 'list' | 'managed' | 'unknown'`，不是此前记录的 `pricingSource`；
   SDK version 为 0.3.246，`sdk.d.ts` SHA256 为
   `c53c3613d55d5147f4e4f9ae5174a2b675286c478798e8a635de74f722142a62`。
   `unknown` 的 `costUSD` 猜测默认模型价格，不能当已知定价；
   `managed` 来自组织 modelPricing，缺省按文档视为 list estimate。
   `costBasis` 每请求覆盖，累计费用差额必须保留各段实际价格来源；
   不能把此前 unknown 金额追溯改为已定价，也不能把后续 unknown 金额按此前 list 计费。
   内部归一化可以使用 `pricingSource` 名称，但 Provider 必须读取真实原生字段。
   全部上述费用显示为 Provider 估算而非账单。失败 result 也要进入统计，
   不能仅依赖现有 success 的 turn_completed。
   Linux Claude Code 2.1.260 实际同进程两轮已由本地 Anthropic SSE 服务核验：
   每轮各有 title helper 和主循环请求，`modelUsage` input 20→40、
   output 8→16、cache-read 6→12、cache-creation 4→8；
   主循环 `usage` 每轮为 10/4/3/2。原生 `costBasis` 实际返回 `"list"`，
   累计费用为 `0.00019679999999999996`→`0.0003935999999999999`；
   保留原生最短十进制，不推算或四舍五入替代。证据目录
   `/tmp/botmux-native-usage-20261202.rFQlse/`，具体限制见运行验收计划。
4. OpenCode `startTurn` 重置 accumulatedUsage Token，保留 sessionTotalCostUsd；
   step-finish 和 session.updated 回填成本。因此 Token 与费用需按字段区分基准，
   不能整体当作本轮或整体当作会话。原生 step part ID 必须去重才能避免重复事件计费。
5. ACP `mapACPUsage` 当前返回 inputTokens/outputTokens/cachedReadTokens，
   未提供费用即未知；字段归属按实际 ACP 版本及协议核验，不计算假价格。
   独立核验安装的 SDK 0.17.1 后发现：`usage_update.used/size` 是 context 快照；
   `usage_update.cost.amount/currency` 明确为会话累计费用，现有
   `acp-agent.ts:2892–2919` handleUsageUpdate 空操作漏掉这项事实。
   `PromptResponse.usage` 注释写本轮，但 Usage/JSON schema 的字段写跨轮/会话累计，
   官方 End-Turn Token Usage RFD 仍是 Draft，per-turn versus cumulative 未定；
   因此该通用协议的 end-turn Token scope 必须为 unknown，不能进入确定用量合计。
   原生缓存写入/思考/total 与载体、session/request 证据应保留；
   缺 usage 不沿用上一轮，取消路径也不能丢掉本轮实际返回的统计证据。
   标准没有 counter generation/sample ID/baseline；恢复后同 sessionId 不证明连续，
   USD 费用也仅在有可信世代和完整边界时求差归属，否则保留未知前缀。
   其他币种不得转换或进入 USD 月预算。原生 context 可在 setup/restore 发出，
   不能按接收时 active turn 冒充该轮消费。
   证据：SDK `dist/schema/types.gen.d.ts:739–747,2277–2285,3609–3670`、
   `schema/schema.json:5018–5058`；
   [官方 End-Turn Token Usage RFD](https://agentclientprotocol.com/rfds/end-turn-token-usage.md)、
   [Session Context Size and Cost](https://agentclientprotocol.com/rfds/session-usage.md)。

## 切片拆分与质量门

U2 分成独立原生归一化和服务查询两个任务，避免一个写入者同时修改所有入口：

- U2a：提供显式 accounting sample（按字段 invocation/session 基准），在 ledger
  同事务维护有界 cursor；可选元数据仅用于统计，不改变既有 UI usage 快照。
  Pi/OMP 在 prompt 前读 baseline，Codex 用 total 的可靠 cursor，OpenCode 分别处理
  Token 与费用，Claude 按已验证 SDK result 口径。未核验项提供 unknown coverage，
  不以 provider 名称猜测或用上下文窗口值补全。终态与同步事件都沿用现有 afterStart
  staging，重复/旧 turn 不污染当前调用。
  再分为三个连续写入任务：a1 有界持久 cursor/sample 核心与 accounting 接线；
  a2 Pi/OMP/Claude 原生来源（Claude query generation、modelUsage 和失败 result）；
  a3 Codex/OpenCode/ACP 原生来源。各任务独立两阶段审查，最后才开始 U2b。
  a1 不把未经归一化的旧 AgentUsage 写成可计费用量；若未携带可靠 sample，
  保留缺失覆盖。最终 a2/a3 需覆盖所有列出的 Provider，不能停在核心模块。
- U2b：`UsageSession`、纯 protocol schemas、`UsageRpcClient`、一次入口 capability
  及预算告警认领。业务按月周期事实查询，不复制 U1 计算逻辑。
  可用同 home 的 ledger 实例，必须复用既有锁，不能新增独立未同步的预算缓存。
  查询需将 a1/a2 原生来源和 coverage 接到分析返回值：主循环限定、未知前缀、
  原生 context 排除和未知价格可见；既有 `UsageReport` 的 pricedRows/
  missingUsageRows 不足以表达部分已知的调用。Provider list/managed 估算与账单
  费用必须有明确来源分布，known priced total 不应被界面标成已核对账单。
  从账本原生证据投影这些字段，保留已有报告字段和行留存限制，不另建统计缓存。
- U3：CLI 和跨平台 App 页面，独立路由接线回归及行为回归。

每个任务的 red/green/types/lint 日志保存在 `/tmp/paseo-botmux-<task>-*.log`。
已通过测试不因下一任务开始再次全量运行，只在涉及的契约变化时增量重跑。
规格审查先于质量审查；两者看实际 diff 和新增文件，不以实现者报告为通过依据。

### U2a1 核心验收样例

- 明确本轮累计的字段快照 100→150，贡献为 150，不能累加为 250。
- 明确会话累计、可信基线 100，样本 150→160，本轮贡献 50→60；
  同样本重复、restart 后再次读取均不增加。
- 金额的会话求差和多来源求和沿用 U1 最短十进制精确语义；`0.3 - 0.2`
  不能以 binary number 残差进入月度累计。数值投影留在公开 API 边界，
  持久游标和归一化累计保留可恢复的有界精度，零 epsilon。
- 会话首次恢复缺基线，样本 100 不能记成新调用 100；后续 120 的可观察差额
  可以计入 20，但该轮前缀覆盖仍未知。字段缺失不能转成零。
- 累计回退明确统计新世代；不能以负差额退款或把旧会话累计再次归给本轮。
  延迟/旧 turn/重放样本不污染当前调用或 cursor。
- cursor 本身有数量和 TTL 上限，满载/淘汰后可显式降为未知覆盖，
  不能因为统计维护失败而阻止正常 Provider 调用或突破既有准入额度。
- 原生 UI AgentUsage 不作为未经核验的费用事实；normalizer 输入明确 source、
  字段基准、native scope/generation 与 coverage，旧不可靠事件保留覆盖未知。
- beforeStart/afterStart/同步 staging/failed/terminal/stop 全路径使用同一归一化结果；
  异步 write 排队必须冻结当前样本，不读取之后被替换的可变 latest usage。
- beforeStart 冻结实际 model；无真实 model 证据仍为缺失，不按 provider 猜默认值。

a1 的 accounting sample 是 server 内部职责；统计查询协议仍在 U2b。
避免将内部高频 cursor 元数据加入 App UI 快照或默认发给旧客户端。

### U2a2 接线边界

Pi/OMP 的基线读取必须在实际 prompt 前完成；读取失败降为未知，但不能阻止正常调用。
基线等待期间若该轮已取消或 session 已关闭，不得继续送 prompt。最终读取的原生 sample
必须附着到对应终态；UI 快照未改变也不能丢掉本轮最终证据。

Claude 的 stream context 快照需要显式内部标记为仅用于上下文展示，统计消费时跳过，
否则先收到 UI 快照会永久将随后完整 modelUsage 的覆盖误标为未知。这个标记不能用来
跳过缺失或不可靠的计费来源；无可靠最终 sample 仍标未知，也不向现有 wire 增加内部字段。
每次实际 query 创建使用独立统计 scope；query resume 的新生命周期零基线按已核验 SDK
契约处理。失败 result 与 success 使用同一采集路径，缺 modelUsage 时只声明主循环覆盖。

持久归一化记录还需保留来源和覆盖证据（如主循环限定、首次恢复前缀未知、
原生猜测价格）。Provider list/managed 估算与账单费用必须可区分；
原生 costBasis=unknown 的猜测费用可保留为独立估算字段，不能进入已定价总量/
月预算。正常旧 usage 字段缺失保持缺失，不能靠 0 填齐得到完整覆盖。
测试用假 Provider 需要显式给出可靠 sample；既有 admission regression
继续验证真实 AgentManager 边界，不能删除有价值断言来适配弃用 raw usage。

### U2a3 OpenCode 进一步核验

安装版本为 SDK1.14.46，Provider 实际导入 `@opencode-ai/sdk/v2/client`。
`dist/v2/gen/types.gen.d.ts:479–497` 的 `StepFinishPart` 是具有
id/sessionID/messageID 的原生 step 快照，携带 cost 与
input/output/reasoning/cache.read/cache.write；tokens.total 可选。
缺失字段不按类型必填声明补零，也不假定 reasoning/cache 与 input/output 互斥。

同文件 `284–317` 的 `AssistantMessage` 另有 cost/tokens、parentID、
providerID/modelID，不能与其 step 同时相加。`Session:553–591` 和
`EventSessionUpdated:2154–2161` 没有 cost 字段，当前 translator 读取的
session.updated.info.cost 是未核验兼容扩展，不能当确定 session 基线。
旧 UI 的累计快照语义按要求保留；新的账本统计从经核验且可归属的 step
独立采集，避免兼容扩展与 step 重复计费。

Model.cost 及 ProviderConfig 的 rates 不证明币种单位、价格来源或账单归属。
原生 cost 保留为来源明确但价格未知的 Provider 估算，不重算默认价格，
不将未说明的零费率声明为免费已定价。cache.write 的原生值可以记录，
cache_write 的配置价格可选，与 Token 字段存在性是不同事实。

事件为可更新 part 快照，需按原生身份 upsert/去重。可信归属来自
part.messageID → AssistantMessage.parentID → 本轮实际提交/steer 的消息 ID，
不能以事件到达时 active turn 代替归属；未解析 parent/旧 turn/child session
保持未归属。当前 reconnect repair 会把 history 经 live translator 重放，
因此同代/重连/跨轮历史不得再次记账。transport acquisition generation 必须围栏。

typed session.get 没有费用基线；session.messages(limit/before)、
session.message 返回 Message/Part[]，可验证身份和归属。
现有 read helper 把失败降为空数组，不能拿它证明恢复时历史为空。
恢复时只有完整、经验证且边界可靠的历史才能建立累计基线；
忙碌恢复且缺少可信边界保持 unknown，不能用 context 求差。
SDK 另有 sync.history.list 的 aggregate sequence cursor，但返回 generic data，
尚无 runtime/completeness 证据，不为本次统计调用 mutating sync replay。

增量回归覆盖多 step、重复/修订 part、缺失/零值/cache-write、
session cost extension 与 step 的顺序、message 统计不叠加；
Provider 边界覆盖恢复读失败与空历史、live/history 重叠、重连、
旧 turn/steer/child session 与 stale generation。
现有 `opencode-agent.recovery.test.ts` 提供真实 SDK-backed HTTP/SSE harness。

三个 Provider 的原生协议与归属边界不同，U2a3 再按
Codex → ACP → OpenCode 分成三个连续源码任务；每项仍须 fresh SPEC
和随后 fresh QUALITY，通过后才开始下一个 Provider。
Codex 不承担其他 Provider 的接线；ACP 保留协议未确定 scope 的 Token 原生证据；
OpenCode 独立处理 step 身份和 history/live 重叠。三个全部验收后才开始 U2b，
不将其中一个 Provider 通过当作 U2a3 整体通过。

### U2a3 ACP 最终源码与双平台核验

ACP 写入者已 STOP/CLOSED，Provider 薄接线及独立 helper/两份测试共四文件。
首轮 31 项 owned 测试和 9 项受影响测试去重共 40 项通过；
S1 序号测试修正后最终 31 项 owned/public 测试、types/lint/format/diff 通过；
未修改核心 schema、normalizer、Manager、ledger、serializer 或 Codex Provider。
原生 thoughtTokens 明确映射到已有 reasoningOutputTokens 辅助字段，
totalTokens 独立保留，两者不叠加到 input/output/cache 或费用。

官方 SDK0.17.1 及 Draft RFD 仍未确定通用 PromptResponse Token 口径；
实际字段保留 unknown scope，缺失/null/非法字段不补零。
session cumulative cost 保留原币种和 unknown ownership/pricing，不能计入 USD 预算。
取消实际 response 保留用量；缺失/拒绝 response 不复用前轮 UI 或 cost，
旧 connection/acquisition/request 不影响新轮次。

父级原断言双端真实子进程验收通过：
`/tmp/paseo-botmux-u2a3-acp-sequence-repair-parent-final-summary.jsonl`。
完成和取消两条物理账本保留 input10/20、output4/8、cacheRead3/6、
cacheWrite2/4、thought1/2、total20/40 未知原始证据，context999 排除，
文件 0600、两个 child 回收、整进程自然 exit0。
这些证据是 Paseo Provider 加本地官方协议服务，未覆盖原生模型推理或 App 产品入口。
首轮 SPEC 的 S1 P2 私有 sequence 注入已关闭：改为生产实际使用的纯状态转换边界，
保留所有溢出、后继 scope 稳定、unknown 和 schema 断言；
最终源码双平台复测和全新 SPEC/QUALITY 均 PASS 且 STOP/CLOSED。
报告为`/tmp/paseo-botmux-u2a3-acp-sequence-repair-spec-review.log`与
`/tmp/paseo-botmux-u2a3-acp-quality-review.log`。

### U2a3 OpenCode 源码与父级双平台核验

四文件实现已 STOP/CLOSED，25 项 owned/public 测试及 types/lint/format/diff 通过。
父级独立匹配源码和原探针 hash 后，两端实际 Provider 服务子进程调用、关闭、恢复
及物理账本通过。每轮 input10/output5/read3/write4 只计一次，原生 estimate0.1
不进入已定价预算，辅助 reasoning2/total42 持久保留，unknownCoverage 明确，
文件 0600、两个 child 回收，整进程自然 exit0。
严格结果为`/tmp/paseo-botmux-u2a3-opencode-parent-final-summary.jsonl`。
完整源码口径、hash 与原始日志索引见`2026-12-02-usage-u2a3-opencode-review.md`。
全新 SPEC/QUALITY PASS 并 STOP/CLOSED，最后四文件 hash 重新匹配且 diff 通过。
U2b 查询协议与关闭兼容性修复均已 STOP/CLOSED，全新 SPEC/QUALITY PASS。
双端实际 daemon/WS/同 HOME 重启/物理账本通过；每端 24 个成功关联响应、
2 个断言拒绝的完成请求。最终 hash、原始证据和环境修复见
`2026-12-02-usage-u2b-review.md`。CLI/App U3 源码已停止并关闭，
84 项定向测试、双端各 36 次真实 CLI 及父级 5 项浏览器场景通过；
独立 SPEC 正在进行，QUALITY 待执行。环境恢复、源码与原始证据见
`2026-12-02-usage-u3-review.md`；安装版 App 本体仍待最终验收。
