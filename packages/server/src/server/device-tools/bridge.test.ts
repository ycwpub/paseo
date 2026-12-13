import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { deviceToolsSchema } from "./schema.js";
import { DeviceToolsService, type DeviceToolsAuthority } from "./service.js";
import { DeviceToolsDispatchBridge } from "./bridge.js";
import { DeviceToolResultOutbox, deviceToolResultOutboxSchema } from "./result-outbox.js";

let directory: string;
let db: DaemonDatabase;
let deviceDb: DaemonDatabase;
let service: DeviceToolsService;
let bridge: DeviceToolsDispatchBridge;
let outbox: DeviceToolResultOutbox;
const authority: DeviceToolsAuthority = {
  resolve: (principal) => {
    if (principal === "alice") return { ownerId: "alice" };
    if (principal === "phone") return { ownerId: "alice", deviceId: "phone" };
    if (principal === "tablet") return { ownerId: "alice", deviceId: "tablet" };
    if (principal === "bob-phone") return { ownerId: "bob", deviceId: "bob-phone" };
    return null;
  },
  allowsScope: () => true,
  allowsAgent: ({ ownerId, agentId, permissionId, tool }) =>
    ownerId === "alice" &&
    agentId === "agent" &&
    permissionId === "permission" &&
    tool === "clipboard.write",
};
function openDevice() {
  deviceDb = openDaemonDatabase({
    path: join(directory, "device.db"),
    modules: [deviceToolResultOutboxSchema],
    logger: createTestLogger(),
  });
  outbox = new DeviceToolResultOutbox({ database: deviceDb, authority });
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-device-bridge-"));
  db = openDaemonDatabase({
    path: join(directory, "server.db"),
    modules: [deviceToolsSchema],
    logger: createTestLogger(),
  });
  service = new DeviceToolsService({ database: db, authority, clock: () => 1000 });
  service.recoverOnStartup();
  bridge = new DeviceToolsDispatchBridge(service);
  openDevice();
});
afterEach(() => {
  db?.close();
  deviceDb?.close();
  rmSync(directory, { recursive: true, force: true });
});
function claimed() {
  bridge.dispatch("phone", {
    action: "register",
    registration: { name: "Phone", platform: "ios", capabilities: ["clipboard.write"] },
  });
  bridge.dispatch("alice", {
    action: "enqueue",
    request: {
      requestId: "q",
      agentId: "agent",
      permissionId: "permission",
      deadline: 10000,
      call: { tool: "clipboard.write", args: { text: "hello" } },
    },
  });
  const confirmation = service.nextConfirmation("phone")!;
  bridge.dispatch("phone", { action: "confirm", confirmation: { ...confirmation, allow: true } });
  return service.claim("phone")!;
}

it("exposes an allowlisted dispatch API without caller-selected identity or native execution", () => {
  expect(() =>
    bridge.dispatch("phone", {
      action: "register",
      ownerId: "bob",
      registration: { name: "P", platform: "ios" },
    }),
  ).toThrow();
  expect(() => bridge.dispatch("phone", { action: "sweep" })).toThrow();
  expect(() => bridge.dispatch("phone", { action: "recoverOnStartup" })).toThrow();
  expect(() => bridge.dispatch("missing", { action: "devices" })).toThrow(/authenticated/);
  expect(() => bridge.dispatch("phone", { action: "devices" })).toThrow(/account/);
  const claim = claimed();
  expect(claim.confirmed).toBe(true);
  expect(bridge.dispatch("phone", { action: "claim" })).toEqual({ action: "claim", data: null });
});

it("retains results across physical device reopen and lost server ACK, without a second claim", () => {
  const claim = claimed();
  const receipt = {
    resultId: "result",
    requestId: claim.requestId,
    revision: claim.revision,
    claimId: claim.claimId,
    status: "succeeded",
    output: { written: true },
  };
  expect(outbox.stage("phone", receipt)).toEqual(receipt);
  deviceDb.close();
  openDevice();
  expect(outbox.pending("phone")).toEqual([receipt]);
  const response = bridge.dispatch("phone", { action: "receipt", receipt });
  expect(response.action).toBe("receipt");
  if (response.action !== "receipt") throw new Error("Wrong response");
  expect(response.data.request.state).toBe("succeeded");
  expect(outbox.pending("phone")).toHaveLength(1);
  db.close();
  db = openDaemonDatabase({
    path: join(directory, "server.db"),
    modules: [deviceToolsSchema],
    logger: createTestLogger(),
  });
  service = new DeviceToolsService({ database: db, authority, clock: () => 1000 });
  service.recoverOnStartup();
  bridge = new DeviceToolsDispatchBridge(service);
  expect(bridge.dispatch("phone", { action: "receipt", receipt })).toEqual(response);
  expect(outbox.acknowledge("phone", response.data.ack)).toBe(true);
  expect(outbox.acknowledge("phone", response.data.ack)).toBe(false);
  expect(outbox.pending("phone")).toEqual([]);
  expect(outbox.stage("phone", receipt)).toEqual(receipt);
  deviceDb.close();
  openDevice();
  expect(outbox.pending("phone")).toEqual([]);
  service.connect("phone");
  expect(service.claim("phone")).toBeNull();
});

