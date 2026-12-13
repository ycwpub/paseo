import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  openDaemonDatabase,
  type DaemonDatabase,
  type SqlValue,
  type WriteSql,
} from "../database/index.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { deviceToolsSchema } from "./schema.js";
import { DeviceToolsService, type DeviceToolsAuthority } from "./service.js";
import { activeRequestBatch, REQUEST_BATCH_SIZE } from "./store.js";

let directory: string;
let db: DaemonDatabase;
let service: DeviceToolsService;
let now: number;
const identities = new Map([
  ["alice", { ownerId: "alice" }],
  ["phone", { ownerId: "alice", deviceId: "phone" }],
  ["tablet", { ownerId: "alice", deviceId: "tablet" }],
  ["bob-phone", { ownerId: "bob", deviceId: "bob-phone" }],
]);
const authority: DeviceToolsAuthority = {
  resolve: (principal) => identities.get(principal) ?? null,
  allowsScope: () => true,
  allowsAgent: () => true,
};
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-device-sweep-"));
  now = 1000;
  db = openDaemonDatabase({
    path: join(directory, "sweep.db"),
    modules: [deviceToolsSchema],
    logger: createTestLogger(),
  });
  service = new DeviceToolsService({ database: db, authority, clock: () => now });
  for (const principal of ["phone", "tablet", "bob-phone"]) {
    service.register(principal, {
      name: principal,
      platform: "ios",
      capabilities: ["clipboard.read", "clipboard.write"],
    });
  }
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});
function enqueue(requestId: string, deviceId = "phone") {
  return service.enqueue("alice", {
    requestId,
    deviceId,
    agentId: "agent",
    permissionId: "permission",
    deadline: now + 1000,
    call: { tool: "clipboard.read", args: {} },
  });
}
function state(owner: string, requestId: string) {
  return db.read(
    (sql) =>
      sql.get<{ state: string }>(
        "SELECT state FROM device_tools_requests WHERE owner_id = ? AND request_id = ?",
        owner,
        requestId,
      )?.state,
  );
}
function addOtherOwnerRequest() {
  const template = enqueue("template");
  db.write((sql) =>
    sql.run(
      "INSERT INTO device_tools_requests(owner_id,request_id,device_id,state,deadline,is_write,request,original) VALUES (?,?,?,?,?,?,?,?)",
      "bob",
      "other-owner",
      "bob-phone",
      "pending",
      template.deadline,
      0,
      JSON.stringify({
        ...template,
        ownerId: "bob",
        requestId: "other-owner",
        deviceId: "bob-phone",
      }),
      "{}",
    ),
  );
}

it("expires more than two bounded batches in separate transactions, skipping all terminal history", () => {
  const template = enqueue("template");
  db.write((sql) => {
    sql.run(`
      WITH RECURSIVE history(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM history WHERE n < 5000)
      INSERT INTO device_tools_requests(owner_id,request_id,device_id,state,deadline,is_write,request,original)
      SELECT 'bob', 'history-' || n, 'bob-phone', 'succeeded', 1, 1, 'do not decode history', '{}' FROM history
    `);
    for (let index = 0; index < 252; index++) {
      const ownerId = index % 2 ? "bob" : "alice";
      const deviceId = ownerId === "bob" ? "bob-phone" : "phone";
      const requestId = `active-${index}`;
      sql.run(
        "INSERT INTO device_tools_requests(owner_id,request_id,device_id,state,deadline,is_write,request,original) VALUES (?,?,?,?,?,?,?,?)",
        ownerId,
        requestId,
        deviceId,
        "pending",
        template.deadline,
        0,
        JSON.stringify({ ...template, ownerId, deviceId, requestId }),
        "{}",
      );
    }
  });
  const batches: Array<{ transaction: number; size: number; after: SqlValue; last: number }> = [];
  let transactions = 0;
  let deviceReads = 0;
  const traced: DaemonDatabase = {
    write<R>(fn: (sql: WriteSql) => R): R {
      const transaction = ++transactions;
      return db.write((sql) =>
        fn({
          ...sql,
          get<T>(query: string, ...params: SqlValue[]): T | undefined {
            if (query.includes("FROM device_tools_devices")) deviceReads++;
            return sql.get<T>(query, ...params);
          },
          all<T>(query: string, ...params: SqlValue[]): T[] {
            expect(query).toContain("state IN ('pending','confirmed','executing')");
            expect(query).toContain("sequence > ?");
            expect(query).toContain("ORDER BY sequence LIMIT ?");
            expect(params.at(-1)).toBe(REQUEST_BATCH_SIZE);
            const rows = sql.all<T>(query, ...params);
            const last = (rows.at(-1) as { sequence: number } | undefined)?.sequence ?? 0;
            batches.push({ transaction, size: rows.length, after: params[0], last });
            return rows;
          },
        }),
      );
    },
    read: db.read.bind(db),
    close: () => {},
  };
  now += 1000;
  new DeviceToolsService({ database: traced, authority, clock: () => now }).sweep();
  expect(batches.map((batch) => batch.size)).toEqual([100, 100, 53]);
  expect(batches.map((batch) => batch.transaction)).toEqual([1, 2, 3]);
  expect(batches.map((batch) => batch.after)).toEqual([0, batches[0].last, batches[1].last]);
  expect(deviceReads).toBe(6);
  expect(
    db.read(
      (sql) =>
        sql.get<{ count: number }>(
          "SELECT count(*) AS count FROM device_tools_requests WHERE state = 'expired'",
        )?.count,
    ),
  ).toBe(253);
  expect(
    db.read(
      (sql) =>
        sql.get<{ count: number }>(
          "SELECT count(*) AS count FROM device_tools_requests WHERE state = 'succeeded'",
        )?.count,
    ),
  ).toBe(5000);
});

