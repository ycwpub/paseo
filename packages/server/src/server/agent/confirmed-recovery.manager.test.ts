import {
  mkdtempSync,
  rmSync,
  readFileSync,
  statSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { describe, expect, it, vi } from "vitest";
import { AgentManager, type AgentManagerOptions } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import type {
  AgentClient,
  AgentSession,
  AgentStreamEvent,
  AgentPromptInput,
  AgentRunOptions,
  AgentModelDefinition,
} from "./agent-sdk-types.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  ConfirmedRecoveryStore,
  RecoveryStoreSchema,
  recoveryFileIO,
} from "./confirmed-recovery-store.js";
import { ensureAgentLoaded } from "./agent-loading.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function persistedOperation(home: string, actionId: string) {
  const disk = JSON.parse(readFileSync(join(home, "runtime", "confirmed-recovery.json"), "utf8"));
  return disk.operations.find((operation: { actionId: string }) => operation.actionId === actionId);
}

async function setup(
  input: AgentPromptInput = "immutable original input",
  options?: AgentRunOptions,
  configuredModel = true,
  ports: Partial<AgentManagerOptions> = {},
  systemPrompt?: string,
) {
  const home = mkdtempSync(join(tmpdir(), "paseo-r2-manager-"));
  let emit!: (event: AgentStreamEvent) => void;
  let turn = 0;
  let now = 1000;
  let model: string | null = "original";
  let available = true;
  let catalogIds = ["original", "alt", "manual"];
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: false,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  const session: AgentSession = {
    provider: "codex",
    id: "session",
    capabilities,
    run: async () => ({ sessionId: "session", finalText: "", timeline: [] }),
    startTurn: vi.fn(async () => ({ turnId: `turn-${++turn}` })),
    startRecoveryTurn: async (prompt, runOptions, context) => {
      const result = await session.startTurn(prompt, runOptions);
      context.signal.throwIfAborted();
      context.assertCurrent();
      context.submitted(result.turnId);
      return { ...result, nativeReplyId: `unit-proof-${result.turnId}` };
    },
    setModel: vi.fn(async (value) => {
      model = value;
    }),
    subscribe: (callback) => {
      emit = callback;
      return () => {};
    },
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: "session", model }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => null,
    setMode: async () => {},
    setThinkingOption: vi.fn(async () => {}),
    setFeature: vi.fn(async () => {}),
    getPendingPermissions: () => [],
    respondToPermission: async () => {},
    describePersistence: () => null,
    interrupt: vi.fn(async () => {
      emit({
        type: "turn_canceled",
        provider: "codex",
        turnId: `turn-${turn}`,
        reason: "interrupted",
      });
    }),
    close: async () => {},
  };
  // Launch environment wrappers retain these native functions and replace session properties.
  const native = {
    startTurn: session.startTurn,
    setModel: session.setModel!,
    setThinkingOption: session.setThinkingOption!,
    setFeature: session.setFeature!,
  };
  const client: AgentClient = {
    provider: "codex",
    capabilities,
    isAvailable: async () => available,
    createSession: async () => session,
    resumeSession: async () => session,
    fetchCatalog: async () => ({
      models: catalogIds.map((id) => ({ provider: "codex", id, label: id })),
      modes: [],
    }),
  };
  const storage = new AgentStorage(join(home, "agents"), createTestLogger());
  await storage.initialize();
  const manager = new AgentManager({
    clients: { codex: client },
    logger: createTestLogger(),
    paseoHome: home,
    confirmedRecovery: { now: () => now },
    runLiveness: { enabled: true },
    registry: storage,
    ...ports,
  });
  const agent = await manager.createAgent(
    {
      provider: "codex",
      cwd: home,
      ...(systemPrompt === undefined ? {} : { systemPrompt }),
      ...(configuredModel ? { model: "original" } : {}),
    },
    undefined,
    { workspaceId: "r2-test-workspace" },
  );
  const stream = manager.streamAgent(agent.id, input, options);
  await stream.next();
  return {
    manager,
    agent,
    session,
    native,
    client,
    storage,
    home,
    stream,
    availability: (value: boolean) => {
      available = value;
    },
    catalog: (ids: string[]) => {
      catalogIds = ids;
    },
    model: () => model,
    clock: (value: number) => {
      now = value;
    },
    state: () => manager.getAgent(agent.id)!,
    emit: (event: AgentStreamEvent) => emit(event),
    fact: async (subtype: "capacity" | "limit" = "capacity", turnId = "turn-1") => {
      emit({
        type: "timeline",
        provider: "codex",
        turnId,
        providerWait: {
          subtype,
          code: subtype === "capacity" ? "serverOverloaded" : "rateLimitExceeded",
        },
        item: { type: "error", message: "owned native wait" },
      });
      await vi.waitFor(() =>
        expect(manager.getAgent(agent.id)?.providerWait?.subtype).toBe(subtype),
      );
    },
    close: async () => {
      manager.prepareForShutdown();
      if (manager.getAgent(agent.id)) await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await stream.return(undefined);
      rmSync(home, { recursive: true, force: true });
    },
  };
}

function concurrentCatalogs(client: AgentClient, snapshots?: AgentModelDefinition[][]) {
  const gates = [0, 1].map(() => ({ entered: deferred(), release: deferred() }));
  const fetch = client.fetchCatalog.bind(client);
  let ordinal = 0;
  vi.spyOn(client, "fetchCatalog").mockImplementation(async (options) => {
    const index = ordinal++;
    const gate = gates[index];
    const catalog = await fetch(options);
    if (gate) {
      gate.entered.resolve();
      await gate.release.promise;
    }
    return snapshots?.[index] ? { ...catalog, models: snapshots[index] } : catalog;
  });
  return gates;
}

