# 执行身份、零注入、Provider 与实时接入实施计划

覆盖 B18/B16/B08/B17/B15。当前 Botmux active registry 有 37 个 ID，
其登记状态不代表已安装、可受管隔离或可零工具推理。目录、协议和产品能力必须分开核验。
source：Botmux `4113c5da2 / src/adapters/cli/registry.ts`，只读参考 checkout 为
`/Users/bytedance/paseo/botmux`；MIT，Copyright (c) 2026 botmux contributors。
从 RAW registry 与实际 factory case 双向核验生成的参考快照为
`../specs/2026-12-02-botmux-registry-reference.json`；37 ID 均有专用源文件，包含 grok。
该文件仅是来源证据，迁移与运行状态明确为 false。生成脚本和日志分别为
`/tmp/paseo-botmux-registry-reference.py`、`/tmp/paseo-botmux-registry-reference.log`。
协议以实际 adapter/runner 为准：registry 的 MiniMax 注释仍写 stream-json，
但当前专用 adapter 实际使用 `mcode acp`，不能用旧注释选错适配路径。

## E1：B18 零额外注入

新增 persisted optional execution profile 和 owned
`resolveExecutionProfile(input): ResolvedExecutionProfile`，默认现有模式保持。

- AgentManager `prepareSessionConfig/applyDaemonAppendSystemPrompt/resolveSharedSkillPrompt`、
  skill synchronization、setPromptContextComposer/setAgentAppendSystemPromptComposer
  是明确注入点；同时覆盖 assistant initial prompt、Project/cloud context、
  plugin instructions、自动 MCP 与 native Paseo tools。
- 零模式跳过可选 materialization/composition，不删除 native CLI 用户配置。
  检查 owned global skill/plugin 残留，发现不可满足状态启动前拒绝并说明来源。
- 先分离 Project 可执行安全 metadata 与 prose；mandatory standards 来自
  buildProjectKnowledgePrompt，不能因为零模式跳过强制规范。
  mandatory standard 与零注入不相容时 create/resume/reload 均拒绝。
- tool auditing、network isolation、delegated egress 等权限机制继续由宿主执行；
  不依赖 prompt，也不能通过此开关放宽。
- CLI、App 执行配置保存/恢复、可用性检查和可靠 final collection 接通。

测试：所有可选注入入口、mandatory conflict、原生用户配置保留、
global residual、resume/reload 和权限安全行为。

### E1.1 可靠 final collection（B18 收尾，设计已收敛）

design spec 此前仅「可靠最终回答采集」6 字、无 queue/collect/finalize 契约。现按
`specs/2026-12-02-botmux-dsh-remote-contracts.md` 与 botmux 参考源码（`/Users/bytedance/paseo/botmux`）
收敛为：

- 零注入下不得注入 `botmux send`/首轮 preamble/SDK（dsh-remote-contracts L39）；final 必须由
  Paseo 独立采集，不依赖模型执行额外工具。
- 分 provider 的 final reducer（当前 `command-runner-specs.ts` parseOutput 与 `native-infer.ts`
  均为「累积全部文本」，需改为「抽取最终回答」）：
  - mir（plain text）：stdout 全文即最终回答，无 intermediate/final 之分。
  - mojo（stream-json）：`result.result` 为最终回答，`text/text_delta` 为中间流；无 `result`
    时以全量 text 兜底。
  - dsh（NDJSON JSON-RPC）：最终回答为最后一条 `assistant/message`（多 text block 无分隔拼接）；
    完成边界为「已认领 receipt（`agent/inbox/spliced.data.inserted[].id`）之后的
    `session.status:"idle"`」，`turn/end` 不可靠，receipt 前事件须缓存并排除旧事件。
  - remote-runner / dsh-tui（占位）：显式 `final{turnId,content,state?,usage?}` / status bridge
    只证明完成不提供 final text，不能用 text/idle heuristic；真实远端接线归最终阶段。
- 落点：为 `CommandRunnerProviderSpec` 增加可选 `finalReducer`（或等价的按 provider 抽取逻辑），
  `native-infer.ts` 复用同一 reducer；dsh 的 receipt/idle 关联为独立实现单元，单独配 fixture 回归
  （`fake-dsh-server.mjs` 的 ACK/receipt/tool/assistant/idle 场景）。mir/mojo 为纯文本/单事件 reducer，
  改动小、风险低，可先行落地并回归；dsh/remote-runner 的关联 reducer 需单独 SPEC/QUALITY 复审。

