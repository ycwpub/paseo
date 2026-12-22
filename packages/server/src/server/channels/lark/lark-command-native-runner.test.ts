import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import { AgentManager } from "../../agent/agent-manager.js";
import { createAgentInvocationAccounting } from "../../usage/agent-invocation-accounting.js";
import { InvocationLedger } from "../../usage/invocation-ledger.js";
import { AgentStorage } from "../../agent/agent-storage.js";
import { AgentNotFoundError, ensureUnarchivedAgentLoaded } from "../../agent/agent-loading.js";
import { ClaudeAgentClient } from "../../agent/providers/claude/agent.js";
import { getClaudeModels } from "../../agent/providers/claude/models.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import {
  createTestAgentClient,
  type TestAgentClientOptions,
} from "../../test-utils/fake-agent-client.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import {
  larkCommandNativeRunner,
  type LarkCommandNativeHost,
} from "./lark-command-native-runner.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { resolveModelScenarioTarget } from "@getpaseo/protocol/model-scenarios";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture(options: TestAgentClientOptions = {}, scopes = false) {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-command-native-"));
  const logger = pino({ level: "silent" });
  const storage = new AgentStorage(path.join(home, "agents"), logger);
  await storage.initialize();
  const accounting = scopes
    ? createAgentInvocationAccounting(home, logger, async () => ({
        projectId: "project",
        projectName: "业务项目",
      }))
    : undefined;
  const manager = new AgentManager({
    clients: { claude: createTestAgentClient("claude", options) },
    registry: storage,
    logger,
    invocationAccounting: accounting?.accounting,
  });
  accounting?.attach(manager);
  const bots = await LarkChannelStore.open({ paseoHome: home, logger });
  const configuredBot = await bots.configure({ appId: "test-app", appSecret: "test-secret" });
  const commandBot = { ...(await bots.setEnabled(configuredBot.id, true)), id: "bot" };
  const agentIds: string[] = [];
  cleanups.push(async () => {
    await Promise.all(agentIds.map((id) => manager.closeAgent(id)));
    await manager.flush();
    await accounting?.stop();
    await rm(home, { recursive: true, force: true });
  });
  const createAgent = vi.fn(async (...[input]: Parameters<BoundCreateAgentCommand>) => {
    const snapshot = await manager.createAgent(
      { provider: input.provider, cwd: input.cwd, ...input.config },
      undefined,
      { workspaceId: input.workspaceId ?? "workspace" },
    );
    agentIds.push(snapshot.id);
    return { snapshot, initialPromptError: null };
  }) as unknown as BoundCreateAgentCommand;
  const host: LarkCommandNativeHost = {
    paseoHome: home,
    getBot: (id) => (id === commandBot.id ? commandBot : null),
    manager,
    createAgent,
    getProject: vi.fn(async () => ({ rootPath: home, archivedAt: null })) as never,
    getWorkspace: vi.fn(async (workspaceId) => ({
      workspaceId,
      projectId: "project",
      cwd: home,
      archivedAt: null,
    })) as never,
    validateAgentConfiguration: vi.fn(async () => []),
    getStoredAgent: (agentId) => storage.get(agentId),
    ensureLoaded: vi.fn(async () => {}),
    resolve: (config, prompt, labels) =>
      config.target.kind === "workspace"
        ? {
            ...config.target,
            provider: config.target.provider!,
            model: config.target.model ?? null,
            modeId: config.target.modeId ?? null,
            thinkingOptionId: config.target.thinkingOptionId ?? null,
            projectId: config.target.projectId ?? null,
            initialPrompt: prompt,
            labels,
          }
        : null,
    attachments: vi.fn(async (input) => ({
      event: input.event,
      attachments: [{ type: "file", path: path.join(home, "alert.txt") }],
      images: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }],
      statuses: [],
      uploadedImages: [],
    })),
  };
  const runner = larkCommandNativeRunner(host);
  const reply = vi.fn(async () => "reply");
  const runtime = new LarkCommandRuntime({
    store: new LarkCommandStore(home),
    validate: runner.validate,
    changed: () => {},
    run: runner.run,
    cancel: (id) => manager.cancelAgentRun(id),
    reply,
  });
  cleanups.push(() => runtime.stop());
  await runtime.initialize();
  const config = await runtime.create({
    name: "Task",
    description: "Read alert",
    command: "c1",
    enabled: true,
    botId: "bot",
    prompt: "Read only",
    target: {
      kind: "workspace",
      cwd: home,
      projectId: "project",
      workspaceId: null,
      provider: "claude",
      model: "sonnet",
      modeId: "bypassPermissions",
      thinkingOptionId: "high",
    },
  });
  const event: NormalizedLarkMessageEvent = {
    eventId: "evt",
    messageId: "message",
    chatId: "chat",
    chatType: "group",
    rootMessageId: "root",
    threadId: "thread",
    openId: "human",
    unionId: null,
    text: "inspect alert",
    createTime: Date.now(),
  };
  return {
    home,
    manager,
    storage,
    logger,
    host,
    runner,
    runtime,
    config,
    event,
    reply,
    createAgent,
    agentIds,
  };
}

