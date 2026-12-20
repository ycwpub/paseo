import { describe, expect, it } from "vitest";
import type { Logger } from "pino";
import { LEADER_MODE_LABEL } from "@getpaseo/protocol/agent-labels";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import {
  LEADER_PROMPT_INJECTED_METADATA_KEY,
  LEADER_TASKS_METADATA_KEY,
  parseLeaderTasks,
} from "@getpaseo/protocol/leader";
import type { AgentManager, AgentManagerEvent } from "../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import { LeaderService } from "./leader-service.js";

interface MockAgent {
  id: string;
  labels: Record<string, string>;
  metadata: Record<string, unknown>;
  pendingPermissions: Map<string, unknown>;
  lifecycle: string;
  lastError?: string;
  lastTurnOutcome?: string;
}

function mockAgent(overrides: Partial<MockAgent> & { id: string }): MockAgent {
  return {
    labels: {},
    metadata: {},
    pendingPermissions: new Map(),
    lifecycle: "idle",
    ...overrides,
  };
}

function childOf(leaderId: string, id: string, overrides: Partial<MockAgent> = {}): MockAgent {
  return mockAgent({
    id,
    labels: { "paseo.parent-agent-id": leaderId },
    lifecycle: "running",
    ...overrides,
  });
}

function createHarness(input: {
  agents?: MockAgent[];
  stored?: StoredAgentRecord[];
  lastMessages?: Record<string, string>;
}) {
  const agents = new Map((input.agents ?? []).map((agent) => [agent.id, agent]));
  const stored = new Map((input.stored ?? []).map((record) => [record.id, record]));
  const lastMessages = new Map(Object.entries(input.lastMessages ?? {}));
  const listeners = new Set<(event: AgentManagerEvent) => void>();
  const composers = new Set<{ compose: (agent: unknown, prompt: unknown) => Promise<unknown> }>();
  const metadataWrites: Array<{ agentId: string; patch: Record<string, unknown> }> = [];

  const agentManager = {
    getAgent: (id: string) => agents.get(id) ?? null,
    listAgents: () => [...agents.values()],
    getLastAssistantMessage: async (id: string, turnId?: string) =>
      lastMessages.get(`${id}:${turnId}`) ?? lastMessages.get(id) ?? null,
    setMetadata: async (id: string, patch: Record<string, unknown>) => {
      const agent = agents.get(id);
      if (!agent) return;
      metadataWrites.push({ agentId: id, patch });
      agent.metadata = { ...agent.metadata, ...patch };
    },
    subscribe: (listener: (event: AgentManagerEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    addPromptContextComposer: (composer: {
      compose: (agent: unknown, prompt: unknown) => Promise<unknown>;
    }) => {
      composers.add(composer);
    },
    removePromptContextComposer: (composer: {
      compose: (agent: unknown, prompt: unknown) => Promise<unknown>;
    }) => {
      composers.delete(composer);
    },
  };

  const agentStorage = {
    get: async (id: string) => stored.get(id) ?? null,
  };

  const logger = {
    child: () => logger,
    warn: () => undefined,
    error: () => undefined,
  } as unknown as Logger;

  const service = new LeaderService({
    agentManager: agentManager as unknown as AgentManager,
    agentStorage: agentStorage as unknown as AgentStorage,
    logger,
    now: () => new Date("2026-12-20T08:00:00.000Z"),
    newId: () => "task-1",
  });

  return {
    agents,
    stored,
    lastMessages,
    composers,
    metadataWrites,
    service,
    emit(event: AgentManagerEvent) {
      for (const listener of listeners) listener(event);
    },
    emitStream(agentId: string, event: Record<string, unknown>) {
      for (const listener of listeners) {
        listener({ type: "agent_stream", agentId, event } as unknown as AgentManagerEvent);
      }
    },
    getTasks(leaderId: string) {
      const leader = agents.get(leaderId);
      return parseLeaderTasks(leader?.metadata[LEADER_TASKS_METADATA_KEY] as JsonValue | undefined);
    },
  };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function storedRecord(overrides: Partial<StoredAgentRecord> & { id: string }): StoredAgentRecord {
  return {
    provider: "codex",
    cwd: "/tmp",
    createdAt: new Date("2026-12-20T07:00:00.000Z"),
    updatedAt: new Date("2026-12-20T07:00:00.000Z"),
    lastStatus: "error",
    labels: {},
    metadata: {},
    ...overrides,
  } as StoredAgentRecord;
}

describe("LeaderService", () => {
  it("wraps the first prompt for leaders once and leaves other sessions untouched", async () => {
    const leader = mockAgent({
      id: "leader",
      labels: { [LEADER_MODE_LABEL]: "true" },
      lifecycle: "running",
    });
    const plain = mockAgent({ id: "plain" });
    const harness = createHarness({ agents: [leader, plain] });
    await harness.service.start();

    const composer = [...harness.composers][0]!;
    expect(await composer.compose(plain, "hello")).toBe("hello");

    const wrapped = await composer.compose(leader, "hello");
    expect(typeof wrapped).toBe("string");
    expect(wrapped).toContain("<leader-mode>");
    expect(wrapped).toContain("hello");
    expect(leader.metadata[LEADER_PROMPT_INJECTED_METADATA_KEY]).toBe(true);

    expect(await composer.compose(leader, "second prompt")).toBe("second prompt");
    await harness.service.stop();
  });

  it("records created subagents and appends follow-up instructions without duplicates", async () => {
    const leader = mockAgent({ id: "leader", labels: { [LEADER_MODE_LABEL]: "true" } });
    const child = childOf("leader", "child-1");
    const outsider = mockAgent({ id: "outsider", lifecycle: "running" });
    const harness = createHarness({ agents: [leader, child, outsider] });
    await harness.service.start();

    await harness.service.recordCreateAgent({
      leaderAgentId: "leader",
      childAgentId: "child-1",
      instruction: "fix the parser",
    });
    expect(harness.getTasks("leader")).toMatchObject([
      {
        id: "task-1",
        agentId: "child-1",
        instructions: ["fix the parser"],
        status: "running",
      },
    ]);

    await harness.service.recordInstruction({
      leaderAgentId: "leader",
      childAgentId: "child-1",
      instruction: "add a regression test",
    });
    await harness.service.recordInstruction({
      leaderAgentId: "leader",
      childAgentId: "child-1",
      instruction: "add a regression test",
    });
    expect(harness.getTasks("leader")[0]?.instructions).toEqual([
      "fix the parser",
      "add a regression test",
    ]);

    await harness.service.recordInstruction({
      leaderAgentId: "leader",
      childAgentId: "outsider",
      instruction: "should be ignored",
    });
    expect(harness.getTasks("leader")).toHaveLength(1);
    await harness.service.stop();
  });

  it("captures the last assistant message when a subagent turn completes", async () => {
    const leader = mockAgent({ id: "leader", labels: { [LEADER_MODE_LABEL]: "true" } });
    const child = childOf("leader", "child-1");
    const harness = createHarness({
      agents: [leader, child],
      lastMessages: { "child-1:turn-1": "Implemented the fix and ran tests." },
    });
    await harness.service.start();
    await harness.service.recordCreateAgent({
      leaderAgentId: "leader",
      childAgentId: "child-1",
      instruction: "fix the bug",
    });

    harness.emitStream("child-1", { type: "turn_completed", turnId: "turn-1" });
    await settle();

    expect(harness.getTasks("leader")[0]).toMatchObject({
      status: "completed",
      result: "Implemented the fix and ran tests.",
      completedAt: "2026-12-20T08:00:00.000Z",
    });
    await harness.service.stop();
  });

  it("captures a result when a subagent completes before the ledger record lands", async () => {
    const leader = mockAgent({ id: "leader", labels: { [LEADER_MODE_LABEL]: "true" } });
    const child = childOf("leader", "child-1", {
      lifecycle: "idle",
      lastTurnOutcome: "completed",
    });
    const harness = createHarness({
      agents: [leader, child],
      lastMessages: { "child-1": "fast result" },
    });
    await harness.service.start();

    await harness.service.recordCreateAgent({
      leaderAgentId: "leader",
      childAgentId: "child-1",
      instruction: "quick task",
    });

    expect(harness.getTasks("leader")[0]).toMatchObject({
      status: "completed",
      result: "fast result",
      completedAt: "2026-12-20T08:00:00.000Z",
    });
    await harness.service.stop();
  });

  it("moves tasks to waiting_input for permissions and resumes them after resolution", async () => {
    const leader = mockAgent({ id: "leader", labels: { [LEADER_MODE_LABEL]: "true" } });
    const child = childOf("leader", "child-1");
    const harness = createHarness({ agents: [leader, child] });
    await harness.service.start();
    await harness.service.recordCreateAgent({
      leaderAgentId: "leader",
      childAgentId: "child-1",
      instruction: "deploy",
    });

    harness.emitStream("child-1", { type: "permission_requested" });
    await settle();
    expect(harness.getTasks("leader")[0]?.status).toBe("waiting_input");

    harness.emitStream("child-1", { type: "permission_resolved" });
    await settle();
    expect(harness.getTasks("leader")[0]?.status).toBe("running");
    await harness.service.stop();
  });

  it("marks failed turns, closed sessions, and removed agents as failed", async () => {
    const leader = mockAgent({ id: "leader", labels: { [LEADER_MODE_LABEL]: "true" } });
    const child = childOf("leader", "child-1");
    const harness = createHarness({ agents: [leader, child] });
    await harness.service.start();
    await harness.service.recordCreateAgent({
      leaderAgentId: "leader",
      childAgentId: "child-1",
      instruction: "run migration",
    });

    harness.emitStream("child-1", { type: "turn_failed", error: "migration crashed" });
    await settle();
    expect(harness.getTasks("leader")[0]).toMatchObject({
      status: "failed",
      error: "migration crashed",
    });

    await harness.service.recordInstruction({
      leaderAgentId: "leader",
      childAgentId: "child-1",
      instruction: "retry",
    });
    harness.emit({
      type: "agent_removed",
      agentId: "child-1",
    } as unknown as AgentManagerEvent);
    await settle();
    expect(harness.getTasks("leader")[0]).toMatchObject({
      status: "failed",
      error: "子会话已关闭",
    });
    await harness.service.stop();
  });

  it("reconciles persisted tasks against stored subagent state on startup", async () => {
    const leader = mockAgent({
      id: "leader",
      labels: { [LEADER_MODE_LABEL]: "true" },
      metadata: {
        [LEADER_TASKS_METADATA_KEY]: [
          {
            id: "task-1",
            agentId: "child-1",
            instructions: ["finish report"],
            status: "running",
            createdAt: "2026-12-20T07:00:00.000Z",
            updatedAt: "2026-12-20T07:00:00.000Z",
          },
        ],
      },
    });
    const harness = createHarness({
      agents: [leader],
      stored: [
        storedRecord({
          id: "child-1",
          labels: { "paseo.parent-agent-id": "leader" },
          lastStatus: "error",
          lastError: "stored failure",
        }),
      ],
    });

    await harness.service.start();
    await settle();
    expect(harness.getTasks("leader")[0]).toMatchObject({
      status: "failed",
      error: "stored failure",
    });
    await harness.service.stop();
  });
});
