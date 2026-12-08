# U2a3a Codex 接线与评审证据

当前状态：三项 SPEC 问题及真实 Manager 迟到终态边界已修复，修复实现者停止写入。
第二轮独立 SPEC 发现的两项恢复 P1 及 cleanup fixture 分类冲突已修复，写入者停止并关闭。
新增双端三项恢复竞态 RPC 探针及 Manager 取消重载通过；全新 SPEC 另发现两个 P1，
第三轮唯一写入者已 STOP 并关闭，新增双端四类竞态及 Manager 自然退出实测通过；
相关夹具仍有 3 项失败，独立核查及实际 Codex 确认手动压缩兼容性回归，
独立压缩操作及真实连接夹具已修复，258 项相关门禁、双端 16 条记录及全新 SPEC271 通过；
全新 QUALITY 又发现同一 logical turn 连续恢复的操作归属缺口，Q1 修复已 STOP/CLOSED；
最终源码双端新增 6 项与受影响兼容 16 项均通过，全新 SPEC 和 QUALITY 均 PASS；
Codex 源码切片闭环通过，下一唯一写入者已开始 ACP 接线。
上一轮双端六项 accounting 探针及原生物理记录核验保留为历史证据；
本轮仅重跑直接受影响的定向门禁与新增恢复探针。
这不是 B01/B02 产品入口或全范围迁移完成的声明。

## 实现范围

最终 8 个文件：Codex Provider、独立 native accounting helper 及两个测试文件，
sample schema、normalizer、invocation accounting 持久入口和既有 process-exit fixture。
invocation accounting 之前已有 U2a1/U2a2 改动，本轮仅接纳 auxiliary-only 原生证据。
没有改动 Pi/OMP/Claude、生产配置或冻结 checker。process-exit fixture 改动用于确定性恢复注入。

原生计数来自`tokenUsage.total`，旧 UI 的`last/context`口径保留。
只有实际新建 thread 边界允许零基线；恢复、加载、重连、回滚、压缩及缺失终态
保留未知前缀。本轮内首个未知快照与后续可信快照均保留，
使只消费终态事件的账本仍能计算可靠差额。
`reasoningOutputTokens/totalTokens`作为独立辅助证据持久保留，不加入输入、输出或费用。

## 实现者定向门禁

- 43 项新测试：31 项真实 Provider 边界、12 项 helper 边界。
- 7 个会计文件 107 项通过；5 个 Provider 文件 317 项通过、1 项明确跳过。
- 424 项去重测试通过。未跳过的 Provider 门禁仍有 1 项失败，不将其记为整体通过。
- server types、7 文件 lint/format、diff check 通过。

完整命令、退出码和文件归属：
`/tmp/paseo-botmux-u2a3-codex-writer-handoff.log`。
最终原始日志：
`/tmp/paseo-botmux-u2a3-codex-gate-accounting-final.log`、
`/tmp/paseo-botmux-u2a3-codex-gate-provider-final.log`、
`/tmp/paseo-botmux-u2a3-codex-gate-provider-bounded.log`、
`/tmp/paseo-botmux-u2a3-codex-gate-types-final.log`、
`/tmp/paseo-botmux-u2a3-codex-gate-lint-final.log`、
`/tmp/paseo-botmux-u2a3-codex-gate-format-final.log`和
`/tmp/paseo-botmux-u2a3-codex-gate-diff-final.log`。
红灯日志保留，其中终态-only 恢复差额从缺失修复为 20，
压缩场景从误计 105 修复为 15。

## 基线失败的独立核验

失败用例为`replacement self-heals when Codex reports that the tracked turn is already idle`。
既有`ProcessExitCodexClient`只覆盖 createSession，Manager reload 调用继承的
resumeSession，结果把 fixture 的`thread-1`交给实际安装的 Codex。
原生拒绝：`Failed to resume Codex thread thread-1: invalid session id`。

父级已从未改动 HEAD `d13b839ceeb79207edd924ea2f58675f7ae2ba36`
导出干净副本，使用同一依赖和独立空 CODEX_HOME，仅运行该用例。
实际 exit1，错误与本轮完全一致，证明它在本轮接线前已经存在。
没有覆盖当前源码、修改 Git index、创建提交或读取现有原生凭据。
脚本`/tmp/paseo-botmux-codex-baseline-check.py`；
完整输出`/tmp/paseo-botmux-u2a3-codex-baseline-self-heal.log`；
副本路径、SHA、命令及退出码在同名前缀`.json`。

