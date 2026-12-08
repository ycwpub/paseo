# 渠道协作、反馈与企业微信实施计划

当前源码核验覆盖 B06/B07/B09/B11/B12/B14/B13。顺序单写入者、测试先失败、
规格审查通过再质量审查；真实平台消息/工单外发仍需用户明确授权。

## C1：B06 来源选择

`lark-group-message-processor-matcher.ts:matchLarkGroupMessageProcessor` 目前无条件排除
app/bot。扩展既有 `protocol/channel/lark/group-processor-types.ts` 的可选 source policy，
默认仍仅 human；保留 excludes 优先、字段内 includes OR、字段间 AND。

- 来源选择 human/bot/app 和 sender ID，显示名筛选不提供授权。
- owned sender identity normalizer 保留 raw kind；history app_id 与 realtime open_id
  可解析映射，自身同时按 app_id/open_id 排除。身份不明不能因为两个字符串不同就放行。
- `LarkChannelService.handleIncomingEvent/prepareIncomingEvent/enqueueGroupMessageProcessorEvents`
  与 `scanGroupMessageProcessor/executeGroupMessageProcessorTask` 复用同一守卫，
  覆盖 realtime/scan/retry，不只修前置 realtime。
- 任务保存来源类型与 identity evidence，沿用既有消息 ID 去重及有界循环限制。
  Processor matcher 在普通 route 的 dedupe/authorization 前可能 consume 事件，
  必须保持 Bamboo/Argos/substitute 既有路由语义。
- 既有 create/update/store/session-handler、App ProcessorForm/storedProcessorForm/
  buildProcessorInput/useLarkGroupMessageProcessors 全部接通。

测试：默认不变、显式三类、self 多标识、unknown、重复/循环、scan/retry、排除与包括
优先顺序、现有报警处理和 UI 保存。

## C2：B12 按人 lane 与冻结 actor

当前 `LarkChannelStore.findConversationByThread/recordThreadConversation` 键为
bot/chat/thread，记录会替换 userId。新增独立 validated lane binding，不拼接平台 thread ID。

- 键为 channel/bot/chat/thread/principal/policy epoch。真人 principal 优先可信 union ID，
  其次 app+open ID；机器人 principal 与授权真人代理身份保持独立。
- 共享/按真人 lane 显式群级策略；policy revision/epoch 切换不能复活旧共享上下文。
- 在 lookup/create Agent 前严格 FIFO admission，串行首次 lane materialization；
  queue、Agent、输出与目录策略按 lane 冻结。可共享目录必须显式选择。
- `prepareRelay/enqueueRelay/dispatchNextQueuedRelay` 按 Agent 路由；复用 B05 队列事实源，
  不添加另一份只存内存的队列。
- initiating principal 不被后来 speaker 替换；`resolveMessageUser` 选出的聊天授权真人
  是 reply recipient/代理候选，不能冒充机器人消息的真实 actor。

测试：并发首消息、多真人/机器人同 thread、policy switch、目录策略、冻结 actor、
重启恢复及独立队列/输出。

## C3：B09 canonical answer 与回答评价

新增中立 answer binding 和评价 store：
agent/session/invocation/turn/source/delivery/carrier IDs/policy snapshot，
有数量/TTL 上限及 private persistence。仅最终回答可评价；澄清/进展卡排除。

- `LarkConversationTransport.startBotEvents` 当前所有 card callback 交给 permission-only
  `LarkInteractionService.handleAction`。新增 explicit namespaced callback router，
  原 permission nonce/授权逻辑保留。
- `normalizeLarkCardAction` 提供可信 app/chat/message/operator open ID/form values；
  不信按钮值中自报 operator，增加 union ID normalization 仅基于官方 callback。
- `LarkChannelTransport.complete/deliverFinal`、`lark-card-stream.finish` 的 native CardKit
  finalization 与 fallback patch 都保留相同 final controls。长回答 split text
  也有唯一 final control carrier。
- positive/progress/negative，负向 reason/comment，expected revision/callback key
  幂等，同一 carrier 更新、持久分析和事件出口。App 在相同 canonical answer 绑定上操作。
