# Paseo CLI 工具

定时任务可根据最终结果的正则匹配发送飞书或企业微信通知，见[定时任务结果通知](./schedule-result-notifications.md)。

`paseo tool` 查看和运行内置及自定义的确定性 CLI 工具，可直接用于 Bash 定时任务。本地调用在执行 CLI 的主机上读取配置、运行进程，无需连接 daemon。自定义脚本支持用工具名前的 `--host` 在所选 Host 执行；MCP 工具仍使用原有目录。

## 查看工具

```bash
paseo tool ls
paseo tool list --json
paseo tool --home /path/to/paseo-home ls --json
```

目录包含名称、说明、内置/自定义来源、调用命令、用法和运行依赖。`--json` 返回 `{tools, configPath, configError}`，不会执行工具或检查执行程序是否存在。

默认从 `$PASEO_HOME/tools.json` 读取自定义注册，未设置 `PASEO_HOME` 时使用 `~/.paseo/tools.json`。`tool --home <path>` 覆盖本地 home，也可写在 `ls/list` 后。文件不存在时只列出内置工具；配置错误时仍保留内置目录，并返回 `configError`。每次查询或自定义执行都重新读取文件，修改后再次查询即可。

## 注册和运行自定义工具

在目标主机的 `tools.json` 注册 argv 数组：

```json
{
  "tools": [
    {
      "id": "print-summary",
      "name": "打印汇总",
      "description": "打印指定目录的汇总",
      "command": ["python3", "/absolute/path/summary.py"],
      "usage": "paseo tool print-summary -- /path/to/project",
      "requirements": ["Python 3"]
    }
  ]
}
```

`id` 以小写字母开头，只能包含小写字母、数字和连字符；不能重复或使用 `pull-master`、`ls`、`list`、`help`。`command` 必须为非空字符串数组，第一个元素为非空执行程序，参数不能包含空字符。名称、说明、用法和依赖可以省略；未知字段会导致配置校验失败。

```bash
paseo tool print-summary -- "/path/with spaces" --json
paseo tool --home /path/to/paseo-home print-summary -- "/path/to/project"
```

CLI 直接启动 `command[0]`，将运行参数追加到注册参数之后，不拼接 shell。空格和特殊字符保留各自的参数边界；执行程序沿用当前 PATH、环境和工作目录，建议脚本使用绝对路径。stdin/stdout/stderr 原样继承，子进程退出码透传。未知 ID、配置错误或无法启动执行程序返回 `2`，诊断写入 stderr。内置工具不受自定义配置错误影响。

自定义工具名之后的参数属于工具，`--json`、`--home` 等同名业务参数也会原样交给工具。原有 `--` 分隔方式继续支持。Paseo 的 `--home`、`--host` 选择器放在工具名之前。

注册命令拥有当前用户的执行权限。运行陌生自定义工具前检查注册命令和脚本；目录查询不代表信任或批准执行。

## 页面管理 Bash / Python 工具

在「设置 → 主机 → 工具」中选择「添加自定义工具」，进入二级新建页面，填写调用名、显示名称、描述、Bash/Python 类型、代码、入参 JSON Schema、返回值 JSON Schema 与可选超时。列表中点击「编辑」进入二级编辑表单，保存成功后返回工具列表；保存失败时保留草稿。「删除工具」位于自定义脚本工具列表行的「编辑」旁，确认后删除，成功刷新当前 Host 的目录；失败时在列表行展示原因，可重试。编辑页只提供取消、保存和试运行。显示名称不影响 CLI 调用；调用名以小写字母开头，可含小写字母、数字、下划线和连字符，不能占用内置工具或 `ls/list/help`。

页面编辑和试运行归属于当前 Host。Host 需要支持 `customScriptTools`；读取需要 `daemon.read`，保存、删除、运行需要 `daemon.manage`。旧 Host 可继续查看工具目录。内置工具只读，旧 argv 注册不会被脚本编辑器覆盖。保存立即写入该 Host 的 `$PASEO_HOME/tools.json`，下一次调用生效，无需重启 daemon；并发编辑发生版本冲突时保留已有定义和页面草稿。

入参使用 JSON Schema draft-07 的 object，`properties` 为命名参数，`required` 为必填字段。支持类型、枚举、默认值和本地 `$ref`，拒绝外部引用。stdout 必须是单个符合返回值 Schema 的 JSON 值，日志写到 stderr。Bash/Python 均从 stdin 获取输入 JSON，也可读取 `PASEO_TOOL_INPUT`；代码通过解释器启动，参数不拼接到 shell 命令。

例如保存以下工具定义（也可以直接写入 `tools.json` 的 `tools` 数组）：

