import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import {
  PersonalDomainMethodSchema,
  type DomainPrincipal,
} from "../../../../protocol/src/personal-domains.js";

let module: typeof import("./index.js") | undefined;
let db: DaemonDatabase;
let directory: string;
let service: import("./index.js").PersonalDomains;
const owner: DomainPrincipal = {
  ownerId: "alice",
  actorId: "alice",
  scope: "personal",
  permissions: ["domains.read", "domains.write", "health.manage"],
};
const other: DomainPrincipal = { ...owner, ownerId: "bob", actorId: "bob" };
let clock = "2026-12-12T12:00:00.000Z";
const create = { expectedVersion: 0 };

beforeEach(async () => {
  module = await import("./index.js").catch(() => undefined);
});
afterEach(() => {
  db?.close();
  if (directory) rmSync(directory, { recursive: true, force: true });
});
function setup() {
  expect(module, "the callable SQLite domain backend must exist").toBeDefined();
  directory = mkdtempSync(join(tmpdir(), "persona-domains-"));
  db = openDaemonDatabase({
    path: join(directory, "domains.db"),
    modules: module!.personalDomainSchemas,
    logger: createTestLogger(),
  });
  clock = "2026-12-12T12:00:00.000Z";
  service = new module!.PersonalDomains(db, { now: () => clock });
  return service;
}
function direction(id: string, parentId: string | null = null) {
  return service.directions.create(owner, {
    ...create,
    id,
    title: id,
    parentId,
    managerId: "old",
  });
}
function book(id = "facts", kind = "factbook") {
  return service.books.create(owner, {
    ...create,
    id,
    title: id,
    kind,
    selfWrite: false,
  });
}
function page(id = "page") {
  return service.pages.create(owner, {
    ...create,
    id,
    title: id,
    scopeId: "home",
    elements: [{ key: "count", kind: "metric", label: "Count", value: 0 }],
    watch: { key: "count", operator: "gt", threshold: 5, cooldownSeconds: 60 },
  });
}

describe("direction / goal / handover", () => {
  it("records explicit goal handovers, preserves finished work and denies project/task scope", () => {
    setup();
    direction("d");
    const goal = {
      ...create,
      directionId: "d",
      taskId: "t",
      agentId: null,
      title: "T",
      managerId: "old",
      state: "running",
      progress: 0.1,
      waitReason: null,
    };
    service.directions.createGoal(owner, { ...goal, id: "active" });
    service.directions.createGoal(owner, {
      ...goal,
      id: "finished",
      state: "completed",
    });
    service.directions.createGoal(owner, {
      ...goal,
      id: "independent",
      managerId: "special",
    });
    service.directions.updateGoal(owner, {
      id: "active",
      expectedVersion: 1,
      managerId: "manual",
    });
    expect(
      service.directions.events(owner, {}).filter((e) => e.kind === "goal.handed_over"),
    ).toMatchObject([{ fromManagerId: "old", toManagerId: "manual" }]);
    service.directions.succeed(owner, {
      id: "d",
      expectedVersion: 1,
      managerId: "next",
    });
    expect(service.directions.getGoal(owner, { id: "finished" })).toMatchObject({
      managerId: "old",
      progress: 1,
      version: 1,
    });
    expect(service.directions.getGoal(owner, { id: "independent" }).managerId).toBe("special");
    expect(() => service.directions.tree({ ...owner, scope: "project" }, {})).toThrow("FORBIDDEN");
    expect(() => service.directions.getGoal(other, { id: "active" })).toThrow("FORBIDDEN");
    expect(service.directions.events(other, {})).toEqual([]);
  });
  it("rejects cycles, cross-owner parents and stale concurrent revisions atomically", () => {
    setup();
    direction("root");
    direction("child", "root");
    expect(() =>
      service.directions.update(owner, {
        id: "root",
        expectedVersion: 1,
        parentId: "child",
      }),
    ).toThrow("CYCLE");
    expect(service.directions.get(owner, { id: "root" }).version).toBe(1);
    service.directions.create(other, {
      ...create,
      id: "foreign",
      title: "Foreign",
      parentId: null,
      managerId: null,
    });
    expect(() => direction("bad", "foreign")).toThrow("FORBIDDEN");
    service.directions.update(owner, {
      id: "root",
      expectedVersion: 1,
      title: "First",
    });
    expect(() =>
      service.directions.update(owner, {
        id: "root",
        expectedVersion: 1,
        title: "Lost",
      }),
    ).toThrow("CONFLICT");
    expect(service.directions.list(owner, {}).map((d) => d.id)).toEqual(["child", "root"]);
  });
  it("projects linked goals and hands running tasks to a successor exactly once", () => {
    setup();
    direction("root");
    direction("child", "root");
    service.directions.createGoal(owner, {
      ...create,
      id: "g",
      directionId: "child",
      taskId: "task",
      agentId: "agent",
      title: "Ship",
      managerId: "old",
      state: "running",
      progress: 0.4,
      waitReason: null,
    });
    const tree = service.directions.tree(owner, {});
    expect(tree[0].progress).toBe(0.4);
    service.directions.updateGoal(owner, {
      id: "g",
      expectedVersion: 1,
      state: "waiting_user",
      waitReason: "Approval",
    });
    expect(service.directions.tree(owner, {})[0].counts.waiting_user).toBe(1);
    service.directions.succeed(owner, {
      id: "child",
      expectedVersion: 1,
      managerId: "new",
    });
    expect(service.directions.getGoal(owner, { id: "g" })).toMatchObject({
      managerId: "new",
      version: 3,
      state: "waiting_user",
    });
    expect(
      service.directions.events(owner, {}).filter((e) => e.kind === "goal.handed_over"),
    ).toHaveLength(1);
    expect(() =>
      service.directions.succeed(owner, {
        id: "child",
        expectedVersion: 1,
        managerId: "new",
      }),
    ).toThrow("CONFLICT");
    expect(() => service.directions.remove(owner, { id: "root", expectedVersion: 1 })).toThrow(
      "IN_USE",
    );
  });
});