后续修复该 fixture 的恢复连接注入，使未跳过的门禁也能验证真实 Manager 恢复边界；
不通过修改原生 ID 校验或产品协议来让虚构 fixture 通过。

## 下一步

1. 修复旧恢复所有异步边界的归属及 cleanup adapter 分类，定向回归。
2. 对最终内容完成全新独立 SPEC，随后全新独立 QUALITY；通过后再进入 ACP、OpenCode、daemon 查询和 CLI/App 产品入口。
3. 各后续切片分别完成两阶段评审及对应双端运行验收。

## 首轮独立 SPEC：FAIL

三项均有实际 Provider 或 Manager 边界复现，不能以已有 107 项定向通过代替修复。

1. P1：A 在 native ID 确定前失败，迟到的 A `turn/started`可按到达时的 active logical
   turn 错误认领 B。B 自己的响应 ID 被拒，其 100→105 差额丢失。
   日志`/tmp/paseo-botmux-u2a3-codex-spec-late-start-verified.log`。
2. P1：128 项 retired ID 上限静默淘汰旧 ID，129 轮后重放 native-0 可将 9000 与 129 的差额
   8871 错误计入下一轮，且 coverage 为 complete。
   日志`/tmp/paseo-botmux-u2a3-codex-spec-provider-overflow.log`。
3. P2：afterStart 后的 auxiliary-only 终态通过 nonempty-token 分类降 coverage，
   但未持久化实际 reasoningOutputTokens=2 及 totalTokens=14。
   日志`/tmp/paseo-botmux-u2a3-codex-spec-aux-terminal-verified.log`。

既有实现者已结束，followup 被工具明确拒绝；新修复实现者接替为唯一源码写入者。
未同时启动第二位写入者或下一 Provider 任务。

## 修复前双端 accounting 与物理核验

macOS 和 Linux 均实际执行 Provider 协议子进程及已安装 Codex0.169.0；
模型响应来自 loopback SSE fixture，没有真实模型推理或平台外发。
两端协议子进程 4 轮终态输入/输出为 25、25、5、25，恢复首轮 unknownCoverage=true，
cache read/write 为 5、5、1、5；重复 sample 没有重复累计，两个 child 均已回收。
两端真实 Codex 经实际 Provider 的新建两轮为 input10/10、output4/4、cacheRead3/3，
关闭恢复第三轮保留未知前缀，没有把累计 30 计入本轮。
所有 Paseo 账本均物理读取并验证 0600，reasoning/total 辅助证据持久保留，USD 费用缺省。

原始日志：
`/tmp/paseo-botmux-u2a3-codex-macos-accounting-fixture.log`、
`/tmp/paseo-botmux-u2a3-codex-macos-accounting-native.log`、
`/tmp/paseo-botmux-u2a3-codex-linux-accounting.log`。
原生 rollout 进一步核验为每轮 input10/10/10、thread 累计 10/20/30、
reasoning 每轮 1、total 累计 14/28/42，三个 native turn ID 与 task_complete 对应。
日志`/tmp/paseo-botmux-u2a3-codex-{macos,linux}-native-artifacts.log`。
上述结果证明正常与恢复探针通过，不覆盖首轮 SPEC 发现的三项边界，不构成最终验收。

## 修复实现者最终门禁

修复写入者仅改动 5 个源/测试文件，HEAD 保持 d13b839ce。
最终 433 项去重测试通过：5 个 Provider 文件 318 项，没有跳过或排除；
7 个 accounting 文件 115 项。Codex 自身 51 项覆盖为 39 项 Provider、12 项 helper。
server types、5 文件 lint/format 和 diff check 通过。
完整交付与红灯、修复及最终门禁命令在
`/tmp/paseo-botmux-u2a3-codex-repair-handoff.log`。

捕获实际 turn/start 请求，以响应 ID 裁定待确认事件，缓冲上限 64。
未识别失败请求及 128 项 retired ID 饱和后停止仅靠通知认领，保留未知前缀；
合法响应绑定后的可靠差额仍可统计。无归属的迟到终态不结束新轮次。
afterStart 后的辅助终态先标记未知覆盖，再持久化实际 reasoning/total。
既有 process-exit fixture 通过保留 thread handle 的 replacement fake connection 恢复，
真实 Manager 自愈断言接通，不改变产品 native ID 校验。

