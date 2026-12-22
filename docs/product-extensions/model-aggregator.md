# 内置模型聚合代理

Paseo 内置模型聚合代理，在“Agent 与模型”主页面展示模型聚合代理模块：可选择接入本机模型聚合代理或接入远端模型聚合代理。
本机模式下展示多个聚合来源与“配置”入口，配置表单位于二级页面；远端模式下仅展示远端 IP:端口与密钥。
每个转发目标是一个独立的三级页面（
`/settings/hosts/:serverId/model-aggregator/:targetId`），用于集中配置该下游源的基本信息、
匹配条件、模型列表、每模型额度/并发/推理级别。
Agent 接入已拆分为独立功能，位于“Agent 与模型”页面的 Agent 接入卡片，仍配置本机 Codex、Claude Code、
TRAE CLI 与 OpenCode，可使用本机或远端模型聚合代理，不绑定单个下游。
协议转换已作为模型聚合代理内部能力提供，统一模型协调服务也与聚合代理共用同一监听端口并通过
`/model/control` 路径区分，二者均在聚合代理二级配置页展示，不再作为独立顶层入口或独立监听端口。
代理运行时是与 daemon 分离的零依赖 Node 服务，对上游提供 Responses、Chat Completions、
Messages 三种协议；每个目标通过 `wireApis` 声明下游原生支持的协议数组，入站协议在数组内时
直接透传请求与响应/SSE，不在数组内时自动转换为数组首个协议。协议转换不在 Paseo 或 Node
运行器内实现：聚合代理沿用旧版 LiteLLM 的独立安装目录与安装计划流程，按需检测本机
Python、venv 与 LiteLLM（已有环境直接复用），缺失时由配置页“检查环境 → 确认安装”下载安装；
需要转换时在同一监听端口内托管按需启动的 LiteLLM 子进程完成请求 JSON、响应 JSON 与 SSE 转换。
不自动切换模型、重放任务或重试已开始返回的流。
关闭或卸载 Paseo 后，已安装的代理与 Codex 配置继续可用。

## 配置与路由

服务配置作用于当前所选主机：名称、监听地址、监听端口、Node 可执行路径、独立运行目录和
登录自启。默认 `127.0.0.1:8791`，端口允许 1024–65535；监听地址允许回环地址或其他可被远端访问的地址。
模型聚合代理支持两种接入方式：

- **接入本机（`mode: "local"`，默认）**：本机运行聚合代理并转发到配置的下游源。本机访问密钥保存在私有
  `secrets.json` 的 `aggregator-access-key`，由 Paseo 自动生成，可在配置页点击「复制聚合代理密钥」获取；
  旧统一模型协调服务密钥 `model-coordination` 首次使用时会迁移为该密钥并从协调服务 `secrets.json` 删除。
  本机回环请求继续兼容；来自非回环地址的 `/v1/*` 与 `/v1/models` 请求必须携带正确的
  `Authorization: Bearer <密钥>` 或 `X-Api-Key`，请求转发上游前会剥离该聚合代理密钥。
- **接入远端（`mode: "remote"`）**：填写远端聚合代理的 `IP:端口`（或 http(s) 地址）与远端密钥，远端地址保存在
  `config.remote.url`，远端密钥保存在 `secrets.json` 的 `aggregator-remote-key`。保存后本机模型聚合代理模块
  仅展示远端 IP:端口与密钥；本机不安装或启动本地聚合服务，Agent 接入、模型列表拉取与统一模型协调服务均使用
  远端聚合代理地址与密钥。保存远端配置时界面与服务端均要求远端密钥必填。
  “转发目标”是代理实际请求的模型服务地址，支持 HTTP/HTTPS 与基础路径，
  认证方式支持无认证、Bearer 和自定义请求头，凭据可用 `secretRef` 引用私有快照，
  或用 `envKey` 指定代理进程环境变量名（运行器优先读取环境变量，缺失时回退到快照值；
  安装自启服务时会把当前可解析的环境变量写入受限的服务单元）。若调用方请求自带
  `Authorization` 或 `X-Api-Key`，代理视为上游自带密钥并原样透传，不注入目标凭据；
  Paseo 生成的 Agent 配置会写入当前聚合代理（本机聚合代理密钥或远端聚合代理密钥），请求转发上游前会剥离聚合代理密钥，
  避免泄露给上游；旧配置使用的占位凭据 `aggregator` 仍会被识别并忽略，避免覆盖目标凭据。

