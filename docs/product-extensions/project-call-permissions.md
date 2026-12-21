# Project 调用权限

Project 调用权限控制 Project 内 Agent、Workflow 和插件可以调用的下游 RPC、MCP Tool
及 HTTP 目标。权限判断必须发生在 daemon 或操作系统执行边界；提示词不构成权限边界。
Project 授权器先解析 Workspace 的归属，再由策略引擎判断请求是否可以执行。要求严格隔离但
完整 Provider 进程树无法隔离时，Agent 启动返回 `PROJECT_STRICT_NETWORK_UNAVAILABLE`。

## 策略

Host 安全页提供全局外部代理和全局工具调用审核，Project 安全页提供对应的 Project 层。
关闭的层不参与判定，因此不会拦截。

外部代理和工具调用均提供独立的请求历史、请求类型页面，共用设置工具栏返回入口；
返回时保留尚未保存的安全策略草稿。请求历史支持 Project / Workspace、时间范围和
请求类型组合筛选，默认每页 10 条，可刷新、翻页、更改每页条数、全选当前页并批量删除。
外部代理请求类型按 HTTP 方法、协议、主机、端口和路径汇总，可搜索、分页和下载当前
筛选条件下全部类型的 JSON。历史与类型查询按种类分别缓存，展示不依赖黑白名单开关。
类型树以协议、主机和端口为根，按路径逐段展开，POST、GET 等方法位于完整路径下的叶节点；
CONNECT 直接位于 HTTPS 主机下，不展示不存在的加密路径。各层汇总次数及最新请求状态，
支持展开、折叠、持久化忽略子节点及恢复，忽略后保留最近原始请求。分页按主机根计数，
同一主机的路径不会跨页。主机节点添加规则预选整个主机，路径节点预选该路径前缀及全部
方法，方法节点预选完整路径及该方法；规则编辑器中方法留空表示匹配全部方法。
外部代理和工具调用的类型页默认折叠，只显示一级节点。“全部展开”和“全部折叠”位于
刷新、下载旁边，作用于所有分页；单独展开一个节点只打开下一层。翻页及刷新保留当前
展开状态，重新进入页面恢复默认折叠。展开操作不改变忽略子节点偏好，也不影响类型导出。
加入外部代理黑白名单前先编辑规则 ID、协议、主机、端口、方法和路径，可选择当前请求、
路径及子路径或整个主机；路径树的 `/v1` 匹配 `/v1`、`/v1/` 和 `/v1/orders`，
不匹配 `/v10`。新路径树规则用现有 regex 类型保存；已有 prefix 规则仍按字符串前缀匹配。
整个主机保留协议及端口，不限制方法和路径。HTTPS CONNECT
仅允许主机范围，界面提示无法读取加密后的方法及路径。确认只加入草稿，返回保存后生效。

外部代理的 Host 全局层和 Project 层分别判断。未配置规则时，默认白名单为 `*`，黑名单为空。
显式清空规则后保留空白名单。每个已开启的层按以下顺序判断：

1. 命中任意启用的 `deny` 规则，拒绝请求。
2. 否则，命中任意启用的 `allow` 规则，该层放行。
3. 未命中白名单则拒绝；空白名单也会拒绝。

请求须通过所有已开启的层。

HTTP 精确主机规则在编辑保存、请求试算及运行时共用 WHATWG 主机归一化：
大小写、DNS 末尾根点、IDNA 国际化域名和 IPv6 压缩表示使用同一身份；已有规则无需迁移。
仅显式 `*` 表示通配符，拒绝会被转换成通配符的主机输入；多重末尾根点作为无效主机拒绝，
避免在保存和代理解析时重复归一化而改变规则范围。
主机的 prefix/glob/regex 表达式保持原样，IPv4 和 mapped IPv6 仍是不同的允许及 TLS 身份。
拒绝主机规则额外检查 IPv4 与 mapped IPv6 的等价候选，两种方向均生效；不把 DNS 解析地址、
IPv4-compatible、NAT64 或其他 IPv6 地址当作这类别名。
拒绝路径规则同时检查原始 pathname 和单次解码 RFC 3986 unreserved ASCII
（字母、数字、`-._~`）的视图，例如 `/admin` 可拒绝 `/%61dmin`。
保留 exact/prefix/glob/regex 的匹配语义，不递归解码、不解码保留字符或 UTF-8；
允许路径仍只匹配原始视图，实际转发的路径、签名查询及空查询标记保持原样。

