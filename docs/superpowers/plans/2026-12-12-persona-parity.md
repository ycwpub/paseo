# Persona 全范围迁移实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `feat/persona-parity-20261212` 将已核实的 Persona 特有行为接入 Paseo，并逐项记录代码、运行、界面和平台证据。

**Architecture:** 单一 Paseo daemon、AgentManager、权限系统与客户端；新增领域模块通过已有注册点接线。事项、执行、验收分别建模，跨模块引用稳定 ID，所有持久操作使用事务或原子写入。

**Tech Stack:** TypeScript、Zod、SQLite SchemaModule、Vitest、React Native/Expo、Swift/Android/HarmonyOS 原生 adapters。

用户已批准全范围实施；本计划不要求再次确认。不提交、不合并、不安装、不发布、不重启共享 daemon。定向测试使用临时 home/端口，不跑全仓测试。

## 文件与职责

- `packages/protocol/src/personal-tasks.ts`：个人待办、计划、执行收据、验收的纯 schema。
- `packages/server/src/server/personal-tasks/task-schema.ts`：只追加的 SQLite migration。
- `packages/server/src/server/personal-tasks/task-store.ts`：事项、依赖、计划和验收事务。
- `packages/server/src/server/personal-tasks/task-service.ts`：授权启动、稳定 Agent 收据、完成与恢复。
- `packages/server/src/server/personal-tasks/task-session.ts`：RPC 与错误响应。
- `packages/client/src/personal-tasks-rpc-client.ts`：类型化客户端。
- `packages/app/src/personal-assistant/`：主会话、dock、待办/计划与权限投影界面。
- `packages/server/src/server/personal-inbox/`、`packages/protocol/src/personal-inbox.ts`：来源无关 Inbox、版本、分流、撤销。
- `packages/server/src/server/knowledge-archive/`：增量归档、目录、索引、遗忘、学习提案。
- `packages/server/src/server/personal-domains/`：方向、事实/规则/语气卡、页面、健康与回顾。
- `packages/server/src/server/connector-runtime/`：Connector/Channel SPI、邮件、GitHub、iMessage。
- `packages/server/src/server/extension-compatibility/`：受限贡献、scopes、签名、版本及回滚。
- `packages/server/src/server/execution-mesh/`：候选节点、池、租约、部署与历史。
- `packages/server/src/server/personal-media/`：录音分段、纪要、回顾与紧急呼叫。
- `packages/server/src/server/device-tools/`、`packages/app/src/device-tools/`：注册、开关、设备确认、幂等回执和离线队列。
- `packages/app/src/native-persona/` 与独立原生 target：系统工具与新客户端。
- `packages/app/src/personal-experience/`：演示、头像、动态卡与审阅门户。
- 共享 `messages.ts`、RPC registry、bootstrap、session、daemon client、Host layout 仅作最小注册。

## 共用执行步骤

每个任务必须经历以下步骤，所有结果记录至本计划与验收报告：

1. 写该任务列出的行为测试，使用真实临时文件/SQLite、显式时间和权限。
2. `npx vitest run <task.test.ts> --config packages/server/vitest.config.ts`，观察缺少行为导致失败。
3. 实现领域 schema/store/service，并接入本任务规定的调用点。
4. 重跑定向测试，验证行为通过；创建和重新加载物理存储。
5. 审查矩阵覆盖，再审查代码质量，修复并重新验证发现的问题。
6. 接线后验证真实 RPC 与界面成功/失败，平台条件不足则记录未验收。

## Task 1：事项、计划与证据验收（A02/A05/A06/B05）

