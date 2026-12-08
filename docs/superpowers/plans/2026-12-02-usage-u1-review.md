# U1 独立审查与验证记录

状态：**SPEC PASS、QUALITY PASS，仅限 U1 核心**。
U2a1 已由新的唯一源码写入者实施。Provider、daemon 查询和 CLI/App 尚未接通，
B01/B02 仍待产品验收。

审查读取实际源码、测试、完整日志及物理 JSON，不以实现者报告替代证据，
没有重复运行已经报告通过的测试套件。所有问题均经过失败回归、实现修复、
定向验证与独立复审。

## 已修复的问题

| 问题                                    | 最终行为                                                                                                        |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 同月更改预算时阈值 tombstone 无数量上限 | 配置时核验本周期阈值并集，最多 512；拒绝超限配置，普通用量写入继续，保留跨配置去重证据。                        |
| rejected admission 混入调用数           | 查询标识 `invocation-ledger-attempts`，显示状态分布和 acceptedCalls；不把接纳宣称为 Provider 已执行。           |
| 月费用缺失贡献零且没有覆盖信息          | 同事务持久化 priced/unpriced/unknown 覆盖，按调用贡献差额修正，明细淘汰后保留；旧记录不足时标不完整。           |
| 跨月结束的调用漏报起始月阈值            | 费用归属开始时的 UTC 周期；每个保留周期保存适用策略，新月份配置不追溯覆盖旧周期。                               |
| 精确达到阈值时浮点比较漏报              | 最短十进制精确交叉相乘、零 epsilon，支持相等、刚低于和有效极值。                                                |
| 多调用累计和费用修正产生浮点残差        | 固定 exponent -324 的整数金额、coefficient 字符串最多 1024 位；公开 number 仅为投影，精确持久值驱动累计和阈值。 |
| 旧账本缺少精确金额元数据                | 从已经累计的旧总额初始化一次并标历史覆盖不完整；不重新累计留存行，不因重读发生漂移。                            |

既有次数额度、锁、admission refund、终态及重复 finish 行为保留。
U1 实际文件为 `usage-analytics.ts/test`、`monthly-budget.ts/test`、
`invocation-ledger.ts`。

## 定向验证

回归从 39 项经规格修复到 47 项、质量修复到 67 项、精确累计修复到 80 项。
最终 80/80 通过，server typecheck、相关文件 lint/format/diff check 通过。
末轮规格和质量审查都读取五个实际文件及完整验证日志，无当前契约阻塞。

日志保留完整 stdout/stderr：

- 初始实现：`/tmp/paseo-botmux-u1-{red,green,types}.log`。
- 规格修复：`/tmp/paseo-botmux-u1-fix-{red,green,types,lint}.log`。
- 质量修复：`/tmp/paseo-botmux-u1-quality-fix-{red,green,types,lint}.log`。
- 精确累计：`/tmp/paseo-botmux-u1-exact-fix-{red,green,types,lint}.log`。

## 双端物理证据

macOS/Linux 每端实际写入 100 笔 0.29，重开账本得到 29 并触发 29% 告警；
单笔修正后合计 100，全部修正到零后物理
`actualCostUsdExact.coefficient` 为字符串 `"0"`。
8 个独立 OS 子进程竞争同一告警，恰好一次认领成功；认领后子进程 exit 76，
持久状态为 unknown，重开 Ledger 后不能重新认领。
文件权限 0600、目录 0700，外部通知为零。

脚本 `/tmp/paseo-botmux-budget-process-probe.mjs`；
完整日志 `/tmp/paseo-botmux-{macos,linux}-budget-process.log`。
这验证了核心持久化与并发语义；完整产品验收按
`2026-12-02-migration-runtime-acceptance.md` 执行。

未提交、合入、推送、发布或重启 6767 daemon。
