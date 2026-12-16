# 飞书任务能力对齐实施计划

目标：在独立 worktree 为指令任务增加 Bash 类型，对齐四类编辑页的通用能力与交互。

设计：保留机器人私聊/@、指令任务 /指令、替身监听、群消息处理规则的触发差异；机器人与指令任务不增加扫描。AI 复用现有 Agent 执行、身份校验与投递；Bash 复用群消息处理的模板转义、工作目录、退出码、输出上限、进程树取消及日志语义，不创建 Agent，不把 stdout/stderr 自动发到飞书。

- [x] 在 `protocol/channel/lark/command-types.ts` 增加可选 processingType、bashScript、promptVariables 和 bashResult，旧配置仍为 AI。协议与表单先补回归测试，验证序列化保真、空脚本拒绝和类型切换保留草稿。
- [x] 新建 `server/channels/lark/lark-command-bash.ts`，校验真实 Project 目录，复用变量提取和 Bash runner；`lark-command-runtime.ts` 持久化独立日志与状态，取消/暂停/删除不回传结果，重启不重放脚本。测试真实 Bash 成功、失败、注入数据、取消和持久化。
- [x] `lark-channel-service.ts` 仅接 Bash/AI 分流；`messages.ts`、`websocket-server.ts` 增加功能 gate，旧宿主明确提示升级。
- [x] 指令编辑页复用群消息处理类型字段及公共回复、语音、评价、归档控件；AI 专属控件在 Bash 时隐藏，Project 与提示词变量保留。机器人及其他页面复用公共回复能力，保留机器人专属连接与卡片配置。
- [x] 统一机器人与指令任务的提示词变量配置并接入运行路径；保留现有默认当前消息、历史与调用上下文行为，不改变旧配置执行结果。
- [x] 运行具体协议、Server、App 表单与 Chromium 测试；更新功能清单；执行 typecheck、npm lint、format、文件预算及 git diff 检查。保持未提交，不合并、不重启主 daemon。

验证记录：4 项协议、121 项指令运行/历史/Bash、17 项机器人存储、12 项 service
接线、107 项指令/群处理表单、17 项 Chromium，合计 278 项定向回归通过。
完整 workspace typecheck 已通过，最终修改后 App/Server typecheck、lint、格式检查
通过。冻结上游冲突文件为 492，本次新增上游冲突路径为 0。

Chromium 使用 `packages/app/vitest.lark-task-capabilities.config.ts`，复用已有
Expo/native 依赖配置；service 大文件定向测试使用
`NODE_OPTIONS=--max-old-space-size=8192`。普通指令提示词保留系统提示词语义，
含变量的提示词按每轮消息重新渲染；配置修改仍按既有版本边界新建 Agent。
未向真实飞书发送消息，未调用真实模型，未重启主 daemon。
