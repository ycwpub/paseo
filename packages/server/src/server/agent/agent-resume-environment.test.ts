import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { mergeAgentResumeEnvironment } from "./agent-resume-environment.js";
import { AgentStorage } from "./agent-storage.js";
import type { AgentClient, AgentSession, AgentSessionConfig } from "./agent-sdk-types.js";
import type { PluginSessionsRuntime, SessionOpenWireRequest } from "../plugins/agent-tools.js";
import { createProviderEnv } from "./provider-launch-config.js";
import type { AgentLaunchContext } from "./agent-sdk-types.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("Agent resume environment", () => {
  let root: string;
  let manager: AgentManager;
  let storage: AgentStorage;
  let client: AgentClient;
  let hook: ((request: SessionOpenWireRequest) => Promise<Record<string, string>>) | undefined;
  let providerEnv:
    | ((env: Record<string, string> | undefined) => Record<string, string>)
    | undefined;
  const agentId = "00000000-0000-4000-8000-000000000402";
  const oldEnv = { ORIGINAL_ONLY: "keep", TOKEN: "old", BYTEDCLI_PROFILE: "original-profile" };
  const freshEnv = { TOKEN: "fresh-secret" };
  const logger = createTestLogger();

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "agent-resume-environment-"));
    storage = new AgentStorage(path.join(root, "agents"), logger);
    hook = undefined;
    providerEnv = undefined;
    const base = createTestAgentClient("codex");
    client = {
      provider: base.provider,
      capabilities: base.capabilities,
      createSession: vi.fn(async (...args: Parameters<AgentClient["createSession"]>) => {
        capture(args[1]);
        return base.createSession(
          args[0],
          args[1] ? { ...args[1], finalizeEnv: undefined } : undefined,
          args[2],
        );
      }),
      resumeSession: vi.fn(async (...args: Parameters<AgentClient["resumeSession"]>) => {
        capture(args[2]);
        return base.resumeSession(
          args[0],
          args[1],
          args[2] ? { ...args[2], finalizeEnv: undefined } : undefined,
          args[3],
        );
      }),
      isAvailable: base.isAvailable.bind(base),
      fetchCatalog: base.fetchCatalog.bind(base),
    };
    manager = newManager();
  });

  function capture(context: AgentLaunchContext | undefined) {
    const final = providerEnv?.(context?.env) ?? { ...context?.env };
    context?.finalizeEnv?.(final);
  }

  function newManager() {
    return new AgentManager({
      clients: { codex: client },
      registry: storage,
      logger,
      providerDefinitions: { codex: { enabled: true, validateOptions: (options) => options } },
      rescueTimeouts: { reloadSessionCloseMs: 20 },
      ...(hook
        ? {
            pluginSessions: {
              openSession: async (request) => ({
                ...request,
                env: await hook!(request),
                tools: [],
                mcpServerOwners: {},
              }),
              sessionLaunched: () => undefined,
              sessionLaunchFailed: () => undefined,
              refreshSession: async () => ({ stale: false }),
              sessionTools: () => [],
              closeSession: () => undefined,
              callTool: async () => ({ text: "" }),
            } satisfies PluginSessionsRuntime,
          }
        : {}),
    });
  }

  afterEach(async () => {
    await manager.closeAgent(agentId).catch(() => undefined);
    await manager.flush();
    await storage.flush();
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  test.each(["resume", "reload"] as const)(
    "%s merges env for config preparation and provider launch but never saves temporary credentials",
    async (operation) => {
      await manager.createAgent({ provider: "codex", cwd: root }, agentId, {
        env: oldEnv,
        workspaceId: "original-workspace",
        labels: { alertQueueItemId: "original-claim" },
      });
      const record = (await storage.get(agentId))!;
      vi.mocked(client.createSession).mockClear();
      if (operation === "resume") {
        await manager.closeAgent(agentId);
        manager = newManager();
      }
      const prepare = vi.spyOn(
        manager as unknown as {
          prepareSessionConfig(
            config: AgentSessionConfig,
            id: string,
            options?: { env?: Record<string, string> },
          ): Promise<unknown>;
        },
        "prepareSessionConfig",
      );
      if (operation === "resume") {
        await manager.resumeAgentFromPersistence(
          record.persistence!,
          { ...record.config!, modeId: undefined },
          agentId,
          { env: freshEnv },
        );
      } else {
        await manager.reloadAgentSession(agentId, { modeId: undefined }, { env: freshEnv });
      }
      const mergedEnv = { ...oldEnv, ...freshEnv };
      expect(prepare).toHaveBeenCalledWith(
        expect.anything(),
        agentId,
        expect.objectContaining({ env: expect.objectContaining(mergedEnv) }),
      );
      expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject({
        ...mergedEnv,
        PASEO_WORKSPACE_ID: "original-workspace",
      });
      expect(client.createSession).not.toHaveBeenCalled();
      await manager.reloadAgentSession(agentId);
      expect(vi.mocked(client.resumeSession).mock.calls[1]?.[2]?.env).toMatchObject(mergedEnv);
      await manager.closeAgent(agentId);
      await manager.resumeAgentFromPersistence(record.persistence!, record.config!, agentId);
      expect(vi.mocked(client.resumeSession).mock.calls[2]?.[2]?.env).toMatchObject(oldEnv);
      expect(manager.getAgent(agentId)!.launchEnv).toEqual(oldEnv);
      await manager.flush();
      await storage.flush();
      const reloaded = new AgentStorage(path.join(root, "agents"), logger);
      expect((await reloaded.get(agentId))!.launchEnv).toEqual(oldEnv);
      expect(JSON.stringify(await reloaded.get(agentId))).not.toContain(freshEnv.TOKEN);
      expect(freshEnv).toEqual({ TOKEN: "fresh-secret" });
      expect(oldEnv.TOKEN).toBe("old");
    },
  );

  test("drops a successful temporary override when the refreshed runtime later fails to close", async () => {
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, {
      env: oldEnv,
      workspaceId: "original-workspace",
    });
    await manager.reloadAgentSession(agentId, undefined, { env: freshEnv });
    const refreshed = manager.getAgent(agentId)!.session!;
    vi.spyOn(refreshed, "close").mockRejectedValueOnce(new Error("close failed"));
    vi.mocked(client.resumeSession).mockClear();

    await expect(manager.reloadAgentSession(agentId)).rejects.toThrow("close failed");
    await manager.reloadAgentSession(agentId);

    expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject(oldEnv);
    expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).not.toMatchObject(freshEnv);
  });

  test("timeout clears A immediately, blocks ordinary admission, and cannot revive A or B", async () => {
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env: oldEnv });
    await manager.reloadAgentSession(agentId, undefined, { env: freshEnv });
    const session = manager.getAgent(agentId)!.session!;
    const closing = deferred();
    const release = deferred();
    const close = session.close.bind(session);
    vi.spyOn(session, "close").mockImplementation(async () => {
      closing.resolve();
      await release.promise;
      await close();
    });
    const start = vi.spyOn(session, "startTurn");
    const refreshB = manager.reloadAgentSession(agentId, undefined, { env: { TOKEN: "B" } });
    await closing.promise;
    await expect(refreshB).rejects.toThrow(/timed out/i);
    try {
      await expect(manager.runAgent(agentId, "Must not start")).rejects.toThrow(
        /close|busy|active/i,
      );
      expect(start).not.toHaveBeenCalled();
      vi.mocked(client.resumeSession).mockClear();
      const retry = manager.reloadAgentSession(agentId);
      release.resolve();
      await retry;
      expect(session.close).toHaveBeenCalledOnce();
      expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject(oldEnv);
    } finally {
      release.resolve();
    }
  });

  test.each(["app", "secret"] as const)(
    "rejects final hook %s changes before resume or close",
    async (change) => {
      const original = {
        FEISHU_BOT_APP_ID: "app-a",
        FEISHU_BOT_APP_SECRET: "old-secret",
        BYTEDCLI_PROFILE: "profile-a",
      };
      let changed = false;
      hook = async (request) => {
        const env = { ...request.env, ...original };
        if (changed && change === "app") env.FEISHU_BOT_APP_ID = "app-b";
        if (changed && change === "secret") env.FEISHU_BOT_APP_SECRET = "hook-secret";
        return env;
      };
      manager = newManager();
      await manager.createAgent({ provider: "codex", cwd: root }, agentId, {});
      const close = vi.spyOn(manager.getAgent(agentId)!.session!, "close");
      changed = true;
      await expect(
        manager.reloadAgentSession(agentId, undefined, {
          env: { FEISHU_BOT_APP_SECRET: "rotated-secret" },
        }),
      ).rejects.toThrow(/identity|credential/i);
      expect(client.resumeSession).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    },
  );

  test("uses actual hook-established live identity without persisting hook credentials", async () => {
    hook = async (request) => ({
      FEISHU_BOT_APP_ID: "hook-app",
      BYTEDCLI_PROFILE: "hook-profile",
      FEISHU_BOT_APP_SECRET: "hook-old",
      ...request.env,
    });
    manager = newManager();
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, {});
    await manager.reloadAgentSession(agentId, undefined, {
      env: { FEISHU_BOT_APP_SECRET: "hook-fresh" },
    });
    expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject({
      FEISHU_BOT_APP_ID: "hook-app",
      FEISHU_BOT_APP_SECRET: "hook-fresh",
      BYTEDCLI_PROFILE: "hook-profile",
    });
    await manager.flush();
    expect(JSON.stringify(await storage.get(agentId))).not.toContain("hook-fresh");
    expect(JSON.stringify(await storage.get(agentId))).not.toContain("hook-old");
  });

  test("does not guess historical hook binding after restart", async () => {
    hook = async (request) => ({
      ...request.env,
      FEISHU_BOT_APP_ID: "hook-app",
      FEISHU_BOT_APP_SECRET: "hook-old",
      BYTEDCLI_PROFILE: "hook-profile",
    });
    manager = newManager();
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, {});
    const record = (await storage.get(agentId))!;
    await manager.closeAgent(agentId);
    await storage.upsert({ ...(await storage.get(agentId))!, launchIdentity: undefined });
    manager = newManager();
    await expect(
      manager.resumeAgentFromPersistence(record.persistence!, record.config!, agentId, {
        env: { FEISHU_BOT_APP_SECRET: "hook-fresh" },
      }),
    ).rejects.toThrow(/unknown|binding/i);
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test("intervening ordinary historical load cannot promote today's hook identity", async () => {
    let app = "app-a";
    hook = async (request) => ({
      FEISHU_BOT_APP_ID: app,
      BYTEDCLI_PROFILE: app,
      FEISHU_BOT_APP_SECRET: "hook-old",
      ...request.env,
    });
    manager = newManager();
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, {});
    await manager.closeAgent(agentId);
    const record = (await storage.get(agentId))!;
    await storage.upsert({ ...record, launchIdentity: undefined });
    app = "app-b";
    manager = newManager();
    await manager.resumeAgentFromPersistence(record.persistence!, record.config!, agentId);
    vi.mocked(client.resumeSession).mockClear();
    const close = vi.spyOn(manager.getAgent(agentId)!.session!, "close");
    await expect(
      manager.loadOriginalAgentSession(agentId, record.persistence!, {
        FEISHU_BOT_APP_SECRET: "fresh-b",
      }),
    ).rejects.toThrow(/unknown|binding/i);
    expect(close).not.toHaveBeenCalled();
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test.each(["inherited", "runtime-settings"] as const)(
    "rejects a final %s OAuth credential channel introduced beneath the overlay",
    async (source) => {
      const original = {
        FEISHU_BOT_APP_ID: "app-a",
        BYTEDCLI_PROFILE: "profile-a",
        FEISHU_BOT_APP_SECRET: "old-secret",
      };
      let introduced = false;
      providerEnv = (overlay) =>
        createProviderEnv({
          baseEnv:
            source === "inherited" && introduced
              ? {
                  LARKSUITE_CLI_USER_ACCESS_TOKEN: "ambient-token",
                  LARKSUITE_CLI_USER_OPEN_ID: "ambient-user",
                }
              : {},
          runtimeSettings:
            source === "runtime-settings" && introduced
              ? {
                  env: {
                    LARKSUITE_CLI_USER_ACCESS_TOKEN: "settings-token",
                    LARKSUITE_CLI_USER_OPEN_ID: "settings-user",
                  },
                }
              : undefined,
          overlays: [overlay],
        });
      await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env: original });
      introduced = true;
      await expect(
        manager.loadOriginalAgentSession(agentId, (await storage.get(agentId))!.persistence!, {
          FEISHU_BOT_APP_SECRET: "fresh-secret",
        }),
      ).rejects.toThrow(/identity|channel/i);
      expect(client.createSession).toHaveBeenCalledOnce();
    },
  );

  test("rejects effective final fresh-secret replacement after hook overlay validation", async () => {
    const original = {
      FEISHU_BOT_APP_ID: "app-a",
      BYTEDCLI_PROFILE: "profile-a",
      FEISHU_BOT_APP_SECRET: "old-secret",
    };
    let changed = false;
    providerEnv = (overlay) =>
      createProviderEnv({
        baseEnv: {},
        overlays: [
          overlay,
          changed ? { FEISHU_BOT_APP_SECRET: "final-wrapper-secret" } : undefined,
        ],
      });
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env: original });
    changed = true;
    await expect(
      manager.loadOriginalAgentSession(agentId, (await storage.get(agentId))!.persistence!, {
        FEISHU_BOT_APP_SECRET: "fresh-secret",
      }),
    ).rejects.toThrow(/credential/i);
  });

  test("unknown archived historical hook binding blocks native unarchive", async () => {
    hook = async (request) => ({ ...request.env });
    manager = newManager();
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env: oldEnv });
    await manager.archiveAgent(agentId);
    const record = (await storage.get(agentId))!;
    manager = newManager();
    await storage.upsert({ ...record, launchIdentity: undefined });
    const native = vi.fn(async () => undefined);
    client.unarchiveNativeSession = native;
    await expect(
      manager.unarchiveSnapshot(agentId, undefined, {
        expectedPersistence: record.persistence!,
        env: freshEnv,
      }),
    ).rejects.toThrow(/unknown|binding/i);
    expect(native).not.toHaveBeenCalled();
    expect((await storage.get(agentId))!.archivedAt).toBeTruthy();
  });

  test("stored proved hook identity permits same-identity recovery and persists only its whitelist", async () => {
    hook = async (request) => ({
      FEISHU_BOT_APP_ID: "proved-app",
      BYTEDCLI_PROFILE: "proved-profile",
      FEISHU_BOT_APP_SECRET: "original-hook-secret",
      UNRELATED_PRIVATE: "never-store",
      ...request.env,
    });
    manager = newManager();
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, {});
    await manager.closeAgent(agentId);
    const record = (await storage.get(agentId))!;
    expect(record.launchIdentity).toMatchObject({
      source: "provider-final-env-v1",
      identities: { FEISHU_BOT_APP_ID: "proved-app", BYTEDCLI_PROFILE: "proved-profile" },
      channels: ["FEISHU_BOT_APP_SECRET"],
    });
    expect(record.launchIdentity?.binding).toEqual({
      provider: record.persistence!.provider,
      sessionId: record.persistence!.sessionId,
      nativeHandle: record.persistence!.nativeHandle,
    });
    manager = newManager();
    await manager.loadOriginalAgentSession(agentId, record.persistence!, {
      FEISHU_BOT_APP_SECRET: "proved-fresh-secret",
    });
    expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env?.FEISHU_BOT_APP_SECRET).toBe(
      "proved-fresh-secret",
    );
    await manager.closeAgent(agentId);
    const onDisk = await new AgentStorage(path.join(root, "agents"), logger).get(agentId);
    expect(onDisk?.launchIdentity).toEqual(record.launchIdentity);
    expect(onDisk?.launchEnv).toBeUndefined();
    const serialized = JSON.stringify(onDisk);
    for (const secret of ["original-hook-secret", "proved-fresh-secret", "never-store"])
      expect(serialized.includes(secret)).toBe(false);
  });

  test("a lazy new provider captures its first actual launch before stored recovery", async () => {
    const create = vi.mocked(client.createSession).getMockImplementation()!;
    vi.mocked(client.createSession).mockImplementationOnce(async (config, context, options) => {
      const session = await create(
        config,
        context ? { ...context, finalizeEnv: undefined } : undefined,
        options,
      );
      const start = session.startTurn.bind(session);
      session.startTurn = async (...args) => {
        context?.finalizeEnv?.({
          FEISHU_BOT_APP_ID: "lazy-app",
          BYTEDCLI_PROFILE: "lazy-profile",
          FEISHU_BOT_APP_SECRET: "lazy-old",
          ...context.env,
        });
        return start(...args);
      };
      return session;
    });
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, {});
    await manager.runAgent(agentId, "First actual launch");
    await manager.closeAgent(agentId);
    const record = (await storage.get(agentId))!;
    expect(record.launchIdentity?.identities.FEISHU_BOT_APP_ID).toBe("lazy-app");
    providerEnv = (overlay) => ({
      FEISHU_BOT_APP_ID: "lazy-app",
      BYTEDCLI_PROFILE: "lazy-profile",
      FEISHU_BOT_APP_SECRET: "lazy-old",
      ...overlay,
    });
    manager = newManager();
    await manager.loadOriginalAgentSession(agentId, record.persistence!, {
      FEISHU_BOT_APP_SECRET: "lazy-fresh",
    });
    expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env?.FEISHU_BOT_APP_SECRET).toBe(
      "lazy-fresh",
    );
  });

  test("historical identity proof cannot be reused for a changed native persistence handle", async () => {
    hook = async (request) => ({
      FEISHU_BOT_APP_ID: "proved-app",
      BYTEDCLI_PROFILE: "proved-profile",
      FEISHU_BOT_APP_SECRET: "old",
      ...request.env,
    });
    manager = newManager();
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, {});
    await manager.closeAgent(agentId);
    const record = (await storage.get(agentId))!;
    const changed = {
      ...record,
      persistence: { ...record.persistence!, nativeHandle: "different-native" },
    };
    await storage.upsert(changed);
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    vi.mocked(client.resumeSession).mockImplementation(async (...args) => {
      const session = await resume(...args);
      const actual = session.describePersistence()!;
      session.describePersistence = () => ({ ...actual, nativeHandle: args[0].nativeHandle });
      return session;
    });
    manager = newManager();
    await manager.resumeAgentFromPersistence(changed.persistence, record.config!, agentId);
    vi.mocked(client.resumeSession).mockClear();
    await expect(
      manager.loadOriginalAgentSession(agentId, changed.persistence, {
        FEISHU_BOT_APP_SECRET: "fresh",
      }),
    ).rejects.toThrow(/unknown|binding/);
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test("failed credential validation drops prior A from the next ordinary reload", async () => {
    const env = {
      FEISHU_BOT_APP_ID: "app",
      FEISHU_BOT_APP_SECRET: "old",
      BYTEDCLI_PROFILE: "profile",
    };
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env });
    await manager.reloadAgentSession(agentId, undefined, { env: { FEISHU_BOT_APP_SECRET: "A" } });
    await expect(
      manager.reloadAgentSession(agentId, undefined, {
        env: { FEISHU_BOT_APP_ID: "different-app", FEISHU_BOT_APP_SECRET: "B" },
      }),
    ).rejects.toThrow(/identity/i);
    await manager.reloadAgentSession(agentId);
    expect(vi.mocked(client.resumeSession).mock.calls[1]?.[2]?.env).toMatchObject(env);
  });

  test("failed live recovery does not overwrite a durable mutation after hook await", async () => {
    const started = deferred();
    const release = deferred();
    let block = false;
    hook = async (request) => {
      if (block) {
        started.resolve();
        await release.promise;
      }
      return { ...request.env };
    };
    manager = newManager();
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env: oldEnv });
    const close = vi.spyOn(manager.getAgent(agentId)!.session!, "close");
    block = true;
    const recovering = manager
      .reloadAgentSession(agentId, undefined, { env: freshEnv })
      .catch((cause: unknown) => cause);
    await started.promise;
    const mutated = { ...(await storage.get(agentId))!, title: "independent hook mutation" };
    await storage.upsert(mutated);
    release.resolve();
    expect(await recovering).toBeInstanceOf(Error);
    await manager.flush();
    expect(await storage.get(agentId)).toEqual(mutated);
    expect(close).not.toHaveBeenCalled();
  });

  test("registration await cannot overwrite an independently mutated durable original", async () => {
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env: oldEnv });
    const record = (await storage.get(agentId))!;
    await manager.closeAgent(agentId);
    manager = newManager();
    const started = deferred();
    const release = deferred();
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    const close = vi.fn();
    vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
      const session = await resume(...args);
      const runtimeInfo = session.getRuntimeInfo.bind(session);
      session.getRuntimeInfo = async () => {
        started.resolve();
        await release.promise;
        return runtimeInfo();
      };
      const originalClose = session.close.bind(session);
      session.close = async () => {
        close();
        await originalClose();
      };
      return session;
    });
    const recovering = manager
      .resumeAgentFromPersistence(record.persistence!, record.config!, agentId, {
        env: freshEnv,
        expectedPersistence: record.persistence!,
      })
      .catch((cause: unknown) => cause);
    await started.promise;
    const mutated = { ...(await storage.get(agentId))!, title: "registration mutation" };
    await storage.upsert(mutated);
    release.resolve();
    expect(await recovering).toBeInstanceOf(Error);
    await manager.flush();
    expect(await storage.get(agentId)).toEqual(mutated);
    expect(manager.getAgent(agentId)).toBeNull();
    expect(close).toHaveBeenCalledOnce();
  });

  test.each(["availability", "hook", "resume"] as const)(
    "does not overwrite a durable original mutated during %s await",
    async (boundary) => {
      hook = async (request) => ({ ...request.env });
      manager = newManager();
      await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env: oldEnv });
      const record = (await storage.get(agentId))!;
      // Use live recovery for hooks, stored recovery otherwise.
      if (boundary !== "hook") {
        await manager.closeAgent(agentId);
        hook = undefined;
        manager = newManager();
      }
      const reached = deferred();
      const release = deferred();
      const barrier = async () => {
        reached.resolve();
        await release.promise;
      };
      if (boundary === "availability") {
        vi.spyOn(client, "isAvailable").mockImplementationOnce(async () => {
          await barrier();
          return true;
        });
      } else if (boundary === "hook") {
        hook = async (request) => {
          await barrier();
          return { ...request.env };
        };
      } else {
        const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
        vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
          await barrier();
          return resume(...args);
        });
      }
      const recovery =
        boundary === "hook"
          ? manager.reloadAgentSession(agentId, undefined, { env: freshEnv })
          : manager.resumeAgentFromPersistence(record.persistence!, record.config!, agentId, {
              env: freshEnv,
            });
      await reached.promise;
      const latest = {
        ...record,
        persistence: {
          ...record.persistence!,
          sessionId: "durable-mutated",
          nativeHandle: "durable-mutated-native",
        },
      };
      await storage.upsert(latest);
      release.resolve();
      await expect(recovery).rejects.toThrow(/original|persistence|changed/i);
      expect((await storage.get(agentId))!.persistence).toEqual(latest.persistence);
      if (boundary !== "resume") expect(client.resumeSession).not.toHaveBeenCalled();
    },
  );

  test("normal resumed thread-start and turn finalization retain the real original handle", async () => {
    await manager.createAgent({ provider: "codex", cwd: root }, agentId, { env: oldEnv });
    await manager.runAgent(agentId, 'Remember this marker "real-original".');
    const original = manager.getAgent(agentId)!.persistence!;
    await manager.reloadAgentSession(agentId, undefined, { env: freshEnv });
    const session = manager.getAgent(agentId)!.session!;
    expect(session.describePersistence()!.sessionId).toBe(original.sessionId);
    expect(await manager.runAgent(agentId, "What was the marker?")).toMatchObject({
      sessionId: original.sessionId,
      finalText: "real-original",
    });
    await manager.flush();
    expect(manager.getAgent(agentId)!.persistence).toEqual(original);
    expect((await storage.get(agentId))!.persistence).toEqual(original);
  });

  test.each(["resume", "reload"] as const)(
    "%s rejects an actual replacement even when it advertises updated persistence",
    async (operation) => {
      await manager.createAgent({ provider: "codex", cwd: root }, agentId, {
        env: oldEnv,
        workspaceId: "original-workspace",
      });
      const record = (await storage.get(agentId))!;
      if (operation === "resume") {
        await manager.closeAgent(agentId);
        manager = newManager();
      }
      const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
      let candidate: AgentSession | undefined;
      vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
        const session = await resume(...args);
        candidate = session;
        vi.spyOn(session, "close");
        vi.spyOn(session, "startTurn");
        Object.defineProperty(session, "persistenceUpdatedOnResume", { value: true });
        session.describePersistence = () => ({
          provider: "codex",
          sessionId: "replacement-session",
          nativeHandle: "replacement-native-handle",
        });
        return session;
      });

      const recovery =
        operation === "resume"
          ? manager.resumeAgentFromPersistence(record.persistence!, record.config!, agentId, {
              env: freshEnv,
            })
          : manager.reloadAgentSession(agentId, undefined, { env: freshEnv });
      await expect(recovery).rejects.toThrow(/original|persistence|session/i);

      expect(manager.getAgent(agentId)).toBeNull();
      expect(candidate!.close).toHaveBeenCalledOnce();
      expect(candidate!.startTurn).not.toHaveBeenCalled();
      await manager.flush();
      await storage.flush();
      expect((await storage.get(agentId))!.persistence).toEqual(record.persistence);
    },
  );

  test.each([
    { FEISHU_BOT_APP_ID: "app-a", FEISHU_APP_ID: "app-b", BYTEDCLI_PROFILE: "profile" },
    { FEISHU_BOT_APP_ID: "app", BYTEDCLI_PROFILE: "a", PASEO_BAMBOO_BYTEDCLI_PROFILE: "b" },
    { FEISHU_USER_OPEN_ID: "a", LARK_USER_OPEN_ID: "b" },
  ])("rejects conflicting original aliases on secret-only refresh %j", (original) => {
    expect(() => mergeAgentResumeEnvironment(original, { TOKEN: "new-secret" })).toThrow(
      /identity|profile/i,
    );
  });

  test.each([
    ["introduce", undefined, "new-user-token"],
    ["empty", "old-user-token", ""],
    ["whitespace", "old-user-token", " "],
  ])("rejects %s of an OAuth channel even with a known actor", (_name, old, next) => {
    expect(() =>
      mergeAgentResumeEnvironment(
        {
          LARKSUITE_CLI_USER_OPEN_ID: "known-actor",
          ...(old ? { LARKSUITE_CLI_USER_ACCESS_TOKEN: old } : {}),
        },
        { LARKSUITE_CLI_USER_ACCESS_TOKEN: next! },
      ),
    ).toThrow(/channel|identity/i);
  });

  test("rotates only an existing managed OAuth channel with a known actor", () => {
    expect(
      mergeAgentResumeEnvironment(
        {
          LARKSUITE_CLI_USER_OPEN_ID: "known-actor",
          LARKSUITE_CLI_USER_ACCESS_TOKEN: "old-token",
        },
        { LARKSUITE_CLI_USER_ACCESS_TOKEN: "new-token" },
      ),
    ).toMatchObject({
      LARKSUITE_CLI_USER_ACCESS_TOKEN: "new-token",
    });
  });

  test.each(["LARKSUITE_CLI_APP_SECRET", "LARKSUITE_CLI_TENANT_ACCESS_TOKEN"])(
    "requires a proven original App and Profile before replacing %s",
    (credential) => {
      expect(() =>
        mergeAgentResumeEnvironment(
          { [credential]: "old-credential" },
          { [credential]: "fresh-credential" },
        ),
      ).toThrow(/App\/Profile identity is unknown/i);
      expect(
        mergeAgentResumeEnvironment(
          {
            LARKSUITE_CLI_APP_ID: "same-app",
            BYTEDCLI_PROFILE: "same-profile",
            [credential]: "old-credential",
          },
          { [credential]: "fresh-credential" },
        ),
      ).toMatchObject({
        LARKSUITE_CLI_APP_ID: "same-app",
        BYTEDCLI_PROFILE: "same-profile",
        [credential]: "fresh-credential",
      });
    },
  );

  test.each(["LARKSUITE_CLI_APP_SECRET", "LARKSUITE_CLI_TENANT_ACCESS_TOKEN"])(
    "does not infer original identity from an unchanged standalone %s",
    (credential) => {
      expect(() =>
        mergeAgentResumeEnvironment(
          { [credential]: "same-credential" },
          { [credential]: "same-credential" },
        ),
      ).toThrow(/App\/Profile identity is unknown/i);
    },
  );
});
