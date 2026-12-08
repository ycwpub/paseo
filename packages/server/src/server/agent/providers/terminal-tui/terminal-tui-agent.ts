import { randomUUID } from "node:crypto";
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
import { createTerminal, type TerminalSession } from "../../../../terminal/terminal.js";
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
import type { TerminalTuiProviderSpec } from "./terminal-tui-specs.js";

/** 诚实的最小能力面：PTY 文本注入无法忠实表达的能力一律显式关闭。 */
const TERMINAL_TUI_CAPABILITIES: AgentCapabilityFlags = {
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

/** ready 输出等待超时（超时仍注入并 warn，不阻塞）。 */
const READY_TIMEOUT_MS = 3000;

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
// 与 terminal.ts 内部同款的最小 ANSI 剥离正则（该函数模块私有未导出）。
const ANSI_SEQUENCE_PATTERN = new RegExp(
  `${ESC}(?:[@-Z\\\\-_]|\\[[0-?]*[ -/]*[@-~]|\\].*?(?:${BEL}|${ESC}\\\\))`,
  "g",
);

function stripAnsiSequences(input: string): string {
  return input.replace(ANSI_SEQUENCE_PATTERN, "");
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

interface TerminalTuiAgentClientOptions {
  logger: Logger;
  provider: AgentProvider;
  spec: TerminalTuiProviderSpec;
}

/**
 * 通用 terminal-tui AgentClient：把「无 SDK/ACP/RPC 的终端 TUI CLI」包装成
 * AgentClient，经 createTerminal 的 PTY 桥做文本注入与输出订阅。
 */
export class TerminalTuiAgentClient implements AgentClient {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags = TERMINAL_TUI_CAPABILITIES;
  private readonly logger: Logger;
  private readonly spec: TerminalTuiProviderSpec;

  constructor(options: TerminalTuiAgentClientOptions) {
    this.logger = options.logger;
    this.provider = options.provider;
    this.spec = options.spec;
  }

  async createSession(
    config: AgentSessionConfig,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    return new TerminalTuiAgentSession({
      logger: this.logger,
      spec: this.spec,
      config,
      launchContext,
      resumeId: null,
    });
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    const resumeId = handle.nativeHandle ?? handle.sessionId;
    return new TerminalTuiAgentSession({
      logger: this.logger,
      spec: this.spec,
      config: {
        ...overrides,
        provider: this.provider,
        cwd: overrides?.cwd ?? process.cwd(),
      },
      launchContext,
      resumeId,
    });
  }

  async fetchCatalog(): Promise<ProviderCatalog> {
    // model/effort 探测不在本适配器做；显式配置的 model 经 --model 透传。
    return { models: [], modes: [] };
  }

  async listImportableSessions(): Promise<ImportableProviderSession[]> {
    // 不枚举磁盘会话（openCode 同族 SQLite / lease / transcript 发现不在本适配器做）。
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
    return { diagnostic: formatProviderDiagnostic(`${this.provider} (terminal-TUI)`, entries) };
  }

  async shutdown(): Promise<void> {
    // 无客户端级后台进程；session 自身经 close() 释放。
  }
}

interface TerminalTuiAgentSessionOptions {
  logger: Logger;
  spec: TerminalTuiProviderSpec;
  config: AgentSessionConfig;
  launchContext?: AgentLaunchContext;
  resumeId: string | null;
}

interface ActiveTurn {
  turnId: string;
  resolve(result: AgentRunResult): void;
  completed: Promise<AgentRunResult>;
}

/** 通用 terminal-tui AgentSession：懒 spawn 一次，文本注入 + 输出订阅 + exit/cancel。 */
export class TerminalTuiAgentSession implements AgentSession {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags = TERMINAL_TUI_CAPABILITIES;
  /** 原生 resume 句柄（spec.resume 支持时），fresh session 为 null。 */
  readonly id: string | null;
  private readonly logger: Logger;
  private readonly spec: TerminalTuiProviderSpec;
  private readonly config: AgentSessionConfig;
  private readonly launchContext?: AgentLaunchContext;
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  private readonly history: AgentStreamEvent[] = [];
  private readonly readyResolvers = new Set<() => void>();

  private terminal: TerminalSession | null = null;
  private model: string | null;
  private activeTurn: ActiveTurn | null = null;
  private turnStarted = false;
  private turnCompleted = false;
  private canceled = false;
  private initialPromptInjected = false;
  private outputBuffer = "";
  private accumulatedText = "";
  private timeline: AgentTimelineItem[] = [];

  constructor(options: TerminalTuiAgentSessionOptions) {
    this.logger = options.logger;
    this.spec = options.spec;
    this.config = options.config;
    this.launchContext = options.launchContext;
    this.id = options.resumeId;
    this.model = options.config.model ?? null;
    this.provider = options.config.provider;
  }

  async run(prompt: AgentPromptInput): Promise<AgentRunResult> {
    const { turnId } = await this.startTurn(prompt);
    const turn = this.activeTurn;
    if (!turn || turn.turnId !== turnId) {
      throw new Error("Terminal-TUI turn did not start");
    }
    return turn.completed;
  }

  async startTurn(prompt: AgentPromptInput): Promise<AgentTurnStart> {
    if (this.activeTurn) {
      throw new Error(`Terminal-TUI provider '${this.provider}' already has an active turn`);
    }
    const text = promptToText(prompt, () =>
      this.logger.warn(
        { provider: this.provider },
        "Terminal-TUI prompt dropped non-text content blocks",
      ),
    );
    const turnId = randomUUID();
    const turn = this.createActiveTurn(turnId);
    this.activeTurn = turn;
    this.resetTurnState();

    this.emitTurnStarted(turnId);
    await this.ensureTerminalAndInject(text);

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
    if (this.terminal) {
      this.terminal.send({ type: "input", data: this.spec.cancelKey });
      this.terminal.kill();
    }
    this.resolveCanceledTurn(turn);
  }

  async close(): Promise<void> {
    if (this.terminal) {
      await this.terminal.killAndWait();
    }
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
    this.timeline = [];
    for (const resolver of this.readyResolvers) {
      resolver();
    }
    this.readyResolvers.clear();
  }

  private emitTurnStarted(turnId: string): void {
    if (this.turnStarted) {
      return;
    }
    this.turnStarted = true;
    this.emit({ type: "turn_started", provider: this.provider, turnId });
  }

  private async ensureTerminalAndInject(text: string): Promise<void> {
    const useInitialPrompt =
      this.spec.initialPromptFlag !== undefined && !this.initialPromptInjected;
    if (!this.terminal) {
      const args = this.buildLaunchArgs(useInitialPrompt ? text : null);
      this.terminal = await this.spawnTerminal(args);
      this.attachTerminal(this.terminal);
    }
    if (useInitialPrompt) {
      this.initialPromptInjected = true;
      return;
    }
    await this.waitForReady(READY_TIMEOUT_MS);
    this.injectInput(text);
  }

  private buildLaunchArgs(text: string | null): string[] {
    const args = this.spec.buildArgs({
      ...(this.id ? { resumeId: this.id } : {}),
      ...(this.model ? { model: this.model } : {}),
    });
    if (text !== null && this.spec.initialPromptFlag) {
      args.push(this.spec.initialPromptFlag, text);
    }
    return args;
  }

  private async spawnTerminal(args: string[]): Promise<TerminalSession> {
    return createTerminal({
      cwd: this.config.cwd,
      workspaceId: "terminal-tui",
      command: this.spec.executable,
      args,
      env: this.launchContext?.env,
      rows: 24,
      cols: 120,
      name: this.spec.executable,
    });
  }

  private attachTerminal(terminal: TerminalSession): void {
    terminal.subscribe((message) => {
      if (message.type === "output") {
        this.handleOutput(message.data);
      }
    });
    terminal.onExit(() => {
      this.handleExit();
    });
  }

  private handleOutput(data: string): void {
    const cleaned = stripAnsiSequences(data).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    this.outputBuffer += cleaned;
    this.flushOutputLines();
    this.notifyReady();
  }

  private flushOutputLines(): void {
    const lines = this.outputBuffer.split("\n");
    this.outputBuffer = lines.pop() ?? "";
    for (const line of lines) {
      const text = line.trimEnd();
      if (!text.trim()) {
        continue;
      }
      this.emitAssistantMessage(text);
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

  private notifyReady(): void {
    if (!this.spec.readyPattern || this.readyResolvers.size === 0) {
      return;
    }
    if (!this.spec.readyPattern.test(this.readyText())) {
      return;
    }
    for (const resolver of Array.from(this.readyResolvers)) {
      resolver();
    }
  }

  private waitForReady(timeoutMs: number): Promise<void> {
    if (!this.spec.readyPattern || this.spec.readyPattern.test(this.readyText())) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let pendingResolve: (() => void) | null = resolve;
      const settle = (): void => {
        if (!pendingResolve) {
          return;
        }
        const fn = pendingResolve;
        pendingResolve = null;
        clearTimeout(timer);
        this.readyResolvers.delete(settle);
        fn();
      };
      const timer = setTimeout(() => {
        this.logger.warn(
          { provider: this.provider },
          "Terminal-TUI ready pattern not matched before timeout; injecting anyway",
        );
        settle();
      }, timeoutMs);
      this.readyResolvers.add(settle);
    });
  }

  /** 完整已见输出（已 emit 行 + 当前未换行缓冲），供 ready 正则匹配。 */
  private readyText(): string {
    return this.accumulatedText + this.outputBuffer;
  }

  private injectInput(text: string): void {
    this.terminal?.send({ type: "input", data: `${text}\r` });
  }

  private handleExit(): void {
    this.flushOutputLines();
    const turn = this.activeTurn;
    if (!turn) {
      return;
    }
    if (this.canceled) {
      return;
    }
    this.completeTurn(turn);
  }

  private completeTurn(turn: ActiveTurn): void {
    if (!this.turnStarted || this.turnCompleted) {
      return;
    }
    this.turnCompleted = true;
    this.emit({ type: "turn_completed", provider: this.provider, turnId: turn.turnId });
    this.activeTurn = null;
    turn.resolve({
      sessionId: this.id ?? "",
      finalText: this.accumulatedText.trim(),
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
    turn.resolve({
      sessionId: this.id ?? "",
      finalText: this.accumulatedText.trim(),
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
        this.logger.warn({ err: error, provider: this.provider }, "Terminal-TUI listener failed");
      }
    }
  }
}