RPC 目标使用稳定命名：

- `paseo-rpc:<request-type>`
- `mcp:<server>/<tool>`
- `plugin-rpc:<plugin-id>/<method>`
- `workflow:<workflow-id>/<operation>`

HTTP 规则分别匹配协议、主机、端口、方法和路径。主机匹配同时校验 DNS 解析后的地址；
每次重定向重新授权，不能沿用上一个 URL 的结果。私网、环回、链路本地和云元数据地址
不因域名白名单自动获得访问权限。

## 强制执行层

Debian、VE Linux 和通过 Seatbelt 自检的 macOS 服务器在 Host“安全”页提供全局 `externalProxy.enabled` 开关，默认关闭。
关闭时，新启动的 Project Agent、终端和 Workflow 注入带 Project 身份的 HTTP 代理配置，
经过代理的请求放行并保存请求历史、聚合请求类型，HTTP 黑白名单不执行，也不启用操作系统
隔离。采集模式允许原有内网连接，回环地址默认直连以保留 daemon 控制和本地开发服务。
声明不支持代理认证的 Provider（目前为 Doubao）在采集模式下不注入该代理配置，直接连接
且请求不进入外部代理请求历史；开启全局外部代理后仍按不支持受管出口拒绝启动。
macOS 和 Linux Host 另有独立的「采集 HTTPS 路径」开关（`externalProxy.captureHttpsPaths`，默认关闭）。
仅开启采集时，经过代理的 HTTPS 请求由 Paseo 解密并记录方法、路径和请求内容，仍默认放行，
不会开启黑白名单或系统网络隔离。新启动的 Project 任务收到同一份 CA bundle；它包含 Paseo CA、
公共根证书和 Host 通过标准 CA 环境变量配置的附加根证书。已有任务需重启。
两个开关都关闭时，HTTPS CONNECT 保留到上游的原始 TLS 连接，只记录主机和端口。
仅开启黑白名单时，两种 Host 仍用解密后的方法和路径执行规则。请求类型只保留 CONNECT；
历史另记录不含方法、路径、查询、正文或规则 ID 的 HTTPS 拒绝摘要，保留目标主机、端口和拒绝层。
「允许尝试建连」表示检查隧道获准建立，尚未判定实际请求。
忽略代理配置的客户端不能保证采集；不能信任 Paseo CA 的客户端不能使用 HTTPS 路径采集。
「HTTPS 管控级别」（`externalProxy.httpsControlLevel`）默认 `weak`（弱管控）。解密失败后，
同一出站凭据和目标在 60 秒内重新 CONNECT 时，代理按域名和端口重新检查 Host 和 Project 规则，
通过后直接转发加密流量。带路径的规则和针对 HTTP 方法的规则无法用于这次检查。
已响应 CONNECT 的 TLS 会话不能改为透传；若客户端不会自动重连，这一次仍会收到握手错误。
本地证书签发或代理初始化失败不作为客户端不兼容的证据，不触发弱管控回退。
`strong`（强管控）始终拒绝无法解密的连接。Host 代理配置变更会关闭受代理跟踪的透传隧道；
通过 Paseo 保存 Project 的代理规则时，只关闭该 Project 已建立的透传隧道。弱管控回退隧道每条最多维持 5 分钟。
两个级别都会在 Host 和 Project 的外部代理请求历史中记录「解密失败」、目标、级别和 TLS 错误码，
不会记录未读取到的 URL 路径。可在历史中搜索「解密失败」。
对于不支持代理 CA 或不会自动重连的客户端，受管 Host 可在 `config.json` 的
`daemon.externalProxy.httpsDomainOnlyTargets` 配置精确目标，例如
`[{"host":"service.example.com","port":443}]`，再重载 daemon 配置。仅在弱管控且原本需要解密时，
这些目标从第一次 CONNECT 就按域名和端口执行规则，只记录 CONNECT。该配置不添加白名单规则，
也不会关闭其他目标的 HTTPS 路径检查；强管控忽略该列表。
切换黑白名单开关后，重新启动已有任务才能切换其网络隔离模式。
Host 和 Project 安全页可在关闭时编辑、保存规则，或从历史中加入黑白名单草稿。
RPC/MCP 仍可使用 Project 规则授权。开启时，所有 Project 的 Agent、Workflow 和插件子进程都必须
经过 Project 出站代理，无论该 Project 是否配置了规则。Paseo 更新、飞书连接等不带
Project 身份的后台流量不经过该代理。

