import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, it } from "vitest";
import { formatAgentMessage } from "../../../agent/agent-messages/envelope.js";
import { AgentStorage, parseStoredAgentRecord } from "../../../agent/agent-storage.js";
import { NativeWorkbenchRecovery } from "./native-recovery.js";

it("captures pre-repair native history, survives restart, and honors durable user stop", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "native-recovery-"));
  try {
    const storage = new AgentStorage(home, pino({ level: "silent" }));
    await storage.initialize();
    const at = new Date().toISOString();
    const later = new Date(Date.parse(at) + 60_000).toISOString();
    const record = parseStoredAgentRecord({
      id: "a",
      provider: "codex",
      cwd: home,
      createdAt: at,
      updatedAt: at,
      lastStatus: "running",
      lastTurnOutcome: "running",
    });
    await storage.upsert(record);
    const manager = {
      getTimelineRows: async () => [
        {
          seq: 1,
          timestamp: at,
          turnId: "t",
          providerPromptText: "Finish the implementation",
          item: { type: "user_message" as const, text: "Finish the implementation" },
        },
        {
          seq: 2,
          timestamp: later,
          turnId: "t",
          item: { type: "assistant_message" as const, text: "Working" },
        },
      ],
    };
    const file = path.join(home, "recovery-native.json");
    const source = new NativeWorkbenchRecovery(file, storage, manager, async () => true);
    await source.capture();
    await storage.upsert({ ...record, lastStatus: "closed" });
    const restored = new NativeWorkbenchRecovery(file, storage, manager, async () => true);
    const candidates = await restored.candidates();
    expect(candidates).toEqual([
      expect.objectContaining({
        agentId: "a",
        turnId: "t",
        prompt: "Finish the implementation",
        startedAt: Date.parse(at),
        lastActivityAt: Date.parse(later),
        owner: "normal",
      }),
    ]);
    expect(await restored.guard(candidates[0]!)).toBeNull();
    await storage.upsert({ ...record, lastStatus: "idle", lastTurnOutcome: "canceled" });
    expect(await restored.guard(candidates[0]!)).toBe("user_stopped");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it.each([
  { background: true },
  { internal: true },
  { labels: { parentAgentId: "parent" } },
  { metadata: { "agent-dock-workbench.recoveryOwner": "injected" } },
  { metadata: { "agent-dock-workbench.origin": "maintenance" } },
  { metadata: { origin: "schedule" } },
  { metadata: { scheduleId: "schedule" } },
])("classifies native managed ownership conservatively: %j", async (overrides) => {
  const home = await mkdtemp(path.join(tmpdir(), "native-owner-"));
  try {
    const at = new Date().toISOString();
    const storage = new AgentStorage(home, pino({ level: "silent" }));
    await storage.initialize();
    await storage.upsert(
      parseStoredAgentRecord({
        id: "a",
        provider: "codex",
        cwd: home,
        createdAt: at,
        updatedAt: at,
        lastStatus: "running",
        ...overrides,
      }),
    );
    const manager = {
      getTimelineRows: async () => [
        {
          seq: 1,
          timestamp: at,
          turnId: "t",
          providerPromptText: "Work",
          item: { type: "user_message" as const, text: "Work" },
        },
      ],
    };
    const host = new NativeWorkbenchRecovery(
      path.join(home, "restart.json"),
      storage,
      manager,
      async () => true,
    );
    await host.capture();
    expect((await host.candidates())[0]?.owner).toBe("internal");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("uses the last accepted prompt, excludes native injected sources, and checks live prerequisites", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "native-guards-"));
  try {
    const at = new Date().toISOString();
    const storage = new AgentStorage(home, pino({ level: "silent" }));
    await storage.initialize();
    const record = parseStoredAgentRecord({
      id: "a",
      provider: "codex",
      cwd: home,
      workspaceId: "w",
      createdAt: at,
      updatedAt: at,
      lastStatus: "running",
      lastTurnOutcome: "running",
    });
    await storage.upsert(record);
    const rows = [
      {
        seq: 1,
        timestamp: at,
        turnId: "t",
        providerPromptText: "Work",
        rejected: false,
        item: { type: "user_message" as const, text: "Work" },
      },
      {
        seq: 2,
        timestamp: at,
        turnId: "rejected",
        providerPromptText: "Rejected prompt",
        rejected: true,
        item: { type: "user_message" as const, text: "Rejected prompt" },
      },
    ];
    let eligible = true;
    const host = new NativeWorkbenchRecovery(
      path.join(home, "restart.json"),
      storage,
      { getTimelineRows: async () => rows },
      async () => eligible,
    );
    await host.capture();
    const candidate = (await host.candidates())[0]!;
    expect(candidate).toMatchObject({ turnId: "t", prompt: "Work", workspaceId: "w" });
    await storage.upsert({ ...record, workspaceId: "other" });
    expect(await host.guard(candidate)).toBe("ownership_changed");
    await storage.upsert({ ...record, lastTurnOutcome: "completed" });
    expect(await host.guard(candidate)).toBe("outcome_received");
    await storage.upsert(record);
    eligible = false;
    expect(await host.guard(candidate)).toBe("agent_unavailable");
    eligible = true;
    rows.push({
      seq: 3,
      timestamp: at,
      turnId: "new",
      providerPromptText: "New prompt",
      rejected: false,
      item: { type: "user_message", text: "New prompt" },
    });
    expect(await host.guard(candidate)).toBe("superseded");
    rows.pop();
    rows[0]!.providerPromptText = formatAgentMessage({
      id: "schedule",
      text: "Work",
      source: { kind: "schedule" },
    });
    expect(await host.guard(candidate)).toBe("internal_owner");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
