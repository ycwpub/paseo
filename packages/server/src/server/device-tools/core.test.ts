import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { deviceToolsSchema } from "./schema.js";
import { DeviceToolsService, type DeviceToolsAuthority } from "./service.js";

let directory: string;
let db: DaemonDatabase;
let service: DeviceToolsService;
let now: number;
let allowed: boolean;
let scoped: boolean;
let advanceClock: boolean;
let deviceScope: boolean;
const identities = new Map([
  ["alice", { ownerId: "alice" }],
  ["bob", { ownerId: "bob" }],
  ["phone", { ownerId: "alice", deviceId: "phone" }],
  ["phone-new-session", { ownerId: "alice", deviceId: "phone" }],
  ["tablet", { ownerId: "alice", deviceId: "tablet" }],
  ["bob-phone", { ownerId: "bob", deviceId: "bob-phone" }],
]);
const authority: DeviceToolsAuthority = {
  resolve: (principal) => identities.get(principal) ?? null,
  allowsScope: ({ scope }) => scoped && (scope !== "device-tools:execute" || deviceScope),
  allowsAgent: ({ ownerId, agentId, permissionId }) =>
    allowed && ownerId === "alice" && agentId === "agent" && permissionId === "permission",
};
function open() {
  db = openDaemonDatabase({
    path: join(directory, "device.db"),
    modules: [deviceToolsSchema],
    logger: createTestLogger(),
  });
  service = new DeviceToolsService({
    database: db,
    authority,
    clock: () => (advanceClock ? now++ : now),
  });
  service.recoverOnStartup();
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-device-tools-"));
  now = 1000;
  allowed = true;
  scoped = true;
  deviceScope = true;
  advanceClock = false;
  open();
});
afterEach(() => {
  db?.close();
  rmSync(directory, { recursive: true, force: true });
});
function register(principal = "phone", tools = ["clipboard.read", "clipboard.write"] as const) {
  return service.register(principal, {
    name: principal,
    platform: "ios",
    capabilities: [...tools],
  });
}
function enqueue(requestId = "q", overrides: Record<string, unknown> = {}) {
  return service.enqueue("alice", {
    requestId,
    agentId: "agent",
    permissionId: "permission",
    deadline: now + 10000,
    call: { tool: "clipboard.write", args: { text: requestId } },
    ...overrides,
  });
}
function confirm(requestId = "q") {
  const card = service.nextConfirmation("phone")!;
  expect(card.requestId).toBe(requestId);
  return service.confirm("phone", {
    requestId,
    revision: card.revision,
    confirmationId: card.confirmationId,
    allow: true,
  });
}
function receipt(claim: NonNullable<ReturnType<DeviceToolsService["claim"]>>, resultId = "r") {
  return {
    resultId,
    requestId: claim.requestId,
    revision: claim.revision,
    claimId: claim.claimId,
    status: "succeeded" as const,
    output: { written: true },
  };
}

describe("authenticated registration and original Agent permission", () => {
  it("denies unauthenticated and owner-spoofing registrations by default", () => {
    expect(() => register("missing")).toThrow(/authenticated/);
    expect(() => register("alice")).toThrow(/device/);
    service.register("phone", { name: "Phone", platform: "ios" });
    expect(() => enqueue()).toThrow(/capability/);
    expect(() =>
      service.register("phone", { name: "Phone", platform: "ios", ownerId: "bob" }),
    ).toThrow();
  });
  it("requires original Agent authority independently of device opt-in", () => {
    register();
    expect(() => enqueue("q", { permissionId: "forged" })).toThrow(/Agent/);
    enqueue();
    const card = service.nextConfirmation("phone")!;
    allowed = false;
    expect(() => service.confirm("phone", { ...card, allow: true })).toThrow(/Agent/);
    expect(service.claim("phone")).toBeNull();
    expect(service.get("alice", "q").state).toBe("failed");
  });
  it("does not turn a read into a write authorization", () => {
    register();
    enqueue("read", { call: { tool: "clipboard.read", args: {} } });
    const read = service.claim("phone")!;
    expect(read.call.tool).toBe("clipboard.read");
    service.receipt("phone", receipt(read));
    enqueue("write");
    expect(service.claim("phone")).toBeNull();
    expect(service.get("alice", "write").state).toBe("pending");
  });
  it("binds requests, confirmation, claim and receipt to the authenticated owner/device", () => {
    register();
    register("bob-phone");
    enqueue();
    expect(() => service.get("bob", "q")).toThrow(/not found/);
    expect(() => service.cancel("bob", "q")).toThrow(/not found/);
    const card = service.nextConfirmation("phone")!;
    expect(() => service.confirm("bob-phone", { ...card, allow: true })).toThrow();
    confirm();
    const claim = service.claim("phone")!;
    expect(() => service.receipt("bob-phone", receipt(claim))).toThrow(/not found/);
    expect(service.claim("bob-phone")).toBeNull();
  });
});