Linux 服务器从 `/etc/os-release` 判断 `ID=debian` 或 `ID=velinux`；macOS 服务器通过实际
允许代理端口、拒绝另一个端口的子进程测试检测 Seatbelt。通过
`server_info.features.projectExternalProxy` 向远端客户端发布能力；macOS 另发布
`macSeatbeltNetworkIsolation`，用于展示自检状态。隔离不可用的 Host 拒绝新开启管控。
macOS 和 Linux 保留已开启的配置；此时若隔离不可用，阻止启动受管任务。不能根据客户端
系统推断 Host 的隔离能力。

权限状态分为：

- `managed`：daemon 内 RPC/MCP、插件/Workflow 托管 HTTP 已强制执行。
- `strict`：除托管出口外，Project 子进程的直接 Socket 也被操作系统限制，只能经过
  Project 出站网关。

### Host 的 HTTPS CA

在运行 daemon 的机器上执行 `paseo daemon https-trust --json`；使用非默认 daemon 数据目录时加
`--home <path>`。命令返回公开 CA 文件、SHA-256 指纹和该账号在 macOS 或 Linux 上的系统信任状态。
`untrusted` 只涉及系统信任库，支持 PEM 信任配置的客户端仍可使用任务收到的 bundle；
`trusted` 也不代表独立信任库或固定证书的客户端一定兼容。用受管任务发出真实 HTTPS 请求并检查审计。

对只使用原生信任库的客户端（如 macOS 上忽略 SSL_CERT_FILE 等 PEM 环境变量的 Go 二进制），
daemon 启动时会在 macOS 上 best-effort 把公开 CA 以可信根写入系统钥匙串
（`/Library/Keychains/System.keychain`，需管理员权限，失败仅告警）；PEM 客户端仍通过注入的
bundle 信任该 CA。`ca-key.pem` 仅供代理签名；不要分发它，也不要与非信任任务共用文件权限。
叶子证书序列号高位清零，避免 Go `crypto/x509` 拒绝负序列号。
bundle 优先放置当前 home 的 CA，保留其余系统及配置的信任根，避免 LibreSSL
按相同 subject 选中其他 home 的 CA 而导致签名校验失败；持久化 CA 和钥匙串无需轮换。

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

Paseo 内置浏览器通过本机 Host 为当前 Workspace 提供的代理访问网络，重定向、页面资源和弹窗
沿用同一 Project 的规则，审计来源为 `paseo_browser`。浏览器状态按 Host 和 Workspace 隔离。
macOS 和 Linux 的本机内置浏览器使用同一套 HTTPS 路径规则。远程 Host 或代理连接不可用时，
内置浏览器不会发出外部请求。

Host 开启外部代理后，外部浏览器自动化、外部 MCP 和未经验证的代发工具不可用。Host 若已启用
Agent 浏览器工具，Agent 仍可操作当前 Workspace 的受管 Paseo 浏览器；旧版或未连接项目代理
的桌面不接收这些指令。Agent 运行时必须支持受管启动。受管 Claude 需要经验证的原生 Claude Code
版本和 daemon 环境中的 `PASEO_MANAGED_CLAUDE_API_KEY`。它可使用本地文件工具，以及 daemon
通过 SDK 通道提供的受管浏览器工具。模型请求通过 Host 通道发送到 Anthropic Messages，密钥
不传给 Agent。普通会话与受管会话分别存储原生对话记录，切换时 Paseo 保留已有时间线，下一轮
使用对应模式的原生会话。

Project 安全页只有在远端服务器发布外部代理能力且全局开关已开启时，才允许启用
Project 外部代理拦截。HTTP 白名单和黑名单始终可编辑、保存，关闭时保留规则而不执行。
请求历史和请求类型展示不依赖拦截开关。历史 RPC/MCP
配置继续读取和执行，但不在新的外部代理界面中编辑。

