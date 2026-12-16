# 通用模型连接与独立 LiteLLM 代理

模型提供方支持任意兼容 Responses、Anthropic Messages 或 Chat Completions API 的
HTTP(S) 服务，不要求方舟域名或 `ep-` 模型前缀。已有 `arkConnections`、Provider ID
和模型 ID 保留以兼容历史配置；产品入口统一称为模型提供方。

## 连接方式

在提供方 → 模型 → Agent 中配置连接方式。每个模型的 Agent 可分别选择
`direct`、`local`、`external`；缺少 Agent 配置时继承历史提供方的 `proxy`，未配置时默认直连。

| Agent           | 原生模型协议     |
| --------------- | ---------------- |
| Codex、TRAE CLI | Responses        |
| Claude Code     | Messages         |
| OpenCode        | Chat Completions |

同协议默认直接连接提供方，也可以主动选择代理。直连时真实提供方 Key 交给原生 CLI，
不会创建 Paseo 模型代理监听器。跨协议直连在启动前明确拒绝，需选择独立网关。
外部代理使用单独的 `proxy.base_url`、代理 Key 环境变量 `proxy.api_key`，可配置
IP、IPv6、端口、域名和基础路径；可用 `proxy.models` 将上游模型 ID 映射为代理模型名。
外部代理必须支持选中 Agent 的协议，Paseo 不再承担模型协议转换。

## 本机安装与生命周期

提供方页面的“模型代理”是通用服务管理入口，仅配置本地端口，点击“安装 / 更新代理”。
没有提供方或模型也能安装，空模型服务仍可启动和通过健康检查。页面管理安装、升级、
启停、重启、日志与健康，登录自启由独立服务负责；模型接入不在这里配置。
“已接入模型”显示独立代理快照中的模型数量、代理模型名、上游模型 ID、上游地址和协议，
展开管理后自动刷新。新版读取 `routes.json`，旧版直接读取 `config.yaml` 中的模型列表，
无需重新安装或迁移，也不依赖凭据文件。状态只返回公开模型字段，不包含上游 Key。
未安装、已安装但无模型、配置读取失败分别提示；旧主机未返回详情时保留数量并提示升级。
状态查询只读，不改动快照或重启服务。
当前自动安装支持 macOS 与 Linux。安装先检测本机 Python 3.10–3.15 与已装
LiteLLM，满足最低版本则直接复用；仅在本机缺少或不满足时下载对应版本，并装入
独立 venv。随后生成配置与启动文件，并注册用户登录自启。venv、配置、永久网关
令牌与提供方凭据快照均存放在：

macOS：`~/Library/Application Support/ModelGateways/local/`
Linux：`~/.local/share/ModelGateways/local/`（遵循 `XDG_DATA_HOME`）

macOS 使用 `~/Library/LaunchAgents/` 下的 LaunchAgent（`RunAtLoad`、`KeepAlive`），
Linux 使用 `~/.config/systemd/user/` 下的用户 systemd 服务（`WantedBy=default.target`、
`Restart=always`），均在用户登录后启动。代理绑定 `127.0.0.1`；如需远程网关，使用
自行维护的外部服务。安装过程后台执行，界面显示阶段和失败信息。安装加锁，重复点击
不重复安装；依赖下载失败可重试，配置更新失败恢复原配置。

凭据文件权限为 0600，运行目录为私有目录。启动 Python 不依赖用户 shell、Node、
Paseo.app 或 `.paseo`。运行器从凭据快照加载环境变量，过滤日志中的已知密钥。
在模型的 Agent 中选择本机代理后，测试、保存或生成独立启动文件会注册当前模型路由。
Ark 适配层解析所选模型和凭据，向通用服务传递独立路由快照；服务核心不读取
`arkConnections`。更新一条路由保留其他提供方和模型的路由；安装/升级保留已有路由。
旧版独立配置在首次更新时迁移。已运行服务在路由变化后重启并检查健康；相同配置不重启，
更新失败恢复原文件及运行状态。修改提供方 Key、基础地址或模型后，在相应 Agent 中
再次测试、保存或生成启动文件即可刷新该模型的快照。删除 Paseo 中的提供方
不会删除独立服务的快照，独立网关密钥及上游权限应单独维护。

进程管理自动列出独立 LiteLLM 服务，启停、重启、日志委托给同一 LaunchAgent；
不会再创建第二个进程控制器。代理配置在模型提供方页面管理。

## 脱离 Paseo 使用

在所选模型的 Agent 配置中，可按当前直连、本机或外部代理设置生成 Claude、Codex、
TRAE CLI、OpenCode 的独立 `start.command`。本机模式需先安装通用服务，并自动注册
所选模型；生成配置使用所选模型与 Agent 的设置，不采用提供方默认模型。
文件保存在 `profiles/<providerId>/<modelId>/<agent>/`，不同模型互不覆盖。
这些启动文件及网关永久令牌存在独立目录，
卸载 Paseo.app 或删除 `.paseo` 不影响运行。原生 Agent CLI 必须仍已安装。

Claude 可勾选“同步为 Claude 默认连接”：备份 `~/.claude/settings.json` 后合并连接
环境变量，保留其它设置。无效 JSON 明确拒绝覆盖。仅生成启动文件时不修改默认配置。
之前使用 Paseo 临时令牌的 Claude 会话不会自动迁移；需重新启动 Claude 并使用新配置。
这里保证的是独立服务和 CLI 配置存续，Paseo 任务管理功能仍依赖 Paseo。

新通用安装及 Agent 启动文件入口受 `modelGatewayRouting` 能力门控。旧客户端携带
`install.providerIds` 或 `profile` 的请求继续由会话边界的 Ark 适配处理，保持协议兼容。
新客户端连接旧主机时，已有代理服务的启停、重启、日志和健康操作继续可用。

## 项目权限

严格项目网络模式在启动前授权实际直连/外部代理地址，并继续使用已有 OS 网络隔离。
外部网关的上游访问由网关自身管控，Paseo 无法审计它的二次转发。
严格模式拒绝本机共享代理以避免绕过项目上游网络边界。
移除内置模型代理后，不再提供其逐请求模型授权、临时网关令牌及撤销中的代理连接；
直连运行中的 CLI 已持有上游 Key，应停止 CLI 或在提供方撤销 Key 来终止访问。

## 验证范围

提供方“测试模型”检查所选连接的文本响应与 CLI 可用性。代理“测试”检查独立服务
健康状态；两者均不能替代真实模型、工具、多模态和原生 Agent 完整验收。
独立验证脚本使用隔离目录与模拟上游，覆盖不同上游协议、文本、工具调用和流式响应。
用户登录自启的配置可以隔离验证，实际重启操作系统和卸载正式 App 不在自动测试范围内。

`ark-proxy.ts`、`ark-wire.ts`、`ark-stream.ts` 及模型转发租约逻辑已移除。
通用项目网络代理属于 OS 网络权限执行链路，继续保留。
