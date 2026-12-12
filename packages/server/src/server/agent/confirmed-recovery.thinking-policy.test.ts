import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage, parseStoredAgentRecord } from "./agent-storage.js";
import type { AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import { ConfirmedRecoveryStore } from "./confirmed-recovery-store.js";
import { ClaudeAgentClient } from "./providers/claude/agent.js";
import { getClaudeManifestModels } from "./providers/claude/model-manifest.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

const original = "claude-opus-4-6";
const compatible = "claude-opus-4-6[1m]";
const incompatible = "claude-haiku-4-5";
const input = "Original owned input\n keep whitespace ";

async function fixture(label: string, wait: "overloaded" | "rate_limit" = "overloaded") {
  const evidence = process.env.THINKING_POLICY_EVIDENCE;
  const home = mkdtempSync(join(evidence ?? tmpdir(), `q1-${label}-`));
  const logger = createTestLogger();
  const prompts: SDKUserMessage[] = [];
  const replies: unknown[] = [];
  const queryModels: (string | undefined)[] = [];
  const launches: unknown[] = [];
  const events: AgentStreamEvent[] = [];
  const consumers: Promise<void>[] = [];
  let send!: (message: unknown) => void;
  let session!: AgentSession;
  let native!: Pick<AgentSession, "startTurn" | "setModel">;
  let available = true;
  let ids = [original, compatible, incompatible];
  const client = new ClaudeAgentClient({
    logger,
    configDir: join(home, "claude-settings"),
    resolveBinary: async () => "/fixture/claude",
    resolveVersion: async () => "2.1.126",
    queryFactory: ({ prompt, options }) => {
      if (typeof prompt === "string") throw new Error("Fixture requires the SDK input stream");
      launches.push({
        model: options.model,
        thinking: options.thinking,
        effort: options.effort,
        settings: options.settings,
      });
      consumers.push(
        (async () => {
          for await (const value of prompt) prompts.push(structuredClone(value));
        })(),
      );
      const queue: unknown[] = [];
      let waiter: ((value: IteratorResult<unknown>) => void) | undefined;
      let closed = false;
      send = (message) => {
        replies.push(structuredClone(message));
        if (waiter) {
          const callback = waiter;
          waiter = undefined;
          callback({ done: false, value: message });
        } else queue.push(message);
      };
      const end = () => {
        closed = true;
        const callback = waiter;
        waiter = undefined;
        callback?.({ done: true, value: undefined });
      };
      // Only the SDK transport is controlled; AgentSession reconciliation remains real.
      return {
        [Symbol.asyncIterator]() {
          return this;
        },
        async next() {
          if (queue.length) return { done: false, value: queue.shift() };
          if (closed) return { done: true, value: undefined };
          return new Promise<IteratorResult<unknown>>((resolve) => {
            waiter = resolve;
          });
        },
        close: end,
        return: async () => {
          end();
          return { done: true, value: undefined };
        },
        interrupt: async () => {},
        supportedModels: async () => [],
        supportedCommands: async () => [],
        setPermissionMode: async () => {},
        setModel: async (model: string | undefined) => {
          queryModels.push(model);
        },
        applyFlagSettings: async () => {},
      } as unknown as Query;
    },
  });
  vi.spyOn(client, "isAvailable").mockImplementation(async () => available);
  vi.spyOn(client, "fetchCatalog").mockImplementation(async () => ({
    models: getClaudeManifestModels().filter((model) => ids.includes(model.id)),
    modes: [],
  }));
  const create = client.createSession.bind(client);
  vi.spyOn(client, "createSession").mockImplementation(async (...args) => {
    session = await create(...args);
    vi.spyOn(session, "startTurn");
    vi.spyOn(session, "startRecoveryTurn");
    vi.spyOn(session, "interrupt");
    vi.spyOn(session, "setModel");
    native = { startTurn: session.startTurn, setModel: session.setModel };
    session.subscribe((event) => events.push(event));
    return session;
  });
  mkdirSync(join(home, "claude-settings"), { mode: 0o700 });
  const storage = new AgentStorage(join(home, "agents"), logger);
  await storage.initialize();
  const manager = new AgentManager({
    clients: { claude: client },
    logger,
    paseoHome: home,
    registry: storage,
    confirmedRecovery: { now: () => 1000 },
    runLiveness: { enabled: true },
  });
  const agent = await manager.createAgent(
    {
      provider: "claude",
      cwd: home,
      model: original,
      modeId: "default",
      thinkingOptionId: "off",
      featureValues: { fast_mode: true },
      providerOptions: { fast_mode: true },
    },
    undefined,
    { workspaceId: "q1-thinking-workspace" },
  );
  const stream = manager.streamAgent(agent.id, input);
  await stream.next();
  await vi.waitFor(() => expect(prompts).toHaveLength(1));
  const first = prompts[0];
  if (!first?.uuid) throw new Error("Original SDK prompt UUID missing");
  const state = () => {
    const current = manager.getAgent(agent.id);
    if (!current) throw new Error("Fixture agent missing");
    return current;
  };
  const turnId = state().activeForegroundTurnId;
  if (!turnId) throw new Error("Original Manager turn missing");
  const before = structuredClone(state().config);
  const policyBefore = manager.getAgentRecoveryPolicy(agent.id);
  const store = new ConfirmedRecoveryStore(home);
  const physical = () => {
    const files = readdirSync(join(home, "agents"), { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".json"),
    );
    for (const file of files) {
      const record = parseStoredAgentRecord(
        JSON.parse(readFileSync(join(home, "agents", file), "utf8")),
      );
      if (record.id === agent.id) return record;
    }
    throw new Error("Physical agent record missing");
  };
  await manager.flushForShutdown();
  const diskBefore = structuredClone(physical().config);
  onTestFinished(async () => {
    if (evidence)
      writeFileSync(
        join(home, "proof.json"),
        JSON.stringify(
          {
            label,
            limits:
              "In-process actual Claude adapter + Manager/Storage/Controller/store. SDK query, binary, catalog and availability injected; no account, process, provider send or real native acceptance.",
            originalTurnId: turnId,
            before,
            policyBefore,
            config: state().config,
            policy: manager.getAgentRecoveryPolicy(agent.id),
            diskBefore,
            disk: physical(),
            runtime: await session.getRuntimeInfo(),
            calls: {
              start: vi.mocked(native.startTurn).mock.calls,
              recoveryStart: vi.mocked(session.startRecoveryTurn!).mock.calls.map(([p]) => p),
              interrupt: vi.mocked(session.interrupt).mock.calls.length,
              model: vi.mocked(native.setModel!).mock.calls,
              queryModels,
            },
            launches,
            prompts,
            replies,
            events,
            store: existsSync(store.path) ? JSON.parse(readFileSync(store.path, "utf8")) : null,
          },
          null,
          2,
        ),
      );
    manager.prepareForShutdown();
    await manager.closeAgent(agent.id);
    await manager.flushForShutdown();
    await stream.return(undefined);
    await Promise.all(consumers);
    if (!evidence) rmSync(home, { recursive: true, force: true });
  });
  send({
    type: "assistant",
    uuid: randomUUID(),
    session_id: "q1-native-session",
    parent_tool_use_id: null,
    user_message_uuid: first.uuid,
    error: wait,
    message: { id: "q1-error", role: "assistant", content: [{ type: "text", text: "" }] },
  });
  await vi.waitFor(() =>
    expect(state().providerWait?.subtype).toBe(wait === "overloaded" ? "capacity" : "limit"),
  );
  return {
    manager,
    agent,
    state,
    session,
    native,
    storage,
    store,
    prompts,
    queryModels,
    before,
    policyBefore,
    diskBefore,
    physical,
    turnId,
    events,
    catalog: (models: string[]) => {
      ids = models;
    },
    availability: (value: boolean) => {
      available = value;
    },
    assertNoEffect: async () => {
      await manager.flushForShutdown();
      expect(session.interrupt).not.toHaveBeenCalled();
      expect(native.setModel).not.toHaveBeenCalled();
      expect(session.startRecoveryTurn).not.toHaveBeenCalled();
      expect(native.startTurn).toHaveBeenCalledOnce();
      expect(prompts).toHaveLength(1);
      expect(queryModels).toEqual([]);
      expect(state().activeForegroundTurnId).toBe(turnId);
      expect(state().config).toEqual(before);
      expect(manager.getAgentRecoveryPolicy(agent.id)).toEqual(policyBefore);
      expect((await storage.get(agent.id))?.config).toEqual(diskBefore);
      expect(physical().config).toEqual(diskBefore);
      expect(store.readLock()).toBeNull();
    },
    acknowledgeRecovery: async () => {
      await vi.waitFor(() => expect(prompts).toHaveLength(2));
      const second = prompts[1];
      if (!second?.uuid) throw new Error("Recovery SDK prompt UUID missing");
      send({
        type: "assistant",
        uuid: randomUUID(),
        session_id: "q1-native-session",
        parent_tool_use_id: null,
        user_message_uuid: second.uuid,
        message: { id: "q1-ack", role: "assistant", content: [{ type: "text", text: "" }] },
      });
    },
    complete: () =>
      send({
        type: "result",
        subtype: "success",
        uuid: randomUUID(),
        session_id: "q1-native-session",
        duration_ms: 1,
        duration_api_ms: 1,
        num_turns: 1,
        is_error: false,
        result: "",
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
        modelUsage: {},
        permission_denials: [],
      }),
  };
}

describe("Claude recovery preserves captured thinking policy", () => {
  it.each(["once", "fixed"] as const)(
    "does not issue or dispatch incompatible %s even for an explicitly requested model",
    async (kind) => {
      const f = await fixture(
        `incompatible-${kind}`,
        kind === "fixed" ? "rate_limit" : "overloaded",
      );
      const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
      const action = actions.find((row) => row.kind === kind && row.modelId === incompatible);
      const result = await f.manager.confirmAgentRecoveryAction(
        f.agent.id,
        action?.actionId ?? `unissued-haiku-${kind}`,
      );
      expect(action).toBeUndefined();
      expect(result).toBeNull();
      expect(actions.filter((row) => row.modelId === compatible).map((row) => row.kind)).toEqual([
        "once",
        "fixed",
      ]);
      await f.assertNoEffect();
    },
  );

  it("unknown and missing action IDs cannot dispatch a compatible model", async () => {
    const f = await fixture("missing-ids");
    await f.manager.listAgentRecoveryActions(f.agent.id);
    for (const id of ["", "unknown", compatible])
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, id)).toBeNull();
    await f.assertNoEffect();
  });

  it.each(["catalog", "unavailable"] as const)(
    "rechecks %s after offering and rejects before durable claim or original interruption",
    async (change) => {
      const f = await fixture(`recheck-${change}`);
      const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
      const action = actions.find((row) => row.kind === "once" && row.modelId === compatible);
      if (!action) throw new Error("Compatible action missing");
      const disk = readFileSync(f.store.path, "utf8");
      if (change === "catalog") f.catalog([original, incompatible]);
      else f.availability(false);
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toMatchObject(
        { status: "expired" },
      );
      expect(readFileSync(f.store.path, "utf8")).toBe(disk);
      await f.assertNoEffect();
    },
  );

  it.each(["once", "fixed"] as const)(
    "compatible %s preserves off and features through matching terminal and physical persistence",
    async (kind) => {
      const f = await fixture(`compatible-${kind}`);
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id)).find(
        (row) => row.kind === kind && row.modelId === compatible,
      );
      if (!action) throw new Error("Compatible action missing");
      const confirmation = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      await f.acknowledgeRecovery();
      const result = await confirmation;
      expect(result).toMatchObject({ status: "accepted", nativeTurnId: expect.any(String) });
      expect(f.state().config).toEqual({
        ...f.before,
        model: kind === "fixed" ? compatible : original,
      });
      expect(f.queryModels).toEqual([compatible]);
      expect(f.session.interrupt).toHaveBeenCalledOnce();
      expect(f.native.startTurn).toHaveBeenCalledOnce();
      expect(f.session.startRecoveryTurn).toHaveBeenCalledOnce();
      expect(f.prompts.map((prompt) => prompt.message.content)).toEqual([
        [{ type: "text", text: input }],
        [{ type: "text", text: input }],
      ]);
      f.complete();
      await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
      if (kind === "once")
        await vi.waitFor(() => expect(f.queryModels).toEqual([compatible, original]));
      await f.manager.flushForShutdown();
      expect(f.state().config).toEqual({
        ...f.before,
        model: kind === "fixed" ? compatible : original,
      });
      const expectedDisk = { ...f.diskBefore, model: kind === "fixed" ? compatible : original };
      expect((await f.storage.get(f.agent.id))?.config).toEqual(expectedDisk);
      expect(f.physical().config).toEqual(expectedDisk);
      expect(f.events.filter((event) => event.type === "thinking_option_changed")).toEqual([]);
      expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toMatchObject({
        modelId: kind === "fixed" ? compatible : original,
        source: kind === "fixed" ? "recovery-fixed" : "config",
      });
      expect(f.queryModels).toEqual(kind === "fixed" ? [compatible] : [compatible, original]);
    },
  );

  it("explicit manual thinking supersession remains authoritative after once recovery", async () => {
    const f = await fixture("manual-supersession");
    const action = (await f.manager.listAgentRecoveryActions(f.agent.id)).find(
      (row) => row.kind === "once" && row.modelId === compatible,
    );
    if (!action) throw new Error("Compatible action missing");
    const confirmation = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
    await f.acknowledgeRecovery();
    expect(await confirmation).toMatchObject({ status: "accepted" });
    await f.manager.setAgentThinkingOption(f.agent.id, "high");
    expect(f.state().config).toEqual({ ...f.before, thinkingOptionId: "high" });
    expect(f.queryModels).toEqual([compatible, original]);
    f.complete();
    await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
    await f.manager.flushForShutdown();
    expect(f.state().config).toEqual({ ...f.before, thinkingOptionId: "high" });
    expect((await f.storage.get(f.agent.id))?.config).toEqual({
      ...f.diskBefore,
      thinkingOptionId: "high",
    });
    expect(f.physical().config).toEqual({ ...f.diskBefore, thinkingOptionId: "high" });
    expect(f.queryModels).toEqual([compatible, original]);
    expect(f.manager.getAgentRecoveryRestoration(f.agent.id, action.actionId)).toMatchObject({
      status: "restored",
    });
  });
});