test("renders fresh prompt variables on each reused turn and updated configuration", async () => {
  const onStartTurn = vi.fn();
  const h = await fixture({ onStartTurn });
  const first = await h.runtime.update(h.config.id, {
    prompt: "提取={{value}}",
    promptVariables: [{ name: "value", type: "regex", pattern: "inspect (.*)" }],
  });
  await h.runtime.execute(first, h.event);
  await h.runtime.execute(first!, {
    ...h.event,
    eventId: "second",
    messageId: "second",
    text: "inspect order",
  });
  expect(h.createAgent).toHaveBeenCalledOnce();
  expect(onStartTurn.mock.calls[0]![0]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "text", text: expect.stringContaining("提取=alert") }),
    ]),
  );
  expect(onStartTurn.mock.calls[1]![0]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "text", text: expect.stringContaining("提取=order") }),
    ]),
  );
  const updated = await h.runtime.update(first!.id, { prompt: "更新={{value}}" });
  await h.runtime.execute(updated!, {
    ...h.event,
    eventId: "third",
    messageId: "third",
    text: "inspect refund",
  });
  expect(h.createAgent).toHaveBeenCalledTimes(2);
  expect(onStartTurn.mock.calls[2]![0]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "text", text: expect.stringContaining("更新=refund") }),
    ]),
  );
});

test.each([
  ["inspect alert", "inspect alert"],
  ["\n  排查   支付\t超时  \r\n完整的排查细节", "排查 支付 超时"],
  ["a".repeat(80), "a".repeat(60)],
  [" \n\t ", "指令：Task"],
])("names a new task workspace from message %j and dispatches only once", async (text, title) => {
  const onStartTurn = vi.fn();
  const h = await fixture({ onStartTurn });
  await h.runtime.execute(h.config, { ...h.event, text });

  expect(h.createAgent).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workspaceTitle: title, title: "指令：Task" }),
  );
  expect(vi.mocked(h.createAgent).mock.calls[0]![0]).not.toHaveProperty("initialPrompt");
  expect(onStartTurn).toHaveBeenCalledOnce();
  expect(h.runtime.store.listExecutions()[0]).toMatchObject({ status: "completed", error: null });
});

test("keeps a configured workspace's title when creating and reusing its task Agent", async () => {
  const onStartTurn = vi.fn();
  const h = await fixture({ onStartTurn });
  const config = await h.runtime.update(h.config.id, {
    target: { ...h.config.target, workspaceId: "existing-workspace" },
  });
  await h.runtime.execute(config, h.event);
  await h.runtime.execute(config, { ...h.event, messageId: "second", text: "another request" });

  expect(h.createAgent).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workspaceId: "existing-workspace" }),
  );
  expect(vi.mocked(h.createAgent).mock.calls[0]![0]).not.toHaveProperty("workspaceTitle");
  expect(onStartTurn).toHaveBeenCalledTimes(2);
});

