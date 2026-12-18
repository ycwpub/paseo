# 内置透明模型聚合代理

Paseo 内置透明模型聚合代理，在提供方页面的“模型代理”旁提供“透明聚合”入口。
代理运行时是与 daemon 分离的零依赖 Node 服务，只做同协议 HTTP 转发
（Responses、Chat Completions、Messages），不做协议转换，也不自动切换模型、
重放任务或重试已开始返回的流；跨协议转换仍由独立 LiteLLM 网关承担。
关闭或卸载 Paseo 后，已安装的代理与 Codex 配置继续可用。

## 配置与路由

服务配置作用于当前所选主机：名称、监听端口、Node 可执行路径、独立运行目录和
登录自启。默认 `127.0.0.1:8791`，端口允许 1024–65535，首期仅监听回环地址。
“转发目标”是代理实际请求的模型服务地址，支持 HTTP/HTTPS 与基础路径，
认证方式支持无认证、Bearer 和自定义请求头，凭据以 `secretRef` 引用私有快照。

路由规则按优先级降序执行，相同优先级按列表顺序执行，第一条匹配即选定目标；
匹配方式支持精确、前缀和简单 `*` / `?` 通配，不执行脚本或任意正则。
未匹配请求返回结构化错误，不隐式发送到其他目标。可选真实模型 ID 映射只修改
请求 JSON 的 `model` 字段，其余字段与请求头原样透传，不生成、删除或替换
session/thread/conversation ID、`prompt_cache_key`、`previous_response_id` 等
缓存与会话身份字段。代理入口前缀为 `/v1`，转发时用目标 Base URL 替换该前缀并
保留资源路径和查询参数；禁止目标指回代理本身导致转发循环。SSE 使用流式转发与
背压，客户端断开时取消上游请求。上游状态码、错误体与 usage 字段保留。

页面提供目标与路由的新增、编辑、启用/禁用、测试路由、测试目标、健康检查、
日志、启停、重启、导入既有代理和写入 Codex provider；窄屏下操作区纵向堆叠。
导入可读取本机或开发机既有 `~/.codex-model-aggregator` 配置并展示预览，
不会仅因打开页面就接管服务或占用端口。写入 Codex 会幂等更新
`~/.codex/config.toml` 的 `[model_providers.aggregator]`，可选设为默认并生成
profile，修改前备份并保留其他 provider、注释与配置。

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
  操作包括 `status/save/install/start/stop/restart/logs/testRoute/testTarget/importExisting/writeCodexProfile/uninstallService`，
  权限为 `daemon.manage`。
- 服务端位于 `packages/server/src/server/model-aggregator/`：纯路由核心 `routing.ts`、
  配置与密钥存储 `store.ts`、独立运行器 `aggregator-runner.mjs`、OS 服务
  `autostart.ts`、Codex 接入 `codex-profile.ts`、旧代理导入 `import-existing.ts`、
  路径与 Node 运行时探测 `paths.ts` / `node-runtime.ts`，以及会话薄接线 `session.ts`。
- App 面板位于 `packages/app/src/provider-settings/internal/model-aggregator-panel.tsx`
  与 `model-aggregator-form.ts`，挂载在现有提供方列表的“模型代理”旁；旧主机无
  `modelAggregator` 能力时不渲染、不发起状态查询。
- 共享 session、websocket、client 与权限表仅作薄接线。
- 严格项目网络模式继续拒绝共享本地代理，避免绕过项目网络边界。

## 验证范围

隔离测试使用模拟上游，覆盖路由优先级、规则开关、未匹配、请求透传、模型映射、
SSE 增量与取消、密钥脱敏、文件权限、自启文件生成、旧配置导入、Codex 写入备份、
配置存储与状态查询；App 侧覆盖表单校验、面板交互和 390px 窄屏布局。
真实 Ferry／方舟联调需避开本机既有独立代理占用的 8791 端口，并使用隔离端口。