## E2：B16 读写身份分离

现有 ProjectAuthorizedTool/ProjectToolAudit/ProjectNetworkEnforcer/spawnProcess 是执行
基础，但不是通用 actor credential broker；Lark OAuth app-keyed 存储也不能代替真人凭据托管。

新增 owned `host-execution/{command-policy,authority,credential-lease,broker}.ts`：
classifyCommand(input) 与 execute(HostExecutionRequest)。

- versioned command+arguments audited rules：read/write/unknown → machine/actor/deny，
  deny 优先，unknown write-like，不能通过重命名可执行或 shell 间接调用绕过分类。
- 可信真人 principal 与 Agent/session/turn/policy revision 在接纳时冻结；
  dequeue 和实际 dispatch 前重核 identity、rule、grant。后来的消息不得替换 actor。
- Host custody 只向受控 executor child 注入短期 credentials；Agent prompt/env/log/
  unrestricted file access 无权取得凭据。执行子进程 sandbox 权限与 Agent 隔离。
- 缺 actor grant 自动尝试 auth recovery，受控 pending，不 machine-write fallback。
  status/start/verify 明确，凭据未核验前不执行写操作。
- 先持久化 intent，ambiguous write 不重试；TTL/数量上限和审计结果脱敏。
- Host 设置、CLI 决策预览/授权/执行状态、服务 broker 和实际 spawn 接通，
  不按某个 Agent 定制。

测试：deny precedence、参数消歧、shell unknown、identity revocation、policy change race、
grant expiry/recovery/pending、日志/env 泄漏、unknown 写入与物理审计。

## P1：B08 active registry 生成式覆盖

生成 machine-readable coverage，从当前 active registry 提取事实而非手工维护两份列表。
每行记录 executable/protocol/resume/model/effort/tools/questions/usage/cancel/availability，
并分别记录 managed execution 与 no-tool inference 可用性。

| Botmux ID                   | 当前 Paseo 基础 / 本次适配路径                                             |
| --------------------------- | -------------------------------------------------------------------------- |
| claude-code                 | 现有 claude structured SDK                                                 |
| seed, relay, genius         | Claude-family 候选；独立 auth/data root 和 native JSONL 需逐项确认         |
| aiden                       | 已有 aiden x claude/codex；原生 aiden TUI 会话并非相同协议                 |
| codex, codex-app            | 现有 codex app-server                                                      |
| coco, traex                 | 已有 traecli ACP 为另一条入口；native transcript/hybrid session 需专用适配 |
| cursor, copilot             | Cursor specialization / builtin Copilot ACP，确认实际注册与 availability   |
| kimi, kiro-cli              | 现有 kimi/kiro custom ACP，确认注册及实际 resume/model 行为                |
| grok                        | 原生 bridge 专用适配；输入输出、resume 与取消按专用 adapter 核验           |
| opencode                    | 现有 OpenCode HTTP/event                                                   |
| opencode2                   | TUI + V2 SQLite/service/plugin 专用适配，不能代用 V1 HTTP runner           |
| mimocode, mtr               | TUI + 专用 V1 SQLite；实际 MiMo binary 为 mimo，MTR 没有已核验 HTTP runner |
| pi, oh-my-pi                | 现有 pi/omp native RPC                                                     |
| antigravity                 | 原生 ACP 模式候选与 terminal 模式能力分别记录                              |
| dsh                         | native NDJSON 数字 ID JSON-RPC + receipt/final reducer，不能代用 ACP       |
| dsh-tui                     | 内部 dshRuntime terminal bridge，不作为普通下拉 ID                         |
| minimax, atomcode           | framed native ACP；专用 resume/permission/model 配置                       |
| doubao                      | 现有 stream-json，managed tool audit/egress 明确 unsupported               |
| hermes                      | TUI + SQLite，专用适配                                                     |
| ebsd                        | 服务身份 CLI subcommand/transcript，须证明身份隔离                         |
| reasonix, codem, zcode, nca | 原生 state/transcript，优先核验 structured 协议再 terminal bridge          |
| mir                         | per-turn print/text + native MCP bridge                                    |
| mira, riff                  | Remote HTTP service adapters，无本地 binary                                |
| mojo                        | CLI 控制 remote session，专用 service/CLI adapter                          |
| remote-runner               | 专用 remote protocol，不能当 ACP                                           |