每个转发目标声明模型来源类型：

- **Ferry 源（`ferry`）**：Ferry 自带 `ferry-` 模型前缀并提供模型列表接口；默认 Base URL
  `http://127.0.0.1:8790/v1`，代理按协议拼接 `/responses`、`/chat/completions`、`/messages`。
  拉取模型列表时按查询参数 `agent`（`codex` / `claude` / `traecli` / `opencode`，缺省 `codex`）
  传递 `User-Agent`；缺省使用 Ferry 的 codex 模型 ID（如 `ferry-gpt-6-2-astra-ap`），
  不使用 Claude 身份 ID；不称为接入点，接入点只指方舟 Endpoint。目标页「拉取模型列表」按
  上游实时目录同步草稿：上游已不存在的模型自动移除，仍存在的模型保留手动配置，并追加新模型；
  旧版运行器未返回实时标记或上游不可达时不移除已有模型。Ferry 模型列表返回
  `display_name`（无独立模型名字段），拉取后写入该模型的「模型名」，「展示名」留空供用户
  手动覆盖；旧配置中仅填了「展示名」的 Ferry 模型加载时自动迁入「模型名」。
- **方舟源（`ark`）**：方舟不提供模型列表接口，目标页不显示「拉取模型列表」按钮，只支持点击
  「添加模型」手动接入（接入点、模型名、展示名、上下文窗口 token 数可选）；
  Base URL 只填公共前缀（如 `https://ark-cn-beijing.bytedance.net/api`），不包含 `/v3`。
  填写或修改接入点后会按当前草稿的 Base URL、Wire API 与认证自动从方舟 API 获取模型名
  （复用既有方舟端点探测逻辑，发送最小测试请求读取响应的 `model` 字段），也可点击
  「获取模型名」重试或手动修改；探测失败保留输入并显示原因。
  对外模型默认使用可自定义的统一 `ark-` 前缀。
- **自定义三方源（`custom`）**：对接任意兼容 OpenAI / Anthropic 协议的三方网关，自行填写
  Base URL（如 `https://api.example.com/v1`）、认证方式、模型前缀与匹配条件（默认 `custom-`）。
  既可拉取模型列表（默认 `baseUrl + /models`，也可配置 `modelsUrl`），也可手动添加模型。
  与 Ferry 不同，拉取模型列表不附带 `User-Agent: codex`，沿用目标自身认证配置。
- Wire API 后缀按来源类型统一映射：
  - Ferry 与自定义三方源：Responses → `/responses`，Chat Completions → `/chat/completions`，
    Messages → `/messages`；
  - 方舟：Responses → `/v3/responses`，Chat Completions → `/v3/chat/completions`，
    Messages → `/compatible/v1/messages`。
    旧配置中带 `/api/v3` 的方舟 Base URL 会在表单加载时归一化为 `/api`，保存校验会拒绝仍包含
    `/v3` 的方舟 Base URL。
- 每个目标用 `wireApis` 数组配置下游支持的 Wire API 协议（可多选 Responses、Chat Completions、
  Messages）。新建目标和默认配置默认支持三种协议；历史配置缺失 `wireApis` 时依次兼容旧单值
  `wireApi`，两者都缺失时归一化为 `["responses"]`。保存时同时写入 `wireApis` 并镜像首项到
  `wireApi` 以兼容旧客户端与旧运行器。
- 代理优先按入站协议透传请求与响应/SSE；入站协议不在目标 `wireApis` 数组内时，自动将请求、
  响应 JSON 与 SSE 流转换为目标 `wireApis` 首个协议后请求下游，再转换回入站协议。转换需要 JSON
  请求体，非 JSON 请求返回 HTTP 400 `aggregator_conversion_error`。