test("scenario changes reach the real task runner without freezing inherited intelligence", async () => {
  const h = await fixture();
  let scenario = {
    id: "scene",
    name: "任务",
    provider: "claude",
    model: "sonnet",
    thinkingOptionId: "medium",
    speed: "fast",
    planMode: true,
  };
  const resolve = h.host.resolve;
  h.host.resolve = (config, prompt, labels) =>
    resolve(
      { ...config, target: resolveModelScenarioTarget(config.target, [scenario]) },
      prompt,
      labels,
    );
  const config = {
    ...h.config,
    target: {
      ...h.config.target,
      modelScenarioId: "scene",
      provider: "stale",
      model: "old",
      thinkingOptionId: null,
      speed: null,
      planMode: null,
    },
  };
  const saved = await h.runner.resolveConfig(config);
  expect(saved.target).toMatchObject({
    modelScenarioId: "scene",
    model: "sonnet",
    thinkingOptionId: null,
    speed: null,
    planMode: null,
  });
  await h.runtime.update(config.id, { target: saved.target });
  await h.runtime.execute(saved, h.event);
  expect(h.createAgent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      provider: "claude",
      config: expect.objectContaining({
        model: "sonnet",
        thinkingOptionId: "medium",
        providerOptions: { fast_mode: true, plan_mode: true },
      }),
    }),
  );
  scenario = {
    ...scenario,
    model: "opus",
    thinkingOptionId: "high",
    speed: "default",
    planMode: false,
  };
  await h.runtime.execute(saved, { ...h.event, messageId: "updated" });
  expect(h.createAgent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      config: expect.objectContaining({
        model: "opus",
        thinkingOptionId: "high",
        providerOptions: { fast_mode: false, plan_mode: false },
      }),
    }),
  );
  expect(h.createAgent).toHaveBeenCalledTimes(2);
  await h.runtime.update(config.id, { target: { ...saved.target, thinkingOptionId: "low" } });
  await h.runtime.execute(saved, { ...h.event, messageId: "override" });
  expect(h.createAgent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      config: expect.objectContaining({ model: "opus", thinkingOptionId: "low" }),
    }),
  );
  expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
    "completed",
    "completed",
    "completed",
  ]);
});

test("resolveConfig preserves reviewer policy resolved from the model scenario", async () => {
  const h = await fixture();
  const resolve = h.host.resolve;
  h.host.resolve = (config, prompt, labels) => {
    const target = resolve(config, prompt, labels);
    return target
      ? { ...target, review: { enabled: true, mode: 1, provider: "openai", model: "gpt-5" } }
      : null;
  };
  const saved = await h.runner.resolveConfig(h.config);
  expect(saved.target.review).toMatchObject({
    enabled: true,
    mode: 1,
    provider: "openai",
    model: "gpt-5",
  });
  await h.runtime.update(h.config.id, { target: saved.target });
  await h.runtime.execute(saved, h.event, { kind: "enable" });
  expect(h.runtime.store.listExecutions()[0]?.configurationSnapshot.target.review).toMatchObject({
    enabled: true,
    mode: 1,
    provider: "openai",
    model: "gpt-5",
  });
});

async function nativeDefaultsFixture(mode = "default", omitted = "both") {
  const h = await fixture({
    beforeCreateSession: async (config) => {
      config.modeId ??= mode;
    },
  });
  const native = new ClaudeAgentClient({
    logger: h.logger,
    runtimeSettings: {
      env: { CLAUDE_CODE_USE_BEDROCK: mode === "default" ? "1" : "0", CLAUDE_CODE_USE_VERTEX: "0" },
    },
    resolveVersion: async () => "2.1.279",
    discoverModels: async () => [],
  });
  const catalog = await native.fetchCatalog({ scope: "workspace", cwd: h.home, force: false });
  expect(catalog.defaultModeId).toBe(mode);
  const model = getClaudeModels("2.1.279").find((entry) => entry.isDefault)!;
  const thinking =
    model.defaultThinkingOptionId ?? model.thinkingOptions?.find((entry) => entry.isDefault)?.id;
  expect(thinking).toEqual(expect.any(String));
  h.host.getProvider = vi.fn(async () => ({
    ...catalog,
    models: [model],
    enabled: true,
    status: "ready",
  })) as never;
  const config = await h.runtime.update(h.config.id, {
    target: {
      ...h.config.target,
      model: model.id,
      modeId: omitted === "thinking" ? mode : null,
      thinkingOptionId: omitted === "mode" ? thinking : null,
    },
  });
  return { ...h, config: config!, mode, thinking, model };
}

test.each(["speed", "planMode"] as const)(
  "replaces a real task Agent when only %s changes and reuses unchanged parameters",
  async (parameter) => {
    const h = await fixture();
    let config = await h.runtime.update(h.config.id, {
      target: { ...h.config.target, speed: "fast", planMode: true },
    });
    await h.runtime.execute(config, h.event);
    await h.runtime.execute(config, { ...h.event, messageId: "same" });
    expect(h.createAgent).toHaveBeenCalledOnce();
    config = await h.runtime.update(config.id, {
      target: {
        ...config.target,
        ...(parameter === "speed" ? { speed: "default" } : { planMode: false }),
      },
    });
    await h.runtime.execute(config, { ...h.event, messageId: "changed" });
    expect(h.createAgent).toHaveBeenCalledTimes(2);
    expect(h.createAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          providerOptions: {
            fast_mode: parameter !== "speed",
            plan_mode: parameter !== "planMode",
          },
        }),
      }),
    );
    config = await h.runtime.update(config.id, {
      target: { ...config.target, speed: null, planMode: null },
    });
    await h.runtime.execute(config, { ...h.event, messageId: "defaults" });
    expect(h.createAgent).toHaveBeenCalledTimes(3);
    expect(h.createAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({ config: expect.objectContaining({ providerOptions: {} }) }),
    );
    expect(
      h.runtime.store.listExecutions().every((execution) => execution.status === "completed"),
    ).toBe(true);
  },
);

