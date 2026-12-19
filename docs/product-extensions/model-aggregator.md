# 内置透明模型聚合代理

Paseo 内置透明模型聚合代理，在“Agent 与模型”主页面展示多个聚合来源与“配置”入口，
配置表单位于二级页面。
代理运行时是与 daemon 分离的零依赖 Node 服务，只做同协议 HTTP 转发
（Responses、Chat Completions、Messages），不做协议转换，也不自动切换模型、
重放任务或重试已开始返回的流；跨协议转换仍由独立 LiteLLM 网关承担。
关闭或卸载 Paseo 后，已安装的代理与 Codex 配置继续可用。

## 配置与路由

服务配置作用于当前所选主机：名称、监听端口、Node 可执行路径、独立运行目录和
登录自启。默认 `127.0.0.1:8791`，端口允许 1024–65535，首期仅监听回环地址。
“转发目标”是代理实际请求的模型服务地址，支持 HTTP/HTTPS 与基础路径，
认证方式支持无认证、Bearer 和自定义请求头，凭据可用 `secretRef` 引用私有快照，
或用 `envKey` 指定代理进程环境变量名（运行器优先读取环境变量，缺失时回退到快照值；
安装自启服务时会把当前可解析的环境变量写入受限的服务单元）。若调用方请求自带
`Authorization` 或 `X-Api-Key`，代理视为上游自带密钥并原样透传，不注入目标凭据；
Paseo 生成的 Agent 配置使用的占位凭据 `aggregator` 会被识别并忽略，避免覆盖目标凭据。

模型列表接口 `GET /v1/models` 会并发拉取各目标的 `modelsUrl`（默认 `baseUrl + /models`，
支持 OpenAI `data` 与 `models` 两种列表字段），并合并各目标静态 `models`，按目标顺序去重后返回
`{ object: "list", data: [...] }`，条目附带 `target_id` 与 `upstream_id`。模型默认沿用
下游原始 ID；需要区分多个下游的同名模型时为每个下游目标分别配置 `modelMapping.prefix`，
对外模型 ID 为 `前缀 + 重命名后的模型名`，转发请求时按同一映射去掉前缀并反解回真实上游模型名。
保存配置和表单校验会拒绝重复的非空前缀，以及多个目标映射到同一个对外模型名；
运行时 `/v1/models` 发现动态模型重名时仍只返回首个目标的条目，并在响应的 `conflicts`
字段列出重名模型与来源目标，同时写入告警日志，提示为下游配置不同前缀。

页面提供目标与路由的新增、编辑、启用/禁用、测试路由、测试目标、健康检查、日志、
启停、重启、刷新模型列表、导入既有代理、导入 API 模型提供方、写入/替换多 Agent 配置；
窄屏下操作区纵向堆叠。导入可读取本机或开发机既有 `~/.codex-model-aggregator` 配置并展示预览，
不会仅因打开页面就接管服务或占用端口。

路由规则按优先级降序执行，相同优先级按列表顺序执行，第一条匹配即选定目标；
匹配方式支持精确、前缀和简单 `*` / `?` 通配，不执行脚本或任意正则。
未匹配请求返回结构化错误，不隐式发送到其他目标。可选真实模型 ID 映射只修改
请求 JSON 的 `model` 字段，其余字段与请求头原样透传，不生成、删除或替换
session/thread/conversation ID、`prompt_cache_key`、`previous_response_id` 等
缓存与会话身份字段。代理入口前缀为 `/v1`，转发时用目标 Base URL 替换该前缀并
保留资源路径和查询参数；禁止目标指回代理本身导致转发循环。SSE 使用流式转发与
背压，客户端断开时取消上游请求。上游状态码、错误体与 usage 字段保留。

Agent 接入统一支持 Codex、Claude、TRAE CLI 与 OpenCode，可生成独立配置目录与
`start.command` 启动脚本，或替换默认/指定路径的原配置文件；替换前生成带时间戳备份，
保留其他 provider/字段。Codex 的 `~/.codex/config.toml` 写入与设为默认由 Agent 接入的
Codex 选项完成，不再单独提供重复的 Codex 接入卡片；该配置同时生成
`aggregator.models.json` 模型目录并写入 `model_catalog_json`，daemon 定时刷新该目录以
同步聚合代理模型列表；Paseo 各 Agent 的
`modelSources` 可一键指向聚合代理 `/v1/models` 并定期缓存。模型前缀只在聚合代理的每个
下游目标上配置，用于避免多个下游的模型名冲突，不在 Paseo 模型源接入处再设置统一前缀。
现有 API 模型提供方可一键导入为聚合代理目标与精确路由，凭据保留为
`envKey` 环境变量引用，不复制明文密钥，且不改变原有 API 提供方。

## 额度令牌桶（TPM）

聚合代理可选启用模型粒度额度：在目标上配置 `modelQuotas`（键为上游模型 ID，值为
每分钟 token 数 TPM），界面上直接在「转发目标」中按行填写 `上游模型=TPM`，不再维护
独立的额度组配置。路由可配置可选 `quotaTpm` 作为未配置模型额度时的兜底。令牌桶 key
由目标、目标 Base URL 与上游模型自动派生，同一上游模型的多个对外别名、前缀或重命名
自动共用一个桶，不同目标或不同上游模型各自独立。旧配置中的 `quota.groups` 与路由
`quotaGroupId` 仍可由运行器兼容读取，页面加载时会按精确路由迁移为模型额度，通配路由
迁移为兜底 TPM；新保存的配置不再写入独立额度组。

