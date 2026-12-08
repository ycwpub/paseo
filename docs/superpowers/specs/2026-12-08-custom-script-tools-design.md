# 自定义 Bash / Python 工具

用户已要求在独立 worktree 实现工具页面自定义工具，并先评估合理性。本方案评估为合理，在这一授权范围内实现；不提交、合并、安装或重启现用 daemon。

## 方案选择

扩展现有 `$PASEO_HOME/tools.json` 注册表是推荐方案：页面、CLI 和 daemon 使用同一份工具定义，保留已有内置工具和 argv 注册。单独建立第二份脚本目录会造成目录和执行状态不一致；通过 Agent 插件包装每个脚本会增加安装和参数转译步骤，两者本次不采用。

## 工具定义

新增脚本定义包含 `id`、可选显示名称 `name`、`description`、`type`（bash/python）、`code`、`inputSchema`、`outputSchema`、可选 `timeoutMs`。ID 小写字母开头，支持小写字母、数字、下划线和连字符；不能覆盖内置及目录命令。旧 `command` 数组注册继续可用，不能与脚本字段混用。

入参必须是 JSON Schema object，properties 定义命名参数，required 定义必填。支持字符串、数字、整数、布尔、数组和对象，以及 JSON Schema 默认值与枚举；返回值使用 JSON Schema。保存时校验 Schema；执行前后分别校验输入输出，拒绝外部 Schema 引用。未知参数、重复参数及缺失值报错，不执行脚本。

## 调用和脚本协议

`paseo tool order_query --order-id 123 --verbose` 直接调用；保留旧 `--` 分隔方式。工具名之后的参数属于工具，包含 `--json`、`--home` 等同名业务参数；Paseo 主机/home 选择器放在工具名之前。`--param=value` 支持，字符串保持原样，数组和对象传 JSON，布尔参数支持裸标记或显式 true/false。

本地调用不依赖 daemon；显式 `--host` 选择远程 daemon 时读取、执行该 Host 的脚本工具。原内置及旧 argv 工具的本地语义保持。页面操作也归属于选中的 Host，不能回退写到客户端机器。

Bash 和 Python 都从 stdin 读取唯一 JSON 对象，并可读取 `PASEO_TOOL_INPUT` 环境变量。stdout 必须返回一个 JSON 值，stderr 用于日志。脚本通过解释器直接 argv 启动，不拼接用户参数。继承执行主机环境，默认工作目录为对应 home，CLI 本地调用沿用当前 cwd。默认超时 30 秒，可配置 1 秒至 10 分钟；限制捕获输出并终止超时的子进程组。成功退出码 0，脚本非零退出码保留；配置、输入、输出及启动错误为 2。

## 页面和 API

沿用设置 → Host → 工具列表，增加「添加自定义工具」按钮。新建和编辑均跳转到二级页面，共用表单；编辑页提供确认删除和已保存版本试运行。保存或删除成功后刷新当前 Host 的目录并返回列表，失败时保留草稿。编辑器包括工具名、描述、类型、代码、入参 Schema 和返回值 Schema，提供可执行 Bash/Python 模板。试运行输入 JSON，显示结果、日志、退出码及校验错误。内置工具只读；旧 argv 工具继续展示，不能通过脚本编辑器误覆盖。

列表保持 `/settings/hosts/<serverId>/tools`；新建为 `tools/new`，编辑为 `tools/edit/<toolId>`，避免工具名 `new` 与新建入口冲突。页面复用设置壳、Host 启动边界和返回导航；编辑会话按 Host 和工具 ID 隔离，目录刷新只失效对应 Host 的查询缓存。

新增独立可选 `customScriptTools` 能力，旧 Host 仍可查看列表。inspect/save/delete/run 请求按 Host 归属，经已有 Session 通道和 DaemonClient。保存使用原子写入、请求内串行化与版本比对，避免覆盖其他工具和并发编辑。运行请求只执行已保存脚本，不把页面草稿自动当作代码执行。

## 验证

真实子进程验证 Bash/Python、参数名与全局参数冲突、空格与特殊字符、默认值、未知参数、缺参、输出 Schema、退出码、超时及输出上限。验证旧 argv 和 pull-master 回归。通过实际文件系统检查保存/读取/删除、坏配置保留、并发版本冲突；协议、客户端及页面测试覆盖 Host 切换、离线、能力限制、保存失败保留草稿、CRUD 和试运行。完成相关类型检查与协议 AOT 生成，使用隔离 daemon 验证端到端请求，不重启 6767 上现用 daemon。
