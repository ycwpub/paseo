import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { SQLiteDatabase } from "expo-sqlite";
import { SQLitePersonaJournal } from "./sqlite-journal.js";
import { claimKey, PersonaExecutor } from "./executor.js";
import type { DeviceToolClaim, DeviceToolReceipt } from "../../../protocol/src/device-tools.js";

const claim: DeviceToolClaim = {
  ownerId: "owner",
  deviceId: "device",
  registrationRevision: 1,
  requestId: "request",
  revision: 1,
  claimId: "claim",
  agentId: "agent",
  permissionId: "permission",
  deadline: 1000,
  confirmed: true,
  call: { tool: "clipboard.write", args: { text: "once" } },
};
const open: DatabaseSync[] = [];
const directories: string[] = [];
/** Exercise the actual journal SQL against physical SQLite, not a simulated Expo database. */
function connection(location: string) {
  const db = new DatabaseSync(location);
  open.push(db);
  return {
    execAsync: async (sql: string) => {
      db.exec(sql);
    },
    runAsync: async (sql: string, ...args: (string | number)[]) => {
      const result = db.prepare(sql).run(...args);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    },
    getFirstAsync: async (sql: string, ...args: (string | number)[]) =>
      db.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args),
  } as unknown as SQLiteDatabase;
}
function file() {
  const root = path.join(process.cwd(), "native/persona/.build");
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(path.join(root, "sqlite-"));
  directories.push(directory);
  return path.join(directory, "journal.db");
}
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});
describe("physical native receipt journal", () => {
  it("keeps the reservation across reopening and recovers as unknown without native replay", async () => {
    const location = file();
    const first = new SQLitePersonaJournal(connection(location), "owner", "device");
    await first.initialize();
    expect(
      await first.reserve(claimKey(claim), {
        claim,
        resultId: "result",
        receipt: null,
        acknowledged: false,
      }),
    ).toBeNull();
    open.pop()!.close();
    const second = new SQLitePersonaJournal(connection(location), "owner", "device");
    await second.initialize();
    let nativeCalls = 0;
    const receipts: DeviceToolReceipt[] = [];
    const executor = new PersonaExecutor({
      identity: { ownerId: "owner", deviceId: "device", revision: 1 },
      journal: second,
      now: () => 100,
      resultId: () => "other-result",
      foreground: () => true,
      adapter: {
        capabilities: async () => ["clipboard.write"],
        execute: async () => {
          nativeCalls++;
          return { status: "succeeded", output: {} };
        },
      },
      transport: {
        dispatch: async (message) => {
          if (message.action !== "receipt") throw new Error("unexpected");
          receipts.push(message.receipt);
          return {
            action: "receipt",
            data: {
              ack: {
                ownerId: "owner",
                deviceId: "device",
                requestId: claim.requestId,
                revision: claim.revision,
                claimId: claim.claimId,
                resultId: "result",
              },
            },
          };
        },
      },
    });
    await executor.recover();
    await executor.execute(claim);
    expect(nativeCalls).toBe(0);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].status).toBe("unknown");
    expect(await second.pending()).toEqual([]);
  });
  it("enforces immutable receipts and owner-scoped ACK tombstones across connections", async () => {
    const location = file();
    const journal = new SQLitePersonaJournal(connection(location), "owner", "device");
    await journal.initialize();
    const entry = { claim, resultId: "result", receipt: null, acknowledged: false };
    await journal.reserve(claimKey(claim), entry);
    const next = new SQLitePersonaJournal(connection(location), "owner", "device");
    await next.initialize();
    expect((await next.reserve(claimKey(claim), entry))?.resultId).toBe("result");
    const receipt: DeviceToolReceipt = {
      requestId: "request",
      revision: 1,
      claimId: "claim",
      resultId: "result",
      status: "succeeded",
      output: { characters: 4 },
    };
    await journal.finish(claimKey(claim), receipt);
    await expect(
      next.finish(claimKey(claim), { ...receipt, output: { characters: 5 } }),
    ).rejects.toThrow("Conflicting");
    await next.acknowledge(claimKey(claim));
    expect((await journal.reserve(claimKey(claim), entry))?.acknowledged).toBe(true);
    const foreign = new SQLitePersonaJournal(connection(location), "other", "device");
    await foreign.initialize();
    expect(await foreign.pending()).toEqual([]);
    await expect(foreign.reserve(claimKey(claim), entry)).rejects.toThrow("identity");
  });
});