describe("serial writes, revisions and expiration", () => {
  it("serializes both confirmation and concurrent claims across service instances", async () => {
    register();
    enqueue("first");
    enqueue("second");
    const first = service.nextConfirmation("phone")!;
    expect(first.requestId).toBe("first");
    expect(service.nextConfirmation("phone")).toEqual(first);
    confirm("first");
    expect(service.nextConfirmation("phone")).toBeNull();
    const another = new DeviceToolsService({ database: db, authority, clock: () => now });
    another.connect("phone");
    const fresh = another.nextConfirmation("phone")!;
    another.confirm("phone", { ...fresh, allow: true });
    const claims = await Promise.all([
      Promise.resolve().then(() => service.claim("phone")),
      Promise.resolve().then(() => another.claim("phone")),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(service.nextConfirmation("phone")).toBeNull();
    service.receipt("phone", receipt(claims.find(Boolean)!));
    expect(another.nextConfirmation("phone")?.requestId).toBe("second");
  });
  it("rejects duplicate, stale and expired confirmations without executing", () => {
    register();
    enqueue();
    const old = service.nextConfirmation("phone")!;
    service.revise("alice", {
      requestId: "q",
      revision: 1,
      deadline: 5000,
      call: { tool: "clipboard.write", args: { text: "changed" } },
    });
    expect(() => service.confirm("phone", { ...old, allow: true })).toThrow(/stale/i);
    const current = service.nextConfirmation("phone")!;
    service.confirm("phone", { ...current, allow: true });
    expect(() => service.confirm("phone", { ...current, allow: true })).toThrow(/stale/i);
    now = 5000;
    expect(service.claim("phone")).toBeNull();
    expect(service.get("alice", "q").state).toBe("expired");
  });
  it("denial, cancellation and registration revision invalidate active requests", () => {
    register();
    enqueue("deny");
    const card = service.nextConfirmation("phone")!;
    service.confirm("phone", { ...card, allow: false });
    expect(service.get("alice", "deny").state).toBe("failed");
    enqueue("cancel");
    const canceled = service.nextConfirmation("phone")!;
    service.cancel("alice", "cancel");
    expect(() => service.confirm("phone", { ...canceled, allow: true })).toThrow();
    enqueue("revision");
    confirm("revision");
    register();
    expect(service.claim("phone")).toBeNull();
    expect(service.get("alice", "revision").state).toBe("failed");
  });
  it("revocation affects executing requests and clears primary without replay", () => {
    register();
    service.setPrimary("alice", "phone");
    enqueue();
    confirm();
    service.claim("phone");
    service.revoke("alice", "phone");
    expect(service.get("alice", "q").state).toBe("unknown");
    expect(() => service.connect("phone")).toThrow(/revoked/);
    expect(() => register()).toThrow(/revoked/);
    expect(service.devices("alice")[0].primary).toBe(false);
    expect(() => service.revoke("bob", "phone")).toThrow(/not found/);
  });
});

describe("durable offline delivery and reconciliation", () => {
  it("selects an opted-in online write device without a primary and never migrates a queued target", () => {
    register();
    register("tablet");
    service.disconnect("phone");
    expect(enqueue("fallback").deviceId).toBe("tablet");
    expect(() => enqueue("explicit-offline", { deviceId: "phone" })).toThrow(/offline/);
    expect(() =>
      enqueue("offline-read", {
        deviceId: "phone",
        queueIfOffline: true,
        call: { tool: "clipboard.read", args: {} },
      }),
    ).toThrow(/writes/);
    expect(enqueue("pinned", { deviceId: "phone", queueIfOffline: true }).deviceId).toBe("phone");
    service.setPrimary("alice", "tablet");
    expect(service.get("alice", "pinned").deviceId).toBe("phone");
    expect(() => service.setPrimary("bob", "tablet")).toThrow(/not found/);
    expect(() => service.setPrimary("alice", "")).toThrow();
    expect(service.devices("alice").find((d) => d.deviceId === "tablet")?.primary).toBe(true);
  });
  it("pins queued writes to the primary, but selects an online read fallback", () => {
    register();
    register("tablet");
    service.setPrimary("alice", "phone");
    service.disconnect("phone");
    expect(() => enqueue()).toThrow(/offline/);
    expect(enqueue("queued", { queueIfOffline: true }).deviceId).toBe("phone");
    expect(service.nextConfirmation("tablet")).toBeNull();
    expect(enqueue("read", { call: { tool: "clipboard.read", args: {} } }).deviceId).toBe("tablet");
    service.connect("phone");
    expect(service.nextConfirmation("phone")?.requestId).toBe("queued");
  });
  it("never blindly replays an ambiguous write and reconciles bound duplicate results", () => {
    register();
    enqueue();
    confirm();
    const claim = service.claim("phone")!;
    service.disconnect("phone");
    expect(service.get("alice", "q").state).toBe("unknown");
    service.connect("phone");
    enqueue("second");
    expect(service.claim("phone")).toBeNull();
    expect(service.nextConfirmation("phone")).toBeNull();
    expect(service.reconcile("phone").map((r) => r.requestId)).toEqual(["q"]);
    const result = receipt(claim);
    expect(service.receipt("phone", result).state).toBe("succeeded");
    expect(service.receipt("phone", result).state).toBe("succeeded");
    expect(() => service.receipt("phone", { ...result, output: "forged" })).toThrow(/result/);
    expect(service.nextConfirmation("phone")?.requestId).toBe("second");
  });
  it("persists pending, confirmation, claims and receipts across physical reopen", () => {
    register();
    enqueue("pending");
    const card = service.nextConfirmation("phone")!;
    db.close();
    open();
    expect(service.devices("alice")[0].online).toBe(false);
    service.connect("phone");
    const fresh = service.nextConfirmation("phone")!;
    expect(fresh.confirmationId).not.toBe(card.confirmationId);
    expect(() => service.confirm("phone", { ...card, allow: true })).toThrow(/stale/i);
    confirm("pending");
    const claim = service.claim("phone")!;
    db.close();
    open();
    expect(service.get("alice", "pending").state).toBe("unknown");
    service.connect("phone");
    expect(service.claim("phone")).toBeNull();
    const result = receipt(claim);
    service.receipt("phone", result);
    db.close();
    open();
    expect(service.receipt("phone", result).state).toBe("succeeded");
  });
  it("keeps work durable but requires fresh device confirmation after restart", () => {
    register();
    enqueue();
    confirm();
    db.close();
    open();
    expect(service.claim("phone")).toBeNull();
    service.connect("phone");
    expect(service.claim("phone")).toBeNull();
    confirm();
    expect(service.claim("phone")?.requestId).toBe("q");
  });
  it("expires unclaimed work and preserves uncertain effects after deadline", () => {
    register();
    enqueue("expired");
    now += 10000;
    expect(service.nextConfirmation("phone")).toBeNull();
    expect(service.get("alice", "expired").state).toBe("expired");
    enqueue("executing");
    confirm("executing");
    const claim = service.claim("phone")!;
    now += 10000;
    expect(service.get("alice", "executing").state).toBe("unknown");
    expect(service.receipt("phone", receipt(claim)).state).toBe("succeeded");
  });
  it("makes repeated request IDs idempotent and rejects changed parameters", () => {
    register();
    const q = enqueue();
    expect(enqueue()).toEqual(q);
    expect(() =>
      enqueue("q", { call: { tool: "clipboard.write", args: { text: "different" } } }),
    ).toThrow(/request/);
  });
});

describe("dispatch safety boundaries", () => {
  it.each(["nextConfirmation", "confirm", "claim"] as const)(
    "checks deadlines inside %s even if sweep was just before expiry",
    (operation) => {
      register();
      enqueue();
      const card = service.nextConfirmation("phone")!;
      if (operation === "claim") service.confirm("phone", { ...card, allow: true });
      now = 10999;
      advanceClock = true;
      if (operation === "confirm")
        expect(() => service.confirm("phone", { ...card, allow: true })).toThrow(/expired|stale/i);
      else expect(service[operation]("phone")).toBeNull();
      advanceClock = false;
      expect(service.get("alice", "q").state).toBe("expired");
    },
  );

  it("invalidates approval when device execution scope is revoked and later restored", () => {
    register();
    enqueue();
    confirm();
    deviceScope = false;
    service.sweep();
    deviceScope = true;
    expect(service.claim("phone")).toBeNull();
    confirm();
    expect(service.claim("phone")?.requestId).toBe("q");
  });

  it("marks a dispatched write unknown when the authenticated device loses execution scope", () => {
    register();
    enqueue();
    confirm();
    service.claim("phone");
    deviceScope = false;
    service.sweep();
    expect(service.reconcile("phone")).toHaveLength(1);
    deviceScope = true;
    service.connect("phone");
    expect(service.claim("phone")).toBeNull();
  });

  it("rechecks original Agent permission in the claim transaction", () => {
    register();
    enqueue();
    confirm();
    let checks = 0;
    const original = authority.allowsAgent;
    authority.allowsAgent = () => checks++ === 0;
    try {
      expect(service.claim("phone")).toBeNull();
    } finally {
      authority.allowsAgent = original;
    }
  });
  it("enforces scope independently of identity and Agent permission", () => {
    register();
    enqueue();
    scoped = false;
    expect(() => service.devices("alice")).toThrow(/scope/i);
    expect(() => enqueue("other")).toThrow(/scope/i);
    expect(() => service.nextConfirmation("phone")).toThrow(/scope/i);
    expect(() => service.claim("phone")).toThrow(/scope/i);
    scoped = true;
    expect(service.get("alice", "q").state).toBe("pending");
  });

  it("invalidates displayed and accepted confirmations at disconnect", () => {
    register();
    enqueue();
    const old = service.nextConfirmation("phone")!;
    service.disconnect("phone");
    service.connect("phone");
    expect(() => service.confirm("phone", { ...old, allow: true })).toThrow(/stale/i);
    confirm();
    service.disconnect("phone");
    service.connect("phone");
    expect(service.claim("phone")).toBeNull();
    confirm();
    expect(service.claim("phone")?.requestId).toBe("q");
  });

  it("fences replaced sessions even when another service holds the connection", () => {
    register();
    enqueue();
    const old = service.nextConfirmation("phone")!;
    const another = new DeviceToolsService({ database: db, authority, clock: () => now });
    another.connect("phone-new-session");
    expect(service.claim("phone")).toBeNull();
    expect(() => service.confirm("phone", { ...old, allow: true })).toThrow(/stale/i);
    service.disconnect("phone");
    const fresh = another.nextConfirmation("phone-new-session")!;
    expect(fresh.confirmationId).not.toBe(old.confirmationId);
    another.confirm("phone-new-session", { ...fresh, allow: true });
    expect(another.claim("phone-new-session")?.requestId).toBe("q");
  });

  it("allows only owner capability toggles and rejects stale toggle revisions", () => {
    const row = register();
    enqueue();
    const card = service.nextConfirmation("phone")!;
    expect(() =>
      service.setCapabilities("bob", {
        deviceId: "phone",
        revision: row.revision,
        capabilities: [],
      }),
    ).toThrow(/not found/);
    service.setCapabilities("alice", {
      deviceId: "phone",
      revision: row.revision,
      capabilities: ["clipboard.read"],
    });
    expect(service.devices("alice")[0].capabilities).toEqual(["clipboard.read"]);
    expect(service.claim("phone")).toBeNull();
    expect(() => service.confirm("phone", { ...card, allow: true })).toThrow(/stale/i);
    expect(() => enqueue("disabled")).toThrow(/capability/);
    expect(() =>
      service.setCapabilities("alice", {
        deviceId: "phone",
        revision: row.revision,
        capabilities: [],
      }),
    ).toThrow(/revision/i);
  });

  it("does not regain disabled opt-in by reconnecting or registering again", () => {
    const row = register();
    service.setCapabilities("alice", {
      deviceId: "phone",
      revision: row.revision,
      capabilities: [],
    });
    register();
    expect(() => enqueue()).toThrow(/capability/);
  });

  it("commits one final receipt and reconciles an ambiguous receipt without replay", () => {
    register();
    enqueue();
    confirm();
    const claim = service.claim("phone")!;
    service.receipt("phone", {
      resultId: "ambiguous",
      requestId: claim.requestId,
      revision: claim.revision,
      claimId: claim.claimId,
      status: "unknown",
      error: { code: "ambiguous", message: "Response lost" },
    });
    expect(service.reconcile("phone")).toHaveLength(1);
    expect(service.claim("phone")).toBeNull();
    expect(service.receipt("phone", receipt(claim, "final")).state).toBe("succeeded");
    expect(() => service.receipt("phone", receipt(claim, "different-final"))).toThrow(
      /stale|final/i,
    );
    expect(service.claim("phone")).toBeNull();
  });

  it("keeps unknown writes blocking through cancellation, revision and revocation", () => {
    register();
    enqueue();
    confirm();
    const claim = service.claim("phone")!;
    now += 10000;
    service.sweep();
    service.cancel("alice", "q");
    expect(() =>
      service.revise("alice", {
        requestId: "q",
        revision: 1,
        deadline: now + 1000,
        call: claim.call,
      }),
    ).toThrow(/reconcile/i);
    service.revoke("alice", "phone");
    expect(service.get("alice", "q").state).toBe("unknown");
    expect(service.receipt("phone", receipt(claim)).state).toBe("succeeded");
  });
});

it("sweeps and dispatches active work without decoding terminal history", () => {
  register();
  register("bob-phone");
  db.write((sql) =>
    sql.run(`
    WITH RECURSIVE history(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM history WHERE n < 2500)
    INSERT INTO device_tools_requests(owner_id,request_id,device_id,state,deadline,is_write,request,original)
    SELECT CASE WHEN n % 2 = 0 THEN 'alice' ELSE 'bob' END, 'history-' || n,
      CASE WHEN n % 2 = 0 THEN 'phone' ELSE 'bob-phone' END,
      'succeeded', 1, 1, 'terminal history must never be decoded', '{}' FROM history
  `),
  );
  service.sweep();
  enqueue();
  expect(service.get("alice", "q").state).toBe("pending");
  confirm();
  const claim = service.claim("phone")!;
  expect(claim.requestId).toBe("q");
  service.disconnect("phone");
  expect(service.reconcile("phone").map((r) => r.requestId)).toEqual(["q"]);
  service.receipt("phone", receipt(claim));
  service.connect("phone");
  enqueue("read", { call: { tool: "clipboard.read", args: {} }, queueIfOffline: false });
  expect(service.claim("phone")?.requestId).toBe("read");
  register();
  expect(service.get("alice", "read").state).toBe("failed");
  db.close();
  open();
  expect(service.result("alice", "q")).toEqual(receipt(claim));
});

it("returns the durable native output only to the request owner or assigned device", () => {
  register();
  enqueue();
  expect(service.result("alice", "q")).toBeNull();
  confirm();
  const claim = service.claim("phone")!;
  const result = { ...receipt(claim), output: { contacts: [{ id: "native-id" }], cursor: null } };
  service.receipt("phone", result);
  expect(service.get("alice", "q")).toMatchObject({ state: "succeeded", result });
  expect(service.result("alice", "q")).toEqual(result);
  expect(service.result("phone", "q")).toEqual(result);
  expect(() => service.result("bob", "q")).toThrow(/not found/i);
  expect(() => service.result("tablet", "q")).toThrow(/not found/i);
  expect(() => service.result("missing", "q")).toThrow(/authenticated/i);
  scoped = false;
  expect(() => service.result("alice", "q")).toThrow(/scope/i);
  scoped = true;
  allowed = false;
  expect(() => service.result("alice", "q")).toThrow(/Agent permission/i);
  allowed = true;
  db.close();
  open();
  expect(service.result("alice", "q")).toEqual(result);
});

it.each(["revision", "claim"] as const)(
  "rejects a retained duplicate receipt after the current %s changes",
  (change) => {
    register();
    enqueue();
    confirm();
    const claim = service.claim("phone")!;
    const result = receipt(claim);
    service.receipt("phone", result);
    db.write((sql) =>
      sql.run(
        "UPDATE device_tools_requests SET request = json_set(request, '$.revision', ?, '$.claimId', ?) WHERE owner_id = ? AND request_id = ?",
        change === "revision" ? claim.revision + 1 : claim.revision,
        change === "claim" ? "replacement-claim" : claim.claimId,
        "alice",
        "q",
      ),
    );
    expect(service.result("alice", "q")).toBeNull();
    expect(service.get("alice", "q").result).toBeNull();
    expect(() => service.receipt("phone", result)).toThrow(/stale/i);
  },
);

it.each(
  [
    null,
    false,
    42,
    "native-text",
    ["native-id", null],
    { id: "native-id", nested: { ok: true } },
  ].map((output) => ({ output })),
)(
  "round-trips native JSON output $output without treating a falsy output as missing",
  ({ output }) => {
    register();
    enqueue();
    confirm();
    const result = { ...receipt(service.claim("phone")!), output };
    service.receipt("phone", result);
    expect(service.result("alice", "q")).toEqual(result);
    expect(service.get("phone", "q").result).toEqual(result);
  },
);

it.each([
  ["owner_id", "bob"],
  ["device_id", "tablet"],
  ["request_id", "other-request"],
  ["revision", 2],
  ["claim_id", "other-claim"],
] as const)("does not expose a receipt with mismatched stored %s", (column, value) => {
  register();
  enqueue();
  confirm();
  service.receipt("phone", receipt(service.claim("phone")!));
  db.write((sql) => sql.run(`UPDATE device_tools_results SET ${column} = ?`, value));
  expect(service.result("alice", "q")).toBeNull();
  expect(service.get("alice", "q").result).toBeNull();
});

it("rechecks the encoded receipt tuple even when indexed columns match", () => {
  register();
  enqueue();
  confirm();
  service.receipt("phone", receipt(service.claim("phone")!));
  db.write((sql) =>
    sql.run(
      "UPDATE device_tools_results SET receipt = json_set(receipt, '$.requestId', 'other-request')",
    ),
  );
  expect(service.result("alice", "q")).toBeNull();
});

it("returns failure/unknown receipts and never regresses a final result on an old duplicate", () => {
  register();
  enqueue();
  confirm();
  const claim = service.claim("phone")!;
  const ambiguous = {
    resultId: "unknown",
    requestId: claim.requestId,
    revision: claim.revision,
    claimId: claim.claimId,
    status: "unknown" as const,
    error: { code: "ambiguous", message: "Native response lost" },
  };
  service.receipt("phone", ambiguous);
  expect(service.result("alice", "q")).toEqual(ambiguous);
  const failed = { ...ambiguous, resultId: "failed", status: "failed" as const };
  service.receipt("phone", failed);
  expect(service.get("alice", "q").result).toEqual(failed);
  expect(service.receipt("phone", ambiguous).state).toBe("failed");
  expect(service.result("alice", "q")).toEqual(failed);
  expect(service.receipt("phone", failed).state).toBe("failed");
});

it("applies the additive session/capability migration to a real v1 database", () => {
  const path = join(directory, "legacy.db");
  const legacy = openDaemonDatabase({
    path,
    modules: [{ ...deviceToolsSchema, migrations: deviceToolsSchema.migrations.slice(0, 1) }],
    logger: createTestLogger(),
  });
  legacy.write((sql) =>
    sql.run(
      "INSERT INTO device_tools_devices(device_id,owner_id,registration,revision,is_primary,updated_at) VALUES (?,?,?,?,?,?)",
      "phone",
      "alice",
      JSON.stringify({ name: "Old Phone", platform: "ios", capabilities: ["clipboard.read"] }),
      3,
      1,
      1000,
    ),
  );
  legacy.close();
  const upgraded = openDaemonDatabase({
    path,
    modules: [deviceToolsSchema],
    logger: createTestLogger(),
  });
  try {
    const upgradedService = new DeviceToolsService({
      database: upgraded,
      authority,
      clock: () => now,
    });
    upgradedService.recoverOnStartup();
    expect(upgradedService.devices("alice")[0]).toMatchObject({
      revision: 3,
      primary: true,
      online: false,
      capabilities: ["clipboard.read"],
      advertisedCapabilities: ["clipboard.read"],
    });
  } finally {
    upgraded.close();
  }
});
