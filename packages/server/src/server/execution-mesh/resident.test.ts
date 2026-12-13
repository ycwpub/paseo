import { expect, test } from "vitest";
import {
  createResidentRuntimeAdapter,
  projectResidentHistory,
  antigravitySessionBinding,
  type ResidentRuntimeTransport,
} from "./resident.js";
import type { RuntimeAdapter } from "./runtime.js";

test("projects resident history into bounded generic mesh items", () => {
  const items = projectResidentHistory(
    [
      { id: "1", sessionId: "echo", at: 10, text: "hello" },
      { id: "2", sessionId: "echo", parentId: "parent", at: 11, text: "reply" },
    ],
    "echo",
  );
  expect(items).toHaveLength(2);
  expect(items[1]).toMatchObject({ id: "2", parentId: "parent", text: "reply" });
  expect(() =>
    projectResidentHistory([{ id: "x", sessionId: "other", at: 1, text: "t" }], "echo"),
  ).toThrow(/identity denied/i);
});

test("binds an Antigravity remote session and rejects local agy impersonation", () => {
  const binding = antigravitySessionBinding({
    home: "/tmp/home",
    project: true,
    sessionId: "agyr-session-1",
  });
  expect(binding).toMatchObject({ adapterId: "agy-remote", project: true });
  expect(binding.sessionId).toBe("agyr-session-1");
  expect(() =>
    antigravitySessionBinding({ home: "/tmp/home", project: false, sessionId: "agy-session-1" }),
  ).toThrow(/identity denied/i);
});

function fakeTransport(input: {
  sessions: Array<{ sessionId: string; updatedAt: number; parentId?: string }>;
  sent?: string[];
}): { transport: ResidentRuntimeTransport; sent: string[] } {
  const sent = input.sent ?? [];
  const transport: ResidentRuntimeTransport = {
    async listSessions() {
      return {
        sessions: input.sessions.map((s) => ({
          sessionId: s.sessionId,
          ...(s.parentId ? { parentId: s.parentId } : {}),
          cwd: "/tmp",
          title: "resident",
          busy: false,
          updatedAt: s.updatedAt,
        })),
      };
    },
    async history(sessionId) {
      return [{ id: "1", sessionId, at: input.sessions[0]!.updatedAt, text: "history" }];
    },
    async send(sessionId, text) {
      sent.push(`${sessionId}:${text}`);
      return { ok: true };
    },
    async cancel(sessionId) {
      sent.push(`${sessionId}:cancel`);
      return { ok: true };
    },
  };
  return { transport, sent };
}

test("wraps a resident transport as an inspectable/writable runtime adapter", async () => {
  const { transport, sent } = fakeTransport({
    sessions: [{ sessionId: "echo", updatedAt: 42 }],
  });
  const adapter = createResidentRuntimeAdapter({
    owner: "alice",
    sessionId: "echo",
    transport,
  });
  expect(adapter.capabilities).toEqual(["prompt", "cancel"]);
  await expect(adapter.inspect("echo")).resolves.toMatchObject({
    revision: 42,
    owner: "alice",
    takeover: true,
  });
  await expect(adapter.inspect("missing")).rejects.toThrow(/unavailable/i);
  expect(await adapter.history("echo", { since: 0, until: 100 })).toEqual([
    expect.objectContaining({ text: "history" }),
  ]);
  await adapter.mutate({
    id: "m1",
    principal: "alice",
    adapter: "resident",
    sessionId: "echo",
    method: "prompt",
    expectedRevision: 42,
    params: { text: "hello" },
  });
  await adapter.mutate({
    id: "m2",
    principal: "alice",
    adapter: "resident",
    sessionId: "echo",
    method: "cancel",
    expectedRevision: 42,
    params: {},
  });
  expect(sent).toEqual(["echo:hello", "echo:cancel"]);
  await expect(
    adapter.mutate({
      id: "m3",
      principal: "bob",
      adapter: "resident",
      sessionId: "echo",
      method: "prompt",
      expectedRevision: 42,
      params: { text: "x" },
    } as never),
  ).rejects.toThrow(/owner denied/i);
});

test("adapter reference types are exercised without spawning a runtime", () => {
  const shape: RuntimeAdapter = {
    capabilities: ["prompt"],
    inspect: async () => ({ revision: 0, owner: "alice", takeover: true }),
    history: async () => [],
    mutate: async () => undefined,
  };
  expect(shape.capabilities).toEqual(["prompt"]);
});
