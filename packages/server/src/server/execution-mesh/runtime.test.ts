import { expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { ExecutionMeshSchemaModule } from "./schema.js";
import { RuntimeBridge, createExistingAcpAdapter } from "./runtime.js";
it("observes native history with bounded watch and validates native subagent ownership", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-runtime-test-"));
  const db = openDaemonDatabase({
    path: path.join(root, "state.sqlite"),
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  try {
    const bridge = new RuntimeBridge({
      database: db,
      adapters: {
        native: {
          capabilities: [],
          inspect: async (session) => ({
            owner: "alice",
            revision: 1,
            takeover: false,
            ...(session === "child" ? { parentId: "parent" } : {}),
          }),
          mutate: async () => null,
          history: async () => [
            {
              id: "item",
              sessionId: "parent",
              at: 1,
              text: "native",
              deleted: false,
            },
          ],
          subagents: async () => [{ sessionId: "child", parentId: "parent" }],
        },
      },
    });
    expect(await bridge.subagents("native", "parent", "alice")).toEqual([
      { sessionId: "child", parentId: "parent" },
    ]);
    await expect(bridge.subagents("native", "parent", "bob")).rejects.toThrow(/owner/i);
    const abort = new AbortController();
    const stream = bridge.watch("native", "parent", "alice", { until: 100 }, abort.signal, {
      maxPolls: 3,
      intervalMs: 100,
    });
    expect((await stream.next()).value).toMatchObject({ id: "item" });
    abort.abort();
    expect((await stream.next()).done).toBe(true);
  } finally {
    db.close();
  }
});
it("maps only declared existing ACP operations and denies unsupported native takeover", async () => {
  const calls: Array<{ method: string; params: unknown }> = [];
  const adapter = createExistingAcpAdapter({
    request: async (method, params) => {
      calls.push({ method, params });
      return null;
    },
    inspect: async () => ({ owner: "alice", revision: 1, takeover: false }),
    history: async () => [],
  });
  const command = {
    id: "id",
    adapter: "acp",
    sessionId: "native",
    principal: "alice",
    expectedRevision: 1,
    method: "prompt" as const,
    params: { sessionId: "spoofed", prompt: [] },
  };
  await adapter.mutate(command);
  expect(calls[0]).toEqual({
    method: "session/prompt",
    params: { sessionId: "native", prompt: [] },
  });
  await expect(adapter.mutate({ ...command, method: "takeover" })).rejects.toThrow(/unavailable/i);
});
it("allows an approval control while its prompt is running without allowing a second prompt", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-runtime-control-"));
  const db = openDaemonDatabase({
    path: path.join(root, "state.sqlite"),
    modules: [ExecutionMeshSchemaModule],
    logger: pino({ level: "silent" }),
  });
  try {
    let entered!: () => void;
    const ready = new Promise<void>((r) => {
      entered = r;
    });
    let finish!: (value: unknown) => void;
    const bridge = new RuntimeBridge({
      database: db,
      adapters: {
        native: {
          capabilities: ["prompt", "approve"],
          inspect: async () => ({
            owner: "alice",
            revision: 1,
            takeover: false,
          }),
          history: async () => [],
          mutate: async (command) => {
            if (command.method === "prompt") {
              entered();
              return new Promise((resolve) => {
                finish = resolve;
              });
            }
            finish({ approved: true });
            return null;
          },
        },
      },
    });
    const command = {
      id: "prompt",
      principal: "alice",
      sessionId: "session",
      adapter: "native",
      method: "prompt" as const,
      expectedRevision: 1,
      params: {},
    };
    const pending = bridge.mutate(command);
    await ready;
    await expect(bridge.mutate({ ...command, id: "second" })).rejects.toThrow(/running|unknown/i);
    expect((await bridge.mutate({ ...command, id: "approve", method: "approve" })).state).toBe(
      "completed",
    );
    expect((await pending).state).toBe("completed");
  } finally {
    db.close();
  }
});