- 路由测试对多协议目标列出各协议对应的最终 URL；单协议目标只返回一个最终 URL。
  方舟目标的连通性测试优先探测 Responses，未支持时使用数组首个协议。
- 转发目标列表为每个目标提供“启用此源”开关（对应 `target.match.enabled`）；停用后该目标不参与
  模型匹配、默认目标兜底，也不出现在 `/v1/models` 聚合列表，配置本身保留。

匹配条件属于转发目标本身，不再单独维护路由规则：每个目标可配置启用开关、精确/前缀/通配
匹配、匹配值、优先级、可选真实模型 ID 覆盖以及兜底 `quotaTpm`/`quotaMaxConcurrency`。
上游使用聚合代理返回的模型名发起请求：Ferry 模型默认以 `ferry-` 开头，方舟模型默认以
`ark-` 开头。旧配置的独立 `routes` 仍兼容读取，加载表单时会投影为对应目标的匹配条件；
新保存的配置将 `routes` 置空。

模型列表接口 `GET /v1/models` 支持可选查询参数：`wire_api`（合法值 `responses`、
`chat_completions`、`messages`，兼容别名 `wireApi`）仍校验合法值，非法值返回 HTTP 400「协议不支持」；
由于聚合代理可自动转换协议，合法 `wire_api` 不再过滤下游目标，始终返回全部启用下游的模型列表。
`agent`（`codex` / `claude` / `traecli` / `opencode`，缺省 `codex`）用于传递 Ferry 模型列表的
`User-Agent`，非法值返回 `aggregator_invalid_agent`。Paseo 内部调用与各 Agent 模型源 URL 会携带
对应协议的 `wire_api` 与 `agent` 参数（Codex/TRAE CLI 用 `responses`、Claude 用 `messages`、
OpenCode 用 `chat_completions`）；界面上的模型列表拉取保持不带过滤以展示全部模型。

接口会并发拉取 Ferry 与自定义三方源等目标的 `modelsUrl`（默认 `baseUrl + /models`，
支持 OpenAI `data` 与 `models` 两种列表字段；Ferry 源带的请求头按 `agent` 传递，
缺省 `User-Agent: codex`，自定义三方源不带该身份头），并合并各目标静态/手动 `models` 条目
（结构化条目包含 `endpoint`、
`modelName`、`displayName`、`contextWindow`、`tokensPerMinute`、`maxConcurrency`、
`reasoningEfforts`、`priority`），按目标顺序去重后返回
`{ object: "list", data: [...] }`，条目附带 `targetId` / `target_id`、`upstreamId` / `upstream_id`、
`source_type`、`wire_apis`、`tokens_per_minute`、`max_concurrency`；来自上游实时目录的
条目（包括同时仍在上游列表中的手动配置模型）附带 `upstream_listed: true`，仅手动配置或上游
不可达时出现的条目不带该字段，供目标页同步时安全清理过期模型。条目同时向 Codex 目录
输出 `display_name`、`model_name`、`context_window`、`supported_reasoning_levels` 等元数据。
`display_name` 优先取模型「展示名」，为空时回退「模型名」，再回退上游列表返回值；
`model_name` 输出「模型名」。聚合页的聚合模型列表展示全部模型及全部字段（不再截断前 60 个），
按每页 10 条分页展示，支持按模型 ID、展示名、模型名、来源目标或上游 ID 搜索全部条目，
搜索变化回到第一页。目标详情页的模型配置列表（Ferry 模型列表、自定义三方源模型列表与方舟
手动模型）同样每页 10 条分页，支持按模型 ID、模型名、展示名搜索。
每个模型未设置 `priority` 时继承所属下游源（目标匹配条件）的优先级，来源也未配置时默认
100；数值越小在模型列表中越靠前，优先级相同时保持原有顺序
（目标配置顺序、目标内手动模型在前且按配置顺序、随后为上游列表顺序），所有下游源的模型
合并后统一排序。条目响应同时返回 `priority` 数值。
保存配置后展示名、模型名、优先级等模型元数据立即生效：运行器按 `runtime.json` mtime 热加载。
监听地址与端口只在运行器启动时读取，因此保存配置若修改了监听地址/端口且服务正在运行，
会自动停止并重新启动聚合服务以重新绑定；配置页「保存并安装/重启」执行安装流程并重启已运行服务，
避免 `systemctl start` 对已运行单元不生效导致仍监听旧地址。
若端口上仍在运行旧版运行器或读取旧数据目录的快照（例如旧 Paseo home 迁移遗留的进程），
`/healthz` 返回的 `runnerHash` / `runtimePath` 与当前安装不一致，配置页状态检查会告警，
保存配置或 daemon 启动时会自动重写当前运行器、修正服务单元并重启聚合服务。
保存配置还会刷新生成的 Codex 模型目录并触发 Paseo 模型源重新同步；聚合页模型列表在打开页面
或目标配置变化时自动重新拉取 `/v1/models`，无需手动点击「拉取列表」。
方舟源跳过模型列表请求，直接返回手动接入的模型。
目标详情页仅 Ferry 源与自定义三方源显示「拉取模型列表」，拉取结果仅同步属于当前目标的模型：
按上游实时目录移除过期模型、保留仍存在模型的手动配置并追加新模型（旧版运行器无实时标记时只追加）；
方舟源不显示该按钮、只提供手动添加模型，避免把方舟目标误按模型列表处理；方舟模型的
「模型名」通过接入点探测自动获取，不依赖方舟模型列表接口。前缀提示优先显示
当前目标配置的模型前缀，未配置时回退来源默认前缀。
模型对外 ID 为 `modelMapping.prefix + 重命名后的模型名`，转发请求时按同一映射去掉前缀并
反解回真实上游模型名（例如 `ark-ep-xxx` → `ep-xxx`）。
保存配置和表单校验会拒绝重复的非空前缀，以及多个目标映射到同一个对外模型名；
运行时 `/v1/models` 发现动态模型重名时仍只返回首个目标的条目，并在响应的 `conflicts`
字段列出重名模型与来源目标，同时写入告警日志，提示为下游配置不同前缀。

