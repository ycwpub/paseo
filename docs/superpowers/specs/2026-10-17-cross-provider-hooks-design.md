# 跨 Provider Hooks 设计

## 目标

在 Host 设置中新增独立的“Hooks”页面。用户只配置一次，Paseo 在其管理的 Codex、
Claude 和 Trae 会话中执行同一组 Hook。

支持事件：

- `SessionStart`
- `UserPromptSubmit`
- `PreToolUse`
- `PermissionRequest`
- `PostToolUse`
- `PreCompact`
- `PostCompact`
- `SubagentStart`
- `SubagentStop`
- `Stop`

## 配置

配置保存在 daemon mutable config 的 `agentHooks`：

```ts
interface ConfiguredAgentHook {
  id: string;
  event: AgentHookEvent;
  enabled: boolean;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  timeoutMs?: number;
  failureMode?: "continue" | "block";
}

interface ConfiguredAgentHooks {
  enabled: boolean;
  hooks: ConfiguredAgentHook[];
}
```

每个事件可配置多条 Hook，按列表顺序执行。默认超时 10 秒，默认失败策略为
`continue`。`block` 只对 `UserPromptSubmit`、`PreToolUse` 和 `PermissionRequest` 生效；
其他事件即使配置为 block，也按 continue 处理，因为操作已经完成或 Provider 不支持可靠
回滚。

## 执行协议

Paseo 以无 shell 的 `command + args` 方式启动命令，将 Provider 原生 Hook 输入 JSON
写入 stdin，并附加以下环境变量：

- `PASEO_HOOK_EVENT`
- `PASEO_AGENT_PROVIDER`
- `PASEO_AGENT_ID`
- `PASEO_AGENT_CWD`

命令按配置顺序执行。退出码 0 表示成功。非零退出、启动失败、超时和输出超限记为失败；
仅当事件可阻断且 `failureMode=block` 时阻止 Provider 操作。stdout/stderr 只截断后写入
daemon 日志，不进入 Agent 上下文或持久化配置之外的数据。

## Provider 适配

- Claude：把统一执行器包装成 SDK Hook callback，并与现有 Project 工具审核和子 Agent
  观察 Hook 合并。
- Codex：在线程配置中按事件追加 command Hook；命令回调 `paseo hooks`，由 CLI 解码当前
  会话的 Hook 配置并执行。
- Trae：启动时为全部事件注入同样的 command Hook；`PreToolUse` 与现有 Project 工具审核
  同时存在且按顺序执行。

Agent ID、Provider、工作目录和 Paseo 数据目录通过只在 Agent 启动环境中存在的 Base64URL
上下文传给 CLI；Hook 命令及其自定义环境变量不放入 Provider 环境，而由 CLI 从 daemon
配置读取。配置不写入 Provider 的用户配置文件。保存配置后，新建或重载的会话生效。
现有终端状态 Hook 保持不变，不会重复执行自定义 Hook。

## UI

Host 设置侧边栏新增“Hooks”入口。页面包含：

- 总开关；
- Hook 列表；
- 每行事件下拉框、命令、参数、环境变量、超时、失败策略、启用开关和删除按钮；
- 新增 Hook、保存和错误/成功反馈；
- 事件说明和 Provider 生效范围。

环境变量每行使用 `KEY=VALUE`；参数每行一个。编辑模型先校验命令、超时和环境变量，再
通过现有 daemon 配置 RPC 保存。

## 兼容与测试

新增字段全部可选，旧 daemon 默认关闭。新增 capability `configuredAgentHooks` 用于入口
门控。测试覆盖配置往返、执行顺序、超时和阻断语义、CLI 回调、三个 Provider 的注入、
设置路由和表单模型。保留现有 Project `PreToolUse` 审核与终端活动 Hook 回归测试。