ProviderRegistry `buildProviderRegistry(logger,options)`、custom extends acp、
AgentClient/AgentSession 的 create/resume/run/start/steer/catalog/permissions/persistence/
interrupt/close 是接线点。新增专用 clients 在 feature-owned provider 目录。

每个候选先读 Botmux 专用 adapter 和原生版本契约，记录准确输入/输出和取消；
不存在已核验接口者实现受限 terminal bridge 并明确 unsupported tools/questions。
只加 descriptor/下拉项不算迁移完成；缺安装只影响真实 CLI 验收，
实现必须通过相同协议 fixture 的输入输出/resume/cancel 验收。
复制 MIT 源码时保留 Botmux 版权与 license，不依赖 Botmux Core。

执行时分为13个顺序协议族任务，各自完成实现、独立SPEC和独立QUALITY后再进入下一族。
拆分已根据冻结registry快照核对：37个ID全部覆盖、无重复，每项仍要求实际factory、
CLI/App入口和协议生命周期回归。父级任务生成器
`/tmp/paseo-botmux-p1-split.py`及清单
`/tmp/paseo-botmux-p1-slice-manifest.json`只记录执行边界；
这些文件不构成已迁移、已安装或已验收的证据。

父级已对冻结 registry 的37行做当前 PATH 存在性核对：
macOS找到 claude-code/aiden/coco/codex/codex-app/traex/doubao 共7个ID；
Linux安装目录加入PATH后找到 claude-code/codex/codex-app/mtr 共4个ID。
Linux `/usr/bin/mtr` 的 `dpkg-query -S` 返回 `mtr-tiny`，是系统网络诊断工具，
不能作为本次MTR适配原生可用证据，因此实际匹配目标只有3个ID。
此项未运行这些CLI、不验证协议、managed execution或原生推理；
重复ID对应同一个binary也不代表两个独立实现已经验收。
脚本 `/tmp/paseo-botmux-native-availability.py`，完整报告
`/tmp/paseo-botmux-native-availability-{macos,linux}.json`，
同名包核验 `/tmp/paseo-botmux-linux-mtr-identity.log`。

### OpenCode-family 原生契约复核

只读复核 Botmux 实际 adapter/runner 后，三个入口均为 TUI；Paseo 当前 SDK
`/v2/client` 导入不证明兼容 opencode2。具体证据：

| ID        | 创建与恢复                                                                                             | 状态与回答边界                                                                                                                                         | 能力边界                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| opencode2 | `opencode2 --auto`；恢复 `--session ses_…`；首次输入必须 paste+Enter，`--prompt` 只填 composer         | XDG data `opencode/opencode.db` 的 `session_v2/session_message`；整轮以持久 `type=idle` 收束；需新增 final text collector                              | 原生 TUI 拒绝 `--model`；没有 effort。问题来自 event.subscribe，服务注册地址为 XDG state `opencode/service.json`，含 url/password；使用带目录和 Basic auth 的 `/api/session/{sid}/question/{qid}/reply` |
| mimocode  | `mimo --trust`；可选 `--model provider/name`；恢复 `--session`，新建 `--prompt`；恢复后输入走 composer | 四个 XDG root 均为 mimocode；V1 session/message/part，DB 为 `mimocode.db`；需要 submission/busy 判定及 final collector                                 | `mimo models` 可列模型；没有 effort。问题 plugin 位于 config 的 singular `plugin/`，使用 V1 question route                                                                                              |
| mtr       | 新建 `mtr --set-session ses_…`，恢复 `--session`；ID 可以按会话稳定生成                                | HOME 下 `.local/share/opencode/mtr*.db`，不跟 XDG；V1 changed rows，5秒 cursor overlap；只将 assistant `finish=stop` 作为 final，tool-calls 不算 final | 没有已核验模型/effort/question/HTTP runner。注意可能碰到系统网络诊断的同名 binary                                                                                                                       |

主要源码为 `src/adapters/cli/{opencode2,mimocode,mtr,opencode}.ts`、
`src/services/{opencode-paths,mimocode-paths,mtr-transcript}.ts` 和
`src/adapters/hook-installer.ts`。测试提供 `test/opencode2-resume.test.ts` 的 V2 schema
和 `test/mtr-transcript.test.ts` 的 tool-calls/stop rows，可用于协议 fixture。
Botmux OpenCode2/MiMo 的 busy-state 读取不提供结构化 final 回答，它们默认要求
模型执行 `botmux send`；迁移必须独立采集 final，不能将这项额外工具注入带入 B18。