- [x] 依赖基线准备：克隆根及各 workspace dependencies 并把 workspace 链接指向本 worktree；基础 server/deps/workflows 构建通过。
- [ ] `task-store.test.ts`：无 Agent 待办可创建/完成/重开；版本冲突不写入；截止提醒仅认领一次。
- [ ] `task-store.test.ts`：`after` 和 `part_of` 防自环/跨 owner；事务中 A→B 和 B→A 只能一个成功。
- [ ] `task-store.test.ts`：计划可编辑/发布，已发布版本不可被旧草稿覆盖。
- [ ] `task-service.test.ts`：相同启动键返回同一收据；重建服务不重复创建 Agent；部分项失败不取消其余项。
- [ ] `task-service.test.ts`：执行结束转待验收，只有有效证据和验收决定才完成/解锁；返工、接管、停车、取消与恢复记录事件。
- [ ] 采用 `openDaemonDatabase({path, modules:[personalTaskSchema],logger})` 进行真实 SQLite 验证。
- [ ] 服务注入已授权执行 adapter；执行前先持久化稳定 run ID 和 Agent ID，恢复查询已有 Agent，不能重复启动。
- [ ] 固定状态：`draft/ready/running/waiting_user/waiting_external/review/completed/canceled`；拒绝无效跃迁与过期验收。
- [ ] spec review → quality review → 接线验收。

## Task 2：主 Assistant 与审批镜像（A01/A03/A04）

- [ ] 主会话引用现有 Assistant/Agent；dock 展示 Task 1 的同一实体。
- [ ] RPC 注册/能力门控/客户端，Host 独立路由，不覆盖启动恢复。
- [ ] 审批只引用原请求 ID，回应使用原 Agent permission API。
- [ ] 定向测试重复提交/旧审批/越权，浏览器覆盖多任务、接管、结果与失败恢复。

## Task 3：统一 Inbox（B01–B04/E09–E11/E17）

- [ ] 稳定来源 ID/版本/游标/原文/附件，统一适配 Lark/WeCom/GitHub 与 Connector。
- [ ] Needs you/FYI/Noise、规则顺序、人工覆盖、文件夹/静音/历史。
- [ ] 合并/拆回、版本化 Done 与针对操作的 Undo；新版本不得被旧操作处理。
- [ ] Inbox→Todo 幂等双向关联；回复/转发先走原权限，认领与未知结果不重发。
- [ ] 测试来源重放、部分失败、人工覆盖、新版本与 Undo，接入列表/详情/处理界面。

## Task 4：知识归档与学习（C01–C07）

- [ ] 正文/附件写完再提交游标，增量归档可恢复；尊重来源关闭与作用域。
- [ ] 人物/会话/主题/别名/知识点/来源关系；复用现有 Project。
- [ ] 中文、多词、类型与全文/摘要搜索，可重建索引。
- [ ] 来源遗忘移除正文、附件、索引、关联贡献；不移除其他来源。
- [ ] 验收经验走现有 memory service；提案接受/拒绝/撤销与读审计可追溯。
- [ ] 测试游标失败恢复、跨作用域过滤与遗忘，接入知识/提案界面。

## Task 5：方向、文档与动态页面（D01–D03/D06–D10/D15）

- [ ] 方向树、负责人继任、目标状态、任务聚合与交接事件。
- [ ] factbook 类型/slot/有效期/替代历史；rulebook 角色/版本/复审；tonecard 继承/显式 none。
- [ ] 动态页面 Keep、版本 patch、watch/readings/routine/alerts，恢复页面不回滚读数。
- [ ] 独立健康作用域、摄入/训练/档案，通知不含正文。
- [ ] 确定性 DOCX/XLSX 输出并回读。
- [ ] 每项真实 store/service/UI 和定向测试，逐项审查。

## Task 6：来源、扩展、浏览器与运行资源（D05/D16/E01–E08/E15–E16/E19/E23–E29/E32/E35–E42）

