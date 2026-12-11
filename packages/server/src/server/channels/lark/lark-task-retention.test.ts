import pino from "pino";
import { describe, expect, it } from "vitest";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";
import {
  createProjectAutoArchive,
  isProjectArchiveEligible,
} from "../../project/project-auto-archive-service.js";
import { isLarkTaskAgentReusable, resolveLarkTaskRetentionPolicy } from "./lark-task-retention.js";

const record = (id: string, labels: Record<string, string> = {}): StoredAgentRecord => ({
  id,
  labels,
  provider: "codex",
  cwd: "/tmp",
  workspaceId: "ws",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  lastStatus: "idle",
  lastTurnOutcome: "completed",
  metadata: {},
  config: {},
});
const target = { kind: "workspace", projectId: "prj_0123456789abcdef" } as const;
const resolve = (
  agent: StoredAgentRecord,
  modes: Parameters<typeof resolveLarkTaskRetentionPolicy>[0]["modes"] = [],
  processors: Parameters<typeof resolveLarkTaskRetentionPolicy>[0]["processors"] = [],
  tasks: Parameters<typeof resolveLarkTaskRetentionPolicy>[0]["substituteTasks"] = [],
) =>
  resolveLarkTaskRetentionPolicy({
    record: agent,
    projectId: target.projectId,
    paseoHome: "/tmp/paseo",
    modes,
    processors,
    substituteTasks: tasks,
    groupTasks: [],
  });

