# U2a2 原生 Provider 接线审查

范围：Pi/OMP/Claude 原生用量接到已验收的 sample/cursor 核心。
独立 worktree HEAD 仍为 d13b839ce，未提交、合入或推送。

首轮实现者已完成并关闭；fresh SPEC发现四项遗漏，新写入者已修复并关闭。
第二轮fresh SPEC又发现Pi/OMP失败baseline沿用旧cursor的断档归属问题，
该修复已完成并关闭写入者，fresh SPEC复审PASS。
QUALITY发现排队Claude steer结果被误拒绝，新单写入者已修复并关闭；
fresh SPEC发现held-result乱序P2，后续单写入者已修复并关闭，fresh SPEC/QUALITY PASS。
以下实现与验证证据不能替代两个独立审查结论。

## 实际改动

- 新 `rpc-native-accounting.ts` 保留原 UI poller，原生统计在 prompt 前取得
  显式基线；等待有界，取消/关闭期间不继续发送旧 prompt；最终证据绑定本轮。
- 新 `claude-native-accounting.ts` 在实际 query 创建时生成 scope，按原生
  modelUsage 的各模型各字段累计差额计量，失败 result 同路径处理。
- `provider-native-accounting.test.ts` 覆盖 Provider 实际会话边界；
  Agent SDK types/三个 Provider 入口/accounting 消费为薄接线。
- native costBasis list/managed 是 Provider 估算，unknown 猜测金额保留，
  不进入已定价费用和预算；context-only/sample 不进入既有 wire。
- 父级核验发现字段/模型缺失后恢复可能跨调用误归属，修复为
  同一 session-cumulative cursor 的 unknown coverage，后续只计恢复之后的差额；
  增加连续四轮回归。malformed/上限截断/失败零值不制造完整零消费。

## 定向验证

新增边界 41 项：Pi11、OMP11、Claude19。
既有受影响定向用例21项：Pi7、OMP3、Claude11，合计62项独立用例。
末轮新边界41项与Claude11项通过；Pi/OMP旧定向分别通过。
Server types、9文件lint/format-check、diff-check通过。
日志保留中间 red/修复失败记录，统计使用最终成功轮次，不累加重复测试次数。

完整日志：

- `/tmp/paseo-botmux-u2a2-red.log`
- `/tmp/paseo-botmux-u2a2-green.log`
- `/tmp/paseo-botmux-u2a2-types.log`
- `/tmp/paseo-botmux-u2a2-lint.log`

父级双端实际 Provider RPC subprocess + physical JSON 预检通过，
恢复前显式baseline100，每轮input25/cache-write2/未知估算0.1；
重复最终sample不重计、子进程回收，详见运行验收计划。
这是本地协议fixture验收，不代表原生模型或CLI/App产品入口完成。

## 独立审查

- SPEC：held-result P2修复后的fresh复审PASS，无新增P1/P2。
- QUALITY：原一项P2已修复，fresh held-result复审PASS，无新增P1/P2。

首轮SPEC核验的具体边界：

1. Pi/OMP interrupt等待native abort响应时，基线先返回会继续送旧prompt；
   需要在取消请求时同步失效投递所有权，不能等待abort确认。
2. Claude模型观察被64项上限截断后，未落入sample的字段已推进内存history；
   下轮重排后可能零基线归属整个旧累计，需要保留被省略字段的统计断档。
3. Claude已观察的helper模型整项缺失时，现有partial检测只看present字段，
   需要保留已知main差额同时标记不完整覆盖。
4. Claude取消轮次的result被抑制后，query统计连续性没有断档，
   可能把取消消耗归到下一轮；未解决的轮次边界必须先恢复未知基线。

新回归及门禁日志使用 `/tmp/paseo-botmux-u2a2-spec-repair-*.log`，
保留首轮日志，不把修复中状态当作通过。