扩展 9 文件探索门禁在`agent-manager-cleanup.test.ts`失败，
期望 fixture input5/output1，实际没有 usage。
实现者指出其注入 accountingSample 时保留 context-only 分类。
尚无该冲突的独立基线复现，不将它称作已证明的旧问题；
日志`/tmp/paseo-botmux-u2a3-codex-repair-gate-accounting-1.log`，
由本轮独立 SPEC 核验，433 项统计不包含该失败门禁。

## 修复后双端六项 accounting 验收

| 场景                                     | macOS ARM64                                                          | Linux ARM64 |
| ---------------------------------------- | -------------------------------------------------------------------- | ----------- |
| 协议 Provider，两轮后恢复再两轮          | input/output25、25、5、25；恢复首轮未知                              | 同左        |
| 实际安装 Codex0.169 经 Provider          | 新建两轮 input10/10、output4/4、cache3/3；恢复第三轮无确定用量且未知 | 同左        |
| 真实 Manager，仅消费终态 Token           | 两轮 input/output25/25，正常 afterStart 后落盘                       | 同左        |
| 真实 Manager，仅消费辅助终态             | 两轮 reasoning2/total14，usage 缺省、覆盖未知，落盘保留              | 同左        |
| 未识别失败 A，迟到 A9000 与合法 B100→105 | 未接纳 A9000；B 差额 5，覆盖未知                                     | 同左        |
| 129 轮后重放首轮 9000                    | 不计 8871；下一轮确定用量缺省、覆盖未知                              | 同左        |

两端全部 Paseo 账本物理读取为 0600，重复 sample 不重计，
协议子进程回收已检查。实际原生 rollout 重新核验：
每轮 input10/10/10、thread 累计 10/20/30、reasoning 每轮 1、total 累计 14/28/42，
native turn ID 与最终文本对应。
原生 rollout 自身 Mac0644/Linux0664，与 Paseo 账本权限分别记录。
模型回答来自 loopback Responses SSE 服务，没有远端模型推理或 App 产品验收。

汇总`/tmp/paseo-botmux-u2a3-codex-final-accounting-summary.jsonl`；
macOS 原始日志`/tmp/paseo-botmux-u2a3-codex-final-macos-{protocol,native-2,manager-tokens,manager-auxiliary,late-start,overflow}.log`；
Linux 原始日志`/tmp/paseo-botmux-u2a3-codex-final-linux-accounting.log`；
物理原生验证`/tmp/paseo-botmux-u2a3-codex-final-{macos,linux}-native-artifacts.log`。
初次 macOS 原生探针误用未安装的 binary 路径，失败日志
`/tmp/paseo-botmux-u2a3-codex-final-macos-native.log`保留；
按实际 command-v 路径`/Users/bytedance/.local/bin/codex`重跑后通过。
这属于父级探针路径错误，没有修改产品代码适配。

## 全新 SPEC：FAIL，恢复竞态修复中

独立审查完整记录`/tmp/paseo-botmux-u2a3-codex-final-spec-review.log`。
再次核验 433 项既有门禁通过，但生产 Provider 公共 API 的两个新边界复现失败：

1. P1：A 的 max-output 恢复 turn/start 仍在等待，public interrupt/already-idle 后 B 以
   响应 native ID 启动并收到 100。旧 A 恢复请求拒绝，catch 误发带 B ID 与 100 sample 的
   turn_failed 并清掉 B，后续 105 丢失。必须在恢复首个 await 前捕获归属，
   对 catch 的 compaction、terminal、abandon 和 reset 全部验证同一归属。
2. P1：A 等待压缩时已被放弃、B 启动。旧 A thread/compacted 到达后读取当前 B ID，
   发送第三个 A continuation 请求并绑定 B。必须保留原归属，
   每次 await 后核验，不重新认领当前 foreground。
3. P2，仅测试 adapter：cleanup fixture 注入统计 sample 同时保留 context-only。
   独立干净基线 7 项通过，当前版本失败，独立副本仅清掉该标记后 7 项通过。
   修正测试 adapter 分类，不放松产品 context-only 排除。

