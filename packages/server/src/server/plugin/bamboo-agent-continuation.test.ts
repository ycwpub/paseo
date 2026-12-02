import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "../agent/agent-manager.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import { AgentStorage } from "../agent/agent-storage.js";
import type { AgentClient } from "../agent/agent-sdk-types.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import { classifyBambooFailureCategory } from "./bamboo-failure-taxonomy.js";
import { createBambooAgentContinuation } from "./bamboo-agent-continuation.js";

const agentId = "00000000-0000-4000-8000-000000000401";
const workspaceId = "bamboo-original-workspace";
const logger = createTestLogger();

describe("Bamboo original parent continuation", () => {
  let root: string;
  let storage: AgentStorage;
  let manager: AgentManager;
  let client: AgentClient;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "bamboo-agent-continuation-"));
    storage = new AgentStorage(path.join(root, "agents"), logger);
    const base = createTestAgentClient("codex");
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

  async function originalParent() {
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
      providerOptions: { approval_policy: "never" },
    };
    const labels = { assistantId: "original-assistant", alertQueueItemId: "original-task" };
    const owner = {
      kind: "daemon" as const,
      daemonId: "original-daemon",
      executionId: "original-task",
    };
    await manager.createAgent(config, agentId, { workspaceId, labels, owner });
    await manager.runAgent(agentId, 'Remember this marker "original-memory".');
    await manager.flush();
    return {
      config,
      labels,
      owner,
      record: await storage.get(agentId),
      timeline: manager.getTimeline(agentId),
    };
  }

  function continuation() {
    return createBambooAgentContinuation({ agentManager: manager, agentStorage: storage, logger });
  }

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
      undefined,
    );
    expect(run).toHaveBeenCalledWith(agentId, "What was the marker?", { outputSchema: undefined });
    expect(manager.getAgent(agentId)).toMatchObject({
      id: agentId,
      workspaceId,
      labels: original.labels,
      owner: original.owner,
      config: original.config,
      createdAt: new Date(original.record!.createdAt),
    });
    expect(manager.getTimeline(agentId).slice(0, original.timeline.length)).toEqual(
      original.timeline,
    );
    expect(
      manager
        .getTimeline(agentId)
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

    expect(unarchive).toHaveBeenCalledExactlyOnceWith(agentId);
    expect(client.unarchiveNativeSession).toHaveBeenCalledExactlyOnceWith(
      original.record?.persistence,
    );
    expect(client.resumeSession).toHaveBeenCalledExactlyOnceWith(
      original.record?.persistence,
      expect.objectContaining(original.config),
      expect.anything(),
      undefined,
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
      const resume = vi.spyOn(manager, "resumeAgentFromPersistence");
      const env = {
        FEISHU_BOT_APP_ID: "resumed-bot",
        FEISHU_BOT_APP_SECRET: "fresh-runtime-secret",
        BYTEDCLI_CONFIG_DIR: path.join(root, "project-auth"),
        PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`,
      };

      expect(await continuation()(agentId, "What was the marker?", undefined, env)).toEqual({
        lastMessage: "original-memory",
      });
      expect(resume).toHaveBeenCalledExactlyOnceWith(
        original.record?.persistence,
        expect.objectContaining(original.config),
        agentId,
        expect.objectContaining({ env, workspaceId, owner: original.owner }),
        undefined,
      );
      expect(vi.mocked(client.resumeSession).mock.calls[0]?.[2]?.env).toMatchObject(env);
      expect(manager.getAgent(agentId)?.config).not.toHaveProperty("env");
      await manager.flush();
      await storage.flush();
      const reloaded = new AgentStorage(path.join(root, "agents"), logger);
      expect(await reloaded.get(agentId)).toMatchObject({
        id: agentId,
        config: original.record?.config,
        persistence: original.record?.persistence,
      });
      expect(JSON.stringify(await reloaded.get(agentId))).not.toContain(env.FEISHU_BOT_APP_SECRET);
    },
  );

  test("unarchives an already-loaded history parent without replacing its runtime", async () => {
    await originalParent();
    await manager.archiveAgent(agentId);
    await ensureAgentLoaded(agentId, { agentManager: manager, agentStorage: storage, logger });
    const live = manager.getAgent(agentId);
    vi.mocked(client.resumeSession).mockClear();
    const unarchive = vi.spyOn(manager, "unarchiveSnapshot");

    expect(await continuation()(agentId, "What was the marker?")).toEqual({
      lastMessage: "original-memory",
    });

    expect(unarchive).toHaveBeenCalledExactlyOnceWith(agentId);
    expect(manager.getAgent(agentId)?.session).toBe(live?.session);
    expect(client.resumeSession).not.toHaveBeenCalled();
    expect((await storage.get(agentId))?.archivedAt).toBeNull();
  });

  test("continues a live original without reloading, even if no durable record exists yet", async () => {
    await originalParent();
    const live = manager.getAgent(agentId);
    await storage.remove(agentId);
    const resume = vi.spyOn(manager, "resumeAgentFromPersistence");
    const hydrate = vi.spyOn(manager, "hydrateTimelineFromProvider");
    const unarchive = vi.spyOn(manager, "unarchiveSnapshot");
    const run = vi.spyOn(manager, "runAgent");
    const outputSchema = { type: "object", properties: { ok: { type: "boolean" } } };

    expect(await continuation()(agentId, "Return schema-valid JSON", outputSchema)).toEqual({
      lastMessage: '{"ok":true}',
    });

    expect(manager.getAgent(agentId)?.session).toBe(live?.session);
    expect(resume).not.toHaveBeenCalled();
    expect(hydrate).not.toHaveBeenCalled();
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
    const hydrate = vi.spyOn(manager, "hydrateTimelineFromProvider");

    expect(await continuation()(agentId, "What was the marker?")).toEqual({
      lastMessage: "original-memory",
    });

    expect(manager.getAgent(agentId)?.session).toBe(session);
    expect(resume).not.toHaveBeenCalled();
    expect(hydrate).not.toHaveBeenCalled();
  });

  async function expectPending(message: RegExp) {
    const run = vi.spyOn(manager, "runAgent");
    const create = vi.spyOn(manager, "createAgent");
    const error = await continuation()(agentId, "Resume original artifacts").catch(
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
    const cause = new Error("history unreadable");
    vi.spyOn(manager, "hydrateTimelineFromProvider").mockRejectedValue(cause);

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

    await expectPending(/persistence disappeared/i);
    expect(client.createSession).not.toHaveBeenCalled();
    expect(client.resumeSession).not.toHaveBeenCalled();
  });

  test("does not run a parent archived concurrently during history hydration", async () => {
    await originalParent();
    await manager.closeAgent(agentId);
    const hydrate = manager.hydrateTimelineFromProvider.bind(manager);
    vi.spyOn(manager, "hydrateTimelineFromProvider").mockImplementation(async (id, options) => {
      await hydrate(id, options);
      await manager.archiveSnapshot(id, new Date().toISOString());
    });

    await expectPending(/archived/i);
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
