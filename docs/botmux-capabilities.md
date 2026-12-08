# Botmux 迁移功能使用与验收

本文件描述独立开发工作树中的实际入口，尚未合入、发布或安装到运行版。
用量分析、月度预算、等待细分和无进展提醒已通过各自完整规格与独立质量审查，
并完成 macOS/Linux 的相关 daemon、CLI、Provider/Manager 与物理账本验证。
安装版 App 本体验收尚未执行。

容量恢复正在补齐。原生回执、普通启动兼容与十二项职责抽离已修复并停止源码写入；
父级双端验证通过 632 项，另有两项原有 Windows 专用跳过。
原始常驻 webview 与 IME 测试在两端实际 Chromium 中各通过 21 项。
浏览器聚焦配置仅缩小原始测试文件选择，保持原断言、别名与测试设置；
原始全量依赖扫描启动失败日志保留。Linux 实测系统为 Ubuntu 26.10 ARM64，
使用 Playwright 官方 Ubuntu 24.04 ARM64 兼容二进制，不宣称该系统获得官方支持。

冻结检查器仍报告 268 个上游文件，超过硬上限 264，目标 100 和 overlay0 不变。
最终文件预算与阶段执行顺序正在独立复核，不能据现有测试宣称完整 R2a 通过。
R2b 持久化、R2c 传输、R2d App/飞书入口及其余迁移功能仍待完成。
完整 R2、全部 B01–B18 和双端安装版 App 验收均未完成。
完整范围和执行状态见
[迁移清单](superpowers/plans/2026-12-02-botmux-capabilities-checklist.md)。

## 用量与预算

CLI 统一入口为 `paseo tool usage`。本地命令直接读取指定主机 home 下的账本；
使用 `paseo tool --home <目录> usage ...` 指定目录，或设置 `PASEO_HOME`。
显式 `--home` 优先。所有下列命令默认输出 JSON。

```bash
paseo tool usage report \
  --from 2026-12-01T00:00:00Z \
  --to 2027-01-01T00:00:00Z \
  --group-by provider,model \
  --rank-by totalCostUsd \
  --rank-limit 10

paseo tool usage budget set --amount-usd 100 --thresholds 80,100
paseo tool usage budget get
paseo tool usage budget alerts
paseo tool usage budget clear
```

查询时间为 UTC，包含 `--from`，不包含 `--to`；也接受非负 epoch 毫秒。
`--provider`、`--model`、`--bot`、`--user`、`--workspace`、`--agent`、
`--session` 可组合筛选。`--group-by` 使用以下维度，最多七个且不能重复：

| 筛选参数      | 分组维度      |
| ------------- | ------------- |
| `--provider`  | `provider`    |
| `--model`     | `model`       |
| `--bot`       | `botId`       |
| `--user`      | `userId`      |
| `--workspace` | `workspaceId` |
| `--agent`     | `agentId`     |
| `--session`   | `sessionId`   |

会话排名支持 `totalCostUsd`、`inputTokens`、`outputTokens`、`calls`，
数量为 1–100，默认 10。报告包括日趋势、分组、排名、留存和来源覆盖。
调用次数统计框架调用尝试；它不表示模型服务的 HTTP 请求次数。
Token 和费用依据原生协议的可靠样本统计，累计快照按差额归一化。

报告保留最多 5000 行，`retention.retainedFrom` 表示现存数据起点；
它不保证历史完整。检查 `totals.coverage` 判断缺失 Token、未知价格、
仅主循环覆盖、未知原生范围和来源。费用分别展示账单口径与 Provider 估算；
未知来源或缺字段不能按实际零值解读。

预算使用 UTC 自然月，金额为正有限 USD 数值；最多 16 个不同的正百分比阈值。
默认阈值为 80 和 100；超过 100 的阈值也合法。预算属于提醒配置，不会事前硬停止
模型执行。清除配置保留费用累计与告警历史。读取历史不会认领或发送通知。
历史的 `pending` 表示待呈现意图，`presented` 表示完成呈现，
`unknown` 表示结果不确定；不确定投递不会自动重发。

