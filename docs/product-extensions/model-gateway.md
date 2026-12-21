# 通用模型连接与独立 LiteLLM 代理

> 协议支持的新能力已整合进模型聚合代理：聚合代理对上游提供 Responses /
> Chat Completions / Messages 三种协议，转发目标用 `wireApis` 声明下游原生支持的协议数组
> （历史单值 `wireApi` 兼容读取，均缺失时按 `responses` 归一化）；入站协议在数组内直接透传，
> 不在数组内自动转换为数组首个协议（请求、响应与 SSE 流均转换）。协议转换仍使用按需下载安装的本机
> Python、venv 与 LiteLLM，不内置进 Paseo：模型聚合代理配置页恢复路径检查与确认安装，复用旧版
> LiteLLM 的安装目录与安装计划；需要转换时由聚合代理在同一监听端口内启动 LiteLLM 子进程，不再暴露
> 独立端口。旧版 LiteLLM 后端与二级路由保留用于既有配置兼容。

模型提供方支持任意兼容 Responses、Anthropic Messages 或 Chat Completions API 的
HTTP(S) 服务，不要求方舟域名或 `ep-` 模型前缀。已有 `arkConnections`、Provider ID
和模型 ID 保留以兼容历史配置；导航入口为「Agent 与模型」，页面标题为「Agent」。
API 模型提供方新增内置类型字段 `providerType`，当前内置类型为方舟模型（`ark`），
旧连接缺省按 `ark` 兼容，后续类型可按枚举扩展。该能力的独立管理入口已从 Provider 设置
移除并整合到模型聚合代理的方舟源目标；既有方舟连接仍保留后端兼容，并可通过聚合页
「导入 API 模型提供方」迁移为带 `envKey` 的聚合目标。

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
方舟连接记录公共前缀（默认 `https://ark-cn-beijing.bytedance.net/api`），按 `wire_api`
自动拼接 `/v3` 或 `/compatible/v1`；旧 `/api/v3` 配置保持原语义。其他兼容服务继续
填写自己的 Base URL，Paseo 仅追加标准请求后缀。
外部代理使用单独的 `proxy.base_url`、代理 Key 环境变量 `proxy.api_key`，可配置
IP、IPv6、端口、域名和基础路径；可用 `proxy.models` 将上游模型 ID 映射为代理模型名。
外部代理必须支持选中 Agent 的协议，Paseo 不再承担模型协议转换。

## 本机安装与生命周期

旧版 LiteLLM 协议转换代理不再在“Agent 与模型”顶层单独展示；模型聚合代理二级配置页保留协议转换的 Python、venv、LiteLLM 路径检查与确认安装，但不提供独立端口管理。协议转换由聚合代理按需启动 LiteLLM 子进程并与聚合代理共用同一监听端口。旧版二级路由与后端保留用于旧链接和既有配置兼容。
分区打开时即展示当前生效的 Python、venv、LiteLLM 路径（优先读取 `runtime.json`，旧安装与未安装时按现有 venv 或默认值推导），不再留空等待检查。
点击“检查环境”只读取环境，不下载、创建目录或停止服务。检查结果逐项展示最终绝对路径、
版本、复用／下载／创建／安装／升级和校验错误，也列出 Python 安装工具的下载。
确认当前计划后才开始执行；取消不安装。修改端口或任一路径后必须重新检查并确认，
后台刷新保留手动输入。确认标识绑定端口、路径和计划，有效期为 10 分钟且只能使用一次；
执行前加锁重新检查，环境变化时要求重新确认，不增加未经确认的下载。
没有提供方或模型也能安装，空模型服务仍可启动和通过健康检查。页面管理安装、升级、
启停、重启、日志与健康，登录自启由独立服务负责；模型接入不在这里配置。
操作按钮按服务状态启用：运行中禁用“启动”，停止时禁用“停止”“重启”“测试”，
“日志”在已安装且未忙碌时可用；安装、检查或诊断进行中禁用全部操作按钮。
“已接入模型”显示独立代理快照中的模型数量、代理模型名、上游模型 ID、上游地址和协议，
展开管理后自动刷新。新版读取 `routes.json`，旧版直接读取 `config.yaml` 中的模型列表，
无需重新安装或迁移，也不依赖凭据文件。状态只返回公开模型字段，不包含上游 Key。
未安装、已安装但无模型、配置读取失败分别提示；旧主机未返回详情时保留数量并提示升级。
状态查询只读，不改动快照或重启服务。
当前自动安装支持 macOS 与 Linux。优先检查用户指定的已有路径，再检查当前代理环境、
pyenv 版本目录和本机 Python 3.10–3.15。缺少兼容 Python 时，默认下载到
`~/.pyenv/versions/3.12.12/`；用户可修改为其他安装目录，也可直接指定已有 Python
可执行文件或安装目录。不会修改系统默认 Python、pyenv 全局版本或用户命令软链接。
venv 默认在独立目录的 `venv/`，LiteLLM 默认在其 `lib/pythonX.Y/site-packages/`；
两者均可修改，LiteLLM 也可指定已有 `litellm/` 包目录。`~/` 在目标主机展开。
已有 Python 验证版本与标准库，venv 验证环境归属与解释器一致性，LiteLLM 在最终环境
验证版本、包来源和代理依赖。检查还会探测 venv 的 pip 与基础 Python 的 ensurepip：
缺少 pip 且可引导时计划自动执行 `ensurepip --upgrade`，两者都缺失时阻止静默复用并提示
安装 `python3-venv`。无效路径或依赖缺失显示原因，不默默改用其他目录。
满足要求的环境直接复用。venv 是本地创建，依赖下载和升级均包含在确认计划中。
pip 安装使用非交互参数、超时与重试；可通过 `PASEO_MODEL_GATEWAY_PIP_INDEX_URLS`
（逗号或空白分隔，兼容 `PASEO_MODEL_GATEWAY_PIP_INDEX_URL`）配置多镜像回退，通过
`PASEO_MODEL_GATEWAY_PIP_TIMEOUT`、`PASEO_MODEL_GATEWAY_PIP_RETRIES` 调整超时与重试。
检测到代理 CONNECT 失败时会移除代理环境变量重试一次，再继续尝试下一个镜像；镜像地址中
的凭据不会出现在界面或诊断信息中。
配置、永久网关令牌、提供方凭据快照与运行路径配置 `runtime.json` 仍存放在：

