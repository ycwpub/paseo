# Project 调用权限

Project 调用权限控制 Project 内 Agent、Workflow 和插件可以调用的下游 RPC、MCP Tool
及 HTTP 目标。权限判断必须发生在 daemon 或操作系统执行边界；提示词不构成权限边界。

## 策略

Host 安全页提供全局外部代理和全局工具调用审核，Project 安全页提供对应的 Project 层。
关闭的层不参与判定，因此不会拦截。

每条规则的动作是 `allow` 或 `deny`。每一层的判断顺序固定为：

1. 任意匹配的 `deny` 规则拒绝调用。
2. 否则，任意匹配的 `allow` 规则允许调用。
3. 存在白名单但没有命中时拒绝。
4. 没有白名单时只应用黑名单，不额外限制。

全局层和 Project 层分别判断。任意层黑名单命中即拒绝；每个配置了白名单的层都必须命中
一条白名单。

RPC 目标使用稳定命名：

- `paseo-rpc:<request-type>`
- `mcp:<server>/<tool>`
- `plugin-rpc:<plugin-id>/<method>`
- `workflow:<workflow-id>/<operation>`

HTTP 规则分别匹配协议、主机、端口、方法和路径。主机匹配同时校验 DNS 解析后的地址；
每次重定向重新授权，不能沿用上一个 URL 的结果。私网、环回、链路本地和云元数据地址
不因域名白名单自动获得访问权限。

## 强制执行层

Debian 或 VE Linux 服务器在 Host“安全”页提供全局 `externalProxy.enabled` 开关，默认关闭。关闭时 Project 子进程
直接访问网络，不注入代理或 namespace 隔离环境，HTTP 白名单和黑名单不执行；RPC/MCP
仍可使用 Project 规则授权。开启时，所有 Project 的 Agent、Workflow 和插件子进程都必须
经过 Project 出站代理，无论该 Project 是否配置了规则。Paseo 更新、飞书连接等不带
Project 身份的后台流量不经过该代理。

服务器从 `/etc/os-release` 判断 `ID=debian` 或 `ID=velinux`，并通过
`server_info.features.projectExternalProxy` 向远端客户端发布能力。其他服务器强制
关闭且拒绝开启配置；不能根据客户端系统推断。全局开关开启但 helper 不可用时，任务启动
必须 fail-closed。

权限状态分为：

- `managed`：daemon 内 RPC/MCP、插件/Workflow 托管 HTTP 已强制执行。
- `strict`：除托管出口外，Project 子进程的直接 Socket 也被操作系统限制，只能经过
  Project 出站网关。

## 工具调用 Hook 审核

`daemon.toolAudit` 和 `project.permissions.toolAudit` 为 Codex、Claude 和 Trae CLI 提供
全局与 Project 两层工具调用前边界。工具规则可按 Provider 和工具名匹配，支持精确、前缀、
glob 和正则表达式。任意黑名单命中即拒绝；每个非空白名单层都必须命中。两层静态规则
都通过后依次执行全局 Hook、Project Hook。关闭的层不拦截。

静态规则允许后，可执行对应层指定的 Hook 命令。Paseo 向 stdin 写入版本化 JSON，
包含 Provider、Project、Workspace、Agent、cwd、调用 ID、工具名和工具输入。Hook 必须
向 stdout 返回：

```json
{ "allow": true }
```

或：

```json
{ "allow": false, "reason": "拒绝原因" }
```

Hook 超时、启动失败、非零退出、输出过大或 JSON 非法均 fail-closed。Hook 输入限制为
256 KiB，输出限制为 64 KiB，超时范围为 100～30000 毫秒。Hook 默认只继承 PATH、
HOME、临时目录、Shell 和 Locale 等基础环境；daemon 的 Token、Cookie 和 Provider
凭据不会传入。额外变量必须在 Hook 配置的 `env` 中显式声明。

Claude 通过 Agent SDK `PreToolUse` 回调执行审核；Codex app-server 与 Trae ACP 通过原生
`PreToolUse` command hook 调回 Paseo。禁止用工具开始/完成时间线事件替代前置边界，因为
收到这些事件时工具可能已经执行。Project 配置在每次调用时重新读取，修改黑白名单或 Hook
后不依赖重启已有 Agent。

- `unavailable`：用户要求严格模式，但当前平台没有可用的操作系统强制能力。此状态
  必须阻止相关 Project 启动新的执行任务，不能降级为仅注入代理环境变量。

Debian/VE Linux 外部代理使用独立 network namespace。`HTTP_PROXY`、`HTTPS_PROXY` 和 Provider
工具白名单只能作为兼容配置，不能把执行状态提升为 `strict`。Project 配置中的历史
`enforcement` 字段继续兼容读取，但是否包装子进程由服务器全局外部代理开关决定。

Linux 桌面包包含一个最小权限的 setuid launcher。它创建仅启用 loopback 的匿名 network
namespace，并在该 namespace 内创建只监听本次代理端口的 socket；宿主 namespace 中受
保护的 relay 仅把这个 socket 转发到宿主 loopback 上同一 Paseo 代理端口。隔离环境没有
veth、默认路由或其他网络接口，因此 Project 进程不能绕过 relay 访问宿主其他端口或公网，
也不依赖 iproute2、iptables 或 nftables。随后 helper 清空附加组、降回调用用户、设置
`no_new_privs`，再执行 Provider、Workflow 或 Plugin 进程树。代理凭据通过环境传入
helper，转换为标准 HTTP 代理 URL 后删除原始变量；relay 不接收动态目标并清除原始凭据。
只有 helper、受控代理、所有 Project 进程入口和允许/拒绝/DNS rebinding/逃逸测试同时在
Debian 12 验收通过时，helper 才报告 `project_proxy` 和 `strict_ready=true`。

Project 安全页只有在远端服务器发布 Debian/VE Linux 外部代理能力且全局开关已开启时，才允许启用
Project 外部代理和编辑 HTTP 白名单、黑名单；否则保留已保存规则但不执行。历史 RPC/MCP
配置继续读取和执行，但不在新的外部代理界面中编辑。

deb/rpm 安装脚本把 helper 设置为 `root:root`、模式 `4755`。AppImage 挂载内容不能安全地
获得 setuid 权限，因此 AppImage 在单独安装受信任 helper 前保持 `unavailable`。

受控代理使用短期、仅内存保存、访问时滑动续期的 Workspace/Project 凭据。普通 HTTP
请求按完整 URL、Method 和 Path 授权；HTTPS `CONNECT` 只能按协议、主机和端口授权，
因此带 Method 或 Path 限制的规则不能授权 CONNECT 隧道。环回、链路本地、私网、未指定
和组播地址默认拒绝。普通 HTTP 在授权后固定使用已校验的 DNS 地址，同时保留原 Host 和
TLS SNI；每次重定向重新授权和解析，防止 DNS rebinding 与解析后替换。

## 审计

审计记录包含 Project、Workspace、Agent 或任务、调用来源、目标、决策、命中规则和耗时。
默认不保存 Authorization、Cookie、Token、请求正文或响应正文。

工具审核记录另外保存 Provider、工具名、静态判定、Hook 状态和最终结果，但不保存工具
输入、Hook stdout/stderr 或环境变量。

拒绝统一使用 `PROJECT_PERMISSION_DENIED`，并向 Agent 会话和任务页面提供目标、命中规则
及恢复操作。规则测试器和审计页面使用同一个权限判断器，禁止复制匹配逻辑。