原始复现`/tmp/paseo-botmux-u2a3-codex-final-spec-recovery-{rejected,compaction}-explicit.log`；
cleanup baseline/current/adapter 日志均在同一 final-spec 前缀下。
新唯一修复写入者已启动，旧实现者与 SPEC 审查者均已结束并关闭。
父级新增`/tmp/paseo-botmux-codex-recovery-process.mjs`和对应真实 RPC 子进程 fixture，
覆盖 late-rejection、late-success、late-compaction，语法检查及 Linux 上传通过，
尚未运行。待修复停止后执行，并重新完成全新 SPEC、QUALITY。

## 第二轮恢复修复及双端实测

写入者正式 STOP 并关闭，精确修改 3 个文件：Codex Provider、独立 Provider accounting 测试、
post-start cleanup 测试 adapter。没有改动共享 schema/normalizer/Manager 或父级探针。
完整交付`/tmp/paseo-botmux-u2a3-codex-recovery-repair-handoff.log`。

捕获原 client/thread/acquisition/logical turn 及唯一 recovery owner，
所有恢复 await、catch、压缩 waiter 及旧 transport 回调均验证原归属；
拥有的终态/interrupt/close/reacquire 取消自己的 waiter，B 不继承 A 的压缩等待。
cleanup adapter 注入统计 sample 时明确清掉 context-only，产品排除逻辑保留。
新增 9 项公共 Provider 回归，含迟到成功、拒绝、压缩 notification/item/request 失败、
transport 置换、关闭及拥有的终态取消 waiter 后 B 再次恢复。

本轮 222 项去重通过：accounting/cleanup57 项、lifecycle140 项均零跳过；
受影响 recovery25 项按名称筛选，153 项无关测试未运行，不能称本轮全 Provider 门禁。
types、3 文件 lint/format、diff check 通过，父级重新核对 3 个 source SHA256 与交付一致。
此前 433 项全门禁只保留为上一轮历史记录，不叠加重复计数。

| 新场景             | macOS ARM64                                 | Linux ARM64 |
| ------------------ | ------------------------------------------- | ----------- |
| A 恢复请求迟到拒绝 | B 一次 completed，100→105 差额 5，unknown   | 同左        |
| A 恢复请求迟到成功 | B 一次 completed，100→105 差额 5，unknown   | 同左        |
| A 压缩完成迟到     | 仅 A/B 两个 native start，B 差额 5，unknown | 同左        |

三模式使用实际 Provider、真实 JSON-RPC 子进程、公共 interrupt/already-idle；
拒绝/成功模式各 3 次 native start，压缩模式 2 次，没有 A 续跑污染 B。
重复终态 sample 不重复计数，全部账本重开及物理 JSON 一致、权限 0600、child 回收。
六条独立成功记录经严格 parser 核验，汇总
`/tmp/paseo-botmux-u2a3-codex-recovery-summary.jsonl`；
原始 Mac 日志`/tmp/paseo-botmux-u2a3-codex-recovery-macos-{late-rejection,late-success,late-compaction}.log`，
Linux 日志`/tmp/paseo-botmux-u2a3-codex-recovery-linux.log`。
不含远端推理、Manager 取消/reload 或 App 产品验收。
全新 SPEC `usage_u2a3_codex_recovery_spec`已启动，QUALITY 仅在 SPEC PASS 后启动。
没有 native turn ID 的旧协议压缩通知无法凭到达时间证明 A/B 归属，
保留兼容路径并由独立审查判断边界，不声称已取得缺失的协议身份。

## 第三轮 SPEC：FAIL，新的明确边界

完整独立审查`/tmp/paseo-botmux-u2a3-codex-recovery-spec-review.log`。
原始两个复现与 82 项直接相关门禁通过，但新增四个行为场景失败：

1. 成功 public interrupt 收到{}确认、终态未到时，没有取消 automatic recovery，
   之后 A 压缩完成仍发起续跑。必须在成功中断边界使原 owner 失效，
   延迟 A 确认或 already-idle 异常不能清除 B 的新 owner。
2. 旧 A 恢复响应的显式 native ID 不曾绑定，随后其压缩 notification/item 通过 null 或
   当前 foreground 兼容路由进入 B，丢失 B 的 100→105 差额；B 正在等待自己压缩时，
   旧 ID 还会结束 B 的 waiter 提前续跑。显式陌生 ID 不能作为当前 owner 证据。
   genuine B 完成/请求拒绝继续工作，匿名旧协议兼容路径另行保留。