- [ ] 通用 SPI 接入 IMAP IDLE/多邮箱、SMTP MIME/Sent 回写和 iMessage 只读。
- [ ] 语言无关扩展 SDK/协议/声明式 UI，受限文件/网络模型与逐贡献 principal/scope/revoke。
- [ ] Git/HTTPS/OCI 来源预览、Ed25519/轮换/digest、依赖与保留版本/显式回滚。
- [ ] MV3 配对、选文/批注/截图、持久草稿与批量回执。
- [ ] 原生历史/子 Agent 接管、远端探测身份隔离，复用现有 ACP providers。
- [ ] mesh/pools/sticky/quota/reservations、候选评分/背压/续接、包版本租约与升级健康回滚。
- [ ] 测试签名拒绝、撤权、目录逃逸、离线/租约竞争与历史接管；真实运行时单列证据。

## Task 7：录音、回顾、订阅和 urgent call（D11–D14/D16/N22–N25/N28/N30）

- [ ] 分段媒体落盘、ACK、revision、暂停/书签、最终转写、说话人、版本化纪要与墓碑。
- [ ] 分块日回顾/迟到缓存失效/缺口/确认行动；多源周回顾/时区/预约/语音。
- [ ] urgent call 规则/次数/间隔、接听认领、降级和取消。
- [ ] 订阅 recipe/游标/轮询/push/健康与视频附件。
- [ ] 测试迟到不复活、重复 ACK、预约冲突和回顾缓存，接入录音/回顾/呼叫界面及 notch。

## Task 8：设备协议、离线队列和系统工具（N07–N20/N26–N27/E42）

- [ ] 注册/能力开关/主设备/在线选择/期限/设备确认/幂等回执；写入专属串行确认。
- [ ] 持久 outbox 与模糊结果对账；旧确认/离线/超时/重复回执不能执行写入。
- [ ] 真实平台联系人/日历/提醒/健康/位置/照片/剪贴板/通知/电话/消息/家庭/媒体 adapters。
- [ ] 全屏采集、Mac Accessibility/CGEvent、iPhone 控制、Android Accessibility。
- [ ] 定向协议/队列测试和平台构建；真机/系统授权分别记录，不返回假成功。

## Task 9：新增原生客户端与系统入口（N01–N06/N29）

- [ ] Watch、visionOS、CarPlay、Siri/App Intents/Shortcuts/Action Button/Controls、ActivityKit。
- [ ] HarmonyOS 客户端/折叠屏/多窗口/Widget/LiveView。
- [ ] 会话/设备协议/媒体引用同一权威状态，native target 保留 license。
- [ ] 每个 target 编译验证，设备/entitlement/APNs/OS条件逐项记录。

## Task 10：演示、头像、动态交互和外部审阅（V01–V06）

- [ ] 无 daemon 演示数据隔离并显式标识；头像包/状态/tier/独立主题。
- [ ] 主聊天动态卡/持续提交/live cards/HTML、分享引用新 Assistant。
- [ ] 审阅快照/邀请/密码/期限/评论/处理状态与独立外部门户。
- [ ] 测试无权限修改、过期/撤回邀请、演示不得外发、重复提交与分享快照。

## Task 11：总验收与覆盖核对

- [ ] 构建修改 workspace 声明及 server/client；整仓 `npm run typecheck`、`npm run lint`、定向格式检查。
- [ ] 定向 Vitest、隔离 daemon RPC、SQLite/文件字节、浏览器成功/失败；不运行重型全仓测试。
- [ ] 矩阵每项标明复用/已接线/测试/平台实测，参考仅规划与外部缺源码项保留边界。
- [ ] 更新 `/Users/bytedance/paseo/persona-paseo-migration-20261212.md`，只报告有证据的结果。

## 执行记录

2026-12-12：设计获用户“开始实施”批准；范围保持全部阶段。实施与验证逐项追加。

2026-12-12 12:38：用户进一步激活 `/goal`，持续到全部特有功能迁移完成。五个模块实现工作在通知中被中断，文件保留；需从磁盘恢复，不重复比较和设计。Connector 与 iMessage 的4项定向测试通过（详见 `docs/persona-connector-evidence.md`），尚未完成产品接线。事项/Inbox/知识/设备/领域模块已有部分源码和测试，完成度须重新审查，不能按代理中断前汇报计为全部完成。
