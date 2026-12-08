# SPEC — 通用 terminal-tui Agent 适配器（B08/F8+F10+F13 剩余 10 ID）

## 目的与范围

在 Paseo 已有通用 PTY 桥 `createTerminal()`（`packages/server/src/terminal/terminal.ts` →
`TerminalSession`，基于 node-pty + xterm-headless）之上，新增一个把「无 SDK/ACP/RPC 的终端 TUI CLI」
包装成 `AgentClient` + `AgentSession` 的通用适配器，一次解锁 10 个 terminal-tui ID：

| ID          | executable  | resume                      | model                   | tools(旁路)                               | cancel | ready/输入                                       |
| ----------- | ----------- | --------------------------- | ----------------------- | ----------------------------------------- | ------ | ------------------------------------------------ |
| opencode2   | `opencode2` | `-s`/`--session`            | —                       | `--auto`                                  | Ctrl-C | 无 ready 标记                                    |
| mimocode    | `mimo`      | `--session`                 | `--model`               | `--trust`                                 | Ctrl-C | 无 ready 标记                                    |
| mtr         | `mtr`       | `--session`/`--set-session` | —                       | (初始 prompt `--prompt`)                  | Ctrl-C | 无 ready 标记                                    |
| antigravity | `agy`       | `--resume`/`--conversation` | `--model`               | `--dangerously-skip-permissions`          | Ctrl-C | 无 ready 标记                                    |
| dsh-tui     | `dsh-tui`   | `--resume <id>`             | TUI /model              | —                                         | Ctrl-C | Ink TUI                                          |
| ebsd        | `ebsd`      | `--resume`                  | —                       | `botmux --session-id --auth-mode service` | Ctrl-C | 无 ready 标记                                    |
| reasonix    | `reasonix`  | `--resume <stem>`           | `--model`               | `--yolo`                                  | ESC    | 无 ready 标记（quiescence）                      |
| codem       | `codem`     | `--resume`/`--session`      | `--model`               | `--yolo`                                  | Ctrl-C | ready `/Type a task or use \/ @ ! for commands/` |
| zcode       | `zcode`     | `--resume`                  | `--model`(modelChoices) | `--mode yolo`                             | ESC    | 无 ready 标记                                    |
| nca         | `nca`       | `--resume <thread id>`      | `--model`               | —                                         | Ctrl-C | ready `/Ask\s*NCA\s*to\s*do\s*anything/`         |

二进制可执行名、resume/model/tools/cancel 语义以
`docs/superpowers/specs/2026-12-02-botmux-registry-coverage.json` 为准（本 SPEC 的表是派生摘要）。

## 忠实度边界（必须遵守）

PTY 文本注入**无法忠实表达**的能力一律显式标 `unsupported`，不伪造、不降级语义：

- **tool_call 结构化解析**：不解析 TUI 输出为 `ToolCallTimelineItem`。
- **question 往返**（askUserQuestion / hooks ask）：不支持；`respondToPermission` 一律返回 no-op/deny。
- **usage 计费**：不伪造 token/cost；`turn_completed` 不携带 `usage`。
- **native session 列表**：不枚举磁盘会话（openCode 同族 SQLite / lease / transcript 发现**不在本适配器**做）；
  `listImportableSessions` 返回 `[]`。
- **model/effort 探测**：`fetchCatalog` 返回空 models + 空 modes（`modelChoices` 探测**不在本适配器**做）；
  用户显式配置的 model 经 `--model` 透传（见下表「model」列）。
- **真实二进制运行验收**：本适配器仅用 fixture 单测；真实 CLI 双端验收归最终阶段（B08 未完成项）。

## 新增文件（单一写入者实现）

- `packages/server/src/server/agent/providers/terminal-tui/terminal-tui-agent.ts`
  定义 `TerminalTuiAgentClient implements AgentClient` 与 `TerminalTuiAgentSession implements AgentSession`。
- `packages/server/src/server/agent/providers/terminal-tui/terminal-tui-specs.ts`
  定义 `TERMINAL_TUI_PROVIDER_SPECS` 表（纯数据，含 buildArgs/resume/model/cancel 派生）。
