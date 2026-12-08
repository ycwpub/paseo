# DSH 与 Remote Runner 原生契约

只读核验 Botmux `4113c5da2af09a73b6daac33d6750643ec57ab4f` 的实际
adapter、runner 和测试 fixture。此文件是 P1 的实现依据；没有迁移、模型调用或运行通过。
参考根目录 `/Users/bytedance/paseo/botmux`。复制时保留该仓库 MIT 完整许可与版权。

## DSH

- 原生是 NDJSON JSON-RPC，不是 Content-Length framed 或 ACP。
  `src/dsh-runner.ts:382–470`、`src/utils/jsonrpc-stdio.ts:119–179`；
  数字 request ID，`{jsonrpc:"2.0",id,method,params}\n`，result/error 响应。
- Botmux 的外层 Node runner 与原生子进程分开。原生 argv：
  `dsh --profile <profile> [--patch=<absolute-path>]`，默认 profile 为 botmux。
  根为 `DSH_HOME` 或 `~/.dsh`，profile 在 `profiles/<profile>`，
  credentials 在 `.credentials.yaml`。机器配置不能进入 Agent prompt/log。
  `DSH_SESSION_ROOT` 被 runner 设置为 `sessions/botmux/<host-session-id>`，
  `DSH_CWD` 指向工作目录；ambient env 覆盖 credential refs。
- 初始化 `initialize({cwd,provider,model,maxTokens:49152})`，30秒 deadline。
  没有 session/new/load；runner 每次生成 `session-${UUID}`，同一进程跨轮复用。
  重启创建新 native session，磁盘存在不证明可 resume；resume command 返回 null。
- 原生输入 `session/prompt({sessionId,contentBlocks:[{type:"text",text}]})`
  ACK 返回 `{messageId}`。30秒 ACK deadline。必须关联
  `agent/inbox/spliced.data.inserted[].id` receipt，ACK/receipt 可任意顺序；
  在 receipt 前缓存 native session 的事件，排除此前旧事件。
- 最终回答为最后一条 assistant/message，其多个 text block 无分隔拼接；
  收到已认领 receipt 之后的 `session.status:"idle"` 才完成。
  `turn/end` 不是可靠完成边界，error reason 可提供失败诊断。
  每步 input/output 非负整数可累计；Botmux 原实现将缺失缓存 bucket 填零，
  Paseo 必须保持缺失覆盖，不能继承假完整数据。
- Botmux 外层输入是 `::botmux-dsh:<base64({type:"message",content,…})>\n`，
  外层 final 为 OSC 777 `botmux:final`，4MiB decoder 上限。
  Paseo 可直接实现 native reducer，避免移植这层 Botmux PTY/Core。
- 没有已核验 native turn-cancel。watchdog 失败会终止 child 并退出 runner；
  stdin EOF 请求 shutdown 后两秒 SIGTERM。这些实现没有 awaited child-tree
  quiescence 证据。Paseo interrupt/close 要自行验证原生终止及进程树回收。
- 模型来自相同 launch context 的 `--dump-config`，再 fallback settings；
  static flash/pro 不是发现的 catalog。没有 effort/tool-disable/MCP 合约。
  Botmux 生成 profile 安装 SDK/ask plugin 并注入首轮 preamble，
  该 runner 不能直接用作 B18 零注入或 P2 零工具推理。

Fixture：`test/fixtures/fake-dsh-server.mjs:94–142` 有
ACK/receipt/tool/assistant/idle；多步 input150/output50/cache-read7/cache-write4，
以及 stale/early receipt、malformed ACK、model readiness/error/watchdog 场景。

## DSH-TUI

- 内部 `cliId=dsh,dshRuntime=tui` 映射 dsh-tui。原生
  `dsh --profile dsh-tui [--patch=…] [--resume <explicit-native-id>]`。
  没有 positional prompt 或 bare resume；保留 DSH_HOME/`~/.dsh`/`~/.dsh-tui`。
- 新建清理 DSH_TUI_RESUME_SESSION/BACKEND/RETRY；显式 resume 去掉 retry。
  `~/.dsh-tui/resume.txt` 是机器级状态，Botmux 不保存 durable TUI resume ID。
  依据 `src/adapters/cli/dsh-tui.ts:27–104`、
  `src/core/dsh-tui-env.ts:20–100`。
- 输入 bracketed paste 后 Enter；busy 输入成为 native channel.steer，
  修改当前轮而非独立新轮。模型由 native profile/持久 `/model` 控制，
  没有 model argv 或 effort 合约。
