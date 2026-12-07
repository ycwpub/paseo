import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readFile, readdir } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "../agent/agent-manager.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import { AgentStorage } from "../agent/agent-storage.js";
import type { AgentClient, AgentPromptInput, AgentSession } from "../agent/agent-sdk-types.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { StaleProviderSessionError } from "../agent/stale-provider-session-error.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import { classifyBambooFailureCategory } from "./bamboo-failure-taxonomy.js";
import { createBambooAgentContinuation } from "./bamboo-agent-continuation.js";
import { writeJsonFileAtomic } from "../atomic-file.js";

const agentId = "00000000-0000-4000-8000-000000000401";
const workspaceId = "bamboo-original-workspace";
const logger = createTestLogger();
const oldEnv = {
  FEISHU_BOT_APP_ID: "original-bot",
  FEISHU_BOT_APP_SECRET: "old-secret",
  BYTEDCLI_PROFILE: "original-profile",
  BYTEDCLI_CONFIG_DIR: "original-config-dir",
  LARKSUITE_CLI_USER_OPEN_ID: "original-user",
  ORIGINAL_ONLY: "keep-me",
};
const freshEnv = {
  FEISHU_BOT_APP_ID: oldEnv.FEISHU_BOT_APP_ID,
  FEISHU_BOT_APP_SECRET: "fresh-runtime-secret",
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("Bamboo original parent continuation", () => {
  let root: string;
  let storage: AgentStorage;
  let manager: AgentManager;
  let client: AgentClient;
  let turnGate: ReturnType<typeof deferred> | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "bamboo-agent-continuation-"));
    storage = new AgentStorage(path.join(root, "agents"), logger);
    turnGate = undefined;
    const base = createTestAgentClient("codex", {
      beforeTurnComplete: async () => {
        await turnGate?.promise;
      },
    });
    client = {
      provider: base.provider,
      capabilities: base.capabilities,
      createSession: vi.fn(base.createSession.bind(base)),
      resumeSession: vi.fn(base.resumeSession.bind(base)),
      fetchCatalog: base.fetchCatalog.bind(base),
      isAvailable: base.isAvailable.bind(base),
      unarchiveNativeSession: vi.fn(async () => undefined),
    };
    manager = newManager();
  });

  afterEach(async () => {
    turnGate?.resolve();
    vi.restoreAllMocks();
    await manager.closeAgent(agentId).catch(() => undefined);
    await manager.flush();
    await storage.flush();
    await rm(root, { recursive: true, force: true });
  });

  function newManager() {
    return new AgentManager({
      clients: { codex: client },
      providerDefinitions: { codex: { enabled: true, validateOptions: (options) => options } },
      registry: storage,
      logger,
    });
  }

  async function originalParent(env: Record<string, string> = oldEnv) {
    const config = {
      provider: "codex",
      cwd: root,
      modeId: "full-access",
      model: "original-model",
      thinkingOptionId: "original-thinking",
      featureValues: { test_feature: true },
      writableProjectDirectories: [root],
      readOnlyProjectDirectories: [path.join(root, "reference")],
      systemPrompt: "Use the original Project memory scope and Bamboo artifacts.",
      providerOptions: { approval_policy: "never", test_feature: true },
    };
    const labels = { assistantId: "original-assistant", alertQueueItemId: "original-task" };
    const owner = {
      kind: "daemon" as const,
      daemonId: "original-daemon",
      executionId: "original-task",
    };
    await manager.createAgent(config, agentId, { workspaceId, labels, owner, env });
    await manager.runAgent(agentId, 'Remember this marker "original-memory".');
    await manager.flush();
    return {
      config: manager.getAgent(agentId)!.config,
      labels,
      owner,
      record: await storage.get(agentId),
      timeline: await manager.getTimeline(agentId),
      timelineRows: await manager.getTimelineRows(agentId),
    };
  }

  function continuation() {
    return createBambooAgentContinuation({ agentManager: manager, agentStorage: storage, logger });
  }

  async function physicalRecordText() {
    const files = await readdir(path.join(root, "agents"), { recursive: true });
    const file = files.find((name) => name.endsWith(`${agentId}.json`))!;
    return readFile(path.join(root, "agents", file), "utf8");
  }

  async function physicalRecord() {
    return JSON.parse(await physicalRecordText());
  }

  test("blocks Bamboo no-env reuse of A after pre-close refresh validation fails until durable reload", async () => {
    const starts: Record<string, string>[] = [];
    let closes = 0;
    const base = createTestAgentClient("codex");
    const observe = (
      session: Awaited<ReturnType<AgentClient["createSession"]>>,
      env: Record<string, string> | undefined,
    ) => {
      const start = session.startTurn.bind(session);
      session.startTurn = async (...args) => {
        starts.push({ ...env });
        return start(...args);
      };
      const close = session.close.bind(session);
      session.close = async () => {
        closes++;
        await close();
      };
      return session;
    };
    client = {
      provider: base.provider,
      capabilities: base.capabilities,
      createSession: async (...args) => observe(await base.createSession(...args), args[1]?.env),
      resumeSession: async (...args) => observe(await base.resumeSession(...args), args[2]?.env),
      fetchCatalog: base.fetchCatalog.bind(base),
      isAvailable: base.isAvailable.bind(base),
    };
    manager = newManager();
    await originalParent();
    await manager.reloadAgentSession(agentId, undefined, { env: freshEnv });
    const runtimeA = manager.getAgent(agentId)!.session;
    starts.length = 0;
    const bytes = await physicalRecordText();
    await expect(
      manager.reloadAgentSession(agentId, undefined, {
        env: { FEISHU_BOT_APP_ID: "different-app", FEISHU_BOT_APP_SECRET: "B" },
      }),
    ).rejects.toThrow(/identity/i);
    expect(manager.getAgent(agentId)!.session).toBe(runtimeA);
    expect(closes).toBe(1);
    expect(
      await continuation()(agentId, "Forbidden no-env A retry").catch((cause: unknown) => cause),
    ).toBeInstanceOf(AlertTroubleshooterPendingError);
    await expect(manager.runAgent(agentId, "Forbidden ordinary A retry")).rejects.toThrow(
      /durable close\/reopen/,
    );
    await manager.flush();
    expect(starts).toEqual([]);
    expect(closes).toBe(1);
    expect(await physicalRecordText()).toBe(bytes);

    await manager.reloadAgentSession(agentId);
    expect(manager.getAgent(agentId)!.session).not.toBe(runtimeA);
    expect(closes).toBe(2);
    await expect(
      manager.reloadAgentSession(agentId, undefined, {
        env: { FEISHU_BOT_APP_ID: "different-app", FEISHU_BOT_APP_SECRET: "B" },
      }),
    ).rejects.toThrow(/identity/i);
    expect(await continuation()(agentId, "Durable no-env retry")).toEqual({
      lastMessage: "Hello world",
    });
    expect(starts).toEqual([expect.objectContaining(oldEnv)]);
  });

  test("blocks Bamboo no-env reuse of A after original-loader durable identity preflight fails until durable reload", async () => {
    const starts: Record<string, string>[] = [];
    let closes = 0;
    const base = createTestAgentClient("codex");
    const observe = (
      session: Awaited<ReturnType<AgentClient["createSession"]>>,
      env: Record<string, string> | undefined,
    ) => {
      const start = session.startTurn.bind(session);
      session.startTurn = async (...args) => {
        starts.push({ ...env });
        return start(...args);
      };
      const close = session.close.bind(session);
      session.close = async () => {
        closes++;
        await close();
      };
      return session;
    };
    client = {
      provider: base.provider,
      capabilities: base.capabilities,
      createSession: async (...args) => observe(await base.createSession(...args), args[1]?.env),
      resumeSession: async (...args) => observe(await base.resumeSession(...args), args[2]?.env),
      fetchCatalog: base.fetchCatalog.bind(base),
      isAvailable: base.isAvailable.bind(base),
    };
    manager = newManager();
    await originalParent();
    const envA = { FEISHU_BOT_APP_SECRET: "A" };
    expect(await continuation()(agentId, "Admitted temporary A", undefined, envA)).toEqual({
      lastMessage: "Hello world",
    });
    await manager.flush();
    expect(starts).toEqual([
      expect.objectContaining(oldEnv),
      expect.objectContaining({ ...oldEnv, ...envA }),
    ]);
    const runtimeA = manager.getAgent(agentId)!.session;
    expect(closes).toBe(1);
    starts.length = 0;

    const intended = (await storage.get(agentId))!;
    const changed = {
      ...intended,
      launchEnv: { ...intended.launchEnv, FEISHU_BOT_APP_ID: "different-app" },
    };
    await storage.upsert(changed);
    expect(await storage.get(agentId)).toEqual(changed);
    const bytesR1 = await physicalRecordText();
    expect(JSON.parse(bytesR1)).toEqual(changed);
    await expect(
      continuation()(agentId, "Forbidden temporary B", undefined, {
        FEISHU_BOT_APP_SECRET: "B",
      }),
    ).rejects.toMatchObject({
      reasonCode: "original_parent_recovery_blocked",
      cause: expect.objectContaining({
        message: "Original parent durable identity/profile differs from actual provider launch",
      }),
    });
    expect(manager.getAgent(agentId)!.session).toBe(runtimeA);
    expect(closes).toBe(1);
    expect(await storage.get(agentId)).toEqual(changed);
    expect(await physicalRecordText()).toBe(bytesR1);
    expect(
      await continuation()(agentId, "Forbidden no-env A retry").catch((cause: unknown) => cause),
    ).toBeInstanceOf(AlertTroubleshooterPendingError);
    await expect(manager.runAgent(agentId, "Forbidden ordinary A retry")).rejects.toThrow(
      /durable close\/reopen/,
    );
    await manager.flush();
    expect(starts).toEqual([]);
    expect(closes).toBe(1);
    expect(await storage.get(agentId)).toEqual(changed);
    expect(await physicalRecordText()).toBe(bytesR1);

    await storage.upsert(intended);
    await manager.reloadAgentSession(agentId);
    const durable = manager.getAgent(agentId)!.session;
    expect(durable).not.toBe(runtimeA);
    expect(closes).toBe(2);
    expect(await continuation()(agentId, "Admitted durable continuation")).toEqual({
      lastMessage: "Hello world",
    });
    expect(manager.getAgent(agentId)!.session).toBe(durable);
    expect(starts).toEqual([expect.objectContaining(oldEnv)]);
  });

  test("keeps newer temporary C usable after an obsolete original-loader A binding rejects", async () => {
    const starts: Array<{
      session: AgentSession;
      prompt: AgentPromptInput;
      env: Record<string, string>;
    }> = [];
    const launches: Array<{ session: AgentSession; env: Record<string, string> }> = [];
    let closes = 0;
    let closeBarrier:
      | { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }
      | undefined;
    const base = createTestAgentClient("codex");
    async function openSession(
      open: (adapter: AgentClient) => Promise<AgentSession>,
      env: Record<string, string> | undefined,
    ): Promise<AgentSession> {
      let session!: AgentSession;
      const adapter = createTestAgentClient("codex", {
        onStartTurn: (prompt) => starts.push({ session, prompt, env: { ...env } }),
        closeSession: async () => {
          closes++;
          const barrier = closeBarrier;
          barrier?.entered.resolve();
          await barrier?.release.promise;
        },
      });
      session = await open(adapter);
      launches.push({ session, env: { ...env } });
      return session;
    }
    client = {
      provider: base.provider,
      capabilities: base.capabilities,
      createSession: (...args) =>
        openSession((adapter) => adapter.createSession(...args), args[1]?.env),
      resumeSession: (...args) =>
        openSession((adapter) => adapter.resumeSession(...args), args[2]?.env),
      fetchCatalog: base.fetchCatalog.bind(base),
      isAvailable: base.isAvailable.bind(base),
    };
    manager = newManager();
    await originalParent();
    const persistence = manager.getAgent(agentId)!.persistence!;
    const envA = { FEISHU_BOT_APP_SECRET: "A" };
    const bindingA = await manager.loadOriginalAgentSession(agentId, persistence, envA);
    const runtimeA = manager.getAgent(agentId)!.session;
    expect(bindingA.session).toBe(runtimeA);
    expect(bindingA.requestedEnvironment).toEqual(envA);
    expect(bindingA.environment).toEqual(expect.objectContaining({ ...oldEnv, ...envA }));
    expect(launches).toHaveLength(2);
    expect(closes).toBe(1);
    await manager.flush();
    const record = (await storage.get(agentId))!;
    const cachedBytes = JSON.stringify(record);
    const physicalBytes = await physicalRecordText();
    expect(JSON.parse(physicalBytes)).toEqual(record);
    starts.length = 0;

    closeBarrier = { entered: deferred(), release: deferred() };
    try {
      const envC = { FEISHU_BOT_APP_SECRET: "C" };
      // Queue both public calls before the reload's close begins: the loader waits on A's lane.
      const reloadC = manager.reloadAgentSession(agentId, undefined, { env: envC });
      expect(manager.getAgent(agentId)!.session).toBe(runtimeA);
      const obsoleteLoader = manager
        .loadOriginalAgentSession(agentId, persistence, envA, bindingA)
        .catch((cause: unknown) => cause);
      await closeBarrier.entered.promise;
      expect(manager.getAgent(agentId)!.session).toBe(runtimeA);
      expect(closes).toBe(2);
      expect(launches).toHaveLength(2);
      closeBarrier.release.resolve();
      const reopened = await reloadC;
      const rejection = await obsoleteLoader;
      expect(rejection).toMatchObject({
        name: "OriginalAgentRecoveryError",
        message: "Original parent runtime changed before run admission",
        cause: {
          name: "Error",
          message: "Original parent runtime changed before run admission",
        },
      });
      const runtimeC = reopened.session!;
      expect(runtimeC).not.toBe(runtimeA);
      expect(manager.getAgent(agentId)!.session).toBe(runtimeC);
      expect(launches).toHaveLength(3);
      expect(launches[2]).toEqual({
        session: runtimeC,
        env: expect.objectContaining({ ...oldEnv, ...envC }),
      });
      expect(closes).toBe(2);
      expect(starts).toEqual([]);
      expect(await storage.get(agentId)).toEqual(record);
      expect(JSON.stringify(await storage.get(agentId))).toBe(cachedBytes);
      expect(await physicalRecordText()).toBe(physicalBytes);

      const noEnvResult = await continuation()(agentId, "No-env Bamboo continues C").catch(
        (cause: unknown) => cause,
      );
      expect(noEnvResult).toEqual({ lastMessage: "Hello world" });
      expect(starts).toEqual([
        { session: runtimeC, prompt: "No-env Bamboo continues C", env: launches[2]!.env },
      ]);
      const ordinaryResult = await manager.runAgent(agentId, "Ordinary run continues C");
      expect(ordinaryResult.finalText).toBe("Hello world");
      expect(starts).toEqual([
        { session: runtimeC, prompt: "No-env Bamboo continues C", env: launches[2]!.env },
        { session: runtimeC, prompt: "Ordinary run continues C", env: launches[2]!.env },
      ]);
      await manager.flush();
      expect(manager.getAgent(agentId)!.session).toBe(runtimeC);
      expect(launches).toHaveLength(3);
      expect(closes).toBe(2);
      expect((await storage.get(agentId))!.launchEnv).toEqual(record.launchEnv);
    } finally {
      closeBarrier.release.resolve();
      closeBarrier = undefined;
    }
  });

  async function retainedShutdownCandidate(rejectedCloses: number) {
    await originalParent();
    await manager.closeAgent(agentId);
    const record = (await storage.get(agentId))!;
    const bytes = await physicalRecordText();
    let closes = 0;
    let starts = 0;
    const base = createTestAgentClient("codex", { onStartTurn: () => starts++ });
    client = {
      provider: base.provider,
      capabilities: base.capabilities,
      createSession: base.createSession.bind(base),
      resumeSession: async (...args) => {
        const session = await base.resumeSession(...args);
        session.getRuntimeInfo = async () => {
          throw new Error("Runtime info unavailable");
        };
        const close = session.close.bind(session);
        session.close = async () => {
          closes++;
          if (closes <= rejectedCloses) throw new Error("Candidate close rejected");
          await close();
        };
        return session;
      },
      fetchCatalog: base.fetchCatalog.bind(base),
      isAvailable: base.isAvailable.bind(base),
    };
    manager = newManager();
    expect(
      await continuation()(agentId, "Forbidden candidate prompt", undefined, freshEnv).catch(
        (cause: unknown) => cause,
      ),
    ).toBeInstanceOf(AlertTroubleshooterPendingError);
    expect(closes).toBe(1);
    expect(manager.listAgents()).toEqual([]);
    manager.prepareForShutdown();
    await Promise.all(manager.listAgents().map((agent) => manager.closeAgent(agent.id)));
    return { record, bytes, closes: () => closes, starts: () => starts };
  }

  test("shutdown flush releases a retained unregistered original candidate without public registration", async () => {
    const candidate = await retainedShutdownCandidate(1);
    await manager.flushForShutdown();
    await storage.flush();
    expect(candidate.closes()).toBe(2);
    expect(candidate.starts()).toBe(0);
    expect(manager.listAgents()).toEqual([]);
    expect(() => manager.assertOriginalAgentRuntimeAvailable(agentId)).not.toThrow();
    expect(await storage.get(agentId)).toEqual(candidate.record);
    expect(await physicalRecordText()).toBe(candidate.bytes);
  });

  test("shutdown flush surfaces candidate cleanup failure and retains ownership for a later flush", async () => {
    const candidate = await retainedShutdownCandidate(2);
    await expect(manager.flushForShutdown()).rejects.toMatchObject({
      name: "AggregateError",
      message: "Original recovery candidate cleanup failed",
      errors: [expect.objectContaining({ message: "Candidate close rejected" })],
    });
    expect(candidate.closes()).toBe(2);
    expect(() => manager.assertOriginalAgentRuntimeAvailable(agentId)).toThrow(/unproved/);
    expect(manager.listAgents()).toEqual([]);
    expect(await physicalRecordText()).toBe(candidate.bytes);
    await manager.flushForShutdown();
    await storage.flush();
    expect(candidate.closes()).toBe(3);
    expect(candidate.starts()).toBe(0);
    expect(() => manager.assertOriginalAgentRuntimeAvailable(agentId)).not.toThrow();
    expect(await storage.get(agentId)).toEqual(candidate.record);
    expect(await physicalRecordText()).toBe(candidate.bytes);
  });

  test.each([
    "runtime-info",
    "registration-record",
    "post-resume-record",
    "delayed-runtime-info",
  ] as const)(
    "quarantines an unregistered original candidate after %s failure until supported close",
    async (boundary) => {
      await originalParent();
      await manager.closeAgent(agentId);
      const record = (await storage.get(agentId))!;
      const reached = deferred();
      const release = deferred();
      const closing = deferred();
      const rejectClose = deferred();
      let resumes = 0;
      let starts = 0;
      let closes = 0;
      const adapter = client;
      client = {
        ...adapter,
        resumeSession: async (...args) => {
          resumes++;
          const session = await adapter.resumeSession(...args);
          if (resumes !== 1) return session;
          const runtimeInfo = session.getRuntimeInfo.bind(session);
          session.getRuntimeInfo = async () => {
            reached.resolve();
            await release.promise;
            if (boundary.includes("runtime-info")) throw new Error("Runtime info unavailable");
            return runtimeInfo();
          };
          const start = session.startTurn.bind(session);
          session.startTurn = async (...turnArgs) => {
            starts++;
            return start(...turnArgs);
          };
          const close = session.close.bind(session);
          session.close = async () => {
            closes++;
            if (closes === 1) {
              closing.resolve();
              if (boundary === "delayed-runtime-info") await rejectClose.promise;
              throw new Error("Candidate close rejected");
            }
            await close();
          };
          if (boundary === "post-resume-record") {
            reached.resolve();
            await release.promise;
          }
          return session;
        },
      };
      manager = new AgentManager({
        clients: { codex: client },
        registry: storage,
        logger,
        providerDefinitions: { codex: { enabled: true, validateOptions: (options) => options } },
        rescueTimeouts: { reloadSessionCloseMs: 20 },
      });
      const continuing = continuation()(
        agentId,
        "Forbidden candidate prompt",
        undefined,
        freshEnv,
      ).catch((cause: unknown) => cause);
      try {
        await reached.promise;
        const expected =
          boundary === "runtime-info"
            ? record
            : { ...record, title: "Independent candidate title" };
        if (boundary !== "runtime-info") await storage.upsert(expected);
        release.resolve();
        if (boundary === "runtime-info") {
          expect(await continuing).toBeInstanceOf(AlertTroubleshooterPendingError);
        }
        await closing.promise;
        if (boundary === "delayed-runtime-info") {
          expect(() => manager.assertOriginalAgentRuntimeAvailable(agentId)).toThrow(
            /close|unproved/i,
          );
        }
        expect(await continuing).toBeInstanceOf(AlertTroubleshooterPendingError);
        expect(manager.getAgent(agentId)).toBeNull();
        expect(await physicalRecord()).toEqual(expected);
        expect(
          await continuation()(agentId, "Forbidden no-env prompt").catch((e: unknown) => e),
        ).toBeInstanceOf(AlertTroubleshooterPendingError);
        await expect(
          manager.loadOriginalAgentSession(agentId, record.persistence!, freshEnv),
        ).rejects.toThrow(/close|unproved/i);
        await expect(
          manager.resumeAgentFromPersistence(record.persistence!, record.config!, agentId),
        ).rejects.toThrow(/close|unproved/i);
        expect(resumes).toBe(1);
        expect(starts).toBe(0);
        rejectClose.resolve();
        // A supported close joins the pending release, or retries its rejection.
        await manager.closeAgent(agentId).catch(() => undefined);
        await manager.closeAgent(agentId);
        expect(await continuation()(agentId, "What was the marker?")).toEqual({
          lastMessage: "original-memory",
        });
        expect(resumes).toBe(2);
        expect(closes).toBe(2);
        expect((await storage.get(agentId))!.launchEnv).toEqual(oldEnv);
      } finally {
        release.resolve();
        rejectClose.resolve();
        await continuing;
      }
    },
  );

  test("preserves independent native-restore mutation on disk and returns pending", async () => {
    await originalParent();
    await manager.archiveAgent(agentId);
    const restoring = deferred();
    const release = deferred();
    vi.mocked(client.unarchiveNativeSession!).mockImplementationOnce(async () => {
      restoring.resolve();
      await release.promise;
    });
    const continuing = continuation()(
      agentId,
      "Forbidden restore mutation",
      undefined,
      freshEnv,
    ).catch((cause: unknown) => cause);
    await restoring.promise;
    const changed = {
      ...(await storage.get(agentId))!,
      title: "independent restore title",
      labels: { independent: "restore" },
      config: { model: "independent-model" },
      launchEnv: { ...oldEnv, FEISHU_BOT_APP_ID: "independent-app" },
      persistence: {
        provider: "codex",
        sessionId: "independent-session",
        nativeHandle: "independent-native",
      },
    };
    await storage.upsert(changed);
    release.resolve();
    expect(await continuing).toBeInstanceOf(AlertTroubleshooterPendingError);
    expect(await storage.get(agentId)).toEqual(changed);
    expect(await physicalRecord()).toEqual(changed);
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test("preserves independent no-env native-restore mutation with the same handle on disk", async () => {
    await originalParent();
    await manager.archiveAgent(agentId);
    const restoring = deferred();
    const release = deferred();
    let resumes = 0;
    const adapter = client;
    client = {
      ...adapter,
      unarchiveNativeSession: async () => {
        restoring.resolve();
        await release.promise;
      },
      resumeSession: async (...args) => {
        resumes++;
        return adapter.resumeSession(...args);
      },
    };
    manager = newManager();
    const continuing = continuation()(agentId, "Forbidden no-env restore prompt").catch(
      (cause: unknown) => cause,
    );
    try {
      await restoring.promise;
      const record = (await storage.get(agentId))!;
      const changed = {
        ...record,
        title: "Independent no-env title",
        labels: { independent: "no-env" },
        config: { ...record.config, model: "independent-model" },
        owner: {
          kind: "daemon" as const,
          daemonId: "independent-owner",
          executionId: "independent-task",
        },
        workspaceId: "independent-workspace",
        launchEnv: { ...oldEnv, ORIGINAL_ONLY: "independent-env" },
      };
      await storage.upsert(changed);
      release.resolve();
      expect(await continuing).toBeInstanceOf(AlertTroubleshooterPendingError);
      expect(await storage.get(agentId)).toEqual(changed);
      expect(await physicalRecord()).toEqual(changed);
      expect(resumes).toBe(0);
    } finally {
      release.resolve();
      await continuing;
    }
  });

  test.each(["wakeup", "runtime-stop"] as const)(
    "blocks loaded archived no-env %s work before close or native restore",
    async (work) => {
      await originalParent();
      await manager.archiveAgent(agentId);
      let closes = 0;
      let restores = 0;
      let resumes = 0;
      let busy = true;
      const adapter = client;
      client = {
        ...adapter,
        unarchiveNativeSession: async () => {
          restores++;
        },
        resumeSession: async (...args) => {
          resumes++;
          const session = await adapter.resumeSession(...args);
          session.hasPendingWakeup = () => work === "wakeup" && busy;
          session.canStopRuntime = async () => work !== "runtime-stop" || !busy;
          const close = session.close.bind(session);
          session.close = async () => {
            closes++;
            await close();
          };
          return session;
        },
      };
      manager = newManager();
      await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
      const originalSession = manager.getAgent(agentId)!.session;
      const record = (await storage.get(agentId))!;
      const before = await physicalRecord();
      try {
        expect(
          await continuation()(agentId, "Forbidden busy no-env prompt").catch(
            (cause: unknown) => cause,
          ),
        ).toBeInstanceOf(AlertTroubleshooterPendingError);
        expect(manager.getAgent(agentId)!.session).toBe(originalSession);
        expect(closes).toBe(0);
        expect(restores).toBe(0);
        expect(resumes).toBe(1);
        expect(await storage.get(agentId)).toEqual(record);
        expect(await physicalRecord()).toEqual(before);
      } finally {
        busy = false;
      }
    },
  );

  test("continues archived no-env history with unknown original launch identity", async () => {
    await originalParent({});
    await manager.archiveAgent(agentId);
    const record = (await storage.get(agentId))!;
    const { launchIdentity: _identity, launchEnv: _env, ...unknown } = record;
    await storage.upsert(unknown);
    manager = newManager();
    await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
    expect(await continuation()(agentId, "What was the marker?")).toEqual({
      lastMessage: "original-memory",
    });
    expect((await storage.get(agentId))!.persistence).toEqual(record.persistence);
  });

  test.each(["unloaded", "archived-history"] as const)(
    "preserves archived original bytes before unavailable optional-native adapter (%s)",
    async (residency) => {
      await originalParent();
      await manager.archiveAgent(agentId);
      let available = true;
      let checks = 0;
      let closes = 0;
      let resumes = 0;
      let starts = 0;
      const { unarchiveNativeSession: _nativeRestore, ...adapter } = client;
      client = {
        ...adapter,
        isAvailable: async () => {
          checks++;
          return available;
        },
        resumeSession: async (...args) => {
          resumes++;
          const session = await adapter.resumeSession(...args);
          const close = session.close.bind(session);
          session.close = async () => {
            closes++;
            await close();
          };
          const start = session.startTurn.bind(session);
          session.startTurn = async (...turnArgs) => {
            starts++;
            return start(...turnArgs);
          };
          return session;
        },
      };
      manager = newManager();
      if (residency === "archived-history") {
        await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
      }
      available = false;
      checks = 0;
      const record = (await storage.get(agentId))!;
      const bytes = await physicalRecordText();
      expect(
        await continuation()(agentId, "Forbidden unavailable prompt", undefined, {
          FEISHU_BOT_APP_SECRET: freshEnv.FEISHU_BOT_APP_SECRET,
        }).catch((cause: unknown) => cause),
      ).toBeInstanceOf(AlertTroubleshooterPendingError);
      expect(await storage.get(agentId)).toEqual(record);
      expect(await physicalRecordText()).toBe(bytes);
      expect(checks).toBe(1);
      expect(closes).toBe(0);
      expect(resumes).toBe(residency === "archived-history" ? 1 : 0);
      expect(starts).toBe(0);
    },
  );

  test("commits queued W3 after recovery W2 compare rejects behind a barrier-held real W1", async () => {
    await originalParent();
    await manager.closeAgent(agentId);
    const writing = deferred();
    const release = deferred();
    let blockWrite = false;
    let queueRecovery = false;
    let first = Promise.resolve();
    let thirdResult: Promise<unknown> = Promise.resolve();
    let starts = 0;
    const writes: string[] = [];
    class QueuedStorage extends AgentStorage {
      override async applySnapshot(...args: Parameters<AgentStorage["applySnapshot"]>) {
        if (!queueRecovery) return super.applySnapshot(...args);
        queueRecovery = false;
        first = this.upsert(changed);
        await writing.promise;
        expect(await this.get(agentId)).toEqual(record);
        const second = super.applySnapshot(...args);
        const third = this.upsert(finalRecord);
        thirdResult = third.then(
          () => "committed",
          (cause: unknown) => cause,
        );
        // Both public mutations enqueue after load, before W1 can finish.
        await Promise.resolve();
        release.resolve();
        return second;
      }
    }
    storage = new QueuedStorage(path.join(root, "agents"), logger, {
      writeJsonFile: async (file, next) => {
        writes.push(next.title!);
        if (blockWrite) {
          blockWrite = false;
          writing.resolve();
          await release.promise;
        }
        await writeJsonFileAtomic(file, next);
      },
    });
    const record = (await storage.get(agentId))!;
    const changed = {
      ...record,
      title: "independent W1 title",
      labels: { independent: "W1" },
      config: { model: "independent-model" },
      launchEnv: { ...oldEnv, FEISHU_BOT_APP_ID: "independent-app" },
      persistence: {
        provider: "codex",
        sessionId: "independent-session",
        nativeHandle: "independent-native",
      },
    };
    const finalRecord = {
      ...changed,
      title: "independent W3 title",
      labels: { independent: "W3" },
    };
    const base = createTestAgentClient("codex", { onStartTurn: () => starts++ });
    client = base;
    manager = newManager();
    queueRecovery = true;
    blockWrite = true;
    try {
      const result = await continuation()(
        agentId,
        "Forbidden W2 recovery prompt",
        undefined,
        freshEnv,
      ).catch((cause: unknown) => cause);
      expect(result).toBeInstanceOf(AlertTroubleshooterPendingError);
      expect(result).toMatchObject({
        cause: expect.objectContaining({
          message: expect.stringContaining("durable record changed before recovery write"),
        }),
      });
      await first;
      expect(await thirdResult).toBe("committed");
      await manager.flush();
      await storage.flush();
      expect(writes).toEqual(["independent W1 title", "independent W3 title"]);
      expect(await storage.get(agentId)).toEqual(finalRecord);
      expect(await physicalRecord()).toEqual(finalRecord);
      expect(starts).toBe(0);
    } finally {
      release.resolve();
      await first;
      await thirdResult;
    }
  });

  test("preserves queued-before-registration independent record through the real storage queue", async () => {
    await originalParent();
    await manager.closeAgent(agentId);
    manager = newManager();
    const record = (await storage.get(agentId))!;
    const changed = {
      ...record,
      title: "independent queued title",
      labels: { independent: "queued" },
      config: { model: "independent-model" },
      launchEnv: { ...oldEnv, FEISHU_BOT_APP_ID: "independent-app" },
      persistence: {
        provider: "codex",
        sessionId: "independent-session",
        nativeHandle: "independent-native",
      },
    };
    const writing = deferred();
    const release = deferred();
    const writes = storage as unknown as { writeRecord(record: typeof changed): Promise<void> };
    const writeRecord = writes.writeRecord.bind(storage);
    vi.spyOn(writes, "writeRecord").mockImplementationOnce(async (next) => {
      writing.resolve();
      await release.promise;
      return writeRecord(next);
    });
    const snapshot = storage.applySnapshot.bind(storage);
    let independent: Promise<void> | undefined;
    vi.spyOn(storage, "applySnapshot").mockImplementationOnce(async (...args) => {
      independent = storage.upsert(changed);
      await writing.promise;
      expect(await storage.get(agentId)).toEqual(record);
      const queued = snapshot(...args);
      release.resolve();
      return queued;
    });
    const start = vi.fn();
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
      const session = await resume(...args);
      const turn = session.startTurn.bind(session);
      session.startTurn = async (...turnArgs) => {
        start();
        return turn(...turnArgs);
      };
      return session;
    });
    try {
      const result = await continuation()(
        agentId,
        "Forbidden queued mutation",
        undefined,
        freshEnv,
      ).catch((cause: unknown) => cause);
      expect(result).toBeInstanceOf(AlertTroubleshooterPendingError);
      await independent;
      await manager.flush();
      expect(await storage.get(agentId)).toEqual(changed);
      expect(await physicalRecord()).toEqual(changed);
      expect(start).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await independent;
    }
  });

  test("returns pending when ordinary close is delayed after original binding returns", async () => {
    await originalParent();
    const binding = await manager.loadOriginalAgentSession(
      agentId,
      (await storage.get(agentId))!.persistence!,
      freshEnv,
    );
    const closing = deferred();
    const release = deferred();
    const close = binding.session.close.bind(binding.session);
    vi.spyOn(binding.session, "close").mockImplementation(async () => {
      closing.resolve();
      await release.promise;
      await close();
    });
    const start = vi.spyOn(binding.session, "startTurn");
    vi.spyOn(manager, "loadOriginalAgentSession").mockResolvedValue(binding);
    const run = manager.runAgent.bind(manager);
    let closeOperation: Promise<void> | undefined;
    vi.spyOn(manager, "runAgent").mockImplementationOnce(async (...args) => {
      closeOperation = manager.closeAgent(agentId);
      await closing.promise;
      return run(...args);
    });
    vi.mocked(client.createSession).mockClear();
    vi.mocked(client.resumeSession).mockClear();
    try {
      const result = await continuation()(
        agentId,
        "Forbidden closing prompt",
        undefined,
        freshEnv,
      ).catch((cause: unknown) => cause);
      expect(result).toBeInstanceOf(AlertTroubleshooterPendingError);
      expect(start).not.toHaveBeenCalled();
      expect(client.createSession).not.toHaveBeenCalled();
      expect(client.resumeSession).not.toHaveBeenCalled();
    } finally {
      release.resolve();
      await closeOperation;
    }
  });

  test("keeps delayed rejected recovery close quarantined for later no-env continuation", async () => {
    manager = new AgentManager({
      clients: { codex: client },
      registry: storage,
      logger,
      providerDefinitions: { codex: { enabled: true, validateOptions: (options) => options } },
      rescueTimeouts: { reloadSessionCloseMs: 20 },
    });
    await originalParent();
    await manager.loadOriginalAgentSession(
      agentId,
      (await storage.get(agentId))!.persistence!,
      freshEnv,
    );
    const session = manager.getAgent(agentId)!.session!;
    const closing = deferred();
    const release = deferred();
    const rejected = deferred();
    vi.spyOn(session, "close").mockImplementationOnce(async () => {
      closing.resolve();
      await release.promise;
      rejected.resolve();
      throw new Error("delayed close rejected");
    });
    const start = vi.spyOn(session, "startTurn");
    const refreshB = continuation()(agentId, "Forbidden B", undefined, {
      FEISHU_BOT_APP_SECRET: "B",
    }).catch((cause: unknown) => cause);
    await closing.promise;
    expect(await refreshB).toBeInstanceOf(AlertTroubleshooterPendingError);
    release.resolve();
    await rejected.promise;
    await Promise.resolve();
    vi.mocked(client.createSession).mockClear();
    vi.mocked(client.resumeSession).mockClear();
    const later = await continuation()(agentId, "Forbidden retained A").catch(
      (cause: unknown) => cause,
    );
    expect(later).toBeInstanceOf(AlertTroubleshooterPendingError);
    expect(start).not.toHaveBeenCalled();
    expect(client.createSession).not.toHaveBeenCalled();
    expect(client.resumeSession).not.toHaveBeenCalled();
    await manager.reloadAgentSession(agentId);
    expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject(oldEnv);
  });

  test("blocks collection after refresh instead of loading a replacement at run admission", async () => {
    await originalParent();
    const run = manager.runAgent.bind(manager);
    vi.spyOn(manager, "runAgent").mockImplementationOnce(async (id, prompt, options) => {
      await manager.closeAgent(id);
      const record = (await storage.get(id))!;
      await storage.upsert({ ...record, persistence: null });
      return run(id, prompt, options);
    });
    vi.mocked(client.createSession).mockClear();
    const error = await continuation()(agentId, "Forbidden admission", undefined, freshEnv).catch(
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(AlertTroubleshooterPendingError);
    expect(client.createSession).not.toHaveBeenCalled();
    expect((await storage.get(agentId))!.persistence).toBeNull();
  });

  test("rechecks durable identity after asynchronous prompt admission without erasing mutation", async () => {
    const original = await originalParent();
    const admission = deferred();
    const release = deferred();
    const start = vi.fn();
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
      const session = await resume(...args);
      const startTurn = session.startTurn.bind(session);
      session.startTurn = async (...turnArgs) => {
        start(...turnArgs);
        return startTurn(...turnArgs);
      };
      return session;
    });
    const composing = vi
      .spyOn(
        manager as unknown as { maybeAttachEmptySegmentHandoff: () => Promise<string> },
        "maybeAttachEmptySegmentHandoff",
      )
      .mockImplementationOnce(async () => {
        admission.resolve();
        await release.promise;
        return "Forbidden prompt";
      });
    const continuing = continuation()(agentId, "Forbidden prompt", undefined, freshEnv).catch(
      (cause: unknown) => cause,
    );
    await admission.promise;
    const mutated = {
      ...(await storage.get(agentId))!,
      launchEnv: { ...oldEnv, FEISHU_BOT_APP_ID: "changed-during-admission" },
      title: "independent mutation",
    };
    await storage.upsert(mutated);
    release.resolve();
    expect(await continuing).toBeInstanceOf(AlertTroubleshooterPendingError);
    await manager.flush();
    expect(await storage.get(agentId)).toEqual(mutated);
    expect(start).not.toHaveBeenCalled();
    expect((await manager.getTimeline(agentId)).slice(0, original.timeline.length)).toEqual(
      original.timeline,
    );
    expect(composing).toHaveBeenCalledOnce();
  });

  test.each([false, true])(
    "stale recovery preserves original credentials and blocks replaced actual sessions (replacement=%s)",
    async (replacement) => {
      const original = await originalParent();
      const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
      const attempts: string[] = [];
      vi.mocked(client.resumeSession).mockImplementation(async (...args) => {
        const session = await resume(...args);
        const start = session.startTurn.bind(session);
        session.startTurn = async (...turnArgs) => {
          attempts.push(args[2]!.env!.FEISHU_BOT_APP_SECRET!);
          if (attempts.length === 1) {
            throw new StaleProviderSessionError(session.describePersistence()!.sessionId, "test");
          }
          return start(...turnArgs);
        };
        if (replacement && vi.mocked(client.resumeSession).mock.calls.length === 2) {
          const persistence = session.describePersistence()!;
          session.describePersistence = () => ({
            ...persistence,
            sessionId: "unexpected",
            nativeHandle: "unexpected",
          });
        }
        return session;
      });
      const result = await continuation()(
        agentId,
        "What was the marker?",
        undefined,
        freshEnv,
      ).catch((cause: unknown) => cause);
      if (replacement) {
        expect(result).toBeInstanceOf(AlertTroubleshooterPendingError);
        expect(attempts).toEqual([freshEnv.FEISHU_BOT_APP_SECRET]);
      } else {
        expect(result).toEqual({ lastMessage: "original-memory" });
        expect(attempts).toEqual([freshEnv.FEISHU_BOT_APP_SECRET, freshEnv.FEISHU_BOT_APP_SECRET]);
      }
      expect((await storage.get(agentId))!.persistence).toEqual(original.record!.persistence);
    },
  );

  test("same-manager ordinary loading queued behind original recovery opens no duplicate writer", async () => {
    await originalParent();
    await manager.closeAgent(agentId);
    const started = deferred();
    const release = deferred();
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
      started.resolve();
      await release.promise;
      return resume(...args);
    });
    const recovering = continuation()(agentId, "What was the marker?", undefined, freshEnv);
    await started.promise;
    const loading = ensureAgentLoaded(agentId, {
      agentManager: manager,
      agentStorage: storage,
      logger,
    });
    release.resolve();
    expect(await recovering).toEqual({ lastMessage: "original-memory" });
    expect((await loading).session).toBe(manager.getAgent(agentId)?.session);
    expect(client.resumeSession).toHaveBeenCalledOnce();
  });

  test("stale retry rechecks its bound durable snapshot inside the queued lifecycle lane", async () => {
    await originalParent();
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
      const session = await resume(...args);
      session.startTurn = async () => {
        throw new StaleProviderSessionError(session.describePersistence()!.sessionId, "test");
      };
      return session;
    });
    const load = manager.loadOriginalAgentSession.bind(manager);
    let loads = 0;
    let mutated: Awaited<ReturnType<AgentStorage["get"]>>;
    vi.spyOn(manager, "loadOriginalAgentSession").mockImplementation(async (...args) => {
      loads += 1;
      if (loads === 2) {
        mutated = { ...(await storage.get(agentId))!, title: "mutation before stale lane" };
        await storage.upsert(mutated);
      }
      return load(...args);
    });
    const error = await continuation()(agentId, "Forbidden stale retry", undefined, freshEnv).catch(
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(AlertTroubleshooterPendingError);
    expect(client.resumeSession).toHaveBeenCalledOnce();
    await manager.flush();
    expect(await storage.get(agentId)).toEqual(mutated!);
  });

  test("independent managers loading the same ID never join another manager's initialization", async () => {
    const original = await originalParent();
    await manager.closeAgent(agentId);
    const otherStorage = new AgentStorage(path.join(root, "other-agents"), logger);
    await otherStorage.upsert(original.record!);
    const otherClient = createTestAgentClient("codex");
    const otherManager = new AgentManager({
      clients: { codex: otherClient },
      providerDefinitions: { codex: { enabled: true, validateOptions: (options) => options } },
      registry: otherStorage,
      logger,
    });
    const gate = deferred();
    const started = deferred();
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
      started.resolve();
      await gate.promise;
      return resume(...args);
    });
    const first = continuation()(agentId, "What was the marker?", undefined, freshEnv).catch(
      (cause: unknown) => cause,
    );
    try {
      await started.promise;
      const second = createBambooAgentContinuation({
        agentManager: otherManager,
        agentStorage: otherStorage,
        logger,
      })(agentId, "Independent manager", undefined, freshEnv).catch((cause: unknown) => cause);
      gate.resolve();
      await first;
      expect(await second).toEqual({ lastMessage: "Hello world" });
      expect(otherManager.getAgent(agentId)?.session).toBeTruthy();
      expect(otherManager.getAgent(agentId)?.session).not.toBe(manager.getAgent(agentId)?.session);
    } finally {
      gate.resolve();
      await first;
      await otherManager.closeAgent(agentId).catch(() => undefined);
      await otherManager.flush();
      await otherStorage.flush();
    }
  });

  test("restores a stored-but-unloaded parent after restart with its ID, Project config, memory and history", async () => {
    const original = await originalParent();
    await manager.closeAgent(agentId);
    await storage.flush();
    storage = new AgentStorage(path.join(root, "agents"), logger);
    manager = newManager();
    vi.mocked(client.createSession).mockClear();
    const run = vi.spyOn(manager, "runAgent");

    expect(manager.getAgent(agentId)).toBeNull();
    expect(await continuation()(agentId, "What was the marker?")).toEqual({
      lastMessage: "original-memory",
    });

    expect(client.createSession).not.toHaveBeenCalled();
    expect(client.resumeSession).toHaveBeenCalledExactlyOnceWith(
      original.record?.persistence,
      expect.objectContaining(original.config),
      expect.anything(),
      { purpose: "interactive" },
    );
    expect(run).toHaveBeenCalledWith(
      agentId,
      "What was the marker?",
      expect.objectContaining({
        outputSchema: undefined,
        originalSession: expect.objectContaining({ persistence: original.record!.persistence }),
      }),
    );
    expect(manager.getAgent(agentId)).toMatchObject({
      id: agentId,
      workspaceId,
      labels: original.labels,
      owner: original.owner,
      config: original.config,
      createdAt: new Date(original.record!.createdAt),
    });
    expect((await manager.getTimeline(agentId)).slice(0, original.timeline.length)).toEqual(
      original.timeline,
    );
    expect(
      (await manager.getTimeline(agentId))
        .map((item) => (item.type === "assistant_message" ? item.text : ""))
        .join(""),
    ).toBe("Hello worldoriginal-memory");
  });

  test("unarchives an exhausted-failure parent before interactive resume, retaining its workspace and session", async () => {
    const original = await originalParent();
    await expect(manager.runAgent(agentId, "Emit a turn failure")).rejects.toThrow(
      "Requested fake provider failure",
    );
    expect(manager.getAgent(agentId)?.lifecycle).toBe("error");
    await manager.archiveAgent(agentId);
    vi.mocked(client.createSession).mockClear();
    const unarchive = vi.spyOn(manager, "unarchiveSnapshot");
    const run = vi.spyOn(manager, "runAgent");
    vi.mocked(client.unarchiveNativeSession!).mockImplementation(async () => {
      expect((await storage.get(agentId))?.archivedAt).toBeTruthy();
      expect(client.resumeSession).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    });

    expect(await continuation()(agentId, "What was the marker?")).toEqual({
      lastMessage: "original-memory",
    });

    expect(unarchive).toHaveBeenCalledExactlyOnceWith(agentId, undefined, {
      expectedPersistence: original.record!.persistence,
    });
    expect(client.unarchiveNativeSession).toHaveBeenCalledExactlyOnceWith(
      original.record?.persistence,
    );
    expect(client.resumeSession).toHaveBeenCalledExactlyOnceWith(
      original.record?.persistence,
      expect.objectContaining(original.config),
      expect.anything(),
      { purpose: "interactive" },
    );
    expect(client.createSession).not.toHaveBeenCalled();
    expect(await storage.get(agentId)).toMatchObject({
      id: agentId,
      workspaceId,
      labels: original.labels,
      archivedAt: null,
      persistence: original.record?.persistence,
    });
  });

  test.each([false, true])(
    "restores runtime bot and Project env without storing it (archived=%s)",
    async (archived) => {
      const original = await originalParent();
      if (archived) await manager.archiveAgent(agentId);
      else await manager.closeAgent(agentId);
      manager = newManager();
      const resume = vi.spyOn(manager, "loadOriginalAgentSession");
      const env = {
        FEISHU_BOT_APP_ID: oldEnv.FEISHU_BOT_APP_ID,
        FEISHU_BOT_APP_SECRET: "fresh-runtime-secret",
        BYTEDCLI_CONFIG_DIR: oldEnv.BYTEDCLI_CONFIG_DIR,
        PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`,
      };

      expect(await continuation()(agentId, "What was the marker?", undefined, env)).toEqual({
        lastMessage: "original-memory",
      });
      expect(resume).toHaveBeenCalledExactlyOnceWith(agentId, original.record?.persistence, env);
      expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject(env);
      expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject({
        ORIGINAL_ONLY: oldEnv.ORIGINAL_ONLY,
        BYTEDCLI_PROFILE: oldEnv.BYTEDCLI_PROFILE,
        LARKSUITE_CLI_USER_OPEN_ID: oldEnv.LARKSUITE_CLI_USER_OPEN_ID,
      });
      await manager.reloadAgentSession(agentId);
      expect(vi.mocked(client.resumeSession).mock.calls[1]?.[2]?.env).toMatchObject(env);
      expect(manager.getAgent(agentId)?.config).not.toHaveProperty("env");
      await manager.flush();
      await storage.flush();
      const reloaded = new AgentStorage(path.join(root, "agents"), logger);
      expect(await reloaded.get(agentId)).toMatchObject({
        id: agentId,
        config: original.record?.config,
        persistence: original.record?.persistence,
        launchEnv: oldEnv,
      });
      expect(JSON.stringify(await reloaded.get(agentId))).not.toContain(env.FEISHU_BOT_APP_SECRET);
    },
  );

  test.each(["live", "archived-history"] as const)(
    "refreshes %s original in place with ephemeral env and preserves its claim and history",
    async (residency) => {
      const original = await originalParent();
      if (residency === "archived-history") {
        await manager.archiveAgent(agentId);
        await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
      }
      const session = manager.getAgent(agentId)!.session!;
      const close = vi.spyOn(session, "close");
      const run = manager.runAgent.bind(manager);
      vi.spyOn(manager, "runAgent").mockImplementation(async (id, prompt, options) => {
        expect(await manager.getTimelineRows(id)).toEqual(original.timelineRows);
        return run(id, prompt, options);
      });
      vi.mocked(client.resumeSession).mockClear();
      vi.mocked(client.createSession).mockClear();

      expect(await continuation()(agentId, "What was the marker?", undefined, freshEnv)).toEqual({
        lastMessage: "original-memory",
      });

      expect(close).toHaveBeenCalledOnce();
      expect(manager.getAgent(agentId)!.session).not.toBe(session);
      expect(client.resumeSession).toHaveBeenCalledOnce();
      expect(vi.mocked(client.resumeSession).mock.calls[0]?.[0]).toEqual(
        original.record!.persistence,
      );
      expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject({
        ...oldEnv,
        ...freshEnv,
        PASEO_WORKSPACE_ID: workspaceId,
      });
      expect(client.createSession).not.toHaveBeenCalled();
      expect(manager.getAgent(agentId)).toMatchObject({
        id: agentId,
        workspaceId,
        labels: original.labels,
        owner: original.owner,
        config: original.config,
        launchEnv: oldEnv,
      });
      await manager.reloadAgentSession(agentId);
      expect(vi.mocked(client.resumeSession).mock.calls[1]?.[2]?.env).toMatchObject({
        ...oldEnv,
        ...freshEnv,
      });
      await manager.flush();
      await storage.flush();
      expect((await storage.get(agentId))!.launchEnv).toEqual(oldEnv);
      expect(JSON.stringify(await storage.get(agentId))).not.toContain(
        freshEnv.FEISHU_BOT_APP_SECRET,
      );
    },
  );

  test("unarchives an already-loaded history parent and resumes the same provider persistence", async () => {
    const original = await originalParent();
    await manager.archiveAgent(agentId);
    await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
    const live = manager.getAgent(agentId);
    vi.mocked(client.resumeSession).mockClear();
    const unarchive = vi.spyOn(manager, "unarchiveSnapshot");

    expect(await continuation()(agentId, "What was the marker?")).toEqual({
      lastMessage: "original-memory",
    });

    expect(unarchive).toHaveBeenCalledExactlyOnceWith(agentId, undefined, {
      expectedPersistence: original.record!.persistence,
    });
    expect(manager.getAgent(agentId)?.session).not.toBe(live?.session);
    expect(client.resumeSession).toHaveBeenCalledExactlyOnceWith(
      original.record!.persistence,
      expect.anything(),
      expect.anything(),
      { purpose: "interactive" },
    );
    expect((await storage.get(agentId))?.archivedAt).toBeNull();
  });

  test("continues a live original without reloading, even if no durable record exists yet", async () => {
    await originalParent();
    const live = manager.getAgent(agentId);
    await storage.remove(agentId);
    const resume = vi.spyOn(manager, "resumeAgentFromPersistence");
    const history = vi.spyOn(live!.session!, "streamHistory");
    const unarchive = vi.spyOn(manager, "unarchiveSnapshot");
    const run = vi.spyOn(manager, "runAgent");
    const outputSchema = { type: "object", properties: { ok: { type: "boolean" } } };

    expect(await continuation()(agentId, "Return schema-valid JSON", outputSchema)).toEqual({
      lastMessage: '{"ok":true}',
    });

    expect(manager.getAgent(agentId)?.session).toBe(live?.session);
    expect(resume).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
    expect(unarchive).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledExactlyOnceWith(agentId, "Return schema-valid JSON", {
      outputSchema,
    });
  });

  test("continues a retained failed live parent without reloading its session", async () => {
    await originalParent();
    await expect(manager.runAgent(agentId, "Emit a turn failure")).rejects.toThrow(
      "Requested fake provider failure",
    );
    const session = manager.getAgent(agentId)?.session;
    const resume = vi.spyOn(manager, "resumeAgentFromPersistence");
    const history = vi.spyOn(session!, "streamHistory");

    expect(await continuation()(agentId, "What was the marker?")).toEqual({
      lastMessage: "original-memory",
    });

    expect(manager.getAgent(agentId)?.session).toBe(session);
    expect(resume).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
  });

  async function expectPending(message: RegExp, env?: Record<string, string>) {
    const run = vi.spyOn(manager, "runAgent");
    const create = vi.spyOn(manager, "createAgent");
    const error = await continuation()(agentId, "Resume original artifacts", undefined, env).catch(
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(AlertTroubleshooterPendingError);
    expect(error).toMatchObject({
      reasonCode: "original_parent_recovery_blocked",
      message: expect.stringMatching(message),
    });
    expect((error as Error).message).toContain(agentId);
    expect((error as Error).message).toMatch(/restore|recover|retry/i);
    expect(classifyBambooFailureCategory(error, (error as Error).message)).toBe(
      "evidence_validation",
    );
    expect(create).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    return error as AlertTroubleshooterPendingError;
  }

  test.each([
    { FEISHU_BOT_APP_ID: "another-app" },
    { FEISHU_APP_ID: "another-app" },
    { BYTEDCLI_PROFILE: "another-profile" },
    { LARKSUITE_CLI_USER_OPEN_ID: "another-user" },
  ])("rejects live identity changes %j before closing", async (changed) => {
    await originalParent();
    const close = vi.spyOn(manager.getAgent(agentId)!.session!, "close");
    vi.mocked(client.createSession).mockClear();
    await expectPending(/identity|profile/i, { ...freshEnv, ...changed });
    expect(close).not.toHaveBeenCalled();
    expect(client.resumeSession).not.toHaveBeenCalled();
    expect(client.createSession).not.toHaveBeenCalled();
  });

  test.each(["live", "stored"] as const)(
    "blocks unknown original identity instead of introducing the current identity (%s)",
    async (residency) => {
      await originalParent({ ORIGINAL_ONLY: "keep" });
      if (residency === "stored") await manager.closeAgent(agentId);
      vi.mocked(client.createSession).mockClear();
      await expectPending(/unknown.*identity|identity.*unknown/i, freshEnv);
      expect(client.resumeSession).not.toHaveBeenCalled();
      expect(client.createSession).not.toHaveBeenCalled();
    },
  );

  test.each([undefined, "old-user-token"])(
    "blocks OAuth token replacement with unknown original actor (old token=%s)",
    async (token) => {
      const env: Record<string, string> = {
        FEISHU_BOT_APP_ID: oldEnv.FEISHU_BOT_APP_ID,
        BYTEDCLI_PROFILE: oldEnv.BYTEDCLI_PROFILE,
        ...(token ? { LARKSUITE_CLI_USER_ACCESS_TOKEN: token } : {}),
      };
      await originalParent(env);
      vi.mocked(client.createSession).mockClear();
      await expectPending(/unknown.*identity|identity.*unknown/i, {
        LARKSUITE_CLI_USER_ACCESS_TOKEN: "fresh-user-token",
      });
      expect(client.resumeSession).not.toHaveBeenCalled();
      expect(client.createSession).not.toHaveBeenCalled();
    },
  );

  test("rejects a live parent without trusted persistence instead of creating", async () => {
    await originalParent();
    await storage.remove(agentId);
    vi.mocked(client.createSession).mockClear();
    await expectPending(/persistence|session/i, freshEnv);
    expect(client.resumeSession).not.toHaveBeenCalled();
    expect(client.createSession).not.toHaveBeenCalled();
  });

  test("rejects unrelated active work without interrupting it", async () => {
    await originalParent();
    const interrupt = vi.spyOn(manager.getAgent(agentId)!.session!, "interrupt");
    const close = vi.spyOn(manager.getAgent(agentId)!.session!, "close");
    turnGate = deferred();
    const run = manager.runAgent(agentId, "Unrelated active work");
    await manager.waitForAgentRunStart(agentId);
    vi.mocked(client.createSession).mockClear();
    await expectPending(/active|busy|work/i, freshEnv);
    expect(close).not.toHaveBeenCalled();
    expect(interrupt).not.toHaveBeenCalled();
    turnGate.resolve();
    await run;
  });

  test("holds writer exclusion through delayed close and resumes before a queued archive", async () => {
    await originalParent();
    const gate = deferred();
    const closing = deferred();
    const session = manager.getAgent(agentId)!.session!;
    const close = session.close.bind(session);
    vi.spyOn(session, "close").mockImplementation(async () => {
      closing.resolve();
      await gate.promise;
      await close();
    });
    const resume = continuation()(agentId, "What was the marker?", undefined, freshEnv).catch(
      (error: unknown) => error,
    );
    try {
      await closing.promise;
      await expect(manager.runAgent(agentId, "Concurrent work")).rejects.toThrow(
        /active|busy|close/i,
      );
      const archive = manager.archiveAgent(agentId);
      expect(client.resumeSession).not.toHaveBeenCalled();
      gate.resolve();
      await resume;
      await archive;
      expect(client.resumeSession).toHaveBeenCalledOnce();
      expect((await storage.get(agentId))!.archivedAt).toBeTruthy();
      expect((await storage.get(agentId))!.launchEnv).toEqual(oldEnv);
    } finally {
      gate.resolve();
      await resume;
    }
  });

  test("leaves a failed live close pending without reopening another writer", async () => {
    await originalParent();
    const cause = new Error("original close failed");
    vi.spyOn(manager.getAgent(agentId)!.session!, "close").mockRejectedValueOnce(cause);
    vi.mocked(client.createSession).mockClear();
    expect(await expectPending(/original close failed/, freshEnv)).toHaveProperty("cause", cause);
    expect(client.resumeSession).not.toHaveBeenCalled();
    expect(client.createSession).not.toHaveBeenCalled();
    expect(manager.getAgent(agentId)!.lifecycle).toBe("error");
    expect((await storage.get(agentId))!.launchEnv).toEqual(oldEnv);
    await manager.reloadAgentSession(agentId);
    expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject(oldEnv);
  });

  test("applies fresh env after joining a concurrent loader of the exact original", async () => {
    const original = await originalParent();
    await manager.closeAgent(agentId);
    const resumeStarted = deferred();
    const releaseResume = deferred();
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    vi.mocked(client.resumeSession).mockImplementationOnce(async (...args) => {
      resumeStarted.resolve();
      await releaseResume.promise;
      return resume(...args);
    });
    const loading = ensureAgentLoaded(agentId, {
      agentManager: manager,
      agentStorage: storage,
      logger,
    });
    await resumeStarted.promise;
    const continuing = continuation()(agentId, "What was the marker?", undefined, freshEnv);
    releaseResume.resolve();

    expect(await continuing).toEqual({ lastMessage: "original-memory" });
    await loading;
    expect(vi.mocked(client.resumeSession)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(client.resumeSession).mock.calls[0]?.[0]).toEqual(
      original.record!.persistence,
    );
    expect(vi.mocked(client.resumeSession).mock.calls[1]?.[0]).toEqual(
      original.record!.persistence,
    );
    expect(vi.mocked(client.resumeSession).mock.calls[1]?.[2]?.env).toMatchObject({
      ...oldEnv,
      ...freshEnv,
    });
  });

  test("rejects a concurrent loader replacement without closing or running it", async () => {
    const original = await originalParent();
    await manager.closeAgent(agentId);
    await storage.upsert({ ...original.record!, persistence: null });
    const createStarted = deferred();
    const releaseCreate = deferred();
    const create = vi.mocked(client.createSession).getMockImplementation()!;
    vi.mocked(client.createSession).mockImplementationOnce(async (...args) => {
      createStarted.resolve();
      await releaseCreate.promise;
      return create(...args);
    });
    vi.spyOn(manager, "waitForAgentClose").mockResolvedValue();
    const loadingReplacement = ensureAgentLoaded(agentId, {
      agentManager: manager,
      agentStorage: storage,
      logger,
    });
    await createStarted.promise;
    await storage.upsert(original.record!);
    const originalRead = deferred();
    const get = storage.get.bind(storage);
    vi.spyOn(storage, "get").mockImplementation(async (id) => {
      const record = await get(id);
      if (record?.persistence?.sessionId === original.record!.persistence?.sessionId) {
        originalRead.resolve();
      }
      return record;
    });
    const close = vi.spyOn(manager, "closeAgent");
    const run = vi.spyOn(manager, "runAgent");
    const continuing = continuation()(agentId, "Do not run replacement", undefined, freshEnv);
    await originalRead.promise;
    releaseCreate.resolve();

    const replacement = await loadingReplacement;
    const error = await continuing.catch((cause: unknown) => cause);
    expect(manager.getAgent(agentId)?.session).toBe(replacement.session);
    expect(manager.getAgent(agentId)?.persistence).not.toEqual(original.record!.persistence);
    expect(error).toBeInstanceOf(AlertTroubleshooterPendingError);
    expect((error as Error).message).toMatch(/persistence|original|replacement/i);
    expect(close).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  test.each(["missing", "changed"] as const)(
    "blocks env resume when the durable original is %s inside the lifecycle lane",
    async (mutation) => {
      const original = await originalParent();
      await manager.closeAgent(agentId);
      const get = storage.get.bind(storage);
      let reads = 0;
      vi.spyOn(storage, "get").mockImplementation(async (id) => {
        const record = await get(id);
        reads += 1;
        if (reads === 2 && record) {
          if (mutation === "missing") {
            await storage.remove(id);
          } else {
            await storage.upsert({
              ...record,
              persistence: {
                ...record.persistence!,
                sessionId: "replacement-session",
                nativeHandle: "replacement-native-handle",
              },
            });
          }
        }
        return record;
      });
      vi.mocked(client.resumeSession).mockClear();

      await expectPending(/persistence|original|session/i, freshEnv);

      expect(client.resumeSession).not.toHaveBeenCalled();
      expect(manager.getAgent(agentId)).toBeNull();
      if (mutation === "changed") {
        expect((await get(agentId))?.persistence).not.toEqual(original.record!.persistence);
      }
    },
  );

  test.each(["null", "mismatched"] as const)(
    "blocks archived history recovery with a %s live handle before close",
    async (handleState) => {
      await originalParent();
      await manager.archiveAgent(agentId);
      await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
      const liveAgents = (
        manager as unknown as {
          agents: Map<
            string,
            {
              persistence: { provider: "codex"; sessionId: string } | null;
              session: { close(): Promise<void>; canStopRuntime?: () => Promise<boolean> };
            }
          >;
        }
      ).agents;
      const live = liveAgents.get(agentId)!;
      const close = vi.spyOn(live.session, "close");
      const canStopRuntime = vi.fn(async () => true);
      live.session.canStopRuntime = canStopRuntime;
      live.persistence =
        handleState === "null" ? null : { provider: "codex", sessionId: "unrelated-session" };

      await expectPending(/persistence|original|session/i, freshEnv);

      expect(close).not.toHaveBeenCalled();
      expect(canStopRuntime).not.toHaveBeenCalled();
      expect(client.unarchiveNativeSession).not.toHaveBeenCalled();
    },
  );

  test("blocks archived history recovery with an in-flight permission response before close", async () => {
    await originalParent();
    await manager.archiveAgent(agentId);
    await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
    const live = manager.getAgent(agentId)!;
    const close = vi.spyOn(live.session!, "close");
    live.inFlightPermissionResponses.add("permission-response");

    await expectPending(/active|busy|work/i, freshEnv);

    expect(close).not.toHaveBeenCalled();
    expect(client.unarchiveNativeSession).not.toHaveBeenCalled();
    live.inFlightPermissionResponses.clear();
  });

  test("rejects an archived history actual replacement even when managed metadata says original", async () => {
    await originalParent();
    await manager.archiveAgent(agentId);
    await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
    const session = manager.getAgent(agentId)!.session!;
    const persistence = session.describePersistence()!;
    vi.spyOn(session, "describePersistence").mockReturnValue({
      ...persistence,
      sessionId: "unexpected-history",
      nativeHandle: "unexpected-history",
    });
    const close = vi.spyOn(session, "close");
    await expectPending(/original|session/i, freshEnv);
    expect(close).not.toHaveBeenCalled();
    expect(client.unarchiveNativeSession).not.toHaveBeenCalled();
  });

  test("does not infer original identity from a standalone LarkSuite credential", async () => {
    await originalParent({ LARKSUITE_CLI_TENANT_ACCESS_TOKEN: "old-token" });
    await expectPending(/unknown.*identity|identity.*unknown/i, {
      LARKSUITE_CLI_TENANT_ACCESS_TOKEN: "fresh-token",
    });
  });

  test("leaves failed live resume recoverable with the same durable original", async () => {
    const original = await originalParent();
    const cause = new Error("original resume failed");
    vi.mocked(client.resumeSession).mockRejectedValueOnce(cause);
    vi.mocked(client.createSession).mockClear();
    expect(await expectPending(/original resume failed/, freshEnv)).toHaveProperty("cause", cause);
    expect(manager.getAgent(agentId)).toBeNull();
    expect(client.createSession).not.toHaveBeenCalled();
    expect(await storage.get(agentId)).toMatchObject({
      persistence: original.record!.persistence,
      launchEnv: oldEnv,
      workspaceId,
      labels: original.labels,
      config: original.record!.config,
    });
    // A failed candidate must not become the credentials used by a later ordinary resume.
    expect(await continuation()(agentId, "What was the marker?")).toEqual({
      lastMessage: "original-memory",
    });
    expect(vi.mocked(client.resumeSession).mock.calls[1]?.[2]?.env).toMatchObject(oldEnv);
    expect(await continuation()(agentId, "What was the marker?", undefined, freshEnv)).toEqual({
      lastMessage: "original-memory",
    });
  });

  test("leaves a missing stored original actionable pending instead of creating a new parent", async () => {
    await expectPending(/not found|missing/i);
    expect(client.createSession).not.toHaveBeenCalled();
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test.each([
    { name: "missing", persistence: null },
    { name: "empty session ID", persistence: { provider: "codex", sessionId: "" } },
    {
      name: "unregistered provider",
      persistence: { provider: "missing-provider", sessionId: "old" },
    },
    { name: "mismatched provider", persistence: { provider: "claude", sessionId: "old" } },
  ])(
    "blocks recovery with $name persistence without a stored-config fallback",
    async ({ persistence }) => {
      const original = await originalParent();
      await manager.closeAgent(agentId);
      await storage.upsert({ ...original.record!, persistence });
      vi.mocked(client.createSession).mockClear();

      await expectPending(/persistence|provider|session/i);
      expect(client.createSession).not.toHaveBeenCalled();
      expect(client.resumeSession).not.toHaveBeenCalled();
    },
  );

  test("preserves a storage failure as pending with its cause and does not run", async () => {
    const cause = new Error("storage unreadable");
    vi.spyOn(storage, "get").mockRejectedValue(cause);

    expect(await expectPending(/storage unreadable/)).toHaveProperty("cause", cause);
  });

  test("leaves an archived original pending when native unarchive fails", async () => {
    await originalParent();
    await manager.archiveAgent(agentId);
    const cause = new Error("native restore failed");
    vi.mocked(client.unarchiveNativeSession!).mockRejectedValue(cause);

    expect(await expectPending(/native restore failed/)).toHaveProperty("cause", cause);
    expect((await storage.get(agentId))?.archivedAt).toBeTruthy();
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test("does not run if unarchive returns false while the parent remains archived", async () => {
    await originalParent();
    await manager.archiveAgent(agentId);
    vi.spyOn(manager, "unarchiveSnapshot").mockResolvedValue(false);

    await expectPending(/archived/i);
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test("leaves provider resume failure pending without replacing the original session", async () => {
    const original = await originalParent();
    await manager.closeAgent(agentId);
    const cause = new Error("original session unavailable");
    vi.mocked(client.resumeSession).mockRejectedValue(cause);
    vi.mocked(client.createSession).mockClear();

    expect(await expectPending(/original session unavailable/)).toHaveProperty("cause", cause);
    expect((await storage.get(agentId))?.persistence).toEqual(original.record?.persistence);
    expect(client.createSession).not.toHaveBeenCalled();
  });

  test("does not run when history hydration fails", async () => {
    await originalParent();
    await manager.closeAgent(agentId);
    manager = newManager();
    const cause = new Error("history unreadable");
    const resume = vi.mocked(client.resumeSession).getMockImplementation()!;
    vi.mocked(client.resumeSession).mockImplementation(async (...args) => {
      const session = await resume(...args);
      session.streamHistory = async function* () {
        yield await Promise.reject(cause);
      };
      return session;
    });

    expect(await expectPending(/history unreadable/)).toHaveProperty("cause", cause);
    expect(await expectPending(/history unreadable/)).toHaveProperty("cause", cause);
  });

  test("rejects the loader's create-from-config fallback if persistence disappears mid-load", async () => {
    await originalParent();
    await manager.closeAgent(agentId);
    vi.mocked(client.createSession).mockClear();
    const get = storage.get.bind(storage);
    let reads = 0;
    vi.spyOn(storage, "get").mockImplementation(async (id) => {
      const record = await get(id);
      reads += 1;
      return reads === 1 || !record ? record : { ...record, persistence: null };
    });

    await expectPending(/persistence|original.*session/i);
    expect(client.createSession).not.toHaveBeenCalled();
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test("does not run a parent archived concurrently during history hydration", async () => {
    await originalParent();
    await manager.closeAgent(agentId);
    const resume = manager.loadOriginalAgentSession.bind(manager);
    vi.spyOn(manager, "loadOriginalAgentSession").mockImplementation(async (...args) => {
      const snapshot = await resume(...args);
      await manager.archiveSnapshot(agentId, new Date().toISOString());
      return snapshot;
    });

    const error = await continuation()(
      agentId,
      "Forbidden archived run",
      undefined,
      freshEnv,
    ).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AlertTroubleshooterPendingError);
    expect(manager.getAgent(agentId)).toBeNull();
    expect((await storage.get(agentId))?.archivedAt).toBeTruthy();
  });

  test("preserves actual run failures for the existing execution failure policy", async () => {
    await originalParent();
    const cause = new Error("HTTP 503 during original parent run");
    vi.spyOn(manager, "runAgent").mockRejectedValue(cause);

    await expect(continuation()(agentId, "Resume original artifacts")).rejects.toBe(cause);
    expect(classifyBambooFailureCategory(cause, cause.message)).toBe("transient_external");
  });
});
