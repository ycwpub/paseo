# U2a3 OpenCode 原生用量接线

源码实现、父级双平台账本验收和独立 SPEC/QUALITY 均已通过并停止、关闭。
U2b 查询、CLI/App 入口及 B01/B02 产品验收仍未完成。

## 实现与边界

四个源码/测试文件：`opencode-agent.ts` 薄接线、
`usage/opencode-native-accounting.ts` 独立采集器及两份对应测试。
通过原生 step.messageID → assistant.parentID → 实际提交的 prompt/steer
messageID 证明轮次归属，按 step 身份替换快照、去除重复和历史回放。
迟到事件、查询及终态受请求分配对象、会话和 acquisition 约束；缓存数量、
TTL、查询时限和序号溢出均有边界。缺失、非法、下降及未归属字段保留未知状态。

可靠主循环 Token 可计入确定性统计；reasoning 与显式 total 独立保留。
全部样本声明 unknownCoverage，不能覆盖 helper/title/后台模型请求。
费用按原生值保留为 USD Provider estimate、pricing unknown，排除已定价预算。
币种依据官方 v1.14.46 固定提交
`d802b0a277f4e7f113b5efd8d5446fc1db22f4a4` 的原生 step/assistant cost
与 USD formatter；没有按费率或字段名推断实际账单。

## 同源码验证

写入者已停止并关闭，HEAD 保持 `d13b839ceeb79207edd924ea2f58675f7ae2ba36`。
父级独立匹配四文件 hash、未改动的原验收脚本，以及既有 ACP/Codex hash。

| 文件                                        | SHA256                                                           |
| ------------------------------------------- | ---------------------------------------------------------------- |
| opencode-native-accounting.ts               | ac65c40d56f774dc30693d2865ee02c1f94ddc8718f5c185f922c9a47e805771 |
| opencode-native-accounting.test.ts          | 4aa6b06e805fa6a8bde2b5772e6ee4032bb058bbdfbf9ae0b920024c20138438 |
| opencode-native-accounting.provider.test.ts | fa8bfa85d36a84f03761b4e789125bfa5273cf2702c96ef4e4580b98cdd0f597 |
| opencode-agent.ts                           | 7ef1fccf6da568aa4aa502e78f68721f773c489c1203ac61c060cfc6fb4efff1 |

25 项去重定向测试通过：13 项采集器、12 项实际公开 Provider/官方 SDK
HTTP/SSE 测试；server types、四文件 lint/format、diff check 通过。
完整原始日志为 `/tmp/paseo-botmux-u2a3-opencode-final-verified-`
前缀的 `green.log`、`types.log`、`lint.log`、`format-check.log`、`diff-check.log`。
父级读取并复核了原始输出，没有重复计入测试或重跑无关套件。
交接及历史 RED、失败修正记录见 `/tmp/paseo-botmux-u2a3-opencode-handoff.log`。

## 父级双平台运行

原有 accounting runner 与严格 parser 均未放宽断言：
`/tmp/paseo-botmux-u2a3-opencode-parent-final-summary.jsonl` 两条 PASS；
完整输出同前缀 `-macos.log`、`-linux.log`。

| 验收对象                 | macOS ARM64                                      | Linux ARM64                    |
| ------------------------ | ------------------------------------------------ | ------------------------------ |
| 实际 Provider 服务子进程 | 两个，调用、关闭、恢复会话                       | 同左                           |
| 每轮确定性 Token         | input10/output5/read3/write4                     | 同左                           |
| 辅助原始证据             | reasoning2、显式 total42                         | 同左                           |
| 费用/覆盖                | estimate0.1、priced cost 不存在、unknownCoverage | 同左                           |
| 持久化/重复              | 账本0600，同样本两次不多计，恢复未重计前轮       | 同左                           |
| 子进程与整进程           | child 回收，自然 exit0、840ms                    | child 回收，自然 exit0、1419ms |

账本路径：macOS
`/var/folders/j0/3svhxlh94ybcby749y5h0ykm0000gn/T/paseo-opencode-provider-g9EF0k/ledger/usage/invocations.json`；
Linux guest `/tmp/paseo-opencode-provider-7hO86Z/ledger/usage/invocations.json`。
这是实际 Paseo Provider 与本地协议服务、物理账本验收；已安装原生 CLI 的独立
step 验证另见运行验收计划。两者均未覆盖远端模型推理或 App 产品入口。

冻结 checker 的目标100/硬上限264未改；上次275失败仍待最终职责抽离修复。

## 独立审查

全新 SPEC 已停止并关闭，报告
`/tmp/paseo-botmux-u2a3-opencode-spec-review.log` 为 PASS。
独立检查实际源码、原生协议、共享账本路径及固定版本费用/compaction 源码，
重新解析原始日志并读取 macOS 物理文件，复核了25项测试和两条平台运行证据；
没有新增行为测试或重复计数，源码hash和HEAD未变。

运行证据的范围已核实：父级双端探针恢复时保留此前历史消息，没有请求根
`/message` 列表；因此证明恢复不重计，不单独证明历史回放。
实际历史读取与 live 重叠回放另由公开 Provider 测试覆盖。
这不是规格缺陷或验收断言调整。

全新 QUALITY 已停止并关闭，报告
`/tmp/paseo-botmux-u2a3-opencode-quality-review.log` 为 PASS，无需修正的源码问题。
独立检查实际采集器、Provider接线、所有测试定义、原生版本证据和共享账本；
AST核对原始trace提取保持不变，并复核原双端日志与macOS物理文件。
复用相同hash的25项测试和两条平台运行证据，没有新增行为运行或重复计数。
父级最后重新匹配四文件hash且diff检查通过，源码阶段关闭；
U2b查询协议唯一写入者已启动。
