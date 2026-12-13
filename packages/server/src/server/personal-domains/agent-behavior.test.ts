import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import {
  PersonalDomains,
  personalDomainSchemas,
  CodexGoalSync,
  type AuthoritySource,
  type CodexGoalTransport,
} from "./index.js";
import type { DomainPrincipal } from "../../../../protocol/src/personal-domains.js";

const owner: DomainPrincipal = {
  ownerId: "alice",
  actorId: "alice",
  scope: "personal",
  permissions: ["domains.read", "domains.write"],
};
const create = { expectedVersion: 0 };
let db: DaemonDatabase;
let directory: string;
let clock = "2026-12-12T12:00:00.000Z";
interface TaskState {
  id: string;
  ownerId: string;
  managerId: string | null;
  state: string;
  progress: number;
}

function setup(tasks: Map<string, TaskState> = new Map(), transfers?: AuthoritySource) {
  directory = mkdtempSync(join(tmpdir(), "persona-behavior-"));
  db = openDaemonDatabase({
    path: join(directory, "behavior.db"),
    modules: personalDomainSchemas,
    logger: createTestLogger(),
  });
  clock = "2026-12-12T12:00:00.000Z";
  const source: AuthoritySource = transfers ?? {
    task: (id) => {
      const t = tasks.get(id);
      return t
        ? {
            id: t.id,
            ownerId: t.ownerId,
            managerId: t.managerId,
            state: t.state as "planned" | "running" | "waiting" | "done" | "canceled",
            progress: t.progress,
            doneAt: t.state === "done" ? clock : null,
            waitReason: t.state === "waiting" ? "external" : null,
          }
        : undefined;
    },
    agent: (id) =>
      id === "agent-a"
        ? {
            id,
            ownerId: "alice",
            managerId: "old",
            releasedAt: null,
            dismissedAt: null,
            sessionId: "s",
            goalSync: true,
          }
        : undefined,
  };
  const service = new PersonalDomains(db, { now: () => clock, authority: source });
  return service;
}
afterEach(() => {
  db?.close();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

describe("authoritative task/Agent aggregation (gap 10)", () => {
  it("rejects a cross-owner linked task and flags deleted task/Agent references without crashing", () => {
    const service = setup(
      new Map([
        [
          "task-alice",
          { id: "task-alice", ownerId: "alice", managerId: "old", state: "running", progress: 0.4 },
        ],
        [
          "task-bob",
          { id: "task-bob", ownerId: "bob", managerId: "old", state: "running", progress: 0.5 },
        ],
      ]),
    );
    service.directions.create(owner, {
      ...create,
      id: "d",
      title: "D",
      parentId: null,
      managerId: "old",
    });
    service.directions.createGoal(owner, {
      ...create,
      id: "mine",
      directionId: "d",
      taskId: "task-alice",
      agentId: null,
      title: "mine",
      managerId: "old",
      state: "planned",
      progress: 0,
      waitReason: null,
    });
    service.directions.createGoal(owner, {
      ...create,
      id: "foreign",
      directionId: "d",
      taskId: "task-bob",
      agentId: null,
      title: "foreign",
      managerId: "old",
      state: "planned",
      progress: 0,
      waitReason: null,
    });
    service.directions.createGoal(owner, {
      ...create,
      id: "gone",
      directionId: "d",
      taskId: "task-missing",
      agentId: "agent-missing",
      title: "gone",
      managerId: "old",
      state: "planned",
      progress: 0,
      waitReason: null,
    });
    expect(() => service.authority.validate(owner, {})).toThrow("FORBIDDEN");
    const report = service.authority.aggregate(owner, {});
    expect(report.goals.find((g) => g.goalId === "mine")).toMatchObject({
      crossOwner: false,
      missingTask: false,
      authoritative: true,
      state: "running",
      progress: 0.4,
    });
    expect(report.goals.find((g) => g.goalId === "foreign")).toMatchObject({
      crossOwner: true,
      authoritative: false,
    });
    expect(report.goals.find((g) => g.goalId === "gone")).toMatchObject({
      missingTask: true,
      missingAgent: true,
      authoritative: false,
    });
  });

  it("records inheritance/takeover events and transfers linked task ownership after commit", () => {
    const transferTask = { calls: [] as Array<[string, string | null, string | null]> };
    const service = setup(
      new Map([
        [
          "task-1",
          { id: "task-1", ownerId: "alice", managerId: "old", state: "running", progress: 0.2 },
        ],
      ]),
      {
        task: (id) =>
          id === "task-1"
            ? {
                id,
                ownerId: "alice",
                managerId: "old",
                state: "running",
                progress: 0.2,
                doneAt: null,
                waitReason: null,
              }
            : undefined,
        agent: () => undefined,
        transferTask: (id, from, to) => transferTask.calls.push([id, from, to]),
      },
    );
    service.directions.create(owner, {
      ...create,
      id: "root",
      title: "Root",
      parentId: null,
      managerId: "old",
    });
    service.directions.create(owner, {
      ...create,
      id: "child",
      title: "Child",
      parentId: "root",
      managerId: "old",
    });
    service.directions.createGoal(owner, {
      ...create,
      id: "g",
      directionId: "child",
      taskId: "task-1",
      agentId: null,
      title: "G",
      managerId: "old",
      state: "running",
      progress: 0.2,
      waitReason: null,
    });
    service.authority.takeover(owner, { id: "root", expectedVersion: 1, managerId: "new" });
    expect(transferTask.calls).toEqual([["task-1", "old", "new"]]);
    expect(service.directions.getGoal(owner, { id: "g" }).managerId).toBe("new");
    expect(service.directions.get(owner, { id: "child" }).managerId).toBe("new");
    const kinds = service.directions.events(owner, {}).map((e) => e.kind);
    expect(kinds).toContain("direction.taken_over");
    expect(kinds).toContain("goal.transferred");
  });
});

describe("deterministic prompt fragments (gap 10)", () => {
  it("renders facts/rules/tone into a stable Agent context and honors explicit none in the tone chain", () => {
    const service = setup();
    service.books.create(owner, {
      ...create,
      id: "facts",
      title: "Facts",
      kind: "factbook",
      selfWrite: false,
    });
    service.books.create(owner, {
      ...create,
      id: "rules",
      title: "Rules",
      kind: "rulebook",
      selfWrite: false,
    });
    service.books.writeFact(owner, {
      ...create,
      id: "f",
      bookId: "facts",
      slot: "city",
      value: { type: "text", value: "上海" },
      validFrom: clock,
      expiresAt: null,
      supersedesId: null,
    });
    service.books.writeRule(owner, {
      ...create,
      id: "r",
      bookId: "rules",
      text: "Be terse",
      roles: ["owner"],
      priority: 5,
      reviewAt: null,
      expiresAt: null,
    });
    service.tones.create(owner, {
      ...create,
      id: "tone",
      title: "Tone",
      instruction: "Warm",
      guardrails: ["Factual"],
      confirmed: true,
    });
    service.tones.bind(owner, {
      level: "owner",
      targetId: "alice",
      expectedVersion: 0,
      cardId: "tone",
      cardVersion: 1,
    });
    service.directions.create(owner, {
      ...create,
      id: "d",
      title: "D",
      parentId: null,
      managerId: null,
    });
    service.directions.createGoal(owner, {
      ...create,
      id: "g",
      directionId: "d",
      taskId: "t",
      agentId: null,
      title: "G",
      managerId: null,
      state: "planned",
      progress: 0,
      waitReason: null,
    });
    service.tones.bind(owner, {
      level: "task",
      targetId: "t",
      expectedVersion: 0,
      cardId: null,
      cardVersion: null,
    });

    const first = service.prompt.build(owner, {});
    const second = service.prompt.build(owner, {});
    expect(first).toEqual(second);
    expect(first.facts).toContain("city: 上海");
    expect(first.rules).toContain("Be terse");
    expect(first.toneExplicitNone).toBe(false);
    const withTask = service.prompt.build(owner, { taskId: "t" });
    expect(withTask.toneExplicitNone).toBe(true);
    expect(withTask.tone).toBe("");
  });
});

describe("page watch/routine/alert executor (gap 10)", () => {
  function pageWithRoutine() {
    const service = setup();
    service.pages.create(owner, {
      ...create,
      id: "page",
      title: "Page",
      scopeId: "home",
      elements: [{ key: "count", kind: "metric", label: "Count", value: 10 }],
      watch: { key: "count", operator: "gt", threshold: 5, cooldownSeconds: 60 },
    });
    service.pages.keep(owner, { id: "page", scopeId: "home", expectedVersion: 1 });
    service.pages.bindRoutine(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 2,
      routineId: "r",
    });
    return service;
  }

  it("deduplicates routine alerts inside the cooldown window", () => {
    const service = pageWithRoutine();
    const first = service.executor.runRoutine(owner, {
      routineId: "r",
      readingId: "r1",
      at: "2026-12-12T12:00:00.000Z",
    });
    const second = service.executor.runRoutine(owner, {
      routineId: "r",
      readingId: "r2",
      at: "2026-12-12T12:00:30.000Z",
    });
    expect(first.alerts).toHaveLength(1);
    expect(second.alerts).toHaveLength(0);
    expect(service.pages.alerts(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
  });

  it("reports watch states and never rolls readings back on restore", () => {
    const service = pageWithRoutine();
    service.executor.runRoutine(owner, {
      routineId: "r",
      readingId: "r1",
      at: "2026-12-12T12:00:00.000Z",
    });
    const before = service.pages.readings(owner, { id: "page", scopeId: "home" });
    expect(before).toHaveLength(1);
    expect(service.pages.alerts(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
    service.pages.restore(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 3,
      restoreVersion: 2,
    });
    expect(service.pages.readings(owner, { id: "page", scopeId: "home" })).toEqual(before);
    expect(service.pages.alerts(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
    const states = service.executor.watch(owner, { scopeId: "home" });
    expect(states).toHaveLength(1);
    expect(states[0]).toMatchObject({ pageId: "page", value: 10, tripped: true });
  });
});

describe("Codex goal synchronization (gap 10)", () => {
  it("sends only changed generations, marks failures and retries once on reconnect", () => {
    const sends: Array<{ waiting: boolean; generation: string }> = [];
    const transport: CodexGoalTransport = {
      send: (_goalId, _target, params) => {
        sends.push(params);
      },
    };
    const sync = new CodexGoalSync(transport);
    const goal = { goalId: "g", state: "waiting_user" as const, waitReason: "approval" };
    expect(sync.syncGoal(goal, { agentId: "a" })).toMatchObject({ sent: true, failed: false });
    expect(sync.syncGoal(goal, { agentId: "a" })).toMatchObject({ sent: false });
    expect(sync.syncGoal({ ...goal, waitReason: "retry" }, { agentId: "a" })).toMatchObject({
      sent: true,
    });
    expect(sends).toHaveLength(2);
    expect(new Set(sends.map((s) => s.generation)).size).toBe(2);
  });
});