macOS：`~/Library/Application Support/ModelGateways/local/`
Linux：`~/.local/share/ModelGateways/local/`（遵循 `XDG_DATA_HOME`）

macOS 使用 `~/Library/LaunchAgents/` 下的 LaunchAgent（`RunAtLoad`、`KeepAlive`），
Linux 使用 `~/.config/systemd/user/` 下的用户 systemd 服务（`WantedBy=default.target`、
`Restart=always`），均在用户登录后启动。Linux unit 的 `WorkingDirectory` 使用无外层
引号的绝对路径（仅转义 `%`），`ExecStart` 参数继续转义；写入后先执行
`systemd-analyze --user verify`，校验失败不会启用服务。代理绑定 `127.0.0.1`；如需远程
网关，使用自行维护的外部服务。安装过程后台执行，界面显示阶段和失败信息。安装加锁，
重复点击不重复安装；依赖下载失败可重新检查后重试。LiteLLM 升级先在副本安装并验证，
停止服务后切换依赖目录；切换或配置更新失败恢复原依赖、运行路径、配置和服务状态。
失败时保留失败阶段、脱敏后的 stderr、退出码与原因，并区分首次安装、更新恢复和回滚失败；
回滚前保存包含 unit 文本、安装计划和服务诊断摘要的失败快照到独立目录的 `failures/`，
安装日志写入 `install.log` 并轮转，界面提供复制诊断信息。安装与自检受可选
`modelGatewayDiagnostics` 能力门控；新增只读 `diagnose` 操作检查 Python、venv、pip、
pip 源可达性、LiteLLM、自启 unit 与本地端口。

凭据文件权限为 0600，运行目录为私有目录。启动 Python 不依赖用户 shell、Node、
Paseo.app 或 `.paseo`。runner 与登录自启使用 `runtime.json` 中的实际解释器与包路径；
缺少该文件的旧安装继续使用原 `venv/bin/python`。运行器从凭据快照加载环境变量，过滤日志中的已知密钥。
在模型的 Agent 中选择本机代理后，测试、保存或生成独立启动文件会注册当前模型路由。
Ark 适配层解析所选模型和凭据，向通用服务传递独立路由快照；服务核心不读取
`arkConnections`。更新一条路由保留其他提供方和模型的路由；安装/升级保留已有路由。
旧版独立配置在首次更新时迁移。已运行服务在路由变化后重启并检查健康；相同配置不重启，
更新失败恢复原文件及运行状态。修改提供方 Key、基础地址或模型后，在相应 Agent 中
再次测试、保存或生成启动文件即可刷新该模型的快照。删除 Paseo 中的提供方
不会删除独立服务的快照，独立网关密钥及上游权限应单独维护。

进程管理自动列出独立 LiteLLM 服务，启停、重启、日志委托给同一 LaunchAgent；
不会再创建第二个进程控制器。代理配置在模型聚合代理二级配置页的旧版兼容分区管理。

“Agent 与模型”页面展示“模型聚合代理”模块：可选择接入本机聚合代理或远端聚合代理。本机模式展示来源列表与“配置”入口，
远端模式仅展示远端 IP:端口与密钥；Agent 接入卡片也位于该页面，用于配置本机 Codex、Claude Code、TRAE CLI 与 OpenCode，
可指向本机或远端模型聚合代理。聚合代理使用独立 Node 运行器与 `ModelGateways/aggregator/` 目录；按需启动的 LiteLLM
协议转换子进程与共用聚合代理端口 `/model/control` 的统一模型协调服务均在聚合代理内提供，协调服务不再单独保存密钥。
模型聚合代理同样注入进程管理（`model-aggregator-local`），启停、重启、日志委托给同一登录服务；
详见 [内置模型聚合代理](./model-aggregator.md)。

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

路径预检与确认安装受可选 `modelGatewayInstallPaths` 能力门控，旧主机提示升级。
Agent 接入与启动文件入口受 `modelGatewayRouting` 能力门控。旧客户端携带
`install.providerIds` 或 `profile` 的请求仍可解析并由会话边界的 Ark 适配处理；
未携带有效确认标识的安装请求返回检查与确认提示。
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
