# Paseo CLI 工具

`paseo tool` 查看和运行内置及自定义的确定性 CLI 工具，可直接用于 Bash 定时任务。命令在执行 CLI 的主机上读取配置、运行进程，无需连接 daemon；MCP 工具仍使用原有目录。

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

把自定义工具的命名选项放在 `--` 后面。根解析器会把未分隔的 `--json` 等全局选项当作 Paseo 参数，工具收不到它们；`--` 后的 `--json` 只交给工具，输出由工具自身决定。

注册命令拥有当前用户的执行权限。运行陌生自定义工具前检查注册命令和脚本；目录查询不代表信任或批准执行。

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
