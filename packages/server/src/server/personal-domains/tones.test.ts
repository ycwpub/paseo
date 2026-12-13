import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  DatabaseSchemaTooNewError,
  openDaemonDatabase,
  type DaemonDatabase,
  type SchemaModule,
} from "../database/index.js";
import type { DomainPrincipal, ToneBinding } from "../../../../protocol/src/personal-domains.js";
import { PersonalDomains, personalDomainsSchema } from "./index.js";

const owner: DomainPrincipal = {
  ownerId: "alice",
  actorId: "alice",
  scope: "personal",
  permissions: ["domains.read", "domains.write"],
};
const other: DomainPrincipal = { ...owner, ownerId: "bob", actorId: "bob" };
const levels = ["owner", "direction", "task", "agent"] as const;
const legacySchema: SchemaModule = {
  ...personalDomainsSchema,
  migrations: personalDomainsSchema.migrations.slice(0, 1),
};
let directory: string;
let db: DaemonDatabase;
let service: PersonalDomains;
let connections: DaemonDatabase[];

function connect(schema = personalDomainsSchema): DaemonDatabase {
  const connection = openDaemonDatabase({
    path: join(directory, "tones.db"),
    modules: [schema],
    logger: createTestLogger(),
  });
  connections.push(connection);
  return connection;
}
function reopen() {
  db.close();
  connections.splice(connections.indexOf(db), 1);
  db = connect();
  service = new PersonalDomains(db);
}
function setup() {
  db = connect();
  service = new PersonalDomains(db);
  for (const [id, parentId] of [
    ["root", null],
    ["target", "root"],
  ] as const) {
    service.directions.create(owner, {
      id,
      expectedVersion: 0,
      title: id,
      parentId,
      managerId: null,
    });
  }
  service.directions.createGoal(owner, {
    id: "goal",
    expectedVersion: 0,
    directionId: "target",
    taskId: "target",
    agentId: "target",
    title: "Goal",
    managerId: null,
    state: "running",
    progress: 0,
    waitReason: null,
  });
  for (const id of ["tone", "inherited"]) {
    service.tones.create(owner, {
      id,
      expectedVersion: 0,
      title: id,
      instruction: id,
      guardrails: ["Do not invent facts"],
      confirmed: true,
    });
  }
}
function target(level: ToneBinding["level"]) {
  return { level, targetId: level === "owner" ? owner.ownerId : "target" };
}
function resolution(level: ToneBinding["level"]) {
  if (level === "direction") return { directionId: "target" };
  if (level === "task") return { taskId: "target" };
  if (level === "agent") return { agentId: "target" };
  return {};
}
function rows() {
  return db.read((sql) =>
    sql.all("SELECT * FROM pd_tone_bindings ORDER BY owner_id,level,target_id"),
  );
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "persona-tones-"));
  connections = [];
});
afterEach(() => {
  for (const connection of connections) connection.close();
  rmSync(directory, { recursive: true, force: true });
});

