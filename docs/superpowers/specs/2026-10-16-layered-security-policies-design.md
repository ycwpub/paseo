# 分层安全策略设计

## 目标

为 Paseo 增加 Host 级“安全”页面，并统一全局与 Project 的外部代理、工具调用审核策略。
所有关闭的策略层均不参与判定；开启的策略层采用黑名单优先、白名单逐层收敛的组合规则。

## 配置结构

### Host 全局配置

全局配置继续存储在 daemon mutable config：

```ts
interface MutableSecurityPolicyConfig {
  enabled: boolean;
  rules: Rule[];
}

interface MutableExternalProxyConfig extends MutableSecurityPolicyConfig {}

interface MutableToolAuditConfig extends MutableSecurityPolicyConfig {
  hook?: ProjectToolAuditHook;
}
```

`daemon.externalProxy` 保留当前 `enabled` 字段并增加 HTTP 规则。新增
`daemon.toolAudit`，保存工具规则和可选 Hook。旧 daemon 配置没有新字段时，两者都默认
关闭且不拦截。

### Project 配置

`project.permissions` 新增：

```ts
interface ProjectCallPermissions {
  externalProxy?: {
    enabled?: boolean;
    rules?: ProjectHttpPermissionRule[];
  };
  toolAudit?: ProjectToolAuditPolicy;
}
```

现有 `enabled`、`defaultAction`、`httpRules`、`rpcRules` 和 `enforcement` 保持可解析。
当新 `externalProxy` 缺失时，Server 使用旧字段执行兼容策略；新 UI 保存后写入
`externalProxy`。旧 RPC/MCP 规则继续由现有 RPC 边界执行，但不再与外部代理开关共用
UI。

## 策略语义

每一层包含 `allow` 和 `deny` 规则，规则内部均为“或”：

1. 策略关闭：返回 neutral，不拦截。
2. 任意 deny 规则命中：该层拒绝。
3. 存在 allow 规则时，至少命中一条 allow 才通过。
4. 不存在 allow 规则时，该层只应用 deny，不额外限制。

多层组合：

- 任意适用层拒绝，整体拒绝。
- 每个存在 allow 规则的适用层都必须通过。
- 全部适用层通过或 neutral，整体允许。

HTTP 请求使用全局外部代理层和 Project 外部代理层。工具调用使用全局工具审核层和
Project 工具审核层。工具产生 HTTP 请求时会依次经过工具边界和网络边界，因此完整操作
同时满足四层策略，但 URL 不会错误地与工具名规则比较。

## 外部代理执行

全局外部代理仍是 Debian-only 的操作系统执行开关：

- 非 Debian Host 不能开启，UI 置灰。
- 全局关闭时不包装 Project 进程，不执行任何全局或 Project HTTP 策略。
- 全局开启时所有 Project 进程经过隔离代理。
- Project 外部代理关闭时只跳过 Project HTTP 层，全局 HTTP 层仍执行。

Project 页面只有在 Host 发布 Debian 外部代理能力且全局开关开启时，才允许启用或编辑
Project 外部代理。保存的规则在不可用状态下保留但不执行。

## 工具调用审核执行

工具静态策略按以下顺序执行：

1. 全局工具静态规则；
2. Project 工具静态规则；
3. 全局 Hook；
4. Project Hook。

任一静态层拒绝时不执行 Hook。任一启用层的 Hook 明确拒绝、启动失败、超时、非零退出
或输出非法时 fail-closed。未配置 Hook 的启用层只执行静态名单。

全局工具审核适用于无 Project Agent。Project 层只在 Agent 绑定 Project 时参与。原生
Codex/Trae `PreToolUse` 和 Claude SDK `PreToolUse` 都使用同一个组合审核器，并在每次调用
时重新读取最新 daemon 与 Project 配置。

## UI

Host 设置侧边栏新增“安全”，包含：

- “全局外部代理”：Debian 状态、开关、HTTP 黑白名单。
- “全局工具调用审核”：开关、Provider/工具名黑白名单、Hook 命令、参数和超时。

“连接”页面删除 Project 网络/外部代理卡片，仅保留资源同步、Relay 和连接管理。

Project 设置把“调用权限”改为“安全”：

- “外部代理”：独立开关和 HTTP 黑白名单。
- “工具调用审核”：独立开关、工具黑白名单和 Project Hook。
- 关闭任一开关时，对应层不拦截。
- 不再显示通用默认动作和 RPC/MCP 编辑器；旧 RPC/MCP 配置仍被保留和执行。

## 审计与错误

组合决策记录：

- 拒绝层：`global_external_proxy`、`project_external_proxy`、
  `global_tool_audit`、`project_tool_audit`；
- 命中的规则 ID；
- 拒绝原因：黑名单命中、白名单未命中、Hook 拒绝或 Hook 失败；
- Project、Workspace、Agent、Provider/HTTP 目标和耗时。

审计日志不保存 Authorization、Cookie、Token、请求正文、工具输入、Hook stdout/stderr
或 Hook 环境变量。

## 测试

- 协议：新全局/Project schema、旧配置兼容、关闭层 neutral。
- 纯策略：任一黑名单拒绝、每个非空白名单层必须通过、空白名单不限制。
- 网络：全局关闭绕过全部 HTTP 层；全局开启后组合全局和 Project 层。
- 工具：无 Project Agent 的全局审核；两层静态与两层 Hook 顺序；失败 fail-closed。
- UI：安全入口可达、连接页不再展示外部代理、Debian gate、全局和 Project 规则往返。
- 回归：旧 RPC/MCP 配置不丢失；旧 Project HTTP 策略继续生效。