三者 Ctrl+C 仅证明按键送达；Paseo replacement 的 native quiescence 要求仍需
专用状态/进程证据。OpenCode2 的共享 service 不归单个 TUI 会话所有，close 不得
误杀共享服务。当前 concrete OpenCodeServerManager 固定 `serve --port` 和 readiness，
只能复用 acquire/release 接口及底层 spawn，不能未经协议验收直接替换 executable。
完整复核由只读 explorer 返回，状态为研究完成，三个迁移及 native inference 均未完成。

DSH、内部 DSH-TUI 和 Remote Runner 的具体 argv、消息、receipt/final、恢复与
取消边界见 `../specs/2026-12-02-botmux-dsh-remote-contracts.md`。
三者没有可直接继承的零工具/受管工具能力，研究完成不代表适配完成。

### 本机Aiden/Coco/TraeX版本契约补充

独立空HOME下实际运行三者`--help`均exit0，完整stdout/stderr已读取；
父级脚本`/tmp/paseo-botmux-native-help-preflight.py`，
汇总`/tmp/paseo-botmux-native-help-preflight.log`。
原始结果及输出在
`/var/folders/j0/3svhxlh94ybcby749y5h0ykm0000gn/T/paseo-botmux-native-help-se6k1ada/`。
这只验证已安装CLI公开的参数，不验证会话、工具、鉴权、推理或迁移实现。

- Aiden已安装package与bundle版本为2.0.6，help明确支持`--stream-json`、
  `--one-shot`、`--no-tools`、`--resume [sessionId]`及原生`acp`。
  当前root默认可能转发到xClaude/xCodex；已安装router源码明确将
  `--stream-json`等native flags和`AIDEN_USE_1X_AGENT=1`识别为原生root，
  不应沿用Botmux普通TUI argv后假定执行了Aiden本体。
  原生NDJSON有`session.sessionId`、event envelope和
  `done.status=completed|killed|failed`；这些终态与取消契约目前为源码证据，
  后续须通过实际协议生命周期验收。
- Coco与TraeX在本机解析到同一个0.210.1-alpha.3 Mach-O，help均展示TRAE CLI。
  支持`exec`、`acp`、`app-server`、`resume`/`fork`、
  `--session-id`兼容flag、`--no-daemon`和`--no-alt-screen`。
  同一binary不证明旧Coco的`events.jsonl`仍被生成；
  Coco旧`finish_reason=stop`与TraeX`task_complete`仍须按实际原生dialect处理。
  当前help未展示旧`--yolo`，不得无版本核验沿用旧launch flags。
- Botmux OSC-7501 program-status最低版本为0.214.1，本机版本未满足；
  该状态能力应保持unsupported。TraeX `turn_aborted`按已核验旧adapter
  保持ambiguous，不把Ctrl+C或PTY安静认作成功完成。

最初只读explorer使用了过窄sandbox，CLI parser尚未运行就被阻止；
原失败日志保留在`/tmp/paseo-botmux-native-contract-20261202-cJ80lO/`。
父级随后每binary仅补执行一次隔离空HOME的help，均正常退出；
没有普通会话、模型调用、凭据读取或全局配置变更。

## P2：B17 loopback 模型 API

新增 owned `model-api/{config,auth,protocol,service,route}.ts`：
start(ModelInvocationRequest)、get(id)、cancel(id)、native infer(request,signal)。

- 仅 loopback，mandatory client token、model grants、Origin rejection、
  bounded body/concurrency/deadline；不能复用现有“未设 daemon password 就免鉴权”行为。
- non-stream Chat Completions 子集、模型别名、function proposals、JSON schema。
  客户端 tools 不执行，conversation 经过明确序列化转换，不宣称 native role 无损或完整 API。
- 独立 native no-tool runtime 使用 E1 执行 profile，不使用普通 AgentManager tool loop
  或暗含 retry 的 structured response helper。
- client+route+digest 绑定 idempotency；同 ID cancel/reconcile，不因失败改 ID；
  deadline/断开后 await native process cleanup，结果与进程状态都持久可查。
- Host 正式设置与 CLI 配置、App 调用状态、local HTTP route 接通。

测试：loopback/鉴权/grant、body/Origin、schema/function proposal、timeout/cancel、
idempotency conflict、子进程终止与泄漏、原生 final output。

