import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { describe, expect, it, vi } from "vitest";
import {
  ConfirmedRecoveryStore,
  RecoveryStoreSchema,
  RecoveryActionSchema,
  RECOVERY_STORE_BYTES,
  recoveryFileIO,
} from "./confirmed-recovery-store.js";
import { ConfirmedRecoveryController, type RecoveryAction } from "./confirmed-recovery.js";
import type { ManagedAgent } from "./agent-manager.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync), statSync: vi.fn(fs.statSync) };
});

function action(id: string, requestVersion = "request"): RecoveryAction {
  return {
    actionId: id,
    agentId: "agent",
    runtimeGeneration: "generation",
    turnId: "turn",
    pendingToken: "token",
    requestVersion,
    kind: "once",
    modelId: "alt",
    policy: { modelId: "original", source: "config", revision: 0 },
    expiresAt: 600_000,
    status: "offered",
  };
}

describe("private recovery operation transactions", () => {
  it.each(["object", "nested", "array"] as const)(
    "R2b F1 preserves own schema keys in %s private JSON through every transaction",
    (shape) => {
      const home = mkdtempSync(join(tmpdir(), "paseo-r2-store-"));
      let now = 0;
      try {
        const keys = JSON.parse(
          '{"__proto__":{"type":"string"},"constructor":{"type":"number"},"prototype":{"type":"boolean"}}',
        );
        const value = { object: keys, nested: { properties: keys }, array: [keys] }[shape];
        const input = { prompt: "exact schema", options: { outputSchema: value } };
        const binding = { config: { schema: value }, features: [keys] };
        const store = new ConfirmedRecoveryStore(home, { now: () => now });
        store.offer([action("schema")], now);
        expect(store.claim("schema", input, binding)).toBe(true);
        const physical = () => JSON.parse(readFileSync(store.path, "utf8"));
        const assertPrivate = (row: ReturnType<typeof physical>["operations"][number]) => {
          assert.deepStrictEqual(row.originalInput, input);
          assert.deepStrictEqual(row.binding, { ...binding, owner: row.binding.owner });
          expect(row.binding.owner.pid).toBe(process.pid);
          expect(Object.hasOwn(row.binding.features[0], "__proto__")).toBe(true);
          expect(Object.getPrototypeOf(row.binding.features[0])).toBe(Object.prototype);
        };
        assertPrivate(physical().operations[0]);
        const reopened = new ConfirmedRecoveryStore(home, { now: () => now });
        const publicIntent = reopened.get("agent", "schema");
        expect(publicIntent).toMatchObject({ status: "unknown" });
        expect(publicIntent).not.toHaveProperty("originalInput");
        expect(publicIntent).not.toHaveProperty("binding");
        assertPrivate(RecoveryStoreSchema.parse(physical()).operations[0]);
        const receipt = reopened.result({
          ...action("schema"),
          status: "accepted",
          nativeTurnId: "native-schema",
        });
        expect(receipt).not.toHaveProperty("originalInput");
        expect(receipt).not.toHaveProperty("binding");
        assertPrivate(physical().operations[0]);
        reopened.restoration("agent", "schema", "failed", new Error("retained failure"));
        assertPrivate(physical().operations[0]);
        now = 600_000;
        reopened.prune();
        const tombstone = RecoveryStoreSchema.parse(physical()).tombstones![0];
        expect(tombstone).not.toHaveProperty("originalInput");
        assert.deepStrictEqual(tombstone.binding, {
          ...binding,
          owner: physical().tombstones[0].binding.owner,
        });
        expect(
          new ConfirmedRecoveryStore(home, { now: () => now }).get("agent", "schema"),
        ).toMatchObject({
          actionId: "schema",
          status: "unknown",
        });
        reopened.restoration("agent", "schema", "lost");
        assert.deepStrictEqual(physical().tombstones[0].binding, tombstone.binding);
        expect(reopened.getRestoration("agent", "schema")).toEqual({ status: "lost" });
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it("Q1 rejects duplicate incoming action IDs atomically without changing prior bytes", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-store-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      store.offer([action("prior")], 0);
      const before = readFileSync(store.path, "utf8");
      expect(() => store.offer([action("new"), action("new", "other")], 0)).toThrow(
        "Duplicate recovery action ID",
      );
      expect(readFileSync(store.path, "utf8")).toBe(before);
      expect(store.get("agent", "new")).toBeNull();
      store.offer([action("valid", "other")], 0);
      expect(store.get("agent", "valid")).toMatchObject({ status: "offered" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("Q1 rejects existing action ID insertion before TTL pruning without resetting receipts", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-store-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      store.offer(
        [
          action("offered", "offered"),
          action("intent", "claimed"),
          action("expired", "claimed"),
          action("waiting", "waiting"),
          action("unknown", "unknown"),
        ],
        0,
      );
      store.claim("intent", { prompt: "retained private input" });
      store.claim("waiting", { prompt: "waiting input" });
      store.result({
        ...action("waiting", "waiting"),
        kind: "wait",
        modelId: null,
        status: "waiting",
      });
      store.claim("unknown", { prompt: "ambiguous input" });
      store.result({ ...action("unknown", "unknown"), status: "unknown", error: "lost reply" });
      const before = readFileSync(store.path, "utf8");
      const reopened = new ConfirmedRecoveryStore(home);
      for (const id of ["offered", "intent", "expired", "waiting", "unknown"]) {
        const receipt = reopened.get("agent", id);
        expect(() => reopened.offer([action("new"), action(id, "replacement")], 600_000)).toThrow(
          "Duplicate recovery action ID",
        );
        expect(readFileSync(store.path, "utf8")).toBe(before);
        expect(reopened.get("agent", id)).toEqual(receipt);
        expect(reopened.get("agent", "new")).toBeNull();
      }
      reopened.offer([action("valid")], 600_000);
      const rows = RecoveryStoreSchema.parse(
        JSON.parse(readFileSync(store.path, "utf8")),
      ).operations;
      expect(rows).toEqual([action("valid")]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rejects success without observed native acceptance and model switches without a selected model", () => {
    expect(RecoveryActionSchema.safeParse({ ...action("a"), status: "accepted" }).success).toBe(
      false,
    );
    expect(RecoveryActionSchema.safeParse({ ...action("a"), modelId: null }).success).toBe(false);
    expect(
      RecoveryActionSchema.safeParse({ ...action("a"), kind: "wait", modelId: "alt" }).success,
    ).toBe(false);
  });
  it("atomically consumes every sibling confirmation ID with one durable intent", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-store-"));
    try {
      const first = new ConfirmedRecoveryStore(home);
      const second = new ConfirmedRecoveryStore(home);
      first.offer([action("a"), action("b"), action("c", "other")], 0);
      expect(first.claim("a", { prompt: "retained private input" })).toBe(true);
      expect(second.claim("b", { prompt: "must not execute" })).toBe(false);
      expect(second.get("agent", "b")).toMatchObject({ status: "expired" });
      expect(second.get("agent", "a")).toMatchObject({ status: "unknown" });
      expect(second.get("agent", "a")).not.toHaveProperty("originalInput");
      const persisted = RecoveryStoreSchema.parse(JSON.parse(readFileSync(first.path, "utf8")));
      expect(persisted.operations[0]).toMatchObject({
        status: "intent",
        originalInput: { prompt: "retained private input" },
      });
      expect(statSync(first.path).mode & 0o777).toBe(0o600);
      expect(second.claim("c", { prompt: "other owned request" })).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("fails closed under abandoned transaction lock and leaves the original receipt readable", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-store-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      store.offer([action("a")], 0);
      store.claim("a", { prompt: "private" });
      writeFileSync(`${store.path}.lock`, "", { flag: "wx", mode: 0o600 });
      expect(() => store.claim("a", {})).toThrow();
      expect(new ConfirmedRecoveryStore(home).get("agent", "a")).toMatchObject({
        status: "unknown",
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rejects forged and malformed receipts without replacing prior data", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-store-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      store.offer([action("a")], 0);
      const before = readFileSync(store.path, "utf8");
      expect(() =>
        store.result({ ...action("a"), status: "accepted", nativeTurnId: "invented" }),
      ).toThrow();
      expect(readFileSync(store.path, "utf8")).toBe(before);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

function reclamationFixture() {
  const home = mkdtempSync(join(tmpdir(), "paseo-qf1-"));
  let now = 1000;
  const agent = {
    id: "live",
    provider: "codex",
    config: { model: "original" },
    session: {},
    activeForegroundTurnId: "live-turn",
  } as unknown as ManagedAgent;
  const controller = new ConfirmedRecoveryController(
    { now: () => now },
    (id) => (id === agent.id ? agent : undefined),
    async () => [],
    home,
  );
  controller.capture(agent, "live-token", { prompt: "ordinary input" });
  controller.bind(agent, "live-turn");
  const store = new ConfirmedRecoveryStore(home, { now: () => now });
  const observe = (history = false, owner = agent, provider: "codex" | "claude" = "codex") =>
    controller.observe(
      owner,
      {
        type: "timeline",
        provider,
        turnId: "live-turn",
        item: { type: "assistant_message", text: "ordinary progress" },
      },
      history,
    );
  const scans = () =>
    vi
      .mocked(readFileSync)
      .mock.calls.filter(([file]) => file === store.path || typeof file === "number").length;
  return {
    home,
    store,
    controller,
    agent,
    observe,
    scans,
    clock: (value: number) => {
      now = value;
    },
    physical: () => JSON.parse(readFileSync(store.path, "utf8")),
    close: () => {
      vi.restoreAllMocks();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("QF1 deadline and physical identity reclamation", () => {
  it.each(["ordinary", "history", "foreign-owner", "foreign-provider"] as const)(
    "does not rescan unchanged private payloads for repeated %s events before expiry",
    (kind) => {
      const f = reclamationFixture();
      try {
        f.store.offer([action("inactive")], 1000);
        f.store.claim("inactive", { prompt: "x".repeat(200_000) });
        const before = readFileSync(f.store.path);
        f.observe();
        const scans = f.scans();
        const validation = vi.spyOn(RecoveryStoreSchema, "parse");
        for (let i = 0; i < 12; i++) {
          f.clock(1000 + i);
          f.observe(
            kind === "history",
            kind === "foreign-owner" ? { ...f.agent } : f.agent,
            kind === "foreign-provider" ? "claude" : "codex",
          );
        }
        expect(f.scans() - scans).toBe(0);
        expect(validation).not.toHaveBeenCalled();
        expect(readFileSync(f.store.path)).toEqual(before);
      } finally {
        f.close();
      }
    },
  );

  it("reclaims every owner at the exact deadline, retains unknown identity, and tolerates backward time", () => {
    const f = reclamationFixture();
    try {
      f.store.offer(
        [
          action("inactive"),
          { ...action("unresolved", "unresolved"), agentId: "other" },
          { ...action("later", "later"), expiresAt: 600_100 },
        ],
        1000,
      );
      f.store.claim("unresolved", { prompt: "private unresolved" }, { config: {}, features: [] });
      f.observe();
      const scans = f.scans();
      for (const now of [599_999, 500, 599_999]) {
        f.clock(now);
        f.observe(true);
      }
      expect(f.scans() - scans).toBe(0);
      f.clock(600_000);
      f.observe(true);
      expect(f.physical().operations.map((row: RecoveryAction) => row.actionId)).toEqual(["later"]);
      expect(f.physical().tombstones).toMatchObject([
        { actionId: "unresolved", agentId: "other", status: "unknown", restoration: "pending" },
      ]);
      expect(f.physical().tombstones[0]).not.toHaveProperty("originalInput");
      f.clock(600_101);
      f.observe(false, { ...f.agent });
      expect(f.physical().operations).toEqual([]);
      f.clock(10_000_000);
      f.observe();
      const reopened = new ConfirmedRecoveryStore(f.home, { now: () => 10_000_000 });
      expect(reopened.get("other", "unresolved")).toMatchObject({ status: "unknown" });
      expect(reopened.claim("unresolved", { prompt: "no replay" })).toBe(false);
      expect(() =>
        reopened.offer([{ ...action("unresolved"), agentId: "other" }], 10_000_000),
      ).toThrow("Duplicate recovery action ID");
      f.observe();
      const stable = f.scans();
      f.observe();
      expect(f.scans() - stable).toBe(0);
    } finally {
      f.close();
    }
  });

  it.each(["own", "second-store"] as const)("invalidates deadlines after %s writes", (writer) => {
    const f = reclamationFixture();
    try {
      f.store.offer([action("future")], 1000);
      f.observe();
      const target = writer === "own" ? f.store : new ConfirmedRecoveryStore(f.home);
      target.offer([{ ...action("due", "due"), expiresAt: 1000 }], 0);
      const scans = f.scans();
      f.observe();
      expect(f.scans() - scans).toBeGreaterThan(0);
      expect(f.physical().operations.map((row: RecoveryAction) => row.actionId)).toEqual([
        "future",
      ]);
      f.observe();
      const stable = f.scans();
      f.observe();
      expect(f.scans() - stable).toBe(0);
    } finally {
      f.close();
    }
  });

  it.each(["atomic", "in-place"] as const)(
    "detects same-size %s changes even with restored mtime",
    (mutation) => {
      const f = reclamationFixture();
      try {
        f.store.offer([{ ...action("mutate"), expiresAt: 900_000 }], 1000);
        f.observe();
        const before = statSync(f.store.path);
        const raw = f.physical();
        raw.operations[0].expiresAt = 100_000;
        const bytes = JSON.stringify(raw);
        expect(Buffer.byteLength(bytes)).toBe(before.size);
        const target = mutation === "atomic" ? `${f.store.path}.replacement` : f.store.path;
        writeFileSync(target, bytes, { mode: 0o600 });
        utimesSync(target, before.atime, before.mtime);
        if (mutation === "atomic") renameSync(target, f.store.path);
        f.clock(100_000);
        f.observe();
        expect(f.physical().operations).toEqual([]);
        f.observe();
        const stable = f.scans();
        f.observe();
        expect(f.scans() - stable).toBe(0);
      } finally {
        f.close();
      }
    },
  );

  it("invalidates absent, created, deleted and recreated physical resources", () => {
    const f = reclamationFixture();
    try {
      f.observe();
      mkdirSync(join(f.home, "runtime"), { recursive: true });
      writeFileSync(f.store.path, JSON.stringify({ operations: [action("created")] }));
      f.observe();
      expect(f.scans()).toBeGreaterThan(0);
      rmSync(f.store.path);
      f.observe();
      writeFileSync(
        f.store.path,
        JSON.stringify({ operations: [{ ...action("recreated"), expiresAt: 1000 }] }),
      );
      f.observe();
      expect(f.physical().operations).toEqual([]);
      f.observe();
      const stable = f.scans();
      f.observe();
      expect(f.scans() - stable).toBe(0);
    } finally {
      f.close();
    }
  });

  it.each(["malformed", "oversized", "private-invalid"] as const)(
    "never caches %s bytes as validated success and observes later repair",
    (failure) => {
      const f = reclamationFixture();
      try {
        f.store.offer([action("valid")], 1000);
        f.observe();
        const good = readFileSync(f.store.path);
        let invalid = "{";
        if (failure === "oversized") invalid = " ".repeat(RECOVERY_STORE_BYTES + 1);
        if (failure === "private-invalid")
          invalid = JSON.stringify({
            operations: [{ ...action("bad"), originalInput: "x".repeat(262_145) }],
          });
        writeFileSync(f.store.path, invalid);
        for (let i = 0; i < 2; i++) {
          expect(() => f.observe()).not.toThrow();
          expect(() => f.store.prune()).toThrow();
          expect(() => f.store.get("agent", "valid")).toThrow();
          expect(() => f.store.claim("valid", {})).toThrow();
        }
        expect(readFileSync(f.store.path, "utf8")).toBe(invalid);
        writeFileSync(f.store.path, good);
        expect(f.store.get("agent", "valid")).toMatchObject({ status: "offered" });
        f.observe();
        const stable = f.scans();
        f.observe();
        expect(f.scans() - stable).toBe(0);
      } finally {
        f.close();
      }
    },
  );

  it.each(["live", "ambiguous"] as const)(
    "avoids repeated due scans beneath a %s lock and retries immediately after removal",
    (kind) => {
      const f = reclamationFixture();
      try {
        f.store.offer([action("accepted")], 1000);
        f.store.claim("accepted", { prompt: "original" }, { config: {}, features: [] });
        f.store.result({ ...action("accepted"), status: "accepted", nativeTurnId: "native" });
        f.store.restoration("agent", "accepted", "restored");
        f.observe();
        writeFileSync(
          `${f.store.path}.lock`,
          kind === "ambiguous"
            ? ""
            : JSON.stringify({
                owner: { host: "local", pid: process.pid, session: "live" },
                resource: f.store.path,
                operationId: "accepted",
                nonce: "live",
              }),
        );
        f.clock(600_000);
        f.observe();
        const scans = f.scans();
        const validation = vi.spyOn(RecoveryStoreSchema, "parse");
        for (let i = 0; i < 12; i++) f.observe(i % 2 === 0);
        expect(f.scans() - scans).toBe(0);
        expect(validation).not.toHaveBeenCalled();
        expect(f.store.get("agent", "accepted")).toMatchObject({ status: "unknown" });
        expect(f.store.getRestoration("agent", "accepted")).toEqual({ status: "pending" });
        const before = readFileSync(f.store.path);
        expect(() => f.store.claim("accepted", {})).toThrow();
        expect(readFileSync(f.store.path)).toEqual(before);
        rmSync(`${f.store.path}.lock`);
        f.observe();
        expect(f.physical().operations).toEqual([]);
        expect(f.store.get("agent", "accepted")).toBeNull();
      } finally {
        f.close();
      }
    },
  );

  it("does not retain a false deadline after physical read or stat failure", () => {
    const f = reclamationFixture();
    try {
      f.store.offer([action("future")], 1000);
      f.observe();
      const good = readFileSync(f.store.path);
      for (const port of [readFileSync, statSync]) {
        writeFileSync(f.store.path, good);
        const fault = vi.mocked(port);
        fault.mockImplementationOnce(() => {
          throw Object.assign(new Error("physical failure"), { code: "EACCES" });
        });
        expect(() => f.observe()).not.toThrow();
        const scans = f.scans();
        f.observe();
        expect(f.scans() - scans).toBeGreaterThan(0);
        const stable = f.scans();
        f.observe();
        expect(f.scans() - stable).toBe(0);
      }
    } finally {
      f.close();
    }
  });

  it("keeps authoritative reads and all transactions fresh after a no-due observation", () => {
    const f = reclamationFixture();
    try {
      f.store.offer([action("fresh")], 1000);
      f.observe();
      const scans = f.scans();
      expect(f.store.get("agent", "fresh")).toMatchObject({ status: "offered" });
      expect(f.scans() - scans).toBeGreaterThan(0);
      expect(f.store.claim("fresh", { prompt: "exact" }, { config: {}, features: [] })).toBe(true);
      f.store.result({ ...action("fresh"), status: "accepted", nativeTurnId: "native" });
      f.store.restoration("agent", "fresh", "lost");
      f.observe();
      const before = f.physical();
      before.operations[0].status = "unknown";
      writeFileSync(f.store.path, JSON.stringify(before));
      expect(f.store.get("agent", "fresh")).toMatchObject({ status: "unknown" });
      expect(f.store.getRestoration("agent", "fresh")).toEqual({ status: "lost" });
      expect(f.store.pendingRestorations("agent")).toHaveLength(1);
      expect(f.store.hasUnresolved("agent", "turn")).toBe(true);
      expect(f.store.claim("fresh", {})).toBe(false);
      expect(() => f.store.result({ ...action("fresh"), status: "unknown" })).toThrow(
        "Recovery receipt does not own an intent",
      );
    } finally {
      f.close();
    }
  });

  it("rejects a replacement raced into validation without blessing the new file", () => {
    const f = reclamationFixture();
    try {
      f.store.offer([action("raced")], 1000);
      const original = readFileSync(f.store.path);
      const replacement = `${f.store.path}.replacement`;
      writeFileSync(replacement, "{");
      const parse = RecoveryStoreSchema.parse.bind(RecoveryStoreSchema);
      vi.spyOn(RecoveryStoreSchema, "parse").mockImplementationOnce((...args) => {
        const result = parse(...args);
        renameSync(replacement, f.store.path);
        return result;
      });
      expect(() => f.store.get("agent", "raced")).toThrow();
      expect(() => f.store.prune()).toThrow();
      writeFileSync(f.store.path, original);
      f.observe();
      const scans = f.scans();
      f.observe();
      expect(f.scans() - scans).toBe(0);
    } finally {
      f.close();
    }
  });

  it("preserves standalone logical-clock expiry without a wall-clock default", () => {
    const f = reclamationFixture();
    try {
      const store = new ConfirmedRecoveryStore(f.home);
      store.offer([action("logical")], 0);
      store.prune();
      const scans = f.scans();
      store.prune();
      expect(f.scans() - scans).toBe(0);
      expect(store.get("agent", "logical")).toMatchObject({ status: "offered" });
      store.offer([{ ...action("new", "new"), expiresAt: 1_200_000 }], 600_000);
      store.prune();
      expect(store.get("agent", "logical")).toBeNull();
      expect(store.get("agent", "new")).toMatchObject({ status: "offered" });
    } finally {
      f.close();
    }
  });

  it("retains late IO ambiguity and avoids repeated due scans until the marker is removed", () => {
    const f = reclamationFixture();
    let armed = false;
    try {
      const store = new ConfirmedRecoveryStore(f.home, {
        now: () => 600_000,
        io: {
          ...recoveryFileIO,
          directorySync: (path) => {
            if (armed) throw new Error("late durability fault");
            recoveryFileIO.directorySync(path);
          },
        },
      });
      store.offer([action("late")], 0);
      armed = true;
      expect(() => store.prune()).toThrow("late durability fault");
      f.clock(600_000);
      f.observe();
      const scans = f.scans();
      f.observe();
      expect(f.scans() - scans).toBe(0);
      expect(f.physical().operations).toEqual([]);
      expect(() => store.offer([action("no replay")], 600_000)).toThrow();
      rmSync(`${store.path}.lock`);
      f.observe();
      expect(f.physical().operations).toEqual([]);
    } finally {
      f.close();
    }
  });
});