describe("factbook / rulebook / tonecard", () => {
  it("honors self-write policy, exact idempotency and withdrawal without resurrecting facts", () => {
    setup();
    book();
    const writer = { ...owner, actorId: "extension" };
    const fact = {
      ...create,
      id: "f",
      bookId: "facts",
      slot: "count",
      value: { type: "number", value: 1 },
      validFrom: clock,
      expiresAt: null,
      supersedesId: null,
    };
    expect(() => service.books.writeFact(writer, fact)).toThrow("FORBIDDEN");
    service.books.update(owner, {
      id: "facts",
      expectedVersion: 1,
      selfWrite: true,
    });
    expect(service.books.writeFact(writer, fact).publisherId).toBe("extension");
    expect(service.books.writeFact(writer, fact).version).toBe(1);
    expect(() =>
      service.books.writeFact(writer, {
        ...fact,
        value: { type: "number", value: 2 },
      }),
    ).toThrow("CONFLICT");
    service.books.withdrawFact(owner, { id: "f", expectedVersion: 1 });
    expect(service.books.writeFact(writer, fact).withdrawn).toBe(true);
    expect(service.books.facts(owner, { bookId: "facts" })).toEqual([]);
    expect(() => service.books.getFact(other, { id: "f" })).toThrow("FORBIDDEN");
    expect(() => service.books.remove(owner, { id: "facts", expectedVersion: 2 })).toThrow(
      "IN_USE",
    );
  });
  it("retains all rule revisions, filters expiry at the boundary and selects due reviews", () => {
    setup();
    book("rules", "rulebook");
    const rule = {
      ...create,
      id: "r",
      bookId: "rules",
      text: "Original",
      roles: ["*"],
      priority: 1,
      reviewAt: clock,
      expiresAt: "2026-12-13T00:00:00.000Z",
    };
    service.books.writeRule(owner, rule);
    expect(service.books.reviewDue(owner, { bookId: "rules" })).toHaveLength(1);
    service.books.updateRule(owner, {
      id: "r",
      expectedVersion: 1,
      text: "Reviewed",
      reviewAt: null,
    });
    expect(service.books.ruleHistory(owner, { id: "r" }).map((r) => [r.version, r.text])).toEqual([
      [1, "Original"],
      [2, "Reviewed"],
    ]);
    expect(service.books.reviewDue(owner, { bookId: "rules" })).toEqual([]);
    clock = "2026-12-13T00:00:00.000Z";
    expect(service.books.renderRules(owner, { id: "rules", role: "worker" })).toBe("");
    service.books.removeRule(owner, { id: "r", expectedVersion: 2 });
    expect(service.books.ruleHistory(owner, { id: "r" })[2].withdrawn).toBe(true);
    expect(() => service.books.ruleHistory(other, { id: "r" })).toThrow("FORBIDDEN");
  });
  it("resolves agent before task, validates linked targets and guards card deletion", () => {
    setup();
    direction("d");
    service.directions.createGoal(owner, {
      ...create,
      id: "g",
      directionId: "d",
      taskId: "t",
      agentId: "a",
      title: "G",
      managerId: null,
      state: "planned",
      progress: 0,
      waitReason: null,
    });
    service.tones.create(owner, {
      ...create,
      id: "tone",
      title: "Tone",
      instruction: "Concise",
      guardrails: ["Factual"],
      confirmed: true,
    });
    service.tones.bind(owner, {
      ...create,
      level: "task",
      targetId: "t",
      cardId: "tone",
      cardVersion: 1,
    });
    service.tones.bind(owner, {
      ...create,
      level: "agent",
      targetId: "a",
      cardId: null,
      cardVersion: null,
    });
    expect(service.tones.resolve(owner, { taskId: "t", agentId: "a" })).toMatchObject({
      explicitNone: true,
      binding: { level: "agent" },
    });
    expect(service.tones.resolve(owner, { taskId: "t" }).instruction).toContain(
      "Never alter tool parameters",
    );
    expect(() =>
      service.tones.bind(owner, {
        ...create,
        level: "task",
        targetId: "unknown",
        cardId: null,
        cardVersion: null,
      }),
    ).toThrow("NOT_FOUND");
    expect(() => service.tones.remove(owner, { id: "tone", expectedVersion: 1 })).toThrow("IN_USE");
    expect(() => service.tones.get(other, { id: "tone" })).toThrow("FORBIDDEN");
  });
  it("enforces typed slots, expiry, deterministic render and same-book supersession history", () => {
    setup();
    book();
    book("other");
    const fact = {
      ...create,
      id: "f",
      bookId: "facts",
      slot: "city",
      value: { type: "text", value: "Paris" },
      validFrom: "2026-12-01T00:00:00.000Z",
      expiresAt: "2026-12-13T00:00:00.000Z",
      supersedesId: null,
    };
    service.books.writeFact(owner, fact);
    expect(service.books.renderFacts(owner, { id: "facts" })).toBe("city: Paris\n");
    expect(() => service.books.writeFact(owner, { ...fact, id: "f2" })).toThrow("SLOT_CONFLICT");
    expect(() =>
      service.books.writeFact(owner, {
        ...fact,
        id: "f2",
        bookId: "other",
        supersedesId: "f",
        supersedesVersion: 1,
      }),
    ).toThrow("CROSS_BOOK");
    service.books.writeFact(owner, {
      ...fact,
      id: "f2",
      value: { type: "text", value: "Rome" },
      supersedesId: "f",
      supersedesVersion: 1,
    });
    expect(service.books.facts(owner, { bookId: "facts", history: true })).toHaveLength(2);
    expect(service.books.renderFacts(owner, { id: "facts" })).toBe("city: Rome\n");
    clock = "2026-12-13T00:00:00.000Z";
    expect(service.books.renderFacts(owner, { id: "facts" })).toBe("");
    expect(() =>
      service.books.writeFact(owner, {
        ...fact,
        id: "invalid",
        value: { type: "number", value: "wrong" },
      }),
    ).toThrow("INVALID_INPUT");
  });
  it("versions rules, filters expiry and roles, preserves review dates and stable priority order", () => {
    setup();
    book("rules", "rulebook");
    const rule = {
      ...create,
      bookId: "rules",
      text: "Review",
      roles: ["manager"],
      priority: 1,
      reviewAt: "2026-12-14T00:00:00.000Z",
      expiresAt: null,
    };
    service.books.writeRule(owner, { ...rule, id: "r" });
    service.books.writeRule(owner, {
      ...rule,
      id: "first",
      text: "First",
      priority: 10,
    });
    expect(service.books.renderRules(owner, { id: "rules", role: "worker" })).toBe("");
    expect(service.books.renderRules(owner, { id: "rules", role: "manager" })).toBe(
      "First\nReview\n",
    );
    service.books.updateRule(owner, {
      id: "r",
      expectedVersion: 1,
      text: "Reviewed",
    });
    expect(service.books.getRule(owner, { id: "r" })).toMatchObject({
      version: 2,
      reviewAt: rule.reviewAt,
    });
    expect(() =>
      service.books.updateRule(owner, {
        id: "r",
        expectedVersion: 1,
        text: "Stale",
      }),
    ).toThrow("CONFLICT");
    service.books.removeRule(owner, { id: "r", expectedVersion: 2 });
    expect(service.books.renderRules(owner, { id: "rules", role: "manager" })).toBe("First\n");
  });
  it("inherits bindings, stops on explicit none and refuses unconfirmed or stale cards", () => {
    setup();
    direction("root");
    direction("child", "root");
    service.tones.create(owner, {
      ...create,
      id: "tone",
      title: "Direct",
      instruction: "Be concise",
      guardrails: ["Do not invent facts"],
      confirmed: false,
    });
    expect(() =>
      service.tones.bind(owner, {
        ...create,
        level: "owner",
        targetId: "alice",
        cardId: "tone",
        cardVersion: 1,
      }),
    ).toThrow("UNCONFIRMED");
    service.tones.update(owner, {
      id: "tone",
      expectedVersion: 1,
      confirmed: true,
    });
    service.tones.bind(owner, {
      ...create,
      level: "owner",
      targetId: "alice",
      cardId: "tone",
      cardVersion: 2,
    });
    expect(service.tones.resolve(owner, { directionId: "child" }).card?.id).toBe("tone");
    service.tones.bind(owner, {
      ...create,
      level: "direction",
      targetId: "root",
      cardId: null,
      cardVersion: null,
    });
    expect(service.tones.resolve(owner, { directionId: "child" })).toMatchObject({
      explicitNone: true,
      card: null,
    });
    service.tones.unbind(owner, {
      level: "direction",
      targetId: "root",
      expectedVersion: 1,
    });
    service.tones.update(owner, {
      id: "tone",
      expectedVersion: 2,
      instruction: "Be precise",
    });
    expect(() => service.tones.resolve(owner, { directionId: "child" })).toThrow("STALE_BINDING");
  });
});

