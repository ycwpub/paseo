# Project 工具调用 Hook 审核实施计划

## 1. 协议与静态匹配

- 修改 `packages/protocol/src/project-call-permissions.ts`，新增 Hook、规则、策略 schema、
  判定结果和纯函数。
- 先在 `project-call-permissions.capability-regressions.test.ts` 增加失败测试，再实现
  deny 优先、allow、defaultAction 和 Provider/工具匹配。

## 2. 通用 Hook 执行器与审计

- 新增 `packages/server/src/server/project-call-permissions/project-tool-auditor.ts`。
- 新增定向测试，注入进程执行函数，验证 JSON 协议、大小限制、超时与 fail-closed。
- 新增不含工具输入的 JSONL 审计记录。

## 3. Agent 上下文

- 扩展 `AgentLaunchContext`，增加仅运行时的工具审核回调。
- `AgentManager` 接收可后置设置的审核上下文工厂，并在 create/resume/import/reload 时
  传入 workspace 信息。
- bootstrap 工厂按 workspace 解析 Project，并让每次审核重新读取最新配置。

## 4. Provider 前置接入

- Claude：合并 `PreToolUse` 审核回调和已有观察 Hook。
- Codex：在 thread session config 中合并 `PreToolUse` command hook。
- Trae：在 ACP 启动参数中合并同一 command hook。
- 先为三个 Provider 增加失败测试，再做最小接线；拒绝信息必须回传模型。

## 5. CLI 原生 Hook 桥接

- 扩展 `packages/cli/src/commands/hooks.ts`，增加内部工具审核事件。
- 从 stdin 读取 Provider Hook 输入，从环境解析 Agent/Project 上下文，读取最新配置，
  调用通用审核器。
- 允许退出 0；拒绝、配置读取失败和审核异常退出 2。

## 6. Project 配置 UI

- 扩展权限 draft model 的往返转换。
- 新增 feature-owned 工具审核编辑器，接入现有 Project 权限设置。
- 测试默认值、规则编辑和配置保存。

## 7. 文档与验证

- 更新 `docs/product-extensions/project-call-permissions.md` 与
  `docs/extension-development-standard.md`。
- 运行所有改动文件对应的定向 Vitest，不运行全量测试。
- 运行 lint、typecheck、format、format:check、文件预算和 `git diff --check`。
- 复查完整 diff 后提交。