实际窗口限额按安全系数折算（默认 0.85）。请求进入代理后先按“输入估算 + 输出预留”
预扣令牌，预留输出的上限由 `outputReserveTokens` 配置（默认 4096，请求内
`max_output_tokens` / `max_completion_tokens` / `max_tokens` 更小时取小值）；令牌不足
时在该模型桶内按到达顺序排队，但能放下的后续请求可先通过。等待超过 `maxWaitMs` 时
返回协议兼容的 429（Responses/Chat 为 OpenAI error 体，Messages 为 Anthropic error
体，带 `retry-after`），交给现有 Ark 过载自动续跑兜底。上游非 2xx 或请求中断会释放
预留；2xx 结束后按响应 usage 实际结算（Responses、Chat、Messages 流式与 JSON 均可
识别，多退少补），缺少 usage 时按预留值结算。账本仅保存在内存，重启后清零，不跨进程
持久化。

共享额度协调端是运行器内的可选独立监听端口（`coordinatorServeHost` /
`coordinatorServePort`，需配置共享密钥引用），调用方配置 `coordinatorUrl` 与同一
共享密钥，通过 Bearer 访问 `/__paseo/quota/acquire|settle|release|health`。双方共用
同一账本，调用方远端不可达时默认退回本机账本（可用 `coordinatorFallbackLocal`
关闭）。调用地址与监听端口互斥；修改监听地址/端口需要重启聚合服务。共享密钥只写入
0600 私有快照，状态仅返回 `quotaSecretConfigured`。

## 独立运行与生命周期

运行目录与 LiteLLM 的 `local/` 分离：

macOS：`~/Library/Application Support/ModelGateways/aggregator/`
Linux：`~/.local/share/ModelGateways/aggregator/`（遵循 `XDG_DATA_HOME`）

目录权限 0700，配置、运行信息和凭据快照（`secrets.json`）位于该目录，
密钥文件权限 0600。状态与 RPC 只返回 `secretConfigured` 与引用名，不回传明文密钥；
空白密钥不会覆盖已有快照。运行时为内嵌的 `aggregator-runner.mjs`，由
`scripts/generate-aggregator-runner-source.mjs` 生成 `runner-source.ts`，
修改运行器后必须重新生成。

macOS 使用 `~/Library/LaunchAgents/local.paseo.model-aggregator.plist`
（`RunAtLoad`、`KeepAlive`），Linux 使用
`~/.config/systemd/user/local.paseo.model-aggregator.service`，均在用户登录后启动。
Linux 未开启 linger 时提示登录前不保证启动；其他平台明确提示暂不支持安装。
保存采用校验后原子写入，运行器加载完整快照，新请求使用新快照、既有流继续使用原快照，
路由变更无需重启 daemon。修改端口需要重启聚合服务，并明确提示会中断在途请求；
切换失败恢复原配置及原服务状态，不终止占用端口的其他进程。
删除 Paseo 配置不会隐式删除独立代理或凭据，卸载服务是单独明确操作。

## 架构接入

- 协议与校验位于 `packages/protocol/src/model-aggregator.ts`，新增受
  `modelAggregator` 能力门控的 `model_aggregator.manage.request/response`，
  操作包括 `status/save/install/start/stop/restart/logs/testRoute/testTarget/importExisting/writeCodexProfile/writeAgentProfile/listModels/importApiProviders/uninstallService`，
  权限为 `daemon.manage`。`writeCodexProfile` 仅保留兼容旧客户端，新界面统一使用
  `writeAgentProfile`。
- 服务端位于 `packages/server/src/server/model-aggregator/`：纯路由核心 `routing.ts`、
  配置与密钥存储 `store.ts`、独立运行器 `aggregator-runner.mjs`、OS 服务
  `autostart.ts`、Codex 配置写入 `codex-profile.ts`、多 Agent 配置生成 `agent-profile.ts`、
  API 模型提供方导入 `import-api-providers.ts`、旧代理导入 `import-existing.ts`、
  路径与 Node 运行时探测 `paths.ts` / `node-runtime.ts`，以及会话薄接线 `session.ts`。
- App 主页面概览位于 `model-aggregator-overview.tsx`，二级配置页位于
  `model-aggregator-panel.tsx` 与 `model-aggregator-form.ts`，挂载在现有“Agent 与模型”
  列表；旧主机无 `modelAggregator` 能力时不渲染、不发起状态查询。
- 共享 session、websocket、client 与权限表仅作薄接线。
- 严格项目网络模式继续拒绝共享本地代理，避免绕过项目网络边界。

## 验证范围

隔离测试使用模拟上游，覆盖路由优先级、规则开关、未匹配、请求透传、模型映射、
SSE 增量与取消、密钥脱敏、文件权限、自启文件生成、旧配置导入、Codex 写入备份、
配置存储与状态查询；额度令牌桶覆盖排队放行、取消等待、60 秒窗口超时 429 与自动
续跑特征匹配、三种协议 usage 结算、上游 429 释放以及跨实例共享协调端鉴权与共享
账本；App 侧覆盖表单校验、面板交互和 390px 窄屏布局。
真实 Ferry／方舟联调需避开本机既有独立代理占用的 8791 端口，并使用隔离端口。