describe("tone binding revision fences", () => {
  it.each(levels)("rejects ABA replays at the %s level across SQLite reopen", (level) => {
    setup();
    if (level !== "owner") {
      service.tones.bind(owner, {
        level: "direction",
        targetId: "root",
        expectedVersion: 0,
        cardId: "inherited",
        cardVersion: 1,
      });
    }
    const original = service.tones.bind(owner, {
      ...target(level),
      expectedVersion: 0,
      cardId: "tone",
      cardVersion: 1,
    });
    expect(original.version).toBe(1);
    const staleCardWrite = {
      ...target(level),
      expectedVersion: original.version,
      cardId: "tone",
      cardVersion: 1,
    };
    const removed = service.tones.unbind(owner, {
      ...target(level),
      expectedVersion: original.version,
    });
    expect(removed).toEqual({ removed: true, version: 2 });
    reopen();
    expect(service.tones.bindings(owner, {})).not.toContainEqual(original);
    expect(service.tones.resolve(owner, resolution(level))).toMatchObject({
      explicitNone: false,
      card: level === "owner" ? null : { id: "inherited" },
      binding: level === "owner" ? null : { level: "direction", targetId: "root" },
    });
    const tombstone = rows();
    expect(() => service.tones.bind(owner, staleCardWrite)).toThrow("CONFLICT");
    expect(() =>
      service.tones.unbind(owner, { ...target(level), expectedVersion: removed.version }),
    ).toThrow("NOT_FOUND");
    expect(() =>
      service.tones.bind(owner, {
        ...staleCardWrite,
        expectedVersion: removed.version,
        cardVersion: 99,
      }),
    ).toThrow("CONFLICT");
    expect(rows()).toEqual(tombstone);

    const none = service.tones.bind(owner, {
      ...target(level),
      expectedVersion: removed.version,
      cardId: null,
      cardVersion: null,
    });
    expect(none).toMatchObject({ version: 3, cardId: null, cardVersion: null });
    reopen();
    const peer = new PersonalDomains(connect());
    const beforeReplay = rows();
    expect(() => peer.tones.bind(owner, staleCardWrite)).toThrow("CONFLICT");
    expect(() =>
      peer.tones.unbind(owner, { ...target(level), expectedVersion: original.version }),
    ).toThrow("CONFLICT");
    expect(rows()).toEqual(beforeReplay);
    expect(service.tones.bindings(owner, {})).toContainEqual(none);
    expect(service.tones.resolve(owner, resolution(level))).toMatchObject({
      explicitNone: true,
      card: null,
      binding: none,
      instruction: "",
    });

    expect(service.tones.unbind(owner, { ...target(level), expectedVersion: 3 })).toEqual({
      removed: true,
      version: 4,
    });
    const rebound = peer.tones.bind(owner, {
      ...target(level),
      expectedVersion: 4,
      cardId: "tone",
      cardVersion: 1,
    });
    expect(rebound.version).toBe(5);
    expect(() => peer.tones.bind(owner, staleCardWrite)).toThrow("CONFLICT");
    expect(service.tones.resolve(owner, resolution(level))).toMatchObject({
      explicitNone: false,
      card: { id: "tone", version: 1 },
      binding: rebound,
    });
  });

  it("rejects a version-zero recreate instead of resetting the deleted binding revision", () => {
    setup();
    const input = {
      level: "owner",
      targetId: "alice",
      expectedVersion: 0,
      cardId: "tone",
      cardVersion: 1,
    };
    service.tones.bind(owner, input);
    service.tones.unbind(owner, { ...target("owner"), expectedVersion: 1 });
    const before = rows();
    expect(() => service.tones.bind(owner, { ...input, cardId: null, cardVersion: null })).toThrow(
      "CONFLICT",
    );
    expect(rows()).toEqual(before);
  });

  it.each(["project", "task", "health"] as const)(
    "denies %s scope without changing the fence",
    (scope) => {
      setup();
      service.tones.bind(owner, {
        ...target("owner"),
        expectedVersion: 0,
        cardId: "tone",
        cardVersion: 1,
      });
      service.tones.unbind(owner, { ...target("owner"), expectedVersion: 1 });
      const before = rows();
      const principal = { ...owner, scope };
      expect(() =>
        service.tones.bind(principal, {
          ...target("owner"),
          expectedVersion: 2,
          cardId: null,
          cardVersion: null,
        }),
      ).toThrow("FORBIDDEN");
      expect(() =>
        service.tones.unbind(principal, {
          ...target("owner"),
          expectedVersion: 2,
        }),
      ).toThrow("FORBIDDEN");
      expect(() => service.tones.bindings(principal, {})).toThrow("FORBIDDEN");
      expect(() => service.tones.resolve(principal, {})).toThrow("FORBIDDEN");
      expect(rows()).toEqual(before);
    },
  );

  it("keeps owner and level fences independent and releases deleted card references", () => {
    setup();
    for (const level of ["direction", "task", "agent"] as const) {
      service.tones.bind(owner, {
        ...target(level),
        expectedVersion: 0,
        cardId: "tone",
        cardVersion: 1,
      });
    }
    service.tones.unbind(owner, { ...target("direction"), expectedVersion: 1 });
    expect(service.tones.bindings(owner, {}).map((b) => [b.level, b.version])).toEqual([
      ["agent", 1],
      ["task", 1],
    ]);
    expect(() =>
      service.tones.bind(other, {
        ...target("direction"),
        expectedVersion: 2,
        cardId: null,
        cardVersion: null,
      }),
    ).toThrow("FORBIDDEN");
    const before = rows();
    const readOnly: DomainPrincipal = { ...owner, permissions: ["domains.read"] };
    expect(() =>
      service.tones.bind(readOnly, {
        ...target("direction"),
        expectedVersion: 2,
        cardId: null,
        cardVersion: null,
      }),
    ).toThrow("FORBIDDEN");
    expect(rows()).toEqual(before);
    const foreign = service.tones.bind(other, {
      level: "owner",
      targetId: "bob",
      expectedVersion: 0,
      cardId: null,
      cardVersion: null,
    });
    expect(foreign.version).toBe(1);
    expect(service.tones.bindings(other, {})).toEqual([foreign]);
    for (const level of ["task", "agent"] as const) {
      service.tones.unbind(owner, { ...target(level), expectedVersion: 1 });
    }
    expect(service.tones.remove(owner, { id: "tone", expectedVersion: 1 })).toEqual({
      id: "tone",
      version: 2,
      removed: true,
    });
    expect(service.tones.bindings(owner, {})).toEqual([]);
    expect(service.tones.resolve(owner, { taskId: "target", agentId: "target" })).toMatchObject({
      card: null,
      binding: null,
      explicitNone: false,
    });
  });

  it("isolates revisions for two owners with the same task target", () => {
    setup();
    const input = {
      ...target("task"),
      expectedVersion: 0,
      cardId: null,
      cardVersion: null,
    };
    service.tones.bind(owner, input);
    service.tones.unbind(owner, { ...target("task"), expectedVersion: 1 });
    const before = rows();
    expect(() =>
      service.tones.unbind(other, {
        ...target("task"),
        expectedVersion: 2,
      }),
    ).toThrow("NOT_FOUND");
    expect(rows()).toEqual(before);
    service.directions.create(other, {
      id: "bob-direction",
      expectedVersion: 0,
      title: "Bob",
      parentId: null,
      managerId: null,
    });
    service.directions.createGoal(other, {
      id: "bob-goal",
      expectedVersion: 0,
      directionId: "bob-direction",
      taskId: "target",
      agentId: null,
      title: "Bob goal",
      managerId: null,
      state: "running",
      progress: 0,
      waitReason: null,
    });
    const foreign = service.tones.bind(other, input);
    expect(foreign.version).toBe(1);
    const own = service.tones.bind(owner, { ...input, expectedVersion: 2 });
    expect(own.version).toBe(3);
    expect(service.tones.bindings(owner, {})).toEqual([own]);
    expect(service.tones.bindings(other, {})).toEqual([foreign]);
    expect(service.tones.resolve(other, { taskId: "target" })).toMatchObject({
      explicitNone: true,
      binding: foreign,
    });
    expect(service.tones.resolve(owner, { taskId: "target" })).toMatchObject({
      explicitNone: true,
      binding: own,
    });
  });

  it("migrates existing version-1 bindings without resetting card or explicit-none revisions", () => {
    db = connect(legacySchema);
    db.write((sql) => {
      sql.run(
        "INSERT INTO pd_tones VALUES(?,?,?,?,?,?,?)",
        "tone",
        "alice",
        1,
        "Tone",
        "Be concise",
        '["Do not invent facts"]',
        1,
      );
      sql.run(
        "INSERT INTO pd_directions VALUES(?,?,?,?,?,?,?)",
        "target",
        "alice",
        1,
        "Target",
        null,
        null,
        0,
      );
      sql.run(
        "INSERT INTO pd_tone_bindings VALUES(?,?,?,?,?,?)",
        "alice",
        "owner",
        "alice",
        7,
        "tone",
        1,
      );
      sql.run(
        "INSERT INTO pd_tone_bindings VALUES(?,?,?,?,?,?)",
        "alice",
        "direction",
        "target",
        4,
        null,
        null,
      );
    });
    reopen();
    expect(
      db.read((sql) =>
        sql.get(
          "SELECT version,min_reader_version FROM schema_versions WHERE module=?",
          personalDomainsSchema.name,
        ),
      ),
    ).toEqual({ version: 2, min_reader_version: 2 });
    expect(
      db.read((sql) => sql.all("SELECT removed FROM pd_tone_bindings ORDER BY level")),
    ).toEqual([{ removed: 0 }, { removed: 0 }]);
    expect(() => connect(legacySchema)).toThrow(DatabaseSchemaTooNewError);
    expect(service.tones.bindings(owner, {})).toEqual([
      {
        ownerId: "alice",
        level: "direction",
        targetId: "target",
        version: 4,
        cardId: null,
        cardVersion: null,
      },
      {
        ownerId: "alice",
        level: "owner",
        targetId: "alice",
        version: 7,
        cardId: "tone",
        cardVersion: 1,
      },
    ]);
    expect(service.tones.resolve(owner, { directionId: "target" })).toMatchObject({
      explicitNone: true,
      binding: { version: 4 },
    });
    expect(
      service.tones.unbind(owner, {
        level: "direction",
        targetId: "target",
        expectedVersion: 4,
      }),
    ).toEqual({ removed: true, version: 5 });
    expect(service.tones.resolve(owner, { directionId: "target" })).toMatchObject({
      explicitNone: false,
      card: { id: "tone" },
      binding: { version: 7 },
    });
    service.tones.bind(owner, {
      level: "direction",
      targetId: "target",
      expectedVersion: 5,
      cardId: null,
      cardVersion: null,
    });
    reopen();
    const before = rows();
    expect(() =>
      service.tones.bind(owner, {
        level: "direction",
        targetId: "target",
        expectedVersion: 4,
        cardId: "tone",
        cardVersion: 1,
      }),
    ).toThrow("CONFLICT");
    expect(rows()).toEqual(before);
    expect(service.tones.resolve(owner, { directionId: "target" })).toMatchObject({
      explicitNone: true,
      binding: { version: 6 },
    });
  });
});
