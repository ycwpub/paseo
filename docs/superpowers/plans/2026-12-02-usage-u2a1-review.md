# U2a1 原生统计核心审查记录

范围仅限内部 sample/cursor/accounting 核心。Provider、daemon 查询、CLI/App 分别属于
U2a2/a3、U2b、U3；本记录不代表 B01/B02 完整产品验收通过。

## 当前结论

- SPEC：PASS。完整核心审查发现的两个缺口及空样本边界均已修复、独立复审通过。
- QUALITY：PASS。完整质量审查的唯一 P2 已修复，独立复审通过。
- 定向回归：10 个文件共 140 项去重测试通过。末轮仅重跑直接受影响的两个文件，
  20 项规格与质量缺口回归及 13 项既有生命周期回归，共 33 项通过。
- server types、相关文件 npm lint/format/formatcheck、diff check 通过。
- 双端物理核心验证通过；源码及证据边界见运行验收计划。
- 未提交、合入、推送、发布、操作 6767 或发送真实外部通知。

## 独立审查发现与修复

| 缺口                                               | 修复                                                                             | 回归证据                                                                                                                |
| -------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Manager 在 accounting 冻结前保存 Provider 可变引用 | 在 Manager 首次暂存及异步排队之前调用统一 sample 快照 helper；共享入口仅两行接线 | 实际 Manager 的 pending、steer、异步队列三个边界；嵌套 sample 5→999，最终只计 5；getter 异常降为未知，UI usage 引用保持 |
| failed/stop 缺最终 sample 仍声称完整覆盖           | 缺可靠当前轮次终态 sample 时保留中间贡献并标 unknown                             | 正常终态、failed、stop；可靠 staged final、旧 turn/session、无效样本、非调用准入退款                                    |
| 空 observations 数组被当作可靠终态                 | 可靠终态要求非空；正常终态同样将空 sample 标 unknown                             | 三条结束路径的空 sample 先失败再通过，贡献与月费用仍为 5                                                                |

质量审查复现的普通终态 session 校验缺口已修复：冻结 expected turn/session，
在普通终态同样复用可靠性判定。associated 回归确认合法费用 0.5 后，
foreign-session final 不入账，最终 completed、费用和预算仍为 0.5、覆盖为 unknown；
后续 matching final 不改写已结束调用。

核心持久 schema 保持 v1，新字段可选。cursor 与调用贡献共用原账本锁和事务。
各来源的价格段保留实际来源，unknown 估算不进入已定价费用与月预算。
来源、基线和覆盖缺口随账本保存；不能根据 UI context 快照补计费用。

## 日志索引

- 核心：`/tmp/paseo-botmux-u2a1-{red,green,types,lint}.log`。
- 首轮规格修复：`/tmp/paseo-botmux-u2a1-spec-fix-{red,green,types,lint}.log`。
- 直接受影响的既有生命周期回归：
  `/tmp/paseo-botmux-u2a1-spec-fix-existing-accounting.log`。
- 空样本修复：`/tmp/paseo-botmux-u2a1-empty-fix-{red,green,types,lint}.log`。
- 普通终态 session 修复：`/tmp/paseo-botmux-u2a1-quality-fix-{red,green,types,lint}.log`。
- macOS/Linux 物理账本：`/tmp/paseo-botmux-{macos,linux}-native-accounting.log`。
- 完整工作树预算：`/tmp/paseo-botmux-u2a1-dirty-budget.log`，仍为 270，硬上限 264。

上述日志已读取；保留旧失败输出。未因新任务开始重跑无关绿测试。
物理探针只加载 ledger/normalizer，规格修复未改这些文件，因此不重复探针。