describe("task retention precedence", () => {
  it("uses the direct bot policy only for its own project and never for task agents", () => {
    const bot = {
      id: "bot",
      target,
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    };
    const agent = record("direct", { channel: "lark", "lark.botId": "bot" });
    const input = {
      record: agent,
      projectId: target.projectId,
      paseoHome: "/tmp/paseo",
      modes: [],
      processors: [],
      substituteTasks: [],
      groupTasks: [],
      bots: [bot],
    };
    expect(resolveLarkTaskRetentionPolicy(input)).toEqual({
      enabled: true,
      days: 0,
      action: "delete",
      source: "lark:bot:bot",
    });
    expect(
      resolveLarkTaskRetentionPolicy({ ...input, projectId: "prj_fedcba9876543210" }),
    ).toBeNull();
    expect(
      resolveLarkTaskRetentionPolicy({
        ...input,
        record: record("direct", { channel: "lark", "lark.botId": "unknown" }),
      }),
    ).toBeNull();
    expect(
      resolveLarkTaskRetentionPolicy({
        ...input,
        record: record("task", { "lark.botId": "bot", "lark.substituteModeId": "removed" }),
      }),
    ).toBeNull();
    expect(
      resolveLarkTaskRetentionPolicy({
        ...input,
        substituteTasks: [{ agentId: "direct", modeId: "removed" }],
      }),
    ).toBeNull();
    expect(
      resolveLarkTaskRetentionPolicy({ ...input, bots: [{ ...bot, autoDeleteAgent: false }] }),
    ).toBeNull();
    expect(
      resolveLarkTaskRetentionPolicy({
        ...input,
        bots: [{ ...bot, autoArchiveAgent: true, autoDeleteAgent: false, autoArchiveDays: 3 }],
      }),
    ).toMatchObject({ days: 3, action: "archive" });
  });
  it("keeps each task's days and action independent, including immediate deletion", () => {
    expect(
      resolve(record("a", { "lark.substituteModeId": "a" }), [
        { id: "a", target, autoArchiveAgent: true, autoArchiveDays: 3 },
      ]),
    ).toMatchObject({ enabled: true, days: 3, action: "archive" });
    expect(
      resolve(
        record("b", { "lark.groupProcessorId": "b" }),
        [],
        [{ id: "b", target, autoArchiveAgent: false, autoDeleteAgent: true, autoArchiveDays: 0 }],
      ),
    ).toMatchObject({ enabled: true, days: 0, action: "delete" });
  });
  it("inherits Project when task settings are off, deleted or moved to another Project", () => {
    const agent = record("a", { "lark.substituteModeId": "a" });
    expect(
      resolve(agent, [{ id: "a", target, autoArchiveAgent: false, autoArchiveDays: 8 }]),
    ).toBeNull();
    expect(resolve(agent)).toBeNull();
    expect(
      resolve(agent, [
        {
          id: "a",
          target: { ...target, projectId: "prj_fedcba9876543210" },
          autoArchiveAgent: true,
        },
      ]),
    ).toBeNull();
  });
  it("defaults to one day and refuses conflicting actions", () => {
    const agent = record("a", { "lark.substituteModeId": "a" });
    expect(resolve(agent, [{ id: "a", target, autoArchiveAgent: true }])).toMatchObject({
      days: 1,
    });
    expect(() =>
      resolve(agent, [
        {
          id: "a",
          target,
          autoArchiveAgent: true,
          autoDeleteAgent: true,
        },
      ]),
    ).toThrow();
  });
  it("uses task records for old topic agents only when ownership is unambiguous", () => {
    const modes = [
      { id: "a", target, autoArchiveAgent: true, autoArchiveDays: 3 },
      { id: "b", target, autoArchiveAgent: true, autoArchiveDays: 7 },
    ];
    expect(resolve(record("old"), modes, [], [{ agentId: "old", modeId: "a" }])).toMatchObject({
      days: 3,
    });
    expect(
      resolve(
        record("shared"),
        modes,
        [],
        [
          { agentId: "shared", modeId: "a" },
          { agentId: "shared", modeId: "b" },
        ],
      ),
    ).toBeNull();
    expect(resolve(record("normal"), modes)).toBeNull();
  });
  it("admits completed substitute background sessions but keeps generic background sessions", () => {
    expect(
      isProjectArchiveEligible({
        ...record("task", { "lark.substituteModeId": "a" }),
        background: true,
      }),
    ).toBe(true);
    expect(isProjectArchiveEligible({ ...record("generic"), background: true })).toBe(false);
  });
  it("admits historical background sessions only with verified task ownership", () => {
    const old = { ...record("old"), background: true };
    expect(isProjectArchiveEligible(old)).toBe(false);
    expect(isProjectArchiveEligible(old, true)).toBe(true);
    expect(isProjectArchiveEligible({ ...old, lastStatus: "running" }, true)).toBe(false);
  });
  it("creates a fresh session for an archived owned workspace but preserves shared-workspace reuse", () => {
    const archived = { ...record("old"), archivedAt: "2026-12-02T00:00:00.000Z" };
    expect(isLarkTaskAgentReusable({ ...archived, labels: { "lark.taskWorkspaceId": "ws" } })).toBe(
      false,
    );
    expect(isLarkTaskAgentReusable(archived)).toBe(true);
    expect(isLarkTaskAgentReusable(record("active", { "lark.taskWorkspaceId": "ws" }))).toBe(true);
  });
  it("does not cache one task's policy for other sessions of the same Project", async () => {
    const archived: string[] = [];
    const agents = [record("a"), record("b"), record("ordinary")];
    const service = createProjectAutoArchive({
      records: async () => agents,
      projectFor: async () => target.projectId,
      readPolicy: async (_projectId, agent) => ({
        enabled: true,
        days: agent.id === "a" ? 3 : 1,
        action: "archive",
      }),
      now: () => Date.parse("2026-12-03T00:00:00.000Z"),
      isProtected: () => false,
      logger: pino({ level: "silent" }),
      archive: async (agent, revalidate) => {
        if (!(await revalidate())) return false;
        archived.push(agent.id);
        return true;
      },
    });
    await service.sweep();
    expect(archived).toEqual(["b", "ordinary"]);
    await service.close();
  });
  it("cancels admission if effective ownership changes even with identical action and days", async () => {
    let source = "task:a";
    let admitted = false;
    const service = createProjectAutoArchive({
      records: async () => [record("a")],
      projectFor: async () => target.projectId,
      readPolicy: async () => ({ enabled: true, days: 0, source }),
      isProtected: () => false,
      logger: pino({ level: "silent" }),
      archive: async (_agent, revalidate) => {
        source = "project";
        admitted = await revalidate();
        return admitted;
      },
    });
    await service.sweep();
    expect(admitted).toBe(false);
    await service.close();
  });
});
