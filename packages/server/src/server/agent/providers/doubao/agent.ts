import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentClientInstallation,
  AgentLaunchContext,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentRunOptions,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
  FetchCatalogOptions,
  ImportProviderSessionContext,
  ImportProviderSessionInput,
  ImportableProviderSession,
  ListImportableSessionsOptions,
  ProviderRefreshContext,
} from "../../agent-sdk-types.js";
import {
  checkProviderLaunchAvailable,
  createProviderEnv,
  resolveProviderLaunch,
  type ProviderRuntimeSettings,
} from "../../provider-launch-config.js";
import { importSessionFromPersistence } from "../../provider-session-import.js";
import { runProviderRefreshActivity } from "../../provider-refresh-deadline.js";
import { composeSystemPromptParts } from "../../system-prompt.js";
import { runProviderTurn } from "../provider-runner.js";
import {
  runDoubaoProcess,
  DoubaoProcessOwnershipError,
  type DoubaoProcessOptions,
  type DoubaoProcessResult,
} from "./process.js";
import { assertDoubaoAuditInactive } from "./audit-boundary.js";
import { createDoubaoInstallation } from "./doubao-installation.js";
import { parseDoubaoPrompt, stageDoubaoPrompt, type DoubaoPrompt } from "./prompt.js";
import type { LatestReleaseLookup } from "../release-check.js";
import {
  DoubaoStreamMapper,
  parseDoubaoHistory,
  parseDoubaoModels,
  parseDoubaoSessions,
  type DoubaoTerminal,
  type DoubaoMappedFrame,
} from "./protocol.js";

export const DOUBAO_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsSessionListing: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsNativePaseoTools: false,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsApprovals: false,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

export const DOUBAO_MODES = [
  {
    id: "ask_risky",
    label: "CLI 风险检查",
    description: "由 Doubao 检查工具风险；需要交互确认时终止，并返回错误",
    icon: "Shield",
    colorTier: "safe",
  },
];

interface DoubaoClientOptions {
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  lookupLatestRelease?: LatestReleaseLookup;
}

async function validateConfig(
  config: AgentSessionConfig,
  context?: AgentLaunchContext,
): Promise<void> {
  if (context?.managedDelegatedEgress || context?.managedModel) {
    throw new Error("Doubao does not support managed Project execution or tool auditing");
  }
  await assertDoubaoAuditInactive(context);
  if (context?.configuredAgentHooks?.nativeEvents.length) {
    throw new Error("Doubao does not support configured agent hooks");
  }
  if (context?.paseoTools) throw new Error("Doubao does not support native Paseo tool injection");
  if (Object.keys(config.mcpServers ?? {}).length) {
    throw new Error("Doubao does not support Paseo MCP server injection");
  }
  z.object({})
    .strict()
    .parse(config.providerOptions ?? {});
  if (config.toolPolicy?.preapproved.length) {
    throw new Error("Doubao does not support exact tool preapproval");
  }
  if (Object.keys(config.featureValues ?? {}).length) {
    throw new Error("Doubao does not support feature overrides");
  }
  if (config.modeId && config.modeId !== "ask_risky") {
    throw new Error(`Unsupported Doubao mode: ${config.modeId}`);
  }
}

function nativeId(id: string): string {
  return z.string().regex(/^\d+$/, "Doubao requires a numeric native session ID").parse(id);
}

function turnInput(config: AgentSessionConfig, sessionId: string | null, text: string) {
  const args = ["-C", config.cwd];
  if (sessionId) args.push("--resume", sessionId);
  args.push("-p", "-", "--output-format", "stream-json", "--permission-mode", "ask_risky");
  if (config.model) args.push("--model", config.model);
  if (config.thinkingOptionId) args.push("--effort", config.thinkingOptionId);
  const instructions = composeSystemPromptParts(
    config.systemPrompt,
    config.daemonAppendSystemPrompt,
  );
  // CLI has no system/developer field: this is explicitly a user-level preamble.
  const input = instructions
    ? `<paseo_instructions>\n${instructions}\n</paseo_instructions>\n\n${text}`
    : text;
  return { args, cwd: config.cwd, input };
}