test.each(
  ["auto", "default"].flatMap((mode) =>
    ["mode", "thinking", "both"].map((omitted) => ({ mode, omitted })),
  ),
)(
  "reuses omitted $omitted settings resolved from native Claude defaults ($mode)",
  async ({ mode, omitted }) => {
    const h = await nativeDefaultsFixture(mode, omitted);
    const { config, model, thinking } = h;
    await h.runtime.execute(config!, h.event);
    await h.runtime.execute(config!, { ...h.event, messageId: "second" });
    expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(h.createAgent).toHaveBeenCalledOnce();
    expect(h.manager.getAgent(h.agentIds[0]!)!.config).toMatchObject({
      model: model.id,
      modeId: mode,
      thinkingOptionId: thinking,
    });
  },
);

test.each([
  "model",
  "mode",
  "thinking",
  "provider",
  "runtime-provider",
  "runtime-model",
  "runtime-mode",
  "runtime-thinking",
])("enforces effective native defaults after manual %s drift", async (drift) => {
  const h = await nativeDefaultsFixture();
  await h.runtime.execute(h.config, h.event);
  const id = h.agentIds[0]!;
  if (drift === "model") await h.manager.setAgentModel(id, "changed");
  if (drift === "mode") await h.manager.setAgentMode(id, "plan");
  if (drift === "thinking") await h.manager.setAgentThinkingOption(id, "low");
  const before = h.manager.getAgent(id)!;
  if (drift === "provider" || drift.startsWith("runtime-")) {
    const field = {
      "runtime-provider": "provider",
      "runtime-model": "model",
      "runtime-mode": "modeId",
      "runtime-thinking": "thinkingOptionId",
    }[drift]!;
    const changed =
      drift === "provider"
        ? { ...before, provider: "codex" }
        : {
            ...before,
            runtimeInfo: {
              provider: "claude",
              sessionId: "session",
              ...before.runtimeInfo,
              [field]: "changed",
            },
          };
    const getAgent = h.manager.getAgent.bind(h.manager);
    vi.spyOn(h.manager, "getAgent").mockImplementation((agentId) =>
      agentId === id ? changed : getAgent(agentId),
    );
  }
  const drifted = h.manager.getAgent(id)!;
  const settings = {
    provider: drifted.provider,
    config: { ...drifted.config },
    currentModeId: drifted.currentModeId,
    runtimeInfo: { ...drifted.runtimeInfo },
  };
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledTimes(2);
  expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
    "completed",
    "completed",
  ]);
  expect(h.manager.getAgent(h.agentIds[1]!)!.config).toMatchObject({
    model: h.model.id,
    modeId: h.mode,
    thinkingOptionId: h.thinking,
  });
  expect(h.manager.getAgent(id)).toMatchObject(settings);
});

test("reuses an effective mode reported by the Agent when its configured mode is omitted", async () => {
  const h = await nativeDefaultsFixture();
  await h.runtime.execute(h.config, h.event);
  const id = h.agentIds[0]!;
  const agent = h.manager.getAgent(id)!;
  const getAgent = h.manager.getAgent.bind(h.manager);
  vi.spyOn(h.manager, "getAgent").mockImplementation((agentId) =>
    agentId === id
      ? { ...agent, config: { ...agent.config, modeId: undefined } }
      : getAgent(agentId),
  );
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledOnce();
  expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
    "completed",
    "completed",
  ]);
});

test("unresolved optional defaults do not become null constraints on effective settings", async () => {
  const h = await nativeDefaultsFixture();
  h.host.getProvider = vi.fn(async () => ({
    enabled: true,
    status: "ready",
    defaultModeId: null,
    models: [{ id: h.model.id }],
  })) as never;
  await h.runtime.execute(h.config, h.event);
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledOnce();
  expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
    "completed",
    "completed",
  ]);
});

