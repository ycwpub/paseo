import { randomUUID } from "node:crypto";
import { spawn as nodeSpawn } from "node:child_process";
import type { Logger } from "pino";

import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentLaunchContext,
  AgentMode,
  AgentPersistenceHandle,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPromptInput,
  AgentProvider,
  AgentRunResult,
  AgentRuntimeInfo,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
  AgentTimelineItem,
  AgentTurnStart,
  ImportableProviderSession,
  ProviderCatalog,
} from "../../agent-sdk-types.js";
import {
  checkProviderLaunchAvailable,
  resolveProviderLaunch,
} from "../../provider-launch-config.js";
import {
  buildBinaryDiagnosticRows,
  formatProviderDiagnostic,
  toDiagnosticErrorMessage,
  type DiagnosticEntry,
} from "../diagnostic-utils.js";
import type { CommandRunnerProviderSpec } from "./command-runner-specs.js";

/** 诚实的最小能力面：stdout/NDJSON 捕获无法忠实表达的能力一律显式关闭。 */
const COMMAND_RUNNER_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsSessionListing: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

/**
 * 可注入的最小子进程句柄。测试用 fake 实现；默认实现直接复用 node:child_process
 * 的 ChildProcess（经类型收窄后结构兼容）。
 */
export interface ChildProcessLike {
  readonly stdout: { on(event: "data", listener: (chunk: string) => void): unknown } | null;
  readonly stderr: { on(event: "data", listener: (chunk: string) => void): unknown } | null;
  kill(signal?: string): boolean;
  on(event: "close", listener: (code: number | null, signal: string | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

/** 可注入 spawn 依赖：每轮 run 新建一个子进程。 */
export type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string> },
) => ChildProcessLike;

/** 默认 spawn：捕获 stdout/stderr，忽略 stdin，把 output 编码切到 utf8。 */
function defaultSpawn(
  command: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string> },
): ChildProcessLike {
  const child = nodeSpawn(command, args, {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  return child as unknown as ChildProcessLike;
}

/** 把 AgentPromptInput 规整为单条文本：text block 拼接，image/attachment 丢弃并计 1 次 warn。 */
function promptToText(prompt: AgentPromptInput, warn: () => void): string {
  if (typeof prompt === "string") {
    return prompt;
  }
  let dropped = false;
  const text = prompt
    .flatMap((block) => {
      if (block.type === "text") {
        return [block.text];
      }
      dropped = true;
      return [];
    })
    .join("\n");
  if (dropped) {
    warn();
  }
  return text;
}

interface CommandRunnerAgentClientOptions {
  logger: Logger;
  provider: AgentProvider;
  spec: CommandRunnerProviderSpec;
  spawn?: SpawnFn;
}

/**
 * 通用 command-runner AgentClient：把「每轮 spawn 子进程捕获 stdout/NDJSON」的
 * 本地 CLI（mir/mojo/dsh）包装成 AgentClient。不持久 PTY，每轮 run 新建子进程。
 */
export class CommandRunnerAgentClient implements AgentClient {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags = COMMAND_RUNNER_CAPABILITIES;
  private readonly logger: Logger;
  private readonly spec: CommandRunnerProviderSpec;
  private readonly spawn: SpawnFn;

  constructor(options: CommandRunnerAgentClientOptions) {
    this.logger = options.logger;
    this.provider = options.provider;
    this.spec = options.spec;
    this.spawn = options.spawn ?? defaultSpawn;
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    return new CommandRunnerAgentSession({
      logger: this.logger,
      spec: this.spec,
      config,
      launchContext,
      // 每会话生成一个原生 session id：mir 的 --session-id 每次 spawn 都必须有值，
      // mojo 的 -r 也复用同一 id 续接。
      resumeId: randomUUID(),
      spawn: this.spawn,
    });
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    const resumeId = handle.nativeHandle ?? handle.sessionId;
    return new CommandRunnerAgentSession({
      logger: this.logger,
      spec: this.spec,
      config: {
        ...overrides,
        provider: this.provider,
        cwd: overrides?.cwd ?? process.cwd(),
      },
      launchContext,
      resumeId,
      spawn: this.spawn,
    });
  }

  async fetchCatalog(): Promise<ProviderCatalog> {
    // model/effort 探测不在本适配器做；显式配置的 model 经 modelFlag 透传。
    return { models: [], modes: [] };
  }

  async listImportableSessions(): Promise<ImportableProviderSession[]> {
    // 不枚举磁盘会话。
    return [];
  }

  async isAvailable(): Promise<boolean> {
    const launch = await resolveProviderLaunch({ defaultBinary: this.spec.executable });
    const availability = await checkProviderLaunchAvailable(launch);
    return availability.available;
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    const entries: DiagnosticEntry[] = [
      { label: "Provider ID", value: this.provider },
      { label: "Configured command", value: this.spec.executable },
    ];
    try {
      const launch = await resolveProviderLaunch({ defaultBinary: this.spec.executable });
      const availability = await checkProviderLaunchAvailable(launch);
      entries.push(
        ...(await buildBinaryDiagnosticRows(launch, availability, {
          binaryLabel: "Launcher binary",
          versionCommand: { command: this.spec.executable, args: ["--version"] },
        })),
      );
    } catch (error) {
      entries.push({
        label: "Launcher binary",
        value: `error: ${toDiagnosticErrorMessage(error)}`,
      });
    }
    return { diagnostic: formatProviderDiagnostic(`${this.provider} (command-runner)`, entries) };
  }

  async shutdown(): Promise<void> {
    // 无客户端级后台进程；session 自身经 close() 释放子进程。
  }
}

interface CommandRunnerAgentSessionOptions {
  logger: Logger;
  spec: CommandRunnerProviderSpec;
  config: AgentSessionConfig;
  launchContext?: AgentLaunchContext;
  resumeId: string | null;
  spawn: SpawnFn;
}

interface ActiveTurn {
  turnId: string;
  resolve(result: AgentRunResult): void;
  completed: Promise<AgentRunResult>;
}

/** 通用 command-runner AgentSession：每轮 spawn 一次子进程捕获 stdout/NDJSON。 */
export class CommandRunnerAgentSession implements AgentSession {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags = COMMAND_RUNNER_CAPABILITIES;
  /** 原生 session id（spec.resume 支持时复用），fresh session 为 createSession 生成的 id。 */
  readonly id: string | null;
  private readonly logger: Logger;
  private readonly spec: CommandRunnerProviderSpec;
  private readonly config: AgentSessionConfig;
  private readonly launchContext?: AgentLaunchContext;
  private readonly spawn: SpawnFn;
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  private readonly history: AgentStreamEvent[] = [];

  private child: ChildProcessLike | null = null;
  private model: string | null;
  private activeTurn: ActiveTurn | null = null;
  private turnStarted = false;
  private turnCompleted = false;
  private canceled = false;
  private outputBuffer = "";
  private accumulatedText = "";
  // 完整原始累积输出（raw stdout），供 spec.reduceFinal 抽取最终回答；与流式
  // accumulatedText（parseOutput 展平后）分离，不改流式 timeline 语义。
  private rawOutput = "";
  private timeline: AgentTimelineItem[] = [];

  constructor(options: CommandRunnerAgentSessionOptions) {
    this.logger = options.logger;
    this.spec = options.spec;
    this.config = options.config;
    this.launchContext = options.launchContext;
    this.id = options.resumeId;
    this.model = options.config.model ?? null;
    this.provider = options.config.provider;
    this.spawn = options.spawn;
  }

  async run(prompt: AgentPromptInput): Promise<AgentRunResult> {
    const { turnId } = await this.startTurn(prompt);
    const turn = this.activeTurn;
    if (!turn || turn.turnId !== turnId) {
      throw new Error("Command-runner turn did not start");
    }
    return turn.completed;
  }

  async startTurn(prompt: AgentPromptInput): Promise<AgentTurnStart> {
    if (this.activeTurn) {
      throw new Error(`Command-runner provider '${this.provider}' already has an active turn`);
    }
    const text = promptToText(prompt, () =>
      this.logger.warn(
        { provider: this.provider },
        "Command-runner prompt dropped non-text content blocks",
      ),
    );
    const turnId = randomUUID();
    const turn = this.createActiveTurn(turnId);
    this.activeTurn = turn;
    this.resetTurnState();

    this.emitTurnStarted(turnId);
    this.spawnChild(text);

    return { turnId };
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    for (const event of this.history) {
      yield event;
    }
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    return {
      provider: this.provider,
      sessionId: this.id,
      model: this.model,
      modeId: null,
    };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return [];
  }

  async getCurrentMode(): Promise<string | null> {
    return null;
  }

  async setMode(): Promise<void> {
    // 无 modes 面；no-op。
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [];
  }

  async respondToPermission(_requestId: string, _response: AgentPermissionResponse): Promise<void> {
    // question 往返不支持：一律 no-op。
  }

  describePersistence(): AgentPersistenceHandle | null {
    if (!this.spec.resume || !this.id) {
      return null;
    }
    return { provider: this.provider, sessionId: this.id, nativeHandle: this.id };
  }

  async interrupt(): Promise<void> {
    const turn = this.activeTurn;
    if (!turn) {
      return;
    }
    this.canceled = true;
    this.child?.kill("SIGTERM");
    this.resolveCanceledTurn(turn);
  }

  async close(): Promise<void> {
    this.child?.kill("SIGTERM");
    this.child = null;
    this.listeners.clear();
  }

  async setModel(modelId: string | null): Promise<void> {
    this.model = modelId;
  }

  private createActiveTurn(turnId: string): ActiveTurn {
    let resolve!: (result: AgentRunResult) => void;
    const completed = new Promise<AgentRunResult>((promiseResolve) => {
      resolve = promiseResolve;
    });
    return { turnId, resolve, completed };
  }

  private resetTurnState(): void {
    this.turnStarted = false;
    this.turnCompleted = false;
    this.canceled = false;
    this.outputBuffer = "";
    this.accumulatedText = "";
    this.rawOutput = "";
    this.timeline = [];
  }

  private emitTurnStarted(turnId: string): void {
    if (this.turnStarted) {
      return;
    }
    this.turnStarted = true;
    this.emit({ type: "turn_started", provider: this.provider, turnId });
  }

  private spawnChild(text: string): void {
    const input = {
      ...(this.id ? { resumeId: this.id } : {}),
      ...(this.model ? { model: this.model } : {}),
    };
    const flags = this.spec.buildArgs(input);
    const args = this.spec.promptFlag ? [this.spec.promptFlag, text, ...flags] : [...flags, text];

    let child: ChildProcessLike;
    try {
      child = this.spawn(this.spec.executable, args, {
        cwd: this.config.cwd,
        env: this.launchContext?.env,
      });
    } catch (error) {
      this.failTurn(error);
      return;
    }
    this.child = child;
    child.stdout?.on("data", (chunk) => this.handleStdout(chunk));
    child.stderr?.on("data", (chunk) => this.handleStderr(chunk));
    child.on("error", (error) => this.handleSpawnError(error));
    child.on("close", (_code, _signal) => this.handleClose());
  }

  private handleStdout(chunk: string): void {
    const normalized = chunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    this.rawOutput += normalized;
    this.outputBuffer += normalized;
    const lines = this.outputBuffer.split("\n");
    this.outputBuffer = lines.pop() ?? "";
    for (const line of lines) {
      for (const segment of this.spec.parseOutput(line)) {
        this.emitAssistantMessage(segment);
      }
    }
  }

  private handleStderr(chunk: string): void {
    const trimmed = chunk.trim();
    if (trimmed.length > 0) {
      this.logger.warn({ provider: this.provider, stderr: trimmed }, "command-runner stderr");
    }
  }

  private handleSpawnError(error: Error): void {
    this.logger.warn({ err: error, provider: this.provider }, "command-runner spawn failed");
    this.failTurn(error);
  }

  private handleClose(): void {
    this.flushOutputBuffer();
    const turn = this.activeTurn;
    if (!turn) {
      return;
    }
    if (this.canceled) {
      return;
    }
    this.completeTurn(turn);
  }

  private flushOutputBuffer(): void {
    if (this.outputBuffer.length === 0) {
      return;
    }
    const segments = this.spec.parseOutput(this.outputBuffer);
    this.outputBuffer = "";
    for (const segment of segments) {
      this.emitAssistantMessage(segment);
    }
  }

  private emitAssistantMessage(text: string): void {
    this.accumulatedText += `${text}\n`;
    const item: AgentTimelineItem = { type: "assistant_message", text };
    this.timeline.push(item);
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId: this.activeTurn?.turnId,
      item,
    });
  }

  /** 最终回答：经 spec.reduceFinal 抽取（mir 缺省原样返回累积文本）；timeline 不受影响。 */
  private computeFinalText(): string {
    return (this.spec.reduceFinal?.(this.rawOutput) ?? this.accumulatedText.trim()).trim();
  }

  private completeTurn(turn: ActiveTurn): void {
    if (!this.turnStarted || this.turnCompleted) {
      return;
    }
    this.turnCompleted = true;
    this.emit({ type: "turn_completed", provider: this.provider, turnId: turn.turnId });
    this.activeTurn = null;
    this.child = null;
    turn.resolve({
      sessionId: this.id ?? "",
      finalText: this.computeFinalText(),
      timeline: this.timeline,
      canceled: false,
    });
  }

  private failTurn(error: unknown): void {
    const turn = this.activeTurn;
    if (!turn) {
      return;
    }
    if (this.turnCompleted) {
      return;
    }
    this.turnCompleted = true;
    this.emit({
      type: "turn_failed",
      provider: this.provider,
      error: toDiagnosticErrorMessage(error),
      turnId: turn.turnId,
    });
    this.activeTurn = null;
    this.child = null;
    turn.resolve({
      sessionId: this.id ?? "",
      finalText: this.computeFinalText(),
      timeline: this.timeline,
      canceled: false,
    });
  }

  private resolveCanceledTurn(turn: ActiveTurn): void {
    if (this.turnCompleted) {
      return;
    }
    this.turnCompleted = true;
    this.emit({
      type: "turn_canceled",
      provider: this.provider,
      reason: "Interrupted",
      turnId: turn.turnId,
    });
    this.activeTurn = null;
    this.child = null;
    turn.resolve({
      sessionId: this.id ?? "",
      finalText: this.computeFinalText(),
      timeline: this.timeline,
      canceled: true,
    });
  }

  private emit(event: AgentStreamEvent): void {
    this.history.push(event);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.logger.warn({ err: error, provider: this.provider }, "Command-runner listener failed");
      }
    }
  }
}