async function canonicalCwd(cwd: string): Promise<string> {
  return realpath(cwd).catch(() => resolve(cwd));
}

async function filterWorkspaceSessions(
  sessions: ImportableProviderSession[],
  cwd: string,
): Promise<ImportableProviderSession[]> {
  const expected = await canonicalCwd(cwd);
  const paths = await Promise.all(sessions.map((session) => canonicalCwd(session.cwd)));
  return sessions.filter((_, index) => paths[index] === expected);
}

interface ActiveTurn {
  id: string;
  controller: AbortController;
  done: Promise<void>;
  ownershipError?: Error;
}

class DoubaoAgentSession implements AgentSession {
  readonly provider = "doubao";
  readonly capabilities = DOUBAO_CAPABILITIES;
  private sessionId: string | null;
  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private active: ActiveTurn | null = null;
  private closed = false;

  constructor(
    private readonly client: DoubaoAgentClient,
    private readonly config: AgentSessionConfig,
    private readonly launchContext?: AgentLaunchContext,
    sessionId?: string,
  ) {
    this.sessionId = sessionId ?? null;
  }

  get id() {
    return this.sessionId;
  }

  subscribe(callback: (event: AgentStreamEvent) => void) {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  private emit(event: AgentStreamEvent): void {
    for (const callback of this.subscribers) {
      try {
        callback(event);
      } catch (error) {
        this.client.logSubscriberError(error);
      }
    }
  }

  async run(prompt: AgentPromptInput, options?: AgentRunOptions) {
    let lastMessageId: string | undefined;
    let currentText = "";
    return runProviderTurn({
      prompt,
      runOptions: options,
      startTurn: this.startTurn.bind(this),
      subscribe: this.subscribe.bind(this),
      getSessionId: () => this.sessionId ?? "",
      reduceFinalText: ({ current, item }) => {
        if (item.type !== "assistant_message") return current;
        if (item.messageId !== lastMessageId) {
          currentText = "";
          lastMessageId = item.messageId;
        }
        currentText += item.text;
        return currentText;
      },
    });
  }

  async startTurn(prompt: AgentPromptInput, options?: AgentRunOptions) {
    if (this.closed) throw new Error("Doubao session is closed");
    if (this.active) throw new Error("Doubao session already has an active turn");
    if (
      options?.outputSchema !== undefined ||
      options?.maxThinkingTokens !== undefined ||
      options?.resumeFrom !== undefined
    ) {
      throw new Error("Doubao does not support output schemas, token budgets or per-turn resume");
    }
    const parsed = parseDoubaoPrompt(prompt);
    const controller = new AbortController();
    const id = randomUUID();
    let finish!: () => void;
    const done = new Promise<void>((resolveDone) => {
      finish = resolveDone;
    });
    this.active = { id, controller, done };
    this.emit({ type: "turn_started", provider: this.provider, turnId: id });
    this.emit({
      type: "timeline",
      provider: this.provider,
      turnId: id,
      item: { type: "user_message", text: parsed.text, clientMessageId: options?.clientMessageId },
    });
    // Reserve ownership before asynchronous launch resolution so immediate interrupt is safe.
    void this.executeTurn({ id, controller, prompt: parsed }).finally(finish);
    return { turnId: id };
  }

  private async executeTurn(input: {
    id: string;
    controller: AbortController;
    prompt: DoubaoPrompt;
  }) {
    const mapper = new DoubaoStreamMapper();
    let terminal: DoubaoTerminal | undefined;
    let diagnostic: string | undefined;
    let staged: Awaited<ReturnType<typeof stageDoubaoPrompt>> | undefined;
    try {
      await validateConfig(this.config, this.launchContext);
      staged = await stageDoubaoPrompt(input.prompt, input.controller.signal);
      const result = await this.client.invoke(
        {
          ...turnInput(this.config, this.sessionId, staged.text),
          signal: input.controller.signal,
          timeoutMs: 15 * 60_000,
          onLine: (line) => {
            const frame = mapper.consume(JSON.parse(line));
            this.emitFrame(frame, input.id);
            if (frame.terminal) terminal = frame.terminal;
          },
        },
        this.launchContext,
      );
      diagnostic = result.stderr || undefined;
      if (!terminal) throw new Error("Doubao exited without a terminal result");
      if (!this.sessionId && terminal.status === "completed") {
        throw new Error("Doubao returned no native session ID");
      }
      if (result.exitCode !== 0 && terminal.status === "completed") {
        throw new Error(`Doubao CLI exited with code ${result.exitCode}`);
      }
    } catch (error) {
      if (error instanceof DoubaoProcessOwnershipError && this.active) {
        this.active.ownershipError = error;
      }
      terminal = {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      await staged?.cleanup();
    } catch (error) {
      terminal = {
        status: "failed",
        error: `Doubao image cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    this.finishTurn(input, mapper, terminal, diagnostic);
  }

  private emitFrame(frame: DoubaoMappedFrame, turnId: string): void {
    if (frame.sessionId) {
      if (this.sessionId && this.sessionId !== frame.sessionId) {
        throw new Error("Doubao changed the native session identity during resume");
      }
      if (!this.sessionId) {
        this.sessionId = frame.sessionId;
        this.emit({
          type: "thread_started",
          provider: this.provider,
          sessionId: frame.sessionId,
        });
      }
    }
    for (const item of frame.items) {
      this.emit({ type: "timeline", provider: this.provider, turnId, item });
    }
  }

  private finishTurn(
    input: { id: string; controller: AbortController },
    mapper: DoubaoStreamMapper,
    terminal: DoubaoTerminal | undefined,
    diagnostic: string | undefined,
  ): void {
    const ownershipError = this.active?.ownershipError;
    const canceled = input.controller.signal.aborted && !ownershipError;
    if (canceled || terminal?.status === "failed") {
      for (const item of mapper.cancelTools())
        this.emit({
          type: "timeline",
          provider: this.provider,
          turnId: input.id,
          item,
        });
    }
    if (!ownershipError) this.active = null;
    // Terminal notification follows process close, not merely the upstream result frame.
    if (canceled)
      this.emit({
        type: "turn_canceled",
        provider: this.provider,
        turnId: input.id,
        reason: "Interrupted",
      });
    else if (terminal?.status === "failed")
      this.emit({
        type: "turn_failed",
        provider: this.provider,
        turnId: input.id,
        error: terminal.error,
        code: terminal.code,
        diagnostic,
      });
    else this.emit({ type: "turn_completed", provider: this.provider, turnId: input.id });
  }

  async interrupt(): Promise<void> {
    const active = this.active;
    if (!active) return;
    active.controller.abort();
    await active.done;
    if (active.ownershipError) throw active.ownershipError;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.interrupt();
    this.subscribers.clear();
    this.client.release(this);
  }

  describePersistence(): AgentPersistenceHandle | null {
    return this.sessionId
      ? {
          provider: this.provider,
          sessionId: this.sessionId,
          nativeHandle: this.sessionId,
          metadata: { ...this.config, daemonAppendSystemPrompt: undefined },
        }
      : null;
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    if (!this.sessionId) return;
    const result = await this.client.invoke(
      {
        args: ["-C", this.config.cwd, "--export", this.sessionId],
        cwd: this.config.cwd,
        timeoutMs: 60_000,
      },
      this.launchContext,
    );
    if (result.exitCode !== 0) throw new Error(`Doubao history export failed: ${result.stderr}`);
    for (const item of parseDoubaoHistory(JSON.parse(result.stdout))) {
      yield { type: "timeline", provider: this.provider, item };
    }
  }

  async getRuntimeInfo() {
    return {
      provider: this.provider,
      sessionId: this.sessionId,
      model: this.config.model ?? null,
      thinkingOptionId: this.config.thinkingOptionId ?? null,
      modeId: "ask_risky",
      extra: { instructionTransport: "user-preamble" },
    };
  }
  async getAvailableModes() {
    return DOUBAO_MODES;
  }
  async getCurrentMode() {
    return "ask_risky";
  }
  async setMode(modeId: string) {
    if (modeId !== "ask_risky") throw new Error(`Unsupported Doubao mode: ${modeId}`);
  }
  getPendingPermissions() {
    return [];
  }
  async respondToPermission() {
    throw new Error("Doubao CLI has no bidirectional approval protocol");
  }
  async listCommands() {
    return [];
  }
  async setModel(modelId: string | null) {
    if (this.active) throw new Error("Cannot change Doubao model during a turn");
    this.config.model = modelId ?? undefined;
    this.emit({
      type: "model_changed",
      provider: this.provider,
      runtimeInfo: await this.getRuntimeInfo(),
    });
  }
  async setThinkingOption(thinkingOptionId: string | null) {
    if (this.active) throw new Error("Cannot change Doubao effort during a turn");
    this.config.thinkingOptionId = thinkingOptionId ?? undefined;
    this.emit({ type: "thinking_option_changed", provider: this.provider, thinkingOptionId });
  }
}

export class DoubaoAgentClient implements AgentClient {
  readonly provider = "doubao";
  readonly capabilities = DOUBAO_CAPABILITIES;
  readonly rejectsPaseoMcpInjection = true as const;
  // Doubao's Cronet stack cannot send Proxy-Authorization on Linux HTTPS CONNECT.
  readonly skipsCollectionEgressProxy = true as const;
  readonly installation: AgentClientInstallation;
  private readonly sessions = new Set<DoubaoAgentSession>();
  constructor(private readonly options: DoubaoClientOptions) {
    this.installation = createDoubaoInstallation(
      options.runtimeSettings,
      options.lookupLatestRelease,
    );
  }

  logSubscriberError(error: unknown): void {
    this.options.logger.warn({ err: error }, "Doubao subscriber failed");
  }
  release(session: DoubaoAgentSession) {
    this.sessions.delete(session);
  }

  private environment(context?: AgentLaunchContext) {
    const env = createProviderEnv({
      runtimeSettings: this.options.runtimeSettings,
      overlays: [context?.env],
    });
    context?.finalizeEnv?.({ ...env });
    return env;
  }

  async invoke(input: Omit<DoubaoProcessOptions, "command" | "env">, context?: AgentLaunchContext) {
    const launch = await resolveProviderLaunch({
      defaultBinary: "doubao",
      commandConfig: this.options.runtimeSettings?.command,
    });
    const options = {
      ...input,
      command: launch.command,
      args: [...launch.args, ...input.args],
      env: this.environment(context),
    };
    const deadline = Date.now() + input.timeoutMs;
    let receivedLine = false;
    const run = (timeoutMs: number) =>
      runDoubaoProcess({
        ...options,
        timeoutMs,
        ...(input.onLine
          ? {
              onLine: (line: string) => {
                receivedLine = true;
                input.onLine!(line);
              },
            }
          : {}),
      });
    const result = await run(input.timeoutMs);
    // CLI can connect to an old shared service while it is shutting down.
    // Retry only its explicit connection failure, before any native output.
    if (isStartupFailure(result, receivedLine) && Date.now() < deadline) {
      input.signal?.throwIfAborted();
      this.options.logger.warn("Retrying Doubao shared-service startup connection once");
      return run(deadline - Date.now());
    }
    return result;
  }

  async createSession(config: AgentSessionConfig, context?: AgentLaunchContext) {
    await validateConfig(config, context);
    this.environment(context);
    const session = new DoubaoAgentSession(this, { ...config, provider: this.provider }, context);
    this.sessions.add(session);
    return session;
  }

  async resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    context?: AgentLaunchContext,
  ) {
    if (handle.provider !== this.provider) throw new Error("Doubao persistence provider mismatch");
    const id = nativeId(handle.nativeHandle ?? handle.sessionId);
    const metadata = handle.metadata ?? {};
    const cwd = overrides?.cwd ?? z.string().parse(metadata.cwd);
    const config: AgentSessionConfig = { ...metadata, ...overrides, provider: this.provider, cwd };
    await validateConfig(config, context);
    this.environment(context);
    const session = new DoubaoAgentSession(this, config, context, id);
    this.sessions.add(session);
    return session;
  }

  async fetchCatalog(options: FetchCatalogOptions, context?: ProviderRefreshContext) {
    const cwd = options.scope === "workspace" ? options.cwd : homedir();
    const result = await runProviderRefreshActivity(context, "doubao.model.list", () =>
      this.invoke({
        args: ["-C", cwd, "model", "list", "--json"],
        cwd,
        timeoutMs: 60_000,
        signal: context?.signal,
      }),
    );
    if (result.exitCode !== 0) throw new Error(`Doubao model discovery failed: ${result.stderr}`);
    return {
      models: parseDoubaoModels(JSON.parse(result.stdout)),
      modes: DOUBAO_MODES,
      defaultModeId: "ask_risky",
    };
  }

  async listFeatures() {
    return [];
  }
  async listCommands() {
    return [];
  }
  async listImportableSessions(options?: ListImportableSessionsOptions) {
    const cwd = options?.cwd ?? homedir();
    const limit = Math.max(1, Math.min(100, options?.limit ?? 50));
    const result = await this.invoke({
      args: ["-C", cwd, "--list", "--limit", String(limit), "--json"],
      cwd,
      timeoutMs: 60_000,
    });
    if (result.exitCode !== 0) throw new Error(`Doubao session listing failed: ${result.stderr}`);
    const sessions = parseDoubaoSessions(JSON.parse(result.stdout));
    const filtered = options?.cwd ? await filterWorkspaceSessions(sessions, options.cwd) : sessions;
    return filtered.sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime());
  }

  async importSession(input: ImportProviderSessionInput, context: ImportProviderSessionContext) {
    nativeId(input.providerHandleId);
    return importSessionFromPersistence({
      provider: this.provider,
      request: input,
      context,
      resumeSession: this.resumeSession.bind(this),
    });
  }

  async isAvailable(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (process.platform === "win32") return false;
    const launch = await resolveProviderLaunch({
      defaultBinary: "doubao",
      commandConfig: this.options.runtimeSettings?.command,
    });
    return (await checkProviderLaunchAvailable(launch)).available;
  }
  async getDiagnostic() {
    const launch = await resolveProviderLaunch({
      defaultBinary: "doubao",
      commandConfig: this.options.runtimeSettings?.command,
    });
    const available = await checkProviderLaunchAvailable(launch);
    return {
      diagnostic:
        `Doubao CLI: ${available.resolvedPath ?? launch.command}\n` +
        `Available: ${available.available && process.platform !== "win32"}\n` +
        "Requires an authenticated Doubao CLI installation on a POSIX daemon host.\n" +
        "Transport: stream-json; approvals/MCP/managed Project execution unsupported.",
    };
  }
  async shutdown() {
    await Promise.all([...this.sessions].map((session) => session.close()));
  }
}

function isStartupFailure(result: DoubaoProcessResult, receivedLine: boolean): boolean {
  return (
    result.exitCode !== 0 &&
    !receivedLine &&
    result.stdout === "" &&
    result.stderr.startsWith("service_unavailable:")
  );
}