test("an unreported runtime setting does not override matching effective configuration", async () => {
  const h = await nativeDefaultsFixture();
  await h.runtime.execute(h.config, h.event);
  const id = h.agentIds[0]!;
  const agent = h.manager.getAgent(id)!;
  const getAgent = h.manager.getAgent.bind(h.manager);
  vi.spyOn(h.manager, "getAgent").mockImplementation((agentId) =>
    agentId === id
      ? {
          ...agent,
          runtimeInfo: {
            provider: "claude",
            sessionId: "session",
            model: null,
            modeId: null,
            thinkingOptionId: null,
          },
        }
      : getAgent(agentId),
  );
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledOnce();
  expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
    "completed",
    "completed",
  ]);
});

test("creates a fresh Agent when the real loader finds the previous Agent deleted", async () => {
  const h = await fixture();
  await h.runtime.execute(h.config, h.event);
  const id = h.agentIds[0]!;
  await h.manager.closeAgent(id);
  await h.manager.flush();
  await h.storage.remove(id);
  h.host.ensureLoaded = vi.fn((agentId) =>
    ensureUnarchivedAgentLoaded(agentId, {
      agentManager: h.manager,
      agentStorage: h.storage,
      logger: h.logger,
    }),
  );
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledTimes(2);
  expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
    "completed",
    "completed",
  ]);
  expect(h.reply).toHaveBeenCalledTimes(2);
});

test.each(["before", "during"])("creates a fresh Agent archived %s loading", async (when) => {
  const h = await fixture();
  await h.runtime.execute(h.config, h.event);
  const id = h.agentIds[0]!;
  await h.manager.closeAgent(id);
  await h.manager.flush();
  if (when === "before") await h.manager.archiveAgent(id);
  h.host.ensureLoaded = vi.fn(async (agentId) => {
    if (when === "during") await h.manager.archiveAgent(agentId);
    return ensureUnarchivedAgentLoaded(agentId, {
      agentManager: h.manager,
      agentStorage: h.storage,
      logger: h.logger,
    });
  });
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledTimes(2);
  expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
    "completed",
    "completed",
  ]);
  expect((await h.storage.get(id))?.archivedAt).toEqual(expect.any(String));
});

test.each([
  new Error("provider resume failed"),
  new Error("Agent not found: misleading provider error"),
  new AgentNotFoundError("unrelated-agent"),
  new DOMException("provider loading aborted", "AbortError"),
])("preserves genuine loader error $message without creating a replacement", async (error) => {
  const h = await fixture();
  await h.runtime.execute(h.config, h.event);
  const id = h.agentIds[0]!;
  await h.manager.closeAgent(id);
  await h.manager.flush();
  h.host.ensureLoaded = vi.fn(async () => {
    throw error;
  });
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledOnce();
  expect(
    h.runtime.store.listExecutions().find((entry) => entry.messageId === "second"),
  ).toMatchObject({ status: "failed", error: error.message, agentId: null });
});