七个独立 scratch 定义对应四种失败行为，重复验证不增加统计；
真实生产 Provider 公共 API，无私有状态改动。
第三轮唯一修复写入者`usage_u2a3_codex_recovery_edges_repair`已启动，
任务`/tmp/paseo-botmux-codex-recovery-edges-repair-task.txt`。
不将旧探针通过作为这四种新场景通过。

父级新增真实 Manager 取消/reload/恢复 B 探针，两端已 exit0：
A canceled 保留 input10、unknown；B completed 差额 5、unknown；
同 native thread、不同 invocationId 及 scopeId，两代 logical turn 字符串均为 codex-turn-0。
两个 child 回收、actual thread/resume、physical0600，未发出 stale marker。
日志`/tmp/paseo-botmux-u2a3-codex-recovery-macos-manager-3.log`、
`/tmp/paseo-botmux-u2a3-codex-recovery-linux-manager.log`。
首两次 Mac 失败为父级假设错误：Manager 不重复外发同逻辑 turn_started，
跨新 client 的 turn 字符串不保证全局唯一。修正探针，未改产品行为。

该 Manager 探针输出成功后仍存活超过 30 秒直到旧 RPC 超时。
当前与基线 app-server-transport.dispose 均不清理 pending timer，而 unexpected termination
因 disposed=true 跳过；这是已核对基线的既有问题。
第三轮允许先以 public request→dispose 产生红灯，再作最小 pending 清理；
不将其归为本次变更引入的 P1。所有新增父级边界探针待第三轮 STOP 后运行。

父级已独立完成四模式探针及 Linux 上传，尚未运行：
`/tmp/paseo-botmux-codex-recovery-edges-{process,fixture}.mjs`。
成功中断模式保留无终态并要求 nativeStarts=1；
notification/item 模式让旧 A 请求真实返回此前陌生的 native-A-recovery，
要求 B 的 100→105 差额 5、没有压缩完成副作用；
waiter 模式要求 B 自己完成压缩前 nativeStarts=3、完成后为 4。
各模式都会验证真实 child 回收及物理账本 0600。
`/tmp/paseo-botmux-bounded-process.mjs`额外要求 Manager 取消/reload 进程
在 12 秒内自然 exit0，不通过降低产品 RPC 超时绕过清理。
新 SPEC 任务已准备，待第三轮 STOP 及父级实测后独立审查。

## 第三轮修复交接与新的双端证据

第三轮写入者已 STOP 并关闭，仅改动 Provider、owned Provider accounting 测试、
native transport 及其配对测试四个文件；HEAD 仍为 d13b839ce。
交接`/tmp/paseo-botmux-u2a3-codex-recovery-edges-repair-handoff.log`；
父级重新核对四个 SHA256 和冻结 checker，均与交接一致。

成功中断按请求发出前捕获的 recovery 对象取消 waiter，延迟 A 确认或 already-idle
不得清除 B。显式压缩 ID 必须已由实际 native acquisition/launch 绑定原 owner，
在通知派发前阻止陌生 ID 的 UI、压缩和 accounting 副作用。匿名旧协议路径单独保留。
native dispose 在关闭 child 前清理 pending RPC 与 timer，正常意图关闭不发送意外退出回调。

第三轮 85 项 owned/lifecycle 门禁及 7 项 capability 筛选通过；types/lint/format/diff 通过。
另有 3 项实际失败：两个 idle 显式压缩夹具、一个 command-terminal recovering 夹具。
直接相关 238 项中有 43 项未执行到，153 项无关 Provider 测试未运行；
不将交接中的 192 项去重通过记为全部门禁通过。
父级独立只读核查这些夹具是否缺少真实 acquisition，及手动压缩是否存在产品兼容问题。
冻结预算 275/264 仍失败，最终职责抽离尚未实施，不能把预算记为通过。

