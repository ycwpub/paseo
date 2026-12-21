import { expect, test, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager, type AgentManagerEvent } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import type { McpServer, Skill } from "@getpaseo/protocol/messages";
import type {
  AgentClient,
  AgentLaunchContext,
  AgentPromptInput,
  AgentProvider,
  AgentPersistenceHandle,
  AgentRunResult,
  AgentSession,
  AgentSessionConfig,
  AgentSlashCommand,
  AgentStreamEvent,
} from "./agent-sdk-types.js";
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const TEST_CAPABILITIES = {
  supportsStreaming: false,
  supportsSessionPersistence: false,
  supportsSessionListing: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
} as const;
class TestAgentClient implements AgentClient {
  readonly provider: AgentProvider;
  readonly capabilities = TEST_CAPABILITIES;
  readonly rejectsPaseoMcpInjection?: true;
  readonly skipsCollectionEgressProxy?: true;
  readonly createdConfigs: AgentSessionConfig[] = [];
  readonly resumeOverrides: Array<Partial<AgentSessionConfig> | undefined> = [];
  constructor(
    provider: AgentProvider = "codex",
    options?: { rejectsPaseoMcpInjection?: true; skipsCollectionEgressProxy?: true },
  ) {
    this.provider = provider;
    this.rejectsPaseoMcpInjection = options?.rejectsPaseoMcpInjection;
    this.skipsCollectionEgressProxy = options?.skipsCollectionEgressProxy;
  }
  async isAvailable(): Promise<boolean> {
    return true;
  }
  async createSession(config: AgentSessionConfig): Promise<AgentSession> {
    this.createdConfigs.push(config);
    return new TestAgentSession(config);
  }
  async fetchCatalog() {
    return {
      models: [
        {
          provider: this.provider,
          id: "gpt-5.4",
          label: "GPT-5.4",
          isDefault: true,
        },
        {
          provider: this.provider,
          id: "gpt-5.4-mini",
          label: "GPT-5.4 Mini",
        },
        {
          provider: this.provider,
          id: "gpt-5.2-codex",
          label: "GPT-5.2 Codex",
        },
      ],
      modes: [],
    };
  }
  async resumeSession(
    _handle: AgentPersistenceHandle,
    config?: Partial<AgentSessionConfig>,
    _launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    this.resumeOverrides.push(config);
    return new TestAgentSession({
      provider: this.provider,
      cwd: config?.cwd ?? process.cwd(),
      daemonAppendSystemPrompt: config?.daemonAppendSystemPrompt,
    });
  }
}
class TestAgentSession implements AgentSession {
  readonly provider = "codex" as const;
  readonly capabilities = TEST_CAPABILITIES;
  readonly id = randomUUID();
  private runtimeModel: string | null = null;
  private subscribers = new Set<(event: AgentStreamEvent) => void>();
  private turnIdCounter = 0;
  private interrupted = false;
  constructor(private readonly config: AgentSessionConfig) {}
  async run(): Promise<AgentRunResult> {
    return {
      sessionId: this.id ?? this.config.provider,
      finalText: "",
      timeline: [],
    };
  }
  async startTurn(): Promise<{
    turnId: string;
  }> {
    this.interrupted = false;
    const turnId = `turn-${++this.turnIdCounter}`;
    // Use setTimeout so events arrive after the caller sets up the foreground waiter
    setTimeout(() => {
      this.pushEvent({ type: "turn_started", provider: this.provider, turnId });
      this.pushEvent({ type: "turn_completed", provider: this.provider, turnId });
      this.runtimeModel = "gpt-5.2-codex";
    }, 0);
    return { turnId };
  }
  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }
  pushEvent(event: AgentStreamEvent): void {
    for (const cb of this.subscribers) {
      try {
        cb(event);
      } catch {}
    }
  }
  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}
  async getRuntimeInfo() {
    return {
      provider: this.provider,
      sessionId: this.id,
      model: this.runtimeModel ?? this.config.model ?? null,
      modeId: this.config.modeId ?? null,
    };
  }
  async getAvailableModes() {
    return [];
  }
  async getCurrentMode() {
    return null;
  }
  async setMode(): Promise<void> {}
  getPendingPermissions() {
    return [];
  }
  async respondToPermission(): Promise<void> {}
  describePersistence() {
    return {
      provider: this.provider,
      sessionId: this.id,
    };
  }
  async interrupt(): Promise<void> {
    this.interrupted = true;
  }
  async close(): Promise<void> {}
}
class McpCapableTestAgentSession extends TestAgentSession {
  override readonly capabilities = {
    ...TEST_CAPABILITIES,
    supportsMcpServers: true,
  };
}
class McpCapableTestAgentClient extends TestAgentClient {
  override readonly capabilities = {
    ...TEST_CAPABILITIES,
    supportsMcpServers: true,
  };
  override async createSession(config: AgentSessionConfig): Promise<AgentSession> {
    this.createdConfigs.push(config);
    return new McpCapableTestAgentSession(config);
  }
  override async resumeSession(
    _handle: AgentPersistenceHandle,
    config?: Partial<AgentSessionConfig>,
  ): Promise<AgentSession> {
    this.resumeOverrides.push(config);
    return new McpCapableTestAgentSession({
      ...config,
      provider: this.provider,
      cwd: config?.cwd ?? process.cwd(),
    });
  }
}
class CommandAwareTestAgentSession extends TestAgentSession {
  readonly prompts: AgentPromptInput[] = [];
  constructor(
    config: AgentSessionConfig,
    private readonly commands: AgentSlashCommand[] = [],
  ) {
    super(config);
  }
  override async startTurn(prompt: AgentPromptInput): Promise<{
    turnId: string;
  }> {
    this.prompts.push(prompt);
    return super.startTurn(prompt);
  }
  async listCommands(): Promise<AgentSlashCommand[]> {
    return this.commands;
  }
}
class CommandAwareTestAgentClient extends TestAgentClient {
  readonly sessions: CommandAwareTestAgentSession[] = [];
  constructor(
    provider: AgentProvider = "codex",
    private readonly commands: AgentSlashCommand[] = [],
  ) {
    super(provider);
  }
  override async createSession(config: AgentSessionConfig): Promise<AgentSession> {
    this.createdConfigs.push(config);
    const session = new CommandAwareTestAgentSession(config, this.commands);
    this.sessions.push(session);
    return session;
  }
}
const logger = createTestLogger();