- 不能把 HTML preview selection feedback 算作回答评价。

测试：可信 operator、旧 callback、双点击/revision race、native/fallback/long answer、
重启分析与同卡更新。

## C4：B07 派单收据

`LarkDeliveryService.send/get` 已有 UUID/digest/recall、7d/5000 上限，
delivery 成功不等于接纳/完成。新增 dispatch ledger：
source/target/task/acceptance turn/result/cancel，host-issued 不可预测或签名 capability。

- 冻结 reporter、来源会话和返回地址；CLI/服务登记与查询出口统一。
- durable dispatch intent → transport receipt → accepted turn → completed/failed，
  unknown 投递不换 ID 重发。超时/取消仍可查，重启后继续可信回报。
- Botmux `dispatch-report-binding.ts:create/verifyDispatchReportBinding` 仅作协议参考，
  明确补 expiry；`report-session-relay.ts` 是 reporter authorization 参考。

测试：消息送达但未接单、接纳失败、完成精准回传、签名/过期/错 reporter、
unknown/重启/取消及物理收据。

## C5：B11 转人工

基于 canonical answer 冻结身份、目标、展示的 cutoff conversation snapshot；
prepare → explicit confirm → create → transfer → reconcile，分别记录意图和结果。

- 允许原生 Oncall 或人工群交接；原生入口 URL 只算准备，不算创建成功。
- 步骤幂等，未知创建先 reconcile，不重复建群/提单；restricted merge/
  waiting-for-bot 为可见 partial 状态，原对话继续跟踪。
- Botmux `oncall-group.ts:snapshotOncallConversation/forwardOncallConversation/
handleOncallFormAction` 和 OncallGroupStore 作事实参考。
- App/Lark 入口显示待转交快照与操作者，再确认。外部 API 通过真实 adapter；
  本地协议服务验收完整请求，未经授权不创建真实工单/群。

## C6：B14 语音摘要

复用 `SpeechService.resolveTts/synthesizeSpeech`，不调用依赖 App playback 的
TTSManager。新增 bounded speech job、格式编码、上传和 audio reply port。

- final answer/可信 operator/action revision 绑定，摘要由现有模型推理能力生成，
  TTS/编码能力可见；缺依赖不影响文本回答。
- 持久一次 action ID、取消、unknown 防重发、临时文件 finally 清理。
  Botmux 的“让 worker 注入新指令”及仅内存 5000-card 去重不满足本次契约。
- PCM/Opus 转码按真实格式，不改后缀假装编码；长摘要与文件大小有上限。

## W1：B13 企业微信

复用上述中立 execution/delivery/answer ports，不调用 Botmux Core 或模拟 Lark thread。
协议参考：Botmux `src/im/wecom/protocol/{transport,types,messages}.ts`。

- 官方 `wss://openws.work.weixin.qq.com`，frame cmd/headers.req_id/body/errcode/errmsg。
  aibot_subscribe(bot_id/secret)、msg/event callback、respond_msg、send_msg、
  respond_update_msg；秘密只保存在 Host 的私有凭据存储。
- msgid 为去重 ID，single conversation 为 from.userid，group 为 chatid；
  requestId 仅回复上下文。card event 校验 aibotid/task_id/event_key。
- 参考上限：stream 20480 UTF-8 bytes，card 5s，auth/ACK 10s，heartbeat30s，
  2 missed pongs，最多10 reconnect；替换/鉴权失败终止。
- 每个 req_id 串行 ACK，timeout invalidates queue → uncertain；
  proactive send 无 Lark 式 dedupe，不使用 catch-all stream失败→proactive fallback。
- CLI 与正式 App 设置启用/配置/测试/配对/授权人，私聊与群@持续会话，
  AgentManager 绑定、时限/终态交付、重连/停止、未知投递均可见。
- 明确 recall/audio capability，不以不存在的官方能力宣称跨渠道完全等价。

验证使用官方 frame schema 的本地真实 WebSocket 服务及物理状态，
真实账号外部验收另列，不混同协议 fixture。
