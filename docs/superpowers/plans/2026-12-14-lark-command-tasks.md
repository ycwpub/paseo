# 飞书指令任务实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 支持按机器人注册独立 Project 和模型的指令任务、帮助路由及任务记录，并交付本机正式版。

**Architecture:** 配置、执行记录、匹配器与执行适配使用独立模块。共享 Lark 服务、Session、协议与页面只保留薄接线；复用原生 Agent、Project、授权、附件和回复。设计依据为 `/Users/bytedance/paseo/lark-command-tasks-design-20261214.md`。

**Tech Stack:** TypeScript、Zod、Vitest、React Native/Expo、JSON 原子存储、Electron。

## Task 1: 协议、持久化与资源 RPC

文件：新增 `packages/protocol/src/channel/lark/command-types.ts`、`command-messages.ts`；新增 `packages/server/src/server/channels/lark/lark-command-store.ts` 和相邻测试；客户端新增独立指令资源模块。协议注册表和能力字段采用现有扩展接线规则。

- [x] 先写失败测试：同机器人重复拒绝（停用也占名）、不同机器人同名允许、保留 help、大小写与斜杠规范化、配置及记录重载、快照不被修改、源消息去重。
- [x] 运行相邻 Vitest 文件 `npx vitest run <files> --bail=1`，确认缺失实现导致失败。
- [x] 实现稳定 ID、纯结构 schema，业务规范化与校验放 store；配置保存至 `channels/lark-command-tasks.json`，执行记录独立文件，使用 StoreOperations/原子写入。
- [x] 实现 `channel.lark.command.*.request/response` 列表/创建/更新/删除、执行列表/暂停/删除记录和列表推送；新增 optional `larkCommandTasks` 能力，客户端强类型资源方法。
- [x] 运行定向测试、协议生成和包类型检查，完成 Task 1 规格与质量自检。

Task 1 已实现，未提交。协议与客户端类型检查通过；server 包检查受既有依赖类型不匹配阻塞，
具体证据见根目录 `lark-command-task1-verification-20261214.md`。本阶段只注册协议与权限，
不接线 Session/service handler，不宣告运行时能力；真实列表广播与执行取消属于 Task 2。

## Task 2: 消息独占路由与原生执行

文件：新增 `lark-command-router.ts`、`lark-command-runtime.ts` 及测试，服务与 Session 独立 handler 接线。改动基于 Task 1 的实际契约。

- [x] 先写失败测试：@ 当前机器人、完整 token、富文本提及、附件、help 不创建 Agent、未知/停用回退、独占路由、授权保持、消息重放去重。
- [x] 复用公共归一化/回声/授权/去重后、替身/群处理器前分流。help 返回机器人所有注册指令与停用标记；空正文且无附件回复中文用法。
- [x] 使用配置快照创建原生 Agent 与显式 Project；会话键包含 bot、task、chat、topic 和目标版本。同话题沿用指令上下文，不复用默认或其他任务 Agent。
- [x] 持久执行状态、结果、错误及 Agent；结果回原话题；失败不能转默认。停用只影响新请求，删除取消未开始/在途投递；沿用话题轮次保护。
- [x] 定向回归原有机器人、替身、群处理器和 Bash 豁免；规格与质量自检通过（未运行独立 reviewer）。

Task 2 后端实现及定向验收完成，未提交。98 项定向测试通过（独立模块 65、service 29、
Bash 豁免 4），包含真实 AgentManager 配合本地测试 Provider 的执行和取消证据。
server typecheck、定向 lint/format 和 whitespace 检查通过；共享预算保持 492。
Task 1 的依赖类型阻塞已通过从主 checkout 克隆 package-local node_modules 解决，未改锁文件。
规格与质量为本轮自检，未运行独立 reviewer；详细契约、RED/GREEN、命令、日志和边界见
`lark-command-task2-verification-20261214.md`。本轮不提交、安装或操作生产环境，不执行 Task 3。

## Task 3: 中文管理界面与交付验证

文件：新增 `packages/app/src/screens/settings/channels/lark-command-*` 的 section/editor/form/hook/执行列表及测试，飞书渠道页薄挂载。复用 `LarkProjectBindingFields`、`LarkAgentSettingsFields`。

- [x] 先写表单/资源状态失败测试：独立 Project 和模型保存、Provider 切换清理、失败撤销新建 Project、跨窗口列表替换及旧宿主门控。
- [x] 实现指令列表、增删改、启停、执行列表/打开 Agent/暂停/删除记录；中文错误和空状态，能力缺失提示升级。
- [ ] 完成最终 UI 独立审查、浏览器验收及合并后的冻结共享预算检查（定向测试、类型、Lint、格式与真实 RPC 已通过）。
- [x] 登记 `docs/extension-development-standard.md`、功能清单与验收报告；UI 范围自检完成，独立规格/质量审查交父任务。

Task 3 UI 子任务：91 项定向测试、App typecheck、范围 lint/format 已验证；
官方预算检查在当前分支跳过，未据此宣称冻结预算通过。协议生成、真实 RPC、浏览器、
跨客户端 Session 投递和最终预算验证交父任务。Hook 等待 `observeEvents.ready` 后才读初始配置，
卸载释放；不使用推送旁路。详见 `lark-command-task3-verification-20261214.md`。

本子任务按用户明确范围排除：提交/合并/删除 worktree、正式版/CLI 安装、生产 daemon 重启、
版本/health/进程交付验收。父任务负责后续发布，不在此子任务执行。

## 父任务最终集成验证

- Task 1/2 已经过独立规格及质量审查，并修复快照、取消、Agent 复用与持久化问题。
- 真实双 WebSocket 客户端验证 CRUD、重复拒绝、3 次跨客户端权威列表推送（含空列表），
  执行列表和配置文件 0600；Session 事件订阅与投递类别已显式注册。
- 最终定向测试 319 项通过：服务模块/权限 138、渠道 33、Bash 4、协议 14、客户端 19、UI 111。
- protocol/client/server/app/cli/desktop 六包 typecheck、变更源码 Lint/格式和 diff 检查通过。
- 未运行全套本地测试；正式版需从合并后的 `feature_paseo` 编译，并验包、安装、重启与真实终端。

- [x] Task 3 独立规格与质量审查通过；最终事件投递/权限/Hook 接线质量复查通过。
- [x] Chromium 验证未选具体模型的中文错误、新建 Project、新增、编辑、启停、删除、执行列表和布局。
- [ ] 提交、合入 `feature_paseo`；验证预算保持 492；清理原 worktree/分支。
- [ ] 编译并验包正式版 Mac arm64；安装并重启 daemon；配置保留与真实终端验证。

交付步骤的最终提交、安装路径、进程与 health 证据记录于
`/Users/bytedance/paseo/lark-command-tasks-verification-20261214.md`，不在发布后为进度变更再次提交源码。
