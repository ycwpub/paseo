import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import {
  ConfirmedRecoveryStore,
  recoveryFileIO,
  RECOVERY_STORE_BYTES,
  type RecoveryLock,
} from "./confirmed-recovery-store.js";
import { recoveryError } from "./confirmed-recovery-bounds.js";
import type { RecoveryAction } from "./confirmed-recovery.js";

function action(id: string): RecoveryAction {
  return {
    actionId: id,
    agentId: "agent",
    runtimeGeneration: "generation",
    turnId: "turn",
    pendingToken: "token",
    requestVersion: id,
    kind: "once",
    modelId: "alt",
    policy: { modelId: "original", source: "config", revision: 0 },
    expiresAt: 600_000,
    status: "offered",
  };
}

describe("bounded durable recovery", () => {
  describe.each([
    "subclass",
    "changed-prototype",
    "null-prototype",
    "inherited-function",
    "inherited-accessor",
    "subclass-toJSON",
  ])("R2b array repair rejects %s", (kind) => {
    it.each([
      [false, 32],
      [true, 32],
      [false, 262145],
      [true, 262145],
    ])("without callbacks or durable intent (nested=%s, bytes=%s)", (nested, bytes) => {
      const home = mkdtempSync(join(tmpdir(), "paseo-r2b-array-repair-"));
      let invoked = 0;
      const toJSON = () => {
        invoked++;
        return [];
      };
      try {
        const store = new ConfirmedRecoveryStore(home, { now: () => 0 });
        store.offer([action("array")], 0);
        const values = [""];
        const input = nested ? { values: [values] } : values;
        values[0] = "x".repeat(bytes - Buffer.byteLength(JSON.stringify(input)));
        expect(Buffer.byteLength(JSON.stringify(input))).toBe(bytes);
        if (kind === "subclass" || kind === "subclass-toJSON") {
          class RecoveryArray extends Array<string> {}
          if (kind === "subclass-toJSON")
            Object.defineProperty(RecoveryArray.prototype, "toJSON", { value: toJSON });
          Object.setPrototypeOf(values, RecoveryArray.prototype);
        } else if (kind === "null-prototype") {
          Object.setPrototypeOf(values, null);
        } else {
          const prototype = Object.create(Array.prototype);
          if (kind === "inherited-function")
            Object.defineProperty(prototype, "toJSON", { value: toJSON });
          if (kind === "inherited-accessor")
            Object.defineProperty(prototype, "toJSON", {
              get: () => {
                invoked++;
                return toJSON;
              },
            });
          Object.setPrototypeOf(values, prototype);
        }
        const before = readFileSync(store.path);
        const entries = readdirSync(join(home, "runtime")).sort();
        expect.soft(store.claim.bind(store, "array", input)).toThrow("Unsupported recovery input");
        expect.soft(invoked).toBe(0);
        expect.soft(readFileSync(store.path)).toEqual(before);
        expect.soft(readdirSync(join(home, "runtime")).sort()).toEqual(entries);
        expect.soft(existsSync(`${store.path}.lock`)).toBe(false);
        const row = JSON.parse(readFileSync(store.path, "utf8")).operations[0];
        expect.soft(row.status).toBe("offered");
        expect.soft(row).not.toHaveProperty("originalInput");
        expect.soft(row).not.toHaveProperty("binding");
        expect(
          new ConfirmedRecoveryStore(home, { now: () => 0 }).get("agent", "array")?.status,
        ).toBe("offered");
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  });

  it("requires exact lock binding and a gone real child, never age, live or reused process identity", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-crash-"));
    const store = new ConfirmedRecoveryStore(home, { now: () => 0 });
    store.offer([action("crashed")], 0);
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        `import { ConfirmedRecoveryStore, recoveryFileIO } from ${JSON.stringify(
          new URL("./confirmed-recovery-store.ts", import.meta.url).href,
        )};
      const store = new ConfirmedRecoveryStore(${JSON.stringify(home)}, {
        now: () => 0, io: { ...recoveryFileIO, directorySync: () => {
          process.send(store.readLock());
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
        } },
      });
      store.claim("crashed", { prompt: "original crash input" });`,
      ],
      { stdio: ["ignore", "pipe", "pipe", "ipc"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    try {
      const lock = await Promise.race([
        once(child, "message").then(([value]) => value as RecoveryLock),
        once(child, "exit").then(() => {
          throw new Error(`Child exited: ${stderr}`);
        }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("Child readiness timeout")), 10_000);
          timer.unref();
        }),
      ]);
      expect(lock.owner.pid).toBe(child.pid);
      expect(lock.operationId).toBe("crashed");
      expect(store.reconcileLock(lock)).toBe(false);
      expect(store.reconcileLock({ ...lock, operationId: "other" })).toBe(false);
      expect(store.reconcileLock({ ...lock, owner: { ...lock.owner, session: "reused" } })).toBe(
        false,
      );
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
      expect(store.reconcileLock({ ...lock, resource: `${store.path}.other` })).toBe(false);
      let competing: boolean | undefined;
      const adopter = new ConfirmedRecoveryStore(home, {
        now: () => 0,
        io: {
          ...recoveryFileIO,
          write: (path, data) => {
            competing = store.reconcileLock(lock);
            expect(competing).toBe(false);
            recoveryFileIO.write(path, data);
          },
        },
      });
      expect(adopter.reconcileLock(lock)).toBe(true);
      expect(competing).toBe(false);
      expect(store.get("agent", "crashed")?.status).toBe("unknown");
      expect(store.claim("crashed", { prompt: "never replay" })).toBe(false);
      expect(JSON.parse(readFileSync(store.path, "utf8")).operations[0].originalInput).toEqual({
        prompt: "original crash input",
      });
      expect(existsSync(`${store.path}.lock`)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGKILL");
        await exited;
      }
      rmSync(home, { recursive: true, force: true });
    }
  }, 15_000);

  it("auto-reconciles a dead owner's ambiguity lock before the next write", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2-stale-"));
    const store = new ConfirmedRecoveryStore(home);
    try {
      const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
      await once(child, "exit");
      mkdirSync(dirname(store.path), { recursive: true });
      writeFileSync(
        `${store.path}.lock`,
        JSON.stringify({
          owner: { host: hostname(), pid: child.pid!, session: randomUUID() },
          resource: store.path,
          operationId: "stale",
          nonce: randomUUID(),
        } satisfies RecoveryLock),
        { mode: 0o600 },
      );
      expect(() => store.offer([action("fresh")], 0)).not.toThrow();
      expect(existsSync(`${store.path}.lock`)).toBe(false);
      expect(store.get("agent", "fresh")).toMatchObject({ status: "offered" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("bounds UTF-8 errors below/at/above without breaking codepoints", () => {
    for (const size of [1999, 2000, 2001]) {
      const text = `${"界".repeat(666)}${"x".repeat(size - 1998)}`;
      expect(Buffer.byteLength(text)).toBe(size);
      const bounded = recoveryError(new Error(text));
      expect(Buffer.byteLength(bounded)).toBe(Math.min(size, 2000));
      expect(bounded).toBe(text.slice(0, size > 2000 ? -1 : undefined));
    }
  });

  it("does not report restored from visible bytes beneath a malformed legacy lock", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-legacy-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      store.offer([action("once")], 0);
      store.claim("once", { prompt: "original" }, { config: {}, features: [] });
      store.restoration("agent", "once", "restored");
      writeFileSync(`${store.path}.lock`, "", { mode: 0o600 });
      const reopened = new ConfirmedRecoveryStore(home);
      expect(reopened.getRestoration("agent", "once")).toEqual({ status: "pending" });
      expect(reopened.pendingRestorations("agent").map((row) => row.actionId)).toEqual(["once"]);
      expect(
        reopened.reconcileLock({
          owner: { host: "", pid: 1, session: "" },
          resource: store.path,
          operationId: "once",
          nonce: "",
        }),
      ).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("bounds direct offer error bytes rather than only UTF-16 string length", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-offer-error-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      store.offer([{ ...action("error"), error: "界".repeat(2000) }], 0);
      expect(Buffer.byteLength(store.get("agent", "error")!.error!)).toBeLessThanOrEqual(2000);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("enforces below/at/above physical aggregate bytes and operation count atomically", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-aggregate-"));
    try {
      const store = new ConfirmedRecoveryStore(home, { now: () => 0 });
      store.offer(
        Array.from({ length: 32 }, (_, index) => action(String(index))),
        0,
      );
      for (let index = 0; index < 31; index++)
        store.claim(String(index), { prompt: "x".repeat(256 * 1024 - 14) });
      const initial = readFileSync(store.path, "utf8");
      const raw = JSON.parse(initial);
      raw.operations[31].status = "intent";
      raw.operations[31].originalInput = { prompt: "" };
      const available = RECOVERY_STORE_BYTES - Buffer.byteLength(JSON.stringify(raw));
      expect(available).toBeGreaterThan(0);
      expect(available).toBeLessThan(256 * 1024 - 14);
      expect(() => store.claim("31", { prompt: "x".repeat(available + 1) })).toThrow(
        "Recovery store byte limit",
      );
      expect(readFileSync(store.path, "utf8")).toBe(initial);
      expect(store.claim("31", { prompt: "x".repeat(available - 1) })).toBe(true);
      expect(statSync(store.path).size).toBe(RECOVERY_STORE_BYTES - 1);
      // A separate resource exercises the exact aggregate boundary without editing stored bytes.
      const exactHome = mkdtempSync(join(tmpdir(), "paseo-r2b-exact-"));
      try {
        const exact = new ConfirmedRecoveryStore(exactHome, { now: () => 0 });
        exact.offer(
          Array.from({ length: 32 }, (_, index) => action(String(index))),
          0,
        );
        for (let index = 0; index < 31; index++)
          exact.claim(String(index), { prompt: "x".repeat(256 * 1024 - 14) });
        expect(exact.claim("31", { prompt: "x".repeat(available) })).toBe(true);
        expect(statSync(exact.path).size).toBe(RECOVERY_STORE_BYTES);
      } finally {
        rmSync(exactHome, { recursive: true, force: true });
      }
      const countHome = mkdtempSync(join(tmpdir(), "paseo-r2b-count-"));
      try {
        const count = new ConfirmedRecoveryStore(countHome, { now: () => 0 });
        count.offer(
          Array.from({ length: 1023 }, (_, index) => action(String(index))),
          0,
        );
        count.offer([action("at")], 0);
        const before = readFileSync(count.path, "utf8");
        expect(() => count.offer([action("above")], 0)).toThrow(
          "Recovery operation capacity reached",
        );
        expect(readFileSync(count.path, "utf8")).toBe(before);
      } finally {
        rmSync(countHome, { recursive: true, force: true });
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);

  it("uses real write/tempfile-fsync/rename/directory-fsync boundaries and retains late ambiguity", () => {
    for (const stage of ["write", "fileSync", "rename", "directorySync"] as const) {
      const home = mkdtempSync(join(tmpdir(), `paseo-r2b-${stage}-`));
      let armed = false;
      const calls: string[] = [];
      const io = Object.fromEntries(
        Object.entries(recoveryFileIO).map(([name, fn]) => [
          name,
          (...args: never[]) => {
            calls.push(name);
            if (armed && name === stage) throw new Error(`fault:${stage}`);
            return (fn as (...args: never[]) => void)(...args);
          },
        ]),
      ) as typeof recoveryFileIO;
      try {
        const store = new ConfirmedRecoveryStore(home, { io, now: () => 0 });
        store.offer([action("a")], 0);
        const before = readFileSync(store.path, "utf8");
        calls.length = 0;
        armed = true;
        expect(() => store.claim("a", { prompt: "private" })).toThrow(`fault:${stage}`);
        const reopened = new ConfirmedRecoveryStore(home, { now: () => 0 });
        if (stage === "directorySync") {
          expect(reopened.get("agent", "a")?.status).toBe("unknown");
          expect(JSON.parse(readFileSync(store.path, "utf8")).operations[0].originalInput).toEqual({
            prompt: "private",
          });
          expect(existsSync(`${store.path}.lock`)).toBe(true);
        } else {
          expect(readFileSync(store.path, "utf8")).toBe(before);
          expect(reopened.get("agent", "a")?.status).toBe("offered");
          expect(existsSync(`${store.path}.lock`)).toBe(false);
        }
        expect(calls).toEqual(
          ["write", "fileSync", "rename", "directorySync"].slice(
            0,
            ["write", "fileSync", "rename", "directorySync"].indexOf(stage) + 1,
          ),
        );
        expect(statSync(store.path).mode & 0o777).toBe(0o600);
        expect(statSync(join(home, "runtime")).mode & 0o777).toBe(0o700);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });

  it("retains original bindings when rename throws after visible replacement bytes", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-late-rename-"));
    let armed = false;
    try {
      const store = new ConfirmedRecoveryStore(home, {
        io: {
          ...recoveryFileIO,
          rename: (from, to) => {
            recoveryFileIO.rename(from, to);
            if (armed) throw new Error("late rename");
          },
        },
      });
      store.offer([action("late")], 0);
      armed = true;
      expect(() =>
        store.claim("late", { prompt: "original" }, { config: {}, features: [] }),
      ).toThrow("late rename");
      const reopened = new ConfirmedRecoveryStore(home);
      expect(reopened.get("agent", "late")?.status).toBe("unknown");
      const row = JSON.parse(readFileSync(store.path, "utf8")).operations[0];
      expect(row.originalInput).toEqual({ prompt: "original" });
      expect(row.binding.owner.pid).toBe(process.pid);
      expect(existsSync(`${store.path}.lock`)).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("reclaims inactive rows on reads but retains unresolved identities as bounded tombstones", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-prune-"));
    let now = 0;
    try {
      const store = new ConfirmedRecoveryStore(home, { now: () => now });
      store.offer([action("inactive"), action("unresolved")], now);
      store.claim("unresolved", { prompt: "private" });
      now = 600_000;
      expect(store.get("agent", "inactive")).toBeNull();
      expect(store.get("agent", "unresolved")?.status).toBe("unknown");
      const physical = JSON.parse(readFileSync(store.path, "utf8"));
      expect(physical.operations).toEqual([]);
      expect(physical.tombstones).toHaveLength(1);
      expect(physical.tombstones[0]).not.toHaveProperty("originalInput");
      expect(store.claim("unresolved", {})).toBe(false);
      expect(() => store.offer([action("unresolved")], now)).toThrow(
        "Duplicate recovery action ID",
      );
      const reopened = new ConfirmedRecoveryStore(home, { now: () => now });
      expect(reopened.get("agent", "unresolved")?.status).toBe("unknown");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("enforces exact depth, per-collection and aggregate-node boundaries without coercion", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-structure-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      const nested = (depth: number) => {
        let value: unknown = "leaf";
        for (let i = 0; i < depth; i++) value = [value];
        return value;
      };
      const cases: [unknown, string | null][] = [
        [nested(31), null],
        [nested(32), null],
        [nested(33), "Recovery input depth limit"],
        [Array(1023).fill(0), null],
        [Array(1024).fill(0), null],
        [Array(1025).fill(0), "Recovery input collection limit"],
        [[...Array(7).fill(Array(1024).fill(0)), Array(1014).fill(0)], null],
        [[...Array(7).fill(Array(1024).fill(0)), Array(1015).fill(0)], null],
        [[...Array(7).fill(Array(1024).fill(0)), Array(1016).fill(0)], "Recovery input node limit"],
      ];
      for (const [index, [value, error]] of cases.entries()) {
        const id = String(index);
        store.offer([action(id)], 0);
        if (error) expect(() => store.claim(id, value)).toThrow(error);
        else expect(store.claim(id, value)).toBe(true);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rejects cyclic, lossy and nonserializable recovery values without executing accessors", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-values-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      let invoked = 0;
      const accessor = {
        get value() {
          invoked++;
          return "secret";
        },
      };
      const values = [
        cyclic,
        new Map(),
        new Date(),
        new Set(),
        { value: undefined },
        { value: () => {} },
        { value: BigInt(1) },
        { value: Symbol("s") },
        { value: NaN },
        { value: Infinity },
        { value: -0 },
        Array(1),
        accessor,
        { toJSON: () => "changed" },
      ];
      for (const [index, value] of values.entries()) {
        const id = String(index);
        store.offer([action(id)], 0);
        const before = readFileSync(store.path, "utf8");
        expect(() => store.claim(id, value)).toThrow("Unsupported recovery input");
        expect(readFileSync(store.path, "utf8")).toBe(before);
      }
      expect(invoked).toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("preserves exact below/at byte-limit inputs and refuses above-limit claim atomically", () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r2b-bytes-"));
    try {
      const store = new ConfirmedRecoveryStore(home);
      const limit = 256 * 1024;
      for (const size of [limit - 1, limit, limit + 1]) {
        const id = String(size);
        store.offer([action(id)], 0);
        const input = { prompt: "x".repeat(size - Buffer.byteLength('{"prompt":""}')) };
        const before = readFileSync(store.path, "utf8");
        if (size > limit) {
          expect(() => store.claim(id, input)).toThrow("Recovery input byte limit");
          expect(readFileSync(store.path, "utf8")).toBe(before);
          expect(store.get("agent", id)?.status).toBe("offered");
        } else {
          expect(store.claim(id, input)).toBe(true);
          const row = JSON.parse(readFileSync(store.path, "utf8")).operations.find(
            (candidate: RecoveryAction) => candidate.actionId === id,
          );
          expect(row.originalInput).toEqual(input);
          expect(store.get("agent", id)).not.toHaveProperty("originalInput");
        }
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