| 本轮新场景                                | macOS ARM64                                                      | Linux ARM64                       |
| ----------------------------------------- | ---------------------------------------------------------------- | --------------------------------- |
| 成功中断确认且无终态，A 迟到压缩          | nativeStarts1，无压缩副作用                                      | 同左                              |
| 旧 A 请求返回陌生 ID，迟到 notification   | nativeStarts3，B 差额 5/unknown，无压缩副作用                    | 同左                              |
| 旧 A 请求返回陌生 ID，迟到 canonical item | nativeStarts3，B 差额 5/unknown，无压缩副作用                    | 同左                              |
| 旧 A 显式 ID 不能结束 B 自己的 waiter     | B 完成前 starts3，之后 4；B 差额 5/unknown，仅一条拥有的压缩完成 | 同左                              |
| 实际 Manager 取消、reload 及进程自然退出  | A canceled10/unknown、B completed5/unknown；自然 exit0 为 2659ms | A10/B5 同左；自然 exit0 为 2510ms |

全部 Paseo 账本物理重读一致、权限 0600，重复终态不重计，真实子进程已回收；
Manager 两轮 invocationId 及 native scope 不同、恢复相同 native thread。
自然退出上限 12 秒，没有降低产品 RPC timeout。十条记录经父级严格 parser 核验。
探针使用真实 Provider/Manager 和本地协议子进程，不含远端模型推理或 App 产品验收。

汇总`/tmp/paseo-botmux-u2a3-codex-recovery-edges-summary.jsonl`；
macOS 完整原始日志`/tmp/paseo-botmux-u2a3-codex-recovery-edges-macos-{accepted-interrupt,unknown-notification,unknown-item,unknown-waiter,manager}.log`；
Linux 完整原始日志`/tmp/paseo-botmux-u2a3-codex-recovery-edges-linux.log`。
全新 SPEC 必须等相关兼容失败解决后启动，QUALITY 必须等 SPEC PASS 后启动。

## 手动压缩兼容性调查及实际原生红灯

独立只读调查`/tmp/paseo-botmux-u2a3-codex-compaction-fixture-contract.log`已结束并关闭。
command-terminal 夹具没有实际 native acquisition，需要补真实连接；
两个 idle 显式 ID 夹具同样无真实连接，但仅补连接仍不能解决手动压缩：
新 compactionNativeOwner 要求 active logical 非空，空闲手动压缩没有对应归属。
不能以改成匿名载荷或删除事件断言规避。

父级用本机实际 Codex0.169.0、实际 Provider 及公共
`tryHandleOutOfBand('/compact').run`独立复现。正常推理完成后，手动压缩产生新的 native
turn/started，canonical contextCompaction item started/completed 携带同一显式 thread/turn，
最后 turn/completed；第二个 loopback Responses 请求及物理 rollout 的 compacted 记录都存在。
Paseo 却只发 start/usage/terminal，没有压缩 timeline；断言红灯 exit1。
完整日志`/tmp/paseo-botmux-u2a3-codex-manual-native-red.log`；
原生隔离目录`/var/folders/j0/3svhxlh94ybcby749y5h0ykm0000gn/T/paseo-codex-manual-native-NNhT9m`，
`native-provider.log`保留实际 raw 事件。没有远端模型推理。
本次没有观察 compact RPC 返回 turn ID，不发明不存在的协议字段。

唯一源码写入者`usage_u2a3_codex_compaction_compatibility`已启动。
完整任务`/tmp/paseo-botmux-codex-compaction-compatibility-task.txt`：
仅 Provider、owned accounting 测试、两个 idle 夹具和 command-terminal 恢复夹具四个文件。
手动压缩需独立且可证明的操作归属，不能伪造计费用量 logical turn；
所有旧 A/新 B、显式陌生 ID、successACK、pendingdispose 保护继续保留。
旧 fixture 保留 idle、双通道去重、连续压缩和全部时序断言。

父级另准备并语法检查、上传 Linux，尚未运行：
`/tmp/paseo-botmux-codex-manual-{fixture,process}.mjs`覆盖连续两次手动压缩和迟到旧 ACK；
每模式真实 JSONRPC child、正常 A10/B 差额 5、Bunknown、物理 0600、child 回收。
`/tmp/paseo-botmux-codex-manual-native-process.mjs`已加强为两次连续实际 Codex 压缩，
每次物理 compacted 与唯一 completed timeline 对应。原始单次红灯日志未覆盖。
Linux wrapper`/tmp/paseo-botmux-linux-codex-manual.sh`，
实际已核验 Codex 路径`/home/bytedance.guest/paseo-botmux-native/node_modules/.bin/codex`。
新探针均等唯一写入者 STOP 后运行，再执行全新 SPEC 及 QUALITY。

## 手动压缩修复停止及最终双端复测

