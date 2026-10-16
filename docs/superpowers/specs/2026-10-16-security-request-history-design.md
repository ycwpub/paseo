# 安全请求历史设计

## 目标

为 Host 全局安全策略和 Project 安全策略增加可观察、可维护的请求历史：

- 分别展示外部代理请求类型和工具调用类型；
- 展示请求来源 Project、时间和安全判定；
- 从历史中的请求类型生成当前作用域的白名单或黑名单；
- 历史保留 30 天，自动清理过期数据；
- 支持选择多条历史记录并批量删除。

历史只记录安全边界判定需要的元数据，不记录请求内容或凭据。

## 请求类型

### 外部代理

HTTP 请求类型由以下字段组成：

```ts
interface SecurityHttpRequestType {
  kind: "http";
  method: string;
  protocol: "http" | "https";
  host: string;
  port: number;
  path: string;
}
```

方法转为大写，主机转为小写，端口补为协议默认端口，路径为空时使用 `/`。URL query、
hash、userinfo、请求头和请求体不进入请求类型或历史。

从历史加入名单时生成精确规则：方法、协议、主机、端口和路径都必须匹配。用户可在现有
规则编辑器中继续修改新规则。精确规则避免一次操作将同一主机的其他接口一起放行。

### 工具调用

工具请求类型由 Provider 和工具名组成：

```ts
interface SecurityToolRequestType {
  kind: "tool";
  provider: string;
  toolName: string;
}
```

从历史加入名单时生成精确 Provider 与工具名规则。工具输入、Hook 输入输出和环境变量
不进入历史。

## 历史记录

每次安全边界判定写入一条标准化记录：

```ts
interface SecurityRequestHistoryRecord {
  id: string;
  timestamp: string;
  projectId: string | null;
  projectName: string | null;
  workspaceId?: string;
  agentId?: string;
  kind: "external_proxy" | "tool_audit";
  requestType: SecurityHttpRequestType | SecurityToolRequestType;
  allowed: boolean;
  reason: string;
  matchedRuleId: string | null;
  deniedLayer: PermissionLayerId | null;
  durationMs: number;
}
```

同一物理请求在一个安全边界只写一条记录，不按参与判定的策略层拆成多条。记录保留最终
结果及拒绝层。Host 页面列出所有 Project 和无 Project Agent 的记录；Project 页面只返回
当前 Project 的记录。

`projectName` 是写入时的显示快照。Project 后续重命名不回写历史；界面优先使用当前
Project 目录中的名称，找不到时使用快照，最后回退到 Project ID。

## 存储与留存

新增统一 `SecurityRequestHistoryStore`，负责两类历史的规范化、原子写入、查询、清理和
删除。数据继续存放在 `$PASEO_HOME/audit/` 下的 JSONL 文件，以保持现有文件式持久化：

- `project-call-audit.jsonl`
- `project-tool-audit.jsonl`

Store 兼容读取缺少 `id` 或标准化 `requestType` 的旧记录。旧记录在读取时生成确定性的
兼容 ID 和请求类型；下一次写入或删除时按新格式原子重写。无法安全转换的损坏行被忽略。

留存规则：

1. 记录时间使用 UTC ISO 8601；
2. 追加、查询和删除前清理早于当前时间 30 天的记录；
3. 额外保留每类最多 20,000 条的硬上限，防止异常流量耗尽磁盘；
4. 删除按稳定记录 ID 执行，先写同目录临时文件，再原子替换；
5. 批量删除只删除请求中存在且属于当前请求作用域的 ID，返回实际删除数量。

请求类型汇总由当前留存期内历史按标准化请求类型聚合，不另建持久化文件。汇总包含请求
次数、最近请求时间、最近 Project 和最近判定。

## 协议与服务

新增可选 Host capability `securityRequestHistory`。新 App 连接不支持该能力的旧 daemon
时隐藏操作并提示升级 Host。

新增两个 RPC：

```text
security.request_history.list.request
security.request_history.list.response
security.request_history.delete.request
security.request_history.delete.response
```

查询参数包含：

- `scope`: `global` 或 `project`
- `projectId`: Project 作用域必填
- `kind`: `external_proxy` 或 `tool_audit`
- `cursor` 和 `limit`: 按时间倒序分页

删除参数包含：

- 与查询相同的作用域；
- `recordIds`: 非空、去重后的记录 ID 数组。

Server 在 Session 层校验 Project 存在性和作用域，调用 Store 后返回记录、请求类型汇总、
下一页游标、30 天留存信息和实际删除数量。新 schema 只增加新的消息类型，不收窄现有
消息或配置字段。

## 名单生成

名单生成保留在 App，复用现有 daemon 全局配置更新和 Project 配置保存流程，不增加重复
的策略写 RPC：

- Host 外部代理历史写入 `daemon.externalProxy.rules`；
- Host 工具历史写入 `daemon.toolAudit.rules`；
- Project 外部代理历史写入 `project.permissions.externalProxy.rules`；
- Project 工具历史写入 `project.permissions.toolAudit.rules`。

规则 ID 根据作用域、动作和请求类型生成可读前缀并附加短随机后缀。添加前按动作和完整
匹配条件检查重复；重复时提示该请求类型已在目标名单，不重复写入。

加入黑白名单是可失败操作。界面在提交期间禁用重复点击，成功后刷新策略和历史，失败时
保留可见错误。

## UI

全局安全页面在“全局外部代理”和“全局工具调用审核”下各增加：

1. **请求类型**：按类型聚合，显示类型、30 天次数、最近时间、最近 Project、最近结果，
   并提供“加入白名单”“加入黑名单”。
2. **请求历史**：显示请求类型、Project、时间、结果和原因；支持多选、全选当前页、批量
   删除、刷新和加载更多。

Project 安全设置复用同一组件，固定 Project 作用域并省略重复的 Project 列。Project
安全配置的主保存流程保持不变；从历史加入名单只更新页面 draft，用户仍通过 Project
配置页的保存动作统一落盘。Host 页面的一键加入名单继续使用现有“保存安全策略”动作，
避免历史操作绕过用户对全局配置的确认。

当对应策略关闭时仍展示历史和请求类型，便于先观察再配置；关闭策略不会阻止历史读取或
清理。无记录、加载、断开、请求失败和删除失败都有明确中文状态。

## 安全与隐私

- 不保存 URL query/hash、userinfo、HTTP headers/body；
- 不保存工具参数、Hook 输入输出、环境变量或凭据；
- Project 页面查询和删除均在 Server 再次按 `projectId` 约束，不能删除其他 Project
  的记录；
- Host 页面沿用现有已授权 Host Session，不增加外部 HTTP 管理接口；
- 历史中的允许结果只代表当时判定，不作为新的授权来源；
- 一键加入白名单默认精确匹配，不自动扩展到整个主机或 Provider。

## 测试

按 TDD 逐层覆盖：

- 协议：新 RPC、可选 capability、HTTP/工具请求类型判别联合；
- Store：脱敏和规范化、稳定 ID、旧记录兼容、30 天清理、硬上限、分页、Project
  过滤、原子批量删除；
- 执行链路：HTTP 与工具审核各写一条标准历史，包含正确 Project 和拒绝层；
- Session：全局/Project 查询、Project 不存在、跨 Project 删除保护和返回删除数量；
- App 模型：类型聚合、精确规则生成、重复检测、全局与 Project 目标字段；
- UI 回归：Host 与 Project 入口、请求类型动作、多选删除、加载/空/错误状态、能力
  gate；
- 仓库检查：相关 Vitest、全仓 lint/typecheck/format、上游文件预算、source overlay
  和 `git diff --check`。