test("pause during real Agent loading does not create or run a replacement or deliver output", async () => {
  const gate = deferred();
  const onResume = vi.fn();
  const onStartTurn = vi.fn();
  const h = await fixture({
    onStartTurn,
    beforeResumeSession: async () => {
      onResume();
      await gate.promise;
    },
  });
  await h.runtime.execute(h.config, h.event);
  const id = h.agentIds[0]!;
  await h.manager.closeAgent(id);
  await h.manager.flush();
  h.reply.mockClear();
  onStartTurn.mockClear();
  let loading!: Promise<unknown>;
  h.host.ensureLoaded = (agentId) => {
    loading = ensureUnarchivedAgentLoaded(agentId, {
      agentManager: h.manager,
      agentStorage: h.storage,
      logger: h.logger,
    });
    return loading;
  };
  const execution = h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  await vi.waitFor(() => expect(onResume).toHaveBeenCalledOnce());
  const second = h.runtime.store.listExecutions().find((entry) => entry.messageId === "second")!;
  await h.runtime.mutateExecutions("pause", { executionIds: [second.id] });
  gate.resolve();
  await execution;
  await loading;
  expect(h.createAgent).toHaveBeenCalledOnce();
  expect(onStartTurn).not.toHaveBeenCalled();
  expect(h.reply).not.toHaveBeenCalled();
  expect(h.runtime.store.listExecutions().find((entry) => entry.id === second.id)?.status).toBe(
    "paused",
  );
});
test("executes typed attachments and explicit configuration through the real AgentManager and reuses only its own session", async () => {
  const onStartTurn = vi.fn();
  const h = await fixture({ onStartTurn });
  await h.runtime.execute(h.config, h.event);
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(
    h.runtime.store.listExecutions().map((entry) => ({ status: entry.status, error: entry.error })),
  ).toEqual([
    { status: "completed", error: null },
    { status: "completed", error: null },
  ]);
  expect(h.createAgent).toHaveBeenCalledOnce();
  expect(onStartTurn).toHaveBeenCalledTimes(2);
  expect(onStartTurn.mock.calls[0]![0]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "image", mimeType: "image/png" }),
      expect.objectContaining({ type: "text", text: expect.stringContaining("alert.txt") }),
    ]),
  );
  expect(onStartTurn.mock.calls[0]![1]).toMatchObject({
    cwd: h.home,
    model: "sonnet",
    modeId: "bypassPermissions",
    thinkingOptionId: "high",
    systemPrompt: expect.stringContaining("Read only"),
  });
  expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual([
    "completed",
    "completed",
  ]);
  expect(new Set(h.runtime.store.listExecutions().map((entry) => entry.agentId)).size).toBe(1);
});
test("real command execution assigns each business record despite reusing the Agent", async () => {
  const h = await fixture({}, true);
  await h.runtime.execute(h.config, h.event);
  await h.runtime.execute(h.config, { ...h.event, messageId: "second-scope" });
  const executions = h.runtime.store.listExecutions();
  const rows = (await new InvocationLedger(h.home).snapshot()).rows;
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map((r) => r.agentId)).size).toBe(1);
  expect(new Set(rows.map((r) => r.taskId))).toEqual(new Set(executions.map((e) => e.id)));
  for (const row of rows)
    expect(row).toMatchObject({
      projectId: "project",
      taskType: "lark-command",
      taskName: "Task",
      botId: "bot",
    });
});
test.each(["pause", "delete", "config"] as const)(
  "%s interrupts a native in-flight run and suppresses output",
  async (operation) => {
    const gate = deferred();
    const onStartTurn = vi.fn();
    const onInterrupt = vi.fn();
    const h = await fixture({ onStartTurn, onInterrupt, beforeTurnComplete: () => gate.promise });
    const execution = h.runtime.execute(h.config, h.event);
    await vi.waitFor(() => expect(onStartTurn).toHaveBeenCalledOnce());
    const ids = h.runtime.store.listExecutions().map((entry) => entry.id);
    if (operation === "config") await h.runtime.delete(h.config.id);
    else await h.runtime.mutateExecutions(operation, { executionIds: ids });
    gate.resolve();
    await execution;
    expect(onInterrupt).toHaveBeenCalled();
    expect(h.reply).not.toHaveBeenCalled();
    expect(h.runtime.store.listExecutions().map((entry) => entry.status)).toEqual(
      operation === "delete" ? [] : [operation === "pause" ? "paused" : "cancelled"],
    );
  },
);
test("an Agent created after config deletion is fenced before its first native turn", async () => {
  const gate = deferred();
  const onStartTurn = vi.fn();
  const h = await fixture({ beforeCreateSession: () => gate.promise, onStartTurn });
  const cancel = vi.spyOn(h.manager, "cancelAgentRun");
  const execution = h.runtime.execute(h.config, h.event);
  await vi.waitFor(() => expect(h.createAgent).toHaveBeenCalledOnce());
  await h.runtime.delete(h.config.id);
  gate.resolve();
  await execution;
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith(h.agentIds[0]));
  expect(onStartTurn).not.toHaveBeenCalled();
  expect(h.reply).not.toHaveBeenCalled();
});
test("prepares a fresh history prompt for first and reused real Agent turns", async () => {
  const onStartTurn = vi.fn();
  const h = await fixture({ onStartTurn });
  h.host.preparePrompt = vi.fn(async (input, agentId, prompt) => {
    expect(h.runtime.store.getExecution(input.execution.id)?.agentId).toBe(agentId);
    return `${prompt}\n历史正文:${input.event.messageId}\n--invocation ${input.execution.id}`;
  });
  await h.runtime.execute(h.config, h.event);
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledOnce();
  expect(onStartTurn).toHaveBeenCalledTimes(2);
  for (const [index, messageId] of ["message", "second"].entries()) {
    expect(JSON.stringify(onStartTurn.mock.calls[index]![0])).toContain(`历史正文:${messageId}`);
    expect(JSON.stringify(onStartTurn.mock.calls[index]![0])).toContain("--invocation");
  }
});

test("history failure stops the real model turn", async () => {
  const onStartTurn = vi.fn();
  const h = await fixture({ onStartTurn });
  h.host.preparePrompt = vi.fn(async () => {
    throw new Error("指令历史读取失败");
  });
  await h.runtime.execute(h.config, h.event);
  expect(onStartTurn).not.toHaveBeenCalled();
  expect(h.runtime.store.listExecutions()[0]).toMatchObject({
    status: "failed",
    error: "指令历史读取失败",
  });
});