describe("dashboard", () => {
  it("re-arms only on a new edge after cooldown and preserves alerts, routines and readings on restore", () => {
    setup();
    page();
    service.pages.keep(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 1,
    });
    service.pages.bindRoutine(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 2,
      routineId: "routine",
    });
    const write = (id: string, value: number, at: string) =>
      service.pages.writeReading(owner, {
        id,
        pageId: "page",
        scopeId: "home",
        expectedVersion: 3,
        routineId: "routine",
        key: "count",
        value,
        at,
      });
    write("r1", 9, "2026-12-12T12:00:00.000Z");
    write("r2", 0, "2026-12-12T12:00:10.000Z");
    write("r3", 9, "2026-12-12T12:00:20.000Z");
    write("r4", 0, "2026-12-12T12:01:01.000Z");
    write("r5", 9, "2026-12-12T12:01:02.000Z");
    expect(service.pages.alerts(owner, { id: "page", scopeId: "home" })).toHaveLength(2);
    service.pages.restore(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 3,
      restoreVersion: 1,
    });
    expect(service.pages.get(owner, { id: "page", scopeId: "home" })).toMatchObject({
      version: 4,
      status: "kept",
      routineId: "routine",
    });
    expect(service.pages.readings(owner, { id: "page", scopeId: "home" })).toHaveLength(5);
    expect(service.pages.alerts(owner, { id: "page", scopeId: "home" })).toHaveLength(2);
    expect(() => service.pages.alerts(other, { id: "page", scopeId: "home" })).toThrow("FORBIDDEN");
    expect(
      service.pages.history(owner, { id: "page", scopeId: "home" }).map((v) => v.version),
    ).toEqual([1, 2, 3, 4]);
  });
  it("requires owner consent for Keep and pause, while routines receive data-only access", () => {
    setup();
    page();
    const agent = { ...owner, actorId: "routine" };
    expect(() =>
      service.pages.keep(agent, {
        id: "page",
        scopeId: "home",
        expectedVersion: 1,
      }),
    ).toThrow("FORBIDDEN");
    service.pages.keep(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 1,
    });
    service.pages.bindRoutine(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 2,
      routineId: "routine",
    });
    expect(() =>
      service.pages.pause(agent, {
        id: "page",
        scopeId: "home",
        expectedVersion: 3,
        paused: true,
      }),
    ).toThrow("FORBIDDEN");
    expect(() =>
      service.pages.patch(agent, {
        id: "page",
        scopeId: "home",
        expectedVersion: 3,
        title: "Hijack",
      }),
    ).toThrow("FORBIDDEN");
    service.pages.writeReading(agent, {
      id: "safe",
      pageId: "page",
      scopeId: "home",
      expectedVersion: 3,
      key: "count",
      value: 7,
      at: clock,
      routineId: "routine",
    });
    expect(service.pages.readings(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
  });
  it("rejects invalid patches atomically and gates paused, out-of-order and mismatched readings", () => {
    setup();
    page();
    service.pages.keep(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 1,
    });
    expect(() =>
      service.pages.patch(owner, {
        id: "page",
        scopeId: "home",
        expectedVersion: 2,
        elements: [{ key: "count", value: "wrong" }],
      }),
    ).toThrow("INVALID_INPUT");
    expect(service.pages.get(owner, { id: "page", scopeId: "home" }).version).toBe(2);
    const reading = {
      id: "r",
      pageId: "page",
      scopeId: "home",
      expectedVersion: 2,
      key: "count",
      value: 9,
      at: clock,
    };
    service.pages.writeReading(owner, reading);
    expect(() => service.pages.writeReading(owner, { ...reading, value: 10 })).toThrow("CONFLICT");
    service.pages.writeReading(owner, {
      ...reading,
      id: "old",
      value: 0,
      at: "2026-12-11T00:00:00.000Z",
    });
    expect(service.pages.alerts(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
    service.pages.pause(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 2,
      paused: true,
    });
    expect(() =>
      service.pages.writeReading(owner, {
        ...reading,
        id: "paused",
        expectedVersion: 3,
      }),
    ).toThrow("PAUSED");
    expect(service.pages.readings(owner, { id: "page", scopeId: "home" })).toHaveLength(2);
  });
  it("gates Keep, versions optimistic patches, and restores definitions without rolling back readings", () => {
    setup();
    page();
    const patch = {
      id: "page",
      scopeId: "home",
      expectedVersion: 1,
      elements: [{ key: "count", value: 2 }],
    };
    expect(() => service.pages.patch(owner, patch)).toThrow("NOT_KEPT");
    service.pages.keep(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 1,
    });
    service.pages.patch(owner, { ...patch, expectedVersion: 2 });
    expect(() => service.pages.patch(owner, { ...patch, expectedVersion: 2 })).toThrow("CONFLICT");
    service.pages.writeReading(owner, {
      id: "reading",
      pageId: "page",
      scopeId: "home",
      expectedVersion: 3,
      key: "count",
      value: 7,
      at: clock,
    });
    service.pages.restore(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 3,
      restoreVersion: 2,
    });
    expect(service.pages.get(owner, { id: "page", scopeId: "home" }).elements[0].value).toBe(0);
    expect(service.pages.readings(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
    expect(() => service.pages.get(owner, { id: "page", scopeId: "wrong" })).toThrow("FORBIDDEN");
  });
  it("binds routine writes, deduplicates refresh readings and edge-triggered metadata-only alerts", () => {
    setup();
    page();
    service.pages.keep(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 1,
    });
    service.pages.bindRoutine(owner, {
      id: "page",
      scopeId: "home",
      expectedVersion: 2,
      routineId: "routine",
    });
    const reading = {
      id: "read",
      pageId: "page",
      scopeId: "home",
      expectedVersion: 3,
      key: "count",
      value: 9,
      at: clock,
      routineId: "routine",
    };
    expect(() => service.pages.writeReading(owner, { ...reading, routineId: "wrong" })).toThrow(
      "FORBIDDEN",
    );
    service.pages.writeReading(owner, reading);
    service.pages.writeReading(owner, reading);
    expect(service.pages.readings(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
    expect(service.pages.alerts(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
    service.pages.writeReading(owner, { ...reading, id: "read2" });
    expect(service.pages.alerts(owner, { id: "page", scopeId: "home" })).toHaveLength(1);
  });
});

describe("isolated health", () => {
  it("validates health quantities and versions training/profile edits, deleting bodies but preserving metadata", () => {
    setup();
    service.health.authorize(owner, {
      ...create,
      id: "g",
      actorId: "alice",
      permissions: ["health.read", "health.write"],
    });
    const h: DomainPrincipal = {
      ...owner,
      scope: "health",
      healthGrantId: "g",
      permissions: ["health.read", "health.write"],
    };
    expect(() =>
      service.health.createIntake(h, {
        ...create,
        id: "bad",
        kind: "water",
        amount: 5000,
        unit: "ml",
        at: clock,
        note: "",
      }),
    ).toThrow("INVALID_INPUT");
    service.health.createWorkout(h, {
      ...create,
      id: "w",
      activity: "Run",
      durationMinutes: 10,
      at: clock,
      note: "PRIVATE_BODY",
    });
    service.health.updateWorkout(h, {
      id: "w",
      expectedVersion: 1,
      durationMinutes: 20,
    });
    expect(service.health.getWorkout(h, { id: "w" }).durationMinutes).toBe(20);
    service.health.createProfile(h, {
      ...create,
      id: "p",
      birthYear: 1990,
      heightCm: 170,
      note: "PRIVATE_BODY",
    });
    service.health.updateProfile(h, {
      id: "p",
      expectedVersion: 1,
      heightCm: 171,
    });
    expect(service.health.getProfile(h, { id: "p" }).heightCm).toBe(171);
    expect(() =>
      service.health.createProfile(h, {
        ...create,
        id: "p2",
        birthYear: 2000,
        heightCm: 170,
        note: "",
      }),
    ).toThrow("CONFLICT");
    const otherHealth = { ...h, ownerId: "bob", actorId: "bob" };
    expect(() => service.health.getWorkout(otherHealth, { id: "w" })).toThrow("FORBIDDEN");
    expect(() =>
      service.health.updateProfile(h, {
        id: "p",
        expectedVersion: 1,
        heightCm: 180,
      }),
    ).toThrow("CONFLICT");
    service.health.removeWorkout(h, { id: "w", expectedVersion: 2 });
    service.health.removeProfile(h, { id: "p", expectedVersion: 2 });
    expect(service.health.summary(h, {})).toMatchObject({
      workoutMinutes: 0,
      workoutCount: 0,
    });
    expect(JSON.stringify(service.health.notifications(h, {}))).not.toContain("PRIVATE_BODY");
    expect(db.read((sql) => sql.get("SELECT id FROM ph_profiles WHERE id='p'"))).toBeUndefined();
    expect(db.read((sql) => sql.get("SELECT id FROM ph_workouts WHERE id='w'"))).toBeUndefined();
    expect(service.health.tombstones(h, {})).toHaveLength(2);
    expect(() =>
      service.health.listIntakes(h, {
        from: "2026-12-13T00:00:00.000Z",
        to: clock,
      }),
    ).toThrow("INVALID_INPUT");
  });
  it("checks actor, owner and grant permissions for every operation and preserves tombstones", () => {
    setup();
    service.health.authorize(owner, {
      ...create,
      id: "read-only",
      actorId: "reader",
      permissions: ["health.read"],
    });
    const reader: DomainPrincipal = {
      ownerId: "alice",
      actorId: "reader",
      scope: "health",
      healthGrantId: "read-only",
      permissions: ["health.read", "health.write"],
    };
    expect(service.health.listIntakes(reader, {})).toEqual([]);
    const intake = {
      ...create,
      id: "i",
      kind: "protein",
      amount: 20,
      unit: "g",
      at: clock,
      note: "private",
    };
    expect(() => service.health.createIntake(reader, intake)).toThrow("FORBIDDEN");
    expect(() => service.health.listIntakes({ ...reader, actorId: "impostor" }, {})).toThrow(
      "FORBIDDEN",
    );
    expect(() =>
      service.health.authorize(
        { ...owner, actorId: "agent" },
        { ...create, id: "bad", actorId: "agent", permissions: ["health.read"] },
      ),
    ).toThrow("FORBIDDEN");
    service.health.authorize(owner, {
      ...create,
      id: "write",
      actorId: "alice",
      permissions: ["health.read", "health.write"],
    });
    const health: DomainPrincipal = {
      ...owner,
      scope: "health",
      healthGrantId: "write",
      permissions: ["health.read", "health.write"],
    };
    service.health.createIntake(health, intake);
    service.health.updateIntake(health, {
      id: "i",
      expectedVersion: 1,
      amount: 25,
    });
    expect(service.health.summary(health, {}).proteinG).toBe(25);
    expect(() => service.health.removeIntake(health, { id: "i", expectedVersion: 1 })).toThrow(
      "CONFLICT",
    );
    service.health.removeIntake(health, { id: "i", expectedVersion: 2 });
    expect(() => service.health.createIntake(health, intake)).toThrow("CONFLICT");
    expect(service.health.tombstones(health, {})).toMatchObject([
      { entityId: "i", kind: "intake", version: 3 },
    ]);
  });
  it("requires distinct scope and live grants, excludes bodies from summaries/notifications and respects revoke", () => {
    setup();
    const grant = service.health.authorize(owner, {
      ...create,
      id: "grant",
      actorId: "alice",
      permissions: ["health.read", "health.write"],
    });
    const health: DomainPrincipal = {
      ...owner,
      scope: "health",
      healthGrantId: grant.id,
      permissions: ["health.read", "health.write"],
    };
    const intake = {
      ...create,
      id: "water",
      kind: "water",
      amount: 250,
      unit: "ml",
      at: clock,
      note: "SECRET",
    };
    service.health.createIntake(health, intake);
    service.health.createWorkout(health, {
      ...create,
      id: "workout",
      activity: "run",
      durationMinutes: 30,
      at: clock,
      note: "SECRET",
    });
    service.health.createProfile(health, {
      ...create,
      id: "profile",
      birthYear: 1990,
      heightCm: 170,
      note: "SECRET",
    });
    expect(() => service.health.listIntakes({ ...health, scope: "task" }, {})).toThrow("FORBIDDEN");
    expect(() =>
      service.health.getProfile({ ...health, scope: "project" }, { id: "profile" }),
    ).toThrow("FORBIDDEN");
    expect(() => service.health.summary(owner, {})).toThrow("FORBIDDEN");
    expect(JSON.stringify(service.health.summary(health, {}))).not.toContain("SECRET");
    service.health.removeIntake(health, { id: "water", expectedVersion: 1 });
    expect(service.health.summary(health, {}).waterMl).toBe(0);
    expect(JSON.stringify(service.health.notifications(health, {}))).not.toContain("SECRET");
    expect(JSON.stringify(service.health.tombstones(health, {}))).not.toContain("SECRET");
    service.health.revoke(owner, { id: "grant", expectedVersion: 1 });
    expect(() => service.health.listWorkouts(health, {})).toThrow("FORBIDDEN");
    expect(() => service.health.createIntake(health, { ...intake, id: "again" })).toThrow(
      "FORBIDDEN",
    );
  });
});

it("dispatches only explicit APIs, validates unknown fields, and survives a real SQLite reopen", () => {
  setup();
  direction("persisted");
  expect(service.publicMethods()).toEqual([...PersonalDomainMethodSchema.options].sort());
  expect(() =>
    service.call(owner, "directions.create", {
      ...create,
      id: "invalid",
      title: "X",
      managerId: null,
      parentId: null,
      injected: true,
    }),
  ).toThrow("INVALID_INPUT");
  expect(() => service.call(owner, "health.dump", {})).toThrow("UNKNOWN_METHOD");
  for (const method of ["constructor", "books.database", "pages.__proto__", "toString"]) {
    expect(() => service.call(owner, method, {})).toThrow("UNKNOWN_METHOD");
  }
  db.close();
  db = openDaemonDatabase({
    path: join(directory, "domains.db"),
    modules: module!.personalDomainSchemas,
    logger: createTestLogger(),
  });
  service = new module!.PersonalDomains(db);
  expect(service.call(owner, "directions.get", { id: "persisted" })).toMatchObject({
    title: "persisted",
    version: 1,
  });
});

it("enforces optimistic concurrency across independent SQLite connections", () => {
  setup();
  direction("d");
  const second = openDaemonDatabase({
    path: join(directory, "domains.db"),
    modules: module!.personalDomainSchemas,
    logger: createTestLogger(),
  });
  try {
    const peer = new module!.PersonalDomains(second);
    const old = peer.directions.get(owner, { id: "d" });
    service.directions.update(owner, {
      id: "d",
      expectedVersion: old.version,
      title: "Winner",
    });
    expect(() =>
      peer.directions.update(owner, {
        id: "d",
        expectedVersion: old.version,
        title: "Loser",
      }),
    ).toThrow("CONFLICT");
    expect(peer.directions.get(owner, { id: "d" })).toMatchObject({
      title: "Winner",
      version: 2,
    });
    expect(peer.directions.events(owner, {})).toHaveLength(2);
  } finally {
    second.close();
  }
});