既有 `ls`、`limit`、`unlimit` 仍为调用次数限额入口，参数与行为保持兼容。

App 入口为「设置 → 主机 → 用量」，直接路由为
`/settings/hosts/<serverId>/usage`。页面提供日期、归属、分组、排名及预算编辑，
保留原有 Provider 配额展示。旧主机未声明 `usageAnalytics` 时显示明确的不支持状态。

## 当前可执行验收

1. 使用隔离 home，在上述报告中选择有数据的 UTC 范围，检查 JSON 的 `from`、
   `to`、`groups`、`sessions`、`retention` 和 `totals.coverage`。
   加入已有模型或 Agent ID 筛选后，结果应仅包含对应归属。
2. 执行预算 set/get，读回相同金额与阈值；clear 后 `config` 应为 `null`，
   已有费用和历史保持可查询。输入负金额、重复阈值或无效日期应非零退出，
   stderr 为 JSON 错误。
3. 在统计页修改日期、归属及排名条件，实际请求和日趋势、分布、排名应随返回值更新；
   未观测字段显示未知，空报告显示无数据。切换主机不得呈现前一主机的迟到响应。
4. 主机侧实时边界已完成双端 daemon/WS 验证，完整通知及安装版 App 验收仍待完成：
   完整 U3 独立规格和质量审查已通过；接下来在两端安装并启动实际 App、隔离 daemon，
   核验页面外阈值越界仍有唯一认领，
   首次异步读取期间产生的新告警不会漏掉，主机与客户端时钟偏差不影响资格判断，
   连接前历史不因首次读取或重连被自动呈现，未知投递不重发。

已执行证据与未执行边界见
[U3 运行记录](superpowers/plans/2026-12-02-usage-u3-review.md)。
其余迁移功能按清单顺序实施后继续补入本使用说明。

## 等待状态与无进展提醒

开发版 CLI 的入口为 `paseo agent liveness`，连接指定主机后读取或修改
该 daemon 当前进程的配置：

```bash
paseo agent liveness --json --host <host:port>
paseo agent liveness --json --host <host:port> \
  --enable --inactivity-ms 120000 --check-interval-ms 1000
paseo agent liveness --json --host <host:port> --disable
paseo agent ls --json --host <host:port>
paseo agent inspect <agent-id> --json --host <host:port>
```

默认关闭提醒，无进展阈值为 120000 毫秒，检查间隔为 1000 毫秒。
两个时间参数必须是 1–86400000 的整数；启用和关闭开关不能同时使用。
配置属于 daemon 当前进程，重启后恢复启动配置。

列表 JSON 使用 `waitState`、`lastProgressAt` 和 `stalled`；
详情 JSON 使用 `WaitState`、`LastProgressAt` 和 `Stalled`。
没有对应观测时省略字段。等待状态中的 `reason` 表示 Provider、工具、
权限、问题或队列等待；Provider 的可选 `subtype` 区分启动、准备、
准入检查、容量与限额。容量与限额必须有当前轮次的原生结构化证据，
普通重试或长时间没有输出只保留普通等待。

App 入口为「设置 → 主机」中的 `Run liveness`，开启后点击
`Save liveness settings` 保存。旧主机没有 `runLiveness` 能力时不显示此设置。
会话等待指示器显示原因与持续时间，超过阈值时显示 `No new progress`。
权限或问题等待暂停提醒；收到当前轮次的新进展后清除停滞标记，
同一轮次再次停滞也不会发送第二次提醒。结束或取消后清除等待与进度状态。

配置读写已在双端各执行十次真实 CLI 操作；工具等待隔离及六个相关进度场景
已在双端实际 Provider/Manager 与受控原生子进程验证。
完整 R1 质量复审发现的两处 P2 已最小修复，原始复现用例在双端通过；
新十一项完整规格和独立完整质量复审均通过；安装版 App 与真实通知渠道验收待执行。