转发目标列表提供「新增 Ferry 源」「新增方舟源」「新增自定义三方源」三个入口，目标三级页面
可在 Ferry 源、方舟源与自定义三方源之间切换来源类型并按来源显示对应提示。
页面提供目标与匹配条件的新增、编辑、启用/禁用、测试路由、测试目标、健康检查、日志、
启停、重启、刷新模型列表、导入既有代理、导入 API 模型提供方、写入/替换多 Agent 配置；
窄屏下操作区纵向堆叠。导入可读取本机或开发机既有 `~/.codex-model-aggregator` 配置并展示预览，
不会仅因打开页面就接管服务或占用端口。原“API 模型提供方”的独立管理入口已从 Provider
设置页面移除，其方舟连接能力整合到聚合代理的方舟源目标中；旧配置仍可通过「导入 API
模型提供方」迁移为方舟源目标（环境变量引用保留，不复制明文密钥）。

路由规则按优先级降序执行，相同优先级按列表顺序执行，第一条匹配即选定目标；
匹配方式支持精确、前缀和简单 `*` / `?` 通配，不执行脚本或任意正则。
未匹配请求返回结构化错误，不隐式发送到其他目标。可选真实模型 ID 映射只修改
请求 JSON 的 `model` 字段，其余字段与请求头原样透传，不生成、删除或替换
session/thread/conversation ID、`prompt_cache_key`、`previous_response_id` 等
缓存与会话身份字段。代理入口前缀为 `/v1`，转发时按来源类型拼接目标协议后缀并
保留查询参数；禁止目标指回代理本身导致转发循环。SSE 使用流式转发与
背压，客户端断开时取消上游请求并释放并发锁与额度预留；上游响应（含等待响应头）
超过 `AGGREGATOR_UPSTREAM_IDLE_TIMEOUT_MS`（默认 120000ms，0 关闭）无数据时销毁上游请求，
同样释放并发锁与额度，收到响应头或数据时重新计时。上游状态码、错误体与 usage 字段保留。

