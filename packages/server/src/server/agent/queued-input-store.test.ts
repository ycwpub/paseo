import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const homes: string[] = [];
const home = () => {
  const dir = mkdtempSync(join(tmpdir(), "paseo-r3-store-"));
  homes.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function store(dir = home(), options = {}) {
  const module = existsSync(new URL("./queued-input-store.ts", import.meta.url))
    ? await import("./queued-input-store.js")
    : undefined;
  expect(
    module?.QueuedInputStore,
    "Daemon input acceptance needs an owned durable store",
  ).toBeTypeOf("function");
  return new module!.QueuedInputStore(dir, options);
}
function input(inputId = "input-1") {
  return {
    inputId,
    agentId: "agent-1",
    prompt: "private input",
    resources: { selectedMcpServerIds: ["mcp-1"], selectedSkillIds: ["skill-1"] },
    options: { maxThinkingTokens: 100 },
    origin: { runtimeGeneration: "runtime-original", turnId: "turn-original" },
    actor: {
      clientId: "client-trusted",
      sessionId: "session-trusted",
      attribution: { botId: "bot-trusted" },
    },
  };
}

describe("R3 private queued input store", () => {
  it("closes an unknown receipt with CAS while retaining same-ID deduplication", async () => {
    const dir = home();
    const queue = await store(dir);
    await queue.enqueue(input());
    const owner = (await queue.acquireWorker("agent-1"))!;
    const intent = await queue.beginDelivery(owner, "input-1", 1, "runtime");
    await queue.finishDelivery(owner, "input-1", intent.revision, "unknown");
    await queue.releaseWorker(owner);
    const unknown = (await queue.get("agent-1", "input-1"))!;
    await expect(queue.remove("other", "input-1", unknown.revision, "dismissed")).rejects.toThrow(
      "ownership",
    );
    await expect(
      queue.remove("agent-1", "input-1", unknown.revision - 1, "dismissed"),
    ).rejects.toThrow("revision");
    const closed = await queue.remove("agent-1", "input-1", unknown.revision, "dismissed");
    expect(closed.status).toBe("deleted");
    expect(await queue.enqueue(input())).toEqual(closed);
    const reopened = await store(dir);
    expect(await reopened.get("agent-1", "input-1")).toEqual(closed);
  });

  it("persists stable IDs and private immutable payloads, reconciles without dispatch, and rejects conflicts", async () => {
    const dir = home();
    const queue = await store(dir);
    const original = input();
    const ack = await queue.enqueue(original);
    expect(ack).toMatchObject({ inputId: original.inputId, revision: 1, status: "queued" });
    original.prompt = "later caller mutation";
    expect(await queue.get("agent-1", "input-1")).toEqual(ack);
    expect(await queue.enqueue(input())).toEqual(ack);
    for (const change of [
      { prompt: "different" },
      { agentId: "other" },
      { actor: { ...input().actor, clientId: "other" } },
      { resources: { selectedMcpServerIds: [], selectedSkillIds: [] } },
      { origin: { runtimeGeneration: "other", turnId: "turn-original" } },
    ])
      await expect(queue.enqueue({ ...input(), ...change })).rejects.toThrow("conflict");
    const disk = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    expect(disk.records[0]).toMatchObject(input());
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "state.json")).mode & 0o777).toBe(0o600);
    expect(ack).not.toHaveProperty("options");
    expect(ack).not.toHaveProperty("actor");
    expect(ack).not.toHaveProperty("origin");
  });

  it("serializes revision races and retains nonqueued deletion receipts through head reorder and concurrent enqueue", async () => {
    const queue = await store();
    await queue.enqueue(input("a"));
    await Promise.all([queue.enqueue(input("b")), queue.enqueue(input("c"))]);
    const race = await Promise.allSettled([
      queue.edit("agent-1", "a", 1, { prompt: "edited" }),
      queue.edit("agent-1", "a", 1, { prompt: "lost race" }),
    ]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const a = (await queue.get("agent-1", "a"))!;
    const b = (await queue.get("agent-1", "b"))!;
    await queue.reorder("agent-1", [
      { inputId: "b", revision: b.revision },
      { inputId: "a", revision: a.revision },
    ]);
    const order = await queue.list("agent-1");
    expect(order.filter((r) => r.status === "queued").map((r) => r.inputId)).toEqual([
      "b",
      "a",
      "c",
    ]);
    await expect(
      queue.reorder("agent-1", [{ inputId: "b", revision: b.revision }]),
    ).rejects.toThrow("revision");
    const head = (await queue.get("agent-1", "b"))!;
    const removed = await queue.remove("agent-1", "b", head.revision, "deleted");
    expect(removed.status).toBe("deleted");
    expect(await queue.get("agent-1", "b")).toEqual(removed);
    await expect(
      queue.edit("agent-1", "b", removed.revision, { prompt: "resurrect" }),
    ).rejects.toThrow("queued");
    await expect(queue.enqueue(input("b"))).resolves.toEqual(removed);
    await expect(queue.get("other", "b")).rejects.toThrow("ownership");
    await expect(
      queue.reorder("agent-1", [
        { inputId: "a", revision: 3 },
        { inputId: "a", revision: 3 },
      ]),
    ).rejects.toThrow();
  });

  it("owns one agent worker across instances and turns orphaned intent into unknown without replay", async () => {
    const dir = home();
    const first = await store(dir);
    const second = await store(dir);
    await first.enqueue(input());
    const owner = await first.acquireWorker("agent-1");
    expect(owner).not.toBeNull();
    expect(await second.acquireWorker("agent-1")).toBeNull();
    const pending = await first.beginDelivery(owner!, "input-1", 1, "runtime-new");
    expect(pending.status).toBe("delivering");
    expect(pending.origin.runtimeGeneration).toBe("runtime-original");
    expect(pending.attempt?.runtimeGeneration).toBe("runtime-new");
    await expect(
      first.edit("agent-1", "input-1", pending.revision, { prompt: "too late" }),
    ).rejects.toThrow("queued");
    await expect(first.remove("agent-1", "input-1", pending.revision, "deleted")).rejects.toThrow(
      "queued",
    );
    await first.releaseWorker(owner!);
    const next = await second.acquireWorker("agent-1");
    await second.recover(next!);
    expect((await second.get("agent-1", "input-1"))!.status).toBe("unknown");
    await second.releaseWorker(next!);
    const reopened = await store(dir);
    expect((await reopened.get("agent-1", "input-1"))!.status).toBe("unknown");
  });

  it("retains delivered proof separately from completion and never allows result failure to requeue", async () => {
    const queue = await store();
    await queue.enqueue(input());
    const owner = (await queue.acquireWorker("agent-1"))!;
    const intent = await queue.beginDelivery(owner, "input-1", 1, "runtime-now");
    await queue.finishDelivery(owner, "input-1", intent.revision, "delivered", "native-1");
    const accepted = (await queue.get("agent-1", "input-1"))!;
    expect(accepted).toMatchObject({ status: "delivered", nativeTurnId: "native-1" });
    await expect(
      queue.finishDelivery(owner, "input-1", intent.revision, "queued" as never),
    ).rejects.toThrow();
    await expect(
      queue.edit("agent-1", "input-1", accepted.revision, { prompt: "edit" }),
    ).rejects.toThrow("queued");
    await queue.releaseWorker(owner);
  });

  it("bounds bytes/count/TTL, cleans queued expiry but keeps authoritative receipts, rejects invalid private data and symlinks", async () => {
    let now = 100;
    const dir = home();
    const queue = await store(dir, {
      now: () => now,
      maxCount: 2,
      maxBytes: 4096,
      ttlMs: 10,
      retentionMs: 20,
    });
    await queue.enqueue(input("a"));
    await queue.enqueue(input("b"));
    await expect(queue.enqueue(input("c"))).rejects.toThrow("capacity");
    now = 111;
    expect((await queue.list("agent-1")).map((r) => r.status)).toEqual(["expired", "expired"]);
    await expect(queue.enqueue(input("c"))).rejects.toThrow("capacity");
    now = 132;
    expect(await queue.list("agent-1")).toEqual([]);
    await queue.enqueue(input("c"));
    await expect(queue.enqueue({ ...input("large"), prompt: "x".repeat(5000) })).rejects.toThrow(
      "bytes",
    );
    await expect(
      queue.enqueue({ ...input("nan"), options: { maxThinkingTokens: NaN } }),
    ).rejects.toThrow();
    await expect(
      queue.enqueue({ ...input("fn"), options: { outputSchema: () => {} } }),
    ).rejects.toThrow();
    writeFileSync(join(dir, "state.json"), "{invalid", { mode: 0o600 });
    await expect(queue.get("agent-1", "c")).rejects.toThrow("store");
    const unsafe = home();
    symlinkSync(dir, join(unsafe, "link"));
    await expect((await store(join(unsafe, "link"))).enqueue(input())).rejects.toThrow("private");
  });

  it("reclaims delivered and unknown receipts once their retention window elapses", async () => {
    let now = 100;
    const queue = await store(undefined, {
      now: () => now,
      ttlMs: 1_000_000,
      retentionMs: 20,
    });
    await queue.enqueue(input("a"));
    await queue.enqueue(input("b"));
    const owner = (await queue.acquireWorker("agent-1"))!;
    const intentA = await queue.beginDelivery(owner, "a", 1, "runtime-now");
    await queue.finishDelivery(owner, "a", intentA.revision, "delivered", "native-a");
    const intentB = await queue.beginDelivery(owner, "b", 1, "runtime-now");
    await queue.finishDelivery(owner, "b", intentB.revision, "unknown");
    expect((await queue.get("agent-1", "a"))!.status).toBe("delivered");
    expect((await queue.get("agent-1", "b"))!.status).toBe("unknown");
    now = 121;
    expect(await queue.list("agent-1")).toEqual([]);
    await queue.releaseWorker(owner);
  });

  it("reclaims unknown reopened receipts by enqueuedAt when settledAt is absent", async () => {
    let now = 100;
    const dir = home();
    const queue = await store(dir, {
      now: () => now,
      ttlMs: 1_000_000,
      retentionMs: 20,
    });
    await queue.enqueue(input("a"));
    const owner = (await queue.acquireWorker("agent-1"))!;
    await queue.beginDelivery(owner, "a", 1, "runtime-now");
    await queue.releaseWorker(owner);
    // Reopening turns orphaned delivering intent into unknown without settledAt.
    const reopened = await store(dir, { now: () => now, ttlMs: 1_000_000, retentionMs: 20 });
    expect((await reopened.get("agent-1", "a"))!.status).toBe("unknown");
    now = 121;
    expect(await reopened.list("agent-1")).toEqual([]);
  });
});