it.each(["get", "cancel", "revise"] as const)(
  "scopes %s expiration to its authorized owner and request",
  (operation) => {
    addOtherOwnerRequest();
    enqueue("other-request");
    now += 1000;
    if (operation === "get") expect(service.get("alice", "template").state).toBe("expired");
    if (operation === "cancel") service.cancel("alice", "template");
    if (operation === "revise")
      expect(() =>
        service.revise("alice", {
          requestId: "template",
          revision: 1,
          deadline: now + 1000,
          call: { tool: "clipboard.read", args: {} },
        }),
      ).toThrow(/stale/i);
    expect(state("alice", "template")).toBe("expired");
    expect(state("alice", "other-request")).toBe("pending");
    expect(state("bob", "other-owner")).toBe("pending");
  },
);

it("scopes enqueue expiration to its owner without touching another owner", () => {
  addOtherOwnerRequest();
  enqueue("tablet-request", "tablet");
  now += 1000;
  enqueue("fresh");
  expect(state("alice", "template")).toBe("expired");
  expect(state("alice", "tablet-request")).toBe("expired");
  expect(state("bob", "other-owner")).toBe("pending");
});

it.each(["claim", "nextConfirmation", "confirm", "reconcile"] as const)(
  "scopes %s expiration to its authenticated owner and device",
  (operation) => {
    addOtherOwnerRequest();
    enqueue("tablet-request", "tablet");
    now += 1000;
    if (operation === "confirm")
      expect(() =>
        service.confirm("phone", {
          requestId: "template",
          revision: 1,
          confirmationId: "stale",
          allow: true,
        }),
      ).toThrow(/stale/i);
    else service[operation]("phone");
    expect(state("alice", "template")).toBe("expired");
    expect(state("alice", "tablet-request")).toBe("pending");
    expect(state("bob", "other-owner")).toBe("pending");
  },
);

it("does not sweep any work on behalf of an unauthenticated device", () => {
  enqueue("template");
  now += 1000;
  for (const operation of ["get", "claim", "nextConfirmation", "reconcile"] as const) {
    expect(() => service[operation]("missing", "template")).toThrow(/authenticated/i);
  }
  expect(state("alice", "template")).toBe("pending");
});

it("does not sweep work before checking a revoked scope or a mismatched request device", () => {
  enqueue("template");
  now += 1000;
  const restricted = new DeviceToolsService({
    database: db,
    authority: { ...authority, allowsScope: () => false },
    clock: () => now,
  });
  for (const operation of ["get", "claim", "nextConfirmation", "reconcile"] as const) {
    expect(() => restricted[operation]("phone", "template")).toThrow(/scope/i);
  }
  expect(() => service.get("tablet", "template")).toThrow(/not found/i);
  expect(state("alice", "template")).toBe("pending");
});

