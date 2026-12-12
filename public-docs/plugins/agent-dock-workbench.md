# 协作工作台（AgentDock 功能迁移）

本工作台将本地 AgentDock 0.3.47 中已实现的差异能力迁入 Paseo 0.19.2。使用 Paseo 的原生 Agent、权限、终端、历史、插件与渠道，不运行 AgentDock 服务，也不依赖参考源码目录。

## 启动与入口

在仓库根目录构建：`npm run build:server`，随后 `npm run build:web --workspace=@getpaseo/app`。共享 node_modules 的 worktree 使用不同的 Metro 缓存；资源有限时可以给 Expo export 设置 `--max-workers 2` 和 Node 堆内存上限。

运行 `node packages/cli/dist/index.js dev up` 启动独立沙箱。`dev env` 显示专用 home 与端口，浏览器打开该端口的 HTTP 地址，点击侧栏「协作工作台」。`dev run` 在沙箱中执行 CLI；`dev down --keep-data` 仅停止沙箱并保留记录。不要把沙箱地址替换为正式版 daemon 的端口。

首次连接时，应用会逐个询问是否允许运行主机提供的客户端插件；核对主机与插件名称后点击「允许」，工作台入口随后出现。拒绝后可在设置的插件页重新决定，不需要开启全局绕过。

## 能力与操作

| 页面             | 用法与能力                                                                                                                                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 主会话与督办     | 用已有 Agent ID 领养主会话；计划任务、选择原生 provider 路由、启动侧会话、逐项复审或接受、用户暂停与显式恢复；支持收养、释放、归档和撤销归档。主会话受原生归档保护。                                                                         |
| 传承与伙伴       | 按轮数、上下文和维护指标呈现世代与生命周期；提出并确认交接，转移任务、watch、草稿与原生父子关系。交接与接班会话的模型回答分别记录状态。伙伴支持拖动、悬停提示、对话跳转、ZIP/预览导入和外观目录。                                            |
| 看板             | 状态/空白/项目模板、列与卡片、规则投影、排序与拖动、多选批量操作、筛选、手动覆盖、实时订阅、事项和会话关联、导入/导出。拖动不自动执行外发动作。                                                                                              |
| 消息 Router      | 消息源注册、原始字节 HMAC 入口、GitHub 归一化、去重与 case 关联、规则/模型决策、原生 worker、inbox/watch、暂停和动作草稿。外发须确认目标和策略。                                                                                             |
| 通知             | 事件和时长规则、语义去重、批量与冷却、离席策略、八种 webhook、原生飞书、可信本地 argv 命令、测试和诊断。全局 presence 不依赖工作台页面是否打开。                                                                                             |
| 重启恢复         | 原生存储和 SQLite 的中断候选审计、auto/confirm/off、次数与时效限制、错峰、替代记录、人工决定和飞书恢复卡片。接受恢复请求不等于任务已经完成。                                                                                                 |
| 文本、主题与导出 | OpenAI Chat/Responses/Anthropic 端点发现与诊断，真实字段改写、取消/撤销；语义主题编辑、导入/导出、JSONC/VSIX、AI 生成、对比度修复和宿主同步；会话/轮次 Markdown/JSON、原始任务与实际提示词、脱敏、细粒度图片、离线 Mermaid 和原生 PNG 分享。 |
| 飞书渠道         | 原生群范围、/fast、/btw、表情确认、本人表情触发、正则诊断、群会话工具、高危门禁、跨来源回合同步、重启卡片终结和输出插件卡片。复用已配置的 Paseo 原生机器人与用户授权。                                                                       |
| 运行工具         | 延迟模型配置、TTFT/TPS、独立 dev sandbox、自终止保护、macOS 自启和防休眠。跨平台功能明确报告平台支持状态。                                                                                                                                   |

常用 RPC：`node packages/cli/dist/index.js workbench companion.snapshot --home <沙箱 home> --json`。其它域可调用 `boards.list`、`router.get`、`notifications.get`、`recovery.get`、`creative.model.state`、`channels.state`、`runtime.state`；写操作通过 `--input` 或 `--input-file` 传入相应类型的 JSON。

## 执行引擎与用量

内置可选插件 `herdr-provider` 接入已运行的 Herdr Unix socket，覆盖 CLI 发现、24 种启动类型、原生 pane 恢复、15 类 transcript/sidecar、终端 NDJSON 订阅与输入/resize、模型/思考选项、结构化 Claude MCP/tool 策略、标题与原生会话 ID、用量和指标。需要安装或更新时，调用显式带 `confirm: true` 的 `managed.operation`；仅连接不会安装或启动引擎。

`magpie-usage-source` 复用 Magpie 原生用量查询，关联实际会话身份，并避免把缓存结果归到已经变更的会话。安装引擎及全局系统操作需由用户明确执行。

## 数据与验证边界

扩展数据存储在 daemon home 的 `plugin-settings/agent-dock-workbench/data`，Agent、队列和历史仍由 Paseo 原生存储管理。插件重载后恢复扩展数据和后台订阅。原始任务输入与实际发送提示词在启动前记录、发送接受后标记；导出只附带与真实消息 ID 和正文完全匹配的已接受请求。历史中未保存的 provider 协议报文不会被补造，RAW 表示保留实际记录并关闭脱敏。

原生飞书、GitHub 外发、真实 webhook、Herdr/Magpie 引擎安装、macOS 自启或防休眠均不由迁移安装自动启用。工程验证使用真实临时文件、loopback 接收器、隔离 daemon 和部分模拟 provider；真实外部平台的投递结果仍需对应授权和平台验收。

Paseo 已有的会话、终端、队列、权限、定时任务、分享、搜索、服务生命周期和设备接入继续使用原生实现。AgentDock 的 poll/stream/worker 是可注册采集器接口，任意第三方采集器需提供实现；`prompt_kitten` drop action 与其它仅声明动作不作为已实现迁移项。HTTP/SSE 集成在 Paseo 中采用原生 SDK、类型化 RPC 与订阅，不要求旧 API 路径兼容。
