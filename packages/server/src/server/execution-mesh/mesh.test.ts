import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, writeFile, symlink } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { ExecutionMesh, ExecutionMeshSchemaModule } from "./service.js";
import { RuntimeBridge, readNativeHistory } from "./runtime.js";
import type { MeshNode } from "../../../../protocol/src/execution-mesh.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).toReversed()) close();
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-mesh-test-"));
  const database = openDaemonDatabase({
    path: path.join(root, "state.sqlite"),
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => database.close());
  return { root, database };
}
const node = (id: string, at = 1000): MeshNode => ({
  id,
  principal: "alice",
  pool: "main",
  platform: "darwin",
  arch: "arm64",
  capacity: 1,
  quota: 10,
  version: "1",
  capabilities: ["acp"],
  heartbeatAt: at,
  revoked: false,
  pin: `sha256:${"a".repeat(64)}`,
});

describe("durable execution mesh", () => {
  it("atomically competes for capacity, expires leases, fences stale holders and stays sticky", async () => {
    const { database } = await fixture();
    let now = 1000;
    const mesh = new ExecutionMesh({ database, now: () => now });
    mesh.registerNode(node("a"));
    mesh.registerNode(node("b"));
    const req = {
      taskId: "one",
      principal: "alice",
      pool: "main",
      capabilities: ["acp"],
      cost: 6,
      ttlMs: 1000,
    };
    const first = mesh.reserve(req);
    expect(mesh.reserve(req).id).toBe(first.id);
    const other = new ExecutionMesh({ database, now: () => now });
    const second = other.reserve({ ...req, taskId: "two" });
    expect(second.nodeId).not.toBe(first.nodeId);
    expect(() => mesh.reserve({ ...req, taskId: "three" })).toThrow(/capacity|quota|eligible/i);
    now += 1001;
    const renewed = mesh.reserve(req);
    expect(renewed.nodeId).toBe(first.nodeId);
    expect(renewed.fence).toBeGreaterThan(first.fence);
    expect(() => mesh.release(first.id, first.fence, "alice")).toThrow(/lease|stale/i);
    mesh.revokeNode(renewed.nodeId);
    expect(() => mesh.renew(renewed.id, renewed.fence, "alice", 1000)).toThrow();
  });
  it("pins candidates, applies hysteresis/backpressure and fences durable group elections", async () => {
    const { database } = await fixture();
    const mesh = new ExecutionMesh({ database, now: () => 1000 });
    mesh.registerNode(node("a"));
    const pin = node("a").pin;
    mesh.path({
      id: "direct",
      nodeId: "a",
      pin,
      kind: "direct",
      rttMs: 10,
      queuedBytes: 0,
      ready: true,
      cooldownUntil: 0,
    });
    mesh.path({
      id: "relay",
      nodeId: "a",
      pin,
      kind: "relay",
      rttMs: 1,
      queuedBytes: 0,
      ready: true,
      cooldownUntil: 0,
    });
    expect(mesh.choosePath("a", "alice")?.id).toBe("direct");
    expect(() =>
      mesh.path({
        id: "evil",
        nodeId: "a",
        pin: `sha256:${"b".repeat(64)}`,
        kind: "direct",
        rttMs: 0,
        queuedBytes: 0,
        ready: true,
        cooldownUntil: 0,
      }),
    ).toThrow(/pin/i);
    mesh.path({
      id: "direct",
      nodeId: "a",
      pin,
      kind: "direct",
      rttMs: 10,
      queuedBytes: 2000000,
      ready: true,
      cooldownUntil: 0,
    });
    expect(mesh.choosePath("a", "alice")?.id).toBe("relay");
    expect(mesh.elect("team", "b", 1, "alice")).toBe(true);
    expect(mesh.elect("team", "a", 1, "alice")).toBe(true);
    expect(mesh.elect("team", "z", 1, "alice")).toBe(false);
    expect(new ExecutionMesh({ database }).group("team")?.center).toBe("a");
  });
  it("preserves unknown execution outcomes, rejects duplicate mutations and paginates stable history", async () => {
    const { database } = await fixture();
    let calls = 0;
    const bridge = new RuntimeBridge({
      database,
      adapters: {
        acp: {
          capabilities: ["prompt", "cancel", "approve", "takeover"],
          history: async () => [
            { id: "b", sessionId: "s", at: 4, text: "b" },
            { id: "a", sessionId: "s", at: 4, text: "a" },
            {
              id: "gone",
              sessionId: "s",
              at: 5,
              text: "deleted",
              deleted: true,
            },
          ],
          inspect: async () => ({
            revision: 1,
            owner: "alice",
            takeover: true,
          }),
          mutate: async () => {
            calls++;
            throw new Error("connection lost after sending");
          },
        },
      },
    });
    const command = {
      id: "mutation",
      principal: "alice",
      adapter: "acp",
      sessionId: "s",
      method: "prompt" as const,
      expectedRevision: 1,
      params: { text: "hi" },
    };
    expect((await bridge.mutate(command)).state).toBe("unknown");
    expect((await bridge.mutate(command)).state).toBe("unknown");
    expect(calls).toBe(1);
    const history = await bridge.history("acp", "s", "alice", {
      until: 5,
      limit: 1,
    });
    expect(history.items.map((v) => v.id)).toEqual(["a"]);
    expect(
      (
        await bridge.history("acp", "s", "alice", {
          until: 5,
          limit: 1,
          cursor: history.cursor,
        })
      ).items.map((v) => v.id),
    ).toEqual(["b"]);
    await expect(bridge.history("acp", "s", "bob", { until: 5 })).rejects.toThrow(/owner|denied/i);
  });
  it("reads bounded native disk history without following links", async () => {
    const { root } = await fixture();
    const file = path.join(root, "history.json");
    await writeFile(
      file,
      JSON.stringify([{ id: "native", sessionId: "s", at: 4, text: "real disk" }]),
    );
    expect((await readNativeHistory(root, "history.json"))[0]?.id).toBe("native");
    await symlink(file, path.join(root, "link"));
    await expect(readNativeHistory(root, "link")).rejects.toThrow();
    await expect(readNativeHistory(root, "../escape")).rejects.toThrow();
  });
  it("commits collection despite delivery failure and deduplicates push with cursor CAS", async () => {
    const { database } = await fixture();
    const mesh = new ExecutionMesh({ database });
    mesh.subscription({
      id: "feed",
      principal: "alice",
      recipe: "messages",
      paused: false,
    });
    const batch = {
      subscriptionId: "feed",
      principal: "alice",
      expectedCursor: "",
      cursor: "next",
      items: [{ id: "event", payload: { text: "kept" } }],
    };
    const result = await mesh.push(batch, async () => {
      throw new Error("notification unavailable");
    });
    expect(result.collected).toBe(1);
    expect(result.delivered).toBe(false);
    expect((await mesh.push(batch, async () => {})).collected).toBe(0);
    expect(mesh.collection("feed", "alice").length).toBe(1);
    expect(() =>
      mesh.subscription({
        id: "feed",
        principal: "bob",
        recipe: "messages",
        paused: false,
      }),
    ).toThrow();
  });
  it("records upgrade rollback when health fails and keeps the previous version", async () => {
    const { database } = await fixture();
    const mesh = new ExecutionMesh({ database, now: () => 1000 });
    mesh.registerNode(node("a"));
    const actions: string[] = [];
    await mesh.upgrade(
      {
        nodeId: "a",
        principal: "alice",
        expectedVersion: "1",
        version: "2",
        platform: "darwin",
        arch: "arm64",
        digest: `sha256:${"c".repeat(64)}`,
      },
      {
        install: async (v) => {
          actions.push(v);
        },
        health: async (v) => v === "1",
        rollback: async (v) => {
          actions.push(v);
        },
      },
    );
    expect(actions).toEqual(["2", "1"]);
    expect(mesh.nodes("alice")[0]?.version).toBe("1");
    expect(mesh.upgrades("alice")[0]?.state).toBe("rolled_back");
  });
});
