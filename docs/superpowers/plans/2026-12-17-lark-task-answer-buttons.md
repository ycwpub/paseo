# 飞书任务回答按钮实施计划

**Goal:** 替身、群消息处理、指令任务支持与飞书机器人一致的按钮定制，保留各自触发、身份和处理方式。

**Architecture:** 复用 `LarkAnswerCardActionsField` 和现有动作协议。任务配置增加可选、可为空值的按钮列表：缺省或 `null` 沿用发送机器人，`[]` 显式不用按钮；非空列表覆盖机器人配置。最终回答、审核发送和恢复路径共用解析结果，并冻结到回答策略快照。

**Tech Stack:** TypeScript、Zod、React Native、Vitest、Chromium。

用户已确认 `/Users/bytedance/paseo/lark-editor-alignment-20261217.md` 第 1 节设计。
本次按任务顺序在当前会话实施；不提交、合并、安装或重启生产 daemon。

## 1. 协议与任务配置

涉及：`packages/protocol/src/channel/lark/answer-card-actions.ts`、`command-types.ts`、
`substitute-types.ts`、`group-processor-types.ts`；任务 Store、宿主能力声明和校验生成。

- [x] 为三类配置新增字段，并为旧配置、清空和恢复继承编写失败回归。

```ts
answerCardActions: LarkAnswerCardActionsSchema.nullable().optional(),
```

- [x] 对非空值复用语义校验；创建和更新均拒绝重复 ID、重复动作、非法链接。
- [x] 声明 `larkTaskAnswerCardActions` 宿主能力；保持字段可选和旧消息可解析。
- [x] 三类任务持久化和执行快照保留按钮配置；重开后配置一致。
- [x] 定向执行修改的协议和 Store 测试；确认失败原因是字段或行为尚未支持后再实现。

```bash
npm run test --workspace=@getpaseo/protocol -- src/channel/lark/answer-card-actions.test.ts --bail=1
```

## 2. 最终回答与审核/恢复投递

涉及：`lark-channel-transport.ts`、`lark-channel-service.ts`、
`lark-answer-evaluation-cards.ts`、`lark-command-config.ts` 及相应定向测试。

- [x] 写回归：同一机器人下的两个任务分别发送自己的按钮，机器人的配置不变。
- [x] 写回归：`null`/缺省继承、`[]` 普通消息、自定义外部链接及评价按钮。
- [x] 将任务按钮传入最终回答与审核发送；沿用机器人配置的指令仍支持独立按钮覆盖。
- [x] 使用有效按钮配置进行卡片选择与策略快照登记；长回答仅最后卡片包含按钮。
- [x] 重启恢复、重试使用原任务配置；已发布卡片保持原动作，回调使用原快照校验。
- [x] 用户回答身份和 Bash 不接入机器人卡片，保留原普通消息和日志行为。

```bash
cd packages/server
npx vitest run src/server/channels/lark/lark-channel-transport.test.ts --bail=1
npx vitest run src/server/channels/lark/lark-answer-evaluation-cards.test.ts --bail=1
```

## 3. 共用任务按钮编辑器

涉及：新的任务按钮字段组件、三类表单映射和编辑页，以及已有按钮字段组件的说明文案。

- [x] 写表单回归：自定义、继承、清空、保存重开，以及切换身份/处理类型保留草稿。
- [x] 增加共用组件，包含“沿用发送机器人 / 本任务自定义”、有效按钮预览及现有编辑器。
- [x] 首次定制从机器人有效配置复制列表；机器人不可用时使用标准默认列表。
- [x] 清空保存 `[]`；恢复默认写标准按钮；选择继承保存 `null`。
- [x] 指令任务的按钮区域放在公共设置中，与目标配置方式独立。
- [x] 按回答身份、AI/Bash 类型和新宿主能力限制编辑，提供中文说明。
- [x] 保留机器人编辑页行为，只将“任务共用发送机器人的按钮配置”说明更新为准确文案。
- [x] Chromium 检查三个真实编辑页的按钮操作、保存请求和重新打开；补窄屏检查。

## 4. 文档与交付验证

- [x] 更新 `docs/extension-development-standard.md` 功能清单与 `docs/product-extensions/lark-conversation-transport.md` 按钮归属约定。
- [x] 运行全部修改文件的定向测试，保存完整日志到工作区外的缓存目录。
- [x] 更新协议/客户端构建产物后检查类型；不以陈旧声明的错误修改产品代码。
- [x] 使用 npm 脚本完成类型、lint、格式检查。

```bash
npm run build:client
npm run typecheck
npm run lint
npm run format:check
```

- [x] 在 `/Users/bytedance/paseo/lark-task-answer-buttons-20261217/` 保存验收记录与所需截图，标明隔离验证和真实投递边界。
- [x] 核对主工作区干净；保留独立 worktree 中的未提交改动，向用户交付结果。

验收：506 项通过的定向测试；全仓类型、lint、格式检查通过。扩展检查中的
6 项身份服务基线失败和 1 项个人指令恢复基线失败已分别对照主仓并记录，
不计入通过数量。主仓 `feature_paseo@8acbd83b9` 干净；本 worktree 保持未提交。
完整记录：`/Users/bytedance/paseo/lark-task-answer-buttons-20261217/verification.md`。
