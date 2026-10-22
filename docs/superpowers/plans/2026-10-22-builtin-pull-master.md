# 内置 pull-master Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement the following tasks in order.

**Goal:** 将开发机脚本作为 Paseo 内置 CLI 工具，供不同主机的 Bash 定时任务复用。

**Architecture:** Python 保留 Git 行为并支持 JSON；CLI 负责参数数组、日志和退出码。构建时把 Python 文件复制到 dist 的命令目录，沿用 CLI 发布范围。

**Tech Stack:** Python 3 标准库、TypeScript、Commander、Vitest、Git。

## 任务

- [x] 新建 `packages/cli/src/commands/tool/index.test.ts`，以实际 CLI 子进程和临时 bare remote 验证 JSON、退出码、递归发现、快进、缺少 master、非快进和失败后继续。运行 `npx vitest run src/commands/tool/index.test.ts --bail=1`，确认命令尚未注册时失败。
- [x] 新建 `packages/cli/src/commands/tool/pull_master.py`，保留原脚本 Git 操作，新增 `--json` 汇总及运行环境错误处理。
- [x] 新建 `packages/cli/src/commands/tool/index.ts`，注册 `pull-master`，以 `spawn("python3", args, {stdio: "inherit"})` 启动相邻脚本，保留子进程退出码。`packages/cli/src/cli.ts` 只添加 import 和注册。
- [x] 新建 `packages/cli/scripts/stage-builtin-tools.mjs`，构建时复制 Python 资源；`packages/cli/package.json` 在 tsc 后执行该脚本。运行 `npm run build --workspace=@getpaseo/cli` 并检查 dist 脚本及发布清单。
- [x] 修改 `skills/paseo/SKILL.md` 的定时任务用法，新建 `docs/product-extensions/builtin-tools.md`，更新扩展目录及分支功能清单。
- [x] 运行聚焦测试、CLI typecheck、lint、format check 和分支隔离检查，检查最终 diff 后将完成的变更整合至原开发分支工作区。

## 验证结果

- 聚焦测试：8 项内置工具测试及 8 项现有 CLI surface 测试通过。
- CLI 构建、CLI typecheck、聚焦 lint 和格式检查通过；编译后入口可执行，Python 构建资源与源码一致，npm dry-run 清单包含工具入口及脚本。
- Linux 开发机临时 Git 仓库验证通过：快进、master 切换、带空格路径、失败后继续、JSON 和退出码。
- overlay 检查通过。文件预算检查仍报告分支原有 265/264 超限；修改前后数量均为 265，新增冲突文件为 0。
- 已整合至 `feature_paseo` 工作区；未提交或发布，未安装到其他主机。
