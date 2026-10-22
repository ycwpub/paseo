# Paseo 内置工具

`paseo tool` 提供随 CLI 分发的确定性工具，可直接用于 Bash 定时任务。

## 更新目录下所有仓库的 master

```bash
paseo tool pull-master /home/yuanchangwang.allen/ai --json
paseo tool pull-master ~/projects --remote upstream
```

命令在执行 CLI 的主机运行，要求 Python 3 和 Git 可用。扫描目录支持 `~`，递归识别普通仓库和 `.git` 为文件的 Git worktree，跳过 `.git` 内部目录。它会切换到 `master`；本地不存在时从 remote 建立跟踪分支，然后执行 `git pull --ff-only`。Git 拒绝 checkout 或快进时记录失败，继续处理其他仓库。

`--json` 输出一个对象，包含 `directory`、`remote`、`total`、`succeeded`、`failed`、`repositories`。每个仓库包含 `path`、`success`、`message`。输入或环境错误另含 `error`。退出码为 `0` 全部成功或未发现仓库，`1` 有仓库失败，`2` 输入或运行环境错误。

## 在不同主机创建定时任务

在任务运行的主机上安装包含此工具的 Paseo CLI，每台主机传入自己的目录。以下例子每天北京时间 09:00 更新仓库：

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

任务 shell 的 PATH 必须包含 `paseo`、`python3` 和 `git`。如果 daemon 的 PATH 不含 CLI，可把命令中的 `paseo` 替换为该主机 CLI 的绝对路径。任务日志和退出码沿用现有 Bash 定时任务机制。

工具源码只在 CLI 命令目录维护一份；构建脚本将 Python 文件复制到相邻 dist 目录，CLI 的 npm 和桌面分发范围包含该文件。无需复制开发机上的独立脚本。