- `packages/server/src/server/agent/providers/terminal-tui/terminal-tui-agent.test.ts`
  fixture 单测（不依赖真实二进制）。
- `packages/server/src/server/agent/provider-registry.ts` 增加注册分支（见下）。

## 契约

### TerminalTuiAgentClient

```
class TerminalTuiAgentClient implements AgentClient {
  readonly provider: AgentProvider;          // 例如 "reasonix"
  readonly capabilities: AgentCapabilityFlags; // 见下
  constructor(options: { logger; provider; spec: TerminalTuiProviderSpec });
  createSession(config, launchContext?, options?): Promise<AgentSession>;
  resumeSession(handle, overrides?, launchContext?, options?): Promise<AgentSession>;
  fetchCatalog(options, context?): Promise<ProviderCatalog>;  // { models: [], modes: [] }
  isAvailable(signal?): Promise<boolean>;      // resolveProviderLaunch + checkProviderLaunchAvailable
  getDiagnostic?(): Promise<{ diagnostic: string }>; // binary probe 行（复用 diagnostic-utils）
  shutdown?(): Promise<void>;                  // 空（session 自身 close）
}
```

capabilities（诚实，最小）：

```
{
  supportsStreaming: true,
  supportsSessionPersistence: true,      // resume 经 --resume/--session 透传
  supportsSessionListing: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,        // 不解析工具调用
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
}
```

### TerminalTuiAgentSession

```
class TerminalTuiAgentSession implements AgentSession {
  readonly provider; readonly id: string | null;  // id = native resume handle（若 spec.resume 支持）
  readonly capabilities;
  run(prompt, options?): Promise<AgentRunResult>;
  startTurn(prompt, options?): Promise<AgentTurnStart>;   // 转发 run，返回 { turnId }
  subscribe(cb): () => void;                              // AgentStreamEvent 广播
  streamHistory(): AsyncGenerator<AgentStreamEvent>;      // 已 emit 的历史重放
  getRuntimeInfo(): Promise<AgentRuntimeInfo>;
  getAvailableModes(): Promise<AgentMode[]>;              // []
  getCurrentMode(): Promise<string | null>;               // null
  setMode(modeId): Promise<void>;                         // 未支持：抛 ToolPolicyUnsupported 语义或 no-op
  getPendingPermissions(): AgentPermissionRequest[];      // []
  respondToPermission(...): Promise<void>;                // no-op
  describePersistence(): AgentPersistenceHandle | null;   // provider+id（spec.resume 时）
  interrupt(): Promise<void>;                             // 发送 cancel 键 + kill
  close(): Promise<void>;                                 // killAndWait
  setModel?(modelId): Promise<void>;                      // 更新内存 model（下一轮 --model）
}
```

### 运行语义（关键，必须实现）

1. **spawn**：`createTerminal({ cwd, workspaceId, command: spec.executable, args: spec.buildArgs(...) })`。
   `workspaceId` 由 `launchContext` 无此字段 → 用固定哨兵 `"terminal-tui"`（或 session config 派生的稳定值，不持久化）。
   环境变量透传 `launchContext?.env` + `config.providerOptions` 无额外。
2. **输入注入**：`run(prompt)` 把 `AgentPromptInput` 规整为单条文本（text block 拼接；image/attachment 丢弃并计 1 次 warn）；
   经 `terminal.send({ type: "input", data: text + "\r" })` 注入。若 spec 有 readyPattern，先等 ready（见 5），
   否则直接注入。注入前 `startTurn` 已 emit `turn_started`。
3. **输出流**：`terminal.subscribe` 收到 `{ type: "output", data }` → `stripAnsi`（复用 `terminal.ts` 内部同款正则，
   或复制一份最小 ANSI 剥离）→ 累加 buffer，按行切分 → emit `{ type: "timeline", item: { type: "assistant_message", text } }`。
   **不**把输出拆成 tool_call/usage/权限事件。
