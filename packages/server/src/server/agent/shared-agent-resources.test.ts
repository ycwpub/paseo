import { afterEach, describe, expect, test, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentManager, type CreateAgentOptions } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { SkillMaterializer } from "../skill/skill-materializer.js";
import type { AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import type { McpServer, Skill } from "@getpaseo/protocol/messages";
import {
  listSharedSkillCommands,
  resolveSharedSkillInvocation,
  withSharedMcpServers,
} from "./shared-agent-resources.js";

function makeMcpServer(id: string, name: string): McpServer {
  const timestamp = Date.now();
  return {
    id,
    name,
    enabled: true,
    transport: { type: "http", url: `http://127.0.0.1/${id}` },
    createdAt: timestamp,
    updatedAt: timestamp,
    originalJson: "{}",
  };
}

function makeCodexAppMcpServer(): McpServer {
  const timestamp = Date.now();
  return {
    id: "mcp-codex-node-repl",
    name: "node_repl",
    enabled: true,
    transport: {
      type: "stdio",
      command: "/Applications/Codex.app/Contents/Resources/cua_node/bin/node_repl",
      env: {
        NODE_REPL_NODE_PATH: "/Applications/Codex.app/Contents/Resources/cua_node/bin/node",
      },
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    originalJson: '{"__paseoImported":true}',
  };
}

function makeSkill(id: string, name: string): Skill {
  const timestamp = Date.now();
  return {
    id,
    name,
    description: `${name} description`,
    source: "user",
    enabled: true,
    content: `${name} body`,
    tags: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function setupS1() {
  const root = mkdtempSync(join(tmpdir(), "b05-s1-resources-"));
  const logger = createTestLogger();
  const storage = new AgentStorage(join(root, "storage"), logger);
  const client = createTestAgentClient("codex", { supportsMcpServers: true });
  const originalCreate = client.createSession.bind(client);
  const create = vi.spyOn(client, "createSession");
  const resume = vi.spyOn(client, "resumeSession");
  const materializer = new SkillMaterializer({
    paseoHome: root,
    homeDir: root,
    targetDirs: [join(root, "global")],
    logger,
  });
  const sync = vi.spyOn(materializer, "syncForWorkspace");
  let overlay = "host-1";
  const manager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger,
    mcpStore: { list: () => [makeMcpServer("old", "old"), makeMcpServer("new", "new")] },
    skillStore: { list: () => [makeSkill("old", "old"), makeSkill("new", "new")] },
    skillMaterializer: materializer,
    projectToolAuditLaunchContextFactory: async () => ({ env: { HOST_OVERLAY: overlay } }),
  });
  cleanups.push(async () => {
    manager.prepareForShutdown();
    await Promise.all(manager.listAgents().map((agent) => manager.closeAgent(agent.id)));
    await manager.flushForShutdown();
    await storage.flush();
    rmSync(root, { recursive: true, force: true });
  });
  const createAgent = (options: Partial<CreateAgentOptions> = {}) =>
    manager.createAgent({ provider: "codex", cwd: root }, undefined, {
      workspaceId: "ws-s1",
      ...options,
    });
  return {
    root,
    storage,
    client,
    originalCreate,
    create,
    resume,
    materializer,
    sync,
    manager,
    createAgent,
    updateOverlay: () => {
      overlay = "host-2";
    },
  };
}

test("S1 reload keeps immutable caller env but regenerates Host overlay without persistence", async () => {
  const f = setupS1();
  const env = { S1_SECRET: "fixture-secret", HOST_OVERLAY: "caller" };
  const pending = f.createAgent({ env, launchEnvOverlay: { FIRST_LAUNCH_ONLY: "host-value" } });
  env.S1_SECRET = "mutated";
  const agent = await pending;
  expect(f.create.mock.calls[0]![1]?.env).toMatchObject({
    S1_SECRET: "fixture-secret",
    FIRST_LAUNCH_ONLY: "host-value",
    HOST_OVERLAY: "host-1",
  });
  const snapshot = (
    f.manager as unknown as {
      callerEnvByAgent: Map<string, Record<string, string>>;
    }
  ).callerEnvByAgent.get(agent.id);
  expect(snapshot).toEqual({ S1_SECRET: "fixture-secret", HOST_OVERLAY: "caller" });
  f.updateOverlay();
  await f.manager.reloadAgentSession(agent.id);
  expect(f.resume.mock.calls[0]![2]?.env).toMatchObject({
    S1_SECRET: "fixture-secret",
    HOST_OVERLAY: "host-2",
  });
  expect(f.resume.mock.calls[0]![2]?.env).not.toHaveProperty("FIRST_LAUNCH_ONLY");
  await f.storage.flush();
  const files = readdirSync(join(f.root, "storage"));
  for (const file of files.filter((name) => name.endsWith(".json"))) {
    expect(readFileSync(join(f.root, "storage", file), "utf8")).not.toContain("fixture-secret");
  }
  expect(JSON.stringify(f.manager.getAgent(agent.id))).not.toContain("fixture-secret");
});

test("S1 runtimeInfo-created thread persists complete provider native metadata", async () => {
  const f = setupS1();
  f.create.mockImplementation(async (...args) => {
    const session = await f.originalCreate(...args);
    let ready = false;
    const getInfo = session.getRuntimeInfo.bind(session);
    session.getRuntimeInfo = async () => {
      ready = true;
      return getInfo();
    };
    session.describePersistence = () =>
      ready
        ? {
            provider: "codex",
            sessionId: session.id,
            nativeHandle: session.id,
            metadata: {
              codexHome: "/fixture/native-home",
              threadId: session.id,
              model: "native-model",
            },
          }
        : null;
    return session;
  });
  const agent = await f.createAgent();
  expect(agent.persistence).toMatchObject({
    nativeHandle: agent.runtimeInfo?.sessionId,
    metadata: { codexHome: "/fixture/native-home", model: "native-model" },
  });
  await f.storage.flush();
  expect(await f.storage.get(agent.id)).toMatchObject({ persistence: agent.persistence });
});

function readPhysicalPersistence(root: string, id: string) {
  const file = readdirSync(join(root, "storage"), { recursive: true }).find(
    (entry) => typeof entry === "string" && entry.endsWith(`${id}.json`),
  );
  expect(file).toBeDefined();
  return JSON.parse(readFileSync(join(root, "storage", String(file)), "utf8")).persistence;
}

test("S1 F2 cancel timeout recovery keeps old native resources when outer resume fails", async () => {
  const f = setupS1();
  const agent = await f.createAgent({
    selectedMcpServerIds: ["old"],
    selectedSkillIds: ["old"],
  });
  const old = (f.manager.getAgent(agent.id) as unknown as { session: AgentSession }).session;
  const closed = vi.spyOn(old, "close");
  vi.spyOn(old, "startTurn").mockResolvedValue({ turnId: "s1-stuck-turn" });
  vi.spyOn(old, "interrupt").mockResolvedValue();
  await f.manager.appendTimelineItem(agent.id, {
    type: "assistant_message",
    text: "retained fixture history",
  });
  const stream = f.manager.streamAgent(agent.id, "fixture no provider request");
  expect((await stream.next()).value?.type).toBe("turn_started");
  let recovered!: AgentSession;
  f.resume.mockImplementationOnce(async (...args) => {
    recovered = await Object.getPrototypeOf(f.client).resumeSession.apply(f.client, args);
    return recovered;
  });
  f.resume.mockRejectedValueOnce(new Error("outer resume failed"));
  try {
    await expect(
      f.manager.applySessionResourceSelection(agent.id, {
        selectedMcpServerIds: ["new"],
        selectedSkillIds: ["new"],
      }),
    ).rejects.toThrow("outer resume failed");
    const current = f.manager.getAgent(agent.id) as unknown as { session: AgentSession };
    expect(f.resume).toHaveBeenCalledTimes(2);
    expect(current.session).toBe(recovered);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(current.session.describePersistence()?.sessionId).toBe(agent.persistence?.sessionId);
    expect(Object.keys(current.session.describePersistence()?.metadata?.mcpServers ?? {})).toEqual([
      "old",
    ]);
    const state = f.manager as unknown as {
      selectedMcpServerIdsByAgent: Map<string, unknown>;
      selectedSkillIdsByAgent: Map<string, unknown>;
    };
    expect(state.selectedMcpServerIdsByAgent.get(agent.id)).toEqual(["old"]);
    expect(state.selectedSkillIdsByAgent.get(agent.id)).toEqual(["old"]);
    expect(existsSync(join(f.root, ".agents/skills/old"))).toBe(true);
    expect(existsSync(join(f.root, ".agents/skills/new"))).toBe(false);
  } finally {
    await stream.return(undefined);
  }
}, 15_000);

test.each([
  { outcome: "reject", phase: "outer" },
  { outcome: "resolve", phase: "outer" },
  { outcome: "reject", phase: "recovery" },
  { outcome: "resolve", phase: "recovery" },
] as const)(
  "R2 close and same-ID create retain new ownership after late $phase $outcome",
  async ({ outcome, phase }) => {
    const f = setupS1();
    const leases = new Set<AgentSession>();
    const trackLease = (session: AgentSession) => {
      leases.add(session);
      const close = session.close.bind(session);
      vi.spyOn(session, "close").mockImplementation(async () => {
        await close();
        leases.delete(session);
      });
      return session;
    };
    const agent = await f.createAgent({
      env: { R2_PRIVATE: "old-secret" },
      selectedMcpServerIds: ["old"],
      selectedSkillIds: ["old"],
    });
    const old = (f.manager.getAgent(agent.id) as unknown as { session: AgentSession }).session;
    trackLease(old);
    vi.spyOn(old, "startTurn").mockResolvedValue({ turnId: "r2-stuck-turn" });
    vi.spyOn(old, "interrupt").mockResolvedValue();
    const stream = f.manager.streamAgent(agent.id, "fixture no provider request");
    expect((await stream.next()).value?.type).toBe("turn_started");
    let ready!: () => void;
    const waiting = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let finish!: (session: AgentSession) => void;
    let fail!: (error: Error) => void;
    const pending = new Promise<AgentSession>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    const resumeNative = Object.getPrototypeOf(f.client).resumeSession.bind(f.client);
    const resumeOriginal = async (...args: Parameters<typeof f.client.resumeSession>) =>
      trackLease(await resumeNative(...args));
    if (phase === "outer") f.resume.mockImplementationOnce(resumeOriginal);
    let late!: AgentSession;
    f.resume.mockImplementationOnce(async (...args) => {
      late = await resumeOriginal(...args);
      ready();
      return pending;
    });
    const selection = f.manager.applySessionResourceSelection(agent.id, {
      selectedMcpServerIds: ["new"],
      selectedSkillIds: ["new"],
    });
    const result = selection.then(
      () => null,
      (error: unknown) => error,
    );
    try {
      await waiting;
      const queued = f.manager
        .applySessionResourceSelection(agent.id, {
          selectedMcpServerIds: ["old"],
          selectedSkillIds: ["old"],
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      const recovered = (f.manager.getAgent(agent.id) as unknown as { session: AgentSession })
        .session;
      await f.manager.closeAgent(agent.id);
      let boundedTimer!: ReturnType<typeof setTimeout>;
      try {
        expect(
          await Promise.race([
            result,
            new Promise((resolve) => {
              boundedTimer = setTimeout(() => resolve("unbounded"), 100);
            }),
          ]),
        ).toBeInstanceOf(Error);
      } finally {
        clearTimeout(boundedTimer);
      }
      expect(await queued).toBeInstanceOf(Error);
      const replacement = await f.manager.createAgent(
        { provider: "codex", cwd: f.root },
        agent.id,
        {
          workspaceId: "ws-s1",
          env: { R2_PRIVATE: "new-secret" },
          selectedMcpServerIds: [],
          selectedSkillIds: [],
        },
      );
      const current = (f.manager.getAgent(agent.id) as unknown as { session: AgentSession })
        .session;
      trackLease(current);
      const persisted = await f.storage.get(agent.id);
      const closeNew = vi.spyOn(current, "close");
      const closeLate = vi.spyOn(late, "close");
      if (outcome === "reject") {
        await late.close();
        fail(new Error("R2 outer resume rejected"));
      } else {
        finish(late);
      }
      const error = await result;
      await vi.waitFor(() => expect(closeLate).toHaveBeenCalledTimes(1));
      expect(error).toBeInstanceOf(Error);
      const state = f.manager as unknown as {
        callerEnvByAgent: Map<string, unknown>;
        selectedMcpServerIdsByAgent: Map<string, unknown>;
        selectedSkillIdsByAgent: Map<string, unknown>;
        lifecycleMutationTails: Map<string, unknown>;
        reloadingSessions: Map<string, unknown>;
        sessionOwnership: Map<string, unknown>;
      };
      expect(state.selectedMcpServerIdsByAgent.get(agent.id)).toEqual([]);
      expect(state.selectedSkillIdsByAgent.get(agent.id)).toEqual([]);
      expect(state.callerEnvByAgent.get(agent.id)).toEqual({ R2_PRIVATE: "new-secret" });
      expect((f.manager.getAgent(agent.id) as unknown as { session: AgentSession }).session).toBe(
        current,
      );
      expect(current).not.toBe(recovered);
      expect(current.describePersistence()?.sessionId).toBe(replacement.persistence?.sessionId);
      expect(Object.keys(current.describePersistence()?.metadata?.mcpServers ?? {})).toEqual([]);
      expect(await f.storage.get(agent.id)).toEqual(persisted);
      await f.storage.flush();
      const storedFile = readdirSync(join(f.root, "storage"), { recursive: true }).find(
        (file) => typeof file === "string" && file.endsWith(`${agent.id}.json`),
      );
      expect(JSON.parse(readFileSync(join(f.root, "storage", String(storedFile)), "utf8"))).toEqual(
        JSON.parse(JSON.stringify(persisted)),
      );
      expect(JSON.stringify(persisted)).not.toContain("secret");
      expect(existsSync(join(f.root, ".agents/skills/old"))).toBe(false);
      expect(existsSync(join(f.root, ".agents/skills/new"))).toBe(false);
      expect(closeNew).not.toHaveBeenCalled();
      expect(closeLate).toHaveBeenCalledTimes(1);
      expect(state.lifecycleMutationTails.size).toBe(0);
      expect(state.reloadingSessions.size).toBe(0);
      expect([...leases]).toEqual([current]);
      await f.manager.closeAgent(agent.id);
      expect(leases.size).toBe(0);
      expect(state.sessionOwnership.size).toBe(0);
      console.log("R2 fixture native leases released", phase, outcome);
    } finally {
      // Settle the deferred transport even if a preceding assertion failed.
      finish(late);
      await result;
      if (late) await late.close();
      await stream.return(undefined);
    }
  },
  15_000,
);

test("R2 close reclaims a reload paused between removal and registration", async () => {
  const f = setupS1();
  const agent = await f.createAgent({ selectedMcpServerIds: ["old"], selectedSkillIds: ["old"] });
  let ready!: () => void;
  const waiting = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let finish!: () => void;
  const pause = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const apply = f.storage.applySnapshot.bind(f.storage);
  vi.spyOn(f.storage, "applySnapshot").mockImplementationOnce(async (...args) => {
    ready();
    await pause;
    return apply(...args);
  });
  const selection = f.manager
    .applySessionResourceSelection(agent.id, { selectedSkillIds: ["new"] })
    .then(
      () => null,
      (error: unknown) => error,
    );
  try {
    await waiting;
    await f.manager.closeAgent(agent.id);
    expect(await selection).toBeInstanceOf(Error);
    await f.manager.createAgent({ provider: "codex", cwd: f.root }, agent.id, {
      workspaceId: "ws-s1",
      selectedSkillIds: [],
      selectedMcpServerIds: [],
    });
    const expected = await f.storage.get(agent.id);
    finish();
    await f.storage.flush();
    expect(await f.storage.get(agent.id)).toEqual(expected);
    expect(existsSync(join(f.root, ".agents/skills/new"))).toBe(false);
  } finally {
    finish();
    await selection;
  }
});

test("R2 cancellation cannot reacquire the new generation after a deferred terminal event", async () => {
  const f = setupS1();
  const agent = await f.createAgent({ selectedSkillIds: ["old"], selectedMcpServerIds: ["old"] });
  const old = (f.manager.getAgent(agent.id) as unknown as { session: AgentSession }).session;
  vi.spyOn(old, "startTurn").mockResolvedValue({ turnId: "r2-event-stuck" });
  vi.spyOn(old, "interrupt").mockResolvedValue();
  const stream = f.manager.streamAgent(agent.id, "fixture");
  await stream.next();
  const internals = f.manager as unknown as {
    dispatchSessionEvent: (agent: unknown, event: AgentStreamEvent) => Promise<void>;
    cancelAgentRunBefore: (id: string, action: string) => Promise<void>;
  };
  let ready!: () => void;
  const waiting = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const dispatch = internals.dispatchSessionEvent.bind(f.manager);
  vi.spyOn(internals, "dispatchSessionEvent").mockImplementation(async (owner, event) => {
    if (event.type === "turn_canceled") {
      ready();
      await gate;
    }
    return dispatch(owner, event);
  });
  let cancellation!: Promise<void>;
  const cancel = internals.cancelAgentRunBefore.bind(f.manager);
  vi.spyOn(internals, "cancelAgentRunBefore").mockImplementation((...args) => {
    cancellation = cancel(...args);
    return cancellation;
  });
  const selection = f.manager
    .applySessionResourceSelection(agent.id, { selectedSkillIds: ["new"] })
    .then(
      () => null,
      (error: unknown) => error,
    );
  try {
    await waiting;
    await f.manager.closeAgent(agent.id);
    await f.manager.createAgent({ provider: "codex", cwd: f.root }, agent.id, {
      workspaceId: "ws-s1",
      selectedSkillIds: [],
      selectedMcpServerIds: [],
    });
    const replacement = (f.manager.getAgent(agent.id) as unknown as { session: AgentSession })
      .session;
    const closeNew = vi.spyOn(replacement, "close");
    const stored = await f.storage.get(agent.id);
    finish();
    await cancellation.catch(() => undefined);
    expect(await selection).toBeInstanceOf(Error);
    expect(f.resume).not.toHaveBeenCalled();
    expect(closeNew).not.toHaveBeenCalled();
    expect((f.manager.getAgent(agent.id) as unknown as { session: AgentSession }).session).toBe(
      replacement,
    );
    await f.storage.flush();
    expect(await f.storage.get(agent.id)).toEqual(stored);
  } finally {
    finish();
    await selection;
    await stream.return(undefined);
  }
}, 15_000);

test("R2 failed creation releases its ownership token", async () => {
  const f = setupS1();
  f.create.mockRejectedValueOnce(new Error("R2 failed launch"));
  await expect(f.createAgent()).rejects.toThrow("R2 failed launch");
  expect(
    (f.manager as unknown as { sessionOwnership: Map<string, unknown> }).sessionOwnership.size,
  ).toBe(0);
});

test("S1 F3-A model event saves the complete native descriptor through Storage", async () => {
  const f = setupS1();
  let emit!: (event: AgentStreamEvent) => void;
  let ready = false;
  let session!: AgentSession;
  f.create.mockImplementation(async (...args) => {
    session = await f.originalCreate(...args);
    session.getRuntimeInfo = async () => ({
      provider: "codex",
      sessionId: ready ? session.id : undefined,
      model: null,
      modeId: null,
    });
    session.describePersistence = () =>
      ready
        ? {
            provider: "codex",
            sessionId: session.id,
            nativeHandle: session.id,
            metadata: { codexHome: "/fixture/actual", nested: { complete: true } },
          }
        : null;
    session.subscribe = (callback) => {
      emit = callback;
      return () => {};
    };
    return session;
  });
  const agent = await f.createAgent();
  ready = true;
  emit({ type: "model_changed", provider: "codex", runtimeInfo: await session.getRuntimeInfo() });
  await f.manager.drainSessionEvents(agent.id);
  await f.storage.flush();
  const expected = {
    ...session.describePersistence(),
    metadata: { ...session.describePersistence()?.metadata, cwd: f.root },
  };
  expect(f.manager.getAgent(agent.id)?.persistence).toEqual(expected);
  expect(readPhysicalPersistence(f.root, agent.id)).toEqual(expected);
});

test("S1 F3-B same-thread nested metadata changes persist without repeat state emissions", async () => {
  const f = setupS1();
  let emit!: (event: AgentStreamEvent) => void;
  let session!: AgentSession;
  const nested = { version: 1 };
  f.create.mockImplementation(async (...args) => {
    session = await f.originalCreate(...args);
    session.describePersistence = () => ({
      provider: "codex",
      sessionId: session.id,
      nativeHandle: session.id,
      metadata: { codexHome: "/fixture/actual", nested },
    });
    session.subscribe = (callback) => {
      emit = callback;
      return () => {};
    };
    return session;
  });
  const agent = await f.createAgent();
  await f.storage.flush();
  const state = vi.fn();
  const unsubscribe = f.manager.subscribe(state, { agentId: agent.id });
  try {
    nested.version = 2;
    emit({ type: "thread_started", provider: "codex", sessionId: session.id });
    await f.manager.drainSessionEvents(agent.id);
    await new Promise((resolve) => setImmediate(resolve));
    await f.storage.flush();
    expect(readPhysicalPersistence(f.root, agent.id)).toEqual(
      f.manager.getAgent(agent.id)?.persistence,
    );
    expect(readPhysicalPersistence(f.root, agent.id).metadata.nested.version).toBe(2);
    const count = state.mock.calls.filter(([event]) => event.type === "agent_state").length;
    expect(count).toBeGreaterThan(0);
    emit({ type: "thread_started", provider: "codex", sessionId: session.id });
    await f.manager.drainSessionEvents(agent.id);
    await new Promise((resolve) => setImmediate(resolve));
    await f.storage.flush();
    expect(state.mock.calls.filter(([event]) => event.type === "agent_state")).toHaveLength(count);
    const getInfo = session.getRuntimeInfo.bind(session);
    session.getRuntimeInfo = async () => {
      nested.version = 3;
      return getInfo();
    };
    emit({ type: "thread_started", provider: "codex", sessionId: session.id });
    await f.manager.drainSessionEvents(agent.id);
    await new Promise((resolve) => setImmediate(resolve));
    await f.storage.flush();
    expect(readPhysicalPersistence(f.root, agent.id).metadata.nested.version).toBe(3);
    expect(readPhysicalPersistence(f.root, agent.id)).toEqual(
      f.manager.getAgent(agent.id)?.persistence,
    );
    const refreshedCount = state.mock.calls.filter(
      ([event]) => event.type === "agent_state",
    ).length;
    expect(refreshedCount).toBe(count + 1);
    emit({ type: "thread_started", provider: "codex", sessionId: session.id });
    await f.manager.drainSessionEvents(agent.id);
    await new Promise((resolve) => setImmediate(resolve));
    expect(state.mock.calls.filter(([event]) => event.type === "agent_state")).toHaveLength(
      refreshedCount,
    );
  } finally {
    unsubscribe();
  }
});

test.each(["resume", "materialize"])(
  "S1 %s failure restores maps and physical links and allows retry",
  async (failure) => {
    const f = setupS1();
    const agent = await f.createAgent();
    await f.manager.applySessionResourceSelection(agent.id, {
      selectedMcpServerIds: ["old"],
      selectedSkillIds: ["old"],
    });
    const link = join(f.root, ".agents/skills/old");
    const before = readlinkSync(link);
    const closed = vi.spyOn(
      (f.manager.getAgent(agent.id) as unknown as { session: AgentSession }).session,
      "close",
    );
    if (failure === "resume") f.resume.mockRejectedValueOnce(new Error("resume failed"));
    else
      f.sync.mockImplementationOnce((...args) => {
        SkillMaterializer.prototype.syncForWorkspace.apply(f.materializer, args);
        throw new Error("materialize failed");
      });
    await expect(
      f.manager.applySessionResourceSelection(agent.id, {
        selectedMcpServerIds: ["new"],
        selectedSkillIds: ["new"],
      }),
    ).rejects.toThrow(`${failure} failed`);
    expect(readlinkSync(link)).toBe(before);
    expect(existsSync(join(f.root, ".agents/skills/new"))).toBe(false);
    expect((await f.manager.listCommandsForAgent(agent.id)).map((c) => c.name)).toContain("old");
    expect((await f.manager.listCommandsForAgent(agent.id)).map((c) => c.name)).not.toContain(
      "new",
    );
    expect(closed).not.toHaveBeenCalled();
    const calls = f.resume.mock.calls.length;
    await f.manager.applySessionResourceSelection(agent.id, {
      selectedMcpServerIds: ["new"],
      selectedSkillIds: ["new"],
    });
    expect(f.resume.mock.calls.length).toBe(calls + 1);
    expect(Object.keys(f.resume.mock.calls.at(-1)![1]?.mcpServers ?? {})).toEqual(["new"]);
  },
);

test("S1 failed resource switch cannot roll back a later queued successful switch", async () => {
  const f = setupS1();
  const agent = await f.createAgent();
  await f.manager.applySessionResourceSelection(agent.id, { selectedSkillIds: ["old"] });
  let reject!: (error: Error) => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.resume.mockImplementationOnce(async () => {
    entered();
    return new Promise<AgentSession>((_resolve, fail) => {
      reject = fail;
    });
  });
  const first = f.manager.applySessionResourceSelection(agent.id, { selectedSkillIds: ["new"] });
  const failed = expect(first).rejects.toThrow("first failed");
  await waiting;
  const second = f.manager.applySessionResourceSelection(agent.id, { selectedSkillIds: [] });
  const selectedWhilePending = (
    f.manager as unknown as {
      selectedSkillIdsByAgent: Map<string, readonly string[]>;
    }
  ).selectedSkillIdsByAgent.get(agent.id);
  await new Promise((resolve) => setImmediate(resolve));
  const callsBeforeRelease = f.resume.mock.calls.length;
  reject(new Error("first failed"));
  await failed;
  await second;
  expect(callsBeforeRelease).toBe(2);
  expect(selectedWhilePending).toEqual(["new"]);
  expect(existsSync(join(f.root, ".agents/skills/old"))).toBe(false);
  expect(existsSync(join(f.root, ".agents/skills/new"))).toBe(false);
  expect((await f.manager.listCommandsForAgent(agent.id)).map((c) => c.name)).not.toContain("old");
});

test("S1 failed create clears selection and caller env runtime state", async () => {
  const f = setupS1();
  f.create.mockRejectedValueOnce(new Error("create failed"));
  const id = "da33dbf4-84d4-4605-bd7d-995f621d9ed1";
  await expect(
    f.manager.createAgent({ provider: "codex", cwd: f.root }, id, {
      workspaceId: "ws-s1",
      env: { S1_SECRET: "fixture-secret" },
      selectedMcpServerIds: [],
      selectedSkillIds: [],
    } as CreateAgentOptions),
  ).rejects.toThrow("create failed");
  const state = f.manager as unknown as {
    selectedMcpServerIdsByAgent: Map<string, unknown>;
    selectedSkillIdsByAgent: Map<string, unknown>;
    callerEnvByAgent: Map<string, unknown>;
  };
  expect(state.selectedMcpServerIdsByAgent.has(id)).toBe(false);
  expect(state.selectedSkillIdsByAgent.has(id)).toBe(false);
  expect(state.callerEnvByAgent?.has(id)).toBe(false);
});

test("S1 registration and cleanup failure still release create selection and env state", async () => {
  const f = setupS1();
  f.create.mockImplementation(async (...args) => {
    const session = await f.originalCreate(...args);
    vi.spyOn(session, "close").mockRejectedValueOnce(new Error("close failed"));
    return session;
  });
  vi.spyOn(
    f.manager as unknown as {
      refreshSessionState: () => Promise<void>;
    },
    "refreshSessionState",
  ).mockRejectedValueOnce(new Error("registration failed"));
  const id = "e1b2cf0a-7171-42c0-a294-fc9d8d1800ac";
  await expect(
    f.manager.createAgent({ provider: "codex", cwd: f.root }, id, {
      workspaceId: "ws-s1",
      env: { S1_SECRET: "fixture-secret" },
      selectedMcpServerIds: [],
      selectedSkillIds: [],
    }),
  ).rejects.toThrow();
  const state = f.manager as unknown as {
    selectedMcpServerIdsByAgent: Map<string, unknown>;
    selectedSkillIdsByAgent: Map<string, unknown>;
    callerEnvByAgent: Map<string, unknown>;
  };
  expect(state.selectedMcpServerIdsByAgent.has(id)).toBe(false);
  expect(state.selectedSkillIdsByAgent.has(id)).toBe(false);
  expect(state.callerEnvByAgent.has(id)).toBe(false);
});

test("S1 close and delete release caller env memory", async () => {
  const f = setupS1();
  const agent = await f.createAgent({ env: { S1_SECRET: "fixture-secret" } });
  const state = f.manager as unknown as { callerEnvByAgent?: Map<string, unknown> };
  expect(state.callerEnvByAgent?.has(agent.id)).toBe(true);
  await f.manager.closeAgent(agent.id);
  expect(state.callerEnvByAgent?.has(agent.id)).toBe(false);
  const second = await f.createAgent({ env: { S1_SECRET: "fixture-secret" } });
  await f.manager.deleteAgentState(second.id);
  expect(state.callerEnvByAgent?.has(second.id)).toBe(false);
});

test("S1 rollback failure is visible and does not claim the new selection", async () => {
  const f = setupS1();
  const agent = await f.createAgent();
  await f.manager.applySessionResourceSelection(agent.id, { selectedSkillIds: ["old"] });
  f.resume.mockRejectedValueOnce(new Error("resume failed"));
  f.sync.mockImplementationOnce((...args) =>
    SkillMaterializer.prototype.syncForWorkspace.apply(f.materializer, args),
  );
  f.sync.mockImplementationOnce(() => {
    throw new Error("rollback failed");
  });
  await expect(
    f.manager.applySessionResourceSelection(agent.id, { selectedSkillIds: ["new"] }),
  ).rejects.toThrow(/rollback/i);
  expect((await f.manager.listCommandsForAgent(agent.id)).map((c) => c.name)).not.toContain("new");
});

test("S1 failed switch from defaults restores default workspace links and maps", async () => {
  const f = setupS1();
  const agent = await f.createAgent();
  f.resume.mockRejectedValueOnce(new Error("resume failed"));
  await expect(
    f.manager.applySessionResourceSelection(agent.id, {
      selectedMcpServerIds: [],
      selectedSkillIds: [],
    }),
  ).rejects.toThrow("resume failed");
  const state = f.manager as unknown as {
    selectedMcpServerIdsByAgent: Map<string, unknown>;
    selectedSkillIdsByAgent: Map<string, unknown>;
  };
  expect(state.selectedMcpServerIdsByAgent.has(agent.id)).toBe(false);
  expect(state.selectedSkillIdsByAgent.has(agent.id)).toBe(false);
  expect(existsSync(join(f.root, ".agents/skills/old"))).toBe(true);
  expect(existsSync(join(f.root, ".agents/skills/new"))).toBe(true);
  await f.manager.applySessionResourceSelection(agent.id, {
    selectedMcpServerIds: [],
    selectedSkillIds: [],
  });
  expect(f.resume).toHaveBeenCalledTimes(2);
});

describe("shared agent resources", () => {
  test("does not merge Codex App MCP resources into TRAE sessions", () => {
    const codexAppMcp = makeCodexAppMcpServer();

    expect(
      withSharedMcpServers({ provider: "traecli", cwd: "/tmp/repo" }, [
        codexAppMcp,
        makeMcpServer("mcp-db", "db"),
      ]).mcpServers,
    ).toEqual({
      db: { type: "http", url: "http://127.0.0.1/mcp-db" },
    });
    expect(
      withSharedMcpServers({ provider: "codex", cwd: "/tmp/repo" }, [codexAppMcp]).mcpServers,
    ).toEqual({
      node_repl: {
        type: "stdio",
        command: "/Applications/Codex.app/Contents/Resources/cua_node/bin/node_repl",
        env: {
          NODE_REPL_NODE_PATH: "/Applications/Codex.app/Contents/Resources/cua_node/bin/node",
        },
      },
    });
  });

  test("filters shared MCP servers by session selection", () => {
    const config = withSharedMcpServers(
      { provider: "codex", cwd: "/tmp/repo" },
      [makeMcpServer("mcp-db", "db"), makeMcpServer("mcp-files", "files")],
      ["mcp-db"],
    );

    expect(config.mcpServers).toEqual({
      db: { type: "http", url: "http://127.0.0.1/mcp-db" },
    });
  });

  test("filters shared skill commands and fallback expansion by session selection", () => {
    const review = makeSkill("skill-review", "review");
    const deploy = makeSkill("skill-deploy", "deploy");

    expect(
      listSharedSkillCommands([review, deploy], ["skill-review"]).map((cmd) => cmd.name),
    ).toEqual(["review"]);
    expect(
      resolveSharedSkillInvocation("/review auth", [review, deploy], [], ["skill-review"]),
    ).toEqual(expect.stringContaining("review body"));
    expect(
      resolveSharedSkillInvocation("/deploy prod", [review, deploy], [], ["skill-review"]),
    ).toBe("/deploy prod");
  });
});
