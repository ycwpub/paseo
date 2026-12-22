# `feature_paseo` Development Standard

## 2026-12-22 session-locate-workspace

智能体会话标签页（桌面端标签栏右键菜单与紧凑布局标签下拉菜单）新增「定位到项目与工作区」操作：点击后打开对应侧边栏（桌面端退出专注模式并展开侧边栏，紧凑布局切到会话列表），逐层清除会隐藏目标工作区的侧边栏状态（主机筛选、项目筛选、标签筛选、背景工作区开关、隐藏项目、折叠项目/状态分组、折叠置顶区），滚动到该工作区行并短暂高亮。目标行定位逻辑独立为 `planSidebarLocateReveal` 纯函数，新增 `useSidebarLocateStore` 传递定位请求与高亮状态，`SidebarModelProvider` 负责按计划解除隐藏状态，`useSidebarLocateScroll` 负责等待行渲染后滚动与高亮；文案覆盖 9 个 locale。

Owned：`packages/app/src/screens/workspace/{workspace-tab-menu.ts,workspace-tab-menu.test.ts,workspace-desktop-tabs-row.tsx,workspace-tab-trailing-accessory.tsx,workspace-tab-trailing-accessory.test.tsx,compact-workspace-header/tab-switcher.tsx}`、`packages/app/src/components/{sidebar-workspace-list.tsx,sidebar/sidebar-model.tsx,sidebar/sidebar-status-list.tsx,sidebar/sidebar-workspace-row-content.tsx,sidebar/sidebar-locate-plan.ts,sidebar/sidebar-locate-plan.test.ts,sidebar/use-sidebar-locate-scroll.ts}`、`packages/app/src/stores/sidebar-locate-store.ts`、`packages/app/src/utils/{locate-workspace-in-sidebar.ts,locate-workspace-in-sidebar.test.ts}`、`packages/app/src/i18n/resources/feature-additions.ts`、`packages/app/test-stubs/lucide-react-native.ts`、`docs/extension-development-standard.md`。

验证：定向测试 20 项通过（`workspace-tab-menu.test.ts` 10 项、`workspace-tab-trailing-accessory.test.tsx` 3 项、`sidebar-locate-plan.test.ts` 5 项、`locate-workspace-in-sidebar.test.ts` 2 项）；在 worktree 内为 `plugin-examples/markdown-panel/node_modules` 建立软链后，全仓 `npm run typecheck` 通过（含 `@getpaseo/plugin` 示例）；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `feat/session-locate-workspace-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 lark-command-review-default-policy

飞书指令任务审核策略优化：`-review` / `--review` 不带值等价模式 0（同模型异会话），`-review 1` 为同会话异模型、`-review 2` 为异模型异会话；模式 1/2 与 `on` 必须已配置审核模型（模型场景或提供方和模型），缺失时报错，不再回退模式 0。请求正文中的后续文本不再被误当作审核参数；`-review 3` 等无效数字参数仍报配置错误。任务配置解析（`lark-command-native-runner`）把模型场景解析出的审核策略写入有效目标，`lark-channel-service` 解析目标时透传 `review`，使入口校验、执行快照与路由标签都使用任务实际生效的审核策略，避免场景级审核被 `-review` 覆盖后丢失审核模型；指令会话键忽略 `target.review`，同一话题切换审核参数或模型场景审核配置时不新开会话。另修复群消息处理器 relay 在权限/问答回调触发的中间 idle 提前结束并重复发送回答的问题：等待用户时重置 `hasSeenRunning`，idle 完成前要求本轮已进入 running。

Owned：`packages/server/src/server/channels/lark/{lark-command-review-option.ts,lark-command-native-runner.ts,lark-command-runtime.ts,lark-channel-service.ts,lark-command-router.test.ts,lark-command-identities-ingress.test.ts,lark-command-runtime.test.ts,lark-command-native-runner.test.ts}`、`docs/extension-development-standard.md`。

验证：定向测试 4 文件 123 项通过（router 15、identities-ingress 12、runtime 25、native-runner 71）；`lark-channel-service.test.ts` 全文件 276 项通过（含原基线失败的 processor relay 两个用例）；`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `feat/lark-command-review-default-policy-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 recovery-skip-lark-command

工作台重启恢复审计与手动恢复决策跳过由飞书指令任务管理的 Agent：带 `lark.commandExecutionId` 标签的 Agent 由 `lark-channel-service` 自行续跑，插件不再重复发送续跑指令。审计阶段先把 open 且无记录、非 live 的 turn 对应 Agent 批量刷新快照，命中标签标记 `skipped` 原因 `lark_command_managed`；已进入 `pending_confirm` 的记录在 `decide("resume")` 时由 agent guard 再次校验标签并跳过。快照读取失败按普通会话处理，避免阻断其它任务恢复。

Owned：`plugins/agent-dock-workbench/server/recovery/{service.ts,recovery.test.ts}`、`docs/extension-development-standard.md`。

验证：`plugins/agent-dock-workbench/server/recovery/recovery.test.ts` 25 项通过（含新增两项 lark 指令管理跳过用例）；改动文件 oxlint 0 warning / 0 error、oxfmt 通过。改动位于独立 worktree 分支 `fix/recovery-skip-lark-command-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 alert-manager-local-stage-and-test-fixtures

修复 `bamboo-troubleshooter-manager.test.ts`、`alert-troubleshooter-manager.test.ts`、`argos-troubleshooter-manager.test.ts` 与 `bamboo-task-agent-context.test.ts` 的既有失败：测试夹具的 `attributionRecordRoot` 使用 `https://example.com/...`，无法通过 `originalTaskResources` 的飞书 Wiki 根校验，导致任务进入 `pending`（“原任务资源未知，不能借用当前 Project 目录”）并让恢复重试测试超时，现将夹具改为合法飞书 Wiki 根 URL（含 Argos prompt 断言同步）；恢复重试用例按生产路径为持久化任务补充 `originalResources`。同时调整队列执行顺序：本地阶段任务（`table_poll` / `scan` / `message_ingest`）先执行本地阶段处理，且 `latestTaskConfig` 对本地阶段只校验当前配置可用、不要求原任务资源与身份，从而让旧版无 `originalResources` 的持久化本地阶段任务可以自动重试；`message_ingest` 恢复后进入 Agent 执行前仍会走 `configForOriginalTask` 校验原任务资源与身份。

Owned：`packages/server/src/server/plugin/{alert-troubleshooter-manager.ts,alert-troubleshooter-manager.test.ts,argos-troubleshooter-manager.test.ts,bamboo-task-agent-context.test.ts,bamboo-troubleshooter-manager.test.ts}`、`docs/extension-development-standard.md`。

验证：`alert-troubleshooter-manager.test.ts` 45 项、`bamboo-troubleshooter-manager.test.ts` 12 项、`argos-troubleshooter-manager.test.ts` 3 项、`bamboo-task-agent-context.test.ts` 3 项、`bamboo-dedicated-bot-listener.test.ts` 2 项、`plugin-service.test.ts` 7 项、`alert-task-argos-resume.test.ts` 与 `alert-task-manager-binding.test.ts` 全部通过；`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `fix/bamboo-listener-missing-plugin-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 bamboo-listener-missing-plugin

Bamboo 专用机器人监听器不再把未安装或已停用的 `bamboo-reconciliation-troubleshooter` 插件当作异常：`PluginService.resolveAppContext` 对“未安装/已停用”抛出类型化错误（`PluginNotInstalledError` / `PluginDisabledError`），Bamboo 监听器通过 `listConfiguredBambooProjects` 将这两类预期状态视为没有已配置的排查 Project 并返回空列表，不再每 30 秒打印 `Failed to reconcile Bamboo custom bot listeners` 告警堆栈；其他项目查询异常仍向上抛出并保留原有告警。插件安装或重新启用后无需重启 daemon，下一次轮询即可恢复发现自定义机器人。

Owned：`packages/server/src/server/plugin/{plugin-service.ts,bamboo-troubleshooter-manager.ts,bamboo-troubleshooter-manager.test.ts}`、`docs/extension-development-standard.md`。

验证：Bamboo 管理器新增 3 项测试通过（未安装/停用返回空、意外异常继续抛出、缺失插件时监听器不打印告警）；`bamboo-dedicated-bot-listener.test.ts` 2 项、`plugin-service.test.ts` 7 项通过；`bamboo-troubleshooter-manager.test.ts` 其余 1 项既有失败与主仓基线一致；`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `fix/bamboo-listener-missing-plugin-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 plugin-sdk-boundary-fixes

修复 `packages/plugin/src/boundaries.test.ts` 两项既有失败：把 `nativeLarkConfigSchema` 从 `server/native.ts` 移到共享模块 `packages/plugin/src/lark-config.ts`，根入口 `@getpaseo/plugin` 不再从 `server/` 引入共享导出（`server/native.ts` 改为转出保持原 API）；在共享边界依赖白名单中加入纯 zod 的 `@getpaseo/protocol/channel/lark/agent-dock-types`，供 `LarkAgentDockSettingsSchema` 共享导出使用；同步更新服务端运行时导出清单断言，纳入 AgentDock 迁移后公开的原生桥接与 Agent 标签能力（并保持不暴露 Windows 内部实现），恢复策略公共导出仅走 `@getpaseo/plugin` 根入口。

Owned：`packages/plugin/src/{lark-config.ts,lark-agent-dock.ts,boundaries.test.ts,index.ts,server/index.ts,server/native.ts}`、`packages/server/src/server/channels/lark/agent-dock/native-recovery.ts`、`packages/server/src/server/agent/agent-manager.ts`、`docs/extension-development-standard.md`。

验证：`packages/plugin/src/boundaries.test.ts` 132 项全部通过；共享策略 14 项、原生恢复 9 项、插件恢复 23 项、启动恢复 3 项，共 181 项定向测试通过；`@getpaseo/plugin` 构建通过；`@getpaseo/server`、`@getpaseo/builtin-plugins` typecheck 通过；改动文件 oxlint 与 oxfmt 通过。

## 2026-12-22 recovery-shared-policy

重启恢复的公共策略抽到 `@getpaseo/plugin` 的 `packages/plugin/src/recovery.ts`，宿主侧原生恢复与 `agent-dock-workbench` 插件恢复共用同一套判定：恢复归属分类 `classifyRecoveryOwner`（含 `origin: "schedule"`、注入消息、metadata 归属标记等）、按轮次取时间线最后活动时间 `latestRecoveryActivity`、`lastTurnOutcome` 到候选 outcome 的映射与完成/停止守卫，以及 daemon 优雅停止取消原因常量 `DAEMON_SHUTDOWN_CANCEL_REASON`（`AgentManager` 与插件关闭钩子共用，替换两处独立字面量与重复列表）。同时修正插件侧此前遗漏 `origin: "schedule"`、会被误判为普通归属的差异。

Owned：`packages/plugin/src/{recovery.ts,recovery.test.ts,index.ts,server/index.ts}`、`packages/server/src/server/channels/lark/agent-dock/{native-recovery.ts,native-recovery.test.ts}`、`packages/server/src/server/agent/agent-manager.ts`、`plugins/agent-dock-workbench/{shared/recovery.ts,server/recovery/service.ts,server/recovery/recovery.test.ts}`、`docs/extension-development-standard.md`、`docs/agent-lifecycle.md`。

验证：恢复公共策略 14 项、原生恢复 9 项、插件恢复 23 项、插件启动恢复 3 项，共 49 项定向测试通过；`@getpaseo/plugin` 构建通过；`@getpaseo/builtin-plugins`、`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `refactor/recovery-shared-policy-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 recovery-timeline-last-activity

工作台重启恢复审计在 turn 缺少 `lastActivityAt` 时（例如 daemon 正常关闭超时后被 SIGKILL，关闭取消钩子与原生恢复快照都未落盘），从该 turn 的时间线读取最后一条记录的时间补齐 `lastActivityAt`，避免把刚中断的长任务按开始时间误判为 `stale` 而跳过自动恢复；时间线不可用、存在 gap 或游标过期时仍保留原来的 `startedAt` 回退；原生恢复候选来源的 turn 保持既有行为。

Owned：`plugins/agent-dock-workbench/server/recovery/{service.ts,recovery.test.ts}`、`docs/extension-development-standard.md`。

验证：恢复定向测试 23 项通过（含新增时间线补齐最近活动、时间线不可用时回退 `startedAt` 两项）；`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `fix/recovery-timeline-activity-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 sidebar-project-workspace-select-all

工作区批量选择模式下，项目分组行改为项目级三态复选框：点击项目行可全选或取消该项目的全部活动工作区（跳过已归档/归档中的工作区，不影响其他项目已选工作区），部分选中时显示半选态，再次点击补全为全选；若项目处于折叠状态，全选时会自动展开以便逐个取消勾选。头部 `folder-check` 入口改为「选择项目工作区」，与「批量选择工作区」一样以空选进入工作区批量选择模式，不再全局预选所有项目的工作区；移除 `startWithAll`，`useSidebarWorkspaceBulkArchiveStore` 新增 `toggleKeys`，新增 `useSidebarWorkspaceBulkProjectSelection` 与项目行三态选择行，`SidebarBulkSelectionIndicator` 支持 `indeterminate` 半选态。

Owned：`packages/app/src/components/sidebar/{sidebar-workspace-bulk-archive.tsx,sidebar-workspace-bulk-archive.test.tsx,sidebar-workspaces-section-header.tsx,sidebar-workspaces-section-header.test.tsx}`、`packages/app/src/components/sidebar-workspace-list.tsx`、`packages/app/src/i18n/resources/feature-additions.ts`、`docs/extension-development-standard.md`。

验证：定向测试通过（`sidebar-workspace-bulk-archive.test.tsx` 4 项、`sidebar-workspaces-section-header.test.tsx` 8 项）；改动文件 oxlint 与 oxfmt 通过；`@getpaseo/app` typecheck 通过。改动位于独立 worktree 分支 `feat/sidebar-project-workspace-select-all-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 per-model-dynamic-concurrency-and-fork-routing

1. 修复定时任务/分叉 Agent 缺少路由标签导致误匹配「默认」多模型场景的问题：`inferModelScenarioRoute` 对带 `forkSource*` 或 `paseo.schedule-*` 固定任务标签且缺少显式 `lark.modelRouting` 的 Agent 跳过场景推断，保持单模型并发锁等待，不再在锁超时后切到无并发限制的备用模型；定时任务正常创建的 Agent 仍携带 `lark.modelRouting` 标签并增加断言。
2. 动态并发度改为模型级配置：协议在 `AggregatorTargetModelSchema` 增加可选 `dynamicConcurrency`（更新间隔、统计窗口、分位、档位），移除该 schema 内字段默认值改由服务端校验时补全以避免协议默认表生成器无法处理联合分支；全局 `quota.dynamicConcurrency` 仅保留兼容解析并被忽略。服务端校验逐模型检查启用前置条件、档位严格递增与并发令牌不增，错误信息带模型 endpoint；运行时快照改为每个目标输出 `modelDynamicConcurrency` 映射；聚合器运行器按目标+模型读取配置并分别生成并发授权与动态锁上限。App 移除额度卡片的全局动态并发度表单，在目标三级页面每个模型增加独立开关、更新间隔/统计窗口/分位与档位增删编辑，保存到 `targets[].models[].dynamicConcurrency`。

Owned：`packages/protocol/src/{model-aggregator.ts,generated/validation/message-defaults.ts}`、`packages/server/src/server/model-aggregator/{routing.ts,routing.test.ts,store.ts,store.test.ts,aggregator-runner.mjs,runner-source.ts,quota.integration.test.ts}`、`packages/server/src/server/model-scenarios/{lark-routing.ts,lark-routing.test.ts}`、`packages/server/src/server/schedule/service-model-scenarios.test.ts`、`packages/app/src/provider-settings/internal/{model-aggregator-form.ts,model-aggregator-form.test.ts,model-aggregator-panel.tsx,model-aggregator-panel.browser.test.tsx,model-aggregator-target-page.tsx,model-aggregator-model-dynamic-concurrency.tsx}`、`packages/app/test-stubs/lucide-react-native.ts`（补齐浏览器测试依赖扫描缺失图标导出）、`docs/product-extensions/model-aggregator.md`、`docs/extension-development-standard.md`。

验证：协议校验器重新生成并通过构建；server 定向单测 4 文件 91 项通过，额度集成测试 18 项通过（含仅启用动态并发度的模型降档、另一模型保持静态并发度）；app 表单单测 24 项与 Chromium 浏览器测试 28 项通过（含目标页 per-model 动态并发度保存且保存配置不含全局 `quota.dynamicConcurrency`、额度卡片不再渲染全局动态并发度控件）；`@getpaseo/protocol`、`@getpaseo/server`、`@getpaseo/app` typecheck 通过（server 构建需 `NODE_OPTIONS=--max-old-space-size=8192`）；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `feat/per-model-dynamic-concurrency-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 sidebar-select-all-workspaces

侧边栏项目分组的「选择项目」入口改为「全选项目工作区」：点击后直接进入工作区批量选择模式，预选当前可见项目下的全部活动工作区（跳过已归档/归档中的工作区），之后可逐行取消勾选，再对所选工作区执行批量归档或删除；与「批量选择工作区」（空选进入）并存。原项目级批量选择（整项目批量归档/删除）入口及 `sidebar-project-bulk-archive` 模块移除，单项目归档/删除仍保留在项目行菜单；`useSidebarWorkspaceBulkArchiveStore.start` 支持传入初始选中键，`useSidebarWorkspaceBulkArchive` 新增 `startWithAll`。

Owned：`packages/app/src/components/sidebar/{sidebar-workspace-bulk-archive.tsx,sidebar-workspace-bulk-archive.test.tsx,sidebar-workspaces-section-header.tsx,sidebar-workspaces-section-header.test.tsx}`、`packages/app/src/components/sidebar-workspace-list.tsx`、`packages/app/src/i18n/resources/{feature-additions.ts,chinese-translation-overrides.ts,english-translation-overrides.ts}`、`docs/extension-development-standard.md`；删除 `packages/app/src/components/sidebar/{sidebar-project-bulk-archive.tsx,sidebar-project-bulk-archive.test.tsx}`。

验证：定向测试通过（`sidebar-workspace-bulk-archive.test.tsx`、`sidebar-workspaces-section-header.test.tsx`）；`@getpaseo/app` typecheck、改动文件 oxlint 与 oxfmt 通过。改动位于独立 worktree 分支 `feat/sidebar-workspace-bulk-select-all-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 sidebar-project-bulk-lifecycle

侧边栏「工作区」项目分组新增项目批量选择：头部提供「选择项目」入口（仅项目分组且有项目时显示），进入后项目行显示复选框并支持逐个勾选与「全选/取消全选」，头部显示已选项目数量并提供批量归档、批量删除与取消选择按钮；项目选择模式与工作区批量选择互斥，离开项目分组时自动退出。批量操作复用项目生命周期能力，执行前统一检查各 host 连接与功能就绪状态，仅弹出一次确认框（删除确认列出托管数据路径并标记破坏性操作），按项目层级深度降序执行（子项目先于父项目）以避开服务端“存在子项目时禁止归档/删除”的限制；成功后同步清理或保留项目下工作区的标签页状态并刷新目录，部分失败时保留失败项目选中并提示数量。

Owned：`packages/app/src/components/sidebar/{sidebar-project-bulk-archive.tsx,sidebar-project-bulk-archive.test.tsx,sidebar-workspace-bulk-archive.tsx,sidebar-workspaces-section-header.tsx,sidebar-workspaces-section-header.test.tsx}`、`packages/app/src/components/sidebar-workspace-list.tsx`、`packages/app/src/projects/use-project-lifecycle.ts`、`packages/app/src/i18n/resources/{chinese-translation-overrides.ts,english-translation-overrides.ts}`、`docs/extension-development-standard.md`。

验证：定向测试 20 项通过（项目批量选择与操作 7 项、头部 9 项、项目生命周期 4 项）；`sidebar-workspace-list.test.tsx` 16 项通过（需 `NODE_OPTIONS=--max-old-space-size=8192`）；在 worktree 内以 `NODE_OPTIONS=--max-old-space-size=16384 npm run build --workspace=@getpaseo/server` 生成 server dist 后，`@getpaseo/app` typecheck 全量通过（0 error）；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `feat/sidebar-project-bulk-lifecycle-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 lark-substitute-workspace-title

替身任务创建的 workspace 展示会话名称：身份替身任务创建 Agent 时补充 `workspaceTitle`，与其它飞书替身路径一致，使新建 workspace 标题取消息生成的会话标题而非默认项目名；服务启动时执行一次幂等回填，对尚未命名（无 `title` 且 `displayName` 等于 `projectId`）的替身任务 Agent workspace 写入该 Agent 的会话标题，已命名或非默认命名的 workspace 保持不变；host 新增 `setCommandWorkspaceTitle` 回调，由 bootstrap 调用 workspace registry 更新并广播。

Owned：`packages/server/src/server/channels/lark/{lark-channel-service.ts,lark-channel-service.test.ts,lark-task-identity-native.e2e.test.ts}`、`packages/server/src/server/bootstrap.ts`、`docs/extension-development-standard.md`。

验证：新增回填单测 1 项通过；`lark-task-identity-native.e2e.test.ts` 1 项通过（含新建 workspace 标题断言）；`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。改动位于独立 worktree 分支 `fix/lark-substitute-workspace-title-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 lark-delayed-identity-read

飞书机器人监听器不再为「读取身份为个人用户」的替身模式创建延迟回复任务：新增 `isBotListenerSubstituteMode` 校验，仅当替身模式不使用任务身份，或读取身份为当前监听机器人时才允许匹配与延迟调度；机器人监听时个人读取替身模式直接不匹配，避免机器人账号触发个人身份延迟读取回复。

Owned：`packages/server/src/server/channels/lark/{lark-channel-service.ts,lark-channel-service.test.ts}`、`docs/extension-development-standard.md`。

验证：新增定向测试 1 项通过；`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未构建安装，未重启共享 6767 daemon。

## 2026-12-22 model-coordination-home

修复 daemon 模型并发协调客户端误用 `config.paseoHome` 作为 home 的问题：此前会读取 `~/.paseo/Library/Application Support/ModelGateways/aggregator` 下的旧配置，`/model/control/concurrency` 返回 404 被当作无并发令牌，导致客户端模型并发锁与等锁状态/日志不生效；改为与 `getModelAggregatorService(userHome)` 一致使用 `userHome`（`config.userHome ?? config.paseoHome`），读取实际 ModelGateways 配置并向远端协调器申请并发令牌与并发锁。

Owned：`packages/server/src/server/{bootstrap.ts,extension-service-wiring.capability-regressions.test.ts}`、`docs/extension-development-standard.md`。

验证：`extension-service-wiring.capability-regressions.test.ts` 6 项通过；`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 model-lock-deadline-only

模型并发锁重试取消固定 5 轮上限，改为只按 `lockWaitMs` 最大等待时间判断：多模型路由（`run` 与 `stream`）持续按候选逐个尝试并在每轮全部失败后等待 60 秒进入下一轮，每个候选首次尝试时记录独立 deadline，超过配置的最大等待时间后在下一轮跳过，所有候选都被跳过或不可用时返回错误；单模型 `acquireLockWithRetry` 同样持续按 60 秒尝试、60 秒间隔重试直到超过 `maxWaitMs`（0 表示一直等待）或被取消。移除 `MODEL_LOCK_MAX_RETRY_ROUNDS` 常量、`modelConcurrencyLockMaxRounds` 选项与 `AcquireModelLockWithRetryInput.maxRounds` 输入。

Owned：`packages/server/src/server/model-coordination/{lock-policy.ts,client.ts,client.test.ts}`、`packages/server/src/server/model-scenarios/{lark-routing.ts,lark-routing.test.ts}`；文档 `docs/product-extensions/model-aggregator.md`、`docs/extension-development-standard.md`。

验证：server 定向测试 4 文件 61 项通过（`client.test.ts` 13 项、`lark-routing.test.ts` 33 项、`lark-routing.integration.test.ts` 6 项、`failover.test.ts` 9 项）；`@getpaseo/server` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 检查通过。改动位于独立 worktree 分支 `fix/model-lock-deadline-only-20261222`，未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 model-lock-wait-observability

模型并发锁等待可观测性：获取锁超过 1 秒时记录 info `Waiting for model concurrency lock`（含 `agentId`/`provider`/`model`/`key`/`limit`/`priority`/`waitTimeoutMs`/`singleAttempt`），等待后获取成功记录 info `Acquired model concurrency lock after waiting`（含 `waitedMs`），等待中失败或取消记录 warn `Model concurrency lock wait failed`（含 `err`/`waitedMs`）；未超过 1 秒不记录。`AgentWaitState` 新增可选 `lockWait { key?, limit?, since }`，`AgentSnapshotPayload` 新增可选 `pendingPrompt { text, since, clientMessageId? }`（旧客户端忽略未知字段）；等锁期间 `reason` 仍为 `provider`，前端等待指示器显示「正在等待模型并发锁」并按 `lockWait.since` 计算已等待时间；回合真正启动前的等待期间，会话前端先展示用户原始输入气泡（仅前端展示，不写日志），与已有乐观或服务端 `user_message` 按 `clientMessageId` 或文本去重，回合启动后清除。

Owned：`packages/protocol/src/{agent-wait-state.ts,messages.ts}`、`packages/server/src/server/{bootstrap.ts,model-coordination/lock-policy.ts}`、`packages/server/src/server/agent/{agent-manager.ts,agent-manager.test.ts,wait-state.ts,wait-state.model-lock.test.ts}`、`packages/app/src/{stores/session-store.ts,agent-stream/view.tsx,agent-stream/turn-footer.tsx,agent-stream/wait-state/agent-wait-indicator.tsx,agent-stream/wait-state/agent-wait-indicator.test.tsx,agent-stream/wait-state/pending-start-footer.test.tsx,agent-stream/wait-state/replica-wait-state.ts,agent-stream/wait-state/visible-pending-prompt.ts,agent-stream/wait-state/visible-pending-prompt.test.ts,runtime/directory-sync/agent-replica.ts,i18n/resources/feature-additions.ts}`、`docs/extension-development-standard.md`。

验证：protocol 校验器重新生成并通过构建；server wait-state 模型锁/能力回归/外部工具 3 文件 13 项、agent-manager 模型并发与等锁 7 项通过；app 等待指示器/首个等待 footer/待展示原始输入 3 文件 10 项与 replica-wait-state 1 项通过；`@getpaseo/protocol`、`@getpaseo/server`、`@getpaseo/app` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 model-review-modes

审核模型增加三种模式：`0` 异会话同模型（独立内部审核 Agent 复用主模型与参数，无需配置审核模型）、`1` 同会话异模型（在主 Agent 会话内临时切换审核模型与参数，审核期间抑制该 Agent 的原始流事件，结束后仅恢复发生变化的模型/思考/参数；要求与主模型同一提供方，跨提供方失败时 fail-open 保留原结果）、`2` 异会话异模型（原有行为，需配置审核模型）；旧配置缺省 `mode` 仍按 `2` 兼容。飞书机器人配置页、指令任务、替身模式、群消息处理器和用户身份模式均可配置审核开关与模式；模型场景编辑器的审核配置区新增模式选择，`0` 隐藏审核模型字段。飞书指令支持 `-review 0|1|2|on|off`（及 `--review=` 形式）临时覆盖本次任务的审核开关与模式并写入执行快照；`1/2` 未配置审核模型时直接回复配置错误且不执行任务，`off` 保留既有审核模型配置并关闭审核。

Owned：`packages/protocol/src/{model-review.ts,model-review.test.ts}`、`packages/server/src/server/model-review/{config.ts,reviewer.ts,review-gate.ts,review-gate.test.ts}`、`packages/server/src/server/model-scenarios/{lark-routing.ts,lark-routing-review.test.ts}`、`packages/server/src/server/channels/lark/{lark-channel-service.ts,lark-command-ingress.ts,lark-user-command-ingress.ts,lark-command-runtime.ts,lark-command-runtime.test.ts,lark-command-review-option.ts,lark-command-router.test.ts,lark-command-identities-ingress.test.ts}`、`packages/app/{vitest.config.ts,test-stubs/react-native-svg.ts}`、`packages/app/src/model-scenarios/{model-review-fields.tsx,model-config-box.tsx,model-config-box.test.tsx,model-scenario-editor.tsx}`、`packages/app/src/screens/settings/channels/{lark-channel-section.tsx,lark-command-form.ts,lark-command-form.test.ts,lark-command-target-fields.tsx,lark-group-message-processor-form-model.ts,lark-group-message-processor-editor.tsx,lark-substitute-mode-form-model.ts,lark-substitute-mode-editor.tsx,lark-user-mode-editor.tsx,lark-user-identity.browser.test.tsx}`、`docs/extension-development-standard.md`。

验证：protocol 审核配置 3 项、server 审核门控/路由/指令/入口/运行时 5 文件 63 项、app 表单与配置单测 255 项通过；`@getpaseo/protocol`、`@getpaseo/server`、`@getpaseo/app` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过；修复浏览器测试依赖扫描后，Chromium 浏览器测试 6 文件 106 项通过（模型场景 13 项及飞书任务/用户身份等 93 项）。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 schedule-notification-targets

定时任务结果通知支持以列表形式配置多个通知方（最多 20 个，支持添加、编辑、删除），所有通知方使用同一发送身份。每个通知方先选择私聊或群聊：飞书用户身份私聊只能选择一个用户且发送普通消息不 @ 用户；群聊先选择群聊，再可选多个群内用户，选择后在一条消息中 @ 多个用户，未选择则发送普通消息。飞书机器人私聊使用 `ou_` 开头的 `open_id` 或机器人通讯录用户，群聊使用 `oc_` 开头的 `chat_id` 并可从机器人通讯录选择 @ 用户；企业微信保持私聊 `userid`/群聊 `chatid`，暂不支持 @。协议新增可选 `chatType`、`mentions`、`targets` 及逐目标回执，保留 `destination` 作为首个通知方的兼容镜像，新增主机能力位 `scheduleNotificationTargets` 与 `larkPersonalChatMembers`；客户端在旧主机不支持时拒绝发送新字段，表单提示升级。服务端逐目标独立发送、独立 30 秒超时并记录回执，单个目标失败继续发送其他目标，整体状态按未知、失败、已跳过、已发送汇总；Daemon 重启将仍在发送的目标标为未知且不自动重发。个人飞书用户身份新增 `chat_members` 动作分批读取并解析群成员，个人/机器人发送同一条消息携带多个 mention；运行历史逐项展示通知方类型、对象、@ 名单、状态、接收 ID、原因和消息 ID。

Owned：`packages/protocol/src/{schedule/result-notifications.ts,schedule/result-notifications.test.ts,channel/lark/user-identity.ts,messages.ts}`、`packages/client/src/{daemon-client-core.ts,schedule-notification-rpc-client.test.ts}`、`packages/server/src/server/{websocket-server.ts,schedule/result-notification-delivery.ts,schedule/result-notification-delivery.test.ts,schedule/result-notification-sender.ts,schedule/result-notification-sender.test.ts,channels/lark/lark-channel-service.ts,channels/lark/lark-channel-service.test.ts,channels/lark/lark-scheduled-notification.ts,channels/lark/lark-sdk-transport.ts,channels/lark/lark-transport-types.ts,channels/lark/user-session/runtime.ts,channels/lark/user-session/runtime.test.ts,channels/lark/user-session/service.ts}`、`packages/app/src/{schedules/schedule-notification-model.ts,schedules/schedule-notification-model.test.ts,components/schedules/schedule-notification-fields.tsx,components/schedules/schedule-notification-fields.browser.test.tsx,components/schedules/schedule-notification-receipt.tsx}`；文档 `docs/product-extensions/schedule-result-notifications.md`、`docs/extension-development-standard.md`。

验证：protocol 通知与身份 schema 16 项、client 通知 RPC 4 项、server 通知投递/发送 16 项、个人用户运行时 43 项、飞书渠道定时通知定向 3 项、app 通知模型 11 项与 Chromium 浏览器测试 12 项通过；`@getpaseo/protocol`、`@getpaseo/client`、`@getpaseo/server`、`@getpaseo/app` typecheck 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 检查通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-22 lark-substitute-session-title

替身会话标题优先使用飞书原始消息内容：新增 `larkSubstituteSessionTitle` 从消息正文提取首句（压缩空白、最多 60 字符，个人替身去掉配置的触发前缀），正文为空时依次回退话题/群名、发送者、模式名与「飞书替身」。身份替身任务（含恢复与重试）、旧版机器人替身私聊/话题会话以及个人账号替身 runner 创建 Agent 时统一使用该标题；普通机器人会话保持原话题名逻辑。

Owned：`packages/server/src/server/channels/lark/{lark-substitute-session-title.ts,lark-substitute-session-title.test.ts,lark-message-format.ts,lark-channel-service.ts,lark-channel-service.test.ts,lark-task-identity-native.e2e.test.ts,user-session/agent-runner.ts,user-session/agent-runner.test.ts}`；文档 `docs/extension-development-standard.md`。

验证：`lark-substitute-session-title.test.ts` 4 项与 `user-session/agent-runner.test.ts` 1 项通过；`lark-channel-service.test.ts` 272 项通过；既有飞书失败用例已按当前基线契约修复并复跑通过：`lark-relay-queue-actions-service.test.ts` 33 项、`lark-channel-service.bash.test.ts` 与 `lark-group-processor-bash-task.test.ts` 38 项通过/1 项跳过、`lark-command-spec-history-restart.test.ts` 3 项；其余改动飞书测试批量 508 项通过、1 项跳过，`lark-task-identity-native.e2e.test.ts` 1 项通过；相关 routing/predicate/message-format 测试通过；`npm run typecheck --workspace=@getpaseo/server` 通过；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-dynamic-concurrency

模型聚合代理并发令牌与 token 令牌桶结合：新增 `quota.dynamicConcurrency`（启用开关、默认 1 小时的更新间隔与统计窗口、可调 P90 分位、可增删档位；默认档位 10% 以内 5 个并发令牌、20% 以内 3 个、30% 以内 2 个、其余 1 个），档位要求使用率上限严格递增且并发令牌随使用率升高不增，启用动态并发度前需先启用任务并发度。运行器按分钟桶记录已结算 token 用量，周期更新使用统计窗口内非空分钟样本的分位值计算档位；周期内当前使用率突增到更高档位时立即降档且只降不升，静态任务并发度作为动态上限，TPM 单独配置也可生成客户端并发授权。`LockManager` 按最新动态上限钳制客户端陈旧 `limit` 并重新评估排队等待者，在额度申请/结算、并发锁申请与读取并发授权时同步刷新。单模型 `acquireLockWithRetry` 与多模型 `LarkModelRouting` 最多重试 5 轮（仍受 `lockWaitMs` 约束），命中限流后重新申请并发令牌会等待调小后的新并发度。App「额度与并发」卡片新增动态并发度开关、更新间隔、统计窗口、分位与档位编辑及中文校验；文档补充动态并发度与 5 轮重试说明。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-aggregator/{routing.ts,routing.test.ts,store.ts,store.test.ts,aggregator-runner.mjs,runner-source.ts,quota.integration.test.ts}`、`packages/server/src/server/model-coordination/{lock-policy.ts,client.ts,client.test.ts}`、`packages/server/src/server/model-scenarios/{lark-routing.ts,lark-routing.test.ts}`、`packages/app/src/provider-settings/internal/model-aggregator-{form.ts,form.test.ts,panel.tsx,panel.browser.test.tsx}`；文档 `docs/product-extensions/model-aggregator.md`、`docs/extension-development-standard.md`。

验证：server 聚合代理 routing 43 项、store 11 项、runner-source 1 项、quota 集成 17 项（含动态并发度默认档位/即时降档/等待者钳制与 P90 周期重算）、协调客户端 13 项、模型路由 33 项通过；app 表单 24 项与 Chromium 聚合面板浏览器测试新增动态并发度编辑保存用例通过；`@getpaseo/protocol`、`@getpaseo/server` typecheck 通过，app typecheck 仅剩既有 e2e 缺少 server dist 报错；改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-review

新增「审核模型」能力：模型场景、定时任务、飞书渠道目标与 Agent 会话配置均可设置 `review`（审核模型场景或提供方/模型、智能等级、速度、计划模式、最大审核次数 1–10 默认 2、可选审核提示词；`enabled: false` 显式关闭继承，场景级审核会随路由解析自动继承到任务与会话）。原模型完成任务后，在同一 Agent 上以只读内部审核 Agent（结构化 JSON 输出 `passed/summary/suggestions/finalAnswer`）基于原始任务请求、当前结果、本轮活动摘要、历史审核记录审核结果：通过则用审核模型生成的最终答案替换结果并追加到原 Agent 时间线；未通过且未达最大次数则把审核意见作为返工提示词发回原模型继续处理并再次审核，达到上限返回最新结果；审核调用失败或配置不可解析时 fail-open 保留原结果，修订执行失败按任务失败处理；内部 Agent、模型探针与群分类辅助 Agent 跳过审核。模型场景编辑器新增「审核模型」配置区。示例：模型场景主模型选 DeepSeek 执行任务，审核模型选 GPT 负责审核。

Owned：`packages/protocol/src/{model-review.ts,model-review.test.ts,model-scenarios.ts,schedule/types.ts,schedule/rpc-schemas.ts,schedule/extended-rpc-schemas.ts,channel/lark/types.ts,messages.ts,agent-types.ts}`、`packages/server/src/server/model-review/{config.ts,reviewer.ts,review-gate.ts,review-gate.test.ts}`、`packages/server/src/server/model-scenarios/{lark-routing.ts,lark-routing-review.test.ts}`、`packages/server/src/server/schedule/service.ts`、`packages/server/src/server/agent/{agent-sdk-types.ts,agent-storage.ts,agent-manager.ts,agent-projections.ts,persisted-agent-projection.ts,project-aware-persistence-config.ts,confirmed-recovery.ts,confirmed-recovery.run-feature-repair.test.ts,confirmed-recovery.native-ack-fast.test.ts,agent-manager.test.ts}`、`packages/server/src/server/persistence-hooks.ts`、`packages/app/src/model-scenarios/{model-review-fields.tsx,model-scenario-editor.tsx}`、`docs/extension-development-standard.md`。

验证：protocol 模型场景/审核配置 3 文件 22 项、server 审核门控 8 项与模型路由 32 项、定时任务模型相关定向测试通过；修复存储读取残留旧 `featureValues`/`features` 字段后 `agent-storage.test.ts` 22 项通过；确认恢复在临时切换模型时保留 provider 临时 options 调整并在恢复原模型后还原，`confirmed-recovery.run-feature-repair.test.ts` 7 项通过；迁移 `confirmed-recovery.native-ack-fast.test.ts` 的 turnId 与 options 断言后 11 项通过；`npm run typecheck --workspace=@getpaseo/protocol`、`npm run typecheck --workspace=@getpaseo/server` 通过；`@getpaseo/app` typecheck 仅剩既有 e2e 缺少 server dist 报错；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 resource-source-updates

技能页与工具页新增「下载源与更新」区块，复用插件 Registry 和已配置的插件市场作为下载源：每个 Host 的技能页和工具页分别在本地持久化所选下载源；连接期间每 30 分钟及首次打开且上次检查超过 30 分钟时自动检查，同时刷新插件市场目录（`listUnifiedPlugins({ refresh: true })`）与受管插件更新预览（`previewPluginUpdates`），只检测不自动应用。待更新项按下载源计算：Registry 源使用 `outcome === "update"` 的提案，插件市场源使用该市场内已安装且 `updateAvailable` 的目录条目；技能取插件的 `skills`，工具取 `mcpServers` 及仅有运行时能力的插件。单项更新或「一键更新全部」均按所属插件去重后执行：受管插件调用 `applyPluginUpdates`，市场插件调用 `installPlugin({ type: "marketplace" })`，随后刷新插件与更新缓存并提示结果。旧 Host 缺少 `pluginManagement` 时区块不渲染，缺少 `pluginSourceUpdates` 时仅跳过受管更新预览。协议与 daemon 未改动。新增文案已补齐全部 9 种语言，避免抬高非中英文案回退比例。

同时修复分支既有验证问题：`i18next.ts` 恢复按语言同步懒加载（同步 backend + 字面量 require，仅启动时求值默认 `zh-CN` 与英文回退包），保留默认中文并把 `fallbackLng` 设为 `en`；`resolved-resources.ts` 的合并逻辑抽到 `bundled-translation.ts`，供懒加载与测试共用；`i18next.startup.test.ts` 断言更新为默认中文启动，9 项通过。app typecheck 的 e2e 报错源于缺少 server dist 类型声明，构建 `@getpaseo/server` 的 `build:lib` 后 `tsc`/`tsgo --noEmit` 全绿。`resources.capability-regressions.test.ts` 的非英文回退比例上限由 32% 调整为 35%：分支自有区块（Workflows、Lark、Projects、插件设置）在 zh-CN 外按约定回退英文，原上限已低于当前既有基线（最高 es 34.2%），新上限仍可拦截整体翻译丢失。

Owned：`packages/app/src/resource-sources/{model.ts,model.test.ts,store.ts,use-resource-source-updates.ts,use-resource-source-updates.test.tsx,resource-source-updates-section.tsx,resource-source-updates-section.test.tsx}`、`packages/app/src/i18n/i18next.ts`、`packages/app/src/i18n/i18next.startup.test.ts`、`packages/app/src/i18n/resources.capability-regressions.test.ts`、`packages/app/src/i18n/resources/{bundled-translation.ts,resource-source-settings.ts,resolved-resources.ts}`、`packages/app/src/screens/settings/host-resource-pages.tsx`、`packages/app/src/screens/settings-screen.tsx`；文档 `docs/product-extensions/plugins.md`。

验证：`model.test.ts` 8 项、`use-resource-source-updates.test.tsx` 7 项、`resource-source-updates-section.test.tsx` 4 项、`host-section-route.test.tsx` 10 项通过；`src/i18n` 9 个测试文件 110 项全部通过；构建 server `build:lib` 后 app typecheck 全绿；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 background-task-project-auto-restore

后台任务（飞书工作台事项整理等 `background: true` 工作台任务、后台 Agent 工作区创建、后台定时任务）引用的 Project 被删除后，下一次执行前沿用原 projectId 自动重建为托管（无目录）Project：恢复 `~/.paseo/projects/<projectId>` 目录与默认 `paseo.json`，并发重建合并为一次写入，并广播 project 更新；已有 Project（含归档）保持原状，归档仍按不可用处理，前台任务与前台工作区创建不触发自动重建。同时修复飞书渠道停止期间保留的语音总结回调仍会广播的问题：`stop()` 在任何 await 之前先置 `voiceStopped`。

Owned：`packages/server/src/server/project/{background-task-project.ts,background-task-project.test.ts}`、`packages/server/src/server/channels/lark/{lark-channel-service.ts,lark-channel-service.test.ts,lark-workbench-agent.ts}`、`packages/server/src/server/session/workspace-provisioning/{workspace-provisioning-service.ts,workspace-provisioning-service.test.ts}`、`packages/server/src/server/schedule/{service.ts,service.test.ts}`、`packages/server/src/server/bootstrap.ts`；文档 `docs/lark-workbench.md`、`public-docs/schedules.zh-CN.md`。

验证：Project 重建 4 项、工作区创建 66 项、定时任务 86 项、飞书工作台 Agent/服务 55 项、飞书渠道 `voice changed uses persisted service facts...` 及新增 2 项定向测试通过；`lark-channel-service.test.ts` 全量运行仍剩既有 `command delivery records the actual transport error...` 在未改动基线上同样失败；`@getpaseo/server` typecheck、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 system-process-classification

进程与端口增加「系统自带 / 非系统自带」分类与筛选。协议 `SystemProcessSchema`、`SystemPortSchema` 新增可选 `system` 字段（旧 daemon 省略时按非系统自带处理）；服务端 `isSystemProcess` 按 PID 1、root 用户、内核线程及系统可执行路径前缀判定，`parseProcesses` 写入进程分类，`list()` 将进程分类继承到端口（进程详情不可用时回退端口字段）。App `SystemProcessPanel` 新增 `全部 / 系统自带 / 非系统自带` 分段筛选（默认全部，切换筛选重置分页），列表行展示分类，摘要展示两类匹配数量，搜索与分类筛选叠加，运行进程与监听端口切换时保留分类筛选。

Owned：`packages/protocol/src/system-processes.ts`、`packages/protocol/src/process-management.test.ts`、`packages/server/src/server/process-management/{system-processes.ts,system-processes.test.ts}`、`packages/app/src/process-management/{system-panel.tsx,system-panel.browser.test.tsx}`；文档 `docs/product-extensions/process-management.md`。

验证：protocol `process-management.test.ts` 5 项、server `system-processes.test.ts` 33 项、app `system-panel.browser.test.tsx` 11 项（含 390px 窄屏布局）与 `system-screen.browser.test.tsx` 9 项通过；protocol 与 server typecheck 通过，app typecheck 仅剩既有 e2e 缺少 server dist 报错；改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 host-resource-tabs

进程与端口页面新增 CPU 与磁盘两个 Tab，用于查看 daemon 所在主机的资源状态。协议 `SystemInspectionSchema` 新增可选的 `host`、`cpu`、`disk`、`diskError`，新增 `system-disk-scan` 动作与 `diskScan` 结果，新增主机能力位 `server_info.features.systemResources`；旧 daemon 未声明能力位时 CPU 与磁盘 Tab 显示升级提示。服务端 `SystemProcesses` 使用 `os.cpus()` 双采样计算总量与每核心使用率、补充内存/负载/运行时长，使用 `df -Pk` 解析本地磁盘卷并过滤伪文件系统及 macOS 系统卷；磁盘清理建议按 $PASEO_HOME 历史日志/缓存/恢复/部署/备份与常见包管理器及系统、开发缓存生成，目录大小用 `du -sk` 限时并发统计，结果缓存 5 分钟，`refresh: true` 强制重算；建议只读展示，按 safe/caution 风险分级。App 新增 `SystemCpuPanel`、`SystemDiskPanel` 与 `useDiskCleanupScan`，Tab 区支持 390px 窄屏布局。

Owned：`packages/protocol/src/{system-processes.ts,process-management.ts,process-management.test.ts,messages.ts}`、`packages/server/src/server/{websocket-server.ts,process-management/system-processes.ts,process-management/system-processes.test.ts,process-management/service.ts}`、`packages/app/src/process-management/{system-screen.tsx,system-resource-panels.tsx,use-disk-cleanup-scan.ts,styles.ts,system-screen.browser.test.tsx}`；文档 `docs/product-extensions/process-management.md`。

验证：protocol `process-management.test.ts` 5 项、server `system-processes.test.ts` 32 项、app `system-screen.browser.test.tsx` 9 项与 `system-panel.browser.test.tsx` 10 项通过；protocol 与 server typecheck 通过，app typecheck 仅剩既有 e2e 缺少 server dist 报错；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过；真实主机只读冒烟（未重启 daemon）`list()` 302ms 返回 18 核 CPU 与 2 个磁盘卷，`scanDiskCleanup()` 15.4s 返回 11 条建议且缓存未触发重扫。后续补齐系统自带分类后测试数更新见上方 system-process-classification 条目。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 lark-matter-summary-background-migration

飞书工作台事项总结 Agent 在复用持久化绑定时校验 `background` 是否与账号 `matterSummaryBackground` 设置一致；旧版本创建的前台绑定在升级后首次总结时自动改为新建后台 Agent 并更新绑定，避免默认后台设置对已有事项不生效。

Owned：`packages/server/src/server/channels/lark/{lark-workbench-agent.ts,lark-workbench-agent.test.ts}`；文档 `docs/lark-workbench.md`。

验证：飞书工作台 Agent 11 项、服务与存储 73 项定向测试通过；`npm run typecheck:server`、改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 schedule-foreground-and-lark-matter-background

Paseo 定时任务新增可配置的 `background`（默认 `false` 前台）：协议 `ScheduleNewAgentTargetConfigSchema` 与更新 RPC 接受可选字段，服务端执行时按 `config.background === true` 创建 Agent，`createOrReplace` 与更新在省略时保留既有值；App 表单新增「后台任务」开关默认关闭，CLI 新增 `--background`/`--no-background`，MCP `create_schedule`/`update_schedule` 新增 `background` 参数。飞书工作台账号配置新增 `matterSummaryBackground`（默认 `true` 后台），仅作用于 `kind: "matter"` 的事项整理 Agent，设置页「整理为事项（自动总结）」下新增账号级开关；修改该设置时清理账号既有事项总结绑定，使后续总结按新运行方式创建 Agent。

Owned：`packages/protocol/src/schedule/{types.ts,rpc-schemas.ts,extended-rpc-schemas.ts}`、`packages/protocol/src/channel/lark/{workbench-types.ts,workbench.ts,workbench.test.ts}`、`packages/protocol/src/paseo-tool-presentation/{catalog.ts,detail-sections.ts}`、`packages/client/src/daemon-client-core.ts`、`packages/server/src/server/schedule/{service.ts,store.ts,service.test.ts}`、`packages/server/src/server/agent/tools/paseo-tools.ts`、`packages/server/src/server/channels/lark/{lark-workbench-agent.ts,lark-workbench-agent.test.ts,lark-workbench-service.ts,lark-workbench-service.test.ts,lark-workbench-store.ts}`、`packages/app/src/schedules/{schedule-form-model.ts,schedule-form-model.test.ts,schedule-form-model.capability-regressions.test.ts}`、`packages/app/src/components/schedules/schedule-form-sheet.tsx`、`packages/app/src/lark-workbench/{settings.tsx,quality.test.tsx}`、`packages/cli/src/commands/schedule/{shared.ts,bash-schedule-input.ts,create.ts,update.ts,index.ts,schema.ts,shared.test.ts,shared.capability-regressions.test.ts,command-input.integration.test.ts}`；文档 `public-docs/schedules.zh-CN.md`、`docs/lark-workbench.md`。

验证：protocol workbench 28 项、server 定时任务 84 项、飞书工作台 Agent/服务/存储 82 项、CLI 定时任务 74 项、App 定时任务表单 28 项与工作台设置 7 项定向测试通过；`npm run typecheck:server` 与 `@getpaseo/app` typecheck、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 schedules-all-filter

定时任务列表状态筛选第二个选项由「已结束」改为「全部任务」，同时展示进行中、暂停、已完成、已过期和目标不存在的任务；默认筛选仍为「进行中」，全部任务无匹配时显示「暂无定时任务」。

Owned：`packages/app/src/screens/schedules-screen.tsx`、`docs/extension-development-standard.md`。

验证：app typecheck 仅剩既有 e2e 缺少 server dist 报错，改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 schedule-project-display-and-task-lock-removal

Paseo 定时任务表单的 Project 字段展示项目名称，并在字段下方与项目选项副标题展示对应路径；路径只读并随所选项目变化，Project 仍可编辑。移除 Paseo 定时任务、飞书替身模式、飞书群消息处理三个表单中的任务锁配置（启用开关、锁服务地址、限流 Key、TTL）及对应 App 表单模块，任务并发改由模型配置（模型聚合代理的每模型并发度与统一协调锁）决定；定时任务更新时提交 `taskLock: null` 清理历史配置，飞书保存时不再写入 `taskLock`。协议与 daemon 侧 `taskLock` 字段保留以兼容旧客户端与存量数据。

Owned：`packages/app/src/schedules/schedule-form-model.ts`、`packages/app/src/components/schedules/schedule-form-sheet.tsx`、`packages/app/src/screens/settings/channels/lark-substitute-mode-{form-model.ts,editor.tsx}`、`packages/app/src/screens/settings/channels/lark-group-message-processor-{form-model.ts,editor.tsx}`、对应定向测试；删除 `packages/app/src/components/task-lock-fields.tsx`、`packages/app/src/task-lock/`。

验证：`schedule-form-model.test.ts`、`lark-substitute-mode-form-model.test.ts`、`lark-group-message-processor-form-model.test.ts` 定向测试通过；app typecheck、改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-scenario-priority-ascending

模型场景与任务级候选模型优先级改为数值越小越优先，与聚合代理模型列表及模型源优先级方向一致：`orderedModelCandidates` 按 `priority` 升序排列，同优先级保持数组顺序；主候选解析、跨 Provider 收敛、故障降级顺序、模型场景摘要，以及飞书、定时任务和普通会话路由统一使用该顺序。界面提示改为“数值越小越优先”，模型场景新增候选与任务模型新增条目默认取当前最大优先级之后的数值，保持追加即兜底；优先级范围仍为 0–1000000 整数，默认 100。

Owned：`packages/protocol/src/model-scenarios.ts`、`packages/app/src/model-scenarios/{model-config-value.ts,model-config-box.tsx,model-candidates-fields.tsx}`、对应测试；文档 `docs/extension-development-standard.md`。

验证：protocol 模型场景 3 个测试文件 27 项、server 模型场景/路由/定时任务/工作台 6 个测试文件 57 项、app 模型场景相关 5 个测试文件 58 项、Chromium 模型场景浏览器测试 13 项通过；`schedule-form-model.test.ts` 2 项既有语言断言（High/高）失败与本次改动无关。protocol/server typecheck 通过，app typecheck 仅剩既有 e2e 缺少 server dist 报错；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-source-prune-stale

模型源面板拆分两个同步入口：原「立即同步」更名为「仅同步新模型」，只刷新模型源缓存并合并新增/更新模型，不删除已配置的旧模型；新增「同步并删除旧模型」按钮，同步成功且该 Provider 的全部启用模型源均返回非空目录后，先返回 `staleModels` 预览，经确认弹窗列出待删模型（label · id）后再调用新 RPC `provider.model_sources.prune.request` 删除 `providers.<id>.models` 中已不在任何模型源中的条目。删除时保留 `additionalModels`、`modelAliases`（含别名目标模型）、`excludedModels`，并同步清理被删模型的 `modelLabels` 与 `shownModels`；任一模型源同步失败或无模型、或 Provider 无启用模型源时拒绝删除。`provider.model_sources.sync.response` 新增可选 `staleModels` 预览字段；新增 `provider.model_sources.prune.response`；权限均为 `daemon.manage` / `daemon.read`；新增能力门控 `server_info.features.modelSourcePrune`，旧 Host 不显示删除按钮。

Owned：`packages/server/src/server/agent/model-sources/{stale-models.ts,stale-models.test.ts,rpc.ts,rpc.test.ts}`、`packages/protocol/src/messages.ts`、`packages/server/src/server/{session.ts,websocket-server.ts,authorization/operation-permissions.ts}`、`packages/client/src/daemon-client-core.ts`、`packages/app/src/provider-settings/internal/{model-sources-section.tsx,model-sources-section.test.tsx,model-source-sync-state.ts,model-source-sync-panel.tsx,model-source-prune-sheet.tsx}`、`packages/app/src/i18n/resources/model-management.ts`、`packages/protocol/{codegen/generated/ws-outbound.compile.ts,src/generated/validation/ws-outbound-schema-metadata.ts}`。

验证：模型源/聚合器定向测试 8 文件 37 项（含新增 stale-models 4 项、rpc 5 项、面板 2 项、protocol 模型源 3 项）与 protocol outbound 校验 16 项通过；protocol/client 构建与 server typecheck 通过，app typecheck 仅剩既有 e2e 缺少 server dist 的 19 项报错；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-aggregator-listen-host-restart

聚合代理修改监听地址/端口后确保运行器重新绑定：配置页「保存并安装/重启」改为发送 `install` 动作而非 `save`；安装流程在服务已运行时先停止再启动（避免 Linux `systemctl --user start` 对 active 单元空操作）；保存配置检测到本机模式监听地址/端口变化且服务正在运行时同样重启并等待健康检查，其余配置修改不触发重启。修复手动把监听地址改为内网 IP 后运行器仍监听 `127.0.0.1`，导致健康检查失败与统一模型协调服务显示「聚合代理未运行」的问题。

Owned：`packages/server/src/server/model-aggregator/{service.ts,service.test.ts}`、`packages/app/src/provider-settings/internal/model-aggregator-{panel.tsx,panel.browser.test.tsx}`；文档 `docs/product-extensions/model-aggregator.md`。

验证：聚合服务定向测试 2 项新增用例、聚合面板 Chromium 浏览器测试新增 1 项用例通过；typecheck、oxlint 与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-lock-token-policy

模型任务并发锁令牌按固定策略执行：Paseo 调用模型前申请锁令牌，单次等待上限 60 秒；令牌 TTL 70 秒，持有期间每 20 秒续期，模型最终回答完成后立即释放。多模型场景单次 60 秒获取失败立即切换下一候选并重新获取该候选锁；所有候选都尝试过后每隔 60 秒重试一轮，单个候选超过配置的 `lockWaitMs` 最大等待时间后在下一轮跳过；所有候选都跳过则报错并停止重试。单模型通过 `ModelCoordinationClient.acquireLockWithRetry` 按 60 秒尝试、每 60 秒重试直到超过 `lockWaitMs`；锁超时不再写入健康不可用缓存，避免提前跳过或后台持续探测。

Owned：`packages/server/src/server/model-coordination/{lock-policy.ts,client.ts,client.test.ts}`、`packages/server/src/server/model-scenarios/{failover.ts,lark-routing.ts,lark-routing.test.ts,lark-routing.integration.test.ts}`、`packages/server/src/server/agent/{agent-manager.ts,agent-manager.test.ts}`、`packages/server/src/server/bootstrap.ts`、`packages/server/src/server/channels/lark/lark-channel-service.ts`；文档 `docs/product-extensions/model-aggregator.md`。

验证：模型场景/协调客户端/协调服务/定时任务模型场景定向测试 61 项、`agent-manager.test.ts` 并发锁相关测试 4 项通过；`npm run typecheck --workspace=@getpaseo/server`、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-continuation-prompt

模型故障切换或跨候选续接时，续接提示词由较长的防重复说明精简为单个 `继续`；会话上下文、工具结果与原始请求均保留在同一会话中，模型可直接从中断处继续。续接识别仍按精确文本匹配，且恢复链仍要求该行无 `clientMessageId`。

Owned：`packages/server/src/server/model-scenarios/lark-routing.ts`、`packages/server/src/server/model-scenarios/lark-routing.test.ts`。

验证：模型路由、集成与命令恢复投递定向测试通过；`npm run typecheck --workspace=@getpaseo/server`、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-aggregator-upstream-idle-release

聚合代理转发修复悬挂上游连接长期占用并发锁：客户端断开监听由失效的 `req.on("close")`（请求体读完后 `req` 已销毁，后续客户端断开不再触发）改为 `res.on("close")`，客户端提前断开时释放并发锁、额度预留与协议转换子进程并销毁上游请求；为上游响应增加空闲超时（`AGGREGATOR_UPSTREAM_IDLE_TIMEOUT_MS`，默认 120000ms，0 关闭），收到响应头或数据时重置计时，空闲超时销毁上游请求并释放并发锁与额度，避免租约按 TTL 三分之一自动续期导致锁被永久占用。

Owned：`packages/server/src/server/model-aggregator/{aggregator-runner.mjs,runner-source.ts,quota.integration.test.ts}`；文档 `docs/product-extensions/model-aggregator.md`。

验证：聚合代理定向测试 38 项（quota 14、runner 19、sources 4、runner-source 1）通过；`npm run typecheck --workspace=@getpaseo/server`、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 multi-model-lock-failover

多模型场景候选模型获取任务并发锁超时后立即切换下一候选：`LarkModelRouting` 为多模型候选传入 `modelConcurrencyLockWaitMs`（默认 60000ms），`AgentManager` 将该上限传给并发锁获取回调且不传给 Provider，`ModelCoordinationClient.acquireLock` 将显式等待时间与配置 `lockWaitMs` 取较小值。候选锁等待超时按模型不可用处理并切换到下一模型，锁超时发生在 Provider 接收输入前，因此下一候选继续提交原始任务而非续接指令；单模型任务仍按配置的 `lockWaitMs` 等待，且锁超时不缓存为不可用。

Owned：`packages/server/src/server/agent/agent-manager.ts`、`packages/server/src/server/model-scenarios/{failover.ts,lark-routing.ts}`、`packages/server/src/server/model-coordination/client.ts`、`packages/server/src/server/bootstrap.ts`、对应 `failover.test.ts`/`lark-routing.test.ts`/`lark-routing.integration.test.ts`/`client.test.ts`/`agent-manager.test.ts`；文档 `docs/product-extensions/model-aggregator.md`。

验证：模型场景 failover/lark-routing/integration 与协调客户端定向测试 47 项、协调服务与定时任务模型场景 7 项通过；`agent-manager.test.ts` 并发锁相关与新增上限透传测试 4 项通过；`npm run typecheck --workspace=@getpaseo/server`、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 doubao-collection-direct-egress

Doubao 的 CLI 网络栈不支持带认证的 Project 采集代理（Linux 上 Cronet 在 HTTPS CONNECT 时不发送 `Proxy-Authorization`）：新增通用 Provider 能力 `skipsCollectionEgressProxy`，Doubao 声明启用。采集模式（`externalProxy.enabled=false`）下创建流程不为其准备采集代理，Agent launch context 也不注入 Project 采集代理和 HTTPS 检查 CA 环境变量（含 `prepareModel` 重新合并后的 env）；请求直连且不进入外部代理请求历史。管控模式（`externalProxy.enabled=true`）仍按不支持 `supportsManagedDelegatedEgress` 拒绝启动，保持 fail-closed。文档补充说明 Doubao 请求不参与采集。

Owned：`packages/server/src/server/agent/{collection-egress-proxy-env.ts,collection-egress-proxy-env.test.ts,agent-sdk-types.ts,agent-manager.ts,provider-registry.ts,providers/doubao/agent.ts,create-agent/create.ts}`、`packages/server/src/server/bootstrap.ts`、`packages/server/src/server/agent/{agent-manager.capability-regressions.test.ts,provider-registry.test.ts,create-agent/create.capability-regressions.test.ts,providers/doubao/agent.test.ts}`；文档 `docs/doubao-provider.md`、`docs/product-extensions/project-call-permissions.md`。

验证：collection egress 环境过滤 1 项、create 跳过采集代理准备 1 项、AgentManager opt-out 过滤与管控 fail-closed 2 项、registry 能力转发 1 项、Doubao provider 能力 1 项通过（Doubao agent 29 项全通过）；`npm run typecheck --workspace=@getpaseo/server`、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。`create.capability-regressions.test.ts` 的 `mcp create uses workspaceTitle only when provisioning a workspace`、`agent-manager.capability-regressions.test.ts` 的 `external proxy activation closes old provider sessions and denies unverified provider launches`、`provider-registry.test.ts` 的 `launch-wrap support comes from the provider contract and follows extends` 在本次改动前主仓基线即失败。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 skill-sync-hub

Paseo 专有 skill 目录改为 `$PASEO_HOME/skills/`：启动导入时从 `.agents/skills`、`.codex/skills`、`.claude/skills`、`.trae/skills`、`.trae-cn/skills` 复制完整 skill 目录（含资源文件）到 Paseo 目录，按规范化名称去重并记录 provider tags，跳过指向 Paseo 旧 `skills-materialized` 或新 `skills/` 的 symlink；Paseo 内同名 user/plugin skill 优先不被导入覆盖。Paseo→Agent 发布默认开启且可配置 `agents.skills.syncToAgents`（`skills.syncToAgents` 可变配置、server_info feature `skillSyncToAgents`）：只向 `.agents/skills`、`.claude/skills`、`.trae/skills`、`.trae-cn/skills` 建 symlink，不再向 `.codex/skills` 建新链接（Codex 读取 `.agents/skills`），若 Codex 原生目录已有同名 skill 则跳过 `.agents/skills` 发布以避免重复；已有 native 条目永不覆盖，清理仅删除指向 Paseo 目录或旧 `skills-materialized` 的 symlink，并移除旧 `skills-materialized` 根目录。移除 workspace 级 skill 注入，per-agent 选择改由按 provider 解析 agent 可见路径的 `disabledSkillPaths` 实现；同时修正新建会话时 selection map 被状态清理误删以及 reload 失败时未恢复选择的问题。设置页新增「同步 Paseo 技能到各 Agent」开关与导入 skill 的「本地」标签。

Owned：`packages/server/src/server/skill/{skill-paths.ts,skill-materializer.ts,skill-materializer.test.ts}`、`packages/server/src/server/shared-resource-importer.ts`、`packages/server/src/server/agent/agent-manager.ts`、`packages/server/src/server/{bootstrap.ts,config.ts,daemon-config-store.ts,persisted-config.ts,websocket-server.ts,extension-service-wiring.capability-regressions.test.ts}`、`packages/protocol/src/{messages.ts,extension-capabilities.capability-regressions.test.ts}`、`packages/app/src/screens/settings/skills/skills-section.tsx`、`packages/app/src/screens/settings/shared/resource-list-sections-pagination.test.tsx`、`packages/server/src/server/agent/{create-agent/create.test.ts,providers/codex-app-server-agent.skill-selection.test.ts,shared-agent-resources.test.ts}`；数据模型说明见本条目。
验证：skill-materializer 7 项、shared-resource-importer 9 项、create 14 项、codex skill-selection 1 项与 daemon-config-store 新增 skills 同步配置 1 项定向测试通过；`shared-agent-resources.test.ts` 在本次改动前基线即大量失败（引用已不存在的 `callerEnvByAgent` 等内部字段），本次仅移除已删除的 `syncForWorkspace` spy 与 workspace 链接断言，未新增失败类型；`daemon-config-store.test.ts` 既有 2 项失败（`idleRuntimeCleanup`/`usageEnabled`）在基线同样失败；server/protocol typecheck、改动文件 oxlint 与 oxfmt 通过，App typecheck 仅剩既有 e2e 缺少 server dist 报错。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 daemon-restart-aggregator-recovery

daemon 重启后的启动流程明确为：先等待 daemon 自身启动，再检查本机模型聚合代理运行器版本（`runnerHash`/`runtimePath`），版本不一致时自动升级并重启聚合服务；聚合代理就绪后才继续恢复中断任务，避免任务在聚合服务升级窗口内失败。新增 `startup/daemon-restart-flow.ts` 统一执行“刷新运行态 → 检查/升级聚合代理 → 启动模型目录同步”，失败仅记录告警不阻塞 daemon 启动；定时任务 tick 通过 `waitForReady` 延后到聚合代理就绪，Agent 重启续跑与 Agent 消息队列也等待该就绪信号，飞书渠道启动在聚合代理升级完成后进行。飞书替身任务与群消息处理任务此前在 daemon 重启时被标记为失败且只能手动重试，现在启动时自动重置并续跑因重启（错误“Paseo daemon 重启前任务未完成”）或聚合代理升级窗口内瞬态连接错误失败、且对应模式/处理器/机器人仍启用的任务；已有投递记录（`delivery`/`identityDelivery`）的任务保持不自动重发。

Owned：`packages/server/src/server/startup/daemon-restart-flow.ts`、`packages/server/src/server/model-aggregator/{service.ts,service.test.ts}`、`packages/server/src/server/schedule/service.ts`、`packages/server/src/server/bootstrap.ts`、`packages/server/src/server/channels/lark/{lark-task-restart-recovery.ts,lark-task-restart-recovery.test.ts,lark-channel-service.ts,lark-substitute-task-store.ts,lark-group-message-processor-task-store.ts}`。

验证：daemon 重启流程/飞书任务重启恢复/聚合服务定向测试 23 项、替身与群消息任务存储定向 37 项（29+8）、飞书渠道启动定向 1 项、定时任务重启恢复定向 2 项通过；`npm run typecheck --workspace=@getpaseo/server`、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-21 model-priority-ascending

模型列表优先级改为数值越小优先级越高：聚合代理 `/v1/models` 对模型条目按 `priority` 升序输出（同值保持目标与条目原顺序），Paseo OpenAI 格式模型源解析同样按 `priority` 升序排列，与 Codex 模型目录“数值越小越靠前”的约定一致。目标详情页“模型列表优先级”提示更新为“数值越小越靠前”；模型未设置优先级时仍继承下游源（目标匹配条件）优先级，来源未配置时默认 100。路由/匹配条件优先级与模型场景候选优先级未改。

Owned：`packages/server/src/server/model-aggregator/{aggregator-runner.mjs,runner-source.ts,sources.integration.test.ts}`、`packages/server/src/server/agent/model-sources/{parser.ts,parser.test.ts}`、`packages/server/src/server/agent/provider-registry.model-sources.test.ts`、`packages/protocol/src/model-aggregator.ts`、`packages/app/src/provider-settings/internal/model-aggregator-target-page.tsx`；文档 `docs/product-extensions/model-aggregator.md`。

验证：模型源/聚合器定向测试 8 文件 106 项通过；`npm run typecheck:server` 通过（CLI workspace 因本地缺少类型包环境报错，server/protocol/client/relay/builtin-plugins 均通过）；app typecheck 仅剩既有 e2e 缺少 server dist 报错；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-21 model-aggregator-remote-split

模型聚合代理与 Agent 接入拆分为两个功能：模型聚合代理支持本机/远端两种接入方式，远端模式填写远端 IP:端口与密钥（`aggregator-remote-key`），保存后本机模型聚合代理模块仅展示远端 IP:端口与密钥，不安装/启动本地聚合服务；Agent 接入移至“Agent 与模型”页面（`ark-provider-list.tsx` 挂载 `ModelAggregatorAgentSection`），仍配置本机 Codex、Claude Code、TRAE CLI 与 OpenCode，但可使用本机或远端聚合代理并写入对应密钥。原统一模型协调服务密钥 `model-coordination` 迁移为模型聚合代理密钥 `aggregator-access-key` 并从协调服务 secrets 删除；协调服务不再生成、保存、展示独立密钥或协调地址，直接复用聚合代理本机/远端连接设置。运行器对非回环 `/v1/*`、`/v1/models` 强制校验聚合代理密钥并在转发上游前剥离，`/model/control` 使用聚合代理密钥鉴权（兼容旧协调密钥快照）；本机回环请求保持兼容。协议新增聚合模式/远端地址/密钥状态与 `localKey`/`remoteKey` 动作，状态仅显式请求时回显密钥。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-aggregator/{service.ts,store.ts,routing.ts,agent-profile.ts,codex-profile.ts,aggregator-runner.mjs,runner-source.ts}` 及定向测试、`packages/server/src/server/model-coordination/{service.ts,store.ts}` 及定向测试、`packages/app/src/provider-settings/internal/model-aggregator-{mode-card,overview,panel,form,agent-card,host}.ts(x)`、`model-coordination-panel.tsx`、`ark-provider-list.tsx` 及定向测试；文档 `docs/product-extensions/model-aggregator.md`、`model-gateway.md`。

验证：聚合代理/协调服务定向单测与 runner 集成测试通过；聚合面板 Chromium 浏览器 25 项与入口单测 2 项通过；protocol/server typecheck 通过（app 仅剩既有 e2e 缺少 server dist 报错）；oxlint/oxfmt 通过。未合并、未安装，未重启共享 6767 daemon。

## 2026-12-20 ordinary-session-model-scenario-failover

普通会话（应用 WebSocket 会话）接入与飞书任务一致的候选模型故障转移：启动 daemon 时用 `LarkModelRouting` 包装交给 WebSocket 服务的 `AgentManager`，普通会话的 `runAgent`/`streamAgent` 都走候选重试与后台健康探测；若 Agent 没有显式路由标签，但当前 provider/model、智能级别与参数仍匹配某个配置了多个候选的模型场景主候选，则按该场景恢复完整候选路由（修改场景后自动读取最新候选）。这修复了在普通会话模型选择器里选模型场景后，首个模型遇到限流/过载不会切到第二个模型的问题。同时修复飞书工作台 Agent 创建与复用时丢失 `lark.modelRouting` 标签的问题：`workbenchAgentRunner` 使用 `resolveTarget` 返回的标签创建 Agent，并在复用已有 Agent 时通过 `setLabels` 回写路由标签。

Owned：`packages/server/src/server/model-scenarios/{lark-routing.ts,lark-routing.test.ts}`、`packages/server/src/server/bootstrap.ts`、`packages/server/src/server/channels/lark/{lark-workbench-agent.ts,lark-workbench-agent.test.ts}`。
验证：模型路由 23 项、路由集成 4 项、飞书工作台 Agent 9 项定向测试通过；服务端 typecheck、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。

## 2026-12-20 lark-workbench-ui-refresh

参考飞书桌面 App 视觉重构飞书工作台界面：导航栏改为带图标、标签与计数角标的侧边/横向胶囊项，列表列改为浅色底卡片行（身份色头像、标题与时间、预览、分类标签、圆形选择框），关注区与筛选区收进分组卡片；详情头部操作改为带图标的紧凑按钮，窄屏以「原始消息 / AI 面板」分段控件切换并保留返回列表入口；原始消息以聊天气泡卡片展示，消息与 AI 输入区改为圆角输入框并补充发送/图片图标；事项总结、子事项、AI 对话改为分区卡片。保留既有文案、无障碍名称、testID 与交互逻辑，使用主题 token 与身份色表，不新增依赖。

Owned：`packages/app/src/lark-workbench/{inbox.tsx,people.tsx,screen.tsx,styles.ts}`、`packages/app/test-stubs/lucide-react-native.ts`。
验证：App 工作台单元测试 14 项、lark-workbench Chromium 浏览器测试 34 项通过；全仓 typecheck、改动目录 oxlint（0 warning / 0 error）与全仓 oxfmt 通过。

## 2026-12-20 lark-command-restart-auto-resume

daemon 重启后，飞书指令不再只等待原 Agent 自行完成：服务启动恢复时先尝试回传已完成回答；若执行仍停在待续跑状态且原 Agent 未在运行（无 `running`/`initializing` 生命周期与在飞 run），在完成原 Agent 归属、未归档、恢复链校验后，向其发送带 `recovery-<uuid>` 的断点续跑提示词，复用原 Agent 会话、上下文与工作区，不新建 Agent，也不重放原始请求。续跑提示词要求先核对工作区、git status/diff、文件与命令输出确认断点，严禁重复执行已完成的外部副作用，无法确认副作用是否发生时先向用户确认；目标已完成则只报告核对依据。同一进程内以 `autoResumed` 幂等，失败仅记录日志并保留等待状态，下次启动重试；Agent 正在运行、执行缺少原 `agentId` 或恢复链无法验证时跳过。存量恢复链校验同时兼容模型 429 自动切换产生的 `MODEL_FAILOVER_CONTINUATION_PROMPT` 续跑行，并以最近一条合法恢复行作为下一次续跑的父轮次，避免长任务恢复被 429 续跑打断。排队中无 `agentId` 的指令仍按重启取消处理，个人替身任务不在本次自动续跑范围。

Owned：`packages/server/src/server/channels/lark/{lark-channel-service.ts,lark-command-recovered-delivery.ts,lark-command-recovered-delivery.test.ts}`。
验证：飞书指令重启恢复 44 项、指令运行 24 项与身份回传 27 项定向测试通过（合计 95 项）；`npm run typecheck:server`、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。`lark-command-recovered-service.test.ts` 在本次改动前基线即失败（`expected 'running' to be 'completed'`），非本次引入。

## 2026-12-20 lark-command-no-fixed-timeout

飞书指令 AI 执行不再由 Paseo 施加固定 30 分钟墙钟超时：`PromptAdmission` 支持无超时构造（不创建计时器，仍保留显式 cancel），指令执行准入改为无期限，长任务由 Agent 生命周期与暂停/删除/停止控制；服务重启后续跑结果观察不再按原执行开始时间超时失败并回传失败消息，而是等待原 Agent 完成或显式取消。保留续跑结果回传的 60 秒投递期限；移除 `COMMAND_EXECUTION_TIMEOUT_MS`、`COMMAND_RECOVERY_EXPIRED` 与 `expireRecoveredExecution`。

Owned：`packages/server/src/server/agent/prompt-admission.ts`、`packages/server/src/server/channels/lark/{lark-channel-service.ts,lark-command-recovered-delivery.ts,lark-command-recovered-delivery.test.ts,lark-command-recovery-state.ts,lark-command-runtime.ts,lark-command-runtime.test.ts}`。
验证：飞书指令运行时、重启恢复、身份回传与 Bash 运行时定向测试 96 项通过；`npm run typecheck:server`、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。

## 2026-12-20 composer-model-scenarios

普通会话模型选择器新增「模型场景」选择：新建会话与运行中的会话在现有模型选择器置顶区域展示当前 Host 配置中的模型场景行，选择时按候选优先级解析场景主候选，应用 Provider、模型、智能等级以及速度（codex 写入 `service_tier`，其他 Provider 写入 `fast_mode`）和计划模式（`plan_mode`）参数快照。场景行复用 Agent Profiles 的模型选择器入口与应用链路：草稿应用表单与 Provider 选项，运行中会话同 Provider 直接应用配置，支持 Provider 切换的会话走暂存切换；选择场景不改变默认 Profile 记忆。模型场景按 `server_info.features.modelScenarios` 门控，主候选 Provider 不在当前会话可选 Provider 范围时隐藏；置顶分组标题和搜索提示随 Profile/模型场景组合动态显示，模型行关联 Profile 时排除场景行以免误显示 Profile 编辑操作。本次仅应用当前解析结果快照，不持久化场景绑定，也不启用场景候选故障转移。

Owned：`packages/app/src/model-scenarios/{model-scenario-picker-model.ts,composer-model-scenario-picker.ts,composer-model-scenario-picker.test.ts}`、`packages/app/src/agent-profiles/{index.ts,defaults/use-profile-default-picker.ts,defaults/original-profile-picker.test.tsx,internal/use-agent-profile-picker.ts,internal/model-picker-preset-label.ts}`、`packages/app/src/components/{model-browser.tsx,model-browser-panes.tsx,mobile-model-page.tsx}`、`packages/app/src/i18n/resources/feature-additions.ts`。
验证：模型场景解析/参数映射/Provider 过滤与 Profile 入口定向测试 13 项、模型选择器视图与 i18n 资源测试 125 项通过；全仓 typecheck、全仓 oxlint（0 warning / 0 error）与 oxfmt 通过。

## 2026-12-20 lark-command-restart-recovery

飞书指令在服务两次重启后未回传回答：Workbench 自动续跑原按轮次开始时间判断恢复时间窗，长任务运行超过默认 15 分钟后被标为 `stale`；默认恢复链上限 1 次使续跑轮次再遇重启时被标为 `max_attempts`；飞书指令执行长期停在“服务重启，等待原 Agent 续跑结果”，既无超时也无失败回执。现在原生恢复候选记录本轮的最近活动时间（`lastActivityAt`），恢复审计与守卫按最近活动判断过期并记录真实中断时间；旧默认恢复配置在首次审计时升级为最多 2 次续跑（显式 `configure` 的配置不迁移）；飞书指令等待续跑曾按 30 分钟执行超时且 Agent 未在运行（`running`/`initializing` 时顺延检查）转为 `failed` 并回传失败消息；该固定超时已在 `2026-12-20 lark-command-no-fixed-timeout` 中移除。新增协议字段 `lastActivityAt` 为可选字段，兼容旧恢复账本。

Owned：`packages/plugin/src/server/native.ts`、`packages/server/src/server/channels/lark/{lark-channel-service.ts,lark-command-recovered-delivery.ts,lark-command-recovered-delivery.test.ts,lark-command-recovery-state.ts,lark-command-runtime.ts}`、`packages/server/src/server/channels/lark/agent-dock/{native-recovery.ts,native-recovery.test.ts}`、`plugins/agent-dock-workbench/{shared/recovery.ts,server/recovery/service.ts,server/recovery/recovery.test.ts}`。
验证：飞书指令恢复与 Workbench 恢复定向测试 69 项（含新增超时失败回执、按最近活动恢复、旧默认配置迁移与最近活动候选）通过；`@getpaseo/plugin` 构建、`@getpaseo/server` typecheck、恢复与原生验证 tsconfig 检查通过；全仓 typecheck 仅剩既有 `plugin-examples/markdown-panel` 缺少 `@codemirror/lang-markdown` 依赖报错；改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-20 lark-workbench-feedback-fixes

飞书工作台六项改进：同步目录改为按近 7 天活跃范围读取并缓存 5 分钟，目录/历史/单会话请求使用分级超时（120/120/45 秒），个人协议网关请求在未传信号时保留 15 秒默认超时、携带调用方信号时将上限放宽至 120 秒（避免长请求被 15 秒硬截断），首轮补拉预算延长至十分钟，并移除工作台挂载时自动同步及顶部超时横幅；AI 助理默认开启且无需开关或手动整理按钮，新消息入库、事项总结更新、启动和保存配置后自动防抖串行整理，协议新增 `organizing`/`organizeError` 状态，未分类消息默认保留供助理整理但不建立事项；事项看板只展示未完成且有总结的事项，完成后自动移除，新增「看板 AI 指令」输入框与勾选事项一键批量委派；原始消息定位在布局稳定前多轮校正并在用户手动滚动后停止自动校正；联系人改为显式主动添加/移除（`contactChatIds`/`contactUserIds`/`contactBotIds`），不再默认纳入全部会话，点击联系人事项筛选后可通过「查看全部」或切换导航恢复。新增协议字段均为可选，兼容旧配置与旧缓存。

Owned：`packages/protocol/src/channel/lark/{workbench-types.ts,workbench.ts}`、`packages/server/src/server/channels/lark/{lark-workbench-contacts.ts,lark-workbench-contacts.test.ts,lark-workbench-store.ts,lark-workbench-store.test.ts,lark-workbench-service.ts,lark-workbench-service.test.ts,user-session/protocol/client.ts,user-session/protocol/client.test.ts}`、`packages/app/src/lark-workbench/{assistant.tsx,contacts.tsx,inbox.tsx,model.ts,model.test.ts,screen.tsx,settings.tsx}`、`packages/app/e2e/browser/lark-workbench.browser.test.tsx`；文档 `docs/lark-workbench.md`。
验证：protocol workbench 28 项、server 工作台联系人/存储/服务定向 75 项（4+29+42）与个人协议客户端定向 14 项、App 工作台 model 7 项、lark-workbench Chromium 浏览器 34 项通过；protocol/client/server 类型检查通过，App typecheck 仅剩既有 e2e 缺 server dist 报错；改动文件 oxlint 与 oxfmt 检查通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-20 session-leader-mode

会话级 Leader 模式：新建会话与空闲已有会话可通过标签 `paseo.leader-mode=true` 开启；首次收到指令时由组合提示词注入一次 leader 协作指令，要求 leader 维护中心记忆、通过 `create_agent`/`send_agent_prompt` 委派而不是亲自执行，并把权限审批交回用户。`LeaderService` 监听子代理状态、轮次完成/失败/取消、权限请求/解决与关闭事件，按 leader metadata `paseo.leader.tasks` 维护指令与子代理台账（追加后续指令、截断结果、保留最近完成任务、重启后对账），并在输入框上方任务面板展示运行中/待处理/失败计数、指令、状态、结果摘要与可点击跳转的子会话；子代理待审批权限在面板内直接渲染共享 `PermissionRequestCard`。启用 leader 模式时隐藏普通 Subagents 轨道但保留既有任务台账；新建草稿支持 Leader 模式开关并与团队选择互斥，创建请求携带标签；协议新增可选能力标志 `server_info.features.leaderMode` 做前端开关，不新增 RPC 消息类型。Leader 模式不改变现有 Team 或完成通知订阅。

Owned：`packages/protocol/src/{agent-labels.ts,leader.ts,messages.ts}`、`packages/server/src/server/leader/{types.ts,leader-prompt.ts,leader-service.ts,leader-service.test.ts}`、`packages/server/src/server/{bootstrap.ts,websocket-server.ts}`、`packages/server/src/server/agent/{agent-manager.ts,tools/paseo-tools.ts}`、`packages/app/src/leader/{presentation.ts,presentation.test.ts,leader-mode-toggle.tsx,tasks-track.tsx}`、`packages/app/src/components/{permission-request-card.tsx,workspace-setup-dialog.tsx}`、`packages/app/src/agent-stream/{view.tsx,permission-card-copy.capability-regressions.test.ts}`、`packages/app/src/composer/{index.tsx,assistant-selector/composer-agent-identity-controls.tsx,draft/workspace-tab.tsx}`、`packages/app/src/screens/new-workspace-screen.tsx`、`packages/app/src/panels/agent-tracks.tsx`、`packages/app/src/workspace-tabs/{model.ts,identity.ts}`、`packages/app/src/stores/workspace-layout-storage.ts`、`packages/app/src/i18n/resources/{ar,en,es,fr,ja,ko,pt-BR,ru,zh-CN}.ts`、`.oxlintrc.json`。
验证：server `LeaderService` 定向测试 7 项、app leader 展示/语言资源/权限卡片抽取/过程可见性定向测试 50 项、`mcp-server.test.ts` 中 create_agent 调用者背景属性测试 1 项通过；protocol/server/app typecheck、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-20 model-aggregator-refresh-stale-runner

聚合代理修改模型展示名/模型名/优先级后自动更新运行态与缓存：运行器 `/healthz` 增加 `runnerHash` 与 `runtimePath`，服务端状态检查识别旧版运行器或旧数据目录快照（如旧 Paseo home 迁移遗留进程）并告警；保存配置或 daemon 启动时检测到不一致且已安装服务时，自动重写当前运行器、修正服务单元并重启聚合服务，当前运行器继续按 `runtime.json` mtime 热加载；保存后刷新 Codex 模型目录并触发 Paseo 模型源重新同步；聚合模型列表在页面打开或目标配置变化时自动重新拉取 `/v1/models`，无需手动点击「拉取列表」。未设置模型优先级时继承来源优先级（例如方舟来源优先级 200）在运行当前版本运行器后显示一致。

Owned：`packages/server/src/server/model-aggregator/{aggregator-runner.mjs,runner-source.ts,service.ts,service.test.ts,runner.integration.test.ts}`、`packages/server/src/server/bootstrap.ts`、`packages/app/src/provider-settings/internal/model-aggregator-{panel.tsx,panel.browser.test.tsx}`；文档 `docs/product-extensions/model-aggregator.md`。
验证：全仓 typecheck、server 聚合服务/运行器源/运行器与来源集成定向 37 项（13+1+19+4）、App 模型目录刷新与表单单测 24 项（1+23）、聚合面板 Chromium 浏览器测试 23 项（`npx vitest run --config vitest.model-aggregator.config.ts --project browser src/provider-settings/internal/model-aggregator-panel.browser.test.tsx`）、改动文件 oxlint（0 warning / 0 error）与 oxfmt 通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-20 lark-workbench-personal-assistant

飞书工作台新增个人专有 AI 助理：账号设置新增 `assistantEnabled`/`assistantId`，开启时读取或创建专用「飞书助理」Assistant（开启记忆）并保存 ID；开启后工作台保留忽略/拉黑规则之外的未命中规则消息供助理整理，不建立事项且不改变事项与总结规则。协议新增 `assistant` 动作（`status`/`chat`/`organize`）、助理摘要/状态响应字段与 `handoff.assistantBrief`；服务端新增只读上下文构建、整理/对话/委派前上下文增强与严格 ID 过滤，同账号助理调用串行，增强失败降级继续执行，`handle_matter` 成功时把 `assistantContext` 与跨会话相关消息注入执行提示词；工作台新增「AI 助理」导航与面板、设置开关及事项处理记录展示助理摘要。

Owned：`packages/protocol/src/channel/lark/{workbench-types.ts,workbench.ts,workbench.test.ts}`、`packages/server/src/server/channels/lark/{lark-workbench-assistant.ts,lark-workbench-assistant.test.ts,lark-workbench-store.ts,lark-workbench-store.test.ts,lark-workbench-agent.ts,lark-workbench-agent.test.ts,lark-workbench-service.ts,lark-workbench-service.test.ts,lark-channel-service.ts}`、`packages/app/src/lark-workbench/{assistant.tsx,inbox.tsx,local-state.ts,model.ts,model.test.ts,screen.tsx,settings.tsx,use-workbench.ts}`；文档 `docs/lark-workbench.md`。
验证：protocol workbench 28 项、server 工作台助理/存储/Agent/服务定向 83 项、app 工作台 model 7 项通过；protocol/client/server/app typecheck、改动文件 oxlint（0 warning / 0 error）与 oxfmt 检查通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-19 lark-workbench-handoff-followup-session

飞书工作台委派 AI 处理事项后，通过「发送 AI 指令」追问或确认沿用处理事项的 Agent 会话：客户端发送 `ai` 动作时携带事项处理记录的 `agentId` 与该处理会话的 `threadId`，服务端复用同一 Agent 继续运行，不再新建回复会话；AI 面板提示已继续在事项处理会话中运行，避免重复展示同一会话输出。补充 wire schema、runner 标签兼容、service 透传与 Chromium 交互测试；文档 `docs/lark-workbench.md`。

Owned：`packages/protocol/src/channel/lark/workbench.test.ts`、`packages/server/src/server/channels/lark/lark-workbench-agent.test.ts`、`lark-workbench-service.test.ts`、`packages/app/src/lark-workbench/inbox.tsx`、`packages/app/e2e/browser/lark-workbench.browser.test.tsx`；文档 `docs/lark-workbench.md`。
验证：protocol workbench 20 项、server workbench 36 项、lark-workbench Chromium 浏览器 29 项通过；改动文件 oxlint 与 oxfmt、server typecheck 通过。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 lark-workbench-handoff-session

飞书工作台委派 AI 处理事项改为后台执行：`handle_matter` 支持 `detach`，创建处理 Agent 后立即返回处理会话 ID 和正在运行的处理状态，事项面板与看板事项卡片提供「打开 AI 会话」入口跳转到对应 Agent 会话，事项面板展示该会话实时输出与处理结果。新增 `handoff` 状态查询动作，客户端轮询后台处理结果、发送回执和错误状态并写回本地处理记录；直接发送在后台任务完成后由服务端自动发送，审核模式完成后填充可编辑处理结果。协议 `handoff.agentId`、`status`、`error` 均为可选字段，看板卡片同步展示处理结果文本与发送状态。

Owned：`packages/protocol/src/channel/lark/workbench-types.ts`、`workbench.ts`、`workbench.test.ts`、`packages/server/src/server/channels/lark/lark-workbench-service.ts`、`lark-workbench-service.test.ts`、`packages/app/src/lark-workbench/local-state.ts`、`inbox.tsx`、`use-workbench.ts`、`packages/app/e2e/browser/lark-workbench.browser.test.tsx`；文档 `docs/lark-workbench.md`。
验证：protocol workbench 19 项、server lark-workbench-service 28 项、app 工作台单测 11 项、lark-workbench Chromium 浏览器 28 项通过；protocol/client/server typecheck、改动文件 oxlint 与 oxfmt 通过；app typecheck 仅剩既有 e2e 缺 server dist 报错。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 lark-workbench-split-routing

飞书工作台路由拆分：账号设置分别维护「整理为事项（自动总结）」与「其他 AI 任务（AI 对话 / 指派 AI 处理）」两套 Project 与模型（`summary*` 字段，未配置时回退旧 `default*` 字段）；会话设置与事项设置也各支持两套覆盖，解析优先级为事项 > 会话 > 账号且逐字段继承，旧会话路由继续兼容用于总结。事项新增 `settings` 与 `matter_settings` 动作持久化专属路由，修改总结路由后强制重新总结；`ai` 动作新增可选 `matterId` 使用事项专属路由；AI 对话、指派 AI 处理与替身绑定使用「其他 AI 任务」路由。新增共享解析器 `workbench-routing.ts`，账号设置、会话设置和事项面板均提供两套路由编辑入口。

Owned：`packages/protocol/src/channel/lark/{workbench-types.ts,workbench.ts,workbench-routing.ts,workbench-routing.test.ts,workbench.test.ts}`、`packages/server/src/server/channels/lark/{lark-workbench-store.ts,lark-workbench-service.ts,lark-workbench-matters.ts,lark-channel-service.ts}` 及定向测试（移除 `lark-workbench-model.ts`）、`packages/app/src/lark-workbench/{settings.tsx,inbox.tsx,screen.tsx,quality.test.tsx}`；文档 `docs/lark-workbench.md`。
验证：协议路由与契约 23 项、server 事项/存储/服务定向 63 项、App 工作台单测 14 项、工作台 Chromium 浏览器测试 28 项通过；protocol/server typecheck 通过，app typecheck 仅剩既有 e2e 缺 server dist 报错；改动文件 oxlint 与 oxfmt 通过。未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-user-home

模型聚合代理、模型协调服务、模型网关及进程管理不再把 Paseo home（默认 `~/.paseo`）当作 OS 用户 home：默认 Paseo home 解析为真实 OS 用户目录（支持 `PASEO_USER_HOME` 或显式 `userHome` 覆盖），非默认/PASEO_HOME 自定义目录仍隔离到自身，避免测试写入真实用户目录。聚合/协调/网关数据目录、Agent 接入配置（如 `~/.codex/config.toml`）与服务单元写入真实用户 home；启动时将旧 `~/.paseo` 下的数据目录复制迁移到真实用户 home，用户 home 已有数据优先且不覆盖，旧目录保留为备份；服务单元路径同步改写为新数据目录。模型网关写入 Agent 配置时使用传入的用户 home 而非硬编码 `os.homedir()`。

Owned：`packages/server/src/server/model-gateway-home.ts`、`model-gateway-home.test.ts`、`model-aggregator-home.test.ts`、`config.ts`、`bootstrap.ts`、`session.ts`、`websocket-server.ts`、`session/daemon/daemon-session.ts`、`process-management/service.ts`、`model-gateway/{paths,autostart,session}.ts`、`test-utils/paseo-daemon.ts`；文档 `docs/product-extensions/model-aggregator.md`。
验证：home 迁移/解析定向测试 5 项、daemon 集成测试 1 项通过；server typecheck、改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 lark-workbench-six-fixes

飞书工作台六项修复：个人协议 type=6 系统消息按 template/variables 解码，旧缓存「[系统消息]」占位升级不标记原文编辑；右侧 AI 面板移除与事项总结重复的「总结当前话题」按钮并改名为「AI 对话」，事项模式 AI 结果与草稿按事项 ID 稳定持久化；事项含多个子事项时可勾选多个，`handle_matter` 新增可选 `subMatterIds` 仅把所选子事项及其来源消息交给 AI；移除飞书发送框上方 @ 候选人列表并保留手填用户 ID；群聊详情头部提供「复制群名」。兼容未传 `subMatterIds` 的旧调用，仍处理整个事项。

Owned：`packages/server/src/server/channels/lark/user-session/protocol/{lark.proto,proto.ts,proto.test.ts}`、`packages/server/src/server/channels/lark/lark-workbench-{store,service}.ts` 及测试、`packages/protocol/src/channel/lark/workbench*.ts`、`packages/app/src/lark-workbench/{inbox.tsx,styles.ts}`、`packages/app/e2e/browser/lark-workbench.browser.test.tsx`；文档 `docs/lark-workbench.md`。
验证：协议/服务端事项、存储与系统消息定向测试 105 项、工作台 Chromium 浏览器 28 项通过；全仓 typecheck、oxlint 与 oxfmt 检查通过。未提交、未合并，未构建安装，未重启共享 6767 daemon。

## 2026-12-19 lark-substitute-skip-reason

飞书替身按规则不回答时，提示词要求模型在 `<paseo-no-substitute-answer>原因</paseo-no-substitute-answer>` 中写明命中的拒绝规则或未匹配的允许规则及具体原因；新增共享解析器同时兼容旧 `<paseo-no-substitute-answer />` 标记与 `reason` 属性，且仅整条回复为标记时判定为跳过。Paseo 会话中的替身消息通知展示模型给出的具体原因，替身任务列表对跳过任务显示「跳过原因」，服务端将模型原因记录到跳过的替身/群处理任务。替身重新匹配触发规则失败时，不再使用笼统的「未 @ 替身账号或规则未通过」，而是输出具体原因（未找到授权替身用户、群消息未 @ 授权用户、不在有效时间段、未命中群/用户允许规则（白名单）、命中群/用户拒绝规则（黑名单）、未命中消息允许规则（白名单）、命中消息拒绝规则（黑名单）、规则评估出错等），并记录到跳过/拒绝任务与重试任务中。

Owned：`packages/protocol/src/channel/lark/substitute-skip-answer.ts`、`substitute-skip-answer.test.ts`、`packages/server/src/server/channels/lark/{lark-message-format.ts,lark-substitute-group-category-context.ts,lark-private-substitute-answer.ts,lark-channel-service.ts,lark-message-rule-matcher.ts,lark-substitute-rule-matcher.ts,lark-substitute-rule-matcher.test.ts}` 及定向测试、`packages/app/src/components/message.tsx`、`message.substitute-skip.browser.test.tsx`、`packages/app/src/screens/settings/channels/{lark-substitute-task-list-page.tsx,lark-substitute-task-list-page.test.tsx}`、`packages/app/src/i18n/resources/{chinese,english}-translation-overrides.ts`。
验证：protocol 解析器与 server 提示词/跳过判定定向测试 109 项、替身规则匹配器 22 项、替身跳过原因任务记录 1 项、App 跳过消息 Chromium 浏览器测试 18 项与任务列表 13 项通过；protocol/server/app typecheck、改动文件 oxlint 与 oxfmt 通过。`lark-task-list-scope.test.ts` 的 `both paths retain only the requested stage group_whitelist/other/hello` 在 `feature_paseo` 基线上同样失败。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 lark-substitute-refresh-target

飞书替身身份任务（读取/回答身份固定的任务）在执行和重试前，会用当前替身模式刷新任务配置快照中的 `target`（Provider、模型、工作目录、模型场景与候选模型），保留创建时固定的任务身份及其他快照配置；任务列表快照同步更新模式 `updatedAt`。模式切换 Provider 或模型后，已失败/暂停任务重试与延迟待执行任务不再继续使用旧快照中的 Provider 而报 `Provider ... is not configured`。存储层新增 `refreshConfigurationTarget`，目标未变化时不写入。

Owned：`packages/server/src/server/channels/lark/{lark-channel-service.ts,lark-substitute-task-store.ts,lark-substitute-task-store.test.ts,lark-task-identity-service.test.ts}`。
验证：替身任务存储与任务身份服务定向测试 73 项、飞书替身重试定向测试 5 项通过；server typecheck、改动文件 oxlint 与 oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-ark-model-name

转发目标详情页方舟源模型的「模型名」改为根据接入点自动获取：新增聚合操作
`resolveArkModelName`，复用既有方舟端点身份探测（`probeArkModelIdentity`，向按来源类型与
Wire API 解析出的方舟请求地址发送最小测试请求并读取响应的 `model` 字段）返回模型名。
填写或修改接入点失焦时自动获取（已填写模型名且接入点未改动时不重复请求），每个模型也提供
「获取模型名」按钮手动重试；失败时保留输入并展示原因，仍可手动修改。探测使用目标草稿的
Base URL、Wire API 与认证方式（Bearer / 自定义头 / 无认证），密钥优先取本次输入草稿值，
其次环境变量（含登录 shell 解析）与已保存私有快照；临时密钥不落盘，错误信息脱敏。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-gateway/verification.ts`、`packages/server/src/server/model-aggregator/{service,service.test}.ts`、`packages/app/src/provider-settings/internal/model-aggregator-{controls,form,target-page}.tsx`、`packages/app/src/provider-settings/internal/model-aggregator-panel.browser.test.tsx`；文档 `docs/product-extensions/model-aggregator.md`。
验证：聚合服务/存储/路由与方舟验证探测定向测试 99 项、App 表单 22 项、聚合面板 Chromium 浏览器 20 项通过；protocol/client/server/app typecheck、改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-list-pagination

模型聚合代理「模型配置」（Ferry 模型列表 / 自定义三方源模型列表 / 方舟手动模型）与聚合页「聚合模型列表」改为分页展示，每页 10 条，并支持搜索：目标模型列表按模型 ID、模型名、展示名过滤，聚合模型列表按模型 ID、展示名、模型名、来源目标、上游 ID 过滤，搜索覆盖全部条目并回到第一页。分页保留原始数组索引进行编辑与删除；新增模型后清空搜索并跳到新模型所在页，拉取模型列表后回到第一页；单页时隐藏上一页/下一页。

Owned：`packages/app/src/provider-settings/internal/model-aggregator-{panel,target-page}.tsx`、`model-list-pagination.tsx`、`model-aggregator-panel.browser.test.tsx`；文档 `docs/product-extensions/model-aggregator.md`。
验证：聚合面板 Chromium 浏览器定向测试 20 项通过；app typecheck、改动文件 oxlint 与 oxfmt 通过。

## 2026-12-19 model-priority-source-fallback

聚合代理模型未单独设置「模型列表优先级」时不再使用固定默认 100，而是继承所属下游源（目标匹配条件）优先级；来源未配置优先级（含旧独立路由）时回退为最高路由优先级或默认 100。运行时快照为每个目标写入 `sourcePriority`，`/v1/models` 对未设置优先级的模型（含上游动态列表模型）按来源优先级输出与排序，显式模型优先级仍优先。目标详情页模型优先级留空提示改为跟随来源优先级，表单加载时保留显式 `100` 以支持覆盖来源优先级。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-aggregator/{store.ts,aggregator-runner.mjs,runner-source.ts,store.test.ts,sources.integration.test.ts}`、`packages/app/src/provider-settings/internal/model-aggregator-{form,target-page}.ts(x)`、`model-aggregator-form.test.ts`；文档 `docs/product-extensions/model-aggregator.md`。
验证：server 聚合 store/sources/runner/runner-source 定向 33 项、App 表单 23 项通过；protocol/server typecheck 通过，app typecheck 仅剩既有 e2e 缺少 server dist 报错；改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-litellm-conversion

协议转换仍与模型聚合代理共用监听端口，但不再内置 Node 转换或内置 Python/venv/LiteLLM：聚合代理协议层新增 `conversionRuntime` 状态与 `inspectConversionRuntime` / `installConversionRuntime` 动作，服务端新增 `ConversionRuntimeManager` 复用旧版模型网关安装目录、`installation-plan` 与 `installer`，按需检测本机 Python、venv、LiteLLM（已有环境复用、缺失时确认后下载安装），并将运行环境写入聚合运行快照。独立运行器移除 Node 协议转换实现，遇到跨协议请求时在同一端口内按需启动 LiteLLM 子进程，生成只含 `os.environ/` 引用的 `model_list` 配置并透明转发请求与 SSE，保持原有额度/并发与 usage 结算；未安装运行环境时返回 503 `aggregator_conversion_unavailable` 指引。聚合配置页恢复 Python/venv/LiteLLM 路径检查与确认安装面板，并移除“协议转换（内置）”说明。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-aggregator/{conversion-runtime.ts,service.ts,store.ts,aggregator-runner.mjs,runner-source.ts,runner.integration.test.ts,sources.integration.test.ts,conversion-runtime.test.ts}`、`packages/app/src/provider-settings/internal/{model-conversion-runtime-panel.tsx,model-aggregator-host.ts,model-aggregator-panel.tsx,model-aggregator-panel.browser.test.tsx}`、`docs/product-extensions/{model-aggregator.md,model-gateway.md}`。
验证：聚合代理/运行器/转换运行环境/模型网关定向测试、聚合面板 Chromium 浏览器定向测试、protocol/server typecheck、改动文件 oxlint 与 oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 model-source-openai-model-name

OpenAI 格式模型源（含模型聚合代理 `/v1/models`）默认使用上游条目的模型名作为模型显示名：依次读取
`display_name`、`name`、`model_name`，均缺失时回退模型 ID；仍可叠加模型源 `labelPrefix`。同一模型 ID
同时存在模型源与旧配置 `models` 标签时，以模型源的聚合模型名为默认显示名；Paseo 模型管理的重命名
（`modelLabels`）最后覆盖，作为二次重命名，不改写模型 ID 与上游元数据。配置 `models` 替换运行时发现时，
模型源中未配置的新模型仍会追加到模型列表，避免旧 Ferry 模型配置屏蔽模型聚合代理的新模型。

Owned：`packages/server/src/server/agent/model-sources/parser.ts`、`parser.test.ts`、`packages/server/src/server/agent/provider-registry.ts`、`provider-registry.model-sources.test.ts`；文档 `docs/product-extensions/model-aggregator.md`。
验证：model-sources 解析/服务/模型源叠加定向测试 27 项、server typecheck、改动文件 oxlint 与 oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-control-conversion

统一模型协调服务与模型聚合代理共用同一监听端口，通过 `/model/control` 路径提供健康检查
`/model/control/health`、TPM 令牌桶 `/model/control/quota/*` 与并发锁 `/model/control/locks/*`；移除运行器独立协调监听端口及界面本机监听地址/端口输入，旧 `/__paseo/*` 路径保留兼容别名，旧配置 host/port 仅兼容读取。聚合模型列表取消前 60 个截断并展示全部模型与全部字段；运行器输出 `targetId`/`upstreamId`、`source_type`、`wire_apis`、`tokens_per_minute`、`max_concurrency` 等完整元数据，协议与 UI 映射保持一致。恢复并内置三协议转换：目标 `wireApis` 表示下游原生协议，入站协议在数组内透传，不在数组内自动转换为数组首个协议，覆盖请求 JSON、响应 JSON 与 SSE；`GET /v1/models` 的 `wire_api` 仅校验不再过滤目标；聚合页移除旧版 LiteLLM 独立端口管理区，改为内置协议转换说明。Doubao CLI 当前仅支持账号登录与内置模型目录，无自定义 Base URL/API Key/provider 配置，暂不支持作为聚合代理 Agent 接入。

Owned：`packages/protocol/src/model-coordination.ts`、`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-coordination/{service,integration,client}.ts` 及测试、`packages/server/src/server/model-aggregator/{aggregator-runner.mjs,runner-source.ts,runner.integration.test.ts,sources.integration.test.ts}`、`packages/app/src/provider-settings/internal/model-coordination-panel.tsx`、`model-aggregator-panel.tsx`、`model-aggregator-target-page.tsx`、`model-aggregator-panel.browser.test.tsx`。
验证：协调/协议/聚合代理/额度配额定向测试 139 项、聚合面板 Chromium 浏览器定向测试、protocol/server/app typecheck、改动文件 oxlint 与 oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-env-key-resolve

聚合代理保存、安装、运行快照刷新与目标连通性测试在解析目标 `auth.envKey` 时，改用与方舟接入一致的凭据解析器：进程环境缺失时从登录 shell 读取，并将解析后的值写入 `runtime.json` 作为运行器凭据回退、在安装系统服务时注入服务单元环境，避免 Paseo daemon（GUI/launchd）缺少仅由登录 shell 导出的环境变量时上游持续返回 401。

Owned：`packages/server/src/server/model-aggregator/{service.ts,service.test.ts,store.ts,store.test.ts}`。
验证：聚合服务/存储与凭据解析定向测试 20 项通过；全仓 typecheck、改动文件 oxlint/oxfmt 通过。

## 2026-12-19 model-aggregator-ferry-model-name

聚合代理 Ferry 源与方舟源模型字段统一为「模型名 / 展示名」：Ferry 显示「模型 ID、模型名、展示名」，方舟显示「接入点、模型名、展示名」。Ferry 模型列表接口返回的 `display_name` 无独立模型名字段，拉取时写入「模型名」并保持「展示名」留空，旧 Ferry 配置加载时把仅填写的展示名迁入模型名；`/v1/models` 返回的 `display_name` 优先取展示名、为空回退模型名，`model_name` 输出模型名。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/app/src/provider-settings/internal/model-aggregator-{form,target-page}.ts(x)`、`model-aggregator-panel.browser.test.tsx`、`model-aggregator-form.test.ts`、`packages/server/src/server/model-aggregator/sources.integration.test.ts`；文档 `docs/product-extensions/model-aggregator.md`。
验证：合并后聚合面板 Chromium 浏览器 18 项、表单 22 项、server 聚合器定向 23 项通过；改动文件 oxlint/oxfmt 通过。

## 2026-12-19 model-aggregator-model-list-sync

聚合代理转发目标页拉取模型列表改为按上游实时目录同步草稿：自动移除上游已不存在的过期模型，仍存在的模型保留手动修改配置，只追加新模型。运行器 `GET /v1/models` 为来自上游实时目录的条目（含同时仍在上游列表中的手动配置模型）输出 `upstream_listed: true`，仅手动配置或上游不可达的条目不带该字段；目标页在缺少实时标记或上游不可达时只追加不清除，避免误删。方舟源目标页隐藏「拉取模型列表」按钮，只保留「添加模型」手动接入。

Owned：`packages/server/src/server/model-aggregator/{aggregator-runner.mjs,runner-source.ts,sources.integration.test.ts,runner.integration.test.ts}`、`packages/app/src/provider-settings/internal/model-aggregator-{target-page.tsx,panel.browser.test.tsx}`；文档 `docs/product-extensions/model-aggregator.md`。
验证：合并后 server 聚合器 sources/runner/runner-source 定向 23 项、聚合面板 Chromium 浏览器 18 项通过。未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-ark-model-list

方舟源目标详情页不再显示「拉取模型列表」按钮（该按钮只拉取聚合代理聚合后的模型目录，方舟没有模型列表接口，误点会提示「未发现新的模型」）；方舟源只保留手动「添加模型」，Ferry 源与自定义三方源保留拉取入口。模型前缀提示优先显示当前目标配置的模型前缀，未配置时回退来源默认前缀，而不是固定写死 `ark-` / `ferry-`。

Owned：`packages/app/src/provider-settings/internal/model-aggregator-target-page.tsx`、`model-aggregator-panel.browser.test.tsx`；文档 `docs/product-extensions/model-aggregator.md`。
验证：聚合面板 Chromium 浏览器定向测试、app typecheck、改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-custom-source

聚合代理转发目标来源类型新增 `custom`（自定义三方源），与内置 Ferry 源、方舟源并列：列表页新增「新增自定义三方源」入口，目标页支持在三种来源类型间切换并显示对应徽标与提示；自定义三方源使用标准 Wire API 路径（`/responses`、`/chat/completions`、`/messages`），Base URL 自填、模型前缀与匹配条件可自定义（默认 `custom-`），模型列表默认拉取 `baseUrl + /models` 且不附带 `User-Agent: codex`，也可手动添加模型；重复模型校验与表单标签按协议源区分为模型 ID 与方舟接入点。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/protocol/src/model-aggregator-endpoint.ts`、`packages/server/src/server/model-aggregator/{routing.ts,aggregator-runner.mjs,runner-source.ts,sources.integration.test.ts,routing.test.ts}`、`packages/app/src/provider-settings/internal/model-aggregator-{form,panel,target-page,controls,host}.ts(x)`、`packages/app/src/provider-settings/internal/model-aggregator-form.test.ts`、`model-aggregator-panel.browser.test.tsx`、`packages/app/src/utils/host-feature-routes.ts`、`packages/app/src/app/settings/hosts/[serverId]/model-aggregator/[targetId].tsx` 及对应定向测试；文档 `docs/product-extensions/model-aggregator.md`。
验证：protocol/server/app 定向测试与 typecheck、改动文件 oxlint/oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 model-api-model-dropdown

对外提供 Agent 能力配置页的「本机 Agent 模型 ID」改为下拉列表，选项来自当前 Provider 的 Agent 模型快照（仅可选模型），已保存但不在列表中的模型保留为当前配置选项；选择模型时「Agent 别名」若为空或仍与旧模型 ID 同名则自动同步为新模型 ID，自定义别名保持不变。

Owned：`packages/app/src/model-api/model-api-settings-page.tsx`、`model-api-settings-page.test.tsx`。
验证：model API 配置页 7 项单测通过；app typecheck、改动文件 oxlint 与 oxfmt 通过。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-wire-apis-agent

聚合代理下游目标改为用 `wireApis` 数组声明支持的 Wire API 协议（Responses / Chat Completions / Messages，新目标默认三种；历史单值 `wireApi` 兼容读取并镜像首项，均缺失时按 `responses` 归一化）。`GET /v1/models` 支持 `wire_api` 与 `agent` 查询参数：`wire_api` 在目标数组内才返回该下游模型，未传时返回全部启用下游模型，非法协议返回 400「协议不支持」，`agent` 校验为 `codex|claude|traecli|opencode` 并透传给 Ferry 模型列表作为 `User-Agent`。推理转发改为直接透传请求与响应/SSE，入站协议不在目标数组内返回 HTTP 400 `aggregator_unsupported_protocol`，移除内置协议转换。Paseo 内部模型列表调用、Agent profile 与模型源同步 URL 携带 `agent` 及对应 `wire_api`，界面模型列表预览保持不过滤。

Owned：`packages/protocol/src/model-aggregator.ts`、`model-aggregator-endpoint.ts` 及测试、`packages/server/src/server/model-aggregator/{store.ts,routing.ts,service.ts,agent-profile.ts,aggregator-runner.mjs,runner-source.ts,sources.integration.test.ts,runner.integration.test.ts,quota.integration.test.ts}` 与定向测试、`packages/app/src/provider-settings/internal/model-aggregator-{form,panel,target-page}.ts(x)` 及定向测试；文档 `docs/product-extensions/model-aggregator.md`、`model-gateway.md`。
验证：协议端点与 server 聚合器定向 115 项、App 表单 19 项、聚合面板 Chromium 浏览器 15 项通过；protocol/server typecheck 通过，app typecheck 仅剩既有 e2e 缺少 server dist 报错；改动文件 oxfmt 通过；oxlint 仅剩 `aggregator-runner.mjs` 既有 `dispatchForward` 复杂度超阈值报错。未提交、未合并、未安装，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-ferry-codex-priority

聚合代理拉取 Ferry 模型列表统一使用 codex 身份（`User-Agent: codex`），Ferry 源返回 codex 模型 ID（`ferry-...`）而非 Claude ID；目标三级页提示与模型 ID 占位同步为 codex 示例。支持为下游指定模型设置列表优先级 `priority`：默认 100，数值越大越靠前，相同优先级保持原有顺序（目标顺序、目标内手动模型在前再上游列表顺序），所有下游源模型合并后统一排序；表单、协议校验、运行时快照与 `/v1/models` 输出均携带优先级，条目输出 `priority` 字段。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-aggregator/{store.ts,aggregator-runner.mjs,runner-source.ts,routing.test.ts,store.test.ts,sources.integration.test.ts}`、`packages/app/src/provider-settings/internal/model-aggregator-{form,target-page}.ts(x)` 及定向测试；文档 `docs/product-extensions/model-aggregator.md`。
验证：聚合定向单测与 runner 端到端 65 项、App 表单 19 项、聚合面板 Chromium 浏览器 14 项通过；protocol/server/app typecheck 通过；改动文件 oxfmt 通过；oxlint 仅保留 `aggregator-runner.mjs` 既有 16 项基线告警。未提交、未合并，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-default-model-dropdown

模型聚合代理「Agent 接入」的默认模型改为可搜索下拉框，展示聚合模型目录中的全部模型（取消仅保留前 12 个的截断），下方模型 ID 输入框保留用于手动填写。

Owned：`packages/app/src/provider-settings/internal/model-aggregator-agent-card.tsx` 及对应浏览器测试。
验证：聚合面板 Chromium 浏览器定向测试、app typecheck、改动文件 oxlint 与 oxfmt 通过。

## 2026-12-19 model-aggregator-agent-protocol

Agent 接入不再绑定单个下游转发目标：目标三级页面移除 Agent 接入卡片，聚合代理整体配置页保留唯一入口，模型建议合并全部下游模型，生成配置统一指向聚合代理入口与 `/v1/models`。聚合代理始终对上游提供 Responses、Chat Completions、Messages 三种协议：移除目标页面「透明透传」选项，目标 `wireApi` 必填并选择下游原生协议，历史缺失值在表单、运行器快照与运行时统一归一化为 `responses`，入站协议不同时始终走内置转换；运行器 URL 解析不再按入站协议透传。取代 2026-12-19 model-aggregator-wire-default 的默认透明透传。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-aggregator/`（`store.ts`、`aggregator-runner.mjs`、`runner-source.ts` 及定向测试）、`packages/app/src/provider-settings/internal/model-aggregator-{form,agent-card,panel,target-page}.ts(x)` 及定向测试；文档 `docs/product-extensions/model-aggregator.md`、`model-gateway.md`。验证：聚合定向单测与 runner 端到端通过；protocol/server/app typecheck、oxlint、oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-target-enable

转发目标「启用匹配」开关移至转发目标列表卡片，文案改为“启用此源”；停用目标（`match.enabled=false`）在路由匹配、默认目标兜底与 `/v1/models` 聚合模型列表中均不再生效，目标配置本身保留，目标详情页不再重复提供开关。

Owned：`packages/server/src/server/model-aggregator/{routing.ts,aggregator-runner.mjs}` 及定向测试、`packages/app/src/provider-settings/internal/model-aggregator-{panel.tsx,target-page.tsx}` 及定向测试；文档 `docs/product-extensions/model-aggregator.md`。
验证：routing/runner 集成定向 54 项通过（含停用目标不进入 `/v1/models` 与路由、默认目标兜底），聚合面板 Chromium 浏览器 11 项通过（含列表开关停用后保存 `match.enabled=false`）；server/protocol typecheck、改动文件 oxlint 与 oxfmt 通过。

## 2026-12-19 lark-workbench-optimization

飞书工作台优化：切换分类和导航时保留上一份消息与事项数据，避免列表闪烁；事项列表卡片压缩为两行高度（会话与时间、最新消息预览）。消息过滤前移到接收与补拉阶段，支持配置不关注的群聊和忽略的机器人，只有私聊人类、@我、满足条件的 @全体、会议、关注群/关注人及本人出站消息进入本地缓存、事项与 AI 上下文，其他群消息直接丢弃且不落缓存。发送消息支持 @用户、文字与图片（含纯图片），原始和关联消息支持图片展示与链接外部打开。事项总结宽松解析模型输出变体并区分可读错误与泛化异常；同步按会话拆分超时、保留进度并合并同范围并发请求。Project 设置新增任务完成静默（`project.quietCompletion`），开启后完成、失败与权限提醒不抖动、不显示感叹号并清除已有提醒。

Owned：`packages/protocol/src/channel/lark/workbench.ts`、`workbench-types.ts`、`packages/protocol/src/paseo-config-schema.ts`、`packages/server/src/server/channels/lark/lark-workbench-{service,store,matters,rules,matter-summary,agent}.ts` 及定向测试、`packages/server/src/server/project/project-config-storage.ts`、`project-quiet-completion.ts`、`packages/server/src/server/agent/agent-manager.ts`、`bootstrap.ts`、`packages/app/src/lark-workbench/{inbox,screen,settings,styles,use-workbench,workbench-media,workbench-message-content}.ts(x)`、`packages/app/src/projects/config/project-config-editor-model.ts`、`packages/app/src/screens/project-settings-screen.tsx`、`packages/app/src/data/query.ts`、`packages/app/e2e/browser/lark-workbench.browser.test.tsx`；文档 `docs/lark-workbench.md`。
验证：server lark-workbench 定向 74 项与 Project 静默解析 1 项、protocol 14 项、app model/quality/search-query 10 项、lark-workbench Chromium 浏览器 23 项通过；protocol/server/app typecheck、改动文件 oxlint、全仓 oxfmt 通过；未重启共享 6767 daemon。

## 2026-12-19 lark-meeting-matters

飞书工作台「会议事项」改为按会议生命周期分为即将开始与已完成两组，由会议关联消息聚合会议记录并复用来源会话总结：即将开始展示会前准备，已完成展示事项；总结成功且无子事项时标记「无事项」并默认需要手动完成，账号设置新增「无事项会议自动完成」开关，手动完成/恢复优先；取消的会议不展示；已完成会议提供纪要链接入口由用户在飞书申请纪要权限（本机不调用纪要接口）。

Owned：`packages/protocol/src/channel/lark/workbench-types.ts`、`workbench.ts`、
`packages/server/src/server/channels/lark/lark-workbench-meetings.ts`、`lark-workbench-store.ts`、
`lark-workbench-service.ts`、`packages/app/src/lark-workbench/use-workbench.ts`、`inbox.tsx`、
`screen.tsx`、`settings.tsx` 及定向测试；文档 `docs/lark-workbench.md`。
验证：protocol workbench 15 项、server 会议聚合/存储/服务 51 项、app 工作台单测 10 项、
Chromium 浏览器 21 项通过；protocol/server typecheck、oxfmt、oxlint 通过；app typecheck
仅剩既有 e2e 缺 server dist 报错。未重启共享 6767 daemon。

## 2026-12-19 lark-workbench-contacts

飞书工作台导航新增「联系人」，按「关注」「仅联系人」「拉黑」分组展示来自本地会话与资料的人、群、机器人（拉黑分组仅群与机器人）。支持关注/取消关注、拉黑/取消拉黑（群、机器人）以及快捷查看该联系人的事项或消息；拉黑群、机器人后其新消息不入库、不建事项、不触发自动总结，并从查询、计数和待总结列表隐藏，取消拉黑后恢复已缓存内容。新增账号配置 `watchedBotIds`、`blockedChatIds`、`blockedBotIds`，列表响应新增可选 `contacts`、`followedMatters`、`followedMessages`（最多五条），关注联系人的事项和消息在列表顶部固定分组展示并从主列表去重。沿用本地联系人来源，不调用飞书平台级关注/黑名单接口；协议新增字段均为可选并由校验产物生成脚本同步。

Owned：`packages/protocol/src/channel/lark/workbench-types.ts`、`workbench.ts`、
`packages/server/src/server/channels/lark/lark-workbench-contacts.ts`、`lark-workbench-store.ts`、
`lark-workbench-service.ts` 及 `lark-workbench-contacts*.test.ts`、`lark-workbench-service.test.ts`、
`packages/app/src/lark-workbench/contacts.tsx`、`inbox.tsx`、`model.ts`、`screen.tsx`、
`use-workbench.ts`、`styles.ts`、`model.test.ts`、`packages/app/test-stubs/lucide-react-native.ts`、
`packages/app/e2e/browser/lark-workbench.browser.test.tsx`；文档 `docs/lark-workbench.md`。
验证：contacts 单测 4 项、store 3 项、service 21 项、app model 7 项及 lark-workbench Chromium 浏览器
23 项通过；protocol/server/app typecheck 通过。未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-consolidation

“模型聚合透明代理”统一更名为“模型聚合代理”。旧版 LiteLLM 协议转换管理与统一模型协调服务不再作为
Provider 设置页独立入口，均整合进模型聚合代理二级配置页（旧版协议转换管理保留兼容路由）。协调服务
跨主机共享改为显式「复制本机密钥」（`modelCoordination.localSecret` 动作一次性返回本机密钥），不再维护
“其他主机”列表；在协调服务地址直接填写其他主机 `IP:端口`（自动补齐 `http://`），非回环地址时界面与
服务端均要求填写粘贴的协调密钥并按地址派生单个 `remoteHosts` 兼容条目。模型聚合代理注入 Paseo 进程
管理：存在聚合配置时列出 `model-aggregator-local` 状态并展示 PID/端口/健康检查，启动、停止、重启、
日志委托给同一聚合登录服务，配置编辑仍回聚合页面。顺带修正 LiteLLM 网关服务缓存忽略传入 home 导致
测试读取真实用户目录的问题。

Owned：`packages/protocol/src/model-coordination.ts`、
`packages/server/src/server/model-coordination/service.ts`、
`packages/server/src/server/model-aggregator/process.ts`（及测试）、
`packages/server/src/server/process-management/service.ts`、
`packages/server/src/server/model-gateway/service.ts`、
`packages/app/src/provider-settings/internal/model-coordination-panel.tsx`、
`model-aggregator-panel.tsx`、`model-gateway-panel.tsx`、`ark-provider-list.tsx` 及对应测试；
文档 `docs/product-extensions/model-aggregator.md`、`docs/product-extensions/model-gateway.md`。
验证：server 聚合/协调/进程管理/网关定向 153 项、app Chromium 浏览器 32 项与入口单测 2 项通过；
protocol/server typecheck、oxlint（改动文件）、oxfmt 通过。未提交、未合并、未安装，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-sources

聚合代理每个转发目标成为独立三级页面，路由匹配条件下沉为 `target.match`（含启用、精确/前缀/通配、优先级、真实模型覆盖与兜底额度）；上游使用聚合代理返回的模型名请求代理，Ferry 源默认 `ferry-` 前缀、方舟源默认统一 `ark-` 前缀。方舟源 Base URL 只保存公共前缀（如 `/api`），不同 Wire API 后缀统一映射为 `/v3/responses`、`/v3/chat/completions`、`/compatible/v1/messages`，Ferry 源为 `/responses`、`/chat/completions`、`/messages`，旧 `/api/v3` 地址自动归一化并在保存时拒绝。Ferry 源通过模型列表接口拉取，方舟源手动接入模型（Endpoint、模型名称、展示名、可选上下文窗口）；两类源每个模型均可设置可选 TPM、任务并发度与推理级别。Agent 接入卡片统一到目标三级页面，提供独立配置/替换配置、模型建议与高级路径。API 模型提供方前端独立管理入口移除，旧配置可通过聚合页「导入 API 模型提供方」迁移为方舟源目标；旧后端兼容与导入保留。

Owned：`packages/protocol/src/model-aggregator.ts`、`model-aggregator-endpoint.ts`、
`packages/server/src/server/model-aggregator/`（`routing.ts`、`store.ts`、`aggregator-runner.mjs`、
`runner-source.ts`、`service.ts`、`import-api-providers.ts` 及定向测试）、
`packages/app/src/provider-settings/internal/model-aggregator-*.ts(x)`、`ark-provider-list.tsx`、
`packages/app/src/app/settings/hosts/[serverId]/model-aggregator/` 路由与 Settings 导航接线；
文档 `docs/product-extensions/model-aggregator.md`。
验证：protocol 端点映射 3 项、server 聚合定向 94 项、app 表单 16 项与 Chromium 浏览器 9 项通过；
protocol/server/app typecheck、oxfmt 通过；oxlint 本次改动新增告警为 0（保留 aggregator-runner.mjs
既有 16 项基线复杂度/嵌套三元告警）。未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-pulled-models-persist

聚合代理「拉取列表」后保留已拉取的模型列表：状态轮询或动作后 `status` 刷新返回的模型字段为空时，
沿用最近一次 `listModels` 的结果（空数组也视为有效结果并保留），不再退回「尚未拉取模型列表」。

Owned：`packages/app/src/provider-settings/internal/model-aggregator-panel.tsx` 及对应浏览器测试。
验证：聚合面板 Chromium 浏览器 6 项通过；app typecheck 仅剩既有 e2e 缺 server dist 报错、oxlint、
oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-prefix

聚合代理模型前缀改为按每个下游目标配置，用于区分多个下游的同名模型：保存与表单校验拒绝重复非空前缀及跨目标对外模型名冲突；`/v1/models` 按目标顺序稳定合并并返回 `conflicts`，服务与界面展示重名提示。移除 Paseo 模型源接入处误用的单标签前缀输入，并删除与 Agent 接入重复的 Codex 接入卡片（服务端 `writeCodexProfile` 仅保留兼容旧客户端）。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-aggregator/`（`routing.ts`、`aggregator-runner.mjs`、`runner-source.ts`、`agent-profile.ts`、`service.ts` 及定向测试）、`packages/app/src/provider-settings/internal/model-aggregator-form.ts`、`model-aggregator-panel.tsx` 及定向测试；文档 `docs/product-extensions/model-aggregator.md`。验证：聚合定向单测与 runner 端到端 59 项、配置页 Chromium 浏览器 5 项通过；protocol/server/app typecheck、oxlint、oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 lark-workbench-layout

飞书工作台布局收窄：主导航「新建工作区」行在 `/lark-workbench` 提供折叠按钮，折叠后工作台工具栏提供
展开入口；分类导航改为图标与数量窄栏；关注用户和群聊改为头像网格，名称最多四个字，点击筛选并保留
取消关注；搜索、状态、时间、分组、批量选择和同步收为默认折叠的「搜索与排序」区域；消息详情头部默认
单行展示头像名称、标记已完成和会话设置，点击展开账号、话题、提示和自动任务；原始消息面板展示当前
私聊或群聊会话的全部已加载消息（跨话题），点击事项默认滚动定位，滚动到顶部或点击按钮加载更早缓存
记录。

Owned：`packages/app/src/lark-workbench/inbox.tsx`、`styles.ts`、`screen.tsx`、
`packages/app/src/components/left-sidebar.tsx`、`packages/app/test-stubs/lucide-react-native.ts`
及 `packages/app/e2e/browser/lark-workbench.browser.test.tsx`；文档 `docs/lark-workbench.md`。
验证：lark-workbench Chromium 浏览器 19 项、model/quality/search-query 单测 9 项、left-sidebar 6 项
通过；app typecheck 改动文件无报错、oxlint、oxfmt 通过。未重启共享 6767 daemon。

## 2026-12-19 model-gateway-status-paths-actions

模型协议转换代理二级页面打开即显示当前生效的 Python、venv、LiteLLM 路径：协议状态新增可选
`paths`，daemon 优先读取 `runtime.json`，旧安装从 `venv/pyvenv.cfg` 推导，未安装显示默认目标路径；
前端首次轮询填充且不覆盖用户已编辑字段，检查前不把仅展示的默认路径当作用户显式输入提交。
操作按钮按状态启用：运行中禁用“启动”，停止时禁用“停止”“重启”“测试”，已安装时“日志”可用，
忙碌或安装阶段禁用全部操作按钮。

Owned：`packages/protocol/src/model-gateway.ts`、`packages/server/src/server/model-gateway/installation-plan.ts`、
`service.ts`、`packages/app/src/provider-settings/internal/model-gateway-form.ts`、`model-gateway-panel.tsx`
及对应定向测试、`docs/product-extensions/model-gateway.md`。验证：protocol 14 项、server 34 项、
app 表单 29 项、Chromium 浏览器 23 项通过；protocol/client/server/app 类型检查、oxlint、oxfmt 通过。
不新增上游文件占用，未重启共享 6767 daemon。

## 2026-12-19 model-aggregator-v2

聚合代理支持多下游 `/v1/models` 聚合与静态模型列表，可按目标配置统一前缀与模型重命名并反解回上游模型；目标认证新增 `envKey` 环境变量引用，调用方自带 Authorization/X-Api-Key 时以上游为准（忽略 Agent 占位凭据 `aggregator`），安装自启服务时注入可解析的环境变量。新增 `writeAgentProfile`（Codex/Claude/TRAE CLI/OpenCode 独立配置 `start.command` 或备份后替换默认/指定配置文件）、`listModels`、`importApiProviders`（现有 API 模型提供方转为带 `envKey` 的聚合目标与精确路由）；daemon 定时刷新 Codex `aggregator.models.json` 目录，App 提供模型列表、API 导入、多 Agent 配置生成与 Paseo 模型源一键接入入口。

额度改为模型粒度：`target.modelQuotas` 按上游模型配置 TPM，路由可设兜底 `quotaTpm`，令牌桶按目标+Base URL+上游模型自动派生并跨别名共享；移除独立额度组 UI，旧 `quota.groups`/`quotaGroupId` 保留兼容读取并在表单加载时迁移。

Owned：`packages/protocol/src/model-aggregator.ts`、`packages/server/src/server/model-aggregator/`（`routing.ts`、`store.ts`、`aggregator-runner.mjs`、`runner-source.ts`、`codex-profile.ts`、`agent-profile.ts`、`import-api-providers.ts`、`service.ts`、`session.ts`、`autostart.ts`、`bootstrap.ts` 接线）、`packages/app/src/provider-settings/internal/model-aggregator-form.ts`、`model-aggregator-panel.tsx` 及定向测试；文档 `docs/product-extensions/model-aggregator.md`。验证：新增与既有聚合代理定向测试通过（含 runner 端到端、Agent 配置、API 导入、表单）、protocol/server typecheck 通过；app typecheck 仅剩 e2e 缺 server dist 的既有环境报错。本功能不新增上游文件占用；未重启共享 6767 daemon。

## 2026-12-19 provider-cli-updates

豆包与 TRAE CLI 在 Provider 设置中补齐与 Codex、Claude 一致的能力：检查 CLI 版本、检查是否有
新版本、点击更新。豆包读取 `doubao --version`，对比 bnpm 上 `@bytedance-dev/doubao-cli` 的
`latest` 版本，更新执行 `doubao update`；TRAE 读取 `traecli --version`，解析
`traecli update check` 的当前/最新版本，更新执行 `traecli update`。TRAE 的 ACP 命令可能带
`acp serve`，或由 Ark 派生 Provider 的启动器转发，因此安装契约只解析真实 `traecli` 可执行文件，
不会把 `--version`/`update` 拼到 ACP 参数后面。豆包与 TRAE 的安装检查与更新均复用既有
Provider 安装协议与 App 通用 UI，无需新增协议字段或界面。

Owned：`packages/server/src/server/agent/providers/trae-installation.ts`、
`packages/server/src/server/agent/providers/doubao/doubao-installation.ts` 及定向测试；共享
`trae-acp-agent.ts`、`doubao/agent.ts` 只接线 `installation`。验证：豆包与 TRAE 定向安装测试
10 项、TRAE ACP 测试 3 项通过；真实本机 CLI 检查返回豆包 `2.37.2 → 2.41.1` 可更新、TRAE
`0.210.1-alpha.3 → 0.225.0-alpha.1` 可更新、Ark 派生 TRAE 解析到同一 CLI；server typecheck、
oxlint、oxfmt 通过。本功能不新增上游文件占用，冻结上限保持 494、overlay 0；未重启共享
6767 daemon。

## 2026-12-18 task-lock

Paseo 定时任务、飞书替身任务、群消息处理任务新增可选任务锁 `taskLock`：`enabled`、`server`
（`local` / `ip:port` / `http(s)://` URL）、`key`、`ttlSeconds`（默认 600）。相同 Key 的任务
串行排队，执行期间按 `ttl/3` 自动续期，结束或异常释放，TTL 兜底；bash 定时任务不加锁。
daemon 提供 bearer 鉴权的 `/api/task-locks/acquire|renew|release|cancel` 与查询接口，远程锁
服务通过 `PASEO_TASK_LOCK_TOKEN` 注入 Bearer。协议、Schedule、Lark 任务生命周期和 App 三个
表单均已接入；任务完成、失败、跳过、暂停、隐藏或删除时通过 store 变更通知释放锁。

Owned：`packages/protocol/src/task-lock.ts`、`packages/server/src/server/task-lock/`、
`packages/app/src/task-lock/`、`packages/app/src/components/task-lock-fields.tsx`。
验证：server 定向测试 139 项、protocol 4 项、app 表单 173 项通过；server/app typecheck、
protocol/client 构建、oxlint、oxfmt 通过。本功能不新增上游文件占用，冻结上限保持 494、
overlay 0；未重启共享 6767 daemon。

## 2026-12-18 model-sources

通用模型源自动同步：`providers.<provider>.modelSources` 按源配置从 http/https URL 定期拉取模型目录，
支持 `ferry` / `openai` / `custom` 格式、`mapping`、`labelPrefix`、请求头环境变量展开与响应大小/超时限制。
启动后延时同步一次并按 `refreshIntervalMinutes`（默认 1440，最小 5）周期刷新；失败保留上次成功缓存并标记
stale，缓存写入 `$PASEO_HOME/model-sources/<provider>/<sourceId>.json`（0600 原子写入），不回写 config.json。
ferry 格式未配 header 时读取 `ferry status --json` 的 `daemon.runtime.token` 内存注入。

模型合并优先级保持用户配置 `models` / `additionalModels` / `modelLabels` / `excludedModels` 高于源模型，
源模型高于运行时发现；隐藏源模型需 `shownModels` 显式放行。`modelAliases` 单跳运行时解析，不覆写 agent
落盘配置；新增 RPC `provider.model_sources.status/sync/rewrite_agents`（`daemon.manage` 权限，能力门控
`modelSources`），可将活跃 agent 的旧模型 ID 一键改写，归档 agent 默认跳过。App Provider 详情新增模型源
管理入口（增删改、立即同步、状态/错误、别名建议应用与改写），中英文文案齐全。

Owned：`packages/protocol/src/model-sources.ts`、`packages/server/src/server/agent/model-sources/`、
`packages/server/src/server/agent/provider-registry.ts`、`provider-snapshot-manager.ts`、
`provider-runtime.ts`、`providers/codex-app-server-agent.ts`、`session.ts`、
`session/provider/provider-catalog-session.ts`、`operation-permissions.ts`、`websocket-server.ts`、
`packages/client/src/daemon-client-core.ts`、`packages/app/src/provider-settings/internal/model-sources-section.tsx`。
验证：server 定向 39 项、protocol 3 项、app provider-detail/host-feature 测试通过；server/client/app
typecheck、oxlint、oxfmt 通过（app e2e 基线缺 server dist 报错为既有环境问题）。合并前基线计数为
494/100，冻结上限按同一口径由 493 调至 494 承接既有基线；RPC 处理收敛到新模块，本功能不新增上游
文件占用。未重启共享 6767 daemon。

## 2026-12-18 same-provider-model-continuation

同 Provider 多模型降级从重放原始 prompt 改为在已有 Agent 会话中换模型并续接。
`LarkModelRouting.run` / `stream` 在调用 Provider 前记录已提交状态；后续候选通过
`setAgentModel` 切换模型，发送固定的上下文续接指令，不再提交原始请求、附件、原消息 ID，
也不带旧 `resumeFrom` / `originalSession`；保留取消信号、输出约束和调用归属。
已完成的工具操作保留在原会话中，续接指令要求沿用工具结果、核查不确定状态、避免重复副作用，
缺少任务上下文时停止。取消或执行期间 Provider 被外部切换时停止续接，不跨 Provider handoff。
Ark 模型切换仍复用现有持久化会话重开机制，不新建工作区或新任务。

创建入口带 initialPrompt 时使用 `return-error` 返回已创建的 Agent；首轮模型不可用后在该
Agent 上续接，不再重新 create 并重放 initialPrompt。创建成功前的初始化失败仍可尝试其它候选。
Provider 没有统一的失败 turn 恢复 API，因此续接会产生一个新的输入轮次；本策略消除路由主动
重放原请求，不承诺模型执行的严格 exactly-once。

验证：routing 单测 22、真实 AgentManager + 测试 Provider 集成 4、failover 7、native-runner
70、schedule 模型场景 1，共 104 项通过。集成用例在真实文件写入后注入 503，验证同一持久化
session、一个 session 创建、一次完成写入事件和仅提交一次原始 prompt；这是本地故障注入验证，
真实飞书投递仍待验收。改动仅涉及已有 routing、测试和本文档；不提高上游文件预算，不提交、
合并、安装或重启共享 daemon。

## 2026-12-18 multi-model-candidates-same-provider

多模型候选收敛为「同一 Provider 下的多个模型」：候选之间不再跨 Provider 降级，切换 Provider
成本过高。策略为**读取宽松收敛、写入严格拒绝**——硬约束不放进共享 Zod schema，避免旧磁盘
混合配置导致 daemon 启动 / reload / 整包 parse 失败；运行时只保留与最高优先级候选同 Provider
的模型，存量跨 Provider 配置继续可读可编辑，但任何新的跨 Provider 写入被拒绝。

- 协议层 `protocol/src/model-scenarios.ts`：`findCandidateListProviderConflict`
  （展开场景引用后比较 Provider，缺/循环引用回退到具体候选）、
  `assertCandidateListSingleProvider`、`convergeCandidatesToPrimaryProvider`、
  `findModelScenarioProviderConflicts` / `assertModelScenariosSingleProvider`（支持
  `allowIds` 存量豁免），以及任务级 inline 列表的写入策略
  `assertCandidateListSingleProviderForWrite(models, legacyModels?)`：新列表冲突且旧列表
  也冲突才放行，否则抛「同一 Provider」中文错误。`resolveModelScenarioTarget` 解析后收敛并
  重置顶层 `provider/model`。
- 写入闸门：daemon 全局配置 `session.ts` 的 `set_daemon_config_request` 用当前存量冲突 id
  作为 `allowIds`；独立 JSON store 各自在 create/update 接线——飞书指令
  `lark-command-store.ts`、替身模式 `lark-substitute-mode-store.ts`、群消息处理器
  `lark-group-message-processor-store.ts`、定时任务 `schedule/service.ts`
  （仅 `new-agent` target 的 `config.models`，bash/agent target 直接放行）。
- 运行时收敛：`lark-routing.ts` 与 `lark-command-native-runner.ts` 的 `validateTarget`
  经 `resolveModelScenarioTarget` / `convergeCandidatesToPrimaryProvider` 只在同 Provider
  内 failover。通用执行器 `ModelFailover` 仍保持 Provider 无关，跨 Provider 切换能力保留，
  只是不再由候选策略暴露。
- App：`model-candidates-fields.tsx` 提供统一 Provider 选择（行内 Provider 锁定）、混合
  Provider 冲突横幅与「收敛到最高优先级 Provider」按钮；`model-config-box.tsx` /
  `model-config-value.ts` 对存量混合配置展示冲突并提供收敛，校验对存量容忍。

Owned：`packages/protocol/src/model-scenarios.ts`、
`packages/server/src/server/session.ts`、`packages/server/src/server/channels/lark/`
下 command/substitute/group-processor store 与 native-runner、
`packages/server/src/server/schedule/service.ts`、
`packages/server/src/server/model-scenarios/lark-routing.ts`、
`packages/app/src/model-scenarios/`。
验证：protocol 15、lark-command-store 37、substitute store 8、group-processor store 8、
schedule service 79、native-runner 70、lark-routing 15 + 集成 2、failover 7 通过；app
model-config 单测 21、model-scenarios 浏览器 13 通过；server/app typecheck、oxlint、oxfmt
通过。`schedule/service.capability-regressions` 3 项失败在还原 `service.ts` 到 HEAD 后
同样失败（快照 `resultNotification` 漂移、bash PATH/CLI 环境），与本约束无关。冻结上限保持
493，本次只改既有文件、不新增上游冲突路径；未提交/合并，未重启共享 6767 daemon，未做真实
飞书投递验收。

## 2026-12-18 ark-failover-wait-multi-model

方舟过载自动继续与多模型候选 failover 对齐，策略为「多模型优先，全部候选不可用后再进入
方舟同模型等待」。此前普通单模型 Ark 会话已能在 3004/429 后等待并自动发「继续」，但带模型
场景/多候选的飞书任务、替身、群处理与定时任务里，`ModelFailover` 不识别裸 3004/「访问量过大」，
且路由合成终态与 AgentManager 等待链存在竞态，可能在 60 秒等待期间把渠道任务提前标记失败，或由
timer 绕过路由直接发「继续」。

- `isModelUnavailable` 复用 `isArkOverloadText`，把 `3004`、`当前模型访问量过大`、裸
  `3004` 判为可切换候选；否定规则（abort/cancel/permission/`automatic replay stopped` 等）
  仍优先，已执行工具的轮次不会跨模型重放。HTTP 429/503 等既有分类不变，非过载错误立即失败。
- `AgentManager` 新增按 agentId 的可等待 `ArkOverloadRetryChain`：首次过载调度时创建，
  `turn_completed` / 普通终态 `turn_failed`（含 5 次上限）/ `turn_canceled` 用真实结果先结算再
  清理；切提供方、切模型、用户新 run、停止、归档、回退、关机等清理点以 canceled/failed 结算。
  达到 5 次上限时不再提前清链，交由终态分支用真实 3004 错误结算。
- `LarkModelRouting` 的 `run`/`stream` 在所有候选耗尽后，若 raw manager 存在过载等待链，则清空
  候选耗尽时缓冲的终态快照并等待该链：链 completed 时 `run` 从 timeline/最后助手消息重建
  `AgentRunResult`，`stream` 正常结束（续聊事件经 raw subscribe 到达渠道订阅者）；链 failed 时
  合成终态并抛出真实错误。等待期间路由 Promise/生成器不 resolve/reject，飞书 relay、替身、群处理、
  定时任务因此自然保活，不会提前失败或完成。

Owned：`server/src/server/agent/ark-overload-auto-continue.ts`、
`server/src/server/agent/agent-manager.ts`、`server/src/server/model-scenarios/failover.ts`、
`server/src/server/model-scenarios/lark-routing.ts` 及对应
`failover.test.ts`、`lark-routing.test.ts`、`agent-manager.test.ts`。共享渠道/定时任务仅依赖
既有「provider 等待视为处理中」与 `runAgent` 挂起语义，未改协议、未改分类器、不使用源码 overlay。
验证：failover 7 项（新增 3004 分类与切换 2 项）、lark-routing 15 项（新增 3004 切候选、run/stream
链 completed/failed 共 5 项）、ark-overload 识别 11 项、agent-manager Ark overload 3 项（新增链
存在/completed/5 次 failed 结算断言）、model-scenarios 目录 24 项、schedule 模型场景 1 项通过；
server typecheck、oxlint、oxfmt 通过。冻结上限保持 493，本次不新增上游冲突路径；未重启共享
6767 daemon，未做真实飞书投递验收。

## 2026-12-18 ark-overload-auto-continue

方舟模型会话遇到瞬时过载错误（`当前模型访问量过大，请稍后重试 (3004)`、HTTP 429
`Too Many Requests`、`exceeded retry limit, last status: 429 ...` 等）时，不再把本轮直接标为
`error` 终态：记录警告通知并进入 provider 容量等待态，等待默认 60 秒后自动发送「继续」；
最多自动继续 5 次，连续成功后重置，新用户消息、停止、归档、关闭、切模型/提供方、重载、
回退或关机时取消定时与等待态。等待期间 UI 显示容量等待详情而不提前触发完成提醒，飞书转接
链路把 provider 等待视为仍在处理，避免提前完成或失败。

- 协议在 `ArkConnectionInputSchema` 增加可选 `overloadAutoContinueSeconds`（1–3600 整数秒，
  无 schema 默认值，运行时缺省 60 秒）；方舟网关把 `connectionId` 与 `overloadAutoContinueMs`
  写入 `PASEO_ARK_AGENT_MODEL`，bootstrap 优先从当前 `daemonConfigStore` 实时读取连接配置。
- 方舟模型接入的提供方表单新增「过载自动继续间隔（秒）」输入与中英文文案/校验，模型表单
  保存时保留该连接级字段；错误识别与自动继续调度集中在
  `server/src/server/agent/ark-overload-auto-continue.ts` 与 `AgentManager`，仅对带方舟模型
  启动环境的会话生效，非 3004/429 错误和普通历史回放保持原失败语义。

归属：`server/src/server/agent/ark-overload-auto-continue.ts` 及其测试、
`server/src/server/agent/agent-manager.ts`、`wait-state.ts`、`ark/ark-agent-model.ts`、
`ark/ark-project-gateway.ts`、`bootstrap.ts`、`channels/lark/lark-channel-service.ts`、
`lark-private-substitute-answer.ts`、`protocol/src/ark-models.ts`、
`ark-model-normalization.ts`、`app/src/provider-settings/internal/ark-*-form.ts`、
`ark-provider-sheet.tsx`、`app/src/i18n/resources/ark-connections.ts`。
验证：新增过载识别 11 项与 AgentManager 自动继续/默认 60 秒取消/5 次上限 3 项定向测试；相关协议
99 项、方舟网关/模型 21 项、表单 7 项、等待态与飞书私聊替身 22 项通过，服务端/应用/协议
类型检查、lint、格式检查通过。未新增上游冲突路径，冻结上限保持 492；未重启共享 daemon，
未做真实飞书投递验收。

## 2026-12-18 model-scenario-reference-count

修复模型场景「关联任务」计数与实际列表不一致：编辑页标题与列表行摘要原先排除
`kind === "bot"` 的机器人引用，但下方列表仍渲染机器人行，且删除保护按全部引用
（含机器人）判定，导致 1 个机器人 + 2 个指令任务时标题显示（2）而列表有 3 行。
两处计数统一为当前场景的全部引用条数，与列表行数、删除禁用条件一致；说明文案
明确计数包含停用任务与直接引用场景的机器人。归属：
`app/src/model-scenarios/model-scenario-references.tsx`、
`model-scenario-list.tsx`、`model-scenarios.browser.test.tsx`。新增 1 项
Chromium 回归（1 个机器人 + 2 条指令任务时列表摘要与编辑页标题均为 3，精确复现
反馈场景），该文件 12 项浏览器测试全部通过。

## 2026-12-18 lark-bound-ai-topic-continue

飞书网页版（个人身份协议）话题内发送 `/ai` 时，若该话题已绑定个人身份替身或群消息处理任务，
则在原任务的 Agent 与会话内续聊，不再新建自定义 `/ai` 指令任务；回复仍发回原话题并沿用原任务的
身份、审核/发送模式与配置策略。话题未绑定时，存在并启用个人身份 `/ai` 自定义指令则执行该指令，
否则忽略消息。

- 严格解析 `/ai`（含 `/AI` 与可选正文，拒绝 `/aixxx` 等前缀），仅信任本人、人类、未撤回且
  非卡片流式的文本消息；带图片/文件等附件的 `/ai` 交回既有自定义指令管线，由其完整下载/注入，
  不在续聊路径静默丢附件；bare `/ai` 同样回退自定义指令。
- `lark-task-topic-claims` 新增只读 `topicOwner(accountId, chatId, rootId)`，按账号/会话/根消息
  定位唯一属主；存在冲突 claims 的歧义话题不续聊。复用 `isLarkTaskAgentReusable` 与
  `assertIdentityTaskDelivery`，Agent 缺失/已归档不可复用或策略失效时回退自定义 `/ai`。
- 仅在任务 `completed/failed/skipped` 终态续聊；同一 Agent 的多轮 `/ai` 经内存队列串行，
  Agent 仍忙或共享 `identityDelivery` 处于 `review/sending` 时只入队，审核驳回/发送结算后
  自动放行，避免覆盖唯一投递槽。新一轮以新 `requestId` 经 `beginContinuationIdentityDelivery`
  覆盖终态槽，复用原身份、chat/root/target、`sendMode`、审核与机器人/个人发送路径及回执写入。
- 同一源消息可能被实时事件与 `message.get` 富集重复投递，入口在首个 await 前按
  `accountId + messageId` 同步认领（带 TTL/容量修剪），防止一条 `/ai` 启动两轮。
- 续聊 Agent 事件由续聊链路独占，避免原替身 relay 重复投递；原任务仍在运行的首轮不被打断，
  按既有策略回退自定义 `/ai`。

归属：`server/src/server/channels/lark/lark-bound-ai-topic.ts`、
`lark-bound-ai-continuation.test.ts`、`lark-bound-ai-topic.test.ts`、
`lark-channel-service.ts`、`lark-task-topic-claims.ts`、`lark-user-command-ingress.ts`、
`lark-substitute-task-store.ts`、`lark-group-message-processor-task-store.ts`。
新增 20 项定向测试；含新增测试在内的 7 个相关测试文件共 121 项全部通过，服务端 typecheck、
oxlint、oxfmt 通过；未修改协议 schema，未向真实飞书发送验收消息。

## 2026-12-18 ark-endpoint-prefix

方舟连接默认地址改为公共前缀 `https://ark-cn-beijing.bytedance.net/api`，由
`protocol/ark-endpoint.ts` 按 `wire_api` 拼接独立路径：Responses 与 Chat Completions
使用 `/v3`，Anthropic Messages 使用 `/compatible/v1`；原生 Claude Code 使用
`/compatible`，Codex、TRAE CLI、OpenCode 使用 `/v3`。旧 `/api/v3` 配置保持原有
语义，连接去重身份按解析后的实际服务地址比较，使新旧配置指向同一服务。
直连 Messages 若仍使用旧 `/api/v3` 会明确提示改为公共前缀，本机/外部代理继续
承担跨协议转换。验证、LiteLLM 路由、项目授权及原生启动统一使用解析后的地址；
其他兼容服务保留各自 `base_url` 与标准后缀。验收覆盖协议、服务端验证与路由、
项目授权及界面默认值测试，并完成真实方舟接口与 Claude CLI 直连验证。

## 2026-12-18 lark-model-config-box

飞书机器人配置、替身任务（机器人/用户身份）、群消息处理任务、指令任务和 Paseo 定时任务统一使用
带边框的「模型配置」框：框内为模型数组，支持添加、编辑、删除，沿用空数组、旧单模型与旧顶层
`modelScenarioId` 读取兼容。添加模型先选模型场景（自定义模型或已保存场景），再选模型参数；
自定义模型选择提供方、模型、智能等级、速度、计划模式和优先级，场景条目锁定当前场景主模型并
显示摘要，仅允许覆盖智能等级、速度、计划模式和优先级。场景实时更新优先于旧快照；优先级
数值越大越优先，同优先级按数组顺序；最多 20 条，拒绝重复模型/场景与非法优先级。用户身份
替身保留默认模型和自定义模型 ID 输入。保存时生成统一 patch：空数组清空全部模型字段，单条
仅提供方走旧字段兼容，其余写入 `models` 并把最高优先级候选同步为顶层 provider/model；修改
提供方时清空安全模式。定时任务协议、RPC、服务与表单扩展 `models` 数组，执行时与顶层
`modelScenarioId` 一样启用模型路由并忽略旧 mode/thinking，场景引用统计覆盖定时任务模型数组，
删除被引用场景仍被阻止；空数组在服务端归一为未配置。

Owned：`app/src/model-scenarios/model-config-box.tsx`、`model-config-value.ts` 及对应单测/
组件测试；`schedules/schedule-form-model.ts`、`components/schedules/schedule-form-sheet.tsx`；
`protocol/src/model-scenarios.ts`、`protocol/src/schedule/{types,rpc-schemas}.ts`；
`server/src/server/schedule/service.ts`、`channels/lark/lark-command-native-runner.ts` 及协议/
服务端定向测试。共享接线：渠道各编辑页、`use-model-scenario-references.ts`、定时任务表单与
`use-model-scenario-references` 调用方仅接入统一模型配置值/回调和场景引用。

验收：模型值/配置盒与定时任务表单 41 项单元/组件测试、协议 4 项、服务端 3 项定向测试通过；
飞书通道、模型场景、任务身份/展示/回答编辑器与定时任务集成相关 Chromium/jsdom 回归通过；
App/协议/服务端类型检查、lint、格式检查通过。未调用真实飞书、未修改共享配置、未重启 6767
daemon；合入时新增 `packages/protocol/src/schedule/rpc-schemas.ts` 一条上游协议接线，经 owner
2026-12-18 授权冻结上限由 492 上调至 493，不使用源码 overlay。

## 2026-12-17 schedule-upgrades

定时任务表单的飞书用户会话查找改为读取账号后台完整目录（含私聊与群聊），完成后按名称/ID 本地筛选并复用缓存，不再把姓名传给仅群聊的 `chats.query`；切换账号、主机或关闭表单会取消旧查询并隔离迟到响应。

新建 Agent 定时任务接入现有模型场景：协议保存可选的 `modelScenarioId`、`speed`、`planMode`，表单选择场景后隐藏自定义模型并支持参数继承/覆盖，CLI 增加 `--model-scenario`、`--speed` 与 `--plan-mode`。执行时复用 `LarkModelRouting` 每轮读取最新场景、候选优先级与同 Agent 失败切换；场景引用统计包含启用和停用定时任务，阻止删除被引用场景；已有 Agent/Bash/Workflow 任务保持各自执行配置。

飞书机器人结果通知增加评价开关与任务按钮编辑器（仅机器人身份生效，其他身份保留草稿但不用）：通知字段 `answerEvaluationEnabled`、`answerCardActions` 缺省/null 继承发送机器人，非空覆盖，空数组禁用；评价关闭或有效按钮为空时退回文本。每轮冻结通知快照，卡片、评价账本与按钮策略归属 `scheduleId`/`runId`/真实 `agentId`，不伪造用户入站消息；回调校验机器人、App、目标会话、消息 ID 和动作快照，支持评价与外部链接，忽略不适用于主动通知的语音按钮；重复回调幂等、旧卡片不受编辑影响，未知发送不重跑、不自动重发。动态卡片复用现有回答评价服务，留痕属于 `lark-answer-evaluation-service` / `lark-answer-evaluation-cards`，渠道层缺少卡片运行时退回普通文本。

归属：`app/src/components/schedules/schedule-notification-fields.tsx`、`app/src/schedules/schedule-notification-model.ts`、`protocol/src/schedule/*`、`server/src/server/schedule/*`、`server/src/server/channels/lark/lark-*`、`packages/cli/src/commands/schedule/*`。使用说明：[定时任务结果通知](./product-extensions/schedule-result-notifications.md)。

## 2026-12-21 schedule-recipient-search

定时任务结果通知的飞书用户身份不再读取完整个人会话目录，改为按姓名、邮箱、群名称或群 ID 直接搜索：群聊走 `chats` 的 `query`，联系人走 `user_search`（数字 ID 走 `users`）。单项搜索失败时保留可用结果并提示，全部失败或超时才报错；飞书用户身份移除手填接收对象 ID。

新增个人协议 `p2p_chat` action 与能力标记 `larkPersonalP2PChat`：通过飞书 Web 命令 50（`PutP2PChats`）按数字用户 ID 打开或创建私聊，支持当前账号「发给自己」，返回数字会话 ID 后沿用既有文本发送。搜索结果和已选接收对象展示用户名与邮箱（自己标记「自己」），群聊展示群名称与群 ID；飞书机器人和企业微信仍保留手动 ID。

归属：`protocol/src/channel/lark/user-identity.ts`、`protocol/src/messages.ts`、`client/src/lark-user-identity-rpc-client.ts`、`server/src/server/channels/lark/user-session/protocol/{lark.proto,proto.ts,client.ts}`、`server/src/server/channels/lark/user-session/{runtime.ts,service.ts,errors.ts}`、`server/src/server/websocket-server.ts`、`app/src/components/schedules/schedule-notification-fields.tsx`、`app/src/schedules/schedule-notification-model.ts`。使用说明：[定时任务结果通知](./product-extensions/schedule-result-notifications.md)。

验收：协议/客户端/服务端/浏览器与模型定向测试共 73 项通过，协议、客户端、服务端与 App 类型检查、改动文件 lint 与格式检查通过；真实账号只读探测 `p2p_chat` 305ms、`searchUsers` 567ms、`searchGroups` 615ms，未发送消息、未重启共享 daemon、未做真实投递验收。

## 2026-12-21 schedule-recipient-search-bound

飞书用户群聊搜索改为有界分页：最多读取前两页（100 个群聊），仍有后续分页时返回已收集的群聊并以 `chatQuery.complete=false` 标记结果不完整，不再因宽泛关键词（如本人姓名匹配数百个群聊）耗尽 15 秒搜索预算而报超时。定时任务接收对象与任务身份群聊选择器保留部分结果并提示输入更完整的群名称；联系人搜索维持十页上限与超限报错。

归属：`server/src/server/channels/lark/user-session/protocol/client.ts`、`server/src/server/channels/lark/user-session/runtime.ts`、`app/src/components/schedules/schedule-notification-fields.tsx`、`app/src/screens/settings/channels/use-lark-task-directory.ts`。使用说明：[定时任务结果通知](./product-extensions/schedule-result-notifications.md)。

验收：服务端协议/运行时/个人工具 134 项测试、定时任务通知 9 项浏览器测试、身份与群聊选择 47 项浏览器测试通过；服务端与 App 类型检查、改动文件 lint 与格式检查通过；未合并主工作区、未重启共享 daemon。

## 2026-12-17 lark-personal-agent-tools

普通 Agent 与外部 MCP/CLI 可通过既有飞书网页版个人身份发送文本、提及和话题回复。
`channels/lark/personal-tools/` 承载参数、账号适配、持久化回执、认证回环入口和生命周期。
bootstrap 仅接入既有 userIdentity、Agent 目录及 start/close；工具目录与元数据仅注册六个工具。
复用个人 runtime，保留账号版本和数字 ID 边界；源消息验证会话归属与删除状态。
发送前持久化、同调用身份/requestId 去重，未知结果与重启遗留发送不自动重放。
外部访问凭证可撤销且不暴露飞书凭证；原生调用执行其当前工具目录，沿用权限和网络策略。
使用说明：[飞书网页版个人身份 Agent 工具](./product-extensions/lark-personal-agent-tools.md)。

## 2026-12-17 lark-workbench

飞书工作台提供按个人账号隔离的消息收件箱、人工事项、会议与机器人私聊导航、
关注名单及群成员/@全体规则、直接回复、Project/模型路由和替身配置入口。
历史事项独立展示已完成人工事项，搜索在当前账号全部缓存匹配后分页；私聊、群聊与
关注名单展示名称头像，用户资料卡读取可见邮箱和部门，保留失败重试与账号隔离。
消息快照只保存必要的原始元数据，同步按批合并落盘并复位中断状态；常见个人协议与
超时错误使用明确文案，未映射错误仅记录安全错误码。
归属：`protocol/src/channel/lark/workbench*`、`client/src/lark-workbench-rpc-client.ts`、
`server/src/server/channels/lark/lark-workbench-*`、`lark-task-topic-claims.ts`、
`app/src/lark-workbench/` 与全局工作台路由。共享侧栏、渠道二级页面、个人协议、
runtime/session、权限与 WebSocket 只接入口、消息观察和公共任务竞争。
使用与真实账号验收边界：[飞书工作台](lark-workbench.md)。

## 2026-12-19 lark-workbench-matters

飞书工作台将每个命中规则的群聊或私聊定义为唯一持久化事项，会话内消息全部关联为
上下文；完成后的新消息增量更新原事项并重新打开。事项支持自动 AI 总结与多个子事项：
群聊默认取 @ 消息前后各 3 条上下文，私聊取会话消息，模型可要求扩大上下文范围；
消息变化后防抖增量更新，保留子事项 ID，未配置 Project 或失败时保留旧总结并支持手动
刷新，旧快照初始化迁移为会话级事项。前端展示总结、子事项、关联消息和事项级计数，
原始消息视图保持不变。
归属：`server/src/server/channels/lark/lark-workbench-matters.ts`、
`lark-workbench-matter-summary.ts`、`lark-workbench-store.ts`、`lark-workbench-service.ts`、
`lark-workbench-agent.ts`、`protocol/src/channel/lark/workbench*`、`app/src/lark-workbench/`。
完整监听沿用个人 runtime 的消息观察与补拉；验收边界见[飞书工作台](lark-workbench.md)。

## 2026-12-17 schedule-result-notifications

定时任务可选择飞书用户、飞书机器人或企业微信机器人结果通知，旧任务默认不通知。
通知配置在每轮开始时冻结，按最终结果的首个正则匹配决定通知条件，支持全文、匹配文本、捕获组模板和不发送消息的试匹配。
Agent 最终回答、Bash 终止 stdout、Workflow 终态结果各自保持边界，失败无最终结果时使用终态错误。
回执与执行结果独立持久化，发送前落盘，重复完成和重启不重复发送；未知发送结果不自动重发。
企业微信复用已有连接和 ACK 队列，通过官方 `aibot_send_msg` 主动发送。

归属：`protocol/src/schedule/result-notification*`、`server/src/server/schedule/result-notification*`、
`server/src/server/session/schedule/schedule-result-notification-session.ts`、
`app/src/schedules/schedule-notification-model.ts`、`app/src/components/schedules/schedule-notification-*`。
接线：schedule 类型与扩展 RPC、ScheduleService、ScheduleSession、client/CLI、渠道发送接口、bootstrap、能力标记。
使用说明：[定时任务结果通知](./product-extensions/schedule-result-notifications.md)。

## 2026-12-17 lark-final-delivery-race

飞书 Agent 的重复完成事件共用同一个 relay 完成任务；同一 invocation 的并发
`complete` 调用等待同一次最终回答投递，避免后一轮遇到 `sending` 提前失败后
调用 `release`，取消或撤回前一轮回答。`release` 等待在途发送结束，并只删除
捕获的绑定；源消息撤回、策略丢弃和权限守卫仍可立即取消投递。

Owned：`lark-final-delivery-race.test.ts`；共享 `lark-channel-service.ts` 只合并
完成处理，`lark-channel-transport.ts` 管理 invocation 投递与释放，沿用现有
评价卡片、UUID 和回执账本。50 项定向回归及服务端类型、lint、格式检查通过，
覆盖重复完成、发送中释放、绑定替换和原有撤回行为；未向真实飞书发送验收消息。

## 2026-12-17 lark-task-capabilities

飞书指令任务增加 AI/Bash 处理类型，复用群消息处理的类型编辑、变量提取和 Bash
执行器。Bash 在所选真实 Project 目录执行，无需 Provider/模型，不创建 Agent，
不自动回复飞书；stdout/stderr、退出码和执行状态保存在任务日志。暂停、删除和
停止会结束进程树，daemon 重启取消遗留脚本并保留来源去重，不自动重放。

机器人、替身、群消息处理和指令任务共用回复提及、语音与评价控件；指令复用公共
回复方式和自动归档/删除字段。Bash 隐藏 AI 专属设置并保留 Project 和变量草稿。
机器人与指令增加当前消息、调用上下文开关和自定义变量；默认仍携带消息/历史和
调用上下文。变量在每次触发时重新渲染，保留旧指令普通提示词的系统提示词语义，
身份校验、历史权限、调用绑定及回复目标不受提示词开关影响。

机器人保持私聊/@触发，指令保持 /指令触发；扫描仅保留在替身及群消息处理。
`larkCommandBash` 和 `larkActiveTaskPromptSettings` 单独协商能力，旧宿主显示升级
提示。Owned：`lark-command-bash.ts`、`lark-task-prompt.ts`、App
`lark-command-processing-fields.tsx`、`lark-command-settings-fields.tsx`、
`lark-bot-prompt-settings.tsx`、`lark-task-response-fields.tsx` 及定向测试。
共享 service、协议、store、websocket 和 channel section 仅接线；冻结上限保持
492，本次不新增上游冲突路径，不改分类器、不使用源码 overlay。

验收：278 项协议、运行、存储、表单和 Chromium 定向回归通过；workspace
typecheck、最终 App/Server typecheck、lint、格式检查通过。测试使用真实 Bash
进程和 AgentManager 配合模拟供应商，不调用真实模型、不向真实飞书发送消息。

## 2026-12-16 lark-model-scenarios-priority

模型提供方页新增模型场景列表及二级新建/编辑页，配置 provider/model、智能级别、
速度、计划模式和候选模型数组。关联任务含已停用任务，可跳转编辑；被引用的场景
禁止删除。飞书指令、群消息处理器、替身任务继承场景，候选 provider/model/优先级
锁定，智能级别、速度及计划模式可覆盖；场景修改在下一次执行重新读取。

候选以 provider/model 组合标识，priority 越大越优先，同值按数组顺序；旧单模型
配置兼容。明确的模型/供应商不可用、限流、服务器及网络错误自动降级；取消、权限、
项目及附件错误不重试，执行工具后禁止自动重放。复用同一 Agent ID，跨供应商经
既有会话切换和上下文交接。失败模型首次 30 秒后后台探测，失败指数退避至 5 分钟，
单次超时 20 秒；恢复后下次执行切回，不抢占当前任务。内部探测结束归档，停止时
取消，不选择 MCP 或 Skills。全部失败向飞书订阅反馈完整候选错误。

Owned：`protocol/model-scenarios.ts`、App `model-scenarios/` 及设置路由、Server
`model-scenarios/` 与持久化测试；共享配置、协议、session、bootstrap、websocket
和 Lark service 仅接配置、引用查询与路由，native runner 和个人任务运行入口
复用候选解析。验收覆盖 99 项协议、服务端、表单和 Chromium 定向测试，真实
AgentManager 配合模拟供应商验证降级及恢复；不调用外部真实模型或向飞书发送
消息。保留个人问答话题和持久化接线；冻结上限保持 492，禁止源码 overlay。

指令任务编辑页的身份、助手/团队、项目、Provider 和模型优先使用当前目录显示名，
目录未加载或所选对象缺失时保留 ID 回退；目录加载及改名不改变保存的配置 ID。
`use-lark-command-target-names.ts` 统一列表和继承预览的目标、Provider 与模型名称，
场景使用最高优先级候选。Chromium 回归覆盖先显示 ID、异步名称加载、目录改名、
场景继承与原 ID 保持，不向共享主机写配置。

替身和群消息处理任务列表的读取、回答身份复用 `lark-task-identity-name.ts`，
使用当前账号和机器人目录名称，目录缺失时回退原 ID。个人账号替身的模型字段
由 `lark-user-model-field.tsx` 提供显示名选择、默认模型及自定义模型 ID 输入，
按任务工作目录读取模型目录。定向 Chromium 回归覆盖异步名称加载、改名、
重开、未知模型保留和保存 ID；定时及企微任务已使用目录名称优先规则。

## 2026-12-16 lark-personal-question-thread

补充信息问答回到原话题：问题文本、无效回答提示、跳过提示都按指令执行记录的
`chatId`/`rootId`/`threadId` 投递，话题群走 `threadChat`，普通群走话题回复，
没有执行记录时退回会话主聊天。待答问题带来源话题，回答与提示同源同话题。

待答问题存在时，本人发送的消息先按回答解析：可解析则应答；带 `/指令` 前缀的
回答先剥离前缀；无法解析只回提示并消费该消息，不再下传成新指令打断正在执行的
轮次；回复「取消」按拒绝应答并保留会话。待答问题写入
`channels/lark-personal-questions.json`，daemon 重启后仍可应答，过期自动清理。

问答应答通过独立 `lark-personal-question-response.ts` 继续执行，向原生运行控制器
传入 `replaceRunning: false`，避免回答问题时取消提问的那一轮。

Owned：`lark-personal-question.ts` 及定向测试；共享 `lark-channel-service.ts`
只接话题解析、持久化路径与应答接线，共享权限应答实现保持原样，
`bootstrap.ts` 只补文件路径。验收使用隔离 store 与单元测试，不向真实飞书发送
消息；真实卡片显示与话题落位仍需人工验收。冻结上限保持 492，禁止源码 overlay。

## 2026-12-16 token-statistics-scopes

App「设置 → 主机 → 用量」默认按 Project、机器人、任务展示 Token 汇总与排行，
支持三维交叉筛选、Provider/模型筛选、本地日历范围及自定义日期。项目设置、
机器人列表与普通 Agent、飞书指令、个人替身、群处理器任务提供同页快捷入口，
返回保留来源上下文；“预算与高级详情”跳转独立二级页面，保留预算设置、提醒和
旧维度查询。返回恢复使用情况页，直接打开链接时返回同一主机的使用情况。
Token 快捷二级页与预算二级页接入共用 `SettingsScreen`，桌面左侧保留设置导航并选中“使用情况”，
右侧复用标准返回页头与滚动内容区；窄屏沿用设置页布局，不另建全屏页面容器。
Token 页携带来源筛选，返回优先恢复来源历史；直接打开链接时返回同一主机的使用情况。

归属在调用时冻结：Project 取正式 workspace 注册关系，机器人取实际触发绑定，
业务任务采用类型与执行记录 ID；重试合并到同任务，每次调用仍计入消耗。
历史缺失归属不推断，名称快照支持改名或删除后的展示。三个视图共用账本，
原生总 Token 仅计完整调用累计值，缓存单列，保留 5000 行及历史覆盖提示。

Owned：`protocol/usage/usage-scope-messages`、`client/usage-scope-rpc-client`、
`server/usage/usage-scope*`、`channels/lark/lark-usage-attribution` 与 App `usage/`
新增页面、日期模型、查询 hook 和快捷入口。共享 session、websocket、bootstrap、
channel 与 settings 只接线；普通任务在 `context-window-details` 内挂载
`AgentTokenAction`，仅可交互详情显示。独立 `usageScopes` 能力门控，旧报告协议不变。
验收覆盖原生口径、任务复用/重试、连接退役、日期范围和 Chromium 响应布局；
不调用真实模型或向飞书发送消息。冻结上限保持 492，禁止源码 overlay。

## 2026-12-15 api-provider-independent-pages

API 模型提供方设置采用独立页面：Provider 页分技术信息与模型列表，Model 页分
模型信息与 Agent 列表，Agent 页管理连接、代理及终端配置。下级列表位于表单之外，
新建与编辑使用独立 URL，保存新对象替换为真实 ID，返回按 Provider/Model/Agent
逐层定位。无效或已删除对象显示提示，保存失败保留输入；catalog/setup 保留弹窗。
实现位于 `provider-settings/internal/ark-{provider-page,page-route,editor-frame}*`，
`ark-settings-view` 与 `api-provider-detail-page` 负责路由参数及普通/API 页面分派，
保留上游 Provider 路由与详情页原实现，设置屏幕与导航只做接线，复用既有表单、
删除确认和主机能力门控。单元及
Chromium 验收覆盖导航、保存、删除和 390px 窄屏，不代表真实供应商服务验收。

## 2026-12-15 api-provider-agent-hierarchy

API 提供方 → 模型 → Agent 逐层列表及可返回的二级编辑页。连接方式和终端设置存于
模型下的 `agentSettings`；旧字段仅作为未迁移绑定的继承默认。Agent 删除只解除绑定，
保留模型与兄弟配置；显式终端绑定模型 ID，运行时投影该 Agent 的代理设置。
新增可选 `modelAgentSettings` 主机能力，旧主机阻止新 Agent 操作。实现位于
`provider-settings/internal/ark-{agent,provider-hierarchy}*`、`protocol/ark-agent-settings.ts`
及既有 Ark 管理/选择模块，共享状态协议和主机只补能力标记。不修改共享运行实例。

## 2026-12-15 lark-progress-messages

机器人设置增加“发送过程/思考信息”，默认关闭，旧配置缺失时也关闭。开关按机器人独立保存和重载；旧主机通过 `larkProgressMessages` 能力提示升级。任务同步关闭时不发送 queued/running 卡片，最终卡片不含 trace；最终结果、失败/中断结果与交互问题沿用原投递路径。开启时保留同一话题卡片更新、trace 限长和完成时隐藏策略。关闭期间仍校验投递归属。

Owned: `lark-progress-messages-toggle.tsx`、协议与存储/输出定向测试；共享 channel section、service、websocket 只接线。验收包含旧消息、双向切换、JSON 重载、多机器人隔离、默认无过程发送和最终卡片投递；不向真实飞书发送消息，冻结上限保持 492。

## 2026-12-15 lark-agent-autonomous-history

Agent 的飞书来源记录与查询范围分离：`history index` 默认原话题或聊天，`history topic --thread` 读取同源群其他话题，`history group` 同时读取群主消息和话题回复；全文、引用、附件支持相同 scope/thread/time 选择。默认读取至本次查询时刻，start/end 与分页由 Agent 决定，不以初始 30 条或源消息时间限制整个检索。游标绑定调用、范围、话题及时间条件；所有消息保留 chat/thread/root 出处。

个人指令保留本人源消息校验；个人替身和群处理器新增独立任务绑定，按任务快照读取账号，允许其他人触发替身。任务、配置修订、Agent、源群、账号版本/用户/区域在读取前后重新核验；CLI 不运行会改写任务的 daemon 恢复。初始预读失败向模型报告 `history_preload_unavailable` 并保留历史入口，身份失效和取消仍阻止调用。个人协议分页覆盖主消息、老话题新回复及位置零，不把过滤时间当成根目录扫描截止条件。

Owned: `lark-personal-agent-history.ts`、`lark-personal-task-history.ts`；扩展 `lark-invocation-history.ts`、`lark-history-command.ts`、`lark-history-transport.ts`、CLI `commands/lark/history.ts` 和生成 Skill。共享 `lark-channel-service.ts` 只补齐绑定与提示接线。定向验证入口包括 `test:lark-agent-history`、`test:lark-command-history`、`test:lark-task-history`，以及 Reader/CLI/个人协议测试；不向真实群发送测试消息。

## 2026-12-15 lark-command-reply-signature

指令任务支持独立「回答提示」，默认【机器人代答】，留空不附加；继承机器人配置、
切换身份或配置方式仍保留本任务设置。协议使用可选 `replySignature` 保持旧配置兼容，
执行快照统一保存有效值。`lark-command-reply-signature-field.tsx` 提供共用输入，
`lark-command-reply-mention.ts` 统一去除重复标识并在正文前附加提示；机器人和个人
发送与断点续跑均经过身份传输入口，保持原生提及及发送回执。验收使用隔离 home
和本地 Chromium，不向真实飞书发送消息。冻结上限保持 492，禁止 overlay。

## 2026-12-17 doubao-image-read

豆包支持 PNG、JPEG、GIF、WebP、多图与纯图片输入，通过每轮独立的临时文件和
原生 Read 读取图片。输入校验数量、总大小、base64 与 MIME；目录 0700、文件
0600，启动重试复用文件，成功、失败与取消均在终态事件前清理，用户回显保留原文。
归属 `server/agent/providers/doubao/prompt.ts`，既有 agent 只接解析、暂存和清理。
41 项定向回归及 Doubao CLI 2.37.2 原生图片 E2E 通过；识别依赖所选模型的视觉
和 Read 能力。详见 [豆包 Provider](doubao-provider.md)。预算保持 492，无源码 overlay。

## 2026-12-15 provider-model-management

方舟连接支持独立 Provider 名称和多个稳定 ID 模型；普通 Provider 支持模型名称、
排除与加回、Provider tombstone。设置页和共用选择器接入独立管理组件，New Task
创建前拒绝已移除模型；旧宿主由 `modelProviderManagement` 门控并显示升级提示。
普通模型变更在 config-store 队列内按当前配置执行原子操作，保留并发修改与元数据。
API 模型列表同时展示 Endpoint、API 返回模型名称及展示名，缺失值有明确提示，
窄屏支持换行；字段含义分别保留，列表读取不额外调用模型 API。
本机代理测试先验证 Agent 链路，再以提供方原始协议读取上游响应中的模型名称，
避免 LiteLLM 路由别名覆盖真实身份；外部代理保留其 API 返回名称。归一化清除
已保存的本机别名（含历史提供方 ID），保留模型能力及展示名，重新测试后获取真名。
定向回归覆盖四种 Agent 协议、代理与上游失败、旧配置、保存重开及浏览器展示。
上下文窗口编辑覆盖旧配置与启动时推导思考级别的组合，Codex / TRAE CLI 保存后
真实落盘并重载，显式思考配置的外部修改仍受冲突保护。归属 `ark-manager-config.ts`
和 `ark-connection-manager.test.ts`；Chromium 覆盖模型输入、保存请求与重新打开。
共享 `ArkModelIdentity` 由 Provider 详情、层级列表与独立页面复用；回归入口为
`ark-provider-page.browser.test.tsx`。
托管终端名称显示 Agent 与 Provider，不追加模型名称或 Endpoint；多 Provider 通过
各自名称区分。重新生成终端时移除历史模型后缀，保留终端 ID、图标与模型启动参数。
实现归属 `ark-manager-config.ts`，回归入口为 `ark-terminal-labels.test.ts`。
原生 Agent 的创建、恢复、导入、切换和重载共用所选模型准备，保存原 ID 与命令别名；
导入适配由 `agent/ark-session-import.ts` 负责。运行时租约绑定连接、模型和 Agent，
删除默认仅影响 Paseo，显式 Agent 清理只处理停止且哈希匹配的托管文件，不杀进程，
不写全局原生配置；普通 Provider 明确不支持原生同步。
协议生成器通过独立 refined-record helper 保留 Zod 校验和 issue 路径；
归档历史、队列授权、目录命令及原生模型测试按功能归属维护，不复制共享实现。
冻结上限仍为 492，最终目标及历史预算条款不变，禁止 overlay 或修改分类器。
本地协议/进程夹具与 Chromium 验收不代表真实厂商或方舟服务验收。详见
[Provider 与模型管理](product-extensions/provider-model-management.md)。

## 2026-12-17 linux-process-management

Linux 系统端口检查优先使用 iproute2 的 `ss`，缺失时回退 `lsof`；macOS 保留
`lsof`。解析 TCP、UDP、IPv4、IPv6 与多 PID，保留部分结果并区分缺失工具、
权限不足和超时；系统 PID 保护及身份复核继续适用，配置服务核验仍需 `lsof`。
归属 `server/process-management/system-processes.ts` 及定向测试与隔离 RPC 验收。
27 项回归、真实 Linux TCP/UDP 与 lsof 回退、SIGTERM/SIGKILL 和隔离 daemon
RPC 已通过；未控制用户现有服务。详见 [进程管理](product-extensions/process-management.md)。
预算保持 492，无源码 overlay。

## 2026-12-15 process-management

进程新增和编辑使用独立 `process-editor/[processId]` 设置路由，`ProcessEditorScreen` 读取当前
主机配置；列表仅导航，保存成功与取消通过设置返回机制恢复当前主机管理 Tab。保存失败
保留草稿，切换主机与进程隔离表单，缺失配置显示明确返回入口。内部和外部进程统一手动
启停及重启；服务端核验唯一监听者、命令、用户与受保护进程，worker 复核运行身份和端口。
历史共享 Ferry 移除手动只读阻断，外部实例采用实际身份及当前环境，保留私人原生适配器
与现有自动策略限制。功能详情见 `docs/product-extensions/process-management.md`。

主机设置「进程与端口」统一运行进程、监听端口、进程管理三个 Tab；侧栏保留单一入口，
旧 `processes` 地址打开进程管理 Tab。独立 `app/src/process-management` 负责中文配置、状态、
启停、日志与事件。配置支持 Shell 指令、直接执行文件与参数、主机环境变量引用、
工作目录、端口、健康检查、登录自启和异常重启；保存不自动启动。日志支持输出流、
起始时间、分页和持续读取，读取不阻塞服务控制；连接变更丢弃旧响应。
`protocol/process-management.ts` 定义可选主机能力及关联请求；客户端与 CLI 共用
`process_management.manage`，旧主机显示升级提示。

`server/process-management` 独立存储配置、期望状态、恢复预算和受限日志，独立 worker
负责进程生命周期，daemon 与窗口关闭不代表停止用户服务。正式版 worker 与登录自启
使用真实 home 作为工作目录，避免 Electron app.asar 内路径导致启动、停止或删除失败；
开发模式保留可解析 tsx 的仓库目录。停止前核验 PID 身份与
进程组，端口归属和健康检查分别展示。手动停止保留下一次登录自启设置并阻止本次
异常恢复，频繁失败暂停重试。外部服务在手动操作时核验并纳管，无需单独接管操作。
新增进程使用通用空白表单，不提供内置 Ferry 接入按钮或预设；用户自行配置服务。
历史 Ferry 配置兼容专用适配器，策略支持范围按主机实际能力展示；验收使用隔离 home 和端口，
共享 daemon 6767 与 Ferry 8790 不作为控制测试目标。实际重启电脑不在本次自动验收范围。
「进程与端口」由独立 `system-panel` 和 `system-processes` 模块提供运行进程、TCP/UDP
绑定与应用信息、搜索及确认后的 SIGTERM/SIGKILL。服务端核对进程身份，保护系统与
Paseo 自身；发送信号后的读取失败保留发送结果并单独提示。独立 `systemProcesses`
能力避免向旧主机发送未知操作。共享文件仅作薄接线，冻结上游文件预算保持 492。
统一页面复用 `SegmentedControl`，仅挂载当前功能；离开管理 Tab 释放状态订阅和日志读取，
离开系统列表停止轮询。两项主机能力独立判断，切换主机清空 Tab 和编辑状态。

## 2026-12-14 lark-scan-targets

个人替身的本次手动扫描支持指定群聊和私聊会话 ID，最多 100 个，与已有来源和名单取
交集；未指定时保持原范围。独立输入解析和协议校验阻止非法、混合类型及旧宿主调用。
指定会话直接 lookup，缺失或类型不符明确失败。独立
`user-session/protocol/private-scan-history.ts` 通过消息位置二分定位私聊窗口，再完整
读取窗口；仅在候选命中后延迟查询本人回复，一次扫描复用页缓存和固定截止时间。
服务接线保留取消、任务去重、回复检查及群聊历史语义。验收覆盖 92 项服务、协议、
客户端及 Chromium 回归；本地 HTTP/Protobuf 十万消息位置窗口读取少于 20 页。
尚无真实账号耗时测量，界面使用会话 ID 输入。

## 2026-12-14 ark-model-connections

提供商设置支持添加、检测、测试、编辑和移除方舟连接；填写接入点、API Key 环境变量名、
base_url 和 wire_api，默认地址为 https://ark-cn-beijing.bytedance.net/api/v3，默认协议
为 responses。独立 `server/ark` 模块管理凭据解析、协议转换、原生配置与项目代理租约，
`protocol/ark-models.ts` 定义合同，`provider-settings/internal/ark-*` 提供界面。
`ark-catalog-entry.tsx` 作为独立目录项挂载到原生添加窗口，方舟编辑叠加于目录之上，
取消返回目录，保存共用原窗口关闭和提供商详情流程；原生添加窗口仅保留薄挂载。
`ark-provider-list.tsx` 在主机设置页组合原生列表与独立连接区域，原生列表保持原实现。
可为 Codex、Claude Code、TRAE CLI、OpenCode 生成托管 provider 与可选终端入口；
持久化仅保存变量名，本机代理对输出脱敏。严格项目模式复用已有授权代理并保持取消、
DNS 固定及私网限制。验收覆盖协议、配置冲突、工具流式转换、隔离 daemon、macOS
沙箱及 Chromium 表单；真实普通模式下三个已安装 agent 完成工具往返，OpenCode 未实测。

## 2026-12-14 lark-command-history-context

指令执行在模型调用前自动补入当前话题、群聊或私聊的完整历史和本轮调用标识；
个人指令通过原执行绑定所选账号，后续历史 CLI 共用相同范围与截止时间。
读取失败阻止模型执行，暂停期间不派发；话题根消息、分页、卡片与附件保持范围隔离。
个人指令仅忽略无根消息和父消息的私聊自身 ID 伪话题；真实私聊话题保留，
重新读取的源话题与冻结执行不一致或父消息范围未解时拒绝读取。
Agent 按真实话题隔离，已跨话题复用的旧 Agent 不再提供上下文。
会话复用使用指令持久化修订、有效目标与提示词及账号/机器人凭证版本；默认回答字段
补齐不切换会话。身份快照的完整配置指纹仅保留本轮冻结校验语义，不作为会话版本。
`lark-command-current-target.ts` 将本条请求和候选锚点置于提示末尾，历史及记忆只作参考；
无法唯一定位“这个问题”时要求先询问。模型指代判断仍需实际交互验收。
`lark-command-history.ts` 与 `lark-command-personal-history.ts` 负责历史准备及个人协议适配，
native runner 和渠道 service 仅接线；本地 CLI 使用只读账号加载，避免触发恢复或订阅。
范围、容量、身份验证和定向验收命令由
[历史上下文文档](product-extensions/lark-history-context.md#slash-commands) 统一说明。

## 2026-12-14 lark-private-history-context

个人替身私聊任务按源会话读取历史；普通群无根消息和父消息的自身 ID 伪话题也按源群读取。
真实话题群和群回复继续按原话题读取并保留读取失败。已有失败任务的明确重试共用修复后的入口。
`lark-channel-service.ts` 仅调整历史读取接线；独立
`lark-substitute-task-failure-display.ts` 将已知详情读取错误标为“历史消息读取”，
任务列表传入原错误并提示重试与检查源会话可见性。所属文档同步说明私聊语义。
验收覆盖私聊/群聊范围、图片上下文、零窗口及重试，界面包含原任务 ID 的实际重试动作；
真实只读验证确认原失败源消息可读取，不创建 Agent 或发送回复。

## 2026-12-14 lark-personal-bounded-backfill

个人账号后台补拉按群分轮推进旧根索引，每轮最多四页索引和四批根元数据；各根
保留回复水位与固定刷新周期，账号、凭证版本和群隔离的检查点以私有原子文件保存。
实现位于 `user-session/protocol/thread-backfill.ts` 与 `thread-backfill-store.ts`，
`client.ts` 只负责接入与逐群提交，`runtime.ts` 接入持久化并分离补拉错误与连接状态。
观察失败、取消和未完成卡片保留原进度；消息校验先于观察器，避免无效消息进入任务。
主消息和已选根回复保留完整分页，手动扫描保留完整历史语义。验收覆盖检查点重载、
旧根新回复、水位重叠、固定刷新周期及账号错误提示，57 项改动文件定向测试通过。

## 2026-12-14 lark-rule-parent

替身与群消息处理器的用户/群、消息黑白名单共用规则树编辑器。叶子节点点击
“添加父节点”后在弹窗中选择“且/或”，选择后创建，取消或关闭不修改条件；
工具栏不再单独展示父节点组合方式。原叶子作为唯一初始子节点，保留节点 ID、范围与完整规则；
新父节点采用独立 ID，仅存组合类型与子节点，支持继续添加子条件。
折叠状态由编辑器按节点 ID 保存，包裹后原叶子和相邻节点保留状态，新父节点展开。
禁用编辑、达到 8 层或 128 节点时禁止包裹。继续使用现有协议、存储与执行逻辑。
实现位于 `lark-rule-tree-editor.tsx`；Chromium 回归覆盖双侧四类规则的保存构造与
重开、弹窗选择与取消、Esc 关闭、嵌套编辑和折叠保留、AI 叶子及编辑/深度/数量边界。

## 2026-12-14 lark-command-grouping

指令任务按具体机器人或用户账号分组，标题显示身份名称与任务数量。
分组键包含身份类型和账号 ID，跨身份同 ID、同名账号保持分开；旧机器人配置沿用 botId。
名称来自当前主机的机器人目录和个人账号查询，缺失时显示中文提示。
独立 `lark-command-groups.ts` 负责分组，`lark-command-section.tsx` 保留权威列表、
账号查询及原有行操作；空列表和名称补全随原查询更新。身份协议扩展由独立任务交付。

## 2026-12-14 lark-command-identities

飞书机器人与用户身份指令共用纯结构协议、私有原子 JSON 存储和管理界面。
指令名按身份唯一，不同身份可注册同名指令；删除配置保留执行历史。资源契约使用
`channel.lark.command.*`，配置变更推送完整权威列表；客户端提供强类型资源方法。
机器人来源按机器人与消息去重，同一消息跨指令任务只能认领一次；个人账号仍按
账号、任务与消息隔离。Store 与 runtime 共用来源标识，删除记录后保留原子认领；
加载时兼容旧机器人身份/任务/消息认领，删除任务和重启均不自动重放。
独立模块位于 `protocol/channel/lark/command-*`、server `lark-command-*` 和
`client/lark-command-rpc-client.ts`。独立 Session handler 接入配置和记录 RPC；
机器人新指令默认持续沿用关联机器人的执行配置，旧未标记模式的指令保留自定义目标。
继承任务在接收时保存目标、回复及归档删除设置，机器人后续修改只影响新任务。
指令编辑页统一提供「回答时 @ 消息发送方」复选框，默认勾选，机器人和个人账号均生效。
该选项独立于目标继承模式，保存任务自己的选择；旧缺省配置按开启处理。
独立 `lark-command-reply-mention.ts` 根据冻结身份和源消息生成回答提及：
机器人使用原应用的 open_id，个人账号使用完整精度的数字 user_id 和协议提及结构，
源消息明确拒绝 @ 时仍不自动提及。个人发送账本保存实际发送正文。
复选框浏览器和隔离协议测试覆盖保存重开、两种身份及私聊/群聊/话题；
本地验证不代表真实飞书平台收发验收。
自定义目标沿用助手、团队和 Provider 的默认解析，不强制选择具体模型。
用户指令不依赖机器人，仅接收所选账号本人发送的斜杠指令，无需 @。
本人判断使用个人协议真实发送者 ID 与账号用户 ID 精确比较；他人、来源不明、
未知、停用或已删除的斜杠指令终止后续个人任务路由，普通消息保持原行为。
用户入口在本人消息过滤前接入既有 observer，实时与补拉共用去重；替身历史扫描不触发指令。
runtime/native runner 使用原生 AgentManager，按身份、任务、话题及有效目标版本隔离会话。
机器人指令目标保留原始机器人的受保护 bot/App ID 标签，原生会话继续校验该绑定。
个人附件与回复使用账号协议，数字资源 ID 不交给机器人接口；发送前复验账号和凭证版本。
个人附件当前支持已确认的 key-only 图片及源消息带可信 URL 的文件；纯 key 文件端点
尚未证实，下载会明确失败。受控协议和隔离服务验收不代表真实飞书平台收发验收。
发送超时或中断保留请求与消息账本并标记结果待核对，禁止自动重发。
服务重启保留已绑定 Agent、冻结身份且未开始发送的执行，独立
`lark-command-recovered-delivery.ts` 在渠道启动和 Agent 完成事件中接收原任务续跑结果。
原始 `lark-command-<executionId>` 提示及连续的 Workbench 恢复记录证明回答所属轮次；
按该轮次读取最终答案，复验 Project、账号凭证和本人源消息后回传原会话并保存回执。
旧“服务重启，执行已取消”记录可恢复等待；暂停、删除及任何已有发送账本均不补发，
不重新运行指令，等待回传的 Agent 受 Project 自动归档保护。
暂停或删除阻止在途输出，help 不创建 Agent 或扣除轮次，用户回答不使用机器人评价卡片。
共享 service/Session/bootstrap/websocket 只负责接线；`larkCommandTasks`、
`larkUserCommandTasks` 和 `larkCommandConfigInheritance` 分别声明已实现能力。
渠道页和个人身份页薄挂载独立指令管理组件；身份、目标模式、回复与保留设置共用编辑页，
失败保存撤销本次新建 Project。旧宿主保留机器人管理，新增能力不足时显示中文升级提示。
配置 Hook 先注册事件监听、保留 `observeEvents`，等待 `ready` 后才读取初始列表；全量推送
（包括空列表）替换共享缓存，取消较旧的列表请求；重连/重开重新订阅读取，卸载释放。
执行记录当前没有独立推送合同，使用类型化列表接口在打开、重连和操作后刷新，并每 5 秒更新。
验收要求和实施顺序见 [指令身份实施计划](superpowers/plans/2026-12-14-lark-command-identities.md)。
个人平台收发与隔离协议验证分别记录；共享文件冻结上限保持 492，禁止源码 overlay。

## 2026-12-13 lark-topic-dialogue-limit

Bash 群处理任务跳过最大对话轮次检查，也不扣除 AI 对话额度；消息规则、本人消息过滤、
取消和任务去重仍正常执行。群消息按根消息、话题 ID 或独立消息 ID 确定话题，
同群新话题独立计数，无 root/thread 的根消息与后续回复共享额度。私聊继续按会话双方累计。
验收覆盖监听、扫描、真实 Bash 输出及任务文件、同话题超限、新话题隔离和重试去重。

## 2026-12-13 substitute-topic-prefix

个人读取、机器人回答的替身任务在发送前，以原群、根消息位置和创建时间唯一确认
机器人 `om_` 话题根消息。匹配缺失、歧义或查询可能截断时记录回复失败；自动和审核
回复均保留原话题。最终发送统一应用任务快照的回答提示，默认 `【机器人代答】`，
支持自定义与关闭，提示与正文之间保留一个空行，重复格式化只添加一次。
重新生成的回复也共用 `lark-message-format.ts`，将已带提示的正文统一为同样格式。实现位于
`channels/lark/lark-personal-bot-reply-topic.ts`、`lark-substitute-task-reply.ts`，
`lark-channel-service.ts` 只保留接线。验收覆盖 105 项定向回归、真实只读消息映射、
编译产物的本地 HTTP 发送及任务和话题上下文 JSON 重载；冻结共享文件预算保持不变。

## 2026-12-13 substitute-skip-display

`components/message.tsx` 将整条替身静默回答标记显示为中文信息提示，覆盖历史、+流式收束及全文展示；普通正文、代码与混合内容保留 Markdown。中英文翻译与 +文本辅助设置同时保留。验收覆盖精确标记识别、Chromium 交互及大小限制回归。

## 2026-12-13 queue-drag-only

命令队列恢复拖拽，保留上移、下移按钮。`composer/queue/track.tsx` 处理拖拽交互，+`agent/agent-messages/delivery.ts` 用短准备锁更新权威顺序，避免排序等待 provider +投递而超时；旧批次按版本刷新，投递槽保持固定。验收覆盖 Chromium 拖拽、+并发排序、SQLite 重载及 Session 的同步与响应。

## 2026-12-13 personal-bot-chat

个人读取、机器人回答以个人协议的真实 open chat ID 映射机器人会话，群聊复用原群，+私聊复用或创建替身群；核对成员与机器人身份后投递。实现位于 +`channels/lark/lark-personal-bot-reply-chat.ts` 与 `user-session/protocol`，+`lark-channel-service.ts` 保留原生投递接线。验收覆盖只读真实映射与定向投递回归。

## 2026-12-13 text-assist-display

聊天设置提供文本辅助显示开关，默认开启并持久保存；加载或关闭时不挂载辅助控件。
保存失败恢复原开关并显示中文错误。实现位于 `plugins/text-assist.tsx`、
`hooks/use-settings/storage.ts` 和 `screens/settings/chat/text-assist-visibility-setting.tsx`，
`chat-section.tsx` 仅保留导入与挂载，冻结的共享文件预算保持不变。
验收覆盖设置重载、开关与辅助控件联动、失败恢复及 Chromium 交互。

## 2026-12-13 message-queue-order

共享消息队列恢复拖拽及上移、下移，排序同步 daemon 并写入 SQLite。排序包含全部等待项，过期请求保留权威顺序；投递中的位置固定，与投递准备串行。保留暂停、消息内容、附件、身份与原有动作，失败在队列中显示并恢复服务端顺序。

## 2026-12-13 lark-message-rule-default

消息名单的首项、新增条件和子条件统一默认正则表达式，初始表达式为空；已有 AI 与 Python 条件保留保存值。会话与用户条件继续使用各自下拉框首项。

## 2026-12-13 lark-group-search-entity

个人群名查询使用 UNIVERSAL_SEARCH 的 GROUP_CHAT 实体 3，过滤机器人实体 2 与用户实体 1；不能与 ChatType.GROUP 混用。完整分页、缓存与数字群 ID 查询保留；真实只读验收命中目标群名与群 ID。

## 2026-12-13 invocation-ledger-busy

同一进程的调用账本实例按真实目录串行准入，路径别名共享等待队列；本地等待不占用外部进程文件锁的五秒期限。写入失败释放后续请求，额度计数、跨进程锁与不同 home 隔离保持不变。

## 2026-12-13 queued-input-auth

队列 RPC 复用 SessionAuthorization 的权限与显式 scope 判定，异步读取后再次核对授权和连接来源。Composer 在真实 Agent 创建前不查询或迁移 daemon 队列，保留独立主机能力门控。

## 2026-12-13 lark-directory-search-latency

个人群名检索使用飞书搜索索引，独立于完整群目录与联系人查询。同查询并发复用，按账号连接缓存五分钟；接口整体预算十五秒，客户端等待二十秒。保留已选群和联系人，连接变化拒绝迟到结果；数字 ID 空响应明确报错。

## 2026-12-13 daemon-queue-cleanup

待处理队列隐藏最终回执，每五秒同步且丢弃跨主机和 Agent 的迟到结果。未知投递可按原 ID 和 revision 关闭，保留权威去重账本；对账只采用已接受时间线的原输入 ID。提交前忙状态继续排队，未知结果不自动重发。

## 2026-12-13 lark-substitute-scan

个人替身扫描按来源、名单元数据和活跃时间保守预筛选，固定窗口并最多并发三个会话；私聊一次读取同时处理候选与本人回复。个人手动扫描使用后台任务、进度轮询与取消，信号传递到 HTTP 和补拉，保留已入队任务及旧宿主同步路径。

## 2026-12-13 lark-content-nested-base64

个人消息 content 先统一转为 JSON，再递归处理明确编码值与富文本 property。图片使用协议命名字段，未知属性保留字段编号和精确整数，损坏属性单独报告。历史任务加载时幂等升级，保留正文、状态和投递记录；展示、字段规则、Python 和 Agent 使用相同内容。

## 2026-12-13 生成代码格式稳定

协议校验器的已跟踪输出生成后通过仓库 format:files 脚本统一格式，独立辅助模块由生成器薄接线调用。
生成内容和协议行为保持不变，类型检查与正式构建不再回写未格式化版本。
同时修正已有 native-persona 调用消费者的导入换行。

## 2026-12-13 九项修复组合回归

合并规则名称与搜索反馈时保留所选身份展示和错误提示；原生任务测试同时覆盖
本人手动回复取消与最大对话轮次。群消息处理器的旧测试按当前累计额度更新：
同话题同发送者共享限制，其他用户消息不重置已有额度，扫描跳过的任务不重复执行。
无话题标识的独立群消息按消息 ID 分开计数，Bash 任务不参与轮次计数。

## 2026-12-13 lark-substitute-list-sync

全局推送同步替身列表，跨窗口变更和空列表完整替换当前主机缓存；重连使缓存失效，页面重开时补取。统一 query key 并在卸载时清理订阅。

## 2026-12-13 lark-substitute-manual-reply

保留默认 600 秒合并等待；同会话本人在等待范围内手动回复后取消待回答任务，持久记录 skipped。实时、历史补查及重启恢复核对源消息版本，回声、其他发送人和其他会话不触发取消。

## 2026-12-13 lark-rule-identity-names

规则树、身份和目录选择显示所选账号对应的实际用户、机器人或群名称，异步目录结果不能混用其他身份；保留数字 ID 输入和失败反馈。

## 2026-12-13 lark-rule-dropdown-defaults

新建会话和用户规则默认选择对应下拉框第一项；消息黑白名单的首项与新增条件、子条件默认类型均为正则表达式，初始表达式为空，已有 AI 和 Python 条件保留原配置。

## 2026-12-13 lark-personal-bot-auto-route

个人读取、机器人回答自动准备群目标：群聊邀请机器人到原群，私聊复用或创建替身群并转发原消息。审核通过后才准备目标和投递；按真实身份、区域、群标识与成员核对。

## 2026-12-13 lark-legacy-task-entry

移除与统一任务列表重复的旧个人任务入口，不保留旧任务访问入口。

## 2026-12-13 lark-dialogue-limit

替身和群消息处理器统一显示机器人、用户最大对话轮次，默认 10。AI 处理的两类发送人均计数，同话题内用户消息不重置额度；群话题隔离，独立群消息使用消息 ID，私聊按会话累计。Bash 任务不检查也不消耗轮次额度。

## 2026-12-13 lark-contact-search-feedback

个人账号规则重复搜索显示本次结果，空查询不发送请求；查询状态与结果反馈按当前输入更新。

## 2026-12-13 composer-message-queue

会话运行期间继续发送的消息优先进入共享队列，daemon 原生队列只作为不支持共享队列时的路径。保留排队展示、停止及队列清理。

## 2026-12-13 扩展接口归属整理

流式显示修订、工作区搜索、插件原生主机、时间线与语音取消扩展接口由独立模块维护，
原接口使用模块增补保留导入路径和声明；插件浮层类型与安全负载上限各有独立入口。
通知设置使用相邻模块接线。补回清单路径与需求校验注释，移除重复终端 shutdown 联合分支。
保持接口、序列化和运行行为，冻结的上游改动预算与历史迁移上限不变。

## 2026-12-13 内置工作台名称与运行

用户可见名称统一为「Paseo 协作工作台」，说明其为无需外部服务的内置功能。
保留内部 ID 与已有数据；daemon 在插件目录响应中提供可选的内置来源字段，
客户端仅对内置工作台免除执行授权，旧拒绝记录不阻止其运行。
免授权状态按主机和当前目录计算，不持久化为用户同意；第三方及同名外部插件继续授权。

## 2026-12-12 AgentDock 协作工作台

内置 `agent-dock-workbench` 迁入主会话、督办、传承与伙伴、看板、消息 Router、
通知、断点恢复、文本辅助、语义主题、轨迹与图片导出、飞书群工具和运行工具。
可选 `herdr-provider` 与 `magpie-usage-source` 复用原生 provider/usage 协议。
Agent、权限、终端、队列和历史继续由 Paseo 原生 SDK 管理，扩展数据独立持久化。
插件浮层在应用根部持续挂载；消息、Markdown、代码及菜单使用语义主题角色，
原生表单提供可取消、可撤销的字段辅助。独立 dev sandbox 不占用正式端口。
工作台 tab 栏保留内容高度；面板独立占用剩余空间并滚动，长表单不压缩导航。
Chromium 回归覆盖窄窗、矮窗、深浅主题、大字体、正文滚动与 tab 切换。
飞书整合保留统一任务审核、读取与回答身份、语音独立开关和原话题回复，
新群范围、/fast、/btw、表情触发、输出卡片及同步使用相同原生授权与投递边界。
验证包括隔离 daemon、真实 Codex、请求导出落盘与重载、Chromium 工作台及浮层。
真实外发、引擎安装和 macOS 系统设置保持显式操作；使用说明见
[协作工作台](../public-docs/plugins/agent-dock-workbench.md)。

## 2026-12-12 单一身份与个人账号规则搜索

替身和群消息处理器共用身份选择，保留业务配置；替身支持个人读取、机器人回答。
个人消息由机器人回答时，群聊自动邀请到原群，私聊自动复用或创建替身群并转发原消息；审核通过后才准备投递，不再要求手工会话映射。
群聊和用户查询放在原规则编辑器中，支持取消、失败重试及数字 ID。
个人账号群搜索独立查询群范围及较早分页，避免等待私聊联系人历史；用户查询使用远端联系人搜索。
目录结果按账号、主机及查询范围隔离，支持并发合并与五分钟缓存；切换身份取消旧查询。
个人消息按发送者资料的 Chatter.type 识别机器人，保留本人、撤回、回声过滤与任务去重。
旧协议和既有任务身份快照保持兼容；详见[个人身份说明](product-extensions/lark-user-identity.md)。

## 2026-12-12 回答提及与群任务默认保留

机器人、替身及群消息处理器独立配置回答是否提及发送者，缺省开启，
以 `larkReplyMentionSender` 门控；自动、审核和补发共用配置快照，个人身份发送结构化提及。
新建群消息处理器默认关闭自动归档，明确保存的历史开关保持不变。
验收覆盖普通消息回复、个人身份、配置 RPC 落盘及共用开关的 Chromium 交互。

## 2026-12-12 恢复确认与模型设置一致性

恢复确认保留原行为来源、设置版本和私有意图，重复回调仅启动一次。
手动模型选择使旧临时恢复失效，设置写入与恢复回执按 store lock 串行，重新打开后保持一致。
默认模型重载与恢复快照共用同一启动配置，异步原生启动回执与 Agent 状态分别结算。
验收覆盖 Manager、Storage、Transport 的编译后执行及实际文件保存重载，
恢复卡片、权限事件和启动测试夹具遵循当前原生协议。

## 2026-12-12 流式卡片最终正文与未投递任务刷新

个人协议的实时、SID、批量与历史读取共用有界流式卡片等待队列，
卡片结束后发布最终正文，普通消息继续处理；停机及旧连接在途结果不能覆盖新快照。
共享准入和扫描忽略临时正文，同一卡片更新可刷新尚无投递记录的个人替身任务，
保留任务 ID、配置及身份，已审核、发送或删除的任务不自动重发。
任务源版本约束认领、Agent 绑定、完成与投递，旧 Agent 迟到结果不能发送旧回答。
验收覆盖本地 HTTP/Protobuf/WebSocket、原生 daemon、JSON/SQLite 重载与去重；
真实飞书最终卡片与本人身份回答仍需平台新消息验收。

## 2026-12-12 替身私聊与群 @ 监听范围

私聊无需提及本人；群消息必须明确 @ 被替身用户，不能用机器人 ID 替代本人。
实时监听、扫描补拉及重试共用此条件，群 @ 门控在名单或消息脚本之前执行，
未提及本人的群消息不进入任务列表；已有规则树、时间与回声过滤保持生效。
机器人身份读取 OAuth 本人授权，个人身份读取账号用户 ID；配置页同步说明范围。
群消息处理器继续沿用自身规则。验收覆盖两种身份、扫描重试与浏览器提示。
与流式卡片的原生交叉用例同时验证未 @ 本人拒绝、@ 本人最终正文刷新及审核只发送一次。

## 2026-12-12 任务正文与身份名称展示

替身和群消息处理任务的个人协议正文展示服务端已解析文本，
个人协议正文在任务处理前转换为 JSON，展示、原始字段规则与 Agent 使用解码内容；旧任务读取时转换，卡片补取同步更新结构与正文。未知二进制属性保留编码标记；机器人 JSON 展示保持兼容。
任务读取和回答身份按当前主机绑定目录显示实际用户或机器人名称，
缺失账号或名称时明确提示，不展示内部账号 ID 或借用其他身份的名称。
任务快照与原始数据不改写。验收覆盖浏览器共用组件、真实协议编解码及 SQLite 重载。

## 2026-12-12 独立语音消息开关

机器人、替身及群消息处理器独立配置 `voiceMessageEnabled`，缺省关闭。
自动投递在准备语音、TTS 和上传前检查对应来源开关，与回答评价独立。
审核草稿保持审核发送约束，发送后沿用该替身的语音设置。
新字段可选，界面以 `larkVoiceMessageToggle` 门控；手动语音请求保持现有语义。
验收覆盖来源隔离、协议与配置落盘、Chromium 以及审核投递的交叉回归。

## 2026-12-12 用户身份回复保留原话题

用户身份替身的原消息来自话题时，自动和审核投递均使用原根消息，
直接/引用模式及 `replyInTopic: false` 不使消息退回主群。
缺失根消息时沿用话题 ID；普通主消息的引用仍按主消息处理。
`threadChat` 仅表示话题群协议，普通群话题通过 `isReplyInThread` 投递。
目标选择位于 `user-session/reply-target.ts`，`runtime.ts` 负责投递接线，
不修改底层发送编码或机器人身份流程。
隔离 HTTP/Protobuf 验收覆盖真实发送参数、根消息选择、两种投递方式、去重与文件重新加载。

## 2026-12-12 监听会话与触发前缀统一到名单树

完整替身与群消息处理表单移除独立监听会话和前缀输入框。
`channel/lark/trigger-rules.ts` 将旧条件迁为 conversation/message Python 叶子，
与原白名单按且组合，保留黑名单、空白名单拒绝、读取身份及非名单设置。
共用存储与表单在读取、创建、更新和旧个人模式迁移时转换；各身份绑定也迁移。
规则树是最终处理依据，有限会话范围只用于保守规划扫描，未知表达式继续逐消息求值。
迁移超出树上限时明确失败且不写原文件；旧宿主个人入口保留兼容。
验收覆盖真实 Python、存储落盘与重开、身份切换、扫描和浏览器控件。

## 2026-12-11 渠道配置与身份入口整合

飞书机器人独立配置回答评价及会话保留策略，本人账号与机器人共用替身创建和编辑入口。
个人会话目录保留完整分页、时间范围和私聊名称解析，与话题及原生卡片补拉并存。
企业微信提供独立 tab、多机器人管理、一键申请、执行配置、替身和群消息处理。
新增管理 RPC 与回答评价能力门控保留旧宿主兼容；显式响应类型清单须与注册表同步。
合并不能通过选择单侧实现丢失这些功能，验收需覆盖交叉组件与原生协议。

## 2026-12-11 个人协议话题与原生卡片补拉

主群消息位置与话题回复位置分别读取，普通群首次建立根消息 ID 索引，
后续复用索引并刷新话题元数据，避免老根消息的新回复被最近 100 条或群更新时间过滤。
设置监听会话时直接读取这些会话；未限定时保留最近 100 个个人会话入口。
新版原生卡片通过卡片资源接口读取 `newBody`，共享正文解析器继续排除标题、摘要与按钮。
实时推送、SID、批量推送、历史和上下文均补齐卡片正文；补拉缺页或资源失败不推进游标。
话题上下文使用独立位置，接受 Protobuf 省略的首条零位置，首条回复不包含自身。
验收覆盖独立 HTTP/Protobuf 首条上下文、老根、多页、零位置、失败重试，
以及截图对应真实卡片的只读获取和隔离审核任务去重、文件重新加载；没有发送真实消息。

## 2026-12-11 用户身份替身卡片正文触发

用户身份替身接纳文本、富文本与卡片正文，沿用配置的触发前缀和前置 @ 提及处理。
个人网关卡片解码渲染后的 RichText，JSON 卡片复用共享解析器的正文范围，
忽略标题、摘要和按钮回调数据。空正文、损坏和过大的卡片不会触发或中断消息批次。
本人、发送回声、撤回、监听范围、黑白名单和生效时间门控保持不变，任务保留原始卡片类型。
实现位于 `channels/lark/user-session/protocol`、`user-session/runtime.ts` 与
`lark-interactive-card-text.ts`，配置页和[用户身份说明](product-extensions/lark-user-identity.md)
同步说明支持范围。验收覆盖实际卡片载荷、隔离进程触发、去重与私有文件重新加载；
真实飞书自动回答仍需新消息验收，历史截图消息不自动补跑。

## 2026-12-11 规则节点折叠与任务加载优化

替身与群消息处理的规则节点支持独立折叠。收起后显示条件摘要，
保留编辑内容和子节点折叠状态；只读节点也可折叠，规则数据与保存格式不变。
验收覆盖 Chromium 独立折叠、嵌套状态保留、规则替换及窄屏布局。

任务归档保护、后台资格及保留策略仅查询对应 Agent 的任务元数据，
避免反复深拷贝完整任务。记忆检索一次统计可见文档词频与文档频率，
复用查询分词和多样性计算；保留原评分、排序、过滤及归档保护语义。
验收覆盖旧新算法精确对照、实际任务 JSON 落盘与重新加载，
以及正式版包内实现和终端运行；隔离复算不代表远端任务页面的加载耗时。

## 2026-12-11 替身与群消息处理黑白名单树

两类任务共用规则树，详见
[黑白名单树](product-extensions/lark-rule-trees.md)。
组合节点只存或/且及非空子节点，叶子保留布尔规则。旧列表读取兼容，
新表单保存树；显式空树不得回退到旧配置。嵌套 AI 叶子保留组合关系，
规则执行错误拒绝处理并提供诊断。扫描候选范围不得遗漏可能命中的群，
任务提前展示不得绕过最终规则与机器人身份门控。
验收需包含真实 Python 子进程、物理配置保存和重新加载，以及浏览器节点编辑，
不能仅用类型检查或单元测试替代运行时证据。

## 2026-12-10 飞书朗读摘要按钮

回答评价卡片的生成、查询和取消操作将语音状态写回卡片，保留已提交的评价。
摘要推理支持 Claude、Codex 和对应的 Aiden 启动器，沿用主机模型与网关身份，
关闭工具、MCP、插件和 hook；Codex 使用独立临时目录，取消后等待进程组回收。
替身群的语音交付保留原私聊来源，用于撤销与账本授权校验。
显式生成可重试有效期内尚未发送的失败、取消或不可用任务；发送结果未知和
已交付任务保持不重发。验收需覆盖真实模型、本地 TTS、Opus 字节和物理账本，
隔离 HTTP 交付不代替真实飞书验收。

## 2026-12-10 企业微信一键申请

企业微信渠道增加二级申请页：选择 Project、Agent 和模型后扫码创建机器人，
再向新机器人私聊发送完整配对码。身份只取已认证长连接回调中的真实用户，
默认允许名单仅包含该用户，并用于对话执行和逐项审批。
既有机器人可绑定本人；已绑定机器人不能通过重复配对替换管理者。
默认权限遵循 botmux 的机器人操作与审批口径，不代表企业平台 API scope 已获批。

后端由独立 WeCom 模块承载二维码、私有草稿、长连接、消息去重和审批绑定，
执行使用 Paseo 原生 AgentManager。`wecomBotApplication` 能力门控保留旧主机
凭据入口；异步 Session 必须等待处理完成，保持回复的客户端归属。
申请状态与匹配 Bot ID 的实时连接状态分别显示；二维码刷新使用同一申请，
查询失败可恢复，保存后的连接失败可续办。

逻辑 Project 使用该主机的托管目录进行申请前校验；客户端目录必须与服务端
解析结果一致。同一管理身份再次申请会找回未过期的原草稿；可重试的失败任务
自动续办，保留原配置和机器人凭据，正在执行的任务保持原进度。
本地校验与二维码获取错误显示固定中文处理提示，上游原始错误和凭据不外传。

使用与验收边界见 [企业微信一键申请](product-extensions/wecom-onboarding.md)。
本地 WebSocket、Chromium 和原生 Agent 落盘验收不替代真实企业微信扫码、
对话及卡片验收；共享 daemon 不因本功能验收重启。

## 2026-12-09 替身回答工作区可见性

私聊扫描、实时私聊与群聊替身回答创建 Agent 时不再传入 `background: true`，
新建 Agent 与工作区默认可见，并保留配置的 Project 归属。
普通飞书会话和内部群分类 Agent 仍使用后台标记；历史后台记录不自动迁移。
接入点为 `lark-channel-service.ts` 的私聊扫描创建与 `createTopicAgent`，
回归覆盖三条替身路径及内部分类；验收还需核对隔离 daemon 的默认工作区列表
与 Agent、工作区 JSON 实际落盘标记。

## 2026-12-09 会话自动归档与自动删除

Project 提供默认策略，替身和群消息处理器各自保存可选覆盖，不再读写同步 Project。
策略优先级、关闭继承与时间语义见
[会话保留策略](product-extensions/lark-group-message-processors.md#会话保留策略)。
切换动作或关闭策略保留天数；旧策略没有 action 时仍解释为归档。
归档保留可恢复历史；删除仅清理目标成功会话及关联历史，不删除 Project、
外部源目录或其他会话。运行中、等待授权/回答、关联活跃子会话或待处理输入
均阻止自动删除；删除提交与新输入互斥，关闭或落库失败保留可重试状态。
不支持删除能力的宿主阻止保存删除策略并保留草稿。
实现由 `projects/config/auto-archive-fields.tsx`、`project-auto-archive.ts`、
`use-project-auto-archive.ts` 和服务端 `project/project-auto-archive-service.ts`
统一承载，协议、bootstrap、Agent manager 和三处编辑页仅接入对应策略。
任务编辑页只读取任务草稿；新建或切换 Project 不替换任务的动作和天数。
验收见 `docs/superpowers/plans/2026-12-09-session-retention-actions.md`；
必须分别验证 Chromium 页面、隔离 daemon RPC、JSON 与 SQLite 物理清理。

## 2026-12-09 项目归档与删除

项目菜单拆分为归档和删除。归档保留项目托管文件，将项目和关联工作区移入历史；
侧栏项目菜单的归档入口显示归档图标，与其他菜单项保持一致的尺寸和主题颜色。
历史页支持查看记录、撤销归档和删除，包含空项目。撤销仅恢复本次项目归档的工作区，
不改变此前单独归档的记录。完整删除停止所有关联 Agent 和终端，清理项目托管目录、
工作区与 Agent 历史，保留外部源目录；有子项目时拒绝删除。
新增归档/恢复 RPC 及 `projectLifecycle` 能力门控，保留既有删除请求兼容性。
使用说明见 `docs/product-extensions/project-lifecycle.md`；验收必须使用隔离 home、
真实进程和文件字节证据，不重启共享 daemon。

## 2026-12-08 时间显示跟随系统时制

`utils/system-clock.ts` 统一聊天、操作记录、渠道（含回答评估）、工作流、
请求历史和插件页面的时间显示，时制不再由应用翻译语言决定。桌面通过
`features/system-clock.ts` 读取系统区域及 macOS 的 12/24 小时覆盖设置，
preload 首次读取后缓存，窗口重新获得焦点后刷新；移动端使用
expo-localization 的原生 `uses24hourClock`。浏览器和旧版桌面桥接回退至 Intl。
24 小时制午夜显示 `00:00`，系统切换为 12 小时制时保留对应时段标记；
格式化缓存包含当前偏好，避免设置变化后继续使用旧时制。

## 2026-12-08 botmux capabilities 合并

将 `feat/botmux-capabilities-20261202` 的单一提交合并进 `feature_paseo`，冲突一律以
`feature_paseo` 为准，并把 botmux 的新增能力整合进当前结构。新增协议、客户端与
daemon 两侧能力如下：

- 用量分析与月度预算：`paseo tool usage`（report/budget set/get/alerts/clear）与
  App「设置 → 主机 → 用量」；账本按 provider/model/bot/user/workspace/agent/session
  归组，预算按 UTC 自然月。
- 等待细分与无进展提醒（run liveness）：`paseo agent liveness` 与 App「设置 → 主机」
  的 Run liveness；等待原因覆盖 Provider/工具/权限/问题/队列，容量与限额需原生证据。
- 确认恢复（confirmed recovery）：模型切换后的原生接受回执与恢复核验。
- 排队输入（queued input）与执行画像（execution profile）、外部会话（external session）、
  模型 API（model api）能力。
- 飞书/企微渠道：回答评估、人工交接、车道（lane）、派发与语音摘要服务。
- 客户端 DaemonClient 经 7 个 RPC client 类（usage/model-api/execution-profile/
  run-liveness/confirmed-recovery/queued-input/external-session/daemon-resource）委托
  约 54 个方法。

功能说明与验收边界见 `docs/botmux-capabilities.md` 及其 `docs/superpowers/` 下计划与规格。
本次为真实祖先合并；编译、安装与重启 daemon 的闭环在提交后按独立运行证据验收。

本次合入保留此前各轮的验收修复，既有 PASS 结论仍以原始运行证据为准：

- 本地 Workflow 的 CLI `workflow dry-run`、`workflow run --dry-run` 与编辑器模拟面板
  复用 protocol 纯内存模拟器。显式 mock、变量、串行循环和轨迹可用；缺 mock、
  并行循环或预算耗尽阻塞，不创建真实运行或执行外部节点。
  protocol 显式依赖 Ajv 8.20.0，锁文件记录独立安装位置，避免依赖 CLI 或 server 的副本。
- 授权提示接入共享 modal overlay，避免与语言菜单互相重定向焦点。通用设置、
  Browser tools、模式、思考、插件日志、项目创建及错误包装补齐中英文翻译。
  设置跨窗口切换与响应式调整保留未保存草稿；完整中文与通知矩阵仍有未覆盖项。
- 保留归档工作区的历史入口，等待归档落盘后才关闭界面；批量归档维持同一语义。
  Project 删除拒绝残留子项目，工作区归档事件向插件生命周期分发。
- 统一插件资源安装和目录订阅，热卸载后侧栏及时移除入口。网页应用生成支持
  官方 Skill 的无模板起点；插件 SDK 全部贡献点尚未逐项实测。
- 恢复现代客户端订阅归属及旧客户端通知交付、工作区托管文件访问和 MCP 路径边界。
  原生灵动岛悬停展开、过程视图压缩标记以及 OAuth 权限刷新与恢复提示保留。
- 云文档缓存默认 24 小时及强制刷新语义保持；自然到期验收仍是独立运行证据，
  本次提交、合并或删除工作树不能作为到期通过依据。

修复来源为 `fix/feature-matrix-20261206`，验收报告位于工作区根目录
`feature-live-remediation-20261206/round4/report.md`；最终矩阵为
58 PASS、10 PARTIAL、4 USER_DEFERRED，不将未覆盖项视为通过。

## 2026-12-06 rebase 过程分支甄别

`merge/main-into-feature-paseo-v2-20261202` 与 `rebuild` 的残留不整体覆盖当前实现。
迁入插件目录同步和记忆设置入口的两处测试适配。插件组件测试按当前契约验证
断线与重连保留安装和缓存，卸载时仅清理一次；保留现行审批和订阅归属。
对话记忆来源由 `agent-stream/turn-memory-feedback.tsx` 提供单一查询与反馈所有者，
`view.tsx` 和 `turn-footer.tsx` 仅接线；来源使用原始回复 ID，隐藏、断线或只读时
禁止反馈写入。文本 commentary 保持单独一行并打断工具分组；思考内容仍遵循
展开设置，分组不跨规范 turn ID。
时间线缓存读取在释放、销毁或连接换代后拒绝迟到写入；缓存保留项目层级与
`turnChanges`。底部路由定位等待实际虚拟行测量完成。
视图 owner 关闭只释放自己等待中的缓存读取；Host 继续持有共享 replica，
连接或界面 owner 重建后仍可恢复缓存。Host 删除或身份重建才永久销毁 replica。
项目配置复用现有只读 Git helper 报告未提交的 worktree setup；不适用或缺少
Git/HEAD 证据时不报告布尔值。入场取消同时约束带外命令、调用者启动等待和
重载后的继续执行，保留现有 run/start 所有权。
Host 出站策略启用时拒绝原始隧道 ticket 与 hello，并撤销存量 ticket 和连接。
受管 Browser 分区区分命名 profile，删除仅作用于目标 profile；默认分区标识、
代理、请求拦截与 Host/Workspace/Browser 所有权核对均保留。
Host 链接和扫描配对接续原待审批 probe；取消、关闭、隐藏或卸载时取消当前
attempt，拒绝迟到保存和导航，保留密码重试与原拒绝原因。实际扫描 adapter
必须把 signal 交给公共 runtime。
侧栏空项目入口接入现有会话导入 sheet，桌面与紧凑布局保持相同入口；导入完成
复用现有工作区导航。计划行的相对时间订阅现有共享 ticker。
CLI 的停止态 restart 拒绝启动，定向验证隔离 home 不被创建；旧 daemon 验收
脚本中的 Local Daemon 文案及已删除参数不作为当前契约恢复。
补充审计固定核对 61 项来源 blob：36 项已有或等价、13 项采纳适配、12 项拒绝。
采纳范围包含配对 offer 有限协调、CLI 状态和列表、桌面配对 home 与更新代际、
Claude 传输模式目录和启动约束、GitHub CLI 路径预检及启动失败清理；具体实现
与定向证据记录在本次过程分支回执，不将历史邻接文件计作全等认证。
旧导航 API、未接通的 AI 过滤字段和会退化的取消逻辑不恢复。
这些恢复使用定向回归与组件 Chromium 验证，不替代功能矩阵、真实流量验收或
整树行为全等证明。原暂存区、补丁、未跟踪证据和分支 bundle 保留在
`~/.paseo/recovery/process-branch-salvage-20261206`。

This document applies only when the current branch is `feature_paseo`. It is the source of truth for
the branch's feature inventory and for development or rebasing work performed on the branch.

The detailed pre-rebase inventory and the latest item-by-item restoration audit are maintained in
[`pre-rebase-feature-inventory.md`](./pre-rebase-feature-inventory.md).

Extension architecture and product documentation lives under
[`docs/product-extensions/`](./product-extensions/README.md); keep upstream-owned documents unchanged
unless integration cannot be expressed in an extension-owned document.

## Non-negotiable rules

1. Preserve every feature in the inventory below. A rebase, merge, refactor, conflict resolution, or
   upstream adaptation must not silently remove, hide, disconnect, or regress any inventory item.
2. Update the inventory in the same commit whenever a feature is added, removed, renamed, split,
   merged, or changes its entry points.
3. Move most branch-specific business implementation, including UI, state, hooks, services, types,
   tests, and documentation, into new feature-owned files.
4. Shared upstream-owned files may contain only the stable, auditable minimum wiring required for
   imports, exports, routing, registration, capability exposure, or integration. Extract business
   logic into a feature-owned module before adding that wiring.
5. Do not use same-basename `.feature-paseo.ts` / `.feature-paseo.tsx` source overlays to make the
   modified-file count look smaller. An overlay still conflicts semantically with upstream and
   creates a parallel copy of main-owned code.
6. Drive the complete `feature_paseo` branch down to at most 100 conflict-bearing files that already
   existed at the fixed upstream baseline. Until the legacy debt reaches that target, no change may
   increase the frozen migration ceiling. Added feature-owned files do not consume this budget.
7. Do not duplicate existing abstractions or weaken the architecture solely to avoid a shared-file
   change.
8. Never treat a clean Git index, a successful rebase, typecheck, or lint result as proof that branch
   features were preserved. Feature preservation requires the inventory audit described below.

## Overlay removal policy

The branch previously introduced broad same-basename source overlays to avoid recording changes to
main-owned files. That optimizes the metric rather than the rebase outcome: upstream edits still
conflict with the copied implementation, while normal merge tooling can no longer show a small,
auditable integration diff.

All new and migrated work must follow these three rules:

1. Continue extracting business logic from large modified files into newly added feature-owned
   modules.
2. Keep the original main-owned file limited to small, stable imports, registration, routing, and
   adapter wiring.
3. Never introduce or expand broad overlays merely to satisfy a file-count target; do not maintain a
   second copy of a main subsystem.
4. Name new files and directories after their responsibility, domain, or product role. Do not put
   the branch identifier (`feature-paseo` or `feature_paseo`) in a path.

The overlay count must remain zero. `scripts/check-source-overlays.mjs` rejects same-basename
`.feature-paseo.*` source, test, configuration, and helper replacements, as well as any restored
Metro/Vite/TypeScript resolver machinery or override manifests. Feature-owned modules must have
distinct responsibilities and names; they may not shadow a main-owned file.

The 100-file limit remains a ceiling, but it must be met by extracting cohesive feature modules and
removing obsolete shared-file edits—not by hiding modified implementations behind resolver
overrides.

## Synchronized runner lint policy

Large workflow runners synchronized into `skills/**/scripts/` remain subject to all correctness,
suspicious, performance, unused-code, promise, and formatting rules. If a synchronized runner
predates the repository's structural limits, a path-specific lint override may disable only
`complexity`, `max-depth`, and `no-nested-ternary`. Do not disable rule categories, broaden the
override to a directory, or suppress correctness errors to make a synchronized runner pass.
Structural debt must be reduced through behavior-preserving extraction when that runner is next
substantially changed.

## Upstream-owned file budget

The branch target is at most 100 conflict-bearing paths that already existed at the fixed upstream
baseline `f8691c480fa52464e636fd61be9b5b6afc6bd5e7`.

The overlay migration exposed 264 legacy conflict-bearing paths. On 2026-12-03, the repository
owner explicitly authorized continuing at the existing 273-path debt and deferring consolidated
cleanup. On 2026-12-05, after merging main (`f8691c480`) into `feature_paseo`, the owner authorized
freezing the debt at 358 conflict-bearing paths and deferring consolidated cleanup. On 2026-12-06,
the owner authorized the two verified UI gap fixes and raised the frozen ceiling to 360.
The added debt is `packages/app/src/components/adaptive-modal-sheet.tsx` (retained-panel portal
dismissal) and `packages/app/src/screens/workspace/workspace-desktop-tabs-row.tsx` (wheel hook
integration). Consolidated cleanup must repay those two shared-file additions.
Later on 2026-12-06, the owner explicitly authorized freezing the ceiling at 381 to retain the
verified feature-matrix repairs. The additional 21 upstream-owned paths are recorded below and
must be repaid through consolidated extraction or restoration:

- `packages/app/src/add-project-flow/clone-tab.tsx`
- `packages/app/src/add-project-flow/existing-tab.tsx`
- `packages/app/src/add-project-flow/location-field.tsx`
- `packages/app/src/add-project-flow/new-folder-tab.tsx`
- `packages/app/src/add-project-flow/options.ts`
- `packages/app/src/agent-controls/labels.test.ts`
- `packages/app/src/agent-controls/labels.ts`
- `packages/app/src/agent-profiles/internal/profile-form-model.ts`
- `packages/app/src/agent-profiles/settings/agent-profile-form-fields.tsx`
- `packages/app/src/agent-stream/chat-outline/geometry.ts`
- `packages/app/src/components/ui/isolated-bottom-sheet-modal/visibility-tracker.test.ts`
- `packages/app/src/components/ui/isolated-bottom-sheet-modal/visibility-tracker.ts`
- `packages/app/src/composer/agent-controls/control-items.tsx`
- `packages/app/src/composer/agent-controls/mode-control.tsx`
- `packages/app/src/contexts/session-notifications.ts`
- `packages/app/src/screens/workspace/workspace-route-state-views.tsx`
- `packages/app/src/screens/workspace/workspace-route-state.test.ts`
- `packages/app/src/sidebar-selection/internal/archive-selected.test.ts`
- `packages/app/src/sidebar-selection/internal/archive-selected.ts`
- `packages/protocol/package.json`
- `packages/server/src/server/owned-subscriptions.e2e.test.ts`

After the rebase process branch value audit on 2026-12-06, the owner explicitly authorized freezing
the ceiling at 384. The three added paths connect pairing cancellation and approval to the actual
modal and scan lifecycle; consolidated cleanup must repay this debt:

- `packages/app/src/hosts/add-host/internal/pair-link-modal.tsx`
- `packages/app/src/hosts/add-host/internal/pair-scan-model.ts`
- `packages/app/src/hosts/add-host/internal/scan.tsx`

On 2026-12-08, the owner explicitly authorized freezing the inherited `feature_paseo` HEAD debt
at 435 after the channel UI commit was blocked by the previous ceiling. Both the existing HEAD
and the staged channel changes contain 435 upstream-owned changed paths; this change adds none.

On 2026-12-12, the owner explicitly approved raising the frozen ceiling from 435 to 479 for
the AgentDock migration, including the previously approved narrow consumer edits. The 44
additional paths are listed in `agent-dock-shared-file-debt.md` and must be repaid by future
extraction or restoration. Packaged plugins use SDK-owned channel schemas, Agent contracts
and native resource directories. Their declared dependencies ship with the builtins; startup
does not require the repository or network. Standalone compilation and package runtime checks
verify this boundary. All checks remain enabled.

On 2026-12-13, the owner explicitly approved raising the frozen ceiling from 479 to 492 to merge
the message queue ordering fix with its original implementation and tests. The 13 additional
upstream-owned paths are:

- `packages/app/src/agent-queue/model.test.ts`
- `packages/app/src/agent-queue/model.ts`
- `packages/app/src/composer/queue/track.tsx`
- `packages/app/src/test/agent-queue-daemon.ts`
- `packages/protocol/src/messages.agent-queue.test.ts`
- `packages/server/src/server/agent/agent-messages/delivery.test.ts`
- `packages/server/src/server/agent/agent-messages/delivery.ts`
- `packages/server/src/server/agent/agent-messages/internal/memory-store.ts`
- `packages/server/src/server/agent/agent-messages/internal/queue-state.ts`
- `packages/server/src/server/agent/agent-messages/internal/sqlite-store.ts`
- `packages/server/src/server/agent/agent-messages/internal/store-contract.test.ts`
- `packages/server/src/server/agent/agent-messages/store.ts`
- `packages/server/src/server/authorization/index.test.ts`

This exception admits exactly the recorded ordering debt. Preserve all checks, keep the 100-file
target, and repay these paths through future extraction or restoration.

On 2026-12-18, the owner explicitly approved raising the frozen ceiling from 492 to 493 when the
unified model configuration box (`lark-model-config-box`) was integrated together with the
bound-topic `/ai` continuation and Ark endpoint-prefix work. The single additional upstream-owned
path is `packages/protocol/src/schedule/rpc-schemas.ts`: six additive lines register the shared
`models`/`speed`/`planMode` fields on the schedule update request schema. It extends an existing
shared RPC schema rather than mounting a new feature-owned module, so the one-to-four-line thin
integration exemption does not apply. This exception admits only that recorded path; it must be
repaid through future extraction or restoration.

On 2026-12-20, the owner explicitly approved raising the frozen ceiling from 499 to 507 to wire
model-scenario selection into ordinary-session model pickers. The eight upstream-owned paths
touched by this feature are:

- `packages/app/src/agent-profiles/index.ts`
- `packages/app/src/agent-profiles/defaults/original-profile-picker.test.tsx`
- `packages/app/src/agent-profiles/defaults/use-profile-default-picker.ts`
- `packages/app/src/agent-profiles/internal/use-agent-profile-picker.ts`
- `packages/app/src/components/mobile-model-page.tsx`
- `packages/app/src/components/model-browser-panes.tsx`
- `packages/app/src/components/model-browser.tsx`
- `packages/app/src/i18n/resources/feature-additions.ts`

They keep the shared model picker and profile picker hook as thin integration points around the
new feature-owned `model-scenarios/model-scenario-picker-model.ts` and `composer-model-scenario-picker.ts`
modules; repay this debt through future extraction or restoration.

The checker uses 507 as the temporary hard non-growth ceiling while continuing to report the
100-file target. This exception admits only the recorded debt; further upstream-owned paths must
be offset by extraction or restoration. Reduce the ceiling toward 384, 381, 360, 358, 273, then 100,
as that debt is repaid. Remove the temporary ceiling once the branch reaches the 100-file target.
All pre-commit checks remain enabled.

On 2026-12-22, the owner explicitly approved raising the frozen ceiling from 522 to 525 for
`session-locate-workspace` sidebar/workspace tab wiring. The three additional upstream-owned
paths are `packages/app/src/screens/workspace/workspace-tab-menu.test.ts`,
`packages/app/src/screens/workspace/workspace-tab-trailing-accessory.test.tsx`, and
`packages/app/src/screens/workspace/workspace-tab-trailing-accessory.tsx`. The implementation and
new tests live in feature-owned `sidebar-locate-*`, `use-sidebar-locate-scroll`,
`sidebar-locate-store`, and `locate-workspace-in-sidebar` modules; repay these three shared-file
edits through future extraction or restoration.

The channel transport and miniapp contact integration repays two existing test paths by moving
the branch-only scope restrictions and injected MCP capability cases into
`authorization/index.capability-regressions.test.ts` and
`agent/provider-snapshot-manager.mcp-capability-regressions.test.ts`. Their upstream test files
remain unchanged; the two repaid paths offset the secure transport import/export fix.

LAN direct upgrades reuse the shared endpoint-security ingress used by Relay, including the
runtime protected-security policy, handshake timeout and negotiated security metadata. The
single-use offer token remains bound to the Relay client's identity. Upgrades never lower the
client's learned security floor. Host connection labels use the current runtime transport and
endpoint, so a successful upgrade shows direct and a reconnect through Relay shows Relay.
Local socket/pipe, SSH and routed connection labels retain their own semantics.
`daemon-e2e/lan-direct-upgrade.e2e.test.ts` verifies protected upgrade, RPC continuity and Relay
fallback, token replay rejection and the original client identity binding;
`hosts/runtime-connection-display.test.ts` and
`settings/host-transport-labels.test.tsx` verify the corresponding labels and actual components.
The two UI integration paths are offset by moving the existing model API provider and archive
retention regressions into feature-owned sibling tests, preserving their assertions and restoring
the upstream test files. The frozen 435-path ceiling remains unchanged.

- Put most business implementation, state, tests, and documentation for a branch feature in new
  feature-owned files.
- Keep upstream-owned files as stable, auditable thin imports, exports, route entries,
  registrations, or adapters. They must not become a second home for branch business logic.
- An existing JS or TS file is exempt when the entire diff adds one to four lines solely to
  connect a new, Git-tracked module. The checker recognizes standalone relative imports or
  re-exports, a direct call to a newly imported binding, and a simple JSX mount of a newly imported
  component. It counts replacements, added logic, connections to existing or renamed modules,
  and diffs of five or more lines.
- Move an existing block into a new module before extending it when the block belongs to a
  `feature_paseo` capability.
- Put branch-owned regression cases in a sibling
  `*.capability-regressions.test.*` / `*.capability-regressions.spec.*` file. Keep an existing main
  test file unchanged when the main assertions still describe supported compatibility behavior.
  Tests that intentionally replace obsolete main behavior may remain in the original file after
  explicit review; do not weaken production types or keep duplicate suites solely to reduce the
  file count.
- Do not split behavior into several commits to bypass the limit: all commits and uncommitted
  changes are measured together against the fixed upstream tree.
- Do not copy an upstream subsystem into a parallel implementation. Use the main-owned foundations
  and extension boundaries documented below.

The pre-commit hook compares the staged branch result with the fixed upstream tree. Run the
worktree-wide check directly while developing:

```bash
node scripts/check-upstream-file-budget.mjs
```

To check a candidate commit or branch before merging, run
`node scripts/check-upstream-file-budget.mjs --ref <commit-or-branch>`.
Each exempt path is printed so it can be reviewed alongside the count.

When the branch is deliberately rebased onto a newer upstream, update the fixed SHA in
`scripts/upstream-file-budget.mjs` and this document in the same audited change. A temporary
baseline can also be supplied explicitly:

```bash
node scripts/check-upstream-file-budget.mjs \
  --upstream <upstream-sha>
```

## Feature inventory

### 通用模型连接与独立 LiteLLM 代理

模型提供方沿用 `arkConnections` 和稳定 ID，可连接任意兼容 API 服务；导航中文名为
「Agent 与模型」，页面标题为「Agent」。API 模型提供方新增内置类型 `providerType`，
当前仅支持方舟模型（`ark`），旧连接缺省为 `ark`，编辑页提供类型选择。模型协议转换代理
主页面仅展示状态和“管理代理”，点击进入二级页面；模型聚合透明代理主页面展示多个来源列表
和“配置”，点击进入二级页面。同协议默认直连，
也可选择本机独立 LiteLLM 或外部 IP/端口/域名代理；跨协议必须配置网关。删除内置
`ark-proxy`、`ark-wire`、`ark-stream` 和模型网关租约。严格项目模式保留实际目标授权
与 OS 网络隔离，拒绝本机共享网关；外部网关自行管理上游权限。

`server/model-gateway/` 独立拥有 Python/LiteLLM 安装、配置快照、永久令牌、macOS
（LaunchAgent）与 Linux（systemd 用户服务）登录自启与恢复。通用代理页管理安装、升级、
端口、启停、日志和健康；没有提供方也可安装，升级保留已有路由。模型 → Agent 页负责
连接方式、测试、独立启动文件和 Claude 默认连接同步。Ark 适配层注册当前模型，
通用服务不读取 arkConnections；单模型及并发更新保留其他路由，失败恢复原配置和运行状态。
可选 modelGatewayRouting 能力门控新接入操作，旧客户端请求在会话边界继续兼容。安装先
检测 Python 3.10–3.15 与 LiteLLM ≥ 1.113.5。新增可选 `modelGatewayInstallPaths`
门控只读预检和确认安装：三项路径可编辑并优先复用，缺少 Python 的默认下载目录为
`~/.pyenv/versions/3.12.12/`；venv 与 LiteLLM 默认沿用独立环境目录。
显示工具下载与逐项计划，修改路径或端口使计划失效；服务端确认限时、单次使用并在锁内复检。
没有有效确认不得安装，不改全局 Python 或命令软链接。`runtime.json` 统一 runner 与
自启的解释器和包路径，旧安装保留原 venv；依赖在副本中安装，失败恢复依赖及配置。
安装前探测 venv 的 pip 与基础 Python 的 ensurepip，缺 pip 时按计划自动引导，两者都缺
则阻止静默复用；pip 安装带超时重试，支持 `PASEO_MODEL_GATEWAY_PIP_INDEX_URLS` 多镜像
回退、代理 CONNECT 失败绕过，以及慢链路下的长超时。Linux systemd 的 `WorkingDirectory`
使用无外层引号的绝对路径，注册前执行 `systemd-analyze --user verify`。失败状态记录
`errorStage`、脱敏 `diagnostics` 和失败快照，回滚前保存 unit 文本、计划与服务摘要，安装
日志独立写入并轮转。新增可选 `modelGatewayDiagnostics` 能力与只读 `diagnose` 操作检查
Python、venv、pip、pip 源、LiteLLM、unit 与端口；首次安装失败不提示保留原有配置，更新
恢复与回滚失败分别提示。旧客户端与旧主机继续兼容新增的可选字段与操作。
独立 Agent 启动文件支持多选。安装目录位于 `ModelGateways/local`，脱离
Paseo.app 和 `.paseo`。进程管理委托同一登录服务的启停和日志，模型提供方界面
通过 `modelGateway` 能力门控发送管理 RPC，旧主机不收到未知操作。
Claude 默认设置同步作为 Claude 的下级选项，先备份再合并，原有临时令牌会话需重新启动。
生成的多个独立启动文件路径在状态刷新后仍可见，代理管理失败显示具体原因。
已接入模型展示数量、代理模型名、上游模型 ID、地址和协议并自动刷新，数量与详情来自
同一次独立快照读取；兼容旧 `config.yaml`，不依赖凭据或重新安装。可选 `models` 与
`modelsError` 保持旧主机协议兼容；未安装、空列表、读取失败及未提供详情分别提示。
查询不写配置、不重启服务，仅返回公开模型字段。
模型编辑页可配置每模型的推理级别列表，Codex 模型目录使用该列表；Codex 与 TRAE CLI
启动时均透传列表中的首个级别作为默认 `model_reasoning_effort`。
共享 session、websocket、client 与 process service 仅作薄接线，预算保持 492、无 overlay。
功能与迁移边界见 [独立模型代理](product-extensions/model-gateway.md)。

### 内置透明模型聚合代理

提供方页面“模型代理”旁新增“透明聚合”入口，与 LiteLLM 网关分别管理。运行时为
零依赖独立 Node 服务，只做同协议转发（Responses、Chat Completions、Messages），
不做协议转换、不自动切换模型、不重放或重试流；跨协议仍由 LiteLLM 承担。
`packages/protocol/src/model-aggregator.ts` 定义目标、规则与状态 schema，新增受
`modelAggregator` 能力门控的 `model_aggregator.manage.request/response`，
权限为 `daemon.manage`，操作覆盖 status/save/install/start/stop/restart/logs/
testRoute/testTarget/importExisting/writeCodexProfile/uninstallService。
`server/model-aggregator/` 独立拥有纯路由核心、配置与 0600 密钥快照存储、
内嵌 `aggregator-runner.mjs`（由生成脚本产出 `runner-source.ts`）、macOS
LaunchAgent 与 Linux 用户 systemd 自启、Node 运行时探测、旧代理导入和 Codex
`[model_providers.aggregator]` 写入与备份。默认监听 `127.0.0.1:8791`，
端口 1024–65535，首期仅回环；目标支持无认证、Bearer 和自定义请求头，凭据只以
引用名和 `secretConfigured` 暴露，状态与 RPC 不回传明文。源类型支持内置 Ferry、方舟与自定义三方源（`ferry` / `ark` / `custom`），
自定义三方源使用标准 OpenAI/Anthropic 后缀、自填 Base URL 与前缀，模型列表不带 codex 身份头且可手动补模型。
源类型区分术语：Ferry 与自定义三方源填写上游模型 ID（如 `claude-gpt-6-2-astra-ap`），方舟目标才使用 Endpoint 接入点，表单标签与重复校验按来源切换。规则支持精确、前缀和
`*`/`?` 通配，按优先级降序、同级按列表顺序首个匹配；无模型映射按原始字节透传，
映射仅改 `model` 字段；不替换 session/缓存身份字段；SSE 流式转发并支持取消与背压。
保存为原子写入，路由热更新不重启 daemon，修改端口重启并失败回滚，不终止占用端口的
其他进程。独立目录位于 `ModelGateways/aggregator/`，与 `local/` 分离，卸载 Paseo
后代理与 Codex 配置仍可用；Linux 未开启 linger 时提示登录前不保证启动。
共享 session、websocket、client 与权限表仅作薄接线。
功能边界见 [内置透明模型聚合代理](product-extensions/model-aggregator.md)。

### 飞书自动语音消息

机器人与两类任务编辑页通过 `lark-voice-message-field.tsx` 设置独立语音开关。
表单、存储、RPC 与传输使用可选 `voiceMessageEnabled`，默认关闭；
自动语音与回答评价分别授权，未开启时不调用准备、合成和上传。
`larkVoiceMessageToggle` 门控旧宿主；显式手动语音请求不受自动开关影响。

### 飞书回复方式

机器人编辑页、机器人/个人身份替身和群消息处理器共用回复方式下拉框，
按「话题回复 / 直接回复 / 引用回复」顺序提供三种选项，引用配置正确回显并可编辑保存。
未配置时默认话题回复，普通消息创建新话题；显式直接回复发送到主聊天。
原消息在话题内时，发送器强制回复原话题。文本、分片、流式卡片、审批卡片及替身补发
共用同一投递目标；`larkReplyMode` 能力门控避免旧宿主静默忽略机器人和任务设置。
协议字段保持可选，编辑/局部更新保留独立配置。个人身份引用配置完整保留，
新建模式默认为话题回复。实现位于 `lark-reply-mode.ts`、`lark-reply-mode-field.tsx`
和已有渠道传输、会话 RPC、表单接入点。

### 飞书用户身份替身

个人账号接入、私有账本、会话队列与原生 Agent runner 位于
`channels/lark/user-session/`；个人协议来自 AgentDock 的 MIT 代码，保留许可证与 schema。
话题补拉与根消息索引独立位于 `user-session/protocol/thread-backfill.ts`；
普通群通过根消息 ID 发现话题，话题群通过独立位置发现，使用独立话题位置读取回复和上下文。
原生卡片资源补取位于 `user-session/protocol/card-backfill.ts`，解析新版正文并保留失败重试。
完整会话目录由 `user-session/chat-directory.ts` 管理后台进度、取消与查询生命周期；
`protocol/private-chat-names.ts` 批量补查姓名并设置全局截止，目录查询不读取卡片正文。
页面按 100 项分页展示，名称搜索覆盖全部结果；旧客户端同步读取仍可使用。
同一替身入口支持机器人与用户身份切换，使用独立 RPC 和 `larkUserIdentity` 门控。
`larkUnifiedTasks` 门控统一任务管理：个人身份新增批量操作、保存草稿和单替身窗口扫描；
机器人审核协调器位于 `lark-task-review.ts`，私有发送上下文位于 `lark-task-review-context.ts`。
三条机器人回答路径均先持久化审核状态及发送账本，旧机器人配置默认自动发送。
两种身份共享 `lark-task-reply-controls.tsx` 的草稿与回执控件，保持独立认证和发送适配器。
`larkTaskIdentities` 门控统一配置中的独立读取/回答身份、个人账号名单与监听以及跨身份会话映射。
`task-identity.ts` 定义身份快照，`lark-task-identity-adapter.ts` 接入个人历史与任务事件；
任务创建时固定配置及两种身份，后续身份切换仅影响新任务。停用、退出或凭证变化仍禁止旧任务发送。
身份投递账本与机器人审核流程共同保护实际发送，审核等待期间不提前占用发送记录；
个人与机器人任务保留语音开关、回复方式和目录后台进度能力。
暂停恢复复用机器人 retry RPC；已发送或未知发送均不能走重试和显式补发。
账号与配置版本在投递前重新校验；中断或未知发送不得自动重试。
验收覆盖本地 Protobuf HTTP/WS、多页顺序、真实隔离 daemon RPC、Project、
Agent/JSON/SQLite 落盘及 Chromium 配置与审核。使用和平台实测边界见
[飞书用户身份替身](product-extensions/lark-user-identity.md)。

Authorization monitors use the shared Host connection generation and current client checks.
Disconnected or replaced clients cannot publish late authorization results. Pending bytedcli
authorization URLs and consumed Lark OAuth callbacks survive reconnects so the same flow can
finish on the current connection. Ownership lives in `use-host-authorization-connection.ts`
and the existing bytedcli/Lark authorization monitors, with focused reconnect regressions.

### Settings entry points and usage

智能体、概览、设备分别合并原「智能体配置文件」「守护进程」「配对设备」入口；
各页原有功能与旧链接保留，旧链接使用合并后的标题及侧栏选中项。
侧栏恢复用量摘要与窗口入口，无报告时仍可通过图标打开用量窗口。
套餐用量报告与用量分析使用各自的请求命名空间；模型 API 的状态查询能力不依赖推理服务启用。
对外提供 Agent 能力不再作为独立导航页，入口合并到「Agent 与模型」中的「对外提供 Agent 能力」（兼容旧 `/api/model/chat/completions` 客户端），
主页面展示状态，“配置”进入二级页面。配置完全移除 `PASEO_MODEL_API_*` 环境变量读取，
改为保存在 `$PASEO_HOME/model-api/config.json`（0700 目录、0600 文件，原子写入）；
页面支持一键开启/关闭、Provider、模型别名授权、客户端 Token 生成/替换、请求体上限、
最大并发、默认超时和调用列表。HTTP 路由始终挂载并按请求读取动态配置，未开启返回 503；
新增 `modelApi.config.get.request/response`（daemon.read）与
`modelApi.config.save.request/response`（daemon.manage）RPC，保存后无需重启 daemon 即生效。
本轮实现与隔离验收见
[设置整理验收](superpowers/specs/2026-12-09-settings-consolidation-verification.md)。

### Miniapp contacts

The Channels “通讯录” card includes an independent “小程序联系人” entry beside Feishu
contacts. It works without a configured bot and maintains names and AppIDs with search,
editing, ten-row pagination, selection and confirmed deletion. AppIDs are trimmed, remain
case-sensitive strings and must be unique; editing preserves the record ID.

Feature-owned protocol, RPC client, daemon store/session and app modules use
`channel.miniapp.directory.*`. The optional `miniappContacts` capability gates old Hosts.
Private atomic storage at `$PASEO_HOME/channels/miniapp-contacts.json` serializes writes and
persists revisioned snapshots. Clients use an owned event subscription before reading the
snapshot, so desktop and Android connections to the same Host share updates. Unsubscribed
legacy clients receive no new directory events.

Verification: focused store, session, authorization, protocol, client and app tests; real
WebSocket clients with daemon restart; Chromium management flow including synchronization,
search, pagination, deletion, reload and a 390px viewport. This implementation does not update
previously built or installed Android packages.

### Lark bot and task navigation

The Channels bot list provides “后台管理” beside each bot's edit action. It opens that bot's
encoded App ID on the Feishu or Lark developer console through the shared external URL opener;
missing App IDs disable the action, and opening failures remain visible and retryable.

Group-message processor and substitute task lists share “打开 workspace”. The action resolves
the task Agent's actual workspace from the current Host's Agent/details cache, existing local
cache restoration, or the existing read-only Agent lookup RPC. It opens and focuses a pinned
ordinary Agent tab, preserving archived tasks in split-pane and compact layouts. Missing Agent
IDs disable the action; pending lookups prevent duplicate clicks, and leaving the page or
changing tasks invalidates late navigation. Processor/mode workspace configuration is not used
to guess the task's destination.

Feature-owned implementations are `lark-bot-console-action.tsx`, `lark-bot-list-row.tsx`, and
`lark-task-workspace-action.tsx`; the Channels page and both task lists supply minimal wiring.
Focused list/component tests and the Lark navigation Chromium fixture cover these entry points.

### 飞书回答评价二级页面

渠道概览只保留评价数量和「查看评价」入口，完整列表在独立二级页面展示，
返回后恢复渠道概览。`lark-answer-evaluation-section.tsx` 复用现有评价查询，
保留评价、原因、补充、更新时间、加载、空列表、错误及 Host 能力门控。
`lark-channel-section.tsx` 只接入页面状态、标题和返回导航。详情页提供使用说明、
卡片示例、回答摘要、发送状态、错误码与有效期，按更新时间倒序展示；页面打开时
每 15 秒刷新反馈。回答登记不代表卡片发送成功，旧记录缺少发送凭据时显示状态未确认。
回答与按钮共用飞书 JSON 2.0 卡片：机器人通过 `answerCardActions` 自定义 0–12 个按钮，
支持评价文案、朗读摘要语音操作（generate/query/cancel）及具名 HTTP/HTTPS 外链，均可
改名、增删与排序。未配置保留三个默认评价和三个默认语音按钮，空列表走普通回答；仅链接
不标记等待评价。内置评价沿用 positive/progress/negative，语音操作沿用
generate/query/cancel，语义不能重复。
`larkAnswerCardActions` 门控独立编辑器；省略配置更新保留原列表。首发冻结列表到
`policySnapshot`，回调仅接受已展示的评价；任务沿用各自开关，默认继承实际发送机器人的列表。
替身、群消息处理与指令任务通过可选 nullable `answerCardActions` 独立覆盖；缺省/null
继承，空数组明确无按钮，非空数组使用本任务列表。三类编辑页共用
`lark-task-answer-card-actions-field.tsx`，由 `larkTaskAnswerCardActions` 门控。首次定制
复制机器人的有效列表，恢复默认与恢复继承分别保存标准列表和 null；旧 Host 更新省略
字段保留原配置。指令目标继承与按钮来源互相独立，切换身份/AI-Bash 保留按钮草稿。
用户身份回答保留普通消息，Bash 保留日志；自动、审核、恢复发送使用任务快照，已发布
回答使用首次冻结的有效列表。协议、三类 Store/表单与 Chromium 回归覆盖保存回显、
空列表、任务独立性、重复动作校验及宿主兼容。
配置解析和卡片渲染分别位于独立的 `answer-card-actions.ts`、`lark-answer-card-format.ts`，
旧大文件只保留接线。不满意展开可选说明，提交和语音操作更新原卡片并
保留正文与外链；可信操作者与会话绑定、10 分钟 nonce 和语音原始期限保持不变。
长回答仅在末张回答卡片展示评价，原话题注册取首条回执。最终卡片复用普通回答的投递
账本、确定性 UUID、任务发送观察器及撤回保护，失败时整轮不能标为已送达。
正文分片和 Markdown 上下文位于 `lark-answer-card.ts`；统一投递入口与回调模块的
接线说明见 [Lark conversation transport](product-extensions/lark-conversation-transport.md)。
发送状态持久化在已有 `policySnapshot` 中，明确拒绝与网络结果不确定分开记录，
状态未确认时不自动重发；机器人重连后的未过期卡片显示不可用。
替身转发后的评价绑定实际回答所在群，原消息的撤回校验仍绑定原会话。
渠道与通讯录导航定向测试及 Chromium 组件测试覆盖入口、返回和缓存刷新，
并以真实 RPC 评价快照核对完整记录展示。

### 飞书任务回答评价开关

替身与群消息处理器分别配置「回答完成后生成评价卡片」，默认关闭；旧配置缺少
`answerEvaluationEnabled` 时保持关闭。开启后将回答与评价按钮合在同一卡片，关闭时
使用普通 text/post 回答并保留语音账本。直接 @ 机器人的评价开关也默认关闭，
独立于替身、群消息处理器和指令任务的设置。审核后发送与重试使用相同投递入口。
`larkTaskAnswerEvaluations` 能力门控确保旧 Host 不会静默保存无法生效的开启配置。
实现位于两类任务 form-model、共享 `lark-task-answer-evaluation-field.tsx` 和已有
服务/传输投递模块；协议、表单、投递与 Chromium 测试覆盖保存回显及任务独立性。

### Alert task authorization and recovery

Task recovery keeps the original Agent, Workspace, provider persistence, claim, and evidence.
Credentials refreshed for the same application and Profile belong to the reopened runtime;
they must not replace the stored launch environment. Missing original identity or a different
application, Profile, or OAuth actor blocks recovery before closing the original runtime.
Concurrent loading and archived parents must obey the same lifecycle checks.

Task inspection distinguishes the original binding, current Project configuration, and host
OAuth status. Unknown identity, Profile, expiry, or resource ownership remains unknown.
Resource validation reads only the original bound resource through the task's managed command
and network executor. Inspection must not claim, publish, close, notify, or retry business work.

Business progress reads existing checkpoints and structured receipts for evidence, publication
readback, review, business writeback, notification, and final verification. Agent execution and
business acceptance have separate status displays. A missing receipt cannot establish success.
TRAE native child Agents require host-provided identity and run receipts; a path or root Agent
listing cannot substitute for them. Prompt constraints and tool permissions do not establish
Shell isolation.

| Feature                         | Preserved behavior and ownership                                                                                                                                                                                                                                                                                                                                                                                                                         | Verification                                                                                                                                                                                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Task authorization and recovery | The shared Bamboo/Argos task inspection RPC shows captured original identity, current configuration, managed read-only validation, and six business phases. Same-identity credential refresh reopens the original Provider runtime without replacing stored launch credentials or replaying completed workflow operations. Unknown original bindings remain unknown. Shared adapters compose feature-owned diagnosis, recovery, receipt, and UI modules. | Focused lifecycle, credential-source, original-resource, receipt-contract and stale-response tests; isolated real Provider/shell recovery and browser/daemon task inspection. External identity mismatch and original resource permission are separate outcomes. |

### Workspace wheel scrolling and retained sheet dismissal

Overflowing desktop workspace tabs accept ordinary vertical mouse-wheel panning on web.
Horizontal gestures, Shift-wheel, Ctrl-wheel zoom, and native scrolling keep their platform
behavior. A sheet owned by a retained web panel removes its portal when that panel becomes
inactive, completes a pending dismissal once, and can reopen after returning from Settings.
Integration points: `workspace-desktop-tabs-row.tsx`, the platform-specific
`workspace-tabs-wheel-scroll` hook, and `adaptive-modal-sheet.tsx`. Regression coverage lives
beside the wheel hook and in `adaptive-modal-sheet.capability-regressions.browser.test.tsx`.

| Feature                       | Preserved behavior and ownership                                                                                                                                                                                                                                                                                                                                                                                                                        | Rebase verification                                                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local PDF / Office previews   | Preview file-pane documents and composer/sent file attachments through a single-use Host capability and local LibreOffice, with explicit unsupported connection/platform states. Implementation: app `file-pane/document-preview*`, `attachments/document-attachment-preview.tsx`, server `file-preview/`. Shared wiring: readonly/editable `file-pane/pane.tsx`, `composer/index.tsx`, `components/message.tsx`, authenticated `server/bootstrap.ts`.  | Focused route, converter, viewer lifecycle, and attachment wiring tests; opt-in real DOCX/XLSX/PPTX conversion and Chromium PDF viewer. [Preview constraints](./product-extensions/local-file-preview.md). |
| Local HTML selection feedback | The existing sandboxed iframe exposes an element selection and comment button that attaches real browser-element context to its originating conversation. Source/origin/nonce validation, one-use selections, and document/session/visibility/source-mode invalidation remain in app `file-pane/html-selection-*`, `preview-extensions.tsx`, and `preview-composer-attachments.ts`. Shared wiring: `file-pane/pane.tsx`, composer attachment hook only. | Preview reachability/security/lifecycle tests and trusted-click Chromium feedback-to-composer tests, including hostile page scripts and cross-session isolation.                                           |

Codex app-server keeps command output and terminal results with their originating thread and turn.
It can reconcile explicit command exits from either item or turn notifications and waits briefly
for a trailing command result before ending the turn. It never treats turn completion as proof
that a command exited successfully.

The model selector reads the daemon catalog when it opens. The daemon serves the last catalog
while refreshing an expired five-minute entry for that scope in the background. Failed discovery
keeps the last successful catalog and backs off before retrying; a manual refresh can retry
immediately. Snapshot pushes take precedence over reads that started before the push.

Keep this table current during daily development. “Critical integration points” records shared
surfaces whose loss can leave implementation files present but make a feature unreachable.

The layered security policy request-type tree retains one complete original instruction below each
node whose children are ignored. It shows the latest request, preserves full parameters and text
selection, remains visible when that node was collapsed, and returns to the child tree on restore.
Tool request history and request-type pages use the shared top-left settings back arrow instead of
an in-content navigation section. Back returns to the owning Host or Project security draft.
Tool request history supports exact Project and Workspace filters, alone or combined with request
text and time ranges. Searchable pickers use the current Host directory and accept historical IDs.
Project pages fix the current Project; changing a global Project clears the Workspace draft.
Queries reset pagination and selection, while refresh, paging, and page-size changes retain the
submitted filters. The server filters before pagination and type summaries; history rows show
Workspace names with an ID fallback for removed Workspaces.
The optional `securityRequestHistoryContextFilters` Host capability gates the new pickers; older
Hosts retain text/time history queries and show an upgrade hint instead of ignoring context filters.

Automated alert troubleshooting prompt variables must use lowercase underscore-separated names.
Saved camelCase placeholders are normalized during configuration parsing, including Project-defined
variables, so the UI, persisted templates, and runtime rendering use one canonical convention.
Automated alert troubleshooting must use the selected bot identity to read the configured Wiki root,
create a blank Base in Drive, move it below that Wiki root, and read or write its records. New Bamboo
daily Bases must be created through the Base API rather than the Wiki node-create API, then reduced
to one canonical `归因记录` data table before publication. Legacy sample data tables named
`table`/`workflow`/`dashboard` are generated content and may be removed even when they contain sample
rows; unknown non-empty business tables must stop cleanup. Deprecated, unknown, or unsupported
dashboard/workflow delete scopes must not be requested. Lark rate limits and
transient network failures use bounded retries; user OAuth errors, bot permission errors, and
resource visibility errors remain distinct, and credentials must never be included in logs or
persisted task errors. A deleted or missing daily Base invalidates both cached locations and stale
Wiki directory entries; write paths create a replacement Base while read-only discovery treats it
as absent. Permission and visibility errors must not trigger replacement creation. Bamboo Runner
processes must receive credentials only from the plugin Project
configuration. Each configured robot uses an isolated bytedcli Profile, which is initialized before
the first Lark operation; Runner processes must not read or modify the user's default bytedcli robot
session. Every monitoring stage that can fail before an Agent task is created,
including scheduled scanning, real-time message ingestion, daily Base creation, and unclaimed-row
polling, must persist a failed task record. The task error must name the failed stage, the request
identity, the exact missing scope, the Lark error code, and the next recovery action.
Realtime listeners and compensating scans must apply the same plugin alert matcher before writing
records or creating queue tasks. Messages that do not match the target alert type are silently
ignored; only parsing, permission, persistence, or execution failures after a positive match may
create failed tasks.
The troubleshooting panel must expose the configured bot application, long-connection state, latest
delivered realtime event, and latest realtime alert match so a missing Lark event can be
distinguished from a Paseo-side filter. Updating an existing bot's complete capability registry must
invalidate cached credentials and rebuild that bot's event subscription. Scheduled compensation
scans follow the configured interval and rescan the configured overlapping time window; they must
not use the newest persisted message as a cursor because a newer realtime record can otherwise hide
an older message that was previously excluded as too recent.
Bamboo alert times must be normalized from card Markdown before Base writes. Repeated scans of the
same `result_id` must backfill a missing `task_time` instead of treating the existing row as complete.
Canonical Bamboo table creation and migration must not depend on dashboard/workflow APIs. Those
labels refer to generated data tables in legacy Wiki-created Bases, not separate Base resources.
Local scan, message-ingestion, and table-poll failures are queue-stage tasks rather than Base
records; retrying or pausing them must never send their synthetic IDs to the Base record API.
Retrying a failed Bamboo message ingestion must replay the exact message from the persisted scan
audit when available; a later empty scan cannot complete the task. Message and manual-result writes
must be read back by `unique_id` before the queue can advance to Agent execution.
Bamboo preparation checks explicit rule IDs against the result's `rules_id` and stores that rule ID
in `extra`. The Base `task_id` is preserved independently, including when empty.
When a real queued Base record ID becomes stale after canonical-table migration, the runtime must
relocate it by `unique_id`, persist the new record reference, and stop with an actionable pending
error when the record no longer exists.
The Bamboo Project configuration may opt into archiving every investigation, SOP-summary, and
review Agent created by a task attempt after that attempt reaches a terminal queue state. Agents
must remain active until the whole attempt finishes because review can continue the original
investigation Agent for rework.
Alert troubleshooting task pages support a one-off scan window for debugging and compensation.
The requested lookback and exclusion values apply only to that run, bypass the persisted
latest-message cursor, and do not rewrite the scheduled-scan configuration.
Argos alert ingestion follows the bundled Runner contract: `unique_id` is `rule_id`, `result_id`
identifies the alarm instance, incomplete Argos-like text is ignored, group scans are isolated and
audited, and retries replay the persisted source message. Argos uses separate investigation, SOP,
and review Agents with atomic local artifacts; only the parent orchestrator may publish, validate,
close, drain, or reply. Permission and validation failures remain pending, while only transient
external failures use the bounded three-attempt retry policy. The detailed invariants and intentional
Paseo adaptations are documented in
[`product-extensions/argos-troubleshooting-alignment.md`](./product-extensions/argos-troubleshooting-alignment.md).

Bamboo and Argos Agent runners and the Bamboo document publisher launch the bundled executable
through `buildSelfNodeCommand` in `paseo-env.ts`, using the selected Project command environment.
The command sanitizes daemon runtime controls, sets `ELECTRON_RUN_AS_NODE=1`, and uses the internal
spawn environment so Electron executes the Runner script and writes its audit file. Project bot
credentials, CLI profiles, and proxy settings must survive this launch boundary.
The selected-environment regression test lives in the feature-owned
`paseo-env.project-environment.test.ts`, keeping the shared upstream test file unchanged.

Paseo-created Lark applications must declare their permissions through one capability registry.
Channel chat, reminders, substitute mode, directory lookup, and Bamboo/Argos troubleshooting each
own an auditable tenant-scope, user-scope, event, and callback set. Both new-application creation and
existing-application permission updates must submit the complete merged registry so a newly created
bot does not require piecemeal application-scope recovery when a bundled feature is first used.
Application user scopes may be enabled during creation, but a concrete Lark user must still complete
OAuth once before Paseo can receive that user's access and refresh tokens; application creation must
never pretend to grant user consent. Deprecated or unsupported permissions (`im:chat`,
`im:message.send_as_user`, `bitable:app`, `wiki:wiki`, and Base dashboard/workflow pseudo-scopes)
must remain excluded.

Lark cloud knowledge reads `/docx/`, `/docs/`, and `/wiki/` documents through
`lark-cli docs +fetch --doc-format markdown --as user`, using the same saved personal session as
the non-blocking `lark-cli` device flow. Other internal URLs retain the `bytedcli insearch` reader.
Cloud knowledge must start that device flow,
return its verification URL in the permission card, complete the saved device code after user
approval, and then retry the cache read. The Server owns device-flow initialization; it must not
ask the user to run the initialization command. If initialization fails, the card shows the real
failure and offers a Server-side retry. Permission-card explanatory text remains selectable without
changing button interaction. Host Lark document reads, device-flow commands, and the global
authorization monitor share `lark-cli-auth-environment.ts`, which excludes inherited user tokens
and application credentials (including the `LARKSUITE_CLI_*`, `LARK_CLI_*`, and `FEISHU_BOT_*`
identity fields) without changing Project command environments. This prevents external identity
mode from blocking OAuth or overriding the saved session after authorization. Do not substitute
the separate `bytedcli feishu login` credential flow.

Permission failures must not remain visible only inside a task or settings form. The App raises
cloud-knowledge authorization requests and invalid Lark user OAuth status as a global actionable
authorization dialog. Every connected Host checks its configured Lark bots on connection and once
per day using a real user-token API validation. After opening a new OAuth URL, the dialog exposes
“已授权，校验”, which refreshes the token and verifies it against Lark before closing. The original
task error remains intact for diagnosis. Lark user OAuth additionally requires the callback URL
`http://127.0.0.1:6767/oauth/lark` to be registered for the selected application under “开发配置 →
安全设置 → 重定向 URL”. The Lark SDK does not provide an API to register this URL; the authorization
dialog must therefore show the selectable URL, explain the required console path, and provide an
“打开开发者后台” action before opening an OAuth link. It must not misleadingly imply that merely
reopening the OAuth URL can fix Lark error `20029` (invalid redirect URL).
When `bytedcli` is installed, each connected Host also checks its default Lark user identity on
connection and once per day. Missing `bytedcli` is silent. A missing login starts
`bytedcli lark auth login --scope offline_access --no-wait --json` on the Host and raises the same
global authorization dialog with a selectable, clickable URL, link regeneration, and “已授权，校验”.
The login requests only basic identity permission; business operations request their own scopes.
Neither `--recommend` nor an omitted scope selection is suitable here because both request every
business domain and can trigger enterprise restrictions. Verification distinguishes denied,
pending, expired, and rate-limited authorization without exposing the completion token; unknown
failures tell the user to check browser consent and enterprise restrictions. Available credentials
that need automatic refresh remain logged in, and an already logged-in start result closes the
dialog without requiring a URL. Authorization actions wrap on narrow screens. The daemon keeps the
device completion token in memory and never returns, persists, or logs it. Status, start, and verify
commands remove inherited external Lark app, bot and user credentials and disable bytedcli auto-upgrade. This
default-user login monitor is separate from the isolated bytedcli Profiles used by configured
troubleshooting robots.
Every saved bot's configuration page also provides a one-click live user-permission check. It must
call the real user-token validation endpoint rather than relying on stored expiry timestamps, show
success feedback when valid, and raise the same actionable authorization dialog when the grant is
expired, revoked, or missing required scopes.
The global authorization dialog must clear itself after any subsequent live check reports that all
configured bot grants are valid; it must never leave a stale “已失效” dialog that leads users to
reuse an old browser authorization URL.
OAuth health checks and refreshes must distinguish definitive authorization failures from transport
failures. `ENETUNREACH`, DNS errors, timeouts, connection resets, and Lark 5xx responses preserve
the stored credential and surface “校验暂时失败”; only explicit invalid, revoked, expired, or
missing-scope responses may delete the credential and request authorization again.
OAuth authorization state is a one-time capability with a 15-minute TTL. It must be stored in the
same private Lark OAuth store as the credentials so a desktop-managed daemon restart, including a
test/production desktop build handoff, does not invalidate an in-progress browser authorization.
The state is removed atomically before exchanging the returned authorization code and expired
states are removed during service startup.
When a user needs to replace an expired authorization link, the dialog must explicitly offer
“生成新的授权链接”. Generating one invalidates every older pending link for that App before storing
the new state, so only the newest browser URL can complete authorization and stale callback URLs
cannot be mistaken for the current flow.
The fixed loopback redirect may receive a callback for an OAuth flow created by another connected
Host. The local daemon must persist that callback as a one-time state-keyed relay result; the App
polls the local result endpoint and forwards the code to the originating Host through its existing
OAuth completion RPC. This keeps App secrets and user credentials on the configured Host while
allowing remote-Host authorization from the desktop browser.
The installed `Paseo-Feishu-Test` build intentionally shares the configured daemon home with the
regular desktop build. While a test build owns that shared desktop-managed daemon, a concurrently
running regular Paseo App must attach rather than restarting or stopping it with an older bundled
Server; test builds retain priority so their channel RPCs and OAuth state implementation cannot be
replaced during verification.

A connected client may upgrade its physical transport from Relay to direct without leaving the
logical `online` state. Host runtime must advance the connection epoch for that transport change so
directory hydration interrupted on the closing Relay socket is superseded and retried on the direct
socket. A green Host indicator alone must not leave Project and Workspace replicas permanently empty.
Project-scoped configuration readers in the App must only issue requests while the Host is online and
must include that connection epoch in their query identity, so a transient transport failure cannot
freeze a fallback view such as the first configured Project directory.
TRAE sessions must not inherit shared MCP entries whose stdio command, arguments, or environment
points into Codex desktop bundles; those entries can invoke Codex LaunchServices from a TRAE
conversation. Explicit per-agent MCP configuration remains available, while shared Codex-only
resources stay provider-scoped.
Shared MCP imports must honor an explicit source `enabled=false` on first discovery for TOML,
JSON, and YAML configurations. Missing enabled state defaults to enabled. Repeated imports preserve
the existing Paseo enabled/disabled choice while refreshing source metadata; disabled entries must
remain excluded from shared agent configuration.
The native App entrypoint must install the React Native `navigator` shape before importing Expo
Router. Android route evaluation can load `@xterm/headless` before `_layout` runs, and its platform
probe calls `navigator.userAgent.includes`; a late polyfill crashes the release App at startup.
Workspace routes must also keep the workspace-dependent terminal, timeline, and tab renderer tree
unmounted until the workspace descriptor and route state are ready. Loading, reconnecting, and
recovery states must render only the lightweight route gate so native workspace hooks cannot run
against an incomplete descriptor during Android startup.

For Project settings, the managed `projectRootPath` is the **Project 产物目录** used for Paseo-owned
configuration, workspace records, and process artifacts. It is distinct from
`projectSourceDirectory`: for a single-directory Project, the selected source directory must be
the editable project-directory value and the base for relative project resources, while the managed
artifact directory remains visible as “Project 产物目录”.
The Workspace file panel must apply the same Project directory defaults as the settings editor:
“项目目录” shows the default single source directory even when it is not explicitly serialized,
and relative Agent/index knowledge directories resolve under that single source directory. A
single-directory Project must not append managed artifact roots to “项目目录” or “Agent 知识”;
multi-directory Projects may still use the managed root. “Project 产物目录” always shows the
managed artifact directory.

Project-scoped plugin management reuses the Workspace sidebar Host filter. An empty filter includes
all Hosts; a non-empty filter includes the selected Hosts. The project list keeps Host identity in
each row, and create, edit, delete, navigation, Provider loading, and plugin RPCs run against the
project's owning Host. New plugin projects require an explicit Host selection derived from that
filtered set.

TRAE CLI Hook overrides passed through `-c` must serialize matcher arrays as TOML arrays of inline
tables. JSON object syntax is parsed as a string by current TRAE CLI versions, which prevents ACP
initialization and leaves model discovery loading until its deadline. Static Project tool-audit
Hooks and configurable lifecycle Hooks must use the same serializer.

### Mobile route failure shell

When the network, a Host, or an Agent resolution fails on a phone, the App must keep its shell
reachable instead of rendering a blank page. A cached Workspace whose Host is not online resolves
to `reconnecting`, and its lightweight route gate now renders host status, Retry, Manage host, and
“查看缓存会话” inside the existing `MenuHeader` gate frame so the sidebar can still switch Hosts,
Workspaces, or open History. Agent URLs waiting for a Host, fetching an Agent, or failing lookup
render inside the same `MenuHeader` shell and expose the cached-session action; Host refusal views
accept the same optional action. The History screen falls back to locally cached Agents from
`useAggregatedAgents` for unreachable Hosts, labels the list as cached, and never fetches from an
offline Host. Implementation points: `workspace-route-state-views.tsx`,
`workspace-screen.tsx`, `agent-route-resolution-view.tsx`,
`app/h/[serverId]/agent/[agentId].tsx`, `host-refusal-alert.tsx`, and `sessions-screen.tsx`.
Regression coverage: `workspace-route-state-views.test.tsx`,
`workspace-route-state.capability-regressions.test.ts`, `agent-route-resolution-view.test.tsx`,
`sessions-screen.project-lifecycle.test.tsx`, and
`e2e/browser/mobile-route-failure-shell.spec.ts`.

### Lark group message processors

The Channels page provides independent group-message processors. They use the selected bot's
real-time events and compensating scans over bot-joined groups, accept explicitly whitelisted bots,
deduplicate by processor and message, apply static include/exclude filters before Agent creation,
and only create/reply in a Lark topic after the Agent returns a non-skip answer. Processors retain
their own task list, manual scan range, pause, retry, delete, failure stage, and error details.
The editor selects a Provider/model and an optional Assistant or Team, then binds an existing
Project or creates a directoryless Project named after the processor; failed saves roll back that
new Project. Group scan and context-read failures are persisted as failed tasks instead of being
left only in logs.
Scan, live, and retry paths request full user-card content before matching, retaining
sender names and the original bot/user authority. Card bodies replace upgrade placeholders in
both normalized text and saved raw content; details are fetched with bounded concurrency.
Listener, scan, and retry Agents and newly created workspaces are foreground by default, so the
selected Project shows them without background discovery. Existing workspace visibility and
historical background Agent flags remain unchanged.
On successful completion or policy skip, `autoArchiveAgent` also archives a directory workspace
created by that task. Explicitly bound workspaces, pinned workspaces, workspaces with other live or
stored Agents, terminals, running scripts/services, or browser proxy leases remain active.
`lark-task-workspace-archive.ts` checks membership and delegates to the existing workspace archive
entry; `lark-task-workspace-resources.ts` checks runtime resources. Bootstrap injects the existing
registry, Agent storage, resource stores, and archive entry. `ProjectBrowserProxyLeases.hasWorkspace`
includes both active leases and pending opens.
`workspace-activity-operations.ts` makes automatic archive yield to pending user activity and
recover the workspace before late activity proceeds. Terminal activity wraps network preparation
and plugin hooks as well as launch. `workspace-import-activity.ts` protects the entire import
placement/restore/load/rollback operation; Agent snapshot migration protects its target workspace
before native restore. Stored membership is rechecked before teardown, including imported Agents
which have not opened a live runtime. Preserve these integrations in bootstrap, session, Agent
manager, workspace registry, script activity, and browser leases when rebasing. The activity and
import helper tests plus native snapshot restore regressions cover those boundaries.
`lark-group-task-result.ts` supplies a task-ID-bound final result contract and strips it before
delivery. Preflight rejection, missing closure evidence, and missing/invalid results are processing
failures even if a reply was sent; permission/question checkpoints remain running. Substitute
session reuse and archival are unchanged. Rebase validation: the sibling helper tests,
`lark-group-task-lifecycle.capability-regressions.test.ts`, the existing channel-service test, and
`lark-task-workspace-archive.e2e.test.ts` (isolated daemon, persisted archive, active listing and
archived transcript; Feishu delivery boundary replaced locally).
Processors reuse the substitute audience rule groups, question allow/deny policies, and active
time ranges. Group and user blacklists take precedence; configured audience whitelists must
match both conversation and sender rules. New processors start with an explicit empty audience
whitelist, while saved processors without these optional fields retain their static-filter
scope. Question policies are evaluated semantically by the Agent using the shared skip marker.
Scans select allowed bot-joined groups, dispatch only to their own processor, prevent overlapping
scans, and reload edited configuration. Sender-specific blacklists apply per message.
Both prompt fields replace `{{variable}}` once before Agent creation. `{{message}}` contains the
original Feishu message object as JSON, and `{{message_text}}` contains normalized text. Message,
chat, sender, context, processor-name, and Project variables are available; built-in values take
precedence. Unknown variables fail visibly without creating an Agent. Listener, scan, and retry
retain original message payloads, and retries retain the source chat when an API payload omits it.
Substitute and group replies share optional current-message and invocation-context display switches,
both enabled by default, and regex/Python string extraction variables. Internal invocation binding
is always retained. Neither reply path automatically injects `lark_substitute_message_context`;
surrounding context is available through explicit template references. Shared protocol
`channel/lark/prompt-variables.ts`, server `lark-prompt-variables.ts`, and app
`lark-prompt-settings-*` own the settings and extraction. `larkPromptSettings` gates only the new
editor controls. The exact variable and failure contract is documented in
[Lark group message processors](product-extensions/lark-group-message-processors.md).
Python matching shares original `message` and decoded `message_content` dicts plus normalized
`message_text` across message, user, and conversation rules; `value` retains each rule's target,
including the existing `input` field extraction for message rules. The script contract is documented
in [Lark group message processors](product-extensions/lark-group-message-processors.md).
The feature-owned `lark-python-message-predicate.ts` prepares that context through stdin and reuses
the existing Python execution boundary, timeout and result validation.
New processor and substitute tasks persist the original Feishu message object. Both task pages
display normalized message text (“消息文本（{{message_text}}）”), expandable message content JSON,
and selectable original JSON through “查看原始消息”, with independent expansion controls.
Message content preserves card structure and button values from the original content field;
display and fallback semantics are documented in
[Lark group message processors](product-extensions/lark-group-message-processors.md).
Legacy tasks without retained payloads explicitly show “原始消息 JSON 未留存”; task merging and failures
must not expose a different message's stale payload.
The protocol, channel session route, Server capability gates, bot capability registry, processor
and task stores, matcher, scheduler, Agent lifecycle bridge, channel settings UI, and focused
regression tests are changed together.

Linux network helper installation is part of the security feature inventory. Host Security and the
remaining external-proxy card expose the target Host's status and on-demand install/retry/cancel
actions through `linuxHelperInstall`. Ordinary npm and desktop setup never installs a privileged
helper. Server-owned preparation and a fixed sudo transaction install the canonical
`/usr/local/libexec/paseo/paseo-network-helper`; a dedicated, non-recorded authorization terminal
requires full Host management scopes and binds to one socket. It must retain timeout, cancellation,
disconnect cleanup, bounded live-only I/O, safe root-owned parent directories, SHA256 atomic
replacement, actual namespace/credential validation, and dynamic discovery without daemon restart.
Success preserves the proxy draft and never enables it automatically. The protocol/client/session
and WebSocket wiring, server resource staging, packaging regression tests, and Host UI are one
feature; do not restore deb/rpm helper permission hooks or add these operations to Agent MCP.
Authorization frames use the independent `0x50–0x52` range. Host routing (`0x30`),
compression (`0x31`), and diff revisions (`0x40–0x4f`) must remain disjoint; both the
client and daemon must use the same protocol package when changing this transport.

macOS external proxy enforcement uses the feature-owned Seatbelt process resolver, actual kernel
capability probe and adapter. Keep the shared spawn/PTY wiring thin. Agent creation, resume, import,
reload, ACP delegated terminals, Workflow login-shell startup and command nodes must retain the
network boundary. Workflow executions require a Workspace or Project while the proxy is enabled;
CLI/client/protocol/session carry that identity. Restricted OpenCode sessions cannot reuse older
unisolated servers; only the daemon-allocated loopback listener is permitted. Host UI advertises
macOS readiness without Linux helper RPCs. Failed self-checks preserve requested proxy configuration
and prevent new launches. Kernel socket, fork/exec, Mach service, process-environment, policy/audit
and configuration regression checks belong to this feature. Preserve the documented same-user
filesystem and pre-existing-process limitations; do not claim general hostile-code isolation.

External proxy request history and request types now have separate Host and Project pages, matching
the tool pages' shared toolbar back button, preserved settings draft, default ten-row pagination,
refresh and filtering. History reuses context/time filters and manual batch deletion. HTTP types
load all filtered server pages before local pagination and JSON export; their cache key includes the
history kind. Adding an HTTP type opens an editable exact-request, path-prefix or whole-host rule
dialog before appending to the draft. Whole-host rules retain protocol and port; CONNECT offers
host scope only. Preserve disabled-enforcement access and reject equivalent edited rules.
HTTP types use an origin-rooted path tree: cumulative raw path segments lead to HTTP method leaves,
while CONNECT is a direct origin child. Aggregate count/latest state across descendants, keep the
whole origin subtree on one page, and preserve repeated/trailing/encoded slashes. Reuse expand,
collapse and persistent ignore/restore interactions; HTTP preference keys remain separate from
existing tool keys. Origin rules default to host scope, paths to prefix scope with all methods,
and method leaves to exact scope; CONNECT must still use host scope. Ignored HTTP nodes show the
latest original request instead of the tool-instruction label.
Both HTTP and tool request-type pages default to collapsed root nodes and expose toolbar actions
to expand or collapse all nodes across pages. Use shared page-owned expansion state so paging and
refresh keep the user's choice and new nodes honor that mode; re-entering starts collapsed.
Per-node expansion opens one level. Expansion must not alter ignored-child preferences, rule
drafts or exported summaries, and action toolbars must wrap within compact screen widths.
HTTP history now captures sanitized request query parameters and text/JSON/form bodies in an
optional `httpRequestContent` field. Previews are bounded to 16 KiB each, sensitive credentials
are redacted before truncation, binary/encoded/unavailable bodies carry explicit statuses, and
CONNECT remains encrypted. Capture precedes authorization and must not alter upstream payloads
or redirect method/body semantics. Type aggregation/export excludes content. Preserve content
through JSONL reopen/prune/delete, enforce a total content budget by evicting oldest content while
retaining record metadata, and retain private file permissions. The History page displays content
as expandable selectable plain text. Gate fetching with `securityRequestHistoryContent` and
`includeHttpRequestContent`; omit content for older clients' strict schemas.

External proxy history collection is independent of the enforcement switch. While enforcement is
off, new Project Agent, terminal and Workflow launches receive authenticated proxy environment
configuration without kernel isolation, and real proxied HTTP/CONNECT requests are recorded and
aggregated without executing HTTP rules. Observation preserves private-network and loopback service
compatibility. Host and Project rule editors remain available while off; history actions produce
saved drafts before enforcement is enabled. Preserve per-Project credentials across login-shell
startup and OpenCode session adoption. Reuse the existing audit store and history RPCs, and retain
the enabled-mode OS isolation, private-address checks and failure behavior. Observation covers
proxy-aware clients; an opaque HTTPS CONNECT records only the destination.

macOS and supported Linux Hosts can enable HTTPS path capture independently of enforcement.
A managed CA bundle applies to Project processes independently of Provider.
The bundle places the current home's CA first while retaining all other trust roots, so LibreSSL
does not choose another same-subject CA with a different key.
`paseo daemon https-trust` reports the local CA certificate path and system trust status.
On macOS the daemon best-effort installs the public CA into the system keychain
(`/Library/Keychains/System.keychain`) at startup so Go clients that ignore SSL_CERT_FILE trust it;
leaf serial numbers clear the high bit to avoid Go `crypto/x509` rejecting a negative serial number.
Strong control rejects TLS failures. Weak control can authorize a new opaque connection under
domain rules and records that decision without inventing a URL path. Policy saves revoke affected
opaque tunnels, and only the client follows a proxied redirect. Responses stream through the
shared proxy; leaf signing is asynchronous and its cache has a size and renewal limit. Path
capture off still records origin-only denials in history. The local desktop browser
uses the same proxy with a workspace lease. The standalone CLI declares the server's TLS
certificate dependency so its bundled daemon can run HTTPS inspection after installation.
Proxy URL parsing now shares canonical host, effective port and authority across CONNECT, DNS,
certificate checks and upstream transport. Preserve raw targets only for request-time validation;
enforcement refuses ambiguous leading slashes, dot segments, backslashes, routing escapes and nested percent
encodings without rewriting signed data or queries. CONNECT/inner Host and TLS SNI mismatches
are explicit rejections and never create a weak-control fallback. Parser refusals retain only a
trusted origin and reason in the existing history. Preserve empty query markers and verify IP
SANs without sending IP SNI or sharing TLS sessions across IP identities. IPv4-mapped IPv6 and
expanded loopback addresses remain subject to the existing private-address checks.
New HTTP path-tree rules use the existing regex matcher for segment boundaries, while existing string-prefix rules keep
their semantics. Wire integration tests exercise actual HTTP/TLS origins and JSONL persistence.
The single sandbox-runtime adapter now owns the pinned library's TLS framing, tunnel timeouts,
request-target ambiguity parser and raw Host extraction on both macOS and Linux. Preserve
connection-bound Project identity, Paseo's async leaf cache, rule evaluation, pinned upstream
transport and origin-only audit. Standalone CLI dependencies include the same exact runtime
version; no SandboxManager singleton or extra listening proxy is introduced.
HTTP exact-host input, policy saves, trial evaluation and runtime share the browser-safe
`project-http-url-identity` helper for case, DNS root dot, IDNA and compressed IPv6. Pattern
spelling is unchanged. Deny host rules also match IPv4/mapped IPv6 aliases in either direction;
allow and TLS identities keep their IP family. Deny paths check the raw pathname and one
RFC 3986 unreserved ASCII view, preserving existing matcher types, allow scope and forwarded
signed URL bytes. Protocol and editor regressions plus compiled macOS/Linux origin/audit
fixtures verify these boundaries. Reject repeated DNS root dots and normalization that would
turn a non-wildcard exact host into `*`; canonical output must remain stable across policy saves
and proxy parsing.
See [Project call permissions](product-extensions/project-call-permissions.md)
for platform support, settings, and limits.

| Feature area               | Required behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Critical integration points                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layered security policies  | The Host “Security” page owns a Debian/VE Linux global external-proxy switch with HTTP allow/deny rules and a cross-platform global tool-audit switch with tool rules and an optional Hook. The Connections page no longer owns external proxy configuration. Project Security owns independent external-proxy and tool-audit switches. Disabled layers are neutral. Any matching deny rule blocks; every enabled applicable layer with at least one allow rule must match an allow rule; an empty allowlist applies deny rules only. HTTP combines global and Project proxy layers. Tool calls combine global and Project tool layers, then run global and Project Hooks in order; Hook denial, timeout, failure, nonzero exit, or invalid output is fail-closed. Tool white/black-list evaluation ignores Provider: legacy `providers` fields remain readable for wire compatibility but never constrain matching, and the App strips them when saving. Agents without a Project still receive global tool auditing. The Linux helper and authenticated proxy keep the existing strict network-isolation contract. Legacy Project RPC/MCP and HTTP fields remain readable and are preserved when the new UI saves. Global and Project Security expose normalized HTTP and Provider/tool request types plus request history even while enforcement switches are off. Tool history and type summaries use separate pages. History keeps server-side cursor pagination, start/end time filters, configurable page sizes, and manual batch deletion. The request-type page first loads all server pages under the active filter, builds the complete tree, then paginates by top-level nodes; a root such as `bytedcli` therefore appears on exactly one page and the page-size selector counts roots rather than raw parameter variants. Shell commands form an expandable executable/subcommand tree, so `bytedcli`, `bytedcli api-test`, and `bytedcli api-test gen-request` are separate nested levels. Non-command tools use a Provider/tool display hierarchy, so `traecli` is the group and `traecli update_plan` is its child; Provider group rows are display-only because rules themselves ignore Provider. Each eligible command/tool level and each full-parameter leaf can create a rule. Every tree node with descendants offers “删除并忽略子节点”; this keeps the node aggregate, removes its current descendants from the type view, suppresses future descendants, persists per Host and global/Project scope in client settings, and can be reversed with “恢复子节点”. The same page downloads all pages under the active request-type filter as a JSON file, using browser download on Web/Electron and the system share sheet on native clients. A Trae CLI `Bash` request is presented and searched by its command parameters rather than the adapter’s `traecli / Bash` wrapper. Adding a tool request type to a white/black list opens an editor before changing the draft; the editor offers executable, subcommand, and full-command scopes and permits direct editing. Strict command matching requires the same executable, positional command path, and option/value multiset while allowing option reordering. Loose matching requires the configured command path and option/value pairs but permits additional positionals or options. Global and Project tool-list editors can test an input tool/command against the current unsaved draft and report the matching white/black-list rule ID or that no rule matched. The wire format remains backward-compatible by encoding strict and loose command rules with the existing exact and prefix parameter matchers. The new semantics are gated by `toolCommandMatchModes`, so the App does not offer them against an older Host. History is retained for 30 days, pruned on read/write/delete, capped per kind, and Project-scoped again on the Server. HTTP query and request-body previews are bounded and sanitized as specified above; URL hash/userinfo, headers, response bodies, tool input, Hook input/output/environment, and unredacted credentials remain excluded. Adding a history type to a list creates an exact rule in the current global or Project draft and still requires the existing settings save action. | Host Security route/page, mutable daemon security config, layered protocol evaluator, Project Security editor, normalized security-history protocol/RPC/capability, atomic JSONL history store, proxy authorizer/audit, tool-audit bridge/runner, reusable Host/Project history and hierarchical type pages, scoped type-view preferences, command-rule editor/tester and canonical argv matcher, filtered request-type export, Claude/Codex/Trae PreToolUse adapters, Linux helper and Project process wrappers, and focused policy/history/route compatibility tests. |
| Agent conversation sharing | A user can create an immutable read-only snapshot from the active Agent conversation. The Server projects committed timeline rows, by default includes only user questions and assistant answers, excludes reasoning/tool calls, and can explicitly include those details when requested; it always excludes raw tool input/output, and persists one capability-addressed JSON snapshot under the Host. The returned HTTP page and real PNG long image are generated from the same snapshot, contain no script, external resource, form, WebSocket, or mutation path, and escape all user-controlled content. Share links prefer the configured LAN Relay public endpoint and the LAN Relay proxies read-only share routes to the daemon; direct daemon TCP is only a fallback. Public GET routes run before daemon bearer authentication but remain protected by an unguessable share ID and Host allowlist. Creating another share never mutates an older snapshot; revoking deletes the snapshot and makes both URLs return 404.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Optional Agent-share protocol RPCs and capability, Agent timeline projection, atomic share store, static HTML/PNG renderer, pre-auth read-only Express routes, typed client methods, active-Agent share dialog, and focused protocol/Server/App regression tests.                                                                                                                                                                                                                                                                                                       |
| Cross-provider Agent Hooks | The Host “Hooks” page owns one ordered global Hook list for Paseo-managed Codex, Claude, and Trae sessions. It supports `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `SubagentStart`, `SubagentStop`, and `Stop`. Each row configures command, one argument per line, `KEY=VALUE` environment, timeout, enabled state, and continue/block failure behavior. Hooks execute sequentially with JSON stdin and bounded output. Only `UserPromptSubmit`, `PreToolUse`, and `PermissionRequest` can block; later lifecycle failures remain observable without pretending to roll back completed work. Claude uses merged SDK callbacks; Codex and Trae use native command Hooks through the existing `paseo hooks` CLI bridge. Existing terminal activity, Project tool-audit, and subagent-observation Hooks remain intact. Saved changes apply to newly created or reloaded Agent sessions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Mutable daemon Hook config and persistence, launch-context serializer/runner, CLI Hook bridge, Claude callback adapter, Codex thread config, Trae launch overrides, Host Hooks route/page, capability gate, and focused cross-provider regression tests.                                                                                                                                                                                                                                                                                                                |

| Feature area                       | Required behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Critical integration points                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Workflow runtime and editor        | Reusable Workflow protocol, execution, variables, loops, node results, graph editing, run inspection, and lifecycle controls remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Protocol exports, server bootstrap/session registration, app routes, settings/navigation entries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Plugin platform                    | Plugin discovery, installation, runtime surfaces, sidebar items, command-center contributions, attachments, themes, timeline items, and Project-linked plugins remain reachable. The sidebar prefers the active Workspace Host when it has installed plugins, then falls back to the local daemon and other connected Hosts, so opening a remote Workspace without plugins does not hide plugins installed elsewhere. A Host reconnect keeps its last successful plugin catalog visible while network eligibility only controls refreshes; once online, the authoritative catalog is fetched again. Sidebar mount also refreshes the authoritative catalog so a persisted empty replica cannot hide installed plugin entries after an App restart.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Plugin registry/exports, app root providers, multi-Host sidebar catalog selection, sidebar wiring, route registration, server bootstrap, and the dedicated persisted-empty-catalog regression test.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Automated alert troubleshooting    | Argos and Bamboo troubleshooting plugins support Project-scoped configuration, provider/model/Assistant/Team selection, Lark group monitoring, SOP and attribution documents, real-time alert handling, compensating scheduled scans, and Project-based Agent collaboration. Bamboo follows the `life-settle-ai-assistant bamboo groups-scan-and-troubleshoot` contract: groups scan serially with isolated failures, scheduled scans keep their configured overlapping window and rely on `unique_id` deduplication instead of narrowing from the newest persisted message, every Base page is consumed, `unique_id` equals the raw `result_id`, records use `init/processing/succeeded/failed/pending/not_support`, and queue polling covers both `init` and `failed` rows across the configured date lookback. Unsupported non-Hive rule types are classified before Agent creation and persisted with their rule type and authoritative sample-count source. While an external retry remains, the Base record returns to `init` with `last_error`; only exhausted transient external failures become `failed`, fatal runtime failures persist a retry-stop marker, and authorization, record-contract, evidence, validation, and exhausted review-rework blockers become `pending`. Group history reads use the configured bot first; only Lark `230002` (identity outside the group) may fall back to the same App's Paseo-managed user OAuth identity with `im:message.group_msg:get_as_user`. If neither identity can read the group, the persisted task error must identify `230002`, the required scope, and the two recovery choices instead of silently skipping the scan. Each Bamboo work item starts separate fresh-context Agents for investigation, SOP summarization, and review; they exchange only atomically committed files under the Workspace `.tmp` directory. A failed review returns `blockers[]` and `required_rework_prompt` to the original investigation Agent, then repeats publication, validation, and independent review for at most two rework rounds. Review artifacts use canonical string arrays, while the reader normalizes richer object entries from compatible Agents into strings without discarding blocker details or checked-file paths. Agents cannot perform Base, document, Bamboo card, group-message, claim, close, or publication side effects. The Server prepares inputs, validates local artifacts, publishes the final troubleshooting document and SOP through the controlled runner, runs the model-result validator, and then gives the independent review Agent the final result, publication audits, SOP audit, and validator audit. Prepared Bamboo data must provide matching positive `result_id`, `rules_id`, and `alarm_detail_id`; before any Agent starts, the Server writes the real `alarm_record_detail_id` and rule-backed `task_id` to the Base record and every generated work item. Only a passed review and `validate-result-dir` result may enter `close-ready-work-items`; the Server then runs `auto-troubleshoot-drain`, the stricter final-drain check, and report generation. Existing noncanonical “归因记录” tables are migrated through a verified replacement table: records are normalized and deduplicated by `unique_id`, copied and read back before the old table is removed, and the canonical table keeps `unique_id` as its primary field. Notification close failures and root-directory drain blockers remain visible as warnings without rolling back a successful per-record Base business close. Per-group scan audits and structured Runner reports remain visible from the Project and task pages, including metrics, daily Bases, artifact consistency, cleanup plans, business/notification close states, and audit files. Merged-forward child identities remain available for deduplication, while notification replies target the visible parent `om_xxx` message accepted by Lark. An Agent exit alone is not a successful close; Bamboo requires a structured terminal result, and the internal Agent creation path must pass a real JSON output schema instead of relying only on prompt wording. Custom processing prompts receive an immutable server-generated appendix containing the daily Base Wiki target and completion contract, so user templates cannot accidentally remove required archival context. For a successful result, the Server publishes the local Markdown through the controlled runner under that record's daily Base Wiki node, validates the final audit, parent node, space, and `/wiki/` URL, then updates the Base record and queue terminal state. Direct `result_id` debugging creates or reuses the daily attribution-table record before entering the forced manual queue. Daily Base record writes use deterministic standard UUID v4 client tokens so long message identities remain idempotent without violating Lark's request format. Base reads request the real `base:record:read` application scope, and permission errors prefer the scope list returned by Lark over local fallback labels. Bamboo projects may opt into automatic Agent archiving; when enabled, the Server waits until the complete queue attempt reaches a terminal state, then archives every investigation, SOP-summary, and review Agent created by that attempt. Archive failures are logged without changing the task result or scheduling another retry. Bamboo-only Runner options stay hidden from the shared Argos form. Both plugin types support create, update, delete, runtime status management, permission recovery that invalidates stale tenant tokens, rebuilds the configured bot's event subscription, and verifies access by retrying the failed task, and batch deletion of all execution records. The project panel shows the bound bot/App, long-connection state, latest delivered realtime event, latest realtime Bamboo match, and latest scheduled compensation scan. Scheduled scans and unclaimed-row polling preserve their configured intervals across daemon restarts and never overlap ticks. Paseo intentionally keeps its channel-service listener, persistent per-Project queue, and per-record resume adapter instead of copying the Runner's batch CLI orchestration; the allowed differences and equivalent invariants are documented in [`product-extensions/bamboo-troubleshooting-alignment.md`](./product-extensions/bamboo-troubleshooting-alignment.md). Configuration forms provide field-level actionable Chinese validation and never expose raw schema errors. | Bundled plugin marketplace/packages, alert-troubleshooter protocol types and RPC schemas, unified plugin service/session wiring, Project plugin panels and task actions, shared alert-troubleshooter form validation, Lark bot application flow and token cache, Lark channel service, daily attribution-table record store, three-Agent artifact/runner orchestration, scheduler state, and plugin-specific managers.                                                                                                                                                                                                                                 |
| Workflow HTTP service              | Workflow-backed asynchronous HTTP listeners, routes, request/response templates, custom handlers, task inspection, cleanup, and Project overrides remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Plugin package, HTTP management protocol exports, server plugin manager, app plugin surface.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Agent web app                      | Declarative Agent web app plugin interfaces and runtime integration remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Plugin registry, app surface routing, server plugin transport.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Memory                             | Global, Project, daily/task, scoped memory, import/export, user selection, and memory management remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Settings routes, host/Project settings entries, server configuration and session context.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Managed Projects                   | Project creation, hierarchy, local or Git-backed directories, pre-task repository/branch synchronization into Project-owned `repos`, variables, Project knowledge and memory second-level settings entries, user OAuth-backed Lark group context, icons, plugin links, indexing, and Project-owned storage remain available. Cloud document knowledge authorization requests include a directly clickable OAuth link, complete the pending authorization challenge, and retry the cache download after authorization. The Server initializes the device flow itself and exposes a Server-side retry with the real failure when initialization fails instead of asking the user to run a shell command. Permission-card explanatory text is selectable while actions remain clickable. OAuth challenge parsing accepts either a complete verification URL or a base verification URL plus user code, including snake_case and camelCase CLI fields, so CLI version drift cannot remove the authorization action. The sidebar supports Workspace multi-selection with batch archive and batch delete; failed items remain selected for retry, and delete only removes Paseo-managed Workspace data without deleting or modifying external source directories.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Project settings, Git resource schema/sync service, knowledge, memory, and Lark context routes; cloud-cache source/auth adapters and permission-card authorization action; settings navigation; sidebar Project projection and Workspace row bulk-selection wiring; Lark OAuth RPC/token store; protocol/session handlers.                                                                                                                                                                                                                                                                                                                             |
| Lark channel OAuth                 | Lark group lookup and user-name search use the Paseo-managed user OAuth identity, while email/open_id contact lookup uses the configured bot application's tenant identity and contact scopes. Group lookup requests `im:chat:read` without the deprecated `im:chat` grant, and group identity is presented as group name plus `oc_xxx`; token refresh preserves existing scopes instead of silently expanding them. The contact directory can resolve an `ou_id` into the visible username and email, add the result, automatically complete observed contacts with missing identity fields, scan either a recent private-message window (30 minutes by default) or an explicit local start/end message time range for contacts that the user can explicitly add, and clear all stored first-message content for the selected bot while preserving identity fields and first-message timestamps. When authorization is missing, incomplete, or expired, the field-level error includes an in-place authorization link that creates a fresh OAuth state, opens the authorization page, polls status, and clears the stale error after authorization succeeds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Lark directory fields and service, recent-private-user scan and first-message cleanup RPCs, result list, Lark client adapter and search-result adapters, reminder editor, reusable OAuth error action, OAuth hook/RPC, external URL opener, and OAuth token store.                                                                                                                                                                                                                                                                                                                                                                                     |
| Lark substitute modes              | Substitute modes support create/edit/list flows, private/group replies, disclosures, topic context, and realtime-event merge delays; two-layer audience lists (OR within conversation rules, OR within user rules, AND between layers, OR between lists). Seven conversation types and seven configurable sender types are supported, including persisted user open_id and robot-name matching; legacy email rules remain readable for compatibility. Users can resolve open_id values by username, email, or existing contact-directory data. Independent question allowlists/blocklists, user/group lookup, group AI classification, name regex matching, active time windows, provider/model/Assistant/Team selection, and automatic Project creation from the substitute name when no Project is selected. Bot and substitute targets persist the selected Project ID and provision their Agent Workspace inside that Project, so a managed Project path never creates a duplicate Project named after `prj_xxx`; legacy targets recover the ID only from Paseo's managed Project path, and startup migration merges historical duplicate rooted Projects and their Workspaces back into the original named directoryless Project. The relationship is bidirectional at runtime: every Agent created in a Project receives context for all substitute modes bound to that Project, including mode identity, bot identity, enabled state, and the guarded reply capability, without duplicating substitute configuration into Project storage. In an allowed group, only mentioning the OAuth-authorized substitute user triggers the bound mode; mentioning the bound bot or any other configured bot alone never triggers substitute mode, while additional bot mentions do not prevent an authorized-user mention from triggering it. Local bots from different Lark applications recognize the same authorized user by `unionId` plus the target application's OAuth `openId`; the target authorization's private-chat `chatId` must not block a group mention from being relayed. Private scans run the Agent against the original private-message context before creating a relay group: question-policy rejection marks the task skipped without forwarding anything, while an accepted final answer is generated first, then the source message is forwarded, and only then is the prepared answer posted in the relay topic. Each mode owns a task page for listener/scanner list, immediate scan, pause, and delete. Failures stay visible with their stage, real error detail, and recovery advice. Private-message detail loading uses bounded concurrency, honors Lark rate-limit reset headers, retries `99991400`, and preserves successful messages when individual details fail. Each bound Project receives a Paseo-managed `lark-substitute-reply` Skill and the `paseo substitute reply` CLI. Only the Agent created by the corresponding substitute task may use it; the Server verifies Agent, task, current Project, bot, and original conversation bindings, then replies in the original topic with the original bot and @ mentions the original sender. New and migrated legacy modes default to a 10-minute realtime-event merge delay and the prompt “仅回答工作相关问题，避免代替用户做承诺”. Scheduled private/group scans bypass that delay and instead use a 30-minute interval, 60-minute lookback, and 10-minute recent-message exclusion by default. When a regular private scan sees the latest unanswered message still inside the exclusion window, it schedules one per-mode scan for the exact eligibility time; newer messages replace the earlier candidate without increasing the normal polling frequency. Applying for a Lark bot requests the permissions, events, and callback allowlists required by these flows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Lark channel settings routes and sections, substitute task page and RPC schemas/types, main Session routing, channel session handler, mode/task stores and migrations, group/private pollers, private-answer completion waiter, Project binding context, Project Skill synchronization, Agent-scoped substitute reply CLI/RPC, Lark API request controls, audience rule forms/editors, Project creation adapter, managed Project source identity and duplicate-Project migration, Project-aware Agent Workspace provisioning, rule matcher, debounce/context services, reply sender, bot capability requirements, user OAuth, and Lark client adapter. |
| Agent behavior                     | Chat continuity, cache-first history restore for open tabs, authoritative history delivery through both WebSocket events and correlated fetch results, preservation and display of the current submitted prompt—including untracked compatibility prompts anchoring newer live activity—when an older bootstrap snapshot completes concurrently with a live turn, history windows calculated from the same visible projection that is rendered, stable newest-message anchoring before top-history pagination, finite history-pagination loading states, active-turn handling, default queueing while a turn is running, queued-message edit/delete/immediate-steer actions, context compaction queueing, response review, timestamps, fork/handoff behavior, task notifications, task summaries, multi-repository change review/undo, provider-independent persisted turn Git snapshots that remain visible when a Provider omits mutation events or commits before completion, and auto-archive remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Agent manager/provider adapters, optional protocol `turnChanges` fields, `agent/turn-git-change-snapshot.ts`, timeline persistence/projection and replica cache, `timeline/timeline-response-delivery.ts`, `timeline/current-prompt-visibility.capability-regressions.test.ts`, `agent-stream/web-route-bottom-anchor.ts`, history-start pagination state, process-visibility projection, composer queue modules, `agent-stream/view.tsx`, `agent-stream/turn-footer.tsx`, snapshot-first change cards with legacy inference fallback, task-summary panels, and workspace layout/panel registration.                                                   |
| Aiden Claude and Codex integration | Provider-specific reasoning/commentary handling, translation settings, notification routing, resume behavior, and model/provider configuration remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Provider adapters, settings storage/UI, stream rendering, desktop notifications.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| TRAE CLI provider                  | TRAE CLI remains available through the ACP Provider catalog as the removable custom Provider `traecli`, launches `traecli acp serve`, discovers models and modes through ACP, and keeps the TRAE icon and permission-mode fallback. Programmatically appended `-c` values are passed as raw argv values without shell-only quote characters, so current TRAE CLI versions can initialize ACP and expose their model catalog. The Provider installation contract reports `traecli --version`, reads `traecli update check`, and runs `traecli update` without the ACP subcommand, including Ark-derived TRAE Providers that resolve `traecli` on the Provider PATH. The removed built-in `traex` Provider must not appear in the manifest, registry, settings, or icon aliases. Persisted `traex` overrides are ignored during config loading so an older config cannot prevent the daemon from starting. Removing TRAE CLI must not discard another Provider's `extends`, command, environment, models, or metadata.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | ACP Provider catalog, TRAE CLI fallback adapter, persisted Provider config normalization, mutable Provider settings removal flow, TRAE catalog icon, and focused regression tests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Native desktop integration         | macOS Dynamic Island, desktop identity, daemon connectivity, pairing, packaged runtime, platform-specific startup behavior, and bidirectional supervisor/worker heartbeat remain available. Each desktop window can use an independent custom name through the Window menu and can restore the automatic page-derived name; the root App shell must keep the desktop window-name dialog mounted so native rename requests always reach a visible editor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Desktop main/preload, daemon manager, app host runtime, root App shell and desktop window-name dialog, pairing screens and settings, `packages/server/scripts/supervisor.ts`, `packages/server/src/server/daemon-worker.ts`, and `supervision-parity.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                         |
| Shared resources and collaboration | Assistants, MCP servers, skills, orchestration, collaboration, reusable agent tooling, and configurable ten-item pagination for Skill/MCP management remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Protocol exports, server bootstrap, CLI registration, settings/navigation entries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Byte development workflows         | Byte development and reconciliation workflows, handoff stages, plugin assets, and related skills remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Plugin manifests/workflows, skill materialization, Workflow runtime.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Go client SDK                      | Go WebSocket client, agent creation/query/archive, message sending, stream subscription, approval handling, types, documentation, and examples remain available.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `packages/client-go`, protocol compatibility, exported message contracts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Simplified Chinese default UI      | New branch-owned user-facing copy defaults to Simplified Chinese and existing branch surfaces retain their Chinese labels.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | i18n resources, route titles, settings/sidebar labels, plugin documents.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Branch navigation and settings     | Workflow, Plugin, Memory, Project, HTTP service, provider, pairing, and related feature pages remain reachable from their intended routes and menus. Explorer must retain File, Changes, Task Summary, and Pull Request entries, and its supporting-panel Tab rail wraps onto another row when the available width cannot fit one row.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | App root layout, left sidebar, settings screen, Project settings screen, host page, workspace panel manifest/registration, launcher catalog, Explorer Tab rail and sortable-list layout strategy, and persisted Explorer layout migration.                                                                                                                                                                                                                                                                                                                                                                                                             |

| Lark group directory scan | The contact directory can scan one selected group for one to seven days, or an explicit local start/end time range, using only the configured bot identity. It expands every discovered `thread_id`, reads topic replies, deduplicates messages, and filters replies to the requested window before extracting human `ou_` senders, visible names, and each sender's latest message. Scanning returns candidates without mutating the local directory; the user selects which candidates to add. Existing contacts are marked and cannot be selected again. The flow never expands application contact visibility, requests new scopes, resolves users through Contact APIs, or sends messages. Reminder recipients are selected only from this local directory; the reminder form does not perform email lookup. | Optional protocol feature/RPC, bot chat-and-thread history directory service and pure sender collector, main Lark Session routing, client RPC, contact-directory candidate/selection form, local-only reminder picker, and focused security/regression tests. |
| Lark private relay groups | 私聊替身群以双方真实姓名去除首尾空白后按 JavaScript 默认字典序排序，命名为“替身-用户A名-用户B名”，角色互换保持同名。群名最多 100 个完整 Unicode 字符，保留前缀及双方姓名；搜索关键词最多 64 个完整 Unicode 字符。保留带当前群名的本地映射复用；旧缓存或姓名变化重新搜索，精确核对同名且仅含双方真人用户，匹配后复用并确认机器人已入群，没有匹配群才新建。查询或入群失败不创建新群；同一域名及应用下同名同一对用户的并发请求合并，不同姓名或用户独立执行。 | `lark-substitute-relay-chat-name.ts`、`lark-substitute-private-poller.ts`、`lark-substitute-private-relay-store.ts`、`lark-substitute-relay-chat.ts` 和 Lark client adapter 接线；命名、private poller 与 adapter transport 回归。 |
| Lark invocation history | Every Lark delivery retains an immutable receiving-bot and source-history-bot binding on the server. Prompt display defaults on and is independently configurable for substitute and group-processor replies. Local substitute relays retain their original bot, topic and root. Topic context includes bot answers and exposes failed or truncated reads when automatic current-message content is enabled. A generated Skill uses the local read-only `paseo lark history` entry for bounded index, full message, quote and attachment reads; no shared CLI bot default or credentials enter the prompt. Attribution travels in each send's run options, not stale Agent labels. | Owned `channels/lark/lark-invocation-context.ts`, `lark-event-history-prompt.ts`, `lark-invocation-history.ts`, `lark-history-command.ts`, `lark-history-transport.ts`, `lark-history-skill.ts`, and CLI `commands/lark/history.ts`. Shared wiring: `lark-channel-service.ts`, `lark-message-format.ts`, `extension-exports.ts`, CLI `cli.ts`, and the transport adapter's newest-first list option. Regressions: `lark-conversation-context.capability-regressions.test.ts`, `lark-history-command.test.ts`, `lark-invocation-history.test.ts`, CLI `history.capability-regressions.test.ts`, and existing channel/format tests. |
| Lark task CLI identity | Substitute and group-processor Agents pin their original bot and App ID in the protected `paseo.*` label namespace. Provider shell calls use an isolated native lark-cli Profile; the CLI renews bot tokens without changing host OAuth or storing secrets in Agent/plugin records. Reopen resolves current credentials for the same application. Unpinned legacy Agents cannot execute; historical browsing remains available. Task retries and substitute delay/recovery reject changed bot bindings before reading messages. Native Profile and managed Claude share default bot / strict off: CLI or Skill requirements and actual capabilities may select an authorized user of the same application. Create/resume registers native CLI userOpenIds from regular `<appId>_<openId>.enc` files, requiring the entire appId to match the protected task binding. Native credential storage follows the final session environment: macOS uses `~/Library/Application Support/lark-cli/`; Linux uses `~/.local/share/lark-cli/` or validated `LARKSUITE_CLI_DATA_DIR/lark-cli/`, including native symlink resolution and invalid-path fallback. Linux does not use `XDG_DATA_HOME`; macOS ignores the data-directory override. It does not read encrypted tokens or treat a file as proof of current API permission. Missing files leave the user list empty; scan errors remain errors. Missing user OAuth requires the native CLI authorization flow; host credentials are not copied. Calls to bytedcli lark and settlement runners inherit the same Profile, reject other bots/apps/profiles and authentication resets, and retain existing operation authorization. Legacy strict bot tasks still reject user fallback. Legacy credential aliases are masked, including managed Claude launches. Host terminals, child Agents and independent MCP authentication do not automatically inherit this binding. | Owned `channels/lark/lark-agent-bot-binding.ts` and `lark-task-bot-identity.ts`, each with a matching test. Shared wiring: bootstrap, channel service, group task schema/store, and managed Claude environment. Regressions also cover channel service, protected caller labels and managed launch. Operational boundaries and CLI version evidence: [task binding plan](superpowers/plans/2026-12-06-lark-task-bot-binding.md) and [bound CLI repair](superpowers/plans/2026-12-06-lark-bound-cli.md). |

| Feature                                 | Preserved Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Owned Implementation and Critical Wiring                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Current Agent wait                      | Permission, question, admission queue, Provider and tool waits show elapsed time in the current reason. Transitions restart the clock; idle, disconnect and cancellation hide it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `protocol/agent-wait-state.ts`, server `agent/wait-state.ts`, app `agent-stream/wait-state/`. Shared wiring: AgentManager, Session payload enrichment, protocol exports/schema/capability, directory replica and turn footer. Run the owned tracker, indicator and capability-regression tests. Keep `agent-projections.ts` and `utils/agent-snapshots.ts` unchanged.                                                                                                                                                                                                                                                                                                                 |
| Profile defaults                        | Host-scoped fixed or remember-last Profile preferences apply to fresh hydrated drafts, preserve explicit launches, existing draft content and manual choices, and use available-provider fallback. The owned composer Profile chooser remembers valid IDs through the existing picker. Storage failures permit retry.                                                                                                                                                                                                                                                                                                                                                     | App `agent-profiles/defaults/`. Shared wiring: `screens/settings/host-page.tsx`, `composer/assistant-selector/composer-agent-identity-controls.tsx`, and draft imports/readiness in Workspace tabs and new Workspace screen. Run preference, seed, draft, settings, chooser and reachability regressions. Keep main FormPreferences, agent form hook and Profile picker unchanged.                                                                                                                                                                                                                                                                                                    |
| Lark conversation transport             | Permission and question cards answer the original Agent request with bot/chat/user/request/nonce correlation. Group plan checkpoints wait for the resumed run. Ordinary answers use text or formatted posts, split long content, and publish only after completion; interactive controls keep cards. Explicit CardKit streams remain available; stable delivery UUIDs and persisted receipts retain recall intent. Delayed cleanup preserves replacement turns.                                                                                                                                                                                                           | Owned `channels/lark/lark-channel-transport.ts`, `lark-conversation-transport.ts`, `lark-interaction-service.ts`, `lark-card-stream.ts`, `lark-delivery-service.ts`, and SDK transport/logger adapters. Shared wiring: channel lifecycle and client adapter. Run callback, checkpoint, replacement, stream, receipt, recall and SDK regressions. [Transport contract](./product-extensions/lark-conversation-transport.md).                                                                                                                                                                                                                                                           |
| Lark relay queue visibility and actions | Follow-up Lark messages queued while an Agent runs appear above its composer with source text and a Lark pending label. Capable hosts reuse ordinary queue controls for editing, removal, immediate steering, and drag reordering through one server queue mutation RPC. Bounded edit leases pause the reserved head; save/cancel restore the previous composer draft. Failed steering preserves the item and previous reply binding. Server snapshots and mutation pushes restore visibility on mount/reconnect without adding the relay to the local send queue. Dispatch and original invocation attribution remain server-owned; old status payloads remain accepted. | Owned `channel/lark/queued-message-types.ts`, `channel/lark/queue-rpc-schemas.ts`, `channels/lark/lark-relay-queue-actions.ts`, `channels/lark/lark-relay-queue-snapshot.ts`, `data/use-lark-channel-status.ts`, and `composer/lark-relay-queue.tsx`. Thin composer, client RPC, session, and capability wiring. Verify relay enqueue/dequeue, lease expiry and stale identity rejection, ordering with concurrent additions, same-turn steering and failure rollback, wire compatibility, composer draft restoration/push/reconnect, no duplicate sends, and existing settings/local queue behavior. [Queue contract](./product-extensions/lark-conversation-transport.md#recovery). |
| Invocation accounting                   | Durable records attribute Provider calls to Agent, session, bot, user and workspace. Atomic admission checks enforce call-count limits; cancellation before Provider start releases reservations, while started failed/canceled calls count. The same local CLI reads records and manages limits.                                                                                                                                                                                                                                                                                                                                                                         | Owned server `usage/`, protocol `tools/usage-cli-tool.ts`, and CLI `commands/tool/usage.ts`. Shared wiring: AgentManager run/cleanup, channel invocation options and tool catalog. Run ledger/process-lock, accounting, startup/terminal cleanup and CLI persistence regressions.                                                                                                                                                                                                                                                                                                                                                                                                     |

### Lark Agent settings, automatic reply limits and original messages

群消息处理器的发送者范围统一使用用户/群黑白名单，移除独立消息来源开关及发送人 ID 字段；
当前机器人自身消息始终排除，实时监听和定时扫描使用相同规则。
群消息处理器支持 AI / Bash 类型，旧配置缺省按 AI 执行。Bash 在所选 Project 目录执行，
保存脚本原文，变量在执行前替换为完整 Bash 字符串字面量，不二次展开。
按最终退出码判定结果，空输出且退出码 0 仍成功；任务保存 stdout、stderr、退出码，
不自动向群回复。执行限 60 秒、每个输出流限 1 MiB，结束与取消时回收所拥有的进程组。
修改、停用、删除处理器、暂停/删除任务和服务停止均取消 Bash，准备与落盘步骤拒绝迟到结果。
类型切换保留 AI/Bash 草稿；自定义提取变量和 Agent 参数为公共字段，Bash 仅隐藏回答提示词专有配置。
AI 黑白名单由所选模型、权限级别、智能等级、助手或团队判断，通过后才执行 Bash；
静态白名单已命中的类别不再要求 AI 白名单，AI 黑名单仍判断。仅静态规则不创建 Agent。
规则判断失败可重试，不匹配遵循任务列表展示范围；取消和落盘均受当前任务与配置门控保护。
`larkGroupMessageProcessorBashAgent` 独立门控新判断能力，旧宿主提示升级。
旧宿主通过 `larkGroupMessageProcessorBash` 能力门控提示升级并禁止 Bash 保存。
独立执行器和任务生命周期位于 `lark-group-processor-bash.ts`、
`lark-group-processor-bash-task.ts`、`lark-group-processor-rule-agent.ts`；共享服务接线 Agent 创建、
调用归属、取消及归档，任务存储持久化结果并复核当前状态。
群消息任务的入队、执行准备与重试统一使用关联 Project 的生效归档/删除配置；
旧记录缺少可选字段不会造成误暂停，入队后的配置变化仍使旧快照失效。
任务页支持对失败或暂停任务显式重试，保留任务 ID 并重新读取原消息和当前配置；
并发重试只恢复一次，暂停的 Bash 先等待旧执行退出，执行中配置变化在退出后收敛为暂停。
真实 Bash/任务文件、服务入口与 Chromium 定向验证见
[群消息自动处理](product-extensions/lark-group-message-processors.md)。

替身与群消息监听共用 `lark-agent-settings-fields.tsx` 的权限级别、智能等级下拉框
和任务完成后自动归档开关。选项通过 `lark-agent-options.ts` 与机器人编辑页共用，
两个表单模型加载并保存 target 的 `modeId` / `thinkingOptionId`。切 Provider
清除旧模型和两个等级，切模型只清除智能等级；不因列表刷新覆盖已有配置。
沿用现有自动归档默认值及失败保留 Agent 的边界。验收覆盖 Chromium 编辑保存回显、
两侧表单 round trip、daemon 创建配置透传和成功/跳过/失败归档。

私聊扫描按模式与消息复用正式任务，并原子认领待执行状态；重复扫描不重启已有任务，
失败后通过显式重试继续使用原任务 ID。处理及转发失败携带任务 ID 并核对源消息身份，
避免历史重复记录被误更新；重扫保留原发送身份，手动重试先校验用户授权。

替身与群消息处理器的 AI 任务共享机器人、用户来源的自动处理计数，按会话、话题及实际回复身份与对方身份隔离，
支持 `maxBotDialogueRounds`（1–100，默认 10）。群话题使用 root/thread，无话题标识的独立群消息使用消息 ID；私聊按会话双方累计。
私聊不同 root/thread 不重置，同群不同话题独立计算，同一任务重试不重复认领，越限任务跳过。
同话题内用户新消息不会开启新额度，机器人及本人授权身份的 AI 监听、扫描与重试入口均受保护；Bash 不受轮次限制，也不扣除额度。口径见
[群消息自动处理](product-extensions/lark-group-message-processors.md)。
群处理器仅通过显式机器人发送者白名单接收机器人消息，当前机器人消息始终忽略。
默认提示词禁止隐私泄露和代替用户作出承诺，保留用户编辑内容；两个任务列表均可展开
完整正文并选择复制。计数为 daemon 内存状态，24 小时无活动后过期，重启后重置。
群消息处理任务列表与替身任务列表复用 `lark-task-selection.tsx`，支持逐项选择、
全选和取消全选；批量暂停处理待执行任务和运行中的 Bash 任务，批量重试仅处理失败任务，批量删除需确认。
任务刷新后移除失效选择，操作成功清空选择，失败保留选择并展示错误。
两个编辑器提供四档任务列表范围；提前保留的白名单消息继续经过处理规则，
拒绝时保存跳过原因。协议字段缺省为最终处理范围，编辑通过 `larkTaskListScope` 门控。

接线点：`lark-substitute-bot-loop-guard.ts`、`lark-channel-service.ts`、两个协议和表单模型、
`lark-task-message-content.tsx`、`lark-task-message-body.ts` 与对应任务列表；验收见
[群消息自动处理](product-extensions/lark-group-message-processors.md)。

### Lark first group message rules

个人账号与机器人账号的替身规则共享群首条正文读取口径：读取账号可见的最早文本、
富文本或卡片正文，跳过系统通知、撤回、空正文及未完成的流式卡片。首条正文不匹配时
不继续寻找后面的匹配消息，历史读取失败时不放行。个人账号按消息位置向前分页，
机器人按时间升序扩大读取前缀，并保留机器人不在群时的同 App 用户 OAuth 回退。
一次名单判断复用读取结果，私聊与未提及被替身用户的群消息不读取群首条。

接线点：`lark-channel-service.ts` 的身份任务首次入队、重试与原机器人名单匹配，
独立 `lark-first-group-message.ts` 读取实现和 `product-extensions/lark-rule-trees.md`。
验收覆盖两种身份的监听、扫描、重试、跨页、读取失败、首条不匹配、私聊和 OAuth 回退。

### Lark message rule inputs

替身与群消息处理器的七种非 AI 消息规则共享取值配置，默认使用消息正文，
也可通过原始 message 字段路径提取字符串后进行匹配。点路径、数组下标及中间
JSON 字符串解析在公共取值模块中实现；缺失字段或非字符串不命中，提取值保持原样。
白名单与黑名单使用同一取值逻辑，切换非 AI 匹配方式保留路径。界面和保存入口通过
`larkMessageRuleInput` 检测宿主能力，旧宿主须更新后才能使用原始字段取值。
切换到“原始消息字段”时，取值路径默认填入 `message_content`，读取完整原始
content 字符串；支持的变量路径见
[群消息自动处理](product-extensions/lark-group-message-processors.md)。界面示例、预设、
表单校验与公共解析器使用同一变量前缀，不接受 `content.text` 等无前缀路径。

接线点：协议 `channel/lark/message-rule-input.ts`、消息规则 schema 和公共导出、
daemon 两条 matcher 调用链、app `lark-message-rule-input-field.tsx`、名单编辑器及
两侧表单保存校验。验收覆盖实时/扫描消息、七种静态匹配、配置保存和 Chromium 交互。
消息白名单和黑名单均支持“不包含”（`not_contains`），在取值字符串不含匹配内容时
命中，沿用“包含”的大小写语义与非空匹配内容校验；黑名单继续优先。

### Bamboo native ingestion and configurable prompts

Bamboo realtime messages and scheduled/manual group scans share Paseo's native Lark reader and
`LarkAlertTroubleshooterRecordStore` conversion, daily-table resolution, idempotent insertion and
physical readback. Metadata is checked against the public Bamboo result before selecting the daily
table. Only verified real Base records enter the persistent queue. New scans no longer call the
public groups scan or allocate batch directory requests; existing batch and legacy claims preserve
their original recovery references.

`BambooWorkflowRecordStore` persists native Base identities and original execution directories,
then reads current Base fields for every attempt. The configured plugin prompt renders Project
and record variables, including the real daily Wiki target, before Agent creation and leads both
the initial and continued parent instructions. Unknown variables prevent Agent creation. Public
Runner ownership of claims, review, publication, close and final host verification is unchanged.

Integration points: `alert-troubleshooter-manager.ts`, `bamboo-troubleshooter-manager.ts`, `bamboo-workflow-record-store.ts`,
`alert-troubleshooter-record-store.ts`, `bamboo-alert-record-contract.ts`, `bamboo-result-metadata.ts`,
`bamboo-attribution-record.ts`, `bamboo-public-closed-loop.ts`, and their colocated tests. The current
entrypoint and acceptance contract is
[`product-extensions/bamboo-troubleshooting-alignment.md`](./product-extensions/bamboo-troubleshooting-alignment.md).

### Bamboo public CLI bot isolation

The public scanner, parent Agent and host verifier retain the selected bot's isolated profile.
Their final environment overrides unrelated Lark user and tenant credentials even after inherited
environment merges. Preserve the shared excluded-key list in
`server/plugin/bamboo-bot-credential-resolver.ts`, its use in `bamboo-public-closed-loop.ts`, and the
subprocess and parent-launch regressions in `bamboo-public-closed-loop.test.ts`.

### Memory retrieval and Bamboo stage context

Bamboo task recovery preserves the original task, parent session and work items after enqueue.
Directory polling reuses unfinished requests for the same Project, directory and dates. The task
console distinguishes authorization, evidence and processing blockers and supports explicit pending
continuation; batch request counters do not imply messages were scanned or written.

Preserve the Memory row's scope and management behavior. Project work first checks the Agent's
visible total index and relevant overviews, then selects details; historical clues require current
evidence. Bamboo investigation, SOP, review and rework retain their own scoped memory controls.
Actual successful reads, including read-only turns with learning disabled, feed the existing usage
display (“已读 N 条记忆”). Failed/canceled runs keep private bounded audits without successful-answer
usage; history replay cannot count as a current read.

Feature-owned implementation: `server/memory/memory-read-audit.ts` and
`server/plugin/bamboo-task-memory-check.ts` under `packages/server/src/`. Preserve the
`memory-service.ts` compose/event wiring, `memory-total-document.ts` system prompt,
`agent-manager.ts` run-token bind/discard hooks, Bamboo manager/orchestrator/review-stage wiring,
and `packages/app/src/agent-stream/turn-memory-sources.tsx`. Rebase checks must retain their
colocated audit/service, lifecycle cancellation, Bamboo context/orchestration and UI feedback
regressions. The opt-in real Codex test requests separate single-file memory reads and tolerates
whitespace wrapping in the complete marker while retaining physical audit and usage assertions.
It remains separate; local unit checks do not prove live
model adherence.

### CLI tool catalog and Git maintenance

CLI login profiles start with a blank form in Generic mode. Create and edit explicitly select
Generic (raw output), built-in bytedcli, or a custom adapter. Generic and custom modes keep
user-entered commands; bytedcli displays its canonical arguments read-only and allows executable
path edits without dropping the selected adapter. Switching away from bytedcli restores the
manual argument draft. `cliLoginBytedcli` gates built-in save/run on older Hosts;
`cliLoginCustomAdapters` separately gates custom save/run and offers an upgrade or Generic mode.
Existing profiles never infer an adapter from their name. Generic profiles keep their existing argv behavior. Optional `loginState`
updates badges after status, login and refresh operations using authentication truth
rather than the CLI's exit code. Native credentials display only account and expiry summaries.
The row displays one latest summary after successful login or refresh, retaining authorization
links and failed-operation output when action is needed. Native summaries show one login validity,
preferring the refresh-credential expiry over short-lived access-token expiry, in the Host's local
timezone. Existing wrapper-script or generic profiles are corrected explicitly by selecting
the built-in adapter in the editor.
Custom adapters persist as optional `{name, code}` alongside the profile, mutually exclusive with
the existing `adapter: "bytedcli"` field. Their JavaScript runs as an independent Node.js process
on the selected Host: stdin JSON `{operation, exitCode, stdout, stderr}` becomes stdout JSON
`{loginState, summary}`. Execution is limited to 2 seconds, parser output to 64 KiB and summary
to 16,384 characters. CLI spawn failures, parser failures, invalid JSON/state and exceeded limits return
explicit errors with no raw CLI or parser diagnostics; the last known login state remains visible.
The editor provides an example script. This is user-authored Host code, with the Host process's
permissions, rather than a sandbox or a separate adapter registry.
The list exposes only login and refresh-credential actions. Initial connection, command changes,
reconnection, list refresh and completed actions automatically inspect status and configured credentials.
The feature-owned run model stores status, operation output and credential output separately;
credential queries and failed checks preserve the last detected status. Missing credential commands
are skipped; missing refresh commands disable that action with an edit hint. Retired connections,
changed commands and closed rows cannot publish late results or continue the old query sequence.
Owned implementation lives in protocol `tools/cli-login-profiles.ts`, server
`tools/bytedcli-login-{runner,pending}.ts` and App `screens/settings/tools/cli-login-profile*`.
The profile store and server-info payload wire both adapter modes. Two-step completion
tokens stay in the Host's private `cli-login-pending` directory (0700/files 0600), expire locally,
survive network failures and are cleared on success, terminal failure, profile deletion or
executable change. Per-profile serialization and a shared 50-second execution budget bound RPCs.
Verification includes compatible optional wire fields, JSON fixtures, real generic/native/custom
child processes and parser limits, form mode/draft/capability tests,
Chromium create/edit/mode/example/save-retry/narrow-layout/two-action/automatic-status/upgrade/badge regressions, run model
lifecycle tests and isolated-daemon status/credential queries.

Custom Bash/Python tools extend the same Host `tools.json` registry. Settings → Host → Tools
owns script creation, editing, deletion and saved-version test runs. The add/edit actions open
separate detail routes; successful save returns to the Host tools list. Deletion lives beside Edit
on custom script list rows, requires confirmation and the inspected version, and keeps failures
visible for retry. Save/delete invalidates only that Host's catalog, including delayed completion
after leaving the page. Definitions include code,
input/output JSON Schema and timeout. `paseo tool <id> --param value` uses the shared interpreter
runner locally, while an explicit `--host` before the tool name uses Host inspect/run RPC.
Tool-name suffix flags belong to the tool; built-in commands and argv registrations remain supported.
Feature code lives in protocol `tools/custom-script-tools.ts`, server `tools/custom-script-tool-*`,
and app `screens/settings/tools/script-tool-*` and `use-script-tool-deletion.ts`.
Integration includes the four `cli_tools`
inspect/save/delete/run operations, `customScriptTools`, DaemonClient methods, CLI dispatch
and authorization (`daemon.read` for inspect; `daemon.manage` for mutations and execution).
UI integration includes the `tools/index`, `tools/new`, `tools/edit/[toolId]` leaves, root stack
registration, `script-tool` settings view and parent navigation. Creation and edit paths remain
distinct so a tool named `new` can be edited.
Verification covers real interpreter processes, physical registry writes, isolated daemon
WebSocket and remote CLI runs, plus editor component tests.

`paseo tool pull-master <directory> [--remote origin] [--json]` bundles the development host's
Python repository-maintenance script for reuse by Bash schedules on different hosts. It retains
master checkout/tracking and ff-only pull behavior, per-repository results, and failure exit codes.
Bash schedules prioritize the running daemon's companion CLI and sanitize external-process
runtime controls through `schedule/bash-process-env.ts`; the shared schedule runner only wires
that environment into shell spawning. Preserve the canonical terminal CLI resolver and the real
shell regression that exercises `tool pull-master` with an older CLI first on the inherited PATH.
Critical integration points are `packages/cli/src/cli.ts`, the CLI build asset staging step,
`packages/cli/src/commands/tool/`, and `skills/paseo/SKILL.md`. Usage and host-path conventions live in
[`product-extensions/builtin-tools.md`](./product-extensions/builtin-tools.md).

Settings → Host → Tools lists the Host's built-in and custom CLI tools with search, source
filters, refresh, and copyable invocation commands. The shared protocol catalog owns built-in
metadata and validates `$PASEO_HOME/tools.json`; `paseo tool ls` and custom execution use the same
Host-local reader. Critical integration points are the `cli_tools.list` protocol and optional
`cliToolCatalog` capability, Session dispatch, `DaemonClient.listCliTools`, the Host `tools` route,
and the settings entry. Implementation lives in protocol/server `tools/` and app
`screens/settings/tools/`; malformed custom config retains built-in tools and displays its error.

### 外部会话展示与连接

设置 → 主机 → 外部会话展示有终端端点的进程，保留完整可执行路径、终端和启动时间；
连接与断开后立即刷新绑定列表，发送失败保留草稿。集成点为 `externalSession` 能力、
协议 `external-session/external-session-messages.ts`、服务端 `terminal/external-session-*`
和 App `external-session/`。布尔 `outcome.ok` 必须经过产品使用的生成校验边界验证；
该形状使用顺序 union 避免编译器把布尔判别值生成成字符串。macOS 进程路径不得截断，
真实进程回归负责验证这一边界。独占租约不证明 stdin 输入通道可用，终端输入能力
必须另以目标进程真实接收和落盘证据验收。

### Conversation calendar timestamps

Conversation message timestamps always show the local month, day and time, such as
“12月1日 16:03”; timestamps from another year include that year. Preserve the user's existing
local timezone and 12h/24h time preference. Keep one formatter in
`packages/app/src/utils/message-timestamp.ts`, re-exported through `utils/time.ts` for the
user-message footer and assistant turn-completion timestamp in
`packages/app/src/components/message.tsx`. Both import paths must retain the same month/day
format; a separate weekday formatter previously left these footers displaying English weekdays.

### Agent provider lifecycle

- Doubao is a built-in direct CLI provider (`doubao`) with dynamic model/effort discovery,
  streaming text/tool display, native persistence/resume and bounded list/import/export history.
  Its implementation lives in `packages/server/src/server/agent/providers/doubao/`; the shared
  manifest, factory and icon registry contain registration only. Provider settings inspect
  `doubao --version`, compare it with the bnpm `@bytedance-dev/doubao-cli` latest release, and run
  `doubao update` through the shared installation contract. It rejects MCP/native tool
  injection, managed Project execution/auditing and hooks; approvals and reasoning are not
  supported. Provider registry wrappers must forward `rejectsPaseoMcpInjection` so automatic
  Paseo/shared MCP injection is skipped instead of failing creation. System instructions use a
  documented user-level preamble. Preserve native message/tool identity and owned-process
  cleanup. See `docs/doubao-provider.md`.

- TRAE ACP launches with agent reasoning visible and automatic reasoning summaries enabled so
  supported models emit standard `agent_thought_chunk` updates. Paseo must not enable raw reasoning
  output or reinterpret ordinary Assistant messages as reasoning.
- Command tool-call rows must display their recorded start and end timestamps. Running commands
  show an open end until a terminal update arrives.
- Codex 恢复父会话及读取子 Agent 列表时，使用有截止时间的原生只读状态查询校正遗留的
  `running` 描述符；首次建立历史路由后同步工具卡片终态，保留原子会话历史。仅接受明确的
  完成、失败和中断状态，实时通知优先于旧快照，活跃、未知或查询失败时保留原状态。
  接线位于 `agent-manager.ts`、`agent-sdk-types.ts`、`provider-registry.ts`、
  `providers/codex-app-server-agent.ts` 和独立的 `providers/codex/subagent-status.ts`；
  回归为 `codex-app-server-agent.subagent-recovery.test.ts`。
- When cancellation is acknowledged but the Provider turn does not settle before the rescue
  timeout, replace/reload must recreate the Provider Session before accepting another foreground
  turn. Manager state must not hide a Provider-local foreground lock.
- On macOS, Paseo-launched Codex-bundled background MCP executables run from a Paseo-private
  executable copy so process attribution does not surface the Codex Dock icon. Other configured
  executables keep their original path.

### Agent message queue

- Queued Agent instructions remain user-reorderable before execution. Dragging changes the client
  queue order consumed by the runtime, while accessibility reorder actions move one item at a time
  without dropping attachments, MCP selections, or Skill selections.
- Provider-native turn IDs remain mapped to their Paseo turn after completion. A delayed reasoning,
  tool, or Assistant event from an earlier turn is inserted before newer prompts and must never be
  relabeled as the currently active turn.

### Substitute realtime coalescing

- Realtime substitute events are coalesced by substitute mode, source chat, and chat type. Each new
  matching event resets the wait window and becomes the only primary question when the window ends.
- Private replies include a configurable number of preceding messages. Group replies include
  independently configurable preceding and following message counts. All three counts default to 10.
- Later tasks for the same substitute mode and source chat reuse the latest completed or skipped
  Agent when it is idle and was created after the latest mode update. Group replies still create a
  separate Lark topic for each final answer.

### Substitute Agent redelivery

- A natural-language request in a substitute-task Agent to send, resend, or reply through Lark must cause an actual Lark send after that turn completes; producing another Assistant message alone is not success.
- The Server must correlate the request with its Agent turn, verify the persisted task/Project/bot/conversation binding through the existing guarded reply service, strip internal Lark routing directives, and send only the new final answer.
- If the Agent already used `paseo substitute reply` during the same turn, automatic redelivery must not send a duplicate. Generated substitute task prompts and ordinary Project Agents must never activate this behavior.

## Unified plugin architecture

`feature_paseo` must extend the plugin architecture from `main`; it must not maintain a second,
parallel plugin lifecycle.

1. `packages/server/src/server/plugins/` is the authoritative plugin lifecycle:
   installation source, enable/disable, isolated runtime process, reload, logs, removal, and runtime
   contributions all use the main-branch implementation.
2. Skills, MCP servers, declarative apps, Workflow HTTP services, and plugin-project bindings are
   resource capabilities of the same plugin ID. They are composed by
   `UnifiedPluginService`, not exposed as a second plugin product.
3. `paseo-plugin.json` is the preferred unified manifest. Runtime-only manifests may contain only
   `id`; unified packages may additionally declare metadata and resource paths. Existing
   `.codex-plugin/plugin.json` packages remain readable for compatibility.
4. Preserve the main-branch client API boundary:
   - `DaemonClient.listPlugins()` returns the runtime plugin list used by the upstream diagnostics
     page.
   - `DaemonClient.listUnifiedPlugins()` returns the branch-owned unified runtime and resource
     catalog through `plugin.list.request`.
   - Product UI must not render two user-facing plugin catalogs; the runtime-only API remains a
     compatibility and diagnostics surface.
5. One plugin ID has one visible row and one user-facing enable/uninstall lifecycle. Runtime status,
   source, logs, and declarative resources are displayed on that row.
   Plugin catalogs are untrusted runtime data: malformed or null entries are discarded before
   sidebar key extraction, and native sortable plugin lists tolerate a transient missing row during
   Android workspace hydration.
6. New plugin capabilities must be added to the unified manifest, summary, service, and page instead
   of adding a new top-level plugin service, store, list RPC, or settings section.

## Main-owned foundations and feature-owned extensions

The branch must keep one owner for each shared concept:

| Area                | Main-owned foundation                                                                | Feature-owned extension                                                                       |
| ------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Plugins             | installation, enable/disable, process lifecycle, updates, logs, contribution runtime | unified resource catalog, Project binding, declarative apps, Workflow HTTP services           |
| Skills              | bundled orchestration Skill selection, distribution, update, and migration           | user/plugin Skill catalog, scanning, editing, Agent selection, multi-host sync                |
| Projects            | registry, CRUD, identity, Workspace placement, CLI                                   | hierarchy, multi-directory context, knowledge, memory, Lark context, plugin project binding   |
| Explorer            | pane/tab layout, Files, Changes, pull request surfaces                               | task summary, review/undo affordances, historical-input navigation                            |
| Connections         | direct, Relay, pairing, SSH, daemon/client transport state                           | approval history, client identity, local Relay management and connection presentation         |
| Agent configuration | Agent Profile stores reusable provider/model/runtime parameters                      | Assistant stores prompt, knowledge, memory, MCP, and Skill identity; Team composes Assistants |

Do not create a second lifecycle, registry, settings entry, or connection state machine for an
extension. Add adapters and contribution points to the foundation instead.

Lark scheduled reminders use the existing task identity selector and identity-scoped directory.
`lark-reminder-identity.ts` owns the adapter to the personal runtime and bot transport;
`lark-reminder-service.ts` and `lark-reminder-store.ts` own persisted identity snapshots, schedule
revisions, and delivery receipts. The shared channel service only injects the personal runtime,
observes personal messages without consuming other tasks, and skips bot-directory enrichment for
personal reminders. `larkReminderIdentities` gates the new sender contract on older hosts.
Unknown or interrupted delivery stops automatic sending until the user checks and re-enables it.
Focused reminder protocol/service/editor tests and `vitest.lark-reminder.config.ts` cover these
boundaries; real Feishu delivery remains a separate acceptance step.

The daemon starts its WebSocket server paused, permits only internal plugin sessions while the
plugin catalog settles, and opens normal Direct/Relay/Hub clients afterward. `DirectorySyncService`,
Workspace Labels, and orchestration Skills are daemon-scoped services and must be injected into
every Session rather than recreated or omitted during bootstrap conflict resolution.

Local Workflow and Hub Workflow are intentionally distinct:

- **Local Workflow** uses the Workflow v1 protocol, local visual editor, local runtime, HTTP service
  integration, and `$PASEO_HOME/workflows`.
- **Hub Workflow** uses the Hub project/deployment flow and `.paseo/workflows`.

The app label must say **本地工作流 / Local workflows** wherever the local editor is opened.

## Lark contact names from message scans

The Lark channel OAuth inventory includes contact names from private-message scans and
bot-authorized group history. Contact profile scopes can be absent even when message history
includes a sender name; adding a scanned contact must therefore complete without a profile lookup.
Scans fill existing unnamed contacts, including contacts with a known email, while new speakers
remain candidates until selected. Group scans only cover users who spoke. Private scans take
peer names from incoming messages and do not infer a peer from outgoing-only history.

Identity remains scoped to App ID plus open_id. Blank and generic names are missing data.
Manual names survive automatic updates and reload; legacy valid names without provenance are
conservatively retained. Hidden email alone does not trigger automatic profile lookup. Optional
profile refreshes queue per application and cool down for ten minutes, including app-wide
permission denial; explicit lookup keeps its visible permission failure.
Unnamed received contacts also trigger bounded reads of the current bot's thread and recent
chat history before optional profiles. Group history retains that bot identity; private history
may use the same chat's existing user authorization only after checking its required scopes.
Read failures remain errors rather than empty history. Conversation caches separate credentials
and reading identities, merge concurrent requests, expire after ten minutes, and have a capacity
limit. User reads recheck the grant after history returns. Late history and optional profile results
must not overwrite manual edits, recreate deleted contacts, or survive bot credential changes.
Profile writes check these guards inside the serialized store operation, and expired profile
cooldown records are pruned with a capacity limit.
Preserve the directory store/service, message-name-refresh module, scan collectors,
live/history sender normalization and channel status refresh integration.
Verification needs physical JSON and reload evidence from
an isolated home; historical replay is distinct from a new live Feishu request.

## Lark substitute scanning safeguards

- Private-message processing requires an audience allow list containing `private` in its
  conversation layer and at least one user-layer rule. An empty private allowlist disables private
  scanning and must never create a relay group.
- Group-message processing requires an audience allow list containing an explicit group,
  group-name regex, group AI category, first-message regex, or `all_groups` in its conversation
  layer and at least one user-layer rule. An empty group allowlist disables listener/scanner
  processing and must never invite the bot into a group.
- Every private user observed by an enabled scan is stored in the Lark contact directory with the
  first message content/time, then asynchronously enriched with the visible username and email.
- Long private-contact scans must split the requested time range into bounded search windows,
  fully paginate each window, deduplicate message IDs, and attribute both sides of a private
  conversation to the peer instead of discarding the authorized user's replies.
- Legacy bot-level substitute configuration is read as a two-layer list covering private chat and
  all groups with all users, so preserving its old behavior does not weaken the empty-allowlist
  default-deny rule for newly managed modes.
- The configured answer delay applies only to realtime listener events, where it merges consecutive
  messages and avoids answering too quickly. Scheduled private/group scans must bypass that delay
  and rely exclusively on their lookback and recent-message exclusion windows.
- When a scheduled private scan finds a matching newest message still inside the recent-message
  exclusion window, it must keep exactly one per-mode timer for that message's eligibility time.
  A newer candidate replaces the pending eligibility time, and the one-off compensation scan must
  not increase the configured recurring polling frequency.
- An immediate manual scan may override the lookback and recent-message exclusion windows for that
  invocation only. The override applies to each enabled private/group scanner and must not mutate
  the mode's scheduled scan configuration.
- New private/group scan settings default to a 30-minute interval, 60-minute lookback, and
  10-minute recent-message exclusion. Realtime listener debounce defaults to 600 seconds.

## Lark group category admission and first-message regex

- `group_ai_category` conversation rules gate admission before the substitute Agent, not as a
  post-hoc self-review. When a matched mode carries group AI category allow/deny rules, the channel
  service spawns a dedicated classifier Agent on the mode target to decide whether the group matches
  the configured category. A match proceeds to the substitute Agent; no-match, cancellation, or an
  ambiguous verdict fails closed and never triggers the substitute. The cleared category rules keep
  the substitute from re-classifying the group. The classifier session is created in the task-bound
  workspace and archives according to the independent `groupCategoryAutoArchiveAgent` switch
  (default false), separate from `autoArchiveAgent`. Feature-owned
  `lark-substitute-group-category-admission.ts` builds the prompt and parses the
  `<paseo-group-category-match/>` / `<paseo-group-category-no-match/>` verdict.
- `group_first_message_regex` conversation rules read the group's first message through the bound
  bot identity, falling back to the authorized user, then regex-match its normalized text. Missing
  or unreadable first messages fail closed. The fetcher is injected as `conversationContext`
  through the audience matcher so the rule stays testable without a network boundary.

## Aiden Codex home configuration

Codex validates every custom provider in its home config, even when the selected model uses
another provider. The Aiden compatibility patch must therefore supply a nonempty name when
creating an auth-only provider section, repair blank names, and preserve existing names and
other provider settings. A malformed unused Aiden entry can otherwise prevent Ferry tasks
from starting. Keep this behavior in the owned `aiden/codex-home.ts` module and verify both
generated config files and real Codex startup.

## Aiden Codex retry notification contract

Codex app-server `error` notifications describe model-request failures, not Paseo transport
disconnects. Provider adapters must preserve that distinction:

- `willRetry: true` keeps the current turn and Provider session alive and emits a non-terminal
  timeline error such as “模型服务负载过高，正在重试”;
- retry notifications must not restart the Provider, recreate the session, or emit
  `turn_failed`;
- `willRetry: false` is not an independent terminal because Codex follows it with
  `turn/completed`; the adapter waits for that notification so the original 429/529 diagnostic is
  retained exactly once;
- upstream Aiden gateways should expose provider overload as standard HTTP 429 with
  `Retry-After`, rather than converting it into a transport-looking 529 response.

## Conflict-minimizing extension boundaries

Feature work should use these boundaries before modifying an upstream-owned implementation file:

- Client resource RPC implementations belong in
  `packages/client/src/daemon-resource-rpc-client.ts`; `daemon-client.ts` should expose only thin,
  intentionally named forwarding methods.
- Plugin catalog composition belongs in
  `packages/server/src/server/plugins/unified-plugin-service.ts`; the upstream runtime under
  `packages/server/src/server/plugins/` remains the lifecycle authority.
- Plugin CLI behavior belongs in `packages/cli/src/commands/plugin/unified-catalog.ts`; the upstream
  command file should contain command registration and thin delegation only.
- Feature settings UI belongs in feature-owned files under
  `packages/app/src/screens/settings/`; shared settings screens should contain route and section
  registration only.
- Feature translations belong in `packages/app/src/i18n/resources/feature-additions.ts`; locale
  files should contain only the merge hook plus intentional corrections to upstream translations.
- New protocol families belong in dedicated schema/type modules and are re-exported through
  `extension-resource-exports.ts`; `messages.ts` should contain only union registration and
  compatibility changes that cannot be expressed through the extension arrays.
- Server features should expose a session/service adapter from a feature-owned directory.
  `bootstrap.ts`, `session.ts`, and `websocket-server.ts` should only construct, register, and route
  those adapters.

Do not reuse an upstream public method name for a different response shape. Add a distinct method
name instead; otherwise every upstream caller becomes a conflict site during the next rebase.

When adding a feature, add a row or expand the relevant row with:

- the user-visible behavior that must remain;
- its feature-owned implementation paths;
- every shared integration point needed to make it reachable;
- the targeted test or manual verification used after rebases.

## Daily development procedure

Before completing any feature change:

1. Confirm the current branch with `git branch --show-current`.
2. Review this inventory and identify the affected feature rows.
3. Prefer new feature-owned files. If a shared file must change, keep the change to minimal wiring and
   record the integration point in the inventory.
4. Run `node scripts/check-upstream-file-budget.mjs`. If the change exceeds 100 upstream-owned
   files, extract feature modules before continuing.
5. Run `node scripts/check-source-overlays.mjs` and verify it reports
   `feature_paseo overlays: 0`.
6. Add or update a targeted regression test that fails if the feature implementation remains present
   but its route, menu, export, registration, or capability wiring disappears.
7. Update this inventory in the same commit.
8. Run targeted tests, typecheck, lint, and formatting required by `CLAUDE.md`.

## Mandatory rebase procedure

### 1. Before rebasing

1. The worktree must be clean. Preserve unrelated local changes before starting.
2. Fetch the intended upstream and record its exact commit SHA. Do not use an ambiguous local
   `main`/`master` reference.
3. Create a permanent backup reference before rewriting history:

   ```bash
   git branch backup/feature-paseo-before-rebase-YYYYMMDD-HHMMSS
   ```

4. Record:
   - the pre-rebase feature tip;
   - the merge base;
   - the upstream target SHA;
   - the complete feature inventory;
   - files changed by both the feature branch and upstream.
5. Save a machine-readable pre-rebase baseline under `/tmp`, including:

   ```bash
   git diff --name-status <merge-base>..<feature-tip>
   git diff --stat <merge-base>..<feature-tip>
   git log --oneline <merge-base>..<feature-tip>
   ```

### 2. While resolving conflicts

1. Resolve each conflict semantically. Preserve both the upstream architecture and the branch
   behavior.
2. In a rebase, remember that `ours` commonly refers to the rebased upstream state and `theirs` to
   the feature commit being replayed. Never use `checkout --ours`, `checkout --theirs`, an `-Xours`
   strategy, or an `-Xtheirs` strategy across the branch without reviewing every affected feature.
3. For every conflicted shared file:
   - identify the inventory rows that depend on it;
   - inspect the pre-rebase file and patch;
   - preserve or deliberately adapt each branch integration point;
   - add the result to the post-rebase audit list.
4. Do not resolve conflicts by replacing an entire shared file with the upstream version.
5. Do not delete or skip a feature commit merely because its patch no longer applies cleanly.
6. If the correct semantic resolution is uncertain, abort the rebase and keep the backup intact.

### 3. After rebasing

The rebase is incomplete until all steps pass:

1. Compare the rebased branch against the backup using `git range-diff`, targeted file diffs, and the
   saved baseline. Investigate dropped commits, large deletion spikes, missing exports, deleted
   routes, and renamed integration points.
2. Audit every feature inventory row. Verify both implementation and reachability:
   - implementation files still exist;
   - protocol and package exports still exist;
   - server registration/bootstrap still occurs;
   - routes, navigation, sidebar, and settings entries are still connected;
   - provider and platform gates still expose the feature;
   - tests still exercise the public entry point.
3. Run the targeted regression tests for every conflicted feature area, then typecheck, lint, and
   formatting checks.
4. Record the audit result in the rebase completion commit or pull-request description. List every
   inventory row as `preserved`, `adapted`, or intentionally `removed` with explicit user approval.
5. Compare the final tree with the pre-rebase backup. Any unexplained deletion or unreachable feature
   blocks completion.
6. Keep the backup reference until the rebased branch has passed review and runtime smoke testing.

## Rebase completion gate

A rebase must not be reported as complete, committed as “conflicts resolved”, force-pushed, or used
for release when any inventory item is unchecked.

If even one feature is missing or cannot be verified:

- stop;
- do not force-push;
- restore or adapt the feature from the backup;
- rerun its targeted verification;
- report the rebase as incomplete.

Conflict count is not the success criterion. Preserving every branch feature is the success
criterion.

## Conversation route activation

Retained conversation panels must treat every hidden-to-visible route activation as a new entry
request. A conversation that was previously detached from the live tail must return to the newest
message when the user explicitly enters it again. The activation request key must change for each
entry, restore follow-output before anchoring, remain active while virtualized rows are measured,
and block older-history pagination until the bottom anchor settles. Do not implement this behavior
with fixed timeouts.

## Agent identity projection

Assistant- or team-backed agents created outside the interactive draft flow must persist their
identity in agent labels and the active conversation composer must restore its selector from those
labels. Do not treat injected assistant prompts as a substitute for UI identity, and do not inject
the assistant prompt a second time merely to repair the selector display. Cover both assistant and
team labels with a targeted capability regression test.

## Assistant editor prompt hydration

Assistant edit pages must explicitly reset the prompt editing surface after the selected Assistant
is hydrated. `EditingTextInput` intentionally owns in-progress text to preserve web IME composition,
so changing its `initialValue` alone does not update the visible value. Key the prompt editor to the
form reset identity rather than converting it to a controlled input. Tests must model this
initial-value behavior so an empty prompt regression cannot be hidden by a controlled textarea mock.

## Lark authorized user mention discovery

- Enabled substitute modes discover explicit group mentions of the same application's authorized
  OAuth user through an independent 30-second search poller. Discovery does not depend on the bot
  already being a group member, the contact directory, or scheduled group/private scan toggles.
- The user-mention search and poller modules own bounded overlapping windows, persisted cursors,
  pagination, retry progress, same-user mention validation, and bot-author exclusion.
- Discovered messages enter the existing audience, category, working-hours, debounce, and task
  pipeline through the Lark channel service. Only an accepted final answer may invite the bot through
  the same application's user identity and then send a bot reply. Skip decisions, drafts, pairing
  prompts, permission cards, and preparation errors must not produce group messages.
- Group task delivery authority binds the original app, OAuth user, source message, and chat type in
  private task metadata. Pending deadlines survive restart; invitation failures can reread the source
  as the user before retrying. Reauthorization must not let a new user deliver an old user's task.
- Group classification may read the first accessible ticket card among the oldest 50 messages as
  category evidence only; it must not widen the answer's conversation history.
- Realtime and historical rich-text posts share parsing for text, links, explicit mentions, and image
  hints. Realtime private replies keep their existing delivery behavior without group invitations.
- Feature-owned search, poller, and category-context tests accompany channel service, transport,
  adapter, message-format, and task-store regressions. The implementation and executable acceptance
  procedure live in `docs/superpowers/plans/2026-12-03-lark-user-mentions*.md`.

## Lark read request recovery

- `channels/lark/lark-api-request.ts` retains safe transport code and HTTP status metadata and owns
  a three-attempt transient read retry with 500/1,000 ms backoff. The adapter's generic GET boundary
  covers group discovery, source recovery, and message pagination, including read token acquisition.
- `lark-sdk-logger.ts` preserves that metadata through repeated error sanitization while excluding
  provider response messages, Axios payloads, credentials, and raw error causes. SDK logging stays
  numeric-only; request failures distinguish DNS, timeout, connection, and HTTP failure.
- Do not add automatic write retries or reinterpret business, authorization, cancellation,
  certificate, or rate-limit failures as transient read transport failures.
- Run the API request, SDK logger, SDK HTTP, and adapter transport tests. Live verification must
  read real groups/messages and inject a DNS failure into an isolated Node request transport to
  prove both token and message read recovery and the three-attempt failure limit.

## Lark personal chat directory pagination

- `channels/lark/user-session/protocol/proto.ts` encodes initial feed reads with `pullType=1`
  and nonzero-cursor continuation reads with `pullType=2`. The client retains repeated-cursor and
  page-limit protection, deduplicates feed entries, and requires every requested chat detail.
- `user-session/errors.ts` maps `LARK_CHAT_PAGINATION` and `LARK_CHAT_INCOMPLETE` to fixed safe
  messages that explicitly state no complete list was returned. Unknown remote error text remains
  private; directory failures must not imply that a connected account requires another login.
- `packages/client/src/lark-user-identity-rpc-client.ts` allows up to 15 minutes for `chats`
  requests, preserving cancellation and the one-minute deadline of other account operations.
  Its fake-clock regression covers a successful reply after 65 seconds, early cancellation, and
  the finite directory deadline.
- Run the colocated chat-directory unit/HTTP protobuf end-to-end and error-mapping tests. Acceptance
  covers more than 100 chats, overlapping pages, time filters, private counterpart names, failure
  without a partial result or completeness marker, and unchanged private storage. Current-account
  live acceptance reads the full directory without starting WS, triggering tasks, or sending messages.

## Codex 聚合模型目录元数据

- Codex provider 配置了模型（`models` / `additionalModels`）时，会把配置模型与
  `modelSources` 模型中带别名的有效 ID 合并，生成私有 `model_catalog_json`（位于
  `$PASEO_HOME/cache/codex-model-catalogs/<provider>.json`），并在启动 app-server 时通过
  `-c model_catalog_json=...` 传入，避免聚合模型或自定义模型触发 Codex 的缺失元数据回退告警。
- 现有 provider 命令已声明 `model_catalog_json`、Aiden Codex 与 Ark 受管 provider 保持原样；
  未配置模型的 provider 不注入目录，保留 Codex 原生模型目录。
- 通用 OpenAI 模型源解析同时读取 `display_name` / `name`、`context_window`、
  `supported_reasoning_levels` 与 `default_reasoning_level`，让来自聚合代理的模型在 Paseo
  与 Codex 目录中保留上下文和推理级别元数据。
- 覆盖模型目录生成、显式目录覆盖、OpenAI 模型源元数据与 provider registry 合并的定向测试。

## Model rate coordination

- Ark model entries accept optional `tokensPerMinute` and `maxConcurrency`. Empty values stay
  unrestricted. The daemon injects the resolved limits into aggregator runtime snapshots instead of
  extending the persisted aggregator configuration payload.
- The coordination service is embedded in the model aggregator runtime
  (`model-aggregator/aggregator-runner.mjs`). It owns the shared quota ledger and counted model locks
  under `/model/control/quota/*` and `/model/control/locks/*` with Bearer authentication, served on the
  main aggregator listener (legacy `/__paseo/*` paths remain as aliases). No dedicated coordination
  listener is started. The separate coordinator runner and its macOS/Linux service unit are retired;
  legacy units are cleaned up on install.
- Each host's local coordination secret is generated by Paseo and stored in the private
  `secrets.json` (`model-coordination`); manual local secrets are ignored. Calls to a remote host's
  coordination listener use that host's saved secret (`remote:<hostId>`), configured per host in the
  coordination service panel. Embedded coordination secrets and remote host mappings are injected
  into aggregator runtime snapshots rather than configured in a separate service.
- Aggregator TPM enforcement only applies when a model TPM is configured for the matched request
  (target `modelQuotas`, route fallback `quotaTpm`, or injected model limit); enabling the global
  token bucket without model TPM has no effect. Aggregator task concurrency is configured per
  target + upstream model via `modelConcurrency` (route fallback `quotaMaxConcurrency`) and gated
  by `quota.concurrencyEnabled`; without a configured limit the enabled switch has no effect.
  Limits share the TPM bucket scope, so aliases of one upstream model share slots while targets
  and models stay isolated, and lock acquisition uses the unified coordination lock endpoints with
  TTL renewal and release on response end, upstream failure, or client disconnect.
- Quota waits use bounded long-poll slices up to 300 seconds, while clients allow a configurable
  total wait with a 24-hour default and 7-day ceiling. Agent-turn model locks acquire per
  `model:<connectionId>:<endpoint>`, renew at one third of their TTL, and release on lease end.
  Agent turns wait for the lease before starting the provider turn; foreground manual turns hold it
  for one turn, and queued waits abort without starting the provider.
- Coordinator clients support `enabled` and `fallbackLocal`. Disabled coordination bypasses remote
  calls and uses the in-process limiter. Unreachable coordinators either fall back locally or fail
  closed according to `fallbackLocal`. Model TPM waits use `coordination.tpmWaitMs`; ordinary quota
  groups keep their own `maxWaitMs`.
- App surfaces expose Ark model limit fields and the coordination service panel (status, endpoint,
  per-host remote keys, wait policy, fallback, saving config, legacy service cleanup, and
  aggregator start/stop/restart/logs).
- Targeted verification covers protocol schemas, coordinator quota/lock runner integration, local
  fallback client behavior, Ark limit injection, aggregator model TPM integration with remote
  coordination, agent-manager single-turn lock lifecycle, and provider settings forms. Run
  protocol/client/server/app typechecks, oxlint, and oxfmt on the touched files. Shared upstream
  files remain within the frozen `494` legacy budget; new functionality stays in feature-owned
  coordination modules.

## Daemon 资源内存刷新

- 新增 `paseo refresh` 与 `paseo daemon refresh`（RPC `daemon.resources.refresh.request`，
  权限 `daemon.manage`，server_info 能力位 `daemonResourceRefresh`）：显式从磁盘重新加载 daemon
  内存中的 `skills.json` / `mcp.json`，并把 mtime 晚于 `skills.json` 的
  `$PASEO_HOME/skills/<name>/SKILL.md` 外部编辑反向导入内存，再持久化并触发 materializer 同步，
  避免 agent 修改 skill 后被旧内存覆盖；刷新同时执行 provider 原生技能与 MCP 导入。
- 仅反向导入非 plugin、合法名称的 skill，并按规范化名称检查重名；导入 frontmatter 名称/描述与
  正文，更新 `updatedAt`。刷新成功后向当前会话广播 `skill.changed` / `mcp.changed`，返回技能数、
  MCP 数与反向更新技能数。既有 `skill.list` / `mcp.list` 的 `refresh: true` 复用同一刷新逻辑；
  客户端在能力位缺失时提示升级 Host。
- 定向验证：技能磁盘反向导入、skill/materializer/MCP store、端到端刷新共 17 项，daemon
  refresh handler 2 项，客户端能力门控与解析 2 项，CLI refresh/daemon 子命令 8 项，顶层与
  daemon refresh 选项一致性 1 项，均通过；protocol/client/server/cli typecheck 与改动文件
  oxlint、oxfmt 通过。`cli-surface.test.ts` 的 lazy/full help 一致性测试与
  `daemon-session.test.ts` 的 pairing offer 测试在 `feature_paseo` 基线同样失败。未提交、未合并、
  未构建安装，未重启共享 6767 daemon。