4. **回合完成**：`onExit` 触发时 emit `turn_completed`（若已 emit `turn_started` 且未完成），并 resolve `run()`。
   `run()` 返回 `{ sessionId, finalText: 累加文本尾段, timeline, canceled }`。
5. **ready 等待（可选）**：spec.readyPattern 存在时，注入前等待输出匹配该正则（超时 `readyTimeoutMs` 默认 3000ms，
   超时仍注入并 warn，不阻塞）。
6. **cancel/interrupt**：`interrupt()` 先 `terminal.send({ type:"input", data: spec.cancelKey })`（`\x03` 或 `\x1b`），
   再 `terminal.kill()`；emit `turn_canceled`。
7. **resume**：`resumeSession(handle)` 用 `handle.nativeHandle` 作为 `spec.resumeArg(id)` 拼入 buildArgs；
   `createSession` 不传 resume。
8. **资源清理**：`close()` = `terminal.killAndWait()`；`shutdown()` 无 session 态。

### buildArgs / resume / model / cancel 派生（`TERMINAL_TUI_PROVIDER_SPECS`）

每个 spec 至少含：`id`、`executable`、`buildArgs({ resumeId?, model? })` 返回 `string[]`、
`resume?: boolean`、`resumeArg?(id): string[]`、`modelFlag?: string`、`cancelKey`（`"\x03"` 或 `"\x1b"`）、
`readyPattern?: RegExp`。上表「tools(旁路)」列对应 buildArgs 里无条件注入的旁路 flag（`--auto`/`--trust`/
`--yolo`/`--dangerously-skip-permissions`/`--mode yolo` 等），**照表逐 ID 精确落地，不多不少**。

## 注册接线（provider-registry.ts）

在 `addDerivedProviders` 的 `extends === "acp"` 分支之外，新增 `extends === "terminal-tui"` 分支（或等价
`TERMINAL_TUI_PROVIDER_IDS` 集合判断）：

- 要求 `override.command` 为首元素 = executable 名，作为 spec.executable 覆盖来源；
- `createBaseClient` 返回 `new TerminalTuiAgentClient({ logger, provider: providerId, spec })`；
- `definition` label/description 用 override 或默认 `"Custom terminal-TUI provider"`，`defaultModeId: null`，`modes: []`；
- `contract: UNSUPPORTED_PROVIDER_CONTRACT`。

默认不注册这 10 个 ID（与 traex 相同口径）；仅当用户 profile 显式 `providerOverrides` 声明该 ID 时才实例化。

## 测试面（fixture，不跑真实二进制）

- buildArgs：10 ID 各自在 `{无 resume,无 model}` / `{有 resume}` / `{有 model}` 下的参数序列断言。
- 注入与输出：用 `createTerminal` 的**可注入 fake**（构造最小 `TerminalSession` stub，或抽 `spawn` 为可替换依赖）
  断言 `run` 触发 `turn_started`→`assistant_message`→`turn_completed`，输入含 `\r`。
- cancel：`interrupt` 发 cancelKey 并 emit `turn_canceled`。
- resume：`resumeSession` 把 `nativeHandle` 拼入 args。
- unsupported 面：`fetchCatalog` 空、`getAvailableModes` 空、`getPendingPermissions` 空、`listImportableSessions`（客户端级）空。

## 验收命令（仓库根）

```
npx vitest run packages/server/src/server/agent/providers/terminal-tui/terminal-tui-agent.test.ts
npx tsgo -p packages/server/tsconfig.server.typecheck.json
npx oxlint packages/server/src/server/agent/providers/terminal-tui/terminal-tui-agent.ts
npx oxfmt --check packages/server/src/server/agent/providers/terminal-tui/terminal-tui-agent.ts
```

约束沿用：zod v4 `z.record(z.string(), z.unknown())`；oxlint complexity ≤20；不新增 `.feature-paseo.*` overlay；
不为绿放宽语义；不提交/合入/推送（待授权）。

## 显式 unsupported（不得实现/伪造）

- tool_call / question / usage 解析与回写
- model 目录探测、native session 磁盘枚举/导入
- 真实二进制 spawn 双端验收（归最终阶段）