修复轮新增9项回归、既有受影响39项，合计48项去重定向测试通过：
provider boundary新增9和既有28，Pi取消3、OMP取消/轮询2、Claude中断恢复6。
provider boundary文件现有50项，但本修复轮只运行受影响37项，未重复全部无关绿项。
types、7文件lint/format-check、diff-check通过；green日志保留一次已解决的
旧Pi silent extension timing失败，末轮Pi3项为通过。
Claude仅在actual sample发布时推进各字段history，取消/未解决轮次显式断档，
截断和helper缺失保持未知覆盖。Pi/OMP取消请求同步失效delivery token，
获得baseline之后到实际prompt之前仍再次重核。
父级已核验实际diff和完整日志；双端RPC subprocess cancellation race通过，
基线返回先于120ms abort ACK，Pi/OMP均prompt0且进程已回收。
这些证据尚不能替代独立SPEC和QUALITY结论。

第二轮SPEC以10项定向测试核验四项修复及post-baseline取消竞态均通过，
另外通过直接Provider/账本复现：A baseline100→final150，C取消消耗到180且没有
usage发布，B baseline读失败但正常prompt，final200。Pi/OMP均错误记B input50、
unknown费用估算0.5，将C的未观察消耗归到B。缺当前字段baseline时必须先建立
未知边界，不能使用旧调用cursor；之后可靠差额仍可统计，最终sample不能依赖
早前sample必然被客户端或账本消费。局部字段baseline缺失也需独立处理。
新增修复日志 `/tmp/paseo-botmux-u2a2-rpc-gap-{red,green,types,lint}.log`，
34项新增断档/局部字段/迟到读取回归及40项受影响既有测试，共74项去重测试通过。
types、2文件lint/format与diff-check通过；日志保留已修复的中间失败，
以最终成功轮次为准。恢复样本同时携带首个未知观测和后续可靠差额，
仅消费终态的账本也保留unknown prefix。新双端physical probe通过，
每端Pi/OMP各验证gap-final与gap-poll，详情见运行验收计划。

最终fresh SPEC核验实际diff、新文件和边界后PASS，无新增P1/P2。
独立运行78项Provider边界与7项accounting检查，共85项去重测试通过；
另有两个同轮reordered-read探针通过。完整命令与输出
`/tmp/paseo-botmux-u2a2-gap-spec-final.log`。没有源文件修改，
未把父级双端协议验收或实现者自检替代独立审查。

独立QUALITY在真实ClaudeAgentClient加本地queryFactory上复现：
foreground A接纳steer S，A result返回queued_turn_count=1，
stream_event开始autonomous B；S result正确回显user_message_uuid，
但`acceptMessage`仍将promptIds绑定A，拒绝B的合法结果，
终态与accountingSample都丢失，B保持active。相同result仅移除join key可完成B。
新P2位置为`claude-native-accounting.ts:178–182`，完整源码与复现输出
`/tmp/paseo-botmux-u2a2-quality-final.log`。不得直接删除ownership守卫；
需要query-owned有界pending UUID迁入实际消费轮次，保持旧轮次/foreign/
duplicate/canceled的拒绝语义。该单写入者已完成修复并关闭，
新增日志 `/tmp/paseo-botmux-u2a2-queued-steer-{red,green,types,lint}.log`。
完成后仍须fresh SPEC与fresh QUALITY；Codex尚未开始。

父级双端实际Provider加物理账本探针
`/tmp/paseo-botmux-claude-queued-accounting.mjs` 已运行通过；
这是本地SDK契约queryFactory，不是原生Claude CLI子进程或真实模型推理。

排队归属修复仅修改Claude helper、实际Provider入口与新owned回归文件。
query-local prompt/result身份各最多64项、TTL24小时；未消费UUID跨轮保留，
native current prompt及生命周期提供消费归属证据。取消/丢弃立即释放，
zero queue count只淘汰已确认backlog，未确认in-transit保留；
达到身份上限在投递前拒绝，不能先返回accepted再丢统计身份。
新增26项owned回归、24项既有Claude accounting、11项interrupt/autonomous、
3项steer，合计64项去重定向测试通过；最后owned26项再次通过。
server types、3文件lint/format/diff-check通过；日志保留已解决的
中间Map-key类型错误及lint错误，以最终成功轮次为准。
完整日志 `/tmp/paseo-botmux-u2a2-queued-steer-{red,green,types,lint}.log`。