Agent 接入已从聚合代理配置页拆分为独立功能，位于“Agent 与模型”页面（不绑定单个转发目标，所有条目统一指向当前选择的
本机或远端聚合代理入口并使用全部下游模型），支持 Codex、Claude Code、TRAE CLI 与 OpenCode：选择 Agent 与接入方式
（独立配置推荐 / 替换原配置自动备份），可直接点选已拉取的聚合模型或手动输入模型 ID，
高级选项可指定配置文件路径。独立配置生成 profile 目录与 `start.command` 启动脚本；
替换前生成带时间戳备份并保留其他 provider/字段。Codex 配置同时生成
`aggregator.models.json` 模型目录并写入 `model_catalog_json`，daemon 定时刷新该目录以
同步聚合代理模型列表（携带 `agent=codex&wire_api=responses`）；Paseo 各 Agent 的
`modelSources` 可一键指向聚合代理 `/v1/models`（按 Agent 携带 `wire_api` 与 `agent` 查询参数）
并定期缓存。OpenAI 格式模型源默认以条目返回的模型名（`display_name`，依次回退 `name`、
`model_name` 与模型 ID）作为显示名；同一模型 ID 同时存在旧配置 `models` 标签时也以模型源名称为默认值，
Paseo 模型管理的重命名通过 `modelLabels` 在默认名称之上二次覆盖，不改写模型 ID 与上游元数据。
Provider 已配置 `models`（替换运行时发现）时，模型列表按模型源返回的优先级顺序排列：
模型源中的模型排在前面（相同模型沿用配置元数据并使用模型源名称），未出现在模型源中的
配置模型保持配置顺序排在其后；模型源中未配置的新模型仍会出现在模型列表。模型源带
`priority` 字段时按数值升序排列，同优先级保持来源顺序。模型前缀只在聚合代理的每个下游目标上配置，用于避免多个下游的
模型名冲突，不在 Paseo 模型源接入处再设置统一前缀。
Paseo 的通用 OpenAI 模型源会读取聚合代理 `/v1/models` 的 `display_name`、`priority`、`context_window`、
`supported_reasoning_levels` 与 `default_reasoning_level`。当 Codex provider 配置了
`models` / `additionalModels` 时，Paseo 会把配置模型与模型源模型（含 `modelAliases`
指向的有效 ID）生成独立的 `model_catalog_json` 缓存文件，并在启动 Codex app-server 时用
`-c model_catalog_json=...` 传入，使 `ledger-` 等聚合模型拥有完整元数据，不再触发 Codex
缺失模型元数据的回退告警。已在命令参数中显式指定 `model_catalog_json` 的 provider、
Aiden Codex 与方舟受管 provider 保持原有目录来源。

## 每模型额度与任务并发度

Ferry 源与方舟源都可在目标三级页面中为每个模型单独设置：

- 每分钟 token 数（TPM，可选）；
- 任务并发度（可选）；
- 动态并发度（可选，每个模型独立开关、更新间隔、统计窗口、分位与档位配置）；
- 推理级别（可选，逗号分隔的受支持级别列表，会输出到 `/v1/models` 的
  `supported_reasoning_levels`）；
- 模型列表优先级（可选，留空跟随来源优先级，来源未配置时默认 100，可取
  −100000–100000，数值越小越靠前）。

配置以结构化 `target.models` 保存，同时派生兼容的 `target.modelQuotas` 与
`target.modelConcurrency` 映射供运行器使用。目标匹配条件可配置 `quotaTpm` /
`quotaMaxConcurrency` 作为未配置单模型限制时的兜底。令牌桶与并发锁 key 均由目标、
目标 Base URL 与上游模型自动派生，同一上游模型的多个对外别名、前缀或重命名自动共用，
不同目标或不同上游模型各自独立。旧配置中的 `quota.groups` 与路由 `quotaGroupId` 仍可由
运行器兼容读取；新保存的配置不再写入独立额度组。

令牌桶只在匹配到已配置的模型 TPM（目标 `modelQuotas`、兜底 `quotaTpm` 或注入的模型限流
规则）时生效；未配置模型 TPM 时，即使开启额度令牌桶也不会限流。