describe("Q1 recovery offer publication", () => {
  it.each(["manual", null])(
    "R2b F2 settles lost during result-write before explicit %s choice returns and after reopen",
    async (modelId) => {
      let manual: Promise<void> | undefined;
      let boundary:
        | { actionId: string; status: string; restoration: string; lockId?: string }
        | undefined;
      const f = await setup(undefined, undefined, true, {
        confirmedRecovery: {
          now: () => 1000,
          io: {
            ...recoveryFileIO,
            write: (path, data) => {
              const accepted = JSON.parse(data).operations.find(
                (row: { status: string }) => row.status === "accepted",
              );
              if (accepted && !manual) {
                const store = new ConfirmedRecoveryStore(f.home);
                const intent = persistedOperation(f.home, accepted.actionId);
                boundary = {
                  actionId: intent.actionId,
                  status: intent.status,
                  restoration: intent.restoration,
                  lockId: store.readLock()?.operationId,
                };
                manual = f.manager.setAgentModel(f.agent.id, modelId);
                expect(f.model()).toBe("alt");
                expect(store.getRestoration(f.agent.id, accepted.actionId)?.status).toBe("pending");
              }
              recoveryFileIO.write(path, data);
            },
          },
        },
      });
      let reopened: AgentManager | undefined;
      let next: AsyncGenerator<AgentStreamEvent> | undefined;
      try {
        await f.fact();
        const offered = (await f.manager.listAgentRecoveryActions(f.agent.id)).find(
          (row) => row.kind === "once" && row.modelId === "alt",
        )!;
        const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, offered.actionId);
        expect(receipt).toMatchObject({ status: "accepted", actionId: offered.actionId });
        expect(boundary).toEqual({
          actionId: offered.actionId,
          status: "intent",
          restoration: "pending",
          lockId: offered.actionId,
        });
        expect(manual).toBeDefined();
        await manual;
        const store = new ConfirmedRecoveryStore(f.home);
        expect(store.readLock()).toBeNull();
        expect(f.model()).toBe(modelId);
        expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual({
          modelId,
          source: modelId === null ? "provider" : "config",
          revision: 1,
        });
        expect(f.manager.getAgentRecoveryRestoration(f.agent.id, offered.actionId)?.status).toBe(
          "lost",
        );
        expect(store.getRestoration(f.agent.id, offered.actionId)?.status).toBe("lost");
        expect(persistedOperation(f.home, offered.actionId)).toMatchObject({
          status: "accepted",
          restoration: "lost",
          restorationError: "Later explicit model intent",
        });
        f.emit({ type: "turn_completed", provider: "codex", turnId: receipt!.nativeTurnId! });
        await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
        expect(f.model()).toBe(modelId);
        expect(f.manager.getAgentRecoveryRestoration(f.agent.id, offered.actionId)?.status).toBe(
          "lost",
        );
        f.manager.prepareForShutdown();
        await f.manager.closeAgent(f.agent.id);
        await f.manager.flushForShutdown();
        const storage = new AgentStorage(join(f.home, "agents"), createTestLogger());
        await storage.initialize();
        expect((await storage.get(f.agent.id))!.config?.model ?? null).toBe(modelId);
        const files = readdirSync(join(f.home, "agents"), { recursive: true }) as string[];
        const file = files.find((path) => path.endsWith(`${f.agent.id}.json`))!;
        expect(
          JSON.parse(readFileSync(join(f.home, "agents", file), "utf8")).config?.model ?? null,
        ).toBe(modelId);
        reopened = new AgentManager({
          clients: {
            codex: {
              ...f.client,
              createSession: async (config) => {
                await f.session.setModel!(config.model ?? null);
                return f.session;
              },
            },
          },
          logger: createTestLogger(),
          paseoHome: f.home,
          registry: storage,
          confirmedRecovery: { now: () => 1000 },
        });
        await ensureAgentLoaded(f.agent.id, {
          agentManager: reopened,
          agentStorage: storage,
          logger: createTestLogger(),
        });
        expect(reopened.getAgentRecoveryRestoration(f.agent.id, offered.actionId)?.status).toBe(
          "lost",
        );
        expect(reopened.getAgentRecoveryPolicy(f.agent.id)).toEqual({
          modelId,
          source: modelId === null ? "provider" : "config",
          revision: 1,
        });
        expect(
          await reopened.confirmAgentRecoveryAction(f.agent.id, offered.actionId),
        ).toMatchObject({
          status: "accepted",
          actionId: offered.actionId,
        });
        expect(f.native.startTurn).toHaveBeenCalledTimes(2);
        next = reopened.streamAgent(f.agent.id, "new input after manual result-write choice");
        expect((await next.next()).value?.type).toBe("turn_started");
        expect(f.native.startTurn).toHaveBeenCalledTimes(3);
        expect(f.model()).toBe(modelId);
        expect(vi.mocked(f.native.startTurn).mock.calls[2][0]).toBe(
          "new input after manual result-write choice",
        );
        expect(
          new ConfirmedRecoveryStore(f.home).getRestoration(f.agent.id, offered.actionId)?.status,
        ).toBe("lost");
      } finally {
        if (reopened) {
          reopened.prepareForShutdown();
          await reopened.closeAgent(f.agent.id);
          await reopened.flushForShutdown();
        }
        await next?.return(undefined);
        await f.close();
      }
    },
  );

  it("R2b F1 dispatches the exact own-key schema physically committed before side effects", async () => {
    const outputSchema = JSON.parse(
      '{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"object","properties":{"prototype":{"type":"boolean"}}},"prototype":{"type":"array","items":[{"properties":{"__proto__":{"type":"number"}}}]}}}',
    );
    const input = " exact private schema input ";
    const options = { outputSchema };
    const f = await setup(input, options);
    try {
      await f.fact();
      const offered = (await f.manager.listAgentRecoveryActions(f.agent.id)).find(
        (row) => row.kind === "once" && row.modelId === "alt",
      )!;
      const assertIntent = () => {
        const row = persistedOperation(f.home, offered.actionId);
        expect(row.status).toBe("intent");
        assert.deepStrictEqual(row.originalInput, { prompt: input, options });
        expect(row.binding.config).toMatchObject({ cwd: f.home, model: "original" });
        expect(row.binding.owner.pid).toBe(process.pid);
        expect(
          new ConfirmedRecoveryStore(f.home).get(f.agent.id, offered.actionId),
        ).not.toHaveProperty("originalInput");
      };
      const interrupt = vi.mocked(f.session.interrupt).getMockImplementation()!;
      vi.mocked(f.session.interrupt).mockImplementation(async () => {
        assertIntent();
        await interrupt();
      });
      const start = vi.mocked(f.native.startTurn).getMockImplementation()!;
      vi.mocked(f.native.startTurn).mockImplementation(async (prompt, runOptions) => {
        assertIntent();
        assert.deepStrictEqual(prompt, input);
        assert.deepStrictEqual(runOptions, options);
        return start(prompt, runOptions);
      });
      const accepted = await f.manager.confirmAgentRecoveryAction(f.agent.id, offered.actionId);
      assert.deepStrictEqual(persistedOperation(f.home, offered.actionId).originalInput, {
        prompt: input,
        options,
      });
      expect(accepted).toMatchObject({ status: "accepted" });
      expect(accepted).not.toHaveProperty("originalInput");
      expect(accepted).not.toHaveProperty("binding");
      assert.deepStrictEqual(persistedOperation(f.home, offered.actionId).originalInput, {
        prompt: input,
        options,
      });
      expect(f.native.startTurn).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  });

  it.each([
    "subclass",
    "changed-prototype",
    "null-prototype",
    "inherited-function",
    "inherited-accessor",
  ])("R2b array repair retains ordinary admission but cannot recover %s options", async (kind) => {
    let invoked = 0;
    const values = ["original provider option"];
    const toJSON = () => {
      invoked++;
      return [];
    };
    if (kind === "subclass") {
      class ProviderArray extends Array<string> {}
      Object.setPrototypeOf(values, ProviderArray.prototype);
    } else if (kind === "null-prototype") {
      Object.setPrototypeOf(values, null);
    } else {
      const prototype = Object.create(Array.prototype);
      if (kind === "inherited-function")
        Object.defineProperty(prototype, "toJSON", { value: toJSON });
      if (kind === "inherited-accessor")
        Object.defineProperty(prototype, "toJSON", {
          get: () => {
            invoked++;
            return toJSON;
          },
        });
      Object.setPrototypeOf(values, prototype);
    }
    const options: AgentRunOptions = { outputSchema: { nested: [values] } };
    let admittedOptions: AgentRunOptions | undefined;
    const accounting = {
      beforeStart: vi.fn(
        async (_agent: unknown, _token: string, nativeOptions: AgentRunOptions | undefined) => {
          // Introduce provider-native options after ordinary admission's structured clone.
          nativeOptions!.outputSchema = options.outputSchema;
          admittedOptions = nativeOptions;
        },
      ),
      afterStart: vi.fn(async () => {}),
      failed: vi.fn(async () => {}),
    };
    const f = await setup("ordinary array input", options, true, {
      invocationAccounting: accounting,
    });
    const recoveryStart = vi.spyOn(f.session, "startRecoveryTurn");
    try {
      expect(f.native.startTurn).toHaveBeenCalledWith("ordinary array input", admittedOptions);
      expect(vi.mocked(f.native.startTurn).mock.calls[0][1]).toBe(admittedOptions);
      expect(admittedOptions!.outputSchema).toBe(options.outputSchema);
      expect(values[0]).toBe("original provider option");
      expect.soft(invoked).toBe(0);
      await f.fact();
      await expect
        .soft(f.manager.listAgentRecoveryActions(f.agent.id))
        .rejects.toThrow("Unsupported recovery input");
      await expect
        .soft(f.manager.listAgentRecoveryActions(f.agent.id))
        .rejects.toThrow("Unsupported recovery input");
      expect.soft(existsSync(join(f.home, "runtime", "confirmed-recovery.json"))).toBe(false);
      expect.soft(existsSync(join(f.home, "runtime", "confirmed-recovery.json.lock"))).toBe(false);
      expect(f.manager.getAgentRecoveryAction(f.agent.id, "never-offered")).toBeNull();
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, "never-offered")).toBeNull();
      expect(f.session.interrupt).not.toHaveBeenCalled();
      expect(f.native.setModel).not.toHaveBeenCalled();
      expect(recoveryStart).not.toHaveBeenCalled();
      expect(f.native.startTurn).toHaveBeenCalledOnce();
      expect(accounting.beforeStart).toHaveBeenCalledOnce();
      expect(f.state().config.model).toBe("original");
      expect(invoked).toBe(0);
    } finally {
      await f.close();
    }
  });

  it("R2b never writes once restoration state for an abandoned fixed operation", async () => {
    const f = await setup();
    const restoration = vi.spyOn(ConfirmedRecoveryStore.prototype, "restoration");
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[2];
      vi.mocked(f.native.setModel!).mockRejectedValueOnce(new Error("fixed model unavailable"));
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toMatchObject(
        { status: "unknown" },
      );
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-1" });
      await vi.waitFor(() => expect(f.native.setModel).toHaveBeenCalledTimes(2));
      expect(restoration).not.toHaveBeenCalled();
      expect(f.manager.getAgentRecoveryRestoration(f.agent.id, action.actionId)).toBeNull();
      expect(f.model()).toBe("original");
    } finally {
      await f.close();
      restoration.mockRestore();
    }
  });

  it("R2b rejects an oversized frozen configuration before publishing an offer", async () => {
    const f = await setup(undefined, undefined, true, {}, "x".repeat(256 * 1024));
    try {
      await f.fact();
      await expect(f.manager.listAgentRecoveryActions(f.agent.id)).rejects.toThrow(
        "Recovery input byte limit",
      );
      expect(f.native.startTurn).toHaveBeenCalledOnce();
      expect(existsSync(join(f.home, "runtime", "confirmed-recovery.json"))).toBe(false);
    } finally {
      await f.close();
    }
  });

  it.each(["write", "fileSync", "rename", "directorySync"] as const)(
    "R2b forbids native recovery mutation after failed intent %s",
    async (stage) => {
      let armed = false;
      const io = {
        ...recoveryFileIO,
        [stage]: (...args: never[]) => {
          if (armed) throw new Error(`intent:${stage}`);
          (recoveryFileIO[stage] as (...values: never[]) => void)(...args);
        },
      };
      const f = await setup(undefined, undefined, true, { confirmedRecovery: { io } });
      try {
        await f.fact();
        const offered = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
        const before = readFileSync(join(f.home, "runtime", "confirmed-recovery.json"), "utf8");
        armed = true;
        await expect(
          f.manager.confirmAgentRecoveryAction(f.agent.id, offered.actionId),
        ).rejects.toThrow(`intent:${stage}`);
        expect(f.session.interrupt).not.toHaveBeenCalled();
        expect(f.native.setModel).not.toHaveBeenCalled();
        expect(f.native.startTurn).toHaveBeenCalledOnce();
        const reopened = new ConfirmedRecoveryStore(f.home);
        expect(reopened.get(f.agent.id, offered.actionId)?.status).toBe(
          stage === "directorySync" ? "unknown" : "offered",
        );
        if (stage !== "directorySync") expect(readFileSync(reopened.path, "utf8")).toBe(before);
      } finally {
        armed = false;
        await f.close();
      }
    },
  );

  it("R2b allows later explicit configuration after ambiguous result persistence", async () => {
    let syncs = 0;
    const f = await setup(undefined, undefined, true, {
      confirmedRecovery: {
        io: {
          ...recoveryFileIO,
          directorySync: (path) => {
            recoveryFileIO.directorySync(path);
            if (++syncs === 3) throw new Error("result directory sync");
          },
        },
      },
    });
    try {
      await f.fact();
      const offered = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      expect(
        await f.manager.confirmAgentRecoveryAction(f.agent.id, offered.actionId),
      ).toMatchObject({ actionId: offered.actionId, status: "unknown" });
      expect(f.native.startTurn).toHaveBeenCalledTimes(2);
      expect(new ConfirmedRecoveryStore(f.home).get(f.agent.id, offered.actionId)?.status).toBe(
        "unknown",
      );
      await expect(f.manager.setAgentModel(f.agent.id, "manual")).resolves.toBeUndefined();
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
      await f.manager.flushForShutdown();
      const physical = new AgentStorage(join(f.home, "agents"), createTestLogger());
      expect((await physical.get(f.agent.id))?.config?.model).toBe("manual");
      expect(f.native.startTurn).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  });

  it.each([
    { kind: "fixed", expectedModel: "alt", restoration: null, blocked: false },
    { kind: "once", expectedModel: "original", restoration: "restored", blocked: false },
    { kind: "default", expectedModel: null, restoration: "restored", blocked: false },
    { kind: "pending", expectedModel: "original", restoration: "pending", blocked: true },
    { kind: "failed", expectedModel: "original", restoration: "failed", blocked: true },
    { kind: "lost", expectedModel: "manual", restoration: "lost", blocked: false },
  ] as const)(
    "R2b physically reloads $kind policy and restoration without replay",
    async ({ kind, expectedModel, restoration, blocked }) => {
      const f = await setup(undefined, undefined, kind !== "default");
      let reopened: AgentManager | undefined;
      let next: AsyncGenerator<AgentStreamEvent> | undefined;
      try {
        if (kind === "default") await f.manager.setAgentModel(f.agent.id, null);
        await f.fact();
        const offered = (await f.manager.listAgentRecoveryActions(f.agent.id)).find(
          (row) => row.kind === (kind === "fixed" ? "fixed" : "once") && row.modelId === "alt",
        )!;
        const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, offered.actionId);
        expect(receipt?.status).toBe("accepted");
        if (kind === "failed") f.availability(false);
        if (kind === "lost") await f.manager.setAgentModel(f.agent.id, "manual");
        if (kind !== "pending") {
          f.emit({ type: "turn_completed", provider: "codex", turnId: receipt!.nativeTurnId! });
          await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
          if (restoration)
            await vi.waitFor(() =>
              expect(
                f.manager.getAgentRecoveryRestoration(f.agent.id, offered.actionId)?.status,
              ).toBe(restoration),
            );
        }
        f.availability(true);
        f.manager.prepareForShutdown();
        await f.manager.closeAgent(f.agent.id);
        await f.manager.flushForShutdown();
        if (blocked)
          expect(
            new ConfirmedRecoveryStore(f.home).getRestoration(f.agent.id, offered.actionId)?.status,
          ).toBe(kind);
        const storage = new AgentStorage(join(f.home, "agents"), createTestLogger());
        await storage.initialize();
        const stored = (await storage.get(f.agent.id))!;
        expect(stored.config?.model ?? null).toBe(expectedModel);
        const files = readdirSync(join(f.home, "agents"), { recursive: true }) as string[];
        const file = files.find((path) => path.endsWith(`${f.agent.id}.json`))!;
        const physicalPath = join(f.home, "agents", file);
        expect(JSON.parse(readFileSync(physicalPath, "utf8")).config?.model ?? null).toBe(
          expectedModel,
        );
        expect(statSync(physicalPath).mode & 0o777).toBe(0o600);
        expect(statSync(join(f.home, "agents")).mode & 0o777).toBe(0o700);
        const client: AgentClient = {
          ...f.client,
          createSession: async (config) => {
            await f.session.setModel!(config.model ?? null);
            return f.session;
          },
        };
        reopened = new AgentManager({
          clients: { codex: client },
          logger: createTestLogger(),
          paseoHome: f.home,
          registry: storage,
          confirmedRecovery: { now: () => 1000 },
        });
        await ensureAgentLoaded(f.agent.id, {
          agentManager: reopened,
          agentStorage: storage,
          logger: createTestLogger(),
        });
        const policy = reopened.getAgentRecoveryPolicy(f.agent.id);
        expect(policy.modelId).toBe(expectedModel);
        if (kind === "fixed")
          expect(policy).toEqual({
            modelId: "alt",
            source: "recovery-fixed",
            revision: 1,
          });
        expect(reopened.getAgentRecoveryAction(f.agent.id, offered.actionId)?.actionId).toBe(
          offered.actionId,
        );
        expect(await reopened.listAgentRecoveryActions(f.agent.id)).toEqual([]);
        expect(
          await reopened.confirmAgentRecoveryAction(f.agent.id, offered.actionId),
        ).toMatchObject({ status: "accepted" });
        expect(f.native.startTurn).toHaveBeenCalledTimes(2);
        next = reopened.streamAgent(f.agent.id, "next input, never original replay");
        if (blocked) {
          await expect(next.next()).rejects.toThrow("requires an explicit model choice");
          expect(f.native.startTurn).toHaveBeenCalledTimes(2);
          expect(reopened.getAgentRecoveryRestoration(f.agent.id, offered.actionId)?.status).toBe(
            kind,
          );
        } else {
          expect((await next.next()).value?.type).toBe("turn_started");
          expect(f.native.startTurn).toHaveBeenCalledTimes(3);
          expect(f.model()).toBe(expectedModel);
          expect(vi.mocked(f.native.startTurn).mock.calls[2][0]).toBe(
            "next input, never original replay",
          );
        }
      } finally {
        if (reopened) {
          reopened.prepareForShutdown();
          await reopened.closeAgent(f.agent.id);
          await reopened.flushForShutdown();
        }
        await next?.return(undefined);
        await f.close();
      }
    },
  );

  it("R2b durably freezes config/features/owner before interrupt and separates once restoration", async () => {
    const f = await setup();
    try {
      await f.fact();
      const offered = (await f.manager.listAgentRecoveryActions(f.agent.id)).find(
        (candidate) => candidate.kind === "once" && candidate.modelId === "alt",
      )!;
      const originalInterrupt = vi.mocked(f.session.interrupt).getMockImplementation()!;
      vi.mocked(f.session.interrupt).mockImplementation(async () => {
        const intent = persistedOperation(f.home, offered.actionId);
        expect(intent.status).toBe("intent");
        expect(intent.binding.config).toMatchObject({ model: "original", cwd: f.home });
        expect(intent.binding.owner.pid).toBe(process.pid);
        expect(intent.binding.features.values).toEqual([]);
        expect(intent.restoration).toBe("pending");
        await originalInterrupt();
      });
      const accepted = await f.manager.confirmAgentRecoveryAction(f.agent.id, offered.actionId);
      expect(accepted).toMatchObject({ status: "accepted" });
      expect(f.manager.getAgentRecoveryRestoration(f.agent.id, offered.actionId)).toEqual({
        status: "pending",
      });
      f.emit({ type: "turn_completed", provider: "codex", turnId: accepted!.nativeTurnId! });
      await vi.waitFor(() =>
        expect(f.manager.getAgentRecoveryRestoration(f.agent.id, offered.actionId)).toEqual({
          status: "restored",
        }),
      );
      expect(persistedOperation(f.home, offered.actionId).restoration).toBe("restored");
      expect(f.model()).toBe("original");
      expect(f.manager.getAgentRecoveryAction(f.agent.id, offered.actionId)).not.toHaveProperty(
        "binding",
      );
    } finally {
      await f.close();
    }
  });

  it("R2b rejects oversized recovery input before offering while ordinary admission still runs", async () => {
    const input = "x".repeat(256 * 1024);
    const f = await setup(input);
    try {
      expect(f.native.startTurn).toHaveBeenCalledWith(input, undefined);
      await f.fact();
      await expect(f.manager.listAgentRecoveryActions(f.agent.id)).rejects.toThrow(
        "Recovery input byte limit",
      );
      expect(existsSync(join(f.home, "runtime", "confirmed-recovery.json"))).toBe(false);
      expect(f.session.interrupt).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it("R2b nonserializable ordinary options retain original admission but cannot offer recovery", async () => {
    const options = { outputSchema: { custom: () => "ordinary-provider-value" } };
    const f = await setup("ordinary input", options);
    try {
      expect(f.native.startTurn).toHaveBeenCalledWith("ordinary input", options);
      await f.fact();
      await expect(f.manager.listAgentRecoveryActions(f.agent.id)).rejects.toThrow(
        "Unsupported recovery input",
      );
      expect(f.session.interrupt).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it("two initial concurrent lists publish one durable action family", async () => {
    const f = await setup();
    const gates = concurrentCatalogs(f.client);
    const listings: Promise<unknown>[] = [];
    try {
      await f.fact();
      listings.push(f.manager.listAgentRecoveryActions(f.agent.id));
      await gates[0].entered.promise;
      listings.push(f.manager.listAgentRecoveryActions(f.agent.id));
      await gates[1].entered.promise;
      gates[1].release.resolve();
      const published = await listings[1];
      const store = new ConfirmedRecoveryStore(f.home);
      const before = readFileSync(store.path, "utf8");
      gates[0].release.resolve();
      expect(await listings[0]).toEqual(published);
      expect(readFileSync(store.path, "utf8")).toBe(before);
      const rows = RecoveryStoreSchema.parse(JSON.parse(before)).operations;
      expect(rows).toHaveLength(5);
      expect(new Set(rows.map((row) => row.actionId)).size).toBe(rows.length);
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual(published);
      expect(f.native.startTurn).toHaveBeenCalledOnce();
      expect(f.native.setModel).not.toHaveBeenCalled();
      expect(f.session.interrupt).not.toHaveBeenCalled();
    } finally {
      gates.forEach((gate) => gate.release.resolve());
      await Promise.allSettled(listings);
      await f.close();
    }
  });

  it("a late list after wait cannot republish claimed or expired identities", async () => {
    const f = await setup();
    const gates = concurrentCatalogs(f.client);
    const listings: Promise<unknown>[] = [];
    try {
      await f.fact();
      const first = f.manager.listAgentRecoveryActions(f.agent.id);
      listings.push(first);
      await gates[0].entered.promise;
      const late = f.manager.listAgentRecoveryActions(f.agent.id);
      listings.push(late);
      await gates[1].entered.promise;
      gates[0].release.resolve();
      const actions = await first;
      const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, actions[0].actionId);
      expect(receipt).toMatchObject({ status: "waiting" });
      const store = new ConfirmedRecoveryStore(f.home);
      const claimed = readFileSync(store.path, "utf8");
      gates[1].release.resolve();
      expect(await late).toEqual([]);
      expect(readFileSync(store.path, "utf8")).toBe(claimed);
      const rows = RecoveryStoreSchema.parse(JSON.parse(claimed)).operations;
      expect(rows).toHaveLength(actions.length);
      expect(rows.map((row) => row.status)).toEqual([
        "waiting",
        "expired",
        "expired",
        "expired",
        "expired",
      ]);
      expect(f.manager.getAgentRecoveryAction(f.agent.id, actions[0].actionId)).toEqual(receipt);
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual([]);
      expect(
        await f.manager.confirmAgentRecoveryAction(f.agent.id, actions[1].actionId),
      ).toMatchObject({ status: "expired" });
      expect(f.native.startTurn).toHaveBeenCalledOnce();
      expect(f.native.setModel).not.toHaveBeenCalled();
      expect(f.session.interrupt).not.toHaveBeenCalled();
    } finally {
      gates.forEach((gate) => gate.release.resolve());
      await Promise.allSettled(listings);
      await f.close();
    }
  });

  it("overlapping changed metadata cannot overwrite the first published catalog snapshot", async () => {
    const f = await setup();
    const changed = {
      models: [{ provider: "codex" as const, id: "alt", label: "Changed semantics" }],
      modes: [],
    };
    const gates = concurrentCatalogs(f.client, [
      [{ provider: "codex", id: "alt", label: "Original semantics" }],
      changed.models,
    ]);
    const listings: Promise<unknown>[] = [];
    try {
      await f.fact();
      const first = f.manager.listAgentRecoveryActions(f.agent.id);
      listings.push(first);
      await gates[0].entered.promise;
      const late = f.manager.listAgentRecoveryActions(f.agent.id);
      listings.push(late);
      await gates[1].entered.promise;
      gates[0].release.resolve();
      const actions = await first;
      gates[1].release.resolve();
      expect(await late).toEqual(actions);
      vi.mocked(f.client.fetchCatalog).mockResolvedValue(changed);
      expect(
        await f.manager.confirmAgentRecoveryAction(f.agent.id, actions[1].actionId),
      ).toMatchObject({ status: "expired" });
      expect(f.native.startTurn).toHaveBeenCalledOnce();
      expect(f.native.setModel).not.toHaveBeenCalled();
      expect(f.session.interrupt).not.toHaveBeenCalled();
    } finally {
      gates.forEach((gate) => gate.release.resolve());
      await Promise.allSettled(listings);
      await f.close();
    }
  });

  it("failed initial persistence leaves no publication and retries the paired catalog and actions", async () => {
    const f = await setup();
    const store = new ConfirmedRecoveryStore(f.home);
    try {
      await f.fact();
      mkdirSync(join(f.home, "runtime"), { recursive: true, mode: 0o700 });
      writeFileSync(`${store.path}.lock`, "", { flag: "wx", mode: 0o600 });
      await expect(f.manager.listAgentRecoveryActions(f.agent.id)).rejects.toThrow();
      expect(existsSync(store.path)).toBe(false);
      await expect(f.manager.listAgentRecoveryActions(f.agent.id)).rejects.toThrow();
      expect(existsSync(store.path)).toBe(false);
      rmSync(`${store.path}.lock`);
      const fresh = {
        models: [{ provider: "codex" as const, id: "manual", label: "Fresh publication" }],
        modes: [],
      };
      vi.spyOn(f.client, "fetchCatalog").mockResolvedValue(fresh);
      const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
      expect(actions.map(({ kind, modelId }) => ({ kind, modelId }))).toEqual([
        { kind: "wait", modelId: null },
        { kind: "once", modelId: "manual" },
        { kind: "fixed", modelId: "manual" },
      ]);
      const rows = RecoveryStoreSchema.parse(
        JSON.parse(readFileSync(store.path, "utf8")),
      ).operations;
      expect(rows).toEqual(actions);
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual(actions);
      vi.mocked(f.client.fetchCatalog).mockResolvedValue({
        models: [{ ...fresh.models[0], label: "Fresh but now stale" }],
        modes: [],
      });
      expect(
        await f.manager.confirmAgentRecoveryAction(f.agent.id, actions[1].actionId),
      ).toMatchObject({ status: "expired" });
      expect(f.native.startTurn).toHaveBeenCalledOnce();
      expect(f.native.setModel).not.toHaveBeenCalled();
      expect(f.session.interrupt).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
});

describe("confirmed recovery through actual AgentManager", () => {
  it("unsupported native proof fails closed while wait-only remains valid", async () => {
    const f = await setup();
    try {
      await f.fact();
      f.session.startRecoveryTurn = undefined;
      const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
      expect(
        await f.manager.confirmAgentRecoveryAction(f.agent.id, actions[0].actionId),
      ).toMatchObject({ status: "waiting" });
      expect(f.native.startTurn).toHaveBeenCalledOnce();
      expect(f.native.setModel).not.toHaveBeenCalled();
      expect(f.session.interrupt).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
    let intentBoundary: ReturnType<typeof persistedOperation> | undefined;
    const other = await setup(undefined, undefined, true, {
      confirmedRecovery: {
        now: () => 1000,
        io: {
          ...recoveryFileIO,
          write: (path, data) => {
            const intent = RecoveryStoreSchema.parse(JSON.parse(data)).operations.find(
              (row) => row.status === "intent",
            );
            if (intent) {
              intentBoundary = intent;
              other.session.startRecoveryTurn = undefined;
              const destination = process.env.SPEC01_EVIDENCE;
              if (destination) {
                mkdirSync(destination, { recursive: true, mode: 0o700 });
                writeFileSync(join(destination, "postclaim-intent-write.json"), data, {
                  flag: "wx",
                  mode: 0o600,
                });
              }
            }
            recoveryFileIO.write(path, data);
          },
        },
      },
    });
    try {
      await other.fact();
      const actions = await other.manager.listAgentRecoveryActions(other.agent.id);
      expect(
        await other.manager.confirmAgentRecoveryAction(other.agent.id, actions[1].actionId),
      ).toMatchObject({ status: "unknown" });
      expect(other.native.startTurn).toHaveBeenCalledOnce();
      expect(other.native.setModel).not.toHaveBeenCalled();
      expect(other.session.interrupt).not.toHaveBeenCalled();
      expect(intentBoundary).toMatchObject({
        actionId: actions[1].actionId,
        kind: "once",
        status: "intent",
        originalInput: { prompt: "immutable original input" },
        restoration: "pending",
      });
      expect(persistedOperation(other.home, actions[1].actionId)).toMatchObject({
        status: "unknown",
        restoration: "pending",
      });
    } finally {
      await other.close();
    }
  });
  it.each(["", " ", "turn-1"])(
    "never publishes native acceptance for an invalid or reused turn ID %j",
    async (turnId) => {
      const f = await setup();
      const starts: string[] = [];
      const unsubscribe = f.manager.subscribe((event) => {
        if (event.type === "agent_stream" && event.event.type === "turn_started")
          starts.push(event.event.turnId!);
      });
      try {
        await f.fact();
        const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
        vi.mocked(f.native.startTurn).mockResolvedValueOnce({ turnId });
        expect(
          await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId),
        ).toMatchObject({ status: "unknown" });
        expect(starts).toEqual([]);
      } finally {
        unsubscribe();
        await f.close();
      }
    },
  );

  it("a model request during native start wins before post-start accounting and acceptance", async () => {
    const gate = deferred();
    const entered = deferred();
    const accounting = {
      beforeStart: vi.fn(async () => {}),
      afterStart: vi.fn(async () => {}),
      failed: vi.fn(async () => {}),
    };
    const f = await setup(undefined, undefined, true, { invocationAccounting: accounting });
    let confirmation: Promise<unknown> | undefined;
    let manual: Promise<unknown> | undefined;
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      const start = vi.mocked(f.native.startTurn).getMockImplementation()!;
      vi.mocked(f.native.startTurn).mockImplementationOnce(async (prompt, options) => {
        entered.resolve();
        await gate.promise;
        return start(prompt, options);
      });
      confirmation = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      await entered.promise;
      manual = f.manager.setAgentModel(f.agent.id, "manual");
      gate.resolve();
      expect(await confirmation).toMatchObject({ status: "unknown" });
      await manual;
      expect(accounting.afterStart).toHaveBeenCalledOnce();
      expect(f.state().config.model).toBe("manual");
    } finally {
      gate.resolve();
      await confirmation;
      await manual;
      await f.close();
    }
  });

  it("does not restore through a provider that became unavailable after once acceptance", async () => {
    const f = await setup();
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      f.availability(false);
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
      await f.manager.flushForShutdown();
      expect(f.native.setModel).toHaveBeenCalledOnce();
      expect(f.state().config.model).toBe("original");
    } finally {
      await f.close();
    }
  });

  it("rechecks the request after isAvailable before fetching a catalog after progress", async () => {
    const f = await setup();
    const gate = deferred();
    let listing: Promise<unknown> | undefined;
    try {
      await f.fact();
      const fetch = vi.spyOn(f.client, "fetchCatalog");
      const entered = deferred();
      vi.spyOn(f.client, "isAvailable").mockImplementationOnce(async () => {
        entered.resolve();
        await gate.promise;
        return true;
      });
      listing = f.manager.listAgentRecoveryActions(f.agent.id);
      await entered.promise;
      f.emit({
        type: "timeline",
        provider: "codex",
        turnId: "turn-1",
        item: { type: "assistant_message", text: "progress during availability" },
      });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      gate.resolve();
      expect(await listing).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      await listing;
      await f.close();
    }
  });

  it.each(["baseline", "beforeStart", "afterStart"] as const)(
    "rejects a catalog removed during awaited %s before the next recovery side effect",
    async (boundary) => {
      const gate = deferred();
      const accounting = {
        beforeStart: vi.fn(async () => {}),
        afterStart: vi.fn(async () => {}),
        failed: vi.fn(async () => {}),
      };
      const capture = {
        captureBaseline: vi.fn(async () => ({ repositories: [] })),
        captureChanges: vi.fn(async () => ({ repositories: [] })),
      };
      const f = await setup(undefined, undefined, true, {
        invocationAccounting: accounting,
        turnGitChangeCapture: capture,
      });
      let confirmation: Promise<unknown> | undefined;
      try {
        await f.fact();
        const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
        if (boundary === "baseline")
          capture.captureBaseline.mockImplementationOnce(async () => {
            await gate.promise;
            return { repositories: [] };
          });
        if (boundary === "beforeStart")
          accounting.beforeStart.mockImplementationOnce(() => gate.promise);
        if (boundary === "afterStart")
          accounting.afterStart.mockImplementationOnce(() => gate.promise);
        confirmation = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
        const calls = boundary === "baseline" ? capture.captureBaseline : accounting[boundary];
        await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(2));
        f.catalog(["original"]);
        gate.resolve();
        expect(await confirmation).toMatchObject({ status: "unknown" });
        if (boundary !== "afterStart") expect(f.native.startTurn).toHaveBeenCalledOnce();
        if (boundary === "baseline") expect(accounting.beforeStart).toHaveBeenCalledOnce();
        expect(f.state().config.model).toBe("original");
      } finally {
        gate.resolve();
        await confirmation;
        await f.close();
      }
    },
  );

  it("rejects changed catalog metadata for an already offered model ID", async () => {
    const f = await setup();
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      vi.spyOn(f.client, "fetchCatalog").mockResolvedValue({
        models: [{ provider: "codex", id: "alt", label: "Changed semantics" }],
        modes: [],
      });
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toMatchObject(
        { status: "expired" },
      );
      expect(f.session.interrupt).not.toHaveBeenCalled();
      expect(f.native.setModel).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });

  it("retains canonical acceptance without committing fixed policy when manual selection arrives during snapshot persistence", async () => {
    const f = await setup();
    const gate = deferred();
    let confirmation: Promise<unknown> | undefined;
    let manual: Promise<unknown> | undefined;
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[2];
      const apply = f.storage.applySnapshot.bind(f.storage);
      let staged = false;
      vi.spyOn(f.storage, "applySnapshot").mockImplementation(async (agent, options) => {
        if (agent.config.model === "alt") {
          staged = true;
          await gate.promise;
        }
        await apply(agent, options);
      });
      confirmation = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      await vi.waitFor(() => expect(staged).toBe(true));
      manual = f.manager.setAgentModel(f.agent.id, "manual");
      expect(f.state().config.model).toBe("original");
      gate.resolve();
      expect(await confirmation).toMatchObject({
        status: "accepted",
        nativeTurnId: "turn-2",
        error: expect.any(String),
      });
      await manual;
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toMatchObject(
        { status: "accepted", nativeTurnId: "turn-2" },
      );
      expect(f.native.startTurn).toHaveBeenCalledTimes(2);
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
      await f.manager.flushForShutdown();
      expect(f.state().config.model).toBe("manual");
      expect((await f.storage.get(f.agent.id))?.config?.model).toBe("manual");
    } finally {
      gate.resolve();
      await confirmation;
      await manual;
      await f.close();
    }
  });

  it.each(["mode", "thinking", "feature"] as const)(
    "a requested %s change wins before an awaited recovery model can start a turn",
    async (change) => {
      const f = await setup();
      const gate = deferred();
      const configGate = deferred();
      let confirmation: Promise<unknown> | undefined;
      let mutation: Promise<unknown> | undefined;
      try {
        await f.fact();
        const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
        vi.mocked(f.native.setModel!).mockImplementationOnce(() => gate.promise);
        confirmation = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
        await vi.waitFor(() => expect(f.native.setModel).toHaveBeenCalledOnce());
        vi.spyOn(f.session, "setMode").mockImplementation(() => configGate.promise);
        vi.mocked(f.native.setThinkingOption!).mockImplementation(() => configGate.promise);
        vi.mocked(f.native.setFeature!).mockImplementation(() => configGate.promise);
        if (change === "mode") mutation = f.manager.setAgentMode(f.agent.id, "new-mode");
        if (change === "thinking") mutation = f.manager.setAgentThinkingOption(f.agent.id, "deep");
        if (change === "feature") mutation = f.manager.setAgentFeature(f.agent.id, "feature", true);
        expect(f.session.setMode).not.toHaveBeenCalled();
        expect(f.native.setThinkingOption).not.toHaveBeenCalled();
        expect(f.native.setFeature).not.toHaveBeenCalled();
        gate.resolve();
        expect(await confirmation).toMatchObject({ status: "unknown" });
        configGate.resolve();
        await mutation;
        expect(f.native.startTurn).toHaveBeenCalledOnce();
      } finally {
        gate.resolve();
        configGate.resolve();
        await confirmation;
        await mutation;
        await f.close();
      }
    },
  );

  it.each(["nonselectable", "duplicate", "empty", "foreign", "no-switch"] as const)(
    "does not present invalid catalog choice %s",
    async (kind) => {
      const f = await setup();
      try {
        await f.fact();
        if (kind === "no-switch") f.session.setModel = undefined;
        const model = { provider: "codex" as const, id: "alt", label: "Alternative" };
        let models: AgentModelDefinition[] = [model];
        if (kind === "nonselectable") models = [{ ...model, isSelectable: false }];
        if (kind === "duplicate") models = [model, { ...model, label: "Inconsistent" }];
        if (kind === "empty") models = [{ ...model, id: " " }];
        if (kind === "foreign") models = [{ ...model, provider: "claude" }];
        vi.spyOn(f.client, "fetchCatalog").mockResolvedValue({ models, modes: [] });
        expect((await f.manager.listAgentRecoveryActions(f.agent.id)).map((a) => a.kind)).toEqual([
          "wait",
        ]);
      } finally {
        await f.close();
      }
    },
  );

  it("retires a catalog read when a config request arrives during isAvailable", async () => {
    const f = await setup();
    const gate = deferred();
    let listing: Promise<unknown> | undefined;
    try {
      await f.fact();
      const fetch = vi.spyOn(f.client, "fetchCatalog");
      vi.spyOn(f.client, "isAvailable").mockImplementationOnce(async () => {
        await gate.promise;
        return true;
      });
      listing = f.manager.listAgentRecoveryActions(f.agent.id);
      await vi.waitFor(() => expect(f.client.isAvailable).toHaveBeenCalled());
      await f.manager.setAgentMode(f.agent.id, "new-mode");
      gate.resolve();
      expect(await listing).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      await listing;
      await f.close();
    }
  });

  it("retires an already consumed wait on substantive owned progress", async () => {
    const f = await setup();
    try {
      await f.fact();
      const wait = (await f.manager.listAgentRecoveryActions(f.agent.id))[0];
      await f.manager.confirmAgentRecoveryAction(f.agent.id, wait.actionId);
      f.emit({
        type: "timeline",
        provider: "codex",
        turnId: "turn-1",
        item: { type: "assistant_message", text: "progress after wait" },
      });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      expect(f.manager.getAgentRecoveryAction(f.agent.id, wait.actionId)).toMatchObject({
        status: "expired",
      });
    } finally {
      await f.close();
    }
  });

  it("retires wait on matching failed terminal without native side effects or replay", async () => {
    const f = await setup();
    try {
      await f.fact();
      const wait = (await f.manager.listAgentRecoveryActions(f.agent.id))[0];
      f.emit({ type: "turn_failed", provider: "codex", turnId: "turn-1", error: "capacity" });
      await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
      expect(
        (await f.manager.listAgentRecoveryActions(f.agent.id)).map((a) => a.kind),
      ).not.toContain("wait");
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, wait.actionId)).toMatchObject({
        status: "expired",
      });
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, wait.actionId)).toMatchObject({
        status: "expired",
      });
      expect(f.native.setModel).not.toHaveBeenCalled();
      expect(f.session.interrupt).not.toHaveBeenCalled();
      expect(f.native.startTurn).toHaveBeenCalledOnce();
    } finally {
      await f.close();
    }
  });

  it("wait consumes the owned offer once and remains truthful after completion", async () => {
    const f = await setup();
    try {
      await f.fact();
      const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
      const wait = actions[0];
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, wait.actionId)).toMatchObject({
        status: "waiting",
        turnId: "turn-1",
      });
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, wait.actionId)).toMatchObject({
        status: "waiting",
        turnId: "turn-1",
      });
      expect(
        await f.manager.confirmAgentRecoveryAction(f.agent.id, actions[1].actionId),
      ).toMatchObject({ status: "expired" });
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-1" });
      await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
      expect(f.manager.getAgentRecoveryAction(f.agent.id, wait.actionId)).toMatchObject({
        status: "expired",
      });
      expect(f.native.setModel).not.toHaveBeenCalled();
      expect(f.session.interrupt).not.toHaveBeenCalled();
      expect(f.native.startTurn).toHaveBeenCalledOnce();
    } finally {
      await f.close();
    }
  });

  it("provider default is null policy and restores null rather than the observed runtime model", async () => {
    const f = await setup(undefined, undefined, false);
    try {
      await f.manager.setAgentModel(f.agent.id, null);
      f.emit({
        type: "model_changed",
        provider: "codex",
        runtimeInfo: { provider: "codex", sessionId: "session", model: "original" },
      });
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id)).find(
        (a) => a.kind === "once" && a.modelId === "alt",
      )!;
      expect(action.policy).toMatchObject({ modelId: null, source: "provider" });
      await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await vi.waitFor(() => expect(f.native.setModel).toHaveBeenLastCalledWith(null));
      expect(f.state().config.model).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  it("does not leak an awaited once model mutation into input that invalidated confirmation", async () => {
    const f = await setup();
    const gate = deferred();
    const setModel = vi.mocked(f.native.setModel!).getMockImplementation()!;
    let confirmation: Promise<unknown> | undefined;
    let newInput: Promise<AsyncGenerator<AgentStreamEvent>> | undefined;
    let stream: AsyncGenerator<AgentStreamEvent> | undefined;
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      vi.mocked(f.native.setModel!).mockImplementationOnce(async (model) => {
        await gate.promise;
        await setModel(model);
      });
      confirmation = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      await vi.waitFor(() => expect(f.native.setModel).toHaveBeenCalledOnce());
      newInput = f.manager.replaceAgentRun(f.agent.id, "later input");
      gate.resolve();
      expect(await confirmation).toMatchObject({ status: "unknown" });
      stream = await newInput;
      await stream.next();
      expect(f.model()).toBe("original");
      expect(f.native.startTurn).toHaveBeenCalledTimes(2);
      expect(f.native.startTurn).toHaveBeenLastCalledWith("later input", undefined);
    } finally {
      gate.resolve();
      await confirmation;
      await newInput;
      await stream?.return(undefined);
      await f.close();
    }
  });
  it("restores a provider-default once selection even after runtime info reports the temporary model", async () => {
    const f = await setup(undefined, undefined, false);
    try {
      await f.manager.setAgentModel(f.agent.id, null);
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id)).find(
        (a) => a.kind === "once" && a.modelId === "alt",
      )!;
      expect(action.policy).toMatchObject({ modelId: null, source: "provider" });
      await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      f.emit({
        type: "model_changed",
        provider: "codex",
        runtimeInfo: {
          provider: "codex",
          sessionId: "session",
          model: "alt",
        },
      });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await vi.waitFor(() => expect(f.model()).toBeNull());
      expect(f.state().config.model).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  it("rechecks actual catalog availability after awaited model mutation before native replacement", async () => {
    const f = await setup();
    const gate = deferred();
    let pending: Promise<unknown> | undefined;
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      vi.mocked(f.native.setModel!).mockImplementationOnce(() => gate.promise);
      pending = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      await vi.waitFor(() => expect(f.native.setModel).toHaveBeenCalledOnce());
      f.catalog(["original"]);
      gate.resolve();
      expect(await pending).toMatchObject({ status: "unknown" });
      expect(f.native.startTurn).toHaveBeenCalledOnce();
    } finally {
      gate.resolve();
      await pending;
      await f.close();
    }
  });
  it("freezes the original native input and resource options independently of caller mutation", async () => {
    const input: AgentPromptInput = [{ type: "text", text: "original structured input" }];
    const options: AgentRunOptions = {
      resumeFrom: {
        provider: "codex",
        sessionId: "resource",
        metadata: { actor: "original" },
      },
    };
    const frozen = structuredClone({ input, options });
    const f = await setup(input, options);
    try {
      input[0] = { type: "text", text: "mutated caller input" };
      options.resumeFrom!.metadata!.actor = "mutated actor";
      expect(f.native.startTurn).toHaveBeenLastCalledWith(frozen.input, frozen.options);
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      expect(f.native.startTurn).toHaveBeenLastCalledWith(frozen.input, frozen.options);
    } finally {
      await f.close();
    }
  });
  it.each([
    { provider: "claude", code: "serverOverloaded" },
    { provider: "codex", code: "made-up-capacity" },
    { provider: "codex", code: "rateLimitExceeded" },
  ] as const)("rejects untrustworthy native fact $provider/$code", async ({ provider, code }) => {
    const f = await setup();
    try {
      f.emit({
        type: "timeline",
        provider,
        turnId: "turn-1",
        providerWait: { subtype: "capacity", code },
        item: { type: "error", message: "not trustworthy capacity" },
      });
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it.each(["unavailable", "removed", "policy"] as const)(
    "does not mutate when %s changes after offer",
    async (change) => {
      const f = await setup();
      try {
        await f.fact();
        const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
        if (change === "unavailable") f.availability(false);
        if (change === "removed") f.catalog(["original", "manual"]);
        if (change === "policy") f.state().config.modeId = "new-mode";
        expect(
          await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId),
        ).toMatchObject({ status: "expired" });
        expect(f.native.setModel).not.toHaveBeenCalled();
        expect(f.native.startTurn).toHaveBeenCalledOnce();
      } finally {
        await f.close();
      }
    },
  );

  it("restores once-only selection on explicit matching cancellation", async () => {
    const f = await setup();
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      expect(f.model()).toBe("alt");
      await f.manager.cancelAgentRun(f.agent.id);
      await vi.waitFor(() => expect(f.model()).toBe("original"));
      expect(f.state().config.model).toBe("original");
    } finally {
      await f.close();
    }
  });

  it("restores a once-only override before later replacement input reaches native execution", async () => {
    const f = await setup();
    let replacement: AsyncGenerator<AgentStreamEvent> | undefined;
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      vi.mocked(f.native.startTurn).mockImplementationOnce(async () => {
        expect(f.model()).toBe("original");
        return { turnId: "turn-3" };
      });
      replacement = await f.manager.replaceAgentRun(f.agent.id, "later input");
      await replacement.next();
      expect(f.state().config.model).toBe("original");
    } finally {
      await replacement?.return(undefined);
      await f.close();
    }
  });

  it("offers nothing for silence or foreign facts, and stable owned actions for native capacity", async () => {
    const f = await setup();
    try {
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual([]);
      f.emit({
        type: "timeline",
        provider: "codex",
        turnId: "foreign",
        providerWait: { subtype: "capacity", code: "serverOverloaded" },
        item: { type: "error", message: "foreign" },
      });
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual([]);
      await f.fact();
      const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
      expect(actions).toHaveLength(5);
      expect(actions.map((action) => action.kind)).toEqual([
        "wait",
        "once",
        "fixed",
        "once",
        "fixed",
      ]);
      expect(actions[1]).toMatchObject({
        agentId: f.agent.id,
        turnId: "turn-1",
        kind: "once",
        modelId: "alt",
        policy: { modelId: "original", source: "config" },
        status: "offered",
      });
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual(actions);
    } finally {
      await f.close();
    }
  });

  it("persists intent before any mutation, accepts only one double confirmation, and restores once on matching terminal", async () => {
    const f = await setup();
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      vi.mocked(f.native.setModel!).mockImplementation(async () => {
        const path = join(f.home, "runtime", "confirmed-recovery.json");
        expect(persistedOperation(f.home, action.actionId).status).toBe("intent");
        expect(statSync(path).mode & 0o777).toBe(0o600);
      });
      const [a, b] = await Promise.all([
        f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId),
        f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId),
      ]);
      expect(a).toMatchObject({ status: "accepted", nativeTurnId: "turn-2" });
      expect(b).toMatchObject({ status: "accepted", nativeTurnId: "turn-2" });
      expect(f.native.startTurn).toHaveBeenCalledTimes(2);
      expect(f.native.startTurn).toHaveBeenLastCalledWith("immutable original input", undefined);
      expect(f.state().config.model).toBe("original");
      vi.mocked(f.native.setModel!).mockImplementation(async () => {});
      f.emit({ type: "turn_completed", provider: "codex", turnId: "foreign" });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      expect(f.native.setModel).toHaveBeenCalledTimes(1);
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await vi.waitFor(() => expect(f.native.setModel).toHaveBeenLastCalledWith("original"));
      expect(f.state().config.model).toBe("original");
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toMatchObject(
        {
          status: "accepted",
          nativeTurnId: "turn-2",
        },
      );
      expect(f.native.startTurn).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  });

  it("keeps a fixed choice permanently with recovery provenance", async () => {
    const f = await setup();
    try {
      await f.fact("limit");
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[2];
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toMatchObject(
        {
          status: "accepted",
          nativeTurnId: "turn-2",
        },
      );
      expect(f.state().config.model).toBe("alt");
      expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toMatchObject({
        modelId: "alt",
        source: "recovery-fixed",
      });
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      expect(f.native.setModel).toHaveBeenCalledTimes(1);
      expect(f.state().config.model).toBe("alt");
    } finally {
      await f.close();
    }
  });

  it("restores no override after a later explicit model choice", async () => {
    const f = await setup();
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      await f.manager.setAgentModel(f.agent.id, "manual");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await f.manager.listAgentRecoveryActions(f.agent.id);
      expect(f.native.setModel).toHaveBeenLastCalledWith("manual");
      expect(f.state().config.model).toBe("manual");
    } finally {
      await f.close();
    }
  });

  it.each(["model", "cancel", "input", "delete"] as const)(
    "expires confirmation when %s is requested during awaited native model mutation",
    async (change) => {
      const f = await setup();
      const gate = deferred();
      let pending: Promise<unknown> | undefined;
      let mutation: Promise<unknown> | undefined;
      try {
        await f.fact();
        const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
        vi.mocked(f.native.setModel!).mockImplementationOnce(() => gate.promise);
        pending = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
        await vi.waitFor(() => expect(f.native.setModel).toHaveBeenCalledOnce());
        if (change === "model") mutation = f.manager.setAgentModel(f.agent.id, "manual");
        if (change === "cancel") mutation = f.manager.cancelAgentRun(f.agent.id);
        if (change === "input") {
          mutation = f.manager.replaceAgentRun(f.agent.id, "new input").then(async (stream) => {
            await stream.next();
            return stream.return(undefined);
          });
        }
        if (change === "delete") mutation = f.manager.closeAgent(f.agent.id);
        gate.resolve();
        expect(await pending).toMatchObject({ status: "unknown" });
        await mutation;
        const calls = vi.mocked(f.native.startTurn).mock.calls.map(([prompt]) => prompt);
        expect(calls.filter((prompt) => prompt === "immutable original input")).toHaveLength(1);
        if (change === "model") expect(f.state().config.model).toBe("manual");
      } finally {
        gate.resolve();
        await pending;
        await mutation;
        await f.close();
      }
    },
  );

  it("retains only owned recoverable failed input while expiring completion and TTL", async () => {
    const f = await setup();
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      f.emit({ type: "turn_failed", provider: "codex", turnId: "turn-1", error: "capacity" });
      await vi.waitFor(() => expect(f.state().activeTurnId).toBeNull());
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toMatchObject(
        {
          status: "accepted",
          nativeTurnId: "turn-2",
        },
      );
      expect(f.native.startTurn).toHaveBeenLastCalledWith("immutable original input", undefined);
    } finally {
      await f.close();
    }
    const g = await setup();
    try {
      await g.fact();
      const action = (await g.manager.listAgentRecoveryActions(g.agent.id))[1];
      g.clock(action.expiresAt);
      expect(await g.manager.confirmAgentRecoveryAction(g.agent.id, action.actionId)).toMatchObject(
        { status: "expired" },
      );
      expect(g.native.startTurn).toHaveBeenCalledOnce();
    } finally {
      await g.close();
    }
  });

  it("reads ambiguous native dispatch as unknown on reopen and never repeats its ID", async () => {
    const f = await setup();
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      vi.mocked(f.native.startTurn).mockRejectedValueOnce(new Error("lost native acknowledgement"));
      const result = await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      expect(result).toMatchObject({ status: "unknown" });
      expect(new ConfirmedRecoveryStore(f.home).get(f.agent.id, action.actionId)).toMatchObject({
        status: "unknown",
      });
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toEqual(
        result,
      );
      expect(f.native.startTurn).toHaveBeenCalledTimes(2);
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual([]);
    } finally {
      await f.close();
    }
  });

  it("a manual choice wins while once restoration is awaiting the provider", async () => {
    const f = await setup();
    const gate = deferred();
    let manual: Promise<void> | undefined;
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
      const order: string[] = [];
      vi.mocked(f.native.setModel!).mockImplementation(async (modelId) => {
        if (modelId === "original") await gate.promise;
        order.push(modelId!);
      });
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn-2" });
      await vi.waitFor(() => expect(f.native.setModel).toHaveBeenCalledTimes(2));
      manual = f.manager.setAgentModel(f.agent.id, "manual");
      gate.resolve();
      await manual;
      await f.manager.flushForShutdown();
      expect(order).toEqual(["original", "manual"]);
      expect(f.state().config.model).toBe("manual");
    } finally {
      gate.resolve();
      await manual;
      await f.close();
    }
  });

  it("retires actions on substantive owned progress without manufacturing a replacement request", async () => {
    const f = await setup();
    try {
      await f.fact();
      const action = (await f.manager.listAgentRecoveryActions(f.agent.id))[1];
      f.emit({
        type: "timeline",
        provider: "codex",
        turnId: "turn-1",
        item: { type: "assistant_message", text: "native progress" },
      });
      expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual([]);
      expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId)).toMatchObject(
        {
          status: "expired",
        },
      );
      expect(f.native.startTurn).toHaveBeenCalledOnce();
    } finally {
      await f.close();
    }
  });
});