```json
{
  "id": "order_query",
  "name": "订单查询",
  "description": "返回订单号与是否包含详情",
  "type": "python",
  "code": "import json,sys\nx=json.load(sys.stdin)\nprint(json.dumps(x))",
  "inputSchema": {
    "type": "object",
    "properties": {
      "order-id": { "type": "string" },
      "detail": { "type": "boolean", "default": false }
    },
    "required": ["order-id"],
    "additionalProperties": false
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "order-id": { "type": "string" },
      "detail": { "type": "boolean" }
    },
    "required": ["order-id", "detail"]
  },
  "timeoutMs": 30000
}
```

```bash
paseo tool order_query --order-id 123 --detail
paseo tool order_query --order-id=123 --detail=false
paseo tool order_query --help
paseo tool --home /path/to/paseo-home order_query --order-id 123
paseo tool --host 127.0.0.1:6777 order_query --order-id 123
```

字符串保留原样，数字和整数按 JSON 数值传入，数组/对象传 JSON 字符串；布尔支持裸参数、`true/false` 及 `--no-<name>`。未知、重复、缺值或不符合 Schema 的参数在启动脚本前报错。`--help` 保留用于工具帮助。内部 Agent 也可通过同一 CLI 调用；注册脚本不会自动成为 Agent 原生工具。

页面试运行只执行已保存版本，显示返回值、stdout、stderr、退出码与错误。默认超时 30 秒，可配置 1 秒至 10 分钟，捕获输出上限 1 MiB；超时或输出超限会终止脚本进程组。成功退出 `0`，脚本自身非零退出码保留，配置、参数、输出校验及解释器启动失败返回 `2`。脚本继承执行主机的环境与用户权限；本地 CLI 工作目录沿用当前目录，页面和远程调用默认使用 Host home。

本地 CLI 的 Ctrl-C/SIGTERM 会取消脚本并清理进程组，退出码分别为 130/143。
可空字符串类型 `["string", "null"]` 可直接传文本；传 `null` 得到 JSON null。

## 更新目录下所有仓库的 master

```bash
paseo tool pull-master /home/yuanchangwang.allen/ai --json
paseo tool pull-master ~/projects --remote upstream
```

命令在执行 CLI 的主机运行，要求 Python 3 和 Git 可用。扫描目录支持 ASCII `~`；全角 `～` 不会展开为用户目录，定时任务建议使用绝对路径。递归识别普通仓库和 `.git` 为文件的 Git worktree，跳过 `.git` 内部目录。它会切换到 `master`；本地不存在时从 remote 建立跟踪分支，然后执行 `git pull --ff-only`。Git 拒绝 checkout 或快进时记录失败，继续处理其他仓库。

`--json` 输出一个对象，包含 `directory`、`remote`、`total`、`succeeded`、`failed`、`repositories`。每个仓库包含 `path`、`success`、`message`。输入或环境错误另含 `error`。退出码为 `0` 全部成功或未发现仓库，`1` 有仓库失败，`2` 输入或运行环境错误。

## 在不同主机创建定时任务

在任务运行的主机上使用包含此工具的 Paseo 版本，每台主机传入自己的目录。以下例子每天北京时间 09:00 更新仓库：

```bash
paseo schedule create \
  --type bash \
  --cron "0 9 * * *" \
  --timezone Asia/Shanghai \
  --name pull-master \
  --cwd /home/yuanchangwang.allen/ai \
  'paseo tool pull-master /home/yuanchangwang.allen/ai --json'
```

从另一台机器为开发机创建任务时，`--host` 指向开发机 daemon，`--cwd` 和命令内的扫描目录均使用开发机路径：

```bash
paseo schedule create \
  --host 10.37.55.187:6767 \
  --type bash \
  --cron "0 9 * * *" \
  --timezone Asia/Shanghai \
  --name pull-master \
  --cwd /home/yuanchangwang.allen/ai \
  'paseo tool pull-master /home/yuanchangwang.allen/ai --json'
```

Bash 定时任务优先使用当前 daemon 配套的 CLI，因此正式版和测试版同时安装时，命令中的 `paseo` 跟随运行任务的 daemon。任务 shell 的 PATH 仍需包含 `python3` 和 `git`。旧版 daemon 或无法定位配套 CLI 的安装，可把命令中的 `paseo` 替换为目标主机 CLI 的绝对路径；绝对路径指定的版本由任务自行选择。任务日志和退出码沿用现有 Bash 定时任务机制。

工具源码只在 CLI 命令目录维护一份；构建脚本将 Python 文件复制到相邻 dist 目录，CLI 的 npm 和桌面分发范围包含该文件。无需复制开发机上的独立脚本。