实际窗口限额按安全系数折算（默认 0.85）。请求进入代理后先按“输入估算 + 输出预留”
预扣令牌，预留输出的上限由 `outputReserveTokens` 配置（默认 4096，请求内
`max_output_tokens` / `max_completion_tokens` / `max_tokens` 更小时取小值）；令牌不足
时在该模型桶内按到达顺序排队，但能放下的后续请求可先通过。等待超过 `maxWaitMs` 时
返回协议兼容的 429（Responses/Chat 为 OpenAI error 体，Messages 为 Anthropic error
体，带 `retry-after`），交给现有 Ark 过载自动续跑兜底。上游非 2xx 或请求中断会释放
预留；2xx 结束后按响应 usage 实际结算（Responses、Chat、Messages 流式与 JSON 均可
识别，多退少补），缺少 usage 时按预留值结算。账本仅保存在内存，重启后清零，不跨进程
持久化。

额度与并发度可结合为动态并发度（模型级 `target.models[].dynamicConcurrency`，每个模型独立
配置）：按分钟统计已结算 token 使用率，按 `updateIntervalMs`（默认 1 小时）周期使用上一统计
窗口（`windowMs`，默认 1 小时）内非空分钟样本的 `percentile` 分位（默认 P90）重新计算该模型的
并发档位；档位由 `usageRatePercent`（0–100，严格递增）与 `concurrency`（随使用率升高不增）组成，
默认 10% 以内 5 个并发令牌、20% 以内 3 个、30% 以内 2 个、其余 1 个。低使用率档位放行更多并发
以提升模型利用率，高使用率档位收紧并发以保护 TPM 配额。周期之间若当前 token 使用率突增到
更高档位，立即把并发令牌调小（只降不升，升级等待下一次周期更新）；当前使用率同时参考未过期
账本占用与最近 60 秒结算用量。静态任务并发度作为动态档位上限（取两者较小值）；动态启用且模型
配置了 TPM 时即使未配置静态并发度也会生成并发授权。动态并发度同时作用于客户端持有的
`turn:model:<模型>` 授权和聚合代理请求级并发锁：`LockManager` 会按最新动态上限钳制客户端携带的
陈旧 `limit` 并重新评估排队中的等待者，使已排队任务在并发令牌调小后不会继续放行。启用动态
并发度前需先启用任务并发度。旧配置中的全局 `quota.dynamicConcurrency` 仅兼容解析并忽略，不再
生效，保存配置时也不再写入。

开启并发度控制后，请求进入代理并取得 TPM 令牌后申请模型并发锁，等待超过统一协调服务
配置的 `lockWaitMs`（默认 24 小时，0 表示一直等待）返回协议兼容 429；响应完成、
上游失败、上游空闲超时或客户端断开时释放锁。并发锁通过统一协调服务跨主机共享，聚合进程内本地使用
`LockManager`，指向远端协调服务时使用 `/model/control/locks/acquire|renew|release`。
Paseo 智能体任务在调用模型前申请任务并发锁令牌：单次最多等待 60 秒；令牌有效期 70 秒，
持有期间每 20 秒续期一次，模型最终回答完成后立即释放。多模型场景（含任务级多候选）中，
单次获取 60 秒超时后立即切换下一候选并重新获取该候选的并发锁；所有候选都失败后每隔 60 秒
重试一轮，单个候选超过配置的 `lockWaitMs` 最大等待时间（0 表示一直等待）后在下一轮跳过，
所有候选都被跳过或不可用时返回错误并停止重试，不设固定轮数上限。单模型任务同样按 60 秒
尝试、每 60 秒重试，直到超过 `lockWaitMs` 后报错。命中上游限流后重新申请并发令牌时会使用
动态调小后的新上限，因此多轮重试会按新并发度等待而不是持续并发冲击模型。定时任务运行与
分叉任务 Agent 必须携带显式 `lark.modelRouting` 标签；若缺失，普通会话的模型场景推断会跳过
带 `forkSource*` 或 `paseo.schedule-*` 标签的 Agent，不再按主模型猜测其它多模型场景，避免其
锁超时后切到未配置并发限制的备用模型而与其它任务并发执行。