普通 npm/CLI 和桌面安装不设置 helper 的特权，也不为 helper 请求 sudo；deb/rpm 包管理器安装
应用本身仍可能需要管理员权限。server 包携带唯一 C 源码及固定安装事务，构建时只复制资源。
支持的普通用户 Linux Host 通过 `linuxHelperInstall` 能力发布按需安装接口。Host“安全”页点击
“安装 helper”后以普通用户在私有临时目录编译，再在该 Host 的专用终端运行固定 sudo 事务。
密码只通过二进制授权通道实时输入，不进入 JSON、通用终端存储、日志、录制或回放；授权终端不回显。
接口只允许完整 Host 管理权限，不进入 Agent MCP 工具目录；任务绑定发起 socket，同 Host 同时
至多一个安装，其他 socket 无法订阅或输入。取消、断线和五分钟超时清理进程与临时文件，
终态只保留一分钟，不保留终端输出。

固定安装路径是 `/usr/local/libexec/paseo/paseo-network-helper`。root 事务使用隔离的系统 Python
执行固定代码，拒绝符号链接、非 root 属主和可写父目录；向 root 控制的新 inode 复制时验证
SHA256，再设置 `root:root`、`4755` 并原子替换，替换前失败保留已有 helper。
运行时优先检查显式 `PASEO_LINUX_NETWORK_HELPER_PATH`，未指定时发现固定路径或历史
`/opt/Paseo/resources/network-helper/paseo-network-helper`；显式配置无效时须先修正配置。
安装成功须验证 `--status-json`、实际独立 namespace、所有 UID/GID 已降回调用用户、
附加组已清空及 `no_new_privs`，不能仅以 sudo 退出码判断。动态发现无需重启 daemon，
代理仅对新启动的任务生效。成功不自动开启代理；helper 未就绪时 UI 禁止新开启，已有配置可关闭。
旧 Host 的按需安装入口提示升级，同时保留已有代理开关能力，由服务器执行边界继续验证 helper；
缺少 cc 时提示安装 `build-essential`，不支持的平台没有安装按钮。
AppImage 仍须由管理员单独安装受信任 helper 到固定路径，不能给只读挂载资源赋予 setuid。

### macOS Seatbelt（C 方案）

macOS 使用 `/usr/bin/sandbox-exec`，无需 sudo、helper、Apple 开发者签名或 Network Extension。
每个新任务只允许连接 Host 的本地代理 TCP 端口。IPv4/IPv6 其他端口、UDP/DNS、Unix socket
及 Mach 服务查找被拒绝；fork、exec、双重 fork、重设环境或父进程退出都不能解除内核限制。
代理停止也不会恢复直连。禁止读取其他进程信息及 `kern.proc*` sysctl，以限制通过进程环境
窃取其他任务的代理凭据；当前进程自身信息仍允许，以兼容系统运行库。

Agent 创建、恢复、导入和重新加载均重新准备隔离环境；ACP 在 daemon 代执行的终端、
Workspace PTY、Workflow Bash/Python 及其登录 shell 启动同样受限。开启代理后 Workflow
必须携带 Workspace 或 Project；CLI 提供 `--workspace`、`--project`，也读取
`PASEO_WORKSPACE_ID`、`PASEO_PROJECT_ID`。缺少身份时在创建运行记录前拒绝。
登录 shell 环境不跨受限任务缓存，用户环境覆盖不能撤销隔离参数。

OpenCode 受限会话使用新专用服务，不能复用已有非隔离服务。仅 daemon 分配的服务端口
允许绑定和接受 loopback 请求，其他监听和该服务的直接出站仍被拒绝。
新启动任务生效；开启前已存在的进程不追溯隔离。依赖系统服务、本地端口或不支持 HTTP
代理的工具可能无法工作。Seatbelt 已被 Apple 弃用，升级系统后必须继续自检；
这是网络限制，不提供文件系统或不同用户身份隔离，不能承诺抵御同用户恶意文件篡改、
daemon 凭据窃取或控制已经存在的非隔离进程。

### HTTPS 路径管控

macOS 和 Linux 共用固定版本 `@anthropic-ai/sandbox-runtime` 的 TLS 与请求目标解析组件。
单一适配层封装其非公开导出；升级必须通过真实 TLS、身份隔离及审计回归。没有启用该库的
进程级 SandboxManager 或另一个代理端口：Project 身份由已鉴权的 CONNECT 连接绑定，
规则、异步证书缓存、上游固定地址转发和审计仍由 Paseo 管理。Node 最低版本为 22.12.0。
现有 macOS/Linux 的系统出站隔离方式保持不变。