- 专用 Cordis wrapper 读取 `~/.dsh-tui/inject/servers.json`，
  按 PID 与 epoch-ms birth stamp 绑定 native session，不能以可见 `❯` 判断 idle。
  agent/status 的 idle 边界冻结 host turn/dispatchAttempt/capability；
  发布 `{v:2,seq,pid,turnId,dispatchAttempt?,capability?}`。
  依据 `src/adapters/dsh-question-bridge.ts:485–515,625–731,834–894`。
- status bridge 只证明完成，不提供 final text/usage；Paseo 需独立 final collector。
  没有已核验 native cancel；PTY 输入能力不等于 cancellation/quiescence。
- 两种 DSH question bridge 使用 Cordis callback，输入
  `{hook_event_name:"user-questions/request",tool_input:{questions:[…]}}`，
  输出 `{answers:[{id,selected:string[],custom?}]}`。要求 question ID/text 和
  至少两个不同单行 label；plan-review unsupported。普通 DSH fail closed，
  TUI fallback native dialog。不得依赖 Botmux env/CLI 才算接通 Paseo 问题入口。

Fixture：`test/dsh-tui-ready-signal.test.ts:73–125` 有
`servers.json:[{pid,sessionId,cwd,socketPath,startedAt}]` 与 status edges，
没有 final text 合约。

## Remote Runner

- 实际 binary 默认 `botmux-remote-runner`；专用 stdio backend，
  不支持 PTY turn fallback。严格 JSONL
  `{protocol:"botmux.remote-runner",version:1,type,…}`，不是 JSON-RPC 或 ACP。
  单行/积压上限4MiB，opaque state64KiB，非法 event 终止本地 provider。
  不规定 native auth/data root，remote provider 自己管理。
- `hello{requestId,sessionId,requiredCapabilities}` →
  `hello{requestId,provider,capabilities}`；校验 provider pin 与 required capabilities。
  默认 start/resume/turn/cancel/detach/reattach/status。
  然后 `start{sessionId,cwd,model?,modelBackendVariant?,reasoningEffort?}` 或
  `resume{…,state,resumeMode?}` → `ready{requestId,state,recoveredTurn?}`。
  handshake 每段15秒，operation30秒。
- state `{version:1,provider,generation,remoteSessionId?,agentThreadId?,providerState?}`；
  generation 不回退，compute ID 改变/清空需要 advancement，
  opaque state 不得含 credentials。恢复 turn 的 generation/dispatchAttempt/actor
  在同 chunk 的 progress/final 前绑定，不能先投影输出再恢复所有权。
- 一次一个 `turn{requestId,turnId,content,dispatchAttempt?,trustedCaller?}`；
  busy ACK 在 progress/final 前。dispatch 后丢 ACK 为 dirty_unknown，
  fenced provider + 非重试 ambiguous failure，不能换 input ID 重发。
- 完成显式 `final{turnId,content,state?,usage?}`，不能用 text/idle heuristic；
  failure 分 failed/ambiguous/cancelled，保留 code/message/retryable。
  host-operation result 必须先落定再接受 final；outbound-final 双边协商才防重复内容。
- `cancel` → closed 表示整个远程资源关闭，不是普通前台 turn interrupt。
  timeout/uncertain close 继续 fenced；本地 SIGTERM 不证明远端取消或资源释放。
  detach 要 drain active turn、取得 detached status、持久 state，
  然后仅结束本地 provider；rollback 需要 positive reattach-ready ACK。
- 模型/effort/standard|max 是启动参数，没有 catalog/runtime setter 或通用
  tools/permission/question 合约。session-tools/outbound/terminal 是各自协商能力，
  不得整体继承 Paseo 工具控制能力。Usage 区分 context/tokens/turnTokens，
  generation 绑定且缺失不估算。

依据 `src/adapters/backend/remote-runner-protocol.ts:82–110,297–449`、
`remote-runner-backend.ts:251–339,432–620,721–854,1088–1125`。
Fixture 为 `test/fixtures/remote-runner-recovered-turn.mjs:18–63`
（ready/progress 同 chunk，generation7/attempt4）及
`test/remote-runner-backend.test.ts:10–94` 的 state/usage/close/ACK 场景。

## Paseo 接线

复用 AgentClient/AgentSession、持久 metadata、runProviderTurn、policy-aware spawn、
owned terminal 及现有事件出口。DSH 用专用 native NDJSON correlation/receipt reducer；
TUI 用专用 launch/env/status/final；Remote Runner 用专用 strict protocol、
state fencing、ACK recovery 和 detach transaction。
当前 JsonlRpcProcess 是 string ID + `{type:"response",success,data}`，
三种入口均不能未经适配直接复用。原生工具事件不证明宿主执行前审计或零工具能力。