聚合代理运行器优先透传：聚合代理对上游提供 Responses、Chat Completions 与 Messages
三种协议，每个转发目标通过 `wireApis` 数组声明下游原生支持的协议（`responses`、
`chat_completions`、`messages`；历史单值 `wireApi` 兼容读取，均缺失时按 `responses` 归一化）。
入站协议在目标数组中时，运行器按上述 Ferry / 方舟协议后缀映射改写请求路径后原样透传请求 JSON、
响应 JSON 与 SSE；入站协议不在数组中时，自动转换为数组首个协议，转换请求 JSON 并按目标协议
路径请求下游，再将响应 JSON 或 SSE 流转换回入站协议。

统一模型协调服务已整合进聚合代理运行器，其配置也位于模型聚合代理二级页面，统一提供模型
TPM 令牌桶与任务并发锁。协调服务与聚合代理共用同一监听端口，不再设置独立协调端口，
通过 `/model/control` 路径区分并提供 Bearer 鉴权的
`/model/control/quota/acquire|settle|release|health` 与
`/model/control/locks/acquire|renew|release|health`，健康检查 `/model/control/health` 无需鉴权；
旧 `/__paseo/*` 路径保留为同端口兼容别名。旧配置中的 host/port 与 `coordination.listenHost` /
`coordination.listenPort` 仅兼容读取或忽略，不再监听独立端口。
协调服务不再单独生成、保存或展示密钥，也不再提供“复制本机密钥”、协调服务地址或其他主机密钥输入：
本机模式直接使用模型聚合代理密钥，远端模式直接使用远端模型聚合代理地址与密钥，跟随模型聚合代理的接入方式。
旧协调服务 `secrets.json` 中的 `model-coordination` 密钥会在迁移时转入聚合代理 `secrets.json` 的
`aggregator-access-key` 并删除；旧配置中的 `coordinatorUrl` / `remoteHosts` / `remoteSecrets` 及协调面板旧密钥
字段仅兼容读取或忽略，保存时清空 `remoteHosts`。
旧配置的 `quota.coordinatorServeHost` / `coordinatorServePort` / `coordinatorSecret`
及 `quota.coordinatorUrl` 仍兼容读取。修改聚合代理监听地址/端口需要重启聚合服务。

## 独立运行与生命周期

运行目录与 LiteLLM 的 `local/` 分离：

macOS：`~/Library/Application Support/ModelGateways/aggregator/`
Linux：`~/.local/share/ModelGateways/aggregator/`（遵循 `XDG_DATA_HOME`）

以上 `~` 及服务单元、Agent 接入配置（如 `~/.codex/config.toml`）均指真实 OS 用户目录，
不是 Paseo home（默认 `~/.paseo`）。自定义 `PASEO_HOME`（非默认目录）仍以该目录隔离数据；
默认 Paseo home 启动时会把旧 `~/.paseo` 下的聚合、协调、网关数据复制迁移到真实用户目录，
真实用户目录已有数据优先且不覆盖，旧目录保留为备份。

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

模型聚合代理已注入 Paseo 的进程管理：存在聚合配置时「进程管理」会列出 `model-aggregator-local`，
展示运行状态、PID、端口与健康检查；启动、停止、重启、日志委托给同一个聚合登录服务，
不会创建第二个进程控制器；配置编辑仍在模型聚合代理页面进行。独立 LiteLLM 兼容代理继续作为
单独进程条目列出。

## 架构接入

- 协议与校验位于 `packages/protocol/src/model-aggregator.ts`，
  Wire API 后缀映射与方舟 Base URL 归一化位于
  `packages/protocol/src/model-aggregator-endpoint.ts`。新增受
  `modelAggregator` 能力门控的 `model_aggregator.manage.request/response`，
  操作包括 `status/save/install/start/stop/restart/logs/testRoute/testTarget/importExisting/writeCodexProfile/writeAgentProfile/listModels/importApiProviders/uninstallService/inspectConversionRuntime/installConversionRuntime`，
  权限为 `daemon.manage`。`writeCodexProfile` 仅保留兼容旧客户端，新界面统一使用
  `writeAgentProfile`。
