# Project 工具调用 Hook 审核设计

## 目标

为 Project 增加工具调用前审核能力，覆盖 Paseo 中的 Codex、Claude 和 Trae CLI
Provider。任何被策略覆盖的工具必须先通过静态黑白名单和用户指定 Hook；任一步拒绝、
超时、异常或返回非法结果时，工具不得执行。

## 配置模型

配置位于 `project.permissions.toolAudit`，字段均保持可选以兼容旧 App 和 daemon：

- `enabled`：是否启用。
- `defaultAction`：未命中规则时允许或拒绝，默认拒绝。
- `rules`：逐行规则，包含 `allow`/`deny`、Provider 列表和工具名匹配器。
- `hook`：可选命令、参数、环境变量和超时。命令从 stdin 读取结构化 JSON，并在 stdout
  返回 `{"allow":true}` 或 `{"allow":false,"reason":"..."}`。

字符串匹配沿用 Project 调用权限的 `exact`、`prefix`、`glob`、`regex`。规则顺序为：

1. 任一黑名单命中立即拒绝，不执行 Hook。
2. 任一白名单命中则通过静态检查。
3. 无规则命中时使用 `defaultAction`。
4. 静态检查允许且配置了 Hook 时执行 Hook。
5. Hook 拒绝、超时、启动失败、非零退出、超量或非法输出均 fail-closed。

未启用工具审核的旧 Project 维持原行为。

## 调用前边界

- Claude：使用 Agent SDK `PreToolUse` 回调，在 SDK 执行工具之前调用通用审核器。
- Codex：向 app-server 的 session config 注入 `PreToolUse` command hook。
- Trae CLI：向 ACP 进程的 session config 注入同一 `PreToolUse` command hook。

Codex 和 Trae 的原生 Hook 调用 Paseo CLI 隐藏审核入口。CLI 从受控环境变量获得
`agentId`、Project 身份和配置位置，重新读取最新 Project 配置，再执行相同的匹配和
Hook 协议。允许时退出 0；拒绝或审核失败时输出原因并退出 2，让 Provider 在工具执行前
阻断。该入口未带 Paseo Agent 上下文时 fail-closed，避免被当作普通活动 Hook 误用。

## 数据与安全

传给用户 Hook 的输入版本为 1，包含 Provider、Project/Workspace/Agent 标识、工具名、
调用 ID、cwd 和原始工具输入。输入限制为 256 KiB，输出限制为 64 KiB。

审计日志只记录时间、标识、Provider、工具名、静态判定、Hook 状态、最终结果和耗时；
不记录工具参数、Hook stdout、Token 或 Secret。

## UI

在 Project 设置的“调用权限”中增加“工具调用审核”：

- 启用开关与默认动作；
- Hook 可执行文件、参数、超时；
- 黑白名单逐行编辑；
- 每条规则可设置 Provider 范围、工具名匹配方式和匹配值。

默认中文文案，并明确黑名单优先与 Hook 失败即拒绝。

## 验证

- 协议测试覆盖 schema、deny 优先、白名单、默认动作和正则校验。
- 通用审核器测试覆盖 allow、deny、超时、非零退出、非法/超量输出和脱敏审计。
- Provider 测试证明 Claude、Codex、Trae 都注入真实 `PreToolUse` 边界。
- CLI 测试证明允许退出 0、拒绝退出 2、缺失上下文 fail-closed。
- UI model 与配置往返测试证明保存不丢字段。