双端物理账本仅消费两条终态：A cumulative20、排队B cumulative40，
两条实际贡献均input20/output10/list Provider估算0.2；
旧foreground UUID及重复result拒绝，autonomous B正确终结，
重复sample不重计，重新打开账本及物理JSON均两条记录，权限0600。
完整日志 `/tmp/paseo-botmux-claude-queued-accounting-{macos,linux}.log`
已读取，两端exit0。不能替代fresh SPEC/QUALITY或产品入口验收。

新fresh SPEC运行59项去重测试及三个独立实际Provider探针，
发现两个问题，完整输出 `/tmp/paseo-botmux-u2a2-queued-spec.log`，
复现 `/tmp/paseo-botmux-u2a2-queued-spec-repro.mjs`。源码未修改，reviewer已关闭。
H1是已核验native lifecycle超前held result的竞态：A结果延迟期间S已经started/
completed，A结果会清理没有turn binding的completed S，随后B结果失去终态和计量。
不能把任意无turn completed当成本轮消费证据。
H2探针使用`current_user_message_uuid`，实际SDK及native来源未证明该字段；
父级按receiving-code-review流程核对后，将其收敛为移除未核验字段的身份权威，
而不是据此声称原生CLI必然发生同样事件。实际SDK0.3.246
`SDKPartialAssistantMessage`的首次root stream frame携带`user_message_uuid`，
result同样回显该字段；后续/child/meta/旧Producer不能任意借用当前UI轮次。
新单写入者仅修复H1和真实身份边界，日志前缀
`/tmp/paseo-botmux-u2a2-held-result-`，完成后须fresh SPEC再fresh QUALITY。
父级双端held-completed physical probe已准备，尚未运行；
正常Q1双端通过不替代这个新乱序场景。

held-result followup已完成并关闭单写入者，仅修改helper与owned queued-steer测试，
本轮未修改Claude Provider入口。新增真实SDK首次root stream的消费join，
移除未核验`current_user_message_uuid`身份权威；native fold/queue绑定分开，
held A结果不删除未绑定的completed S，迟到/child/later/meta身份不能抢占消费轮次。
最终owned38+既有Claude accounting24+interrupt12+steer3，共77项去重用例通过；
types/root lint/format/whitespace通过，日志保留已解决的中间red/lint错误：
`/tmp/paseo-botmux-u2a2-held-result-{red,green,types,lint}.log`。
fresh SPEC/QUALITY独立核验PASS，无新增P1/P2。

父级已运行双端normal及held-completed实际Provider/physical ledger探针，
首次root frame使用实际SDK字段`user_message_uuid`。两端每个场景均A20→B40，
各input20/output10/list Provider估算0.2；旧foreground/重复结果拒绝，
autonomous B终结且sample绑定B。重复sample不重计，物理JSON与重开账本一致，
权限0600。完整日志`/tmp/paseo-botmux-claude-held-final-{macos,linux}.log`，
两端exit0，已读取。本地SDK契约queryFactory，不代表native CLI或App产品验收。

fresh held SPEC独立运行owned38+受影响accounting7+interrupt12+steer3，
共60项去重测试，另13个实际Provider direct场景通过；types/root lint/三文件
format/whitespace通过。完整输出`/tmp/paseo-botmux-u2a2-held-spec-final.log`已读取，
其中reviewer早前58的计数和Mac平台名称错误已在末条元数据修正为60/darwin。
H1三种顺序与首次root/child/later/meta/old/foreign身份控制均通过，
无源码修改；SDK声明证据和注入控制探针严格区分，不声称原生必然发出迟到帧。

fresh held QUALITY独立运行owned queued20+受影响Claude accounting5，共25项
去重测试，另6个实际Provider direct场景通过；源码hash从fresh SPEC到QUALITY
保持一致。types/root lint/format/diff采用已核验fresh SPEC证据，未声称质量审查
再次独立运行这些门禁。完整输出`/tmp/paseo-botmux-u2a2-held-quality-final.log`
已读取；reviewer自身日志解析0!=6错误修正后audit exit0，未因此重复产品测试。
没有源码修改、原生Claude重试或全套测试。写入者与两位fresh reviewer均已关闭。

U2a3 Codex单写入者已开始；ACP/OpenCode、U2b服务查询、U3产品入口仍需连续推进。