- 服务端位于 `packages/server/src/server/model-aggregator/`：纯路由核心 `routing.ts`、
  配置与密钥存储 `store.ts`、协议转换运行环境检测/安装 `conversion-runtime.ts`（复用
  `model-gateway/installation-plan.ts` 与 `installer.ts`）、独立运行器 `aggregator-runner.mjs`、OS 服务
  `autostart.ts`、Codex 配置写入 `codex-profile.ts`、多 Agent 配置生成 `agent-profile.ts`、
  API 模型提供方导入 `import-api-providers.ts`、旧代理导入 `import-existing.ts`、
  进程管理投影 `process.ts`、路径与 Node 运行时探测 `paths.ts` / `node-runtime.ts`，
  以及会话薄接线 `session.ts`。
- App 主页面概览位于 `model-aggregator-overview.tsx`，通过 `model-aggregator-mode-card.tsx` 切换本机/远端模式；
  二级配置页位于 `model-aggregator-panel.tsx` 与 `model-aggregator-form.ts`（本机模式展示聚合代理密钥复制，
  并内嵌 `model-coordination-panel.tsx` 与协议转换运行环境面板 `model-conversion-runtime-panel.tsx`：展示并校验
  Python/venv/LiteLLM 路径、检查环境与确认安装，不提供旧版 LiteLLM 独立端口管理；远端模式仅展示远端 IP:端口与密钥），
  每个转发目标的三级配置页位于
  `model-aggregator-target-page.tsx`（路由
  `packages/app/src/app/settings/hosts/[serverId]/model-aggregator/[targetId].tsx`），
  Agent 接入卡片位于 `model-aggregator-agent-card.tsx`，以 `ModelAggregatorAgentSection` 挂载在“Agent 与模型”
  页面的 `ark-provider-list.tsx` 中；
  旧主机无 `modelAggregator` 能力时不渲染、不发起状态查询。
- 共享 session、websocket、client 与权限表仅作薄接线。
- 严格项目网络模式继续拒绝共享本地代理，避免绕过项目网络边界。

## 验证范围

隔离测试使用模拟上游，覆盖路由优先级、目标匹配条件、规则开关、未匹配、请求透传、模型映射、
Ferry/方舟/自定义三方源协议后缀映射、方舟无 `/v3` Base URL 校验、自定义三方源模型列表与手动模型、手动模型元数据与每模型额度/并发/推理级别、
SSE 增量与取消、按需 LiteLLM 子进程桥接（同一聚合端口、配置映射、认证替换、缺运行环境 503 提示）、
Python/venv/LiteLLM 已有环境复用与缺失安装计划及确认校验、密钥脱敏、文件权限、自启文件生成、旧配置导入、Codex 写入备份、
配置存储与状态查询；额度令牌桶覆盖排队放行、取消等待、60 秒窗口超时 429 与自动
续跑特征匹配、三种协议 usage 结算、上游 429 释放、未配置模型 TPM 时开启开关不限流
以及跨实例共享协调端鉴权与共享账本；模型任务并发度覆盖目标+模型隔离、别名共享、
路由兜底、远端协调锁及未配置并发度时开启开关不生效；动态并发度覆盖默认档位与静态上限
钳制、使用率突增立即降档、按分钟样本 P90 周期重算、客户端陈旧 limit 的等待者钳制，以及
单模型/多模型按最大等待时间持续重试；进程管理投影覆盖
`model-aggregator-local` 快照与启停/日志委托；App 侧覆盖表单校验、二级面板内嵌
协调服务与协议转换运行环境检查/确认安装、聚合模型全量字段展示、复制聚合代理密钥、远端模式仅展示远端
IP:端口与密钥及远端密钥必填校验、三级目标页交互、Ferry 模型拉取与过期模型同步清理、方舟目标隐藏拉取按钮、
“Agent 与模型”页面 Agent 接入（本机/远端聚合代理）和 390px 窄屏布局。
真实 Ferry／方舟联调需避开本机既有独立代理占用的 8791 端口，并使用隔离端口。
