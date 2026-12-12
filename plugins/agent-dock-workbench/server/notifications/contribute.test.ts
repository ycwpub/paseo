import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contributeNotifications } from "./contribute.js";

test("notifications use the daemon dataDirectory, synchronous subscriptions and actual native rate-limited receipts", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-notification-hooks-"));
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const hooks = new Map<string, (...args: unknown[]) => unknown>();
  const removed: string[] = [];
  const send = vi.fn().mockResolvedValue({ status: "rate_limited" });
  const server = {
    dataDirectory: path.join(directory, "data"),
    notifications: { send },
    addHook: (name: string, handler: (...args: unknown[]) => unknown) => {
      hooks.set(name, handler);
      return () => {
        removed.push(name);
      };
    },
    handle: (contract: { name: string }, handler: (...args: unknown[]) => unknown) => {
      handlers.set(contract.name, handler);
    },
  } as unknown as PluginServerContext;
  const release = contributeNotifications(server);
  const abort = new AbortController();
  try {
    const push = vi.fn().mockResolvedValue(undefined);
    expect(
      handlers.get("notifications.changed")!({}, { push, signal: abort.signal }),
    ).toBeUndefined();
    await vi.waitFor(() => expect(push).toHaveBeenCalled());
    await handlers.get("notifications.save")!({
      minDurationMs: 0,
      batchWindowMs: 0,
    });
    expect(
      JSON.parse(await readFile(path.join(directory, "data", "notifications.json"), "utf8")).config
        .minDurationMs,
    ).toBe(0);
    const agent = {
      id: "a",
      workspaceId: "w",
      parentAgentId: null,
      provider: "codex",
      cwd: "/tmp",
      title: "任务",
      background: false,
      metadata: {},
    };
    await hooks.get("agent.turn.before")!({ agent, turnId: "t" });
    await hooks.get("agent.turn.after")!(
      {
        agent,
        turnId: "t",
        outcome: { kind: "failed", error: { message: "failed" } },
      },
      {},
    );
    expect(send).toHaveBeenCalledTimes(1);
    const snapshot = (await handlers.get("notifications.get")!({})) as {
      deliveries: Array<{ ok: boolean; detail: string }>;
    };
    expect(snapshot.deliveries[0]).toMatchObject({
      ok: false,
      detail: "rate_limited",
    });
    abort.abort();
    const count = push.mock.calls.length;
    await handlers.get("notifications.save")!({ normal: false });
    expect(push).toHaveBeenCalledTimes(count);
  } finally {
    abort.abort();
    release();
    await rm(directory, { recursive: true, force: true });
  }
  expect(removed).toContain("agent.turn.after");
});
