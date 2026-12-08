# SPEC — B08 剩余 6 个 native/http/stream 专用适配（mir/dsh/mojo/mira/riff/remote-runner）

## 目的与范围

补齐 B08 剩余的 6 个「非 terminal-tui」provider。它们各用一套专用 runner/backend 协议，
不再共享单一通用模式，故逐 provider 建专用 `AgentClient`。全部 6 个的 `availability` 在
coverage JSON 均为 `{macos:false, linux:false}`（本机未安装二进制 / 需远端服务），因此
**单测一律用可注入的 fake spawn / fake fetch，不跑真实二进制、不发真实网络请求**。

## 分组与忠实度边界（必须遵守）

### A. 本地子进程 runner（本轮实现，fixture 可测）

- **mir**（native-rpc，exec stdout）：每轮 spawn `mircli -p --output-format text --session-id <id>`，
  stdout 捕获为 assistant_message；续接由 `--session-id`（复用 Paseo session id）承担；tools 经 `-y`
  （MIRCLI_YOLO）。**cancel=false、model=false**（coverage 口径）。
- **mojo**（stream-json）：每轮 spawn `mojo -p --output-format stream-json --include-partial`，NDJSON 事件流；
  resume 经 `-r <sid>`；model 经 `--model`；confirm/cancel 由 backend 处理 → 本适配器 **不解析 confirm 事件**，
  cancel 用子进程 kill。**questions=false、usage=false**。
- **dsh**（native-rpc，NDJSON JSON-RPC）：spawn `dsh --profile <profile>` 走 newline-delimited JSON-RPC；
  model 经 `--model`；**resume=false**（每次新 session）；questions 经 question bridge → 本适配器
  **不解析 question**（显式 unsupported）；cancel=false（watchdog kill 子进程）；usage=false（不伪造）。

### B. 远端 backend（本轮只建薄壳 + 契约占位，不接真实端点）

- **mira**（http SSE）：Mira Web API（`https://mira.bytedance.com`）SSE。无本地二进制、需远端端点与鉴权。
- **riff**（remote-http）：RiffBackend 把 write() 转 riff HTTP API。resolvedBin 空、纯 pass-through。
- **remote-runner**（native-ndjson）：RemoteRunnerBackend 结构化 JSONL。adapter 薄 pass-through。

对 B 组：本轮**只注册 provider + `fetchCatalog→{models:[],modes:[]}` + `isAvailable→false` +
`getDiagnostic` 说明「需远端服务契约」，`run` 抛「未接线远端端点」**，不伪造任何工具/usage/question。
真实远端接线与验收归最终阶段（需真实端点与鉴权）。

## 新增文件（单一写入者实现）

- `packages/server/src/server/agent/providers/command-runner/command-runner-agent.ts`
  通用「每轮 spawn 子进程捕获 stdout/NDJSON」的 `CommandRunnerAgentClient` + `CommandRunnerAgentSession`，
  供 mir/mojo/dsh 三个本地 runner 复用（子进程 spawn 注入为可替换依赖，测试用 fake）。
- `packages/server/src/server/agent/providers/command-runner/command-runner-specs.ts`
  `COMMAND_RUNNER_PROVIDER_SPECS`：mir/mojo/dsh 三者的 buildArgs/resumeArg/modelFlag/输出解析器（plain vs ndjson）/
  cancel 语义。
- `packages/server/src/server/agent/providers/remote-backend/remote-backend-agent.ts`
  `RemoteBackendAgentClient` 薄壳（mira/riff/remote-runner 三者的「未接线」占位）。
- 对应 `.test.ts` 各一份（fixture）。
- 修改 `packages/server/src/server/agent/provider-registry.ts`：新增 `extends === "command-runner"` 与
  `extends === "remote-backend"` 分支；`packages/protocol/src/provider-config.ts` 的 `validExtendsValues`
  同步补 `"command-runner"`、`"remote-backend"`（或复用单一 `"native-rpc"` 哨兵，实现时二选一并保持两侧一致）。

## 关键契约（AgentClient/AgentSession）

复用 terminal-tui 适配器的整体骨架与 capabilities（supportsStreaming=true，
supportsToolInvocations/questions/usage=false），差异点：

1. **不持久 PTY**：mir/mojo/dsh 每轮 `run(prompt)` 新建子进程（可注入 spawn），
   stdout/NDJSON 边读边 emit `assistant_message`，exit 时 `turn_completed`；不维护跨轮长驻进程。
2. **resume**：mir 经 `--session-id`（复用 Paseo session id）；mojo 经 `-r <sid>`（nativeHandle）；dsh 不支持。
3. **cancel**：mir=false（无 cancel，interrupt 仅 kill 子进程）；mojo=true（kill 子进程）；dsh=false（kill）。
4. **输出解析**：mir 为纯文本 stdout；mojo 为 NDJSON（每条 JSON 行抽取文本字段）；
   dsh 为 NDJSON JSON-RPC（抽取文本字段）；解析失败的行跳过并计 warn，不阻断。
5. **B 组薄壳**：`isAvailable()` 恒 false，`getDiagnostic()` 说明缺远端契约，`run()` 抛错。

## 测试面（fixture，不跑真实二进制/网络）

- buildArgs：mir/mojo/dsh 在 resume/model 组合下的参数序列。
- 输出解析：plain / NDJSON 两种解析器的纯函数单测（用固定样本）。
- 每轮 spawn 生命周期：fake spawn 断言 run→turn_started→assistant_message→turn_completed、exit 后子进程回收。
- B 组：isAvailable false、run 抛「未接线远端端点」、fetchCatalog 空。

## 验证命令（仓库根）

```
npx vitest run packages/server/src/server/agent/providers/command-runner/
npx vitest run packages/server/src/server/agent/providers/remote-backend/
npx tsgo -p packages/server/tsconfig.server.typecheck.json
npx oxlint packages/server/src/server/agent/providers/command-runner/ packages/server/src/server/agent/providers/remote-backend/
npx oxfmt --check <上述文件>
```

约束沿用：zod v4 `z.record(z.string(), z.unknown())`；oxlint complexity ≤20；不新增 `.feature-paseo.*` overlay；
不为绿放宽语义；不提交/合入/推送。

## 显式 unsupported

- question 往返、usage 计费、tool_call 结构化解析（mir/mojo/dsh 均不解析）
- mira/riff/remote-runner 的真实远端端点接线（缺端点+鉴权，归最终阶段）
- 真实二进制双端运行验收（availability false，归最终阶段）