it("upgrades a populated v2 database additively and uses active partial indexes", () => {
  const path = join(directory, "v2.db");
  const legacy = openDaemonDatabase({
    path,
    modules: [{ ...deviceToolsSchema, migrations: deviceToolsSchema.migrations.slice(0, 2) }],
    logger: createTestLogger(),
  });
  const template = enqueue("template");
  const result = {
    resultId: "v2-result",
    requestId: "completed",
    revision: 1,
    claimId: "v2-claim",
    status: "succeeded" as const,
    output: { nativeId: "preserved" },
  };
  legacy.write((sql) => {
    sql.run(
      "INSERT INTO device_tools_devices(device_id,owner_id,registration,revision,updated_at,connection_id,advertised) VALUES (?,?,?,?,?,?,?)",
      "phone",
      "alice",
      JSON.stringify({ name: "Phone", platform: "ios", capabilities: ["clipboard.read"] }),
      1,
      now,
      "prior-connection",
      '["clipboard.read"]',
    );
    sql.run(
      "INSERT INTO device_tools_requests(owner_id,request_id,device_id,state,deadline,is_write,request,original) VALUES (?,?,?,?,?,?,?,?)",
      "alice",
      "template",
      "phone",
      "pending",
      template.deadline,
      0,
      JSON.stringify(template),
      "{}",
    );
    sql.run(
      "INSERT INTO device_tools_requests(owner_id,request_id,device_id,state,deadline,is_write,request,original) VALUES (?,?,?,?,?,?,?,?)",
      "alice",
      "completed",
      "phone",
      "succeeded",
      template.deadline,
      0,
      JSON.stringify({
        ...template,
        requestId: "completed",
        state: "succeeded",
        claimId: "v2-claim",
      }),
      "{}",
    );
    sql.run(
      "INSERT INTO device_tools_results(result_id,owner_id,device_id,request_id,revision,claim_id,receipt) VALUES (?,?,?,?,?,?,?)",
      result.resultId,
      "alice",
      "phone",
      result.requestId,
      result.revision,
      result.claimId,
      JSON.stringify(result),
    );
    sql.run(`
      WITH RECURSIVE history(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM history WHERE n < 2500)
      INSERT INTO device_tools_requests(owner_id,request_id,device_id,state,deadline,is_write,request,original)
      SELECT 'alice', 'history-' || n, 'phone', 'succeeded', 1, 1, 'do not decode history', '{}' FROM history
    `);
  });
  legacy.close();
  const upgraded = openDaemonDatabase({
    path,
    modules: [deviceToolsSchema],
    logger: createTestLogger(),
  });
  try {
    upgraded.read((sql) => {
      expect(
        sql.get<{ connection_id: string }>("SELECT connection_id FROM device_tools_devices")
          ?.connection_id,
      ).toBe("prior-connection");
      expect(
        sql.get<{ count: number }>("SELECT count(*) AS count FROM device_tools_requests")?.count,
      ).toBe(2502);
      expect(activeRequestBatch(sql, {})).toEqual([{ sequence: 1, request: template }]);
      for (const [scope, index] of [
        [{}, "device_tools_active_sequence"],
        [{ ownerId: "alice" }, "device_tools_active_owner"],
        [{ ownerId: "alice", deviceId: "phone" }, "device_tools_active_device"],
      ] as const) {
        activeRequestBatch(
          {
            ...sql,
            all<T>(query: string, ...params: SqlValue[]): T[] {
              const plan = sql
                .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, ...params)
                .map((row) => row.detail)
                .join("\n");
              expect(plan).toContain(index);
              expect(plan).not.toContain("USE TEMP B-TREE");
              return sql.all<T>(query, ...params);
            },
          },
          scope,
        );
      }
      const indexes = sql
        .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
        .map((row) => row.name);
      expect(indexes).toEqual(
        expect.arrayContaining([
          "device_tools_active_writes",
          "device_tools_result_tuple",
          "device_tools_connected",
        ]),
      );
      const writePlan = sql
        .all<{ detail: string }>(
          `EXPLAIN QUERY PLAN SELECT request FROM device_tools_requests
          WHERE owner_id = ? AND device_id = ? AND is_write = 1
          AND state IN ('pending','confirmed','executing','unknown') ORDER BY sequence LIMIT 1`,
          "alice",
          "phone",
        )
        .map((row) => row.detail)
        .join("\n");
      expect(writePlan).toContain("device_tools_active_writes");
      expect(writePlan).not.toContain("USE TEMP B-TREE");
    });
    const upgradedService = new DeviceToolsService({
      database: upgraded,
      authority,
      clock: () => now + 1000,
    });
    upgradedService.recoverOnStartup();
    expect(upgradedService.get("alice", "template").state).toBe("expired");
    expect(upgradedService.result("alice", "completed")).toEqual(result);
  } finally {
    upgraded.close();
  }
});
