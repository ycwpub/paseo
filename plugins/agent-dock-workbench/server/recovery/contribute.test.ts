import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createPaseoApi, DaemonClient } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contributeRecovery } from "./contribute.js";
import { DAEMON_SHUTDOWN_CANCEL_REASON } from "../../shared/recovery.js";

test("startup API audits persisted turns automatically without a hook or panel RPC", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-recovery-startup-"));
  const file = path.join(directory, "recovery.json");
  await writeFile(
    file,
    JSON.stringify({
      config: { mode: "confirm" },
      records: [],
      auditError: null,
      turns: [
        {
          key: "a:t",
          agentId: "a",
          workspaceId: null,
          turnId: "t",
          root: "a:t",
          attempt: 0,
          startedAt: Date.now(),
          prompt: "Continue",
          owner: "normal",
          origin: "normal",
          outcome: "open",
        },
      ],
    }),
  );
  const daemon = new DaemonClient({ url: "ws://127.0.0.1:1", clientId: "startup-test" });
  const paseo = createPaseoApi(daemon);
  const server = {
    dataDirectory: directory,
    handle: vi.fn(),
    addHook: vi.fn(() => () => {}),
  } as unknown as PluginServerContext;
  const release = contributeRecovery(server, paseo);
  try {
    await vi.waitFor(async () => {
      const state = JSON.parse(await readFile(file, "utf8"));
      expect(state.records).toHaveLength(1);
      expect(state.records[0].status).toBe("pending_confirm");
    });
  } finally {
    release();
    paseo.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("daemon shutdown close does not mark the running turn unavailable", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-recovery-shutdown-close-"));
  const hooks = new Map<string, (...args: unknown[]) => unknown>();
  const server = {
    dataDirectory: directory,
    handle: vi.fn(),
    addHook: (name: string, handler: (...args: unknown[]) => unknown) => {
      hooks.set(name, handler);
      return () => {};
    },
  } as unknown as PluginServerContext;
  const daemon = new DaemonClient({ url: "ws://127.0.0.1:1", clientId: "shutdown-close-test" });
  const paseo = createPaseoApi(daemon);
  const release = contributeRecovery(server);
  const agent = {
    id: "a",
    workspaceId: null,
    parentAgentId: null,
    provider: "codex",
    cwd: "/tmp",
    title: "测试",
    background: false,
    metadata: {},
  };
  try {
    await hooks.get("agent.turn.before")!({ agent, turnId: "t" }, { paseo });
    await hooks.get("agent.close.after")!(
      { agent, reason: DAEMON_SHUTDOWN_CANCEL_REASON },
      { paseo },
    );
    const state = JSON.parse(await readFile(path.join(directory, "recovery.json"), "utf8"));
    expect(state.turns[0]).toMatchObject({ key: "a:t", outcome: "open" });
  } finally {
    release();
    paseo.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("earliest open hook boots recovery without a user RPC and subscription setup returns synchronously", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-recovery-hooks-"));
  const oldHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = directory;
  const hooks = new Map<string, (...args: unknown[]) => unknown>();
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const removed: string[] = [];
  const server = {
    dataDirectory: path.join(directory, "instance-data"),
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
  const daemon = new DaemonClient({
    url: "ws://127.0.0.1:1",
    clientId: "hook-test",
  });
  const paseo = createPaseoApi(daemon);
  const release = contributeRecovery(server);
  try {
    expect(hooks.has("agent.open.before")).toBe(true);
    expect(await hooks.get("agent.open.before")!({}, { paseo })).toBeUndefined();
    const abort = new AbortController();
    const push = vi.fn().mockResolvedValue(undefined);
    expect(
      handlers.get("recovery.changed")!({}, { paseo, push, signal: abort.signal }),
    ).toBeUndefined();
    await vi.waitFor(() => expect(push).toHaveBeenCalled());
    abort.abort();
    const count = push.mock.calls.length;
    await handlers.get("recovery.save")!({ mode: "confirm" }, { paseo });
    expect(push).toHaveBeenCalledTimes(count);
  } finally {
    release();
    paseo.dispose();
    if (oldHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = oldHome;
    await rm(directory, { recursive: true, force: true });
  }
  expect(removed).toContain("agent.open.before");
});