test("draft provider controls retain select choices in the feature projection", async () => {
  class ControlClient extends TestAgentClient {
    async listControls() {
      return {
        controls: [
          {
            type: "select" as const,
            key: "service_tier",
            label: "Speed",
            choices: [
              { value: "default", label: "Normal" },
              { value: "fast", label: "Fast" },
            ],
          },
        ],
        options: { service_tier: "fast" },
      };
    }
  }
  const manager = new AgentManager({ clients: { codex: new ControlClient() }, logger });
  await expect(
    manager.listDraftFeatures({ provider: "codex", cwd: process.cwd() }),
  ).resolves.toEqual([
    expect.objectContaining({
      type: "select",
      id: "service_tier",
      value: "fast",
      options: [
        { id: "default", label: "Normal" },
        { id: "fast", label: "Fast" },
      ],
    }),
  ]);
});

test("external proxy activation closes old provider sessions and denies unverified provider launches", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-egress-policy-"));
  const client = new TestAgentClient();
  const manager = new AgentManager({ clients: { codex: client }, logger });
  const original = await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {});
  const close = vi.spyOn(original.session!, "close");
  try {
    await manager.setDelegatedEgressRestricted(true);
    expect(manager.getAgent(original.id)?.session ?? null).toBeNull();
    expect(close).toHaveBeenCalledOnce();
    const config: AgentSessionConfig = { provider: "codex", cwd: workdir };
    const catalog = vi.spyOn(client, "fetchCatalog");
    await expect(manager.createAgent(config, undefined, {})).rejects.toThrow(
      /delegated network tools/i,
    );
    expect(catalog).not.toHaveBeenCalled();
    expect(client.createdConfigs).toHaveLength(1);

    await manager.setDelegatedEgressRestricted(false);
    await manager.createAgent(config, undefined, {});
    expect(client.createdConfigs).toHaveLength(2);
  } finally {
    for (const agent of manager.listAgents()) {
      if (agent.session) await manager.closeAgent(agent.id);
    }
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("collection egress proxy opt-out strips proxy env and stays fail-closed in managed mode", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-collection-proxy-opt-out-"));
  const contexts: AgentLaunchContext[] = [];
  class CaptureClient extends TestAgentClient {
    override async createSession(
      config: AgentSessionConfig,
      context?: AgentLaunchContext,
    ): Promise<AgentSession> {
      if (context) contexts.push(context);
      return new TestAgentSession(config);
    }
  }
  const proxyEnv = {
    HTTP_PROXY: "http://paseo:token@127.0.0.1:12541",
    HTTPS_PROXY: "http://paseo:token@127.0.0.1:12541",
    ALL_PROXY: "http://paseo:token@127.0.0.1:12541",
    http_proxy: "http://paseo:token@127.0.0.1:12541",
    https_proxy: "http://paseo:token@127.0.0.1:12541",
    all_proxy: "http://paseo:token@127.0.0.1:12541",
    NO_PROXY: "localhost,127.0.0.1,::1",
    no_proxy: "localhost,127.0.0.1,::1",
    NODE_USE_ENV_PROXY: "1",
    NODE_EXTRA_CA_CERTS: "/tmp/paseo-ca.pem",
  };
  const client = new CaptureClient("doubao", { skipsCollectionEgressProxy: true });
  const manager = new AgentManager({
    clients: { doubao: client },
    logger,
    projectToolAuditLaunchContextFactory: async () => {
      const env: Record<string, string> = {
        ...proxyEnv,
        PASEO_WORKSPACE_ID: "workspace-a",
      };
      return {
        env,
        prepareModel: async () => {
          env.HTTP_PROXY = proxyEnv.HTTP_PROXY;
          env.PASEO_ARK_AGENT_MODEL = "prepared";
        },
      };
    },
  });
  try {
    await manager.createAgent({ provider: "doubao", cwd: workdir }, undefined, {
      workspaceId: "workspace-a",
      launchEnvOverlay: { ...proxyEnv, CALLER_ENV: "caller" },
    });
    expect(contexts[0]?.env).toMatchObject({
      CALLER_ENV: "caller",
      PASEO_WORKSPACE_ID: "workspace-a",
    });
    for (const key of Object.keys(proxyEnv)) {
      expect(contexts[0]?.env).not.toHaveProperty(key);
    }
    await contexts[0]?.prepareModel?.("m");
    expect(contexts[0]?.env).toMatchObject({ PASEO_ARK_AGENT_MODEL: "prepared" });
    expect(contexts[0]?.env).not.toHaveProperty("HTTP_PROXY");

    await manager.setDelegatedEgressRestricted(true);
    await expect(
      manager.createAgent({ provider: "doubao", cwd: workdir }, undefined, {
        workspaceId: "workspace-a",
      }),
    ).rejects.toThrow(/delegated network tools/i);
  } finally {
    for (const agent of manager.listAgents()) {
      if (agent.session) await manager.closeAgent(agent.id);
    }
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("providers without the collection proxy opt-out keep the injected proxy env", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-collection-proxy-default-"));
  const contexts: AgentLaunchContext[] = [];
  class CaptureClient extends TestAgentClient {
    override async createSession(
      config: AgentSessionConfig,
      context?: AgentLaunchContext,
    ): Promise<AgentSession> {
      if (context) contexts.push(context);
      return new TestAgentSession(config);
    }
  }
  const proxyEnv = { HTTPS_PROXY: "http://paseo:token@127.0.0.1:12541" };
  const manager = new AgentManager({
    clients: { codex: new CaptureClient() },
    logger,
    projectToolAuditLaunchContextFactory: async () => ({ env: proxyEnv }),
  });
  try {
    await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {
      launchEnvOverlay: proxyEnv,
    });
    expect(contexts[0]?.env?.HTTPS_PROXY).toBe(proxyEnv.HTTPS_PROXY);
  } finally {
    for (const agent of manager.listAgents()) {
      if (agent.session) await manager.closeAgent(agent.id);
    }
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("external proxy activation reports an in-flight provider it could not revoke", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-egress-racing-launch-"));
  const config: AgentSessionConfig = { provider: "codex", cwd: workdir };
  const client = new TestAgentClient();
  const entered = Promise.withResolvers<void>();
  const launching = Promise.withResolvers<AgentSession>();
  vi.spyOn(client, "createSession").mockImplementation(() => {
    entered.resolve();
    return launching.promise;
  });
  const manager = new AgentManager({ clients: { codex: client }, logger });
  const session = new TestAgentSession(config);
  vi.spyOn(session, "close").mockRejectedValueOnce(new Error("process still running"));
  try {
    const created = manager.createAgent(config, undefined, {});
    const creationFailed = expect(created).rejects.toThrow();
    await entered.promise;
    const activating = manager.setDelegatedEgressRestricted(true);
    const activationFailed = expect(activating).rejects.toThrow(/could not revoke old Agent/i);
    launching.resolve(session);
    await Promise.all([creationFailed, activationFailed]);
    expect(session.close).toHaveBeenCalledOnce();
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("a subsequent Host policy change cannot clear an unconfirmed Agent exit", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-egress-failed-exit-"));
  const config: AgentSessionConfig = { provider: "codex", cwd: workdir };
  const client = new TestAgentClient();
  const session = new TestAgentSession(config);
  const closing = Promise.withResolvers<void>();
  vi.spyOn(client, "createSession").mockResolvedValue(session);
  vi.spyOn(session, "close").mockReturnValue(closing.promise);
  const manager = new AgentManager({ clients: { codex: client }, logger: createTestLogger() });
  try {
    const agent = await manager.createAgent(config, undefined, {});
    const activation = expect(manager.setDelegatedEgressRestricted(true)).rejects.toThrow(agent.id);
    const disable = expect(manager.setDelegatedEgressRestricted(false)).rejects.toThrow(agent.id);
    closing.reject(new Error("provider still running"));
    await Promise.all([activation, disable]);

    await expect(manager.setDelegatedEgressRestricted(true)).rejects.toThrow(agent.id);
    await expect(manager.createAgent(config, undefined, {})).rejects.toThrow(/being revoked/i);
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("createAgent appends per-Agent runtime system prompt without persisting it", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-test-"));
  const storagePath = join(workdir, "agents");
  const storage = new AgentStorage(storagePath, logger);
  const client = new TestAgentClient();
  const agentId = "00000000-0000-4000-8000-000000000105";
  const manager = new AgentManager({
    clients: {
      codex: client,
    },
    registry: storage,
    logger,
    appendSystemPrompt: "Daemon instructions.",
    idFactory: () => agentId,
  });
  manager.setAgentAppendSystemPromptComposer(
    (resolvedAgentId) => `Memory index: /tmp/${resolvedAgentId}.md`,
  );
  const snapshot = await manager.createAgent(
    {
      provider: "codex",
      cwd: workdir,
      systemPrompt: "Agent instructions.",
    },
    undefined,
    { workspaceId: undefined },
  );
  const record = await storage.get(snapshot.id);
  expect(client.createdConfigs[0]?.daemonAppendSystemPrompt).toBe(
    `Daemon instructions.\n\nMemory index: /tmp/${agentId}.md`,
  );
  expect(snapshot.config).not.toHaveProperty("daemonAppendSystemPrompt");
  expect(record?.config).not.toHaveProperty("daemonAppendSystemPrompt");
});
test("createAgent composes current global knowledge with daemon and per-Agent prompts", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-test-"));
  const storagePath = join(workdir, "agents");
  const storage = new AgentStorage(storagePath, logger);
  const client = new TestAgentClient();
  const agentId = "00000000-0000-4000-8000-000000000106";
  const nextAgentId = "00000000-0000-4000-8000-000000000107";
  const agentIds = [agentId, nextAgentId];
  let hostKnowledgePrompt = "Global standards v1.";
  const manager = new AgentManager({
    clients: {
      codex: client,
    },
    registry: storage,
    logger,
    appendSystemPrompt: "Daemon instructions.",
    daemonKnowledgePromptComposer: () => hostKnowledgePrompt,
    idFactory: () => agentIds.shift() ?? nextAgentId,
  });
  manager.setAgentAppendSystemPromptComposer(() => "Memory index: /tmp/memory.md");
  const first = await manager.createAgent(
    {
      provider: "codex",
      cwd: workdir,
      systemPrompt: "Agent instructions.",
    },
    undefined,
    { workspaceId: undefined },
  );
  hostKnowledgePrompt = "Global standards v2.";
  await manager.createAgent(
    {
      provider: "codex",
      cwd: workdir,
      systemPrompt: "Another Agent.",
    },
    undefined,
    { workspaceId: undefined },
  );
  const record = await storage.get(first.id);
  expect(client.createdConfigs[0]?.daemonAppendSystemPrompt).toBe(
    "Daemon instructions.\n\nGlobal standards v1.\n\nMemory index: /tmp/memory.md",
  );
  expect(client.createdConfigs[1]?.daemonAppendSystemPrompt).toContain("Global standards v2.");
  expect(first.config).not.toHaveProperty("daemonAppendSystemPrompt");
  expect(record?.config).not.toHaveProperty("daemonAppendSystemPrompt");
});
test("resumeAgentFromPersistence waits for global cloud knowledge before launching", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-test-"));
  const storagePath = join(workdir, "agents");
  const storage = new AgentStorage(storagePath, logger);
  const client = new TestAgentClient();
  const manager = new AgentManager({
    clients: {
      codex: client,
    },
    registry: storage,
    logger,
    daemonKnowledgePromptComposer: async () => {
      await Promise.resolve();
      return "Downloaded global standard.";
    },
    idFactory: () => "00000000-0000-4000-8000-000000000108",
  });
  const handle: AgentPersistenceHandle = {
    provider: "codex",
    sessionId: "session-cloud-knowledge",
    metadata: {
      cwd: workdir,
    },
  };
  await manager.resumeAgentFromPersistence(handle);
  expect(client.resumeOverrides[0]?.daemonAppendSystemPrompt).toBe("Downloaded global standard.");
});
test("resumeAgentFromPersistence supplies runtime env to the provider without persisting credentials", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-resume-env-"));
  const storagePath = join(workdir, "agents");
  const storage = new AgentStorage(storagePath, logger);
  const client = new TestAgentClient();
  const resume = vi.spyOn(client, "resumeSession");
  const agentId = "00000000-0000-4000-8000-000000000109";
  const manager = new AgentManager({ clients: { codex: client }, registry: storage, logger });
  const env = {
    FEISHU_BOT_APP_ID: "resume-app",
    FEISHU_BOT_APP_SECRET: "resume-runtime-only-secret",
    BYTEDCLI_CONFIG_DIR: join(workdir, "project-auth"),
  };
  const handle: AgentPersistenceHandle = {
    provider: "codex",
    sessionId: "original-session",
    metadata: { cwd: workdir },
  };
  try {
    const agent = await manager.resumeAgentFromPersistence(
      handle,
      { cwd: workdir, systemPrompt: "Original Project instructions." },
      agentId,
      { env, workspaceId: "original-workspace", labels: { task: "original-task" } },
      { purpose: "history" },
    );
    expect(resume).toHaveBeenCalledExactlyOnceWith(
      handle,
      expect.objectContaining({ cwd: workdir }),
      expect.objectContaining({ env: expect.objectContaining(env) }),
      { purpose: "history" },
    );
    expect(agent).toMatchObject({ id: agentId, workspaceId: "original-workspace" });
    expect(agent.config).not.toHaveProperty("env");
    expect(env).not.toHaveProperty("PASEO_AGENT_ID");
    await manager.flush();
    await storage.flush();
    const record = await new AgentStorage(storagePath, logger).get(agentId);
    expect(record).toMatchObject({
      id: agentId,
      persistence: handle,
      workspaceId: "original-workspace",
      labels: { task: "original-task" },
    });
    expect(record).not.toHaveProperty("env");
    expect(record?.config).not.toHaveProperty("env");
    const files = readdirSync(storagePath, { recursive: true, withFileTypes: true }).filter(
      (entry) => entry.isFile() && entry.name.endsWith(".json"),
    );
    expect(files).toHaveLength(1);
    const persisted = readFileSync(join(files[0]!.parentPath, files[0]!.name), "utf8");
    expect(persisted).not.toContain(env.FEISHU_BOT_APP_SECRET);
    expect(persisted).not.toContain("FEISHU_BOT_APP_SECRET");
  } finally {
    await manager.closeAgent(agentId).catch(() => undefined);
    await manager.flush();
    await storage.flush();
    rmSync(workdir, { recursive: true, force: true });
  }
});
test("each completed turn emits attention even when the previous turn is still unread", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-multi-turn-attention-"));
  const storagePath = join(workdir, "agents");
  const storage = new AgentStorage(storagePath, logger);
  const attentionReasons: Array<"finished" | "error" | "permission"> = [];
  const manager = new AgentManager({
    clients: {
      codex: new TestAgentClient(),
    },
    registry: storage,
    logger,
    idFactory: () => "00000000-0000-4000-8000-000000000136",
    onAgentAttention: ({ reason }) => {
      attentionReasons.push(reason);
    },
  });
  const snapshot = await manager.createAgent(
    {
      provider: "codex",
      cwd: workdir,
      title: "Multi-turn attention test",
    },
    undefined,
    { workspaceId: undefined },
  );
  await manager.runAgent(snapshot.id, "first turn");
  await manager.runAgent(snapshot.id, "second turn");
  await manager.flush();
  expect(attentionReasons).toEqual(["finished", "finished"]);
  expect(manager.getAgent(snapshot.id)?.attention).toMatchObject({
    requiresAttention: true,
    attentionReason: "finished",
  });
});
test("publishes compaction progress while startTurn is still pending", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-pending-compaction-"));
  const storage = new AgentStorage(join(workdir, "agents"), logger);
  const compactionStarted = deferred<void>();
  const finishCompaction = deferred<void>();
  class PendingCompactionSession extends TestAgentSession {
    override async startTurn(): Promise<{
      turnId: string;
    }> {
      const turnId = "turn-after-compaction";
      this.pushEvent({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: { type: "compaction", status: "loading", trigger: "auto" },
      });
      compactionStarted.resolve();
      await finishCompaction.promise;
      this.pushEvent({
        type: "timeline",
        provider: this.provider,
        turnId,
        item: { type: "compaction", status: "completed", trigger: "auto" },
      });
      setTimeout(() => {
        this.pushEvent({ type: "turn_started", provider: this.provider, turnId });
        this.pushEvent({ type: "turn_completed", provider: this.provider, turnId });
      }, 0);
      return { turnId };
    }
  }
  class PendingCompactionClient extends TestAgentClient {
    readonly session = new PendingCompactionSession({ provider: "codex", cwd: workdir });
    override async createSession(): Promise<AgentSession> {
      return this.session;
    }
  }
  const manager = new AgentManager({
    clients: { codex: new PendingCompactionClient() },
    registry: storage,
    logger,
    idFactory: () => "00000000-0000-4000-8000-000000000132",
  });
  const agent = await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  const events: AgentManagerEvent[] = [];
  manager.subscribe((event) => events.push(event), { agentId: agent.id, replayState: false });
  const run = manager.runAgent(agent.id, "continue after compaction");
  await compactionStarted.promise;
  await vi.waitFor(() => {
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "agent_stream",
        event: expect.objectContaining({
          type: "timeline",
          item: { type: "compaction", status: "loading", trigger: "auto" },
        }),
      }),
    );
  });
  finishCompaction.resolve();
  await expect(run).resolves.toEqual(
    expect.objectContaining({
      sessionId: expect.any(String),
      canceled: false,
    }),
  );
  expect(
    events.filter(
      (event) =>
        event.type === "agent_stream" &&
        event.event.type === "timeline" &&
        event.event.item.type === "compaction",
    ),
  ).toEqual([
    expect.objectContaining({
      event: expect.objectContaining({
        item: { type: "compaction", status: "loading", trigger: "auto" },
      }),
    }),
    expect.objectContaining({
      event: expect.objectContaining({
        item: { type: "compaction", status: "completed", trigger: "auto" },
      }),
    }),
  ]);
});
test("injects enabled daemon MCP servers into launch config without persisting them", async () => {
  const client = new McpCapableTestAgentClient("codex");
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-shared-mcp-"));
  const timestamp = Date.now();
  const sharedServers: McpServer[] = [
    {
      id: "shared-db",
      name: "db",
      enabled: true,
      transport: { type: "http", url: "http://127.0.0.1:8123/mcp" },
      tools: [],
      createdAt: timestamp,
      updatedAt: timestamp,
      originalJson: "{}",
    },
    {
      id: "disabled-files",
      name: "files",
      enabled: false,
      transport: { type: "stdio", command: "files-mcp" },
      tools: [],
      createdAt: timestamp,
      updatedAt: timestamp,
      originalJson: "{}",
    },
    {
      id: "reserved-paseo",
      name: "paseo",
      enabled: true,
      transport: { type: "http", url: "http://example.com/not-daemon" },
      tools: [],
      createdAt: timestamp,
      updatedAt: timestamp,
      originalJson: "{}",
    },
  ];
  const manager = new AgentManager({
    clients: { codex: client },
    mcpBaseUrl: "http://127.0.0.1:6767/mcp/agents",
    mcpAuthToken: "cap-token",
    mcpStore: { list: async () => sharedServers },
    logger,
  });
  const snapshot = await manager.createAgent(
    {
      provider: "codex",
      cwd: workdir,
      mcpServers: {
        files: { type: "stdio", command: "explicit-files" },
      },
    },
    undefined,
    { workspaceId: undefined },
  );
  expect(client.createdConfigs[0]?.mcpServers).toEqual({
    paseo: {
      type: "http",
      url: `http://127.0.0.1:6767/mcp/agents?callerAgentId=${snapshot.id}`,
      headers: { Authorization: "Bearer cap-token" },
    },
    files: { type: "stdio", command: "explicit-files" },
    db: { type: "http", url: "http://127.0.0.1:8123/mcp" },
  });
  expect(snapshot.config.mcpServers).toEqual({
    files: { type: "stdio", command: "explicit-files" },
  });
});
test("skips automatic MCP injection for an incapable provider while preserving explicit config", async () => {
  const client = new TestAgentClient("doubao", { rejectsPaseoMcpInjection: true });
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-no-mcp-"));
  const manager = new AgentManager({
    clients: { doubao: client },
    mcpBaseUrl: "http://127.0.0.1:6767/mcp/agents",
    logger,
  });
  await manager.createAgent({ provider: "doubao", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  expect(client.createdConfigs[0]?.mcpServers).toBeUndefined();
  const explicit = { test: { type: "http" as const, url: "http://localhost/mcp" } };
  await expect(
    manager.createAgent({ provider: "doubao", cwd: workdir, mcpServers: explicit }, undefined, {
      workspaceId: undefined,
    }),
  ).rejects.toThrow(/does not support MCP/);
  expect(client.createdConfigs[1]?.mcpServers).toEqual(explicit);
});
test("serializes concurrent MCP selections while asynchronous defaults are loading", async () => {
  const client = new McpCapableTestAgentClient("codex");
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-selection-"));
  const timestamp = Date.now();
  const sharedServers: McpServer[] = ["db", "files"].map((name) => ({
    id: name,
    name,
    enabled: true,
    transport: { type: "http", url: `http://127.0.0.1/${name}` },
    createdAt: timestamp,
    updatedAt: timestamp,
    originalJson: "{}",
  }));
  const defaultsStarted = deferred<void>();
  const defaultsReady = deferred<McpServer[]>();
  const list = vi.fn(async () => sharedServers);
  const manager = new AgentManager({ clients: { codex: client }, mcpStore: { list }, logger });
  try {
    const snapshot = await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {
      workspaceId: undefined,
    });
    list.mockImplementationOnce(async () => {
      defaultsStarted.resolve();
      return defaultsReady.promise;
    });
    const first = manager.applySessionResourceSelection(snapshot.id, {
      selectedMcpServerIds: ["db"],
    });
    await defaultsStarted.promise;
    const second = manager.applySessionResourceSelection(snapshot.id, {
      selectedMcpServerIds: ["files"],
    });
    expect(client.resumeOverrides).toHaveLength(0);
    defaultsReady.resolve(sharedServers);
    await Promise.all([first, second]);
    expect(client.resumeOverrides.map((config) => Object.keys(config?.mcpServers ?? {}))).toEqual([
      ["db"],
      ["files"],
    ]);
  } finally {
    for (const agent of manager.listAgents()) {
      if (agent.session) await manager.closeAgent(agent.id);
    }
    rmSync(workdir, { recursive: true, force: true });
  }
});
test("protects asynchronous MCP selection from idle collection and concurrent close", async () => {
  const client = new McpCapableTestAgentClient("codex");
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-selection-lifecycle-"));
  const storage = new AgentStorage(join(workdir, "agents"), logger);
  const timestamp = Date.now();
  const sharedServers: McpServer[] = ["db", "files"].map((name) => ({
    id: name,
    name,
    enabled: true,
    transport: { type: "http", url: `http://127.0.0.1/${name}` },
    createdAt: timestamp,
    updatedAt: timestamp,
    originalJson: "{}",
  }));
  const defaultsStarted = deferred<void>();
  const defaultsReady = deferred<McpServer[]>();
  const list = vi.fn(async () => sharedServers);
  const manager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    mcpStore: { list },
    logger,
  });
  let selection: Promise<void> | undefined;
  let close: Promise<void> | undefined;
  try {
    const snapshot = await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {
      workspaceId: undefined,
    });
    list.mockImplementationOnce(async () => {
      defaultsStarted.resolve();
      return defaultsReady.promise;
    });
    selection = manager.applySessionResourceSelection(snapshot.id, {
      selectedMcpServerIds: ["db"],
    });
    await defaultsStarted.promise;
    const candidate = manager
      .getRuntimeCleanupCandidates()
      .find((item) => item.agentId === snapshot.id);
    expect(candidate?.isEligible()).toBe(false);
    close = manager.closeAgent(snapshot.id);
    defaultsReady.resolve(sharedServers);
    await expect(selection).resolves.toBeUndefined();
    await close;
    expect(client.resumeOverrides.map((config) => Object.keys(config?.mcpServers ?? {}))).toEqual([
      ["db"],
    ]);
    expect(manager.getAgent(snapshot.id)).toBeNull();
  } finally {
    defaultsReady.resolve(sharedServers);
    await Promise.allSettled([selection, close]);
    for (const agent of manager.listAgents()) {
      if (agent.session) await manager.closeAgent(agent.id);
    }
    await storage.flush();
    rmSync(workdir, { recursive: true, force: true });
  }
});
test("lists and expands daemon-managed skills for providers without native collisions", async () => {
  const client = new CommandAwareTestAgentClient("codex");
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-shared-skills-"));
  const timestamp = Date.now();
  const sharedSkills: Skill[] = [
    {
      id: "skill-review",
      name: "review",
      description: "Review a code change",
      source: "user",
      enabled: true,
      content: "---\nname: review\n---\nCheck correctness and tests.",
      tags: ["code"],
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ];
  const manager = new AgentManager({
    clients: { codex: client },
    skillStore: { list: async () => sharedSkills },
    logger,
  });
  const snapshot = await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  await expect(manager.listCommandsForAgent(snapshot.id)).resolves.toContainEqual({
    name: "review",
    description: "Review a code change",
    argumentHint: "",
    kind: "skill",
  });
  await manager.runAgent(snapshot.id, "/review check auth flow");
  expect(client.sessions[0]?.prompts[0]).toEqual(
    expect.stringContaining("Use the following Paseo-managed skill: review."),
  );
  expect(client.sessions[0]?.prompts[0]).toEqual(
    expect.stringContaining("Check correctness and tests."),
  );
  expect(client.sessions[0]?.prompts[0]).toEqual(expect.stringContaining("check auth flow"));
});
test("does not expand daemon-managed skill when provider owns the same slash command", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-shared-skill-collision-"));
  const client = new CommandAwareTestAgentClient("codex", [
    {
      name: "review",
      description: "Native provider review command",
      argumentHint: "",
      kind: "command",
    },
  ]);
  const timestamp = Date.now();
  const manager = new AgentManager({
    clients: { codex: client },
    skillStore: {
      list: async () => [
        {
          id: "skill-review",
          name: "review",
          description: "Shared review skill",
          source: "user",
          enabled: true,
          content: "Shared skill content",
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
    },
    logger,
  });
  const snapshot = await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });
  await expect(manager.listCommandsForAgent(snapshot.id)).resolves.toContainEqual({
    name: "review",
    description: "Native provider review command",
    argumentHint: "",
    kind: "command",
  });
  await manager.runAgent(snapshot.id, "/review keep native behavior");
  expect(client.sessions[0]?.prompts[0]).toBe("/review keep native behavior");
});
test("replaceAgentRun recreates a provider session that stays foreground-locked after cancel", async () => {
  const workdir = mkdtempSync(join(tmpdir(), "agent-manager-stale-provider-lock-"));
  const storage = new AgentStorage(join(workdir, "agents"), logger);

  class ForegroundLockedSession extends TestAgentSession {
    private active = false;

    override async startTurn(): Promise<{ turnId: string }> {
      if (this.active) {
        throw new Error("A foreground turn is already active");
      }
      this.active = true;
      const turnId = "locked-turn";
      setTimeout(() => {
        this.pushEvent({ type: "turn_started", provider: this.provider, turnId });
      }, 0);
      return { turnId };
    }

    override async interrupt(): Promise<void> {
      // TRAE can acknowledge cancel while its prompt request remains unsettled.
    }
  }

  class RecoveringClient extends TestAgentClient {
    readonly lockedSession = new ForegroundLockedSession({
      provider: "codex",
      cwd: workdir,
    });
    resumeSessionCalls = 0;

    override async createSession(): Promise<AgentSession> {
      return this.lockedSession;
    }

    override async resumeSession(
      _handle: AgentPersistenceHandle,
      config?: Partial<AgentSessionConfig>,
    ): Promise<AgentSession> {
      this.resumeSessionCalls += 1;
      return new TestAgentSession({
        provider: "codex",
        cwd: config?.cwd ?? workdir,
      });
    }
  }

  const agentId = "00000000-0000-4000-8000-000000000501";
  const client = new RecoveringClient();
  const manager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger,
    idFactory: () => agentId,
  });

  try {
    const snapshot = await manager.createAgent({ provider: "codex", cwd: workdir }, undefined, {
      workspaceId: undefined,
    });
    const firstRun = manager.streamAgent(snapshot.id, "hanging prompt");
    const firstRunDrain = (async () => {
      for await (const _event of firstRun) {
        // Drain until cancellation settles the manager-owned run.
      }
    })();
    await manager.waitForAgentRunStart(snapshot.id);

    const replacement = await manager.replaceAgentRun(snapshot.id, "replacement prompt");
    const replacementEvents: AgentStreamEvent[] = [];
    for await (const event of replacement) {
      replacementEvents.push(event);
    }
    await firstRunDrain;

    expect(client.resumeSessionCalls).toBe(1);
    expect(replacementEvents.some((event) => event.type === "turn_completed")).toBe(true);
    expect(manager.getAgent(snapshot.id)).toMatchObject({
      lifecycle: "idle",
      activeForegroundTurnId: null,
    });
  } finally {
    await manager.closeAgent(agentId).catch(() => undefined);
    await storage.flush().catch(() => undefined);
    rmSync(workdir, { recursive: true, force: true });
  }
}, 10_000);