## P3：B15 外部实时接管

现有 TerminalManager 仅创建 owned terminal，terminal restore 和 provider import 仅历史，
不能算 live adoption。新增 `terminal/external-session-{discovery,adapter,manager}.ts`：
discover、attach、send、detach。

- 重新验证 PID start identity/executable/UID/source endpoint/native session，
  bounded cursor/lease、输入 generation mutex、历史游标与输出来源冻结。
- 未证明独占 native lease 的本地终端是共享输入；显示非受管状态，
  strict startup isolation 要求下拒绝 attach，不能假称受管。
- detach/daemon stop 仅解除 binding，不 kill 原始进程，不加入 owned process reaper。
  原进程退出、PID reuse、endpoint 替换及时显示；旧 send 不进入新进程。
- CLI discovery/attach/send/detach、App 外部会话入口和生命周期均接通。

测试：PID reuse、共享输入冲突、stale cursor/generation、strict refusal、
非终止 detach/stop、进程退出。真实 macOS/Linux OS 边界另验。

## P1 协议族划分（13 族，覆盖 37 ID，顺序执行）

依据冻结 registry 与已生成覆盖表（`../specs/2026-12-02-botmux-registry-coverage.json`），
37 ID 按「已具备 Paseo 基础映射」与「缺产品闭环需新建专用 Provider」归为 13 个顺序族。
每族完成实现、定向测试、独立 SPEC 与独立 QUALITY 后再进入下一族。

| 族                   | 成员 ID                                                                  | 迁移路径                                                                                                                                                                                               |
| -------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1 Claude 族         | claude-code、seed、relay、genius                                         | claude-code 映射现有 claude structured SDK；seed/relay 为 Claude Code fork（同一 JSONL 落盘与 flags，仅 binary 名/数据根/auth 不同），genius 为 Claude 族（`~/.genius` 数据根 + append-system-prompt） |
| F2 Aiden             | aiden                                                                    | 现有 aiden x claude/codex shim                                                                                                                                                                         |
| F3 Codex 族          | codex、codex-app                                                         | 现有 codex app-server / codex-rpc-engine                                                                                                                                                               |
| F4 TraeX/Coco        | coco、traex                                                              | 现有 trae-acp（同 binary 0.210.1-alpha.3）                                                                                                                                                             |
| F5 Cursor/Copilot    | cursor、copilot                                                          | 现有 cursor-acp-agent / copilot-acp-agent                                                                                                                                                              |
| F6 Kimi/Kiro         | kimi、kiro-cli                                                           | 现有 kimi-acp-agent / kiro-acp-agent                                                                                                                                                                   |
| F7 Grok              | grok                                                                     | 新建 native bridge 专用适配（bracketed paste TUI）                                                                                                                                                     |
| F8 OpenCode 族       | opencode、opencode2、mimocode、mtr                                       | opencode 映射现有 HTTP/event；opencode2/mimocode/mtr 新建 TUI+SQLite 专用适配                                                                                                                          |
| F9 Pi 族             | pi、oh-my-pi                                                             | 现有 pi/omp native RPC                                                                                                                                                                                 |
| F10 Antigravity      | antigravity                                                              | 新建（默认 terminal TUI + 可选 ACP）                                                                                                                                                                   |
| F11 DSH 族           | dsh、dsh-tui、remote-runner                                              | 新建（NDJSON JSON-RPC / 内部 TUI / remote NDJSON）                                                                                                                                                     |
| F12 MiniMax/AtomCode | minimax、atomcode                                                        | 新建 framed ACP（`mcode acp` / `atomcode acp`）                                                                                                                                                        |
| F13 其余原生/远端    | doubao、hermes、ebsd、reasonix、codem、zcode、nca、mir、mira、riff、mojo | doubao 映射现有 stream-json；其余 10 个新建（terminal-tui / 远端 HTTP / stream-json）                                                                                                                  |

覆盖核对：4+1+2+2+2+2+1+4+2+1+3+2+11 = 37，无重复无遗漏。
每个「映射现有」的族仍需核验 provider ID 注册、CLI/App 入口与协议生命周期回归，
不因已有目录结构就宣称完成；每个「新建」的族必须先读 Botmux 专用 adapter 与
原生版本契约，实现受限 terminal bridge 时明确 tools/questions/usage/cancel 为 unsupported。
