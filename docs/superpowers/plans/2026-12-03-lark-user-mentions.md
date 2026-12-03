# Lark user mention discovery implementation plan

**Goal:** 授权用户在任何群被明确 @ 时，自动发现消息，复用替身规则与延迟，在 AI 接受后邀请机器人并回复。

**Architecture:** 用户 OAuth 增量搜索作为独立消息源，不依赖机器人入群或群补扫设置。消息源进入现有规则、任务、延迟与上下文链路；群替身复用现有预生成答案阶段，拒绝不会邀请机器人。富文本实时和历史解析共用纯函数。

**Scope:** 基于 feature_paseo 的隔离工作树完成实现，本次按用户授权提交并快进合入本地 feature_paseo，随后删除来源分支及工作树。原工作树 Bamboo 改动保留。推送、生产部署及线上群回复不在本次授权范围内。

- [x] 富文本回归：实时及历史 post 的正文、链接、@、图片提示一致；空/异常数据保持安全。
- [x] 用户搜索回归：OAuth 身份、group + 明确 at_chatter_ids、分页、消息详情读取使用用户身份、失败不得静默推进游标。真实 API 证实不能依赖 is_at_me，时间参数必须使用秒精度。
- [x] 持续发现回归：启用替身即启动；每应用一条轮询；首次短窗口、后续重叠窗口；持久游标、失败重试、关闭/删除清理；不依赖目录已有群。
- [x] 公共派发回归：严格同应用 @ 本人、已有任务去重、延迟到期统一预生成答案；AI skip 不入群；接受后入群再通过原机器人回复入口发送；邀请/回复失败可追踪续跑。任务私有元数据绑定原应用、用户与会话类型，避免授权切换后补发身份漂移。
- [x] 首卡上下文：同应用用户身份读取最早 50 条内的首张可读工单卡，只用于群分类，不扩大当前话题的回答历史。
- [x] 验证：定向 vitest、server typecheck、oxlint、格式、server build；对真实历史目标消息进行只读同应用搜索和解析回放。可执行真实群验收步骤见相邻验收文档；生产尚未部署。

Run targeted tests with `npm exec --workspace=@getpaseo/server -- vitest run src/server/channels/lark/<test>.test.ts`.
Run `npm run typecheck --workspace=@getpaseo/server` and `npm run build --workspace=@getpaseo/server`, retaining full logs before inspection.