唯一写入者已 STOP 并关闭，仅四个授权文件变动。独立手动压缩操作捕获
client/thread/acquisition 及启动资格，实际新的 native turn/started 建立归属；
没有发明 compact 响应字段、空闲计费 logical turn 或陌生显式 ID 回退。
三个既有夹具失败已消除，保留 idle、双通道去重、两次独立压缩、
canonical/legacy 及五个到达阶段的全部断言。
最后 258 项去重相关测试通过，0 项当前失败或相关未执行；
server types、四文件 lint/format 及 diff check 通过。完整交接
`/tmp/paseo-botmux-u2a3-codex-compaction-compatibility-handoff.log`。

父级核对最终四文件哈希，两端 Provider 同为
`a5cb78eba23fcfc780ac7c0b0e0bf212ae34b76598cb24eb7f350a5e1adda195`，
native transport 哈希未变。最终源码双端 16 条运行记录经严格 parser 通过：

| 场景                        | macOS ARM64                                        | Linux ARM64  |
| --------------------------- | -------------------------------------------------- | ------------ |
| 四类恢复竞态                | starts1/3/3/4；B 差额 5；陌生 ID 无副作用          | 同左         |
| Manager 取消/reload         | A10/B5；不同 invocation/scope；自然 exit0，2690ms  | 同左，2484ms |
| 手动连续/被新轮取代         | A10/B5；完成记录 2/0；Bunknown                     | 同左         |
| 实际 Codex 连续两次手动压缩 | 物理 compacted2；每次 timeline1、accountingSample0 | 同左         |

汇总`/tmp/paseo-botmux-u2a3-codex-compaction-compatibility-summary.jsonl`；
原始日志同前缀的`macos-{accepted-interrupt,unknown-notification,unknown-item,unknown-waiter,manager,manual-consecutive,manual-displaced,native}.log`
及`linux-{edges,manual}.log`。真实 Provider/Manager 子进程、Paseo 账本 0600 及重复安全均核验。
原生 Codex rollout 权限实际为 macOS0644、Linux0664，隔离 home 为 0700；
原生文件权限与 Paseo 账本权限分别记录，没有混称。
实际 CLI 使用本地 Responses SSE，未做远端模型推理或 App 产品验收。

手动压缩归属保留明确边界：未识别启动最多 64，观察 ID 及墓碑最多 128，
操作证据 TTL60 秒；无法解除的旧启动歧义保守拒绝归属，
只有实际 client 更换可重置，same-client reacquisition 不重置。
全新 SPEC 已 STOP/CLOSED 并 PASS，QUALITY 审查中。冻结预算最近 275/264 仍失败；
ACP/OpenCode 及剩余功能未完成，不能据此宣布迁移完成。

## 全新规格复核通过

独立 SPEC 实际执行 271 项去重测试：复现最终写入者 258 项相关定义，
另有此前 7 项、第二轮 2 项及 4 项新的公共手动操作边界定义。
新增边界覆盖启动资格冻结、same-client rewind 保留旧启动歧义、
未识别及已识别操作的 TTL 过期。零当前失败或要求执行而未执行的用例；
筛选之外 153 项无关定义未运行，不宣称全套 Provider 通过。
规格审查独立读取 16 条双端原始记录，复核物理账本及本机原生 rollout，
Linux 物理文件和源码传输仍明确归因于父级证据。
源码、基线和哈希未变化；完整报告
`/tmp/paseo-botmux-u2a3-codex-recovery-edges-spec-review.log`。
静态门禁引用最终写入者原始日志，审查独立 diff check 通过。
本轮没有产品 App、远端模型或外部消息验收。
全新 QUALITY 已停止并 FAIL；ACP 须等修复后的全新 SPEC、QUALITY PASS 才启动。

## 全新质量复核：Q1 连续恢复归属缺口

完整报告`/tmp/paseo-botmux-u2a3-codex-recovery-edges-quality-review.log`。
旧 native1 的 compaction owner 仍只校验 client/thread/acquisition/logical，
同一 logical turn 的 native2 再次 max-output 恢复时，旧 native1 的
`thread/compacted`或 canonical `item/completed`会通过归属检查，
释放第二次恢复 waiter，提前发出 native3，并额外发出一条旧压缩完成记录。
原始第一轮 started/completed 已完整送达，两个加强后的公共复现仍为 expected2/actual3。
真实连续恢复控制 1 项通过；2 项复现失败，不能把此前 258/271 项叠加为通过。

