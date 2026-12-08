# Custom Script Tools Implementation Plan

> For agentic workers: use focused independent tasks with explicit file ownership; verify integration before completion.

**Goal:** Host 工具页面可管理和试运行 Bash/Python 工具，内部和外部复用 `paseo tool <name> --param value`。

**Architecture:** 扩展现有工具注册协议；Host 保存与执行服务共享给本地 CLI，新增 Session RPC 支持页面及远程 CLI。旧内置与 argv 注册保持兼容。

**Tech Stack:** TypeScript、Zod、Ajv、Node child_process、React Native、Vitest。

- [x] 协议：脚本定义、CRUD/run 消息、能力声明及目录描述；测试先验证新增字段尚未支持。
- [x] 执行器：Schema/CLI 入参解析和 Bash/Python 子进程协议；真实子进程测试先失败后实现。
- [x] 存储：inspect/save/delete、原子写入、同 home 串行写入和版本冲突；真实文件测试。
- [x] 接线：Session 派发、DaemonClient 方法、能力声明、server extensions 导出。
- [x] CLI：隔离工具名之后的参数、调用共享执行器、远程 Host 请求；真实 CLI 回归。
- [x] UI：列表「添加自定义工具」、二级新建/编辑页、确认删除/试运行、模板、Schema 编辑、Host/能力/请求状态；保存或删除成功后刷新当前 Host 并返回列表，组件与真实 Expo Router/Chromium 流程验证。
- [x] 文档与库存：更新工具说明和 feature 入口记录。
- [x] 验证：相关测试、类型检查、AOT 生成、隔离 daemon 请求和最终 diff 检查。

验收证据及既有回归限制见 `../specs/2026-12-08-custom-script-tools-verification.md`。