test("pause while history is loading prevents model dispatch", async () => {
  const gate = deferred();
  const onStartTurn = vi.fn();
  const h = await fixture({ onStartTurn });
  h.host.preparePrompt = vi.fn(async () => {
    await gate.promise;
    return "历史正文";
  });
  const run = h.runtime.execute(h.config, h.event);
  await vi.waitFor(() => expect(h.host.preparePrompt).toHaveBeenCalledOnce());
  await h.runtime.mutateExecutions("pause", {
    executionIds: [h.runtime.store.listExecutions()[0]!.id],
  });
  gate.resolve();
  await run;
  expect(onStartTurn).not.toHaveBeenCalled();
  expect(h.runtime.store.listExecutions()[0]?.status).toBe("paused");
});

test.each(["model", "project", "archived", "cwd", "directory", "provider-options", "host"])(
  "rejects invalid %s before native Agent creation",
  async (issue) => {
    const h = await fixture();
    const config = structuredClone(h.config);
    if (config.target.kind !== "workspace") throw new Error("fixture target");
    if (issue === "model") {
      config.target.model = "invalid-model";
      h.host.validateAgentConfiguration = vi.fn(async () => [
        { message: "invalid model" },
      ]) as never;
    }
    if (issue === "project") h.host.getProject = vi.fn(async () => null);
    if (issue === "archived")
      h.host.getProject = vi.fn(async () => ({ rootPath: h.home, archivedAt: "now" })) as never;
    if (issue === "cwd") config.target.cwd = os.tmpdir();
    if (issue === "directory") {
      config.target.cwd = path.join(h.home, "missing");
      h.host.getProject = vi.fn(async () => ({
        rootPath: config.target.kind === "workspace" ? config.target.cwd : "",
        archivedAt: null,
      })) as never;
    }
    if (issue === "provider-options")
      h.host.validateAgentConfiguration = vi.fn(async () => [
        { message: "invalid model/mode/thinking" },
      ]) as never;
    if (issue === "host") h.host.validateAgentConfiguration = undefined;
    await expect(h.runner.validate(config)).rejects.toThrow();
    expect(h.createAgent).not.toHaveBeenCalled();
  },
);

test("rejects a workspace owned by another Project in config validation and stale execution", async () => {
  const h = await fixture();
  const config = structuredClone(h.config);
  if (config.target.kind !== "workspace") throw new Error("fixture target");
  config.target.workspaceId = "workspace-b";
  h.host.getWorkspace = vi.fn(async () => ({
    workspaceId: "workspace-b",
    projectId: "project-b",
    cwd: h.home,
    archivedAt: null,
  })) as never;
  await expect(h.runtime.update(config.id, { target: config.target })).rejects.toThrow(
    /workspace|工作区/i,
  );
  // Execute reads the durable configuration, not a caller's stale object.
  await h.runtime.store.update(config.id, { target: config.target }, config.updatedAt);
  await h.runtime.execute(config, h.event);
  expect(h.runtime.store.listExecutions()[0]).toMatchObject({ status: "failed" });
  expect(h.createAgent).not.toHaveBeenCalled();
});

test("rechecks workspace ownership changed after a valid config snapshot", async () => {
  const h = await fixture();
  const config = await h.runtime.update(h.config.id, {
    target: { ...h.config.target, workspaceId: "workspace" },
  });
  h.host.getWorkspace = vi.fn(async () => ({
    workspaceId: "workspace",
    projectId: "project-b",
    cwd: h.home,
    archivedAt: null,
  })) as never;
  await h.runtime.execute(config!, h.event);
  expect(h.runtime.store.listExecutions()[0]?.status).toBe("failed");
  expect(h.createAgent).not.toHaveBeenCalled();
});

test.each(["missing", "archived", "cwd", "host"])(
  "rejects invalid explicit workspace %s",
  async (issue) => {
    const h = await fixture();
    const config = { ...h.config, target: { ...h.config.target, workspaceId: "workspace" } };
    h.host.getWorkspace = vi.fn(async () =>
      issue === "missing"
        ? null
        : {
            workspaceId: "workspace",
            projectId: "project",
            cwd: issue === "cwd" ? os.tmpdir() : h.home,
            archivedAt: issue === "archived" ? "now" : null,
          },
    ) as never;
    if (issue === "host") h.host.getWorkspace = undefined;
    await expect(h.runner.validate(config)).rejects.toThrow();
    await h.runtime.store.update(config.id, { target: config.target }, config.updatedAt);
    await h.runtime.execute(config, h.event);
    expect(h.runtime.store.listExecutions()[0]?.status).toBe("failed");
    expect(h.createAgent).not.toHaveBeenCalled();
  },
);

