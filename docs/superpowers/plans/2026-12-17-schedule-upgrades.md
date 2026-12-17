# 定时任务能力升级实施计划

> 执行方式：按任务在当前会话实施，逐项验证。用户已批准 `/Users/bytedance/Documents/Trae-CN/temp_20261210_01/schedule-upgrades-design.md` 的范围。

**Goal:** 修复通知会话搜索，为新建 Agent 定时任务接入模型场景，并为飞书机器人结果通知提供评价和自定义回答按钮。

**Architecture:** 复用后台个人会话目录、现有模型场景路由和飞书回答卡片服务。运行快照冻结通知策略，模型场景在每轮启动读取最新配置；主动通知使用任务和运行归属。

**Tech Stack:** TypeScript、Zod、React Native/Expo、Vitest、现有 WebSocket RPC。

## 工作区与验证约束

- 工作区：`/Users/bytedance/.config/superpowers/worktrees/paseo/schedule-upgrades-20261217`；分支 `feat/schedule-upgrades-20261217`；基线 `e346cb71f`。
- 不提交、合并、推送或重启 6767 主 daemon。使用隔离测试环境。
- 基线 `contact-search` 14 项和 `result-notification-delivery` 7 项通过；`schedule-form-model.test.ts` 既有断言把中文“高”期待为 `High`，修改相关表单测试时纠正此过时断言。
- 只执行受影响测试文件：`npx vitest run <文件> --bail=1`。保存输出后核对。

## 任务 1：真实会话目录搜索

涉及：`packages/app/src/components/schedules/schedule-notification-fields.tsx`，`packages/app/src/screens/settings/channels/use-lark-chat-directory.ts`，对应目录查询测试。

- [x] 添加失败回归：通知搜索读取真实目录，姓名能命中私聊；目录未完成显示进度；关闭表单/切换账号或主机取消旧查询；迟到响应不污染新账号。
- [x] 运行上述文件，确认失败由缺失行为触发。
- [x] 将表单群搜索调用改为后台目录 hook，包含私聊和群聊；完成结果按姓名和 ID 本地过滤，保留完整缓存便于再次搜索；错误可重试。
- [x] 运行对应定向测试并确认通过。

## 任务 2：模型场景端到端接入

涉及：`packages/protocol/src/schedule/types.ts`、`extended-rpc-schemas.ts`、定时表单模型/提交映射、CLI schedule、`packages/server/src/server/schedule/service.ts`、`bootstrap.ts`、`model-scenarios/lark-routing.ts`、场景引用统计和编辑跳转。

- [x] 添加失败回归：场景 ID 创建/更新/持久化；每轮解析新场景；候选顺序/失败切换；thinking、speed、planMode 继承和覆盖；停用定时任务也阻止删除引用场景。
- [x] 用可选协议字段扩展新建 Agent 配置，保持旧消息可解析；复用当前模型场景选择控件，场景与自定义参数明确切换。
- [x] 接入已有路由能力，同 Agent 失败切换，不重放工具；既有 Agent/Bash/Workflow 维持自己的执行配置。
- [x] 更新场景引用列表和定时任务编辑跳转，定向验证所有新增行为。

## 任务 3：飞书机器人通知卡片

涉及：`packages/protocol/src/schedule/result-notifications.ts`、`packages/app/src/schedules/schedule-notification-model.ts`、通知表单、`packages/server/src/server/schedule/result-notification-delivery.ts`、`result-notification-sender.ts`、LarkChannelService、回答评价/动作卡片服务。

- [x] 添加失败回归：按钮缺省/null 继承、非空覆盖、空数组禁用；策略按运行快照冻结；Agent/Bash/Workflow 终态主动通知；未知投递状态不重发。
- [x] 添加可选评价/按钮字段；仅机器人表单显示现有编辑器，切换身份保留草稿。
- [x] 扩展通知 sender 的任务/运行/真实 Agent 归属，复用评价和动作处理器；校验机器人、App、会话、消息和动作快照；不伪造用户入站消息或 Agent。
- [x] 添加回调回归：评价授权、幂等和跨运行隔离；核对已有其他按钮类型在定时通知中的条件。
- [x] 运行定向测试，确认其他通知身份仍采用原文本路径。

## 任务 4：交付验证

- [x] 修改拥有该主题的产品文档，记录跨包约束和主动通知归属。
- [x] `npm run build:server`：确认构建成功并刷新本 worktree 声明。
- [x] 对受影响包执行 typecheck；`npm run lint -- <修改文件>`；`npm run format:files -- <修改文件>`。
- [x] 使用隔离页面验证桌面和窄屏表单，记录搜索进度、场景选择、卡片编辑和保存重开证据。
- [x] 查看 `git diff --check` 和最终 diff，确认只包含批准范围；报告工作区、验证结果和任何平台验证限制。