审查者只读 SOURCE 并已关闭，未修复。父级对当前 predicate 和 owner 构造核查后采纳 Q1，
新唯一写入者按任务`/tmp/paseo-botmux-codex-consecutive-recovery-repair-task.txt`实施。
修复必须以实际 native/recovery 操作裁定权限，旧 ID 保留不能授权新 waiter 的副作用，
同时保留真实连续恢复、拥有的完成/拒绝/超时、手动压缩和匿名旧协议兼容。
修复后新增两端真实协议子进程验收，再重新执行全新独立 SPEC、QUALITY。
审查 Q1 的 3 个定义为 in-memory JSONRPC 公共 Provider 边界；
没有把它们称作原生 CLI、Linux、物理账本或 App 产品验收。

## Q1 修复停止及双端子进程验证

唯一写入者已停止并关闭，仅 Provider 和 owned accounting 测试两个授权文件变动。
以单个当前 native compaction owner 替换历史授权映射，捕获失败 native 身份并绑定
实际 recovery 对象；发起 continuation 时退休旧授权，接纳新响应并重放通知前退休
旧 recovery，保留重放中创建的下一次 recovery。历史 ID 仅用于识别和抑制旧事件。
完整交接 `/tmp/paseo-botmux-u2a3-codex-consecutive-recovery-repair-handoff.log`。

最终 239 项去重相关仓库测试通过：owned86、command-terminal128、selected recovery25；
原始 QUALITY 的三个公共定义另行通过，不与历史 258/271 相加。
类型、两个文件 lint/format、diff check 通过，原有定义和断言全部保留。
Provider SHA256 为 `07a1afd89919738e7cbe69d564c4dc3b7c96cd4cd4f8f3933fc01989b86da125`，
owned test 为 `1c28faab014343db02695717e333c56c19fd296dbaca570f27fd06e3fcbcba50`；
HEAD、transport、冻结 checker 未变。

父级在最终源码运行 macOS/Linux 的 notification/item/control 六个真实协议子进程：
物理门禁开放前 native starts2、压缩完成1；真正第二次完成后 starts3、压缩完成2、
一个逻辑 completed。终态重复写入账本仍为 input15/output6/cacheRead4/cacheWrite3，
unknownCoverage=true，辅助 total777 保留，账本和原生夹具文件0600，
每场景一个 child 已回收，自然退出517–615ms（macOS）、480–566ms（Linux）。
严格汇总 `/tmp/paseo-botmux-u2a3-codex-consecutive-recovery-parent-summary.jsonl`；
原始日志同前缀 `macos.log` 和 `linux.log`。

共享归属判断发生改动，因此最终源码重新执行既有双端16项兼容：
四类恢复竞态、Manager取消/reload自然退出、手动连续/取代及实际Codex两次手动压缩，
严格汇总 `/tmp/paseo-botmux-u2a3-codex-consecutive-recovery-compatibility-summary.jsonl`。
Manager自然退出macOS2560ms/Linux2576ms；实际Codex物理压缩2、timeline[1,1]、
manual accounting[0,0]。原生rollout仍为macOS0644/Linux0664，home0700。
这些是本地协议及本地Responses服务证据，未声明远端推理或App产品验收。
全新SPEC及QUALITY均已STOP/CLOSED并PASS；ACP已开始实施，后续能力仍待完成。

本次全新SPEC仅独立重跑原始3个定义并全部通过；复用匹配哈希的239项及静态门禁，
独立解析6+16条父级双端记录并检查本机物理账本、原生文件与child回收。
没有追加无关测试，也未把重复执行次数计入新增覆盖。
完整报告 `/tmp/paseo-botmux-u2a3-codex-consecutive-recovery-spec-review.log`。

全新QUALITY核查实际Q1 delta、授权退休、异步归属和兼容边界后PASS，零待修复问题。
复用匹配哈希的239项、SPEC原始3项和父级22条证据，未重复执行测试或全量物理审计。
独立复核最终Provider/owned test、delta、checker及14份父级原始/汇总文件哈希一致。
完整报告 `/tmp/paseo-botmux-u2a3-codex-consecutive-recovery-quality-review.log`。
Codex源切片的两阶段审查与双端相关探针已闭环；产品App、最终预算及B01–B18仍待完成。