test("rejects ownership changed while preparing attachments before Agent creation", async () => {
  const h = await fixture();
  const config = await h.runtime.update(h.config.id, {
    target: { ...h.config.target, workspaceId: "workspace" },
  });
  const attachments = h.host.attachments;
  h.host.attachments = async (input) => {
    h.host.getWorkspace = vi.fn(async () => ({
      workspaceId: "workspace",
      projectId: "project-b",
      cwd: h.home,
      archivedAt: null,
    })) as never;
    return attachments(input);
  };
  await h.runtime.execute(config!, h.event);
  expect(h.runtime.store.listExecutions()[0]?.status).toBe("failed");
  expect(h.createAgent).not.toHaveBeenCalled();
});

test("does not accept a resolved Project in place of the explicit configured Project", async () => {
  const h = await fixture();
  const config = { ...h.config, target: { ...h.config.target, projectId: null } };
  const resolve = h.host.resolve;
  h.host.resolve = (...args) => ({ ...resolve(...args)!, projectId: "project" });
  await expect(h.runner.validate(config)).rejects.toThrow();
});

test.each([false, true])(
  "failed resource preparation rejects the entire request (partial=%s)",
  async (partial) => {
    const h = await fixture();
    h.host.attachments = vi.fn(async (input) => ({
      event: input.event,
      attachments: partial ? [{ type: "file", path: path.join(h.home, "ok.txt") }] : [],
      images: [],
      uploadedImages: [],
      statuses: [{ type: "file", key: "bad", status: "failed", error: "download denied" }],
    }));
    await h.runtime.execute(h.config, {
      ...h.event,
      text: partial ? "read both" : "",
      resources: [{ type: "file", key: "bad", name: "bad.txt" }],
    });
    expect(h.runtime.store.listExecutions()[0]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("download denied"),
      agentId: null,
    });
    expect(h.createAgent).not.toHaveBeenCalled();
    expect(h.reply).toHaveBeenCalledOnce();
  },
);

test.each([
  "model",
  "mode",
  "thinking",
  "provider",
  "runtime-model",
  "runtime-mode",
  "runtime-thinking",
  "project",
  "workspace",
  "missing",
])("does not reuse an Agent with drifted %s", async (drift) => {
  const h = await fixture();
  await h.runtime.execute(h.config, h.event);
  const id = h.agentIds[0]!;
  const agent = h.manager.getAgent(id)!;
  if (drift === "model") await h.manager.setAgentModel(id, "changed");
  if (drift === "mode") await h.manager.setAgentMode(id, "plan");
  if (drift === "thinking") await h.manager.setAgentThinkingOption(id, "low");
  if (drift === "provider") agent.provider = "codex";
  const runtimeField = {
    "runtime-model": "model",
    "runtime-mode": "modeId",
    "runtime-thinking": "thinkingOptionId",
  }[drift];
  if (runtimeField)
    agent.runtimeInfo = {
      provider: "claude",
      sessionId: "session",
      [runtimeField]: "changed",
    };
  if (drift === "project")
    h.host.getWorkspace = vi.fn(async () => ({
      workspaceId: "workspace",
      projectId: "project-b",
      cwd: h.home,
      archivedAt: null,
    })) as never;
  if (drift === "workspace") agent.workspaceId = undefined;
  if (
    ["provider", "runtime-model", "runtime-mode", "runtime-thinking", "workspace"].includes(drift)
  ) {
    const getAgent = h.manager.getAgent.bind(h.manager);
    vi.spyOn(h.manager, "getAgent").mockImplementation((agentId) =>
      agentId === id ? agent : getAgent(agentId),
    );
  }
  if (drift === "missing") {
    const getAgent = h.manager.getAgent.bind(h.manager);
    vi.spyOn(h.manager, "getAgent").mockImplementation((agentId) =>
      agentId === id ? null : getAgent(agentId),
    );
  }
  await h.runtime.execute(h.config, { ...h.event, messageId: "second" });
  expect(h.createAgent).toHaveBeenCalledTimes(2);
  expect(h.runtime.store.listExecutions().every((entry) => entry.status === "completed")).toBe(
    true,
  );
});