Host CA 持久保存在 Paseo 数据目录。受管进程获得包含既有根证书与 Host CA 的证书包，
内置浏览器只在对应 Workspace 的浏览器会话信任此 CA。安装与启动不修改系统证书库。
`paseo daemon https-trust` 可查看本机公开 CA 的路径、指纹和系统信任状态。
使用证书固定或独立信任库的客户端可能无法在强管控下使用。
Node.js 22 的内置 `fetch` 需要 22.21.0 或更新补丁版本才能读取代理环境变量。

代理使用短期、仅内存保存、访问时滑动续期的 Workspace/Project 凭据。环回、链路本地、
私网、未指定和组播地址默认拒绝。解密请求和普通 HTTP 在授权后固定使用已校验的 DNS 地址，
同时保留原 Host 和 TLS SNI。代理将 3xx 交还客户端，客户端跟随重定向时，新请求重新授权和解析。
代理以流式方式返回上游响应，并保留大小上限和超时限制；客户端断开时取消上游请求。

代理在入口保留原始 request target，并统一生成规范化 URL。CONNECT、DNS、证书和上游转发
使用同一主机身份：IDN 转为 ASCII，IPv6 地址保持裸地址，HTTP authority 保留方括号，
默认端口按协议归一。IP 的上游证书按 IP SAN 校验，不发送 IP SNI，也不复用跨目标 TLS 会话。
IPv4 映射的 IPv6 和展开写法的 loopback 地址归一后仍执行私网检查。
CONNECT Host、解密请求 Host 和存在的 TLS SNI 必须与隧道目标一致；重复或畸形 Host 返回
400，主机或端口不一致返回 421。SNI 冲突在 TLS 握手阶段拒绝，不触发弱管控回退。
普通 HTTP absolute-form 请求仍以 request target 为目标，上游 Host 由该目标生成。

开启拦截时，连续的前导斜杠、点段、反斜杠、分号、编码的路径分隔符及可再次解码为路由符号的嵌套编码
返回 400。检查只对路径做一次 ASCII 编码投影，不递归解码或修改发送内容；合法编码数据、
签名查询参数和空查询标记保留原样。关闭拦截时保留既有 URL 规范化行为。畸形百分号、
原始控制字符和 URL fragment 始终返回 400。解析拒绝只记录可信 origin 和原因，不保存原始
路径、查询、Host 或正文；无法解析出可信目标的 authority 不生成目标审计。
这些检查不模拟每个上游框架的自定义解码和路由逻辑。

## 审计

审计记录包含 Project、Workspace、Agent 或任务、调用来源、目标、决策、命中规则和耗时。
新 HTTP 请求保存脱敏后的查询参数和文本请求正文，每项最多 16 KiB，并记录内容类型、
原始正文大小、截断及脱敏状态。JSON、文本和 URL 编码表单可采集；二进制、文件上传、
压缩、非 UTF-8 编码或不可安全读取的流仅记录未采集原因。Authorization、Cookie、
token、密码、secret、API key 等敏感字段不会原样保存，响应正文和请求头不采集。
HTTPS CONNECT 仅标注加密内容不可采集。启用请求采集时，采集在规则判定前完成，关闭拦截或命中拒绝时也
保留脱敏后的请求内容；采集不改变发送给上游的参数和正文，每次重定向按实际发送的方法及正文
重新采集。正文不参与请求类型聚合，也不写入类型导出。

历史页默认收起内容，点击“查看请求内容”展示可复制的参数及正文，旧记录显示未采集。
新客户端通过 Host 能力 `securityRequestHistoryContent` 和列表请求的
`includeHttpRequestContent` 显式获取正文；旧客户端收到不含正文的兼容记录。
内容跟随历史的 30 天保留及删除规则，磁盘文件权限为 0600；正文额外受总量预算限制，
预算超出时从最旧记录移除内容，同时保留历史元数据。

工具审核记录另外保存 Provider、工具名、静态判定、Hook 状态和最终结果，但不保存工具
输入、Hook stdout/stderr 或环境变量。

拒绝统一使用 `PROJECT_PERMISSION_DENIED`，并向 Agent 会话和任务页面提供目标、命中规则
及恢复操作。规则测试器和审计页面使用同一个权限判断器，禁止复制匹配逻辑。