describe("SPEC-01 recovery start capability eligibility", () => {
  type Fixture = Awaited<ReturnType<typeof setup>>;

  function disk(f: Fixture) {
    const store = new ConfirmedRecoveryStore(f.home);
    const files = readdirSync(join(f.home, "agents"), { recursive: true }) as string[];
    const agentFile = join(f.home, "agents", files.find((p) => p.endsWith(`${f.agent.id}.json`))!);
    return {
      store,
      bytes: readFileSync(store.path),
      rows: RecoveryStoreSchema.parse(JSON.parse(readFileSync(store.path, "utf8"))).operations,
      agentBytes: readFileSync(agentFile),
      agentConfig: JSON.parse(readFileSync(agentFile, "utf8")).config,
      modes: {
        home: statSync(f.home).mode & 0o777,
        runtime: statSync(join(f.home, "runtime")).mode & 0o777,
        store: statSync(store.path).mode & 0o777,
        agent: statSync(agentFile).mode & 0o777,
      },
      lock: store.readLock(),
    };
  }

  function evidence(f: Fixture, label: string, recovery: ReturnType<typeof vi.fn>) {
    const current = disk(f);
    const destination = process.env.SPEC01_EVIDENCE;
    if (destination) {
      mkdirSync(destination, { recursive: true, mode: 0o700 });
      writeFileSync(join(destination, `${label}-store.json`), current.bytes, {
        flag: "wx",
        mode: 0o600,
      });
      writeFileSync(join(destination, `${label}-agent.json`), current.agentBytes, {
        flag: "wx",
        mode: 0o600,
      });
      writeFileSync(
        join(destination, `${label}-observations.json`),
        JSON.stringify(
          {
            home: f.home,
            modes: current.modes,
            lock: current.lock,
            config: f.state().config,
            policy: f.manager.getAgentRecoveryPolicy(f.agent.id),
            starts: vi.mocked(f.native.startTurn).mock.calls,
            models: vi.mocked(f.native.setModel!).mock.calls,
            interrupts: vi.mocked(f.session.interrupt).mock.calls,
            recoveries: recovery.mock.calls,
          },
          null,
          2,
        ),
        { flag: "wx", mode: 0o600 },
      );
    }
    return current;
  }

  function noClaim(f: Fixture, current: ReturnType<typeof disk>) {
    expect(current.lock).toBeNull();
    expect(existsSync(`${current.store.path}.lock`)).toBe(false);
    expect(current.modes).toEqual({ home: 0o700, runtime: 0o700, store: 0o600, agent: 0o600 });
    for (const row of current.rows) {
      expect(row.status).toBe("offered");
      expect(row).not.toHaveProperty("originalInput");
      expect(row).not.toHaveProperty("binding");
      expect(row).not.toHaveProperty("restoration");
      expect(f.manager.getAgentRecoveryRestoration(f.agent.id, row.actionId)).toBeNull();
    }
  }

  function noEffects(f: Fixture, recovery: ReturnType<typeof vi.fn>) {
    expect(f.native.startTurn).toHaveBeenCalledExactlyOnceWith(
      "immutable original input",
      undefined,
    );
    expect(f.native.setModel).not.toHaveBeenCalled();
    expect(f.session.interrupt).not.toHaveBeenCalled();
    expect(recovery).not.toHaveBeenCalled();
  }

  async function catalogBoundary(client: AgentClient, port: "availability" | "catalog") {
    const entered = deferred();
    const release = deferred();
    const original =
      port === "availability" ? client.isAvailable.bind(client) : client.fetchCatalog.bind(client);
    if (port === "availability") {
      vi.spyOn(client, "isAvailable").mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return (original as AgentClient["isAvailable"])();
      });
    } else {
      vi.spyOn(client, "fetchCatalog").mockImplementationOnce(async (options) => {
        entered.resolve();
        await release.promise;
        return (original as AgentClient["fetchCatalog"])(options);
      });
    }
    return {
      release,
      wait: async () => {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            entered.promise,
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error(`SPEC-01 ${port} boundary not entered`)),
                2000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      },
    };
  }

  it.each(["capacity", "limit", "failed"] as const)(
    "missing start capability before %s listing publishes no model-changing choices or private claim",
    async (subtype) => {
      const f = await setup();
      const recovery = vi.fn(f.session.startRecoveryTurn!);
      const config = structuredClone(f.state().config);
      const storedConfig = (await f.storage.get(f.agent.id))!.config;
      const policy = f.manager.getAgentRecoveryPolicy(f.agent.id);
      try {
        f.session.startRecoveryTurn = undefined;
        if (subtype === "failed") {
          f.emit({
            type: "turn_failed",
            provider: "codex",
            turnId: "turn-1",
            code: "serverOverloaded",
            error: "owned failure",
          });
        } else {
          await f.fact(subtype);
        }
        const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
        const models = await f.manager.getAgentRecoveryModels(f.agent.id);
        await f.manager.flushForShutdown();
        const current = evidence(f, `missing-${subtype}`, recovery);
        noClaim(f, current);
        noEffects(f, recovery);
        expect(actions.map((a) => a.kind)).toEqual(subtype === "failed" ? [] : ["wait"]);
        expect(models).toEqual([]);
        expect(current.rows.map((a) => a.kind)).toEqual(subtype === "failed" ? [] : ["wait"]);
        expect(f.state().config).toEqual(config);
        expect(current.agentConfig).toEqual(storedConfig);
        expect((await f.storage.get(f.agent.id))!.config).toEqual(storedConfig);
        expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual(policy);
      } finally {
        await f.close();
      }
    },
  );

  it("explicit wait without start capability remains waiting with only the original start and no restoration", async () => {
    const f = await setup();
    const recovery = vi.fn(f.session.startRecoveryTurn!);
    const policy = f.manager.getAgentRecoveryPolicy(f.agent.id);
    try {
      f.session.startRecoveryTurn = undefined;
      await f.fact();
      const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
      const wait = actions.find((a) => a.kind === "wait")!;
      const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, wait.actionId);
      await f.manager.flushForShutdown();
      const current = evidence(f, "explicit-wait", recovery);
      expect(receipt).toMatchObject({ actionId: wait.actionId, kind: "wait", status: "waiting" });
      expect(f.manager.getAgentRecoveryAction(f.agent.id, wait.actionId)).toEqual(receipt);
      expect(current.rows).toHaveLength(1);
      expect(current.rows[0].status).toBe("waiting");
      expect(current.rows[0]).not.toHaveProperty("restoration");
      expect(f.manager.getAgentRecoveryRestoration(f.agent.id, wait.actionId)).toBeNull();
      expect(current.lock).toBeNull();
      expect(f.state().activeTurnId).toBe("turn-1");
      expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual(policy);
      noEffects(f, recovery);
    } finally {
      await f.close();
    }
  });

  it.each(["once", "fixed"] as const)(
    "real %s ID revoked before confirmation expires before claim and preserves all offered siblings byte-for-byte",
    async (kind) => {
      const f = await setup();
      const recovery = vi.fn(f.session.startRecoveryTurn!);
      f.session.startRecoveryTurn = recovery;
      try {
        await f.fact();
        const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
        const action = actions.find((a) => a.kind === kind && a.modelId === "alt")!;
        await f.manager.flushForShutdown();
        const before = evidence(f, `revoked-${kind}-before`, recovery);
        f.session.startRecoveryTurn = undefined;
        const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
        const current = evidence(f, `revoked-${kind}-after`, recovery);
        noClaim(f, current);
        noEffects(f, recovery);
        expect(actions.map((a) => a.kind)).toEqual(["wait", "once", "fixed", "once", "fixed"]);
        expect(receipt).toMatchObject({ actionId: action.actionId, status: "expired" });
        expect(current.bytes).toEqual(before.bytes);
        expect(current.agentBytes).toEqual(before.agentBytes);
        expect(current.rows).toEqual(actions);
        for (const sibling of actions)
          expect(f.manager.getAgentRecoveryAction(f.agent.id, sibling.actionId)).toEqual(sibling);
        expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual(action.policy);
      } finally {
        await f.close();
      }
    },
  );

  it.each(["availability", "catalog"] as const)(
    "revocation during awaited %s listing rechecks before publishing model-changing choices",
    async (port) => {
      const f = await setup();
      const recovery = vi.fn(f.session.startRecoveryTurn!);
      f.session.startRecoveryTurn = recovery;
      const gate = await catalogBoundary(f.client, port);
      let pending: ReturnType<AgentManager["listAgentRecoveryActions"]> | undefined;
      try {
        await f.fact();
        pending = f.manager.listAgentRecoveryActions(f.agent.id);
        await gate.wait();
        f.session.startRecoveryTurn = undefined;
        gate.release.resolve();
        const actions = await pending;
        await f.manager.flushForShutdown();
        const current = evidence(f, `listing-${port}`, recovery);
        noClaim(f, current);
        noEffects(f, recovery);
        expect(actions.map((a) => a.kind)).toEqual(["wait"]);
        expect(await f.manager.getAgentRecoveryModels(f.agent.id)).toEqual([]);
        expect(current.rows).toEqual(actions);
      } finally {
        gate.release.resolve();
        await pending;
        await f.close();
      }
    },
  );

  it.each(["availability", "catalog"] as const)(
    "revocation during awaited %s confirmation rechecks before family consumption or private intent",
    async (port) => {
      const f = await setup();
      const recovery = vi.fn(f.session.startRecoveryTurn!);
      f.session.startRecoveryTurn = recovery;
      let gate: Awaited<ReturnType<typeof catalogBoundary>> | undefined;
      let pending: ReturnType<AgentManager["confirmAgentRecoveryAction"]> | undefined;
      try {
        await f.fact();
        const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
        const action = actions.find((a) => a.kind === "once" && a.modelId === "alt")!;
        await f.manager.flushForShutdown();
        const before = evidence(f, `confirmation-${port}-before`, recovery);
        gate = await catalogBoundary(f.client, port);
        pending = f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
        await gate.wait();
        f.session.startRecoveryTurn = undefined;
        gate.release.resolve();
        const receipt = await pending;
        const current = evidence(f, `confirmation-${port}-after`, recovery);
        noClaim(f, current);
        noEffects(f, recovery);
        expect(receipt).toMatchObject({ actionId: action.actionId, status: "expired" });
        expect(current.bytes).toEqual(before.bytes);
        expect(current.agentBytes).toEqual(before.agentBytes);
        expect(current.rows).toEqual(actions);
        for (const sibling of actions)
          expect(f.manager.getAgentRecoveryAction(f.agent.id, sibling.actionId)).toEqual(sibling);
      } finally {
        gate?.release.resolve();
        await pending;
        await f.close();
      }
    },
  );

  it.each([true, false])(
    "once accepted while capable restores configured=%s physical baseline after start capability removal and admits ordinary input",
    async (configuredModel) => {
      const f = await setup(undefined, undefined, configuredModel);
      const recovery = vi.fn(f.session.startRecoveryTurn!);
      f.session.startRecoveryTurn = recovery;
      let next: AsyncGenerator<AgentStreamEvent> | undefined;
      try {
        if (!configuredModel) {
          await f.manager.setAgentModel(f.agent.id, null);
          vi.mocked(f.native.setModel!).mockClear();
        }
        const config = structuredClone(f.state().config);
        const policy = f.manager.getAgentRecoveryPolicy(f.agent.id);
        await f.fact();
        const actions = await f.manager.listAgentRecoveryActions(f.agent.id);
        const action = actions.find((a) => a.kind === "once" && a.modelId === "alt")!;
        await f.manager.flushForShutdown();
        const baseline = evidence(f, `restore-${configuredModel}-baseline`, recovery);
        const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, action.actionId);
        expect(receipt).toMatchObject({ status: "accepted", nativeTurnId: "turn-2" });
        expect(recovery).toHaveBeenCalledOnce();
        expect(f.model()).toBe("alt");
        expect(f.manager.getAgentRecoveryRestoration(f.agent.id, action.actionId)).toEqual({
          status: "pending",
        });
        f.session.startRecoveryTurn = undefined;
        f.emit({ type: "turn_completed", provider: "codex", turnId: receipt!.nativeTurnId! });
        await vi.waitFor(() =>
          expect(f.manager.getAgentRecoveryRestoration(f.agent.id, action.actionId)).toEqual({
            status: "restored",
          }),
        );
        await f.manager.flushForShutdown();
        const restored = evidence(f, `restore-${configuredModel}-restored`, recovery);
        expect(restored.rows.find((a) => a.actionId === action.actionId)).toMatchObject({
          status: "accepted",
          restoration: "restored",
        });
        expect(restored.lock).toBeNull();
        expect(restored.agentConfig).toEqual(baseline.agentConfig);
        expect((await f.storage.get(f.agent.id))!.config).toEqual(baseline.agentConfig);
        expect(f.state().config).toEqual(config);
        expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual(policy);
        expect(f.model()).toBe(configuredModel ? "original" : null);
        expect(f.native.setModel).toHaveBeenNthCalledWith(1, "alt");
        expect(f.native.setModel).toHaveBeenNthCalledWith(2, configuredModel ? "original" : null);
        expect(f.native.setModel).toHaveBeenCalledTimes(2);
        next = f.manager.streamAgent(f.agent.id, "next ordinary input");
        expect((await next.next()).value).toMatchObject({ type: "turn_started", turnId: "turn-3" });
        expect(f.native.startTurn).toHaveBeenCalledTimes(3);
        expect(f.native.startTurn).toHaveBeenLastCalledWith("next ordinary input", undefined);
        expect(recovery).toHaveBeenCalledOnce();
        expect(f.session.interrupt).toHaveBeenCalledOnce();
        evidence(f, `restore-${configuredModel}-ordinary`, recovery);
      } finally {
        await next?.return(undefined);
        await f.close();
      }
    },
  );
});
