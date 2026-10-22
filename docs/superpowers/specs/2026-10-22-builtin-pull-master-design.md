# 内置 pull-master 工具

将开发机 `/home/yuanchangwang.allen/ai/tool/pull_master.py` 内置到 Paseo CLI，提供 `paseo tool pull-master <directory> [--remote origin] [--json]`。不同主机传入各自目录，Bash 定时任务直接执行同一个命令。

保留 Python 脚本的递归仓库发现、切换或创建 master 分支、fetch 和 ff-only pull 行为，不重写 Git 算法。脚本只依赖 Python 3 和 Git；默认保留文本日志，新增 JSON 输出，包含扫描目录、remote、每个仓库的结果和总数。退出码保持 0 成功、1 仓库失败、2 输入或运行环境错误。

CLI 以参数数组启动 Python，不经过 shell 拼接。脚本与命令模块放在 `packages/cli/src/commands/tool/`，构建时复制到对应 dist 路径；npm 和桌面打包沿用现有 CLI dist 分发规则。`skills/paseo/SKILL.md` 引用命令，扩展文档提供本机和远程主机创建 Bash 定时任务的例子。

仅分发 skill 无法提供 Bash 任务的稳定命令；新增 MCP 工具也不能直接被 Bash 调用，因此选择 CLI 作为单一入口。命令在执行 CLI 的主机运行，不新增远程执行 RPC；创建远程定时任务时，任务中的路径指向该 daemon 所在主机。

验证使用真实临时 Git 仓库：递归发现、带空格的路径、切回 master、建立本地 master、指定 remote、快进更新、失败后继续处理、非快进拒绝、Git worktree、空目录及无效目录。验证构建产物包含脚本、CLI 命令发现、JSON 和退出码，并运行 CLI 类型检查、lint 和格式检查。