it("rejects cross-owner results and mismatched ACK tuples without dropping durable data", () => {
  const claim = claimed();
  const receipt = {
    resultId: "r",
    requestId: claim.requestId,
    revision: claim.revision,
    claimId: claim.claimId,
    status: "succeeded",
    output: null,
  };
  outbox.stage("phone", receipt);
  expect(() => outbox.stage("alice", receipt)).toThrow(/device/);
  expect(() => outbox.stage("missing", receipt)).toThrow(/authenticated/);
  expect(outbox.pending("bob-phone")).toEqual([]);
  expect(() => outbox.stage("phone", { ...receipt, output: "changed" })).toThrow(/conflict/i);
  expect(() => bridge.dispatch("bob-phone", { action: "receipt", receipt })).toThrow(/not found/);
  const response = bridge.dispatch("phone", { action: "receipt", receipt });
  if (response.action !== "receipt") throw new Error("Wrong response");
  expect(() => outbox.acknowledge("bob-phone", response.data.ack)).toThrow(/identity/i);
  expect(() => outbox.acknowledge("phone", { ...response.data.ack, revision: 2 })).toThrow(/ACK/i);
  expect(() => outbox.acknowledge("phone", { ...response.data.ack, claimId: "stale" })).toThrow(
    /ACK/i,
  );
  expect(outbox.pending("phone")).toEqual([receipt]);
});

it("preserves an unknown-result spool independently of final-result reconciliation", () => {
  const claim = claimed();
  const unknown = {
    resultId: "unknown",
    requestId: claim.requestId,
    revision: claim.revision,
    claimId: claim.claimId,
    status: "unknown",
    error: { code: "ambiguous", message: "Native response lost" },
  };
  outbox.stage("phone", unknown);
  const response = bridge.dispatch("phone", { action: "receipt", receipt: unknown });
  if (response.action !== "receipt") throw new Error("Wrong response");
  outbox.acknowledge("phone", response.data.ack);
  expect(service.reconcile("phone")).toHaveLength(1);
  expect(service.claim("phone")).toBeNull();
  const final = {
    resultId: "final",
    requestId: claim.requestId,
    revision: claim.revision,
    claimId: claim.claimId,
    status: "succeeded",
    output: "proven",
  };
  outbox.stage("phone", final);
  bridge.dispatch("phone", { action: "receipt", receipt: final });
  // A delayed duplicate unknown ACK must not consume the newer final envelope.
  expect(outbox.acknowledge("phone", response.data.ack)).toBe(false);
  expect(outbox.pending("phone")).toEqual([final]);
  expect(service.reconcile("phone")).toEqual([]);
});

it("adds the authorized current result to get without accepting result or owner selectors", () => {
  const claim = claimed();
  const receipt = {
    resultId: "r",
    requestId: claim.requestId,
    revision: claim.revision,
    claimId: claim.claimId,
    status: "succeeded",
    output: { id: "native-contact", fields: ["name", null] },
  };
  bridge.dispatch("phone", { action: "receipt", receipt });
  expect(bridge.dispatch("alice", { action: "get", requestId: "q" })).toEqual({
    action: "get",
    data: { ...service.get("alice", "q"), result: receipt },
  });
  expect(bridge.dispatch("phone", { action: "get", requestId: "q" })).toMatchObject({
    data: { result: receipt },
  });
  expect(() => bridge.dispatch("bob-phone", { action: "get", requestId: "q" })).toThrow(
    /not found/i,
  );
  expect(() => bridge.dispatch("tablet", { action: "get", requestId: "q" })).toThrow(/not found/i);
  for (const selector of [
    { ownerId: "alice" },
    { resultId: "r" },
    { revision: 1 },
    { claimId: claim.claimId },
  ]) {
    expect(() =>
      bridge.dispatch("alice", { action: "get", requestId: "q", ...selector }),
    ).toThrow();
  }
  const denied = new DeviceToolsDispatchBridge(
    new DeviceToolsService({
      database: db,
      authority: { ...authority, allowsAgent: () => false },
      clock: () => 1000,
    }),
  );
  expect(() => denied.dispatch("alice", { action: "get", requestId: "q" })).toThrow(
    /Agent permission/i,
  );
  const unscoped = new DeviceToolsDispatchBridge(
    new DeviceToolsService({
      database: db,
      authority: { ...authority, allowsScope: () => false },
      clock: () => 1000,
    }),
  );
  expect(() => unscoped.dispatch("alice", { action: "get", requestId: "q" })).toThrow(/scope/i);
});

it("requires result scope for every spool operation, not just server receipt ingestion", () => {
  const restricted = new DeviceToolResultOutbox({
    database: deviceDb,
    authority: { ...authority, allowsScope: () => false },
  });
  const result = {
    resultId: "r",
    requestId: "q",
    revision: 1,
    claimId: "c",
    status: "succeeded",
    output: null,
  };
  expect(() => restricted.stage("phone", result)).toThrow(/scope/i);
  expect(() => restricted.pending("phone")).toThrow(/scope/i);
  expect(() =>
    restricted.acknowledge("phone", { ...result, ownerId: "alice", deviceId: "phone" }),
  ).toThrow(/scope/i);
  expect(outbox.pending("phone")).toEqual([]);
});
