import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import {
  CodexAppServerAgentSession,
  CodexAppServerAgentClient,
  toAgentUsage,
} from "../agent/providers/codex-app-server-agent.js";
import { createFakeCodexAppServer } from "../agent/providers/codex/test-utils/fake-app-server.js";
import { createConfig } from "../agent/providers/codex/test-utils/session-fixtures.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { InvocationLedger } from "./invocation-ledger.js";
import { NativeUsageSampleSchema } from "./native-usage-sample.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import { AgentManager, type AgentManagerEvent, type ManagedAgent } from "../agent/agent-manager.js";
import { serializeAgentStreamEvent } from "../messages.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
function isTurnStart(request: Record<string, unknown>) {
  return request.method === "turn/start";
}
function tokens(inputTokens = 10, extras: Record<string, unknown> = {}) {
  return {
    total: { inputTokens, outputTokens: 4, cachedInputTokens: 3, ...extras },
    last: { inputTokens: 999, outputTokens: 888, cachedInputTokens: 777, totalTokens: 2664 },
    modelContextWindow: 100_000,
  };
}
async function setup(resumed = false, handlers = {}) {
  const app = createFakeCodexAppServer({
    "thread/loaded/list": () => ({ data: ["thread-1"] }),
    ...handlers,
  });
  const session = new CodexAppServerAgentSession(
    createConfig(),
    resumed ? { sessionId: "thread-1" } : null,
    createTestLogger(),
    async () => app.child,
  );
  cleanups.push(() => session.close());
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  function send(method: string, params: unknown) {
    app.child.stdout.write(`${JSON.stringify({ method, params })}\n`);
  }
  async function start(native = "native-1") {
    const { turnId } = await session.startTurn("local fixture");
    app.startsTurn({ threadId: "thread-1", turnId: native });
    await tick();
    return turnId;
  }
  async function usage(
    tokenUsage: unknown = tokens(),
    ids = { threadId: "thread-1", turnId: "native-1" },
  ) {
    send("thread/tokenUsage/updated", { ...ids, tokenUsage });
    await tick();
  }
  async function finish(native = "native-1", status = "completed", error?: string) {
    send("turn/completed", {
      threadId: "thread-1",
      turn: { id: native, status, error: error ? { message: error } : null },
    });
    await tick();
  }
  const samples = () =>
    events.flatMap((e) =>
      "accountingSample" in e && e.accountingSample ? [e.accountingSample] : [],
    );
  const terminal = () =>
    events.findLast((e) => ["turn_completed", "turn_failed", "turn_canceled"].includes(e.type))!;
  return { app, session, events, send, start, usage, finish, samples, terminal };
}
async function ledger() {
  const home = await mkdtemp(join(tmpdir(), "paseo-codex-accounting-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  return new InvocationLedger(home);
}
async function record(
  store: InvocationLedger,
  id: string,
  turnId: string,
  events: AgentStreamEvent[],
) {
  await store.begin({ invocationId: id, agentId: "codex-agent", provider: "codex" });
  await store.update(id, { turnId, sessionId: "thread-1" });
  for (const e of events) {
    if ("accountingSample" in e && e.accountingSample?.turnId === turnId)
      await store.recordSample(id, e.accountingSample);
  }
  await store.finish(id, "completed");
  return (await store.snapshot()).rows.at(-1)!;
}

async function managedTerminalAccounting(f: Awaited<ReturnType<typeof setup>>) {
  const home = await mkdtemp(join(tmpdir(), "paseo-codex-manager-"));
  const logger = createTestLogger();
  const accounting = createAgentInvocationAccounting(home, logger);
  const client = new (class extends CodexAppServerAgentClient {
    override async isAvailable() {
      return true;
    }
    override async createSession() {
      await f.session.connect();
      return f.session;
    }
  })(logger);
  const manager = new AgentManager({
    clients: { codex: client },
    logger,
    invocationAccounting: accounting.accounting,
  });
  accounting.attach({
    subscribe: (callback, options) =>
      manager.subscribe((message) => {
        if (message.type === "agent_stream" && message.event.type === "usage_updated") return;
        callback(message);
      }, options),
    getAgent: (id) => manager.getAgent(id),
  });
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, modeId: "auto", model: "gpt-5.4" },
    undefined,
    { workspaceId: undefined },
  );
  cleanups.push(async () => {
    await manager.closeAgent(agent.id);
    await accounting.stop();
    await rm(home, { recursive: true, force: true });
  });
  return { home, accounting, manager, agent };
}

describe("Codex actual Provider native accounting boundary", () => {
  const compactionRows = (events: AgentStreamEvent[]) =>
    events.filter((event) => event.type === "timeline" && event.item.type === "compaction");

  async function manualFixture(handlers = {}) {
    const f = await setup(false, { "thread/compact/start": () => ({}), ...handlers });
    await f.session.connect();
    const compact = async () => {
      const command = f.session.tryHandleOutOfBand("/compact");
      expect(command).not.toBeNull();
      await command!.run({ emit: (event) => f.events.push(event) });
    };
    const item = (native: string, completed = false, id = `item-${native}`) =>
      f.send(completed ? "item/completed" : "item/started", {
        threadId: "thread-1",
        turnId: native,
        item: { type: "contextCompaction", id },
      });
    return { ...f, compact, item };
  }

  it.each(["item-first", "notification-first"] as const)(
    "public idle manual compaction owns explicit native evidence without billing: %s",
    async (order) => {
      const f = await manualFixture();
      await f.compact();
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-1" });
      await tick();
      await f.usage(tokens(50), { threadId: "thread-1", turnId: "manual-1" });
      expect(f.events.findLast((event) => event.type === "usage_updated")).toMatchObject({
        turnId: "manual-1",
        accountingUsageKind: "context-only",
      });
      f.item("manual-1");
      await tick();
      const notification = () =>
        f.send("thread/compacted", { threadId: "thread-1", turnId: "manual-1" });
      if (order === "notification-first") notification();
      f.item("manual-1", true);
      if (order === "item-first") notification();
      await f.finish("manual-1");
      f.item("manual-1", true);
      notification();
      await tick();
      expect(compactionRows(f.events)).toEqual([
        expect.objectContaining({
          turnId: "manual-1",
          item: { type: "compaction", status: "loading", trigger: "manual" },
        }),
        expect.objectContaining({
          turnId: "manual-1",
          item: { type: "compaction", status: "completed", trigger: "manual" },
        }),
      ]);
      expect(f.samples()).toEqual([]);
      expect(f.app.requests().filter(isTurnStart)).toEqual([]);
      const b = await f.start("native-B");
      await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B" });
      await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B" });
      await f.finish("native-B");
      expect((await record(await ledger(), "B", b, f.events)).usage?.inputTokens).toBe(5);
      f.app.assertNoErrors();
    },
  );

  it("public idle manual compaction emits consecutive distinct operations despite old duplicates", async () => {
    const f = await manualFixture();
    for (const native of ["manual-1", "manual-2"]) {
      await f.compact();
      f.app.startsTurn({ threadId: "thread-1", turnId: native });
      await tick();
      if (native === "manual-2") {
        f.item("manual-1", true);
        f.send("thread/compacted", { threadId: "thread-1", turnId: "manual-1" });
      }
      f.item(native);
      f.item(native, true);
      await f.finish(native);
    }
    expect(compactionRows(f.events).map((event) => event.turnId)).toEqual([
      "manual-1",
      "manual-1",
      "manual-2",
      "manual-2",
    ]);
    expect(f.samples()).toEqual([]);
    expect(f.app.requests().filter(isTurnStart)).toHaveLength(0);
  });

  it("public manual compaction rejects arbitrary explicit items without native launch evidence", async () => {
    const f = await manualFixture();
    await f.compact();
    const boundary = f.events.length;
    f.item("unknown-A");
    f.item("unknown-A", true);
    f.send("thread/compacted", { threadId: "thread-1", turnId: "unknown-A" });
    await tick();
    expect(f.events.slice(boundary)).toEqual([]);
    f.app.startsTurn({ threadId: "thread-1", turnId: "manual-B" });
    await tick();
    f.item("manual-B");
    f.item("manual-B", true);
    await tick();
    expect(compactionRows(f.events)).toHaveLength(2);
  });

  it.each(["ack", "reject"] as const)(
    "delayed manual A %s and native completion cannot mutate foreground B or its delta",
    async (outcome) => {
      let resolveCompact!: (value: unknown) => void;
      const f = await manualFixture({
        "thread/compact/start": () =>
          new Promise((resolve) => {
            resolveCompact = resolve;
          }),
      });
      const compact = f.compact();
      await f.app.waitForRequest("thread/compact/start");
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-A" });
      await tick();
      f.item("manual-A");
      await tick();
      const b = await f.start("native-B");
      await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B" });
      const boundary = f.events.length;
      resolveCompact(
        outcome === "ack" ? {} : { __jsonRpcError: { message: "late manual rejection" } },
      );
      await compact;
      f.item("manual-A", true);
      f.send("thread/compacted", { threadId: "thread-1", turnId: "manual-A" });
      await f.finish("manual-A");
      expect(f.events.slice(boundary)).toEqual([]);
      await expect(f.session.startTurn("B remains busy")).rejects.toThrow("already active");
      await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B" });
      await f.finish("native-B");
      expect((await record(await ledger(), "B", b, f.events)).usage?.inputTokens).toBe(5);
    },
  );

  it.each(["ack", "reject"] as const)(
    "late manual A %s cannot finish B's own automatic compaction waiter",
    async (outcome) => {
      let resolveManual!: (value: unknown) => void;
      let compacts = 0;
      let starts = 0;
      const f = await manualFixture({
        "thread/compact/start": () =>
          ++compacts === 1
            ? new Promise((resolve) => {
                resolveManual = resolve;
              })
            : {},
        "turn/start": () => ({ turn: { id: ++starts === 1 ? "native-B" : "native-B-next" } }),
      });
      const manual = f.compact();
      await f.app.waitForRequest("thread/compact/start");
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-A" });
      await tick();
      await f.start("native-B");
      await f.finish("native-B", "failed", "max_output_tokens");
      resolveManual(outcome === "ack" ? {} : { __jsonRpcError: { message: "late A" } });
      await manual;
      const boundary = f.events.length;
      f.item("manual-A");
      f.item("manual-A", true);
      f.send("thread/compacted", { threadId: "thread-1", turnId: "manual-A" });
      await f.finish("manual-A");
      expect(f.events.slice(boundary)).toEqual([]);
      expect(starts).toBe(1);
      f.send("thread/compacted", { threadId: "thread-1", turnId: "native-B" });
      await expect.poll(() => starts).toBe(2);
      await f.finish("native-B-next");
    },
  );

  it.each(["unresolved", "late-response"] as const)(
    "public manual compaction fails closed on an earlier %s foreground launch",
    async (response) => {
      const f = await staleRecoveryResponse();
      await f.session.interrupt();
      await f.session
        .tryHandleOutOfBand("/compact")!
        .run({ emit: (event) => f.events.push(event) });
      const boundary = f.events.length;
      if (response === "late-response") {
        f.resolveRecovery({ turn: { id: "unknown-A" } });
        await tick();
      }
      f.app.startsTurn({ threadId: "thread-1", turnId: "unknown-A" });
      for (const method of ["item/started", "item/completed"])
        f.send(method, {
          threadId: "thread-1",
          turnId: "unknown-A",
          item: { type: "contextCompaction", id: "unknown-A-item" },
        });
      await tick();
      expect(f.events.slice(boundary)).toEqual([]);
      expect(f.samples()).toEqual([]);
      f.resolveRecovery({});
    },
  );

  it.each(["interrupt", "close", "reacquire"] as const)(
    "public manual operation becomes inert after %s",
    async (action) => {
      let resolveManual!: (value: unknown) => void;
      const f = await manualFixture({
        "thread/compact/start": () =>
          new Promise((resolve) => {
            resolveManual = resolve;
          }),
        "turn/interrupt": () => ({}),
        "thread/rollback": () => ({ thread: { id: "thread-1", turns: [] } }),
      });
      if (action === "reacquire") {
        await f.start("prior-A");
        f.send("item/started", {
          threadId: "thread-1",
          turnId: "prior-A",
          item: { id: "user-A", type: "userMessage", content: [{ type: "text", text: "A" }] },
        });
        await f.finish("prior-A");
      }
      const manual = f.compact();
      await f.app.waitForRequest("thread/compact/start");
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-A" });
      await tick();
      if (action === "interrupt") await f.session.interrupt();
      else if (action === "close") await f.session.close();
      else {
        // Reversion is the public same-client reacquisition path.
        await f.session.revertConversation({ messageId: "user-A" });
        expect(
          f.app.requests().filter((request) => request.method === "thread/rollback"),
        ).toHaveLength(1);
      }
      const boundary = f.events.length;
      resolveManual({});
      await manual;
      f.item("manual-A");
      f.item("manual-A", true);
      await f.finish("manual-A");
      expect(f.events.slice(boundary)).toEqual([]);
      expect(f.samples()).toEqual([]);
    },
  );

  it("completed public manual compaction ignores its delayed RPC rejection", async () => {
    let resolveManual!: (value: unknown) => void;
    const f = await manualFixture({
      "thread/compact/start": () =>
        new Promise((resolve) => {
          resolveManual = resolve;
        }),
    });
    const manual = f.compact();
    await f.app.waitForRequest("thread/compact/start");
    f.app.startsTurn({ threadId: "thread-1", turnId: "manual-A" });
    await tick();
    f.item("manual-A");
    f.item("manual-A", true);
    await f.finish("manual-A");
    const boundary = f.events.length;
    resolveManual({ __jsonRpcError: { message: "late rejection after native completion" } });
    await manual;
    expect(f.events.slice(boundary)).toEqual([]);
    expect(compactionRows(f.events)).toHaveLength(2);
  });

  it.each(["successful", "already-idle"] as const)(
    "late public manual interrupt %s cannot cancel a consecutive manual B operation",
    async (outcome) => {
      let resolveInterrupt!: (value: unknown) => void;
      const f = await manualFixture({
        "turn/interrupt": () =>
          new Promise((resolve) => {
            resolveInterrupt = resolve;
          }),
      });
      await f.compact();
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-A" });
      await tick();
      const interrupt = f.session.interrupt();
      await f.app.waitForRequest("turn/interrupt");
      await f.compact();
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-B" });
      await tick();
      resolveInterrupt(
        outcome === "successful"
          ? {}
          : {
              __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
            },
      );
      await interrupt;
      const boundary = f.events.length;
      f.item("manual-A", true);
      await f.finish("manual-A");
      expect(f.events.slice(boundary)).toEqual([]);
      f.item("manual-B");
      f.item("manual-B", true);
      await f.finish("manual-B");
      expect(compactionRows(f.events)).toEqual([
        expect.objectContaining({
          turnId: "manual-B",
          item: { type: "compaction", status: "loading", trigger: "manual" },
        }),
        expect.objectContaining({
          turnId: "manual-B",
          item: { type: "compaction", status: "completed", trigger: "manual" },
        }),
      ]);
    },
  );

  it("unidentified canceled manual launch cannot donate a native ID to another manual launch", async () => {
    const f = await manualFixture();
    await f.compact();
    await f.session.interrupt();
    await f.compact();
    const boundary = f.events.length;
    f.app.startsTurn({ threadId: "thread-1", turnId: "unresolved-manual-A" });
    f.item("unresolved-manual-A");
    f.item("unresolved-manual-A", true);
    await f.finish("unresolved-manual-A");
    expect(f.events.slice(boundary)).toEqual([]);
    expect(f.samples()).toEqual([]);
  });

  it("manual paired completion retention expires without admitting retired IDs or blocking distinct B", async () => {
    const clock = vi.spyOn(Date, "now");
    const now = Date.now();
    clock.mockReturnValue(now);
    try {
      const f = await manualFixture();
      await f.compact();
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-A" });
      await tick();
      f.item("manual-A", true);
      await f.finish("manual-A");
      clock.mockReturnValue(now + 60_001);
      await f.compact();
      const boundary = f.events.length;
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-A" });
      f.item("manual-A", true);
      await f.finish("manual-A");
      expect(f.events.slice(boundary)).toEqual([]);
      f.app.startsTurn({ threadId: "thread-1", turnId: "manual-B" });
      await tick();
      f.item("manual-B", true);
      await f.finish("manual-B");
      expect(compactionRows(f.events).map((event) => event.turnId)).toEqual([
        "manual-A",
        "manual-B",
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  it("manual native evidence count limit fails closed without fabricating billing", async () => {
    const f = await manualFixture();
    for (let index = 0; index < 128; index++) {
      const native = `manual-${index}`;
      await f.compact();
      f.app.startsTurn({ threadId: "thread-1", turnId: native });
      f.item(native, true);
      await f.finish(native);
    }
    await f.compact();
    const boundary = f.events.length;
    f.app.startsTurn({ threadId: "thread-1", turnId: "manual-over-limit" });
    f.item("manual-over-limit", true);
    await tick();
    expect(f.events.slice(boundary)).toEqual([]);
    expect(compactionRows(f.events)).toHaveLength(128);
    expect(f.samples()).toEqual([]);
  });

  it("public manual launch on a reacquired client cannot inherit the old unresolved client's packets", async () => {
    let resolveOld!: (value: unknown) => void;
    const oldApp = createFakeCodexAppServer({
      "thread/compact/start": () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    });
    const newApp = createFakeCodexAppServer({
      "thread/loaded/list": () => ({ data: ["thread-1"] }),
      "thread/compact/start": () => ({}),
    });
    let spawns = 0;
    const session = new CodexAppServerAgentSession(
      createConfig(),
      null,
      createTestLogger(),
      async () => (++spawns === 1 ? oldApp.child : newApp.child),
    );
    cleanups.push(() => session.close());
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    const compact = () =>
      session.tryHandleOutOfBand("/compact")!.run({ emit: (event) => events.push(event) });
    const oldRun = compact();
    await oldApp.waitForRequest("thread/compact/start");
    oldApp.disconnect();
    await oldRun;
    await session.connect();
    await compact();
    const boundary = events.length;
    resolveOld({});
    oldApp.startsTurn({ threadId: "thread-1", turnId: "manual-old" });
    for (const method of ["item/started", "item/completed"])
      oldApp.child.stdout.write(
        `${JSON.stringify({
          method,
          params: {
            threadId: "thread-1",
            turnId: "manual-old",
            item: { type: "contextCompaction", id: "old-item" },
          },
        })}\n`,
      );
    await tick();
    expect(events.slice(boundary)).toEqual([]);
    newApp.startsTurn({ threadId: "thread-1", turnId: "manual-new" });
    newApp.child.stdout.write(
      `${JSON.stringify({
        method: "item/completed",
        params: {
          threadId: "thread-1",
          turnId: "manual-new",
          item: { type: "contextCompaction", id: "new-item" },
        },
      })}\n`,
    );
    await tick();
    expect(compactionRows(events)).toEqual([
      expect.objectContaining({
        turnId: "manual-new",
        item: { type: "compaction", status: "completed", trigger: "manual" },
      }),
    ]);
    expect(events.filter((event) => "accountingSample" in event && event.accountingSample)).toEqual(
      [],
    );
    oldApp.assertNoErrors();
    newApp.assertNoErrors();
  });

  it("successful public interrupt cancels recovery before any terminal notification", async () => {
    let starts = 0;
    const f = await setup(false, {
      "thread/compact/start": () => ({}),
      "turn/start": () => ({ turn: { id: ++starts === 1 ? "native-A" : "native-A-recovery" } }),
      "turn/interrupt": () => ({}),
    });
    await f.start("native-A");
    await f.finish("native-A", "failed", "max_output_tokens");
    await f.app.waitForRequest("thread/compact/start");
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-A-idle" });
    await tick();
    await f.session.interrupt();
    const boundary = f.events.length;
    f.send("thread/compacted", { threadId: "thread-1", turnId: "native-A" });
    await tick();
    await tick();
    expect(starts).toBe(1);
    expect(f.events.slice(boundary)).toEqual([]);
  });

  it.each(["successful", "already-idle"] as const)(
    "late %s public interrupt response from A cannot clear B or its new recovery waiter",
    async (outcome) => {
      let starts = 0;
      let resolveInterrupt!: (value: unknown) => void;
      const f = await setup(false, {
        "thread/compact/start": () => ({}),
        "turn/start": () => ({
          turn: { id: ["native-A", "native-B", "native-B-recovery"][starts++] },
        }),
        "turn/interrupt": () =>
          new Promise((resolve) => {
            resolveInterrupt = resolve;
          }),
      });
      await f.start("native-A");
      await f.finish("native-A", "failed", "max_output_tokens");
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-A-idle" });
      await tick();
      const interrupt = f.session.interrupt();
      await f.app.waitForRequest("turn/interrupt");
      await f.finish("native-A-idle", "interrupted");
      const b = await f.start("native-B");
      await f.finish("native-B", "failed", "max_output_tokens");
      expect(f.app.requests().filter((r) => r.method === "thread/compact/start")).toHaveLength(2);
      const boundary = f.events.length;
      resolveInterrupt(
        outcome === "successful"
          ? {}
          : {
              __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
            },
      );
      await interrupt;
      await tick();
      expect(f.events.slice(boundary)).toEqual([]);
      expect(starts).toBe(2);
      await expect(f.session.startTurn("B is still active")).rejects.toThrow("already active");
      f.send("thread/compacted", { threadId: "thread-1", turnId: "native-B" });
      await expect.poll(() => starts).toBe(3);
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-B-recovery" });
      await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B-recovery" });
      await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B-recovery" });
      await f.finish("native-B-recovery");
      expect(f.terminal()).toMatchObject({ type: "turn_completed", turnId: b });
      expect((await record(await ledger(), "B", b, f.events)).usage?.inputTokens).toBe(5);
    },
  );

  it("unrelated rejected public interrupt preserves the owning recovery", async () => {
    let starts = 0;
    const f = await setup(false, {
      "thread/compact/start": () => ({}),
      "turn/start": () => ({ turn: { id: ++starts === 1 ? "native-A" : "native-A-recovery" } }),
      "turn/interrupt": () => ({ __jsonRpcError: { code: -32000, message: "permission denied" } }),
    });
    const a = await f.start("native-A");
    await f.finish("native-A", "failed", "max_output_tokens");
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-A-idle" });
    await tick();
    await expect(f.session.interrupt()).rejects.toThrow("permission denied");
    expect(starts).toBe(1);
    f.send("thread/compacted", { threadId: "thread-1", turnId: "native-A" });
    await expect.poll(() => starts).toBe(2);
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-A-recovery" });
    await f.finish("native-A-recovery");
    expect(f.terminal()).toMatchObject({ type: "turn_completed", turnId: a });
  });

  async function consecutiveRecoveryFixture(handlers = {}) {
    let starts = 0;
    let compacts = 0;
    const f = await setup(false, {
      "turn/start": () => ({ turn: { id: `native-${++starts}` } }),
      "thread/compact/start": () => {
        compacts++;
        return {};
      },
      ...handlers,
    });
    const item = (native: string, completed = false, id = `compact-${native}`) =>
      f.send(completed ? "item/completed" : "item/started", {
        threadId: "thread-1",
        turnId: native,
        item: { type: "contextCompaction", id },
      });
    return { ...f, item, starts: () => starts, compacts: () => compacts };
  }

  it.each(["notification", "item"] as const)(
    "a delayed explicit %s from recovery 1 cannot complete recovery 2 of the same logical turn",
    async (channel) => {
      const f = await consecutiveRecoveryFixture();
      const logical = await f.start();
      await f.usage(tokens(10, { cacheWriteInputTokens: 2 }));
      await f.finish("native-1", "failed", "max_output_tokens");
      await expect.poll(f.compacts).toBe(1);
      f.item("native-1");
      f.item("native-1", true);
      await expect.poll(f.starts).toBe(2);
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-2" });
      await f.usage(
        tokens(100, {
          outputTokens: 10,
          cachedInputTokens: 5,
          cacheWriteInputTokens: 3,
        }),
        { threadId: "thread-1", turnId: "native-2" },
      );
      await f.finish("native-2", "failed", "max_output_tokens");
      await expect.poll(f.compacts).toBe(2);
      const boundary = f.events.length;
      if (channel === "notification")
        f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
      else f.item("native-1", true);
      await tick();
      await tick();
      expect(f.starts(), "old native-1 completion must not release native-2's waiter").toBe(2);
      expect(f.events.slice(boundary)).toEqual([]);
      f.item("native-2");
      f.item("native-2", true);
      await expect.poll(f.starts).toBe(3);
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-3" });
      await f.usage(
        tokens(200, {
          outputTokens: 20,
          cachedInputTokens: 9,
          cacheWriteInputTokens: 4,
        }),
        { threadId: "thread-1", turnId: "native-3" },
      );
      await f.usage(
        tokens(205, {
          outputTokens: 22,
          cachedInputTokens: 10,
          cacheWriteInputTokens: 5,
        }),
        { threadId: "thread-1", turnId: "native-3" },
      );
      await f.finish("native-3");
      expect(f.events.filter((event) => event.type === "turn_completed")).toEqual([
        expect.objectContaining({ turnId: logical }),
      ]);
      expect(
        compactionRows(f.events).filter(
          (event) =>
            event.type === "timeline" &&
            event.item.type === "compaction" &&
            event.item.status === "completed",
        ),
      ).toHaveLength(2);
      const row = await record(await ledger(), "consecutive", logical, [
        f.terminal(),
        f.terminal(),
      ]);
      expect(row.usage).toMatchObject({
        inputTokens: 15,
        outputTokens: 6,
        cachedInputTokens: 4,
        cachedWriteTokens: 3,
      });
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
      f.app.assertNoErrors();
    },
  );

  it.each(["before-response", "after-response"] as const)(
    "genuine consecutive recovery owns native starts %s and finishes one logical turn",
    async (arrival) => {
      let starts = 0;
      let accept!: (value: unknown) => void;
      const f = await consecutiveRecoveryFixture({
        "turn/start": () =>
          ++starts === 2
            ? new Promise((resolve) => {
                accept = resolve;
              })
            : { turn: { id: `native-${starts}` } },
      });
      const logical = await f.start();
      await f.finish("native-1", "failed", "max_output_tokens");
      f.item("native-1");
      f.item("native-1", true);
      await expect.poll(() => starts).toBe(2);
      const failSecond = () => {
        f.app.startsTurn({ threadId: "thread-1", turnId: "native-2" });
        f.send("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-2", status: "failed", error: { message: "max_output_tokens" } },
        });
      };
      if (arrival === "before-response") {
        failSecond();
        await tick();
        expect(f.compacts()).toBe(1);
      }
      accept({ turn: { id: "native-2" } });
      await tick();
      if (arrival === "after-response") failSecond();
      await expect.poll(f.compacts).toBe(2);
      expect(starts).toBe(2);
      f.item("native-2");
      f.item("native-2", true);
      await expect.poll(() => starts).toBe(3);
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-3" });
      await f.finish("native-3");
      expect(f.events.filter((event) => event.type === "turn_completed")).toEqual([
        expect.objectContaining({ turnId: logical }),
      ]);
      expect(compactionRows(f.events)).toHaveLength(4);
      f.app.assertNoErrors();
    },
  );

  it.each(["pending", "accepted"] as const)(
    "continuation %s retires old native compaction authority without breaking owned deltas",
    async (phase) => {
      let starts = 0;
      let accept!: (value: unknown) => void;
      const f = await consecutiveRecoveryFixture({
        "turn/start": () =>
          ++starts === 2
            ? new Promise((resolve) => {
                accept = resolve;
              })
            : { turn: { id: `native-${starts}` } },
      });
      const logical = await f.start();
      await f.finish("native-1", "failed", "max_output_tokens");
      f.item("native-1");
      f.item("native-1", true);
      await expect.poll(() => starts).toBe(2);
      if (phase === "accepted") {
        accept({ turn: { id: "native-2" } });
        await tick();
        await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-2" });
      }
      const boundary = f.events.length;
      f.item("native-1", false, "late-native-1-compaction");
      f.item("native-1", true, "late-native-1-compaction");
      f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
      await tick();
      expect(f.events.slice(boundary)).toEqual([]);
      if (phase === "pending") {
        accept({ turn: { id: "native-2" } });
        await tick();
        await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-2" });
      }
      await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-2" });
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-2" });
      await f.finish("native-2");
      expect(starts).toBe(2);
      expect(
        (await record(await ledger(), "continuation", logical, f.events)).usage?.inputTokens,
      ).toBe(5);
      f.app.assertNoErrors();
    },
  );

  it.each(["rejection", "timeout"] as const)(
    "recovery 2 waits past stale packets until its own %s advances the native operation",
    async (outcome) => {
      let compacts = 0;
      let reject!: (error: Error) => void;
      const f = await consecutiveRecoveryFixture({
        "thread/compact/start": () =>
          ++compacts === 2
            ? new Promise((_, fail) => {
                reject = fail;
              })
            : {},
      });
      const logical = await f.start();
      await f.finish("native-1", "failed", "max_output_tokens");
      f.item("native-1");
      f.item("native-1", true);
      await expect.poll(f.starts).toBe(2);
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-2" });
      vi.useFakeTimers();
      try {
        f.send("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-2", status: "failed", error: { message: "max_output_tokens" } },
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(compacts).toBe(2);
        f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
        f.item("native-1", true);
        await vi.advanceTimersByTimeAsync(0);
        expect(f.starts()).toBe(2);
        if (outcome === "rejection") {
          reject(new Error("own second compaction rejected"));
          await vi.advanceTimersByTimeAsync(0);
        } else {
          await vi.advanceTimersByTimeAsync(179_999);
          expect(f.starts()).toBe(2);
          await vi.advanceTimersByTimeAsync(1);
        }
        expect(f.starts()).toBe(3);
        f.app.startsTurn({ threadId: "thread-1", turnId: "native-3" });
        f.send("turn/completed", {
          threadId: "thread-1",
          turn: { id: "native-3", status: "completed" },
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(f.events.filter((event) => event.type === "turn_completed")).toEqual([
          expect.objectContaining({ turnId: logical }),
        ]);
        expect(vi.getTimerCount()).toBe(0);
        f.app.assertNoErrors();
      } finally {
        await f.session.close();
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  it.each(["item-first", "notification-first"] as const)(
    "current native automatic compactions retain same-operation paired dedupe: %s",
    async (order) => {
      const f = await consecutiveRecoveryFixture();
      const logical = await f.start();
      await f.usage();
      for (const id of ["intra-turn-1", "intra-turn-2"]) {
        f.item("native-1", false, id);
        const notification = () =>
          f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
        if (order === "notification-first") notification();
        f.item("native-1", true, id);
        if (order === "item-first") notification();
        await tick();
      }
      expect(compactionRows(f.events)).toEqual([
        expect.objectContaining({
          turnId: logical,
          item: { type: "compaction", status: "loading" },
        }),
        expect.objectContaining({
          turnId: logical,
          item: { type: "compaction", status: "completed" },
        }),
        expect.objectContaining({
          turnId: logical,
          item: { type: "compaction", status: "loading" },
        }),
        expect.objectContaining({
          turnId: logical,
          item: { type: "compaction", status: "completed" },
        }),
      ]);
      await f.usage(tokens(100));
      await f.usage(tokens(105));
      await f.finish();
      expect(f.starts()).toBe(1);
      expect(f.compacts()).toBe(0);
      expect(
        (await record(await ledger(), "intra-turn", logical, [f.terminal()])).usage?.inputTokens,
      ).toBe(15);
      f.app.assertNoErrors();
    },
  );

  async function staleRecoveryResponse(rejectCompaction = false) {
    let starts = 0;
    let compactions = 0;
    let resolveRecovery!: (value: unknown) => void;
    let rejectB!: (error: Error) => void;
    const f = await setup(false, {
      "thread/compact/start": () => {
        if (++compactions === 2 && rejectCompaction)
          return new Promise((_, reject) => {
            rejectB = reject;
          });
        return {};
      },
      "turn/start": () => {
        if (++starts === 2)
          return new Promise((resolve) => {
            resolveRecovery = resolve;
          });
        return { turn: { id: ["native-A", "", "native-B", "native-B-recovery"][starts - 1] } };
      },
      "turn/interrupt": () => ({
        __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
      }),
    });
    await f.start("native-A");
    await f.finish("native-A", "failed", "max_output_tokens");
    f.send("thread/compacted", { threadId: "thread-1", turnId: "native-A" });
    await expect.poll(() => starts).toBe(2);
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-A-idle" });
    await tick();
    await f.session.interrupt();
    const b = await f.start("native-B");
    return {
      ...f,
      b,
      starts: () => starts,
      resolveRecovery,
      rejectB: () => rejectB(new Error("owned B compaction rejection")),
    };
  }

  it.each(["notification", "item"] as const)(
    "stale A response explicit compaction %s cannot invalidate B's owned delta",
    async (kind) => {
      const f = await staleRecoveryResponse();
      await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B" });
      f.resolveRecovery({ turn: { id: "native-A-recovery" } });
      await tick();
      const boundary = f.events.length;
      if (kind === "notification")
        f.send("thread/compacted", { threadId: "thread-1", turnId: "native-A-recovery" });
      else {
        const params = {
          threadId: "thread-1",
          turnId: "native-A-recovery",
          item: { type: "contextCompaction", id: "A-recovery-compaction" },
        };
        f.send("item/started", params);
        f.send("item/completed", params);
      }
      await tick();
      const afterStale = f.events.slice(boundary);
      await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B" });
      await f.finish("native-B");
      const row = await record(await ledger(), "B", f.b, f.events);
      expect(row.usage?.inputTokens).toBe(5);
      expect(afterStale).toEqual([]);
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
      expect(f.terminal()).toMatchObject({ type: "turn_completed", turnId: f.b });
    },
  );

  it.each(["completed", "rejected"] as const)(
    "stale A response explicit ID cannot finish B waiter before its own %s compaction",
    async (completion) => {
      const f = await staleRecoveryResponse(completion === "rejected");
      await f.finish("native-B", "failed", "max_output_tokens");
      const compactions = f.app.requests().filter((r) => r.method === "thread/compact/start");
      expect(compactions).toHaveLength(2);
      f.resolveRecovery({ turn: { id: "native-A-recovery" } });
      await tick();
      const boundary = f.events.length;
      f.send("thread/compacted", { threadId: "thread-1", turnId: "native-A-recovery" });
      await tick();
      await tick();
      expect(f.starts()).toBe(3);
      expect(f.events.slice(boundary)).toEqual([]);
      if (completion === "completed")
        f.send("thread/compacted", { threadId: "thread-1", turnId: "native-B" });
      else f.rejectB();
      await expect.poll(f.starts).toBe(4);
    },
  );

  it.each(["rejected", "successful"] as const)(
    "stale %s recovery response cannot settle response-owned successor B",
    async (outcome) => {
      let starts = 0;
      let resolveRecovery!: (value: unknown) => void;
      let rejectRecovery!: (error: Error) => void;
      const f = await setup(false, {
        "thread/compact/start": () => ({}),
        "turn/start": () => {
          if (++starts === 2)
            return new Promise((resolve, reject) => {
              resolveRecovery = resolve;
              rejectRecovery = reject;
            });
          return { turn: { id: starts === 1 ? "native-A" : "native-B" } };
        },
        "turn/interrupt": () => ({
          __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
        }),
      });
      await f.start("native-A");
      await f.usage(tokens(10), { threadId: "thread-1", turnId: "native-A" });
      await f.finish("native-A", "failed", "max_output_tokens");
      await f.app.waitForRequest("thread/compact/start");
      f.send("thread/compacted", { threadId: "thread-1", turnId: "native-A" });
      await expect.poll(() => starts).toBe(2);
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-A-recovery" });
      await tick();
      await f.session.interrupt();
      const b = await f.session.startTurn("B");
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-B" });
      await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B" });
      f.app.startsCompaction({ threadId: "thread-1", itemId: "B-compaction" });
      const boundary = f.events.length;
      if (outcome === "rejected") rejectRecovery(new Error("late A recovery rejection"));
      else resolveRecovery({ turn: { id: "native-A-recovery" } });
      await tick();
      await tick();
      expect(f.events.slice(boundary)).toEqual([]);
      await expect(f.session.startTurn("must still be busy")).rejects.toThrow("already active");
      await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B" });
      await f.finish("native-B");
      expect(f.terminal()).toMatchObject({
        type: "turn_completed",
        turnId: b.turnId,
        accountingSample: { turnId: b.turnId },
      });
      const row = await record(await ledger(), "B", b.turnId, f.events);
      expect(row.usage?.inputTokens).toBe(5);
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    },
  );

  it.each(["notification", "item", "rejection"] as const)(
    "stale recovery compaction %s cannot launch A or settle B compaction",
    async (completion) => {
      let starts = 0;
      let rejectCompaction!: (error: Error) => void;
      const f = await setup(false, {
        "thread/compact/start": () =>
          completion === "rejection"
            ? new Promise((_, reject) => {
                rejectCompaction = reject;
              })
            : {},
        "turn/start": () => {
          starts++;
          const id = ["native-A", "native-B"][starts - 1] ?? "stale-A";
          return { turn: { id } };
        },
        "turn/interrupt": () => ({
          __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
        }),
      });
      await f.start("native-A");
      await f.finish("native-A", "failed", "max_output_tokens");
      await f.app.waitForRequest("thread/compact/start");
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-A-idle" });
      await tick();
      await f.session.interrupt();
      const b = await f.session.startTurn("B");
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-B" });
      await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B" });
      f.app.startsCompaction({ threadId: "thread-1", itemId: "B-compaction" });
      const boundary = f.events.length;
      if (completion === "rejection") rejectCompaction(new Error("late A compaction rejection"));
      else if (completion === "notification")
        f.send("thread/compacted", { threadId: "thread-1", turnId: "native-A" });
      else
        f.send("item/completed", {
          threadId: "thread-1",
          turnId: "native-A",
          item: { type: "contextCompaction", id: "A-compaction" },
        });
      await tick();
      await tick();
      expect(starts).toBe(2);
      expect(f.events.slice(boundary)).toEqual([]);
      await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B" });
      await f.finish("native-B");
      const row = await record(await ledger(), "B", b.turnId, f.events);
      expect(row.usage?.inputTokens).toBe(5);
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    },
  );

  it("displaced recovery transport cannot complete compaction in a new acquisition", async () => {
    let rejectCompaction!: (error: Error) => void;
    const old = createFakeCodexAppServer({
      "thread/loaded/list": () => ({ data: ["thread-1"] }),
      "thread/compact/start": () =>
        new Promise((_, reject) => {
          rejectCompaction = reject;
        }),
      "turn/start": () => ({ turn: { id: "native-A" } }),
      "turn/interrupt": () => ({
        __jsonRpcError: { code: -32600, message: "no active turn to interrupt" },
      }),
    });
    const replacement = createFakeCodexAppServer({
      "thread/loaded/list": () => ({ data: ["thread-1"] }),
      "turn/start": () => ({ turn: { id: "native-B" } }),
    });
    const children = [old.child, replacement.child];
    const session = new CodexAppServerAgentSession(
      createConfig(),
      null,
      createTestLogger(),
      async () => children.shift()!,
    );
    cleanups.push(() => session.close());
    const events: AgentStreamEvent[] = [];
    session.subscribe((event) => events.push(event));
    const send = (app: typeof old, method: string, params: unknown) =>
      app.child.stdout.write(`${JSON.stringify({ method, params })}\n`);
    await session.startTurn("A");
    old.startsTurn({ threadId: "thread-1", turnId: "native-A" });
    send(old, "turn/completed", {
      threadId: "thread-1",
      turn: { id: "native-A", status: "failed", error: { message: "max_output_tokens" } },
    });
    await old.waitForRequest("thread/compact/start");
    old.startsTurn({ threadId: "thread-1", turnId: "native-A-idle" });
    await tick();
    await session.interrupt();
    old.disconnect();
    await tick();
    const b = await session.startTurn("B");
    replacement.startsTurn({ threadId: "thread-1", turnId: "native-B" });
    send(replacement, "thread/tokenUsage/updated", {
      threadId: "thread-1",
      turnId: "native-B",
      tokenUsage: tokens(100),
    });
    await tick();
    replacement.startsCompaction({ threadId: "thread-1", itemId: "B-compaction" });
    const boundary = events.length;
    rejectCompaction(new Error("displaced A compaction"));
    send(old, "thread/compacted", { threadId: "thread-1", turnId: "native-A" });
    await tick();
    await tick();
    expect(events.slice(boundary)).toEqual([]);
    expect(replacement.requests().filter(isTurnStart)).toHaveLength(1);
    send(replacement, "thread/tokenUsage/updated", {
      threadId: "thread-1",
      turnId: "native-B",
      tokenUsage: tokens(105),
    });
    replacement.completeTurn();
    await tick();
    const row = await record(await ledger(), "B", b.turnId, events);
    expect(row.usage?.inputTokens).toBe(5);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("closed recovery compaction cannot launch a continuation", async () => {
    const f = await setup(false, { "thread/compact/start": () => ({}) });
    await f.start();
    await f.finish("native-1", "failed", "max_output_tokens");
    await f.app.waitForRequest("thread/compact/start");
    await f.session.close();
    f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
    await tick();
    expect(f.app.requests().filter(isTurnStart)).toHaveLength(1);
    await expect(f.session.connect()).rejects.toThrow("session is closed");
  });

  it.each(["completed", "rejected"] as const)(
    "an owning interrupt cancels A waiter and B retains its own %s compaction recovery",
    async (completion) => {
      let starts = 0;
      let compactions = 0;
      let rejectCompaction!: (error: Error) => void;
      const f = await setup(false, {
        "thread/compact/start": () => {
          compactions++;
          if (compactions === 2 && completion === "rejected")
            return new Promise((_, reject) => {
              rejectCompaction = reject;
            });
          return {};
        },
        "turn/start": () => ({
          turn: { id: ["native-A", "native-B", "native-B-recovery"][starts++] },
        }),
        "turn/interrupt": () => {
          f.send("turn/completed", {
            threadId: "thread-1",
            turn: { id: "native-A-idle", status: "interrupted", error: null },
          });
          return {};
        },
      });
      await f.start("native-A");
      await f.finish("native-A", "failed", "max_output_tokens");
      await f.app.waitForRequest("thread/compact/start");
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-A-idle" });
      await tick();
      await f.session.interrupt();
      await expect.poll(() => f.terminal()?.type).toBe("turn_canceled");
      const b = await f.session.startTurn("B");
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-B" });
      await f.finish("native-B", "failed", "max_output_tokens");
      expect(compactions).toBe(2);
      expect(starts).toBe(2);
      if (completion === "rejected") rejectCompaction(new Error("owned B compaction rejection"));
      else f.send("thread/compacted", { threadId: "thread-1", turnId: "native-B" });
      await expect.poll(() => starts).toBe(3);
      f.app.startsTurn({ threadId: "thread-1", turnId: "native-B-recovery" });
      await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B-recovery" });
      await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B-recovery" });
      await f.finish("native-B-recovery");
      expect(f.terminal()).toMatchObject({
        type: "turn_completed",
        turnId: b.turnId,
        accountingSample: { turnId: b.turnId },
      });
      const row = await record(await ledger(), "B", b.turnId, f.events);
      expect(row.usage?.inputTokens).toBe(5);
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    },
  );

  it("actual Manager rejects late A terminals after the captured B response", async () => {
    let calls = 0;
    let accept!: (value: unknown) => void;
    const response = new Promise((resolve) => {
      accept = resolve;
    });
    const f = await setup(false, {
      "turn/start": async () => {
        if (++calls === 1) throw new Error("A failed before identification");
        return response;
      },
    });
    const m = await managedTerminalAccounting(f);
    await expect(m.manager.runAgent(m.agent.id, "A")).rejects.toThrow("A failed");
    const run = m.manager.runAgent(m.agent.id, "B").then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    await expect.poll(() => f.app.requests().filter(isTurnStart).length).toBe(2);
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-A" });
    await f.usage(tokens(9000), { threadId: "thread-1", turnId: "native-A" });
    accept({ turn: { id: "native-B" } });
    await expect
      .poll(async () => (await m.accounting.ledger.snapshot()).rows[1]?.turnId)
      .toBeTypeOf("string");
    await expect.poll(() => m.manager.getAgent(m.agent.id)?.lifecycle).toBe("running");
    await f.finish("native-A");
    expect(m.manager.getAgent(m.agent.id)?.lifecycle).toBe("running");
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-B" });
    await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B" });
    await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B" });
    await f.finish("native-B");
    expect(await run).toHaveProperty("result");
    await m.accounting.stop();
    const rows = (await new InvocationLedger(m.home).snapshot()).rows;
    expect(rows.map((row) => row.status)).toEqual(["failed", "completed"]);
    expect(rows[1]?.usage?.inputTokens).toBe(5);
    expect(rows[1]?.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it.each(["native-0", "native-unseen"])(
    "retired identity saturation rejects replay of %s through actual Provider and Manager",
    async (replayed) => {
      const f = await setup();
      for (let i = 0; i < 129; i++) {
        await f.start(`native-${i}`);
        await f.usage(tokens(i + 1), { threadId: "thread-1", turnId: `native-${i}` });
        await f.finish(`native-${i}`);
      }
      const m = await managedTerminalAccounting(f);
      const count = f.samples().length;
      const run = m.manager.runAgent(m.agent.id, "successor");
      await m.manager.waitForAgentRunStart(m.agent.id);
      f.app.startsTurn({ threadId: "thread-1", turnId: replayed });
      await f.usage(tokens(9000), { threadId: "thread-1", turnId: replayed });
      await f.finish(replayed);
      await expect(run).resolves.toMatchObject({ canceled: false });
      await m.accounting.stop();
      const row = (await new InvocationLedger(m.home).snapshot()).rows[0]!;
      expect(f.samples()).toHaveLength(count);
      expect(row.usage).toBeUndefined();
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    },
  );

  it("retired identity saturation retains response-owned successor differences with unknown prefix", async () => {
    let nextId: string | undefined;
    const f = await setup(false, {
      "turn/start": () => (nextId ? { turn: { id: nextId } } : {}),
    });
    for (let i = 0; i < 129; i++) {
      await f.start(`native-${i}`);
      await f.usage(tokens(i + 1), { threadId: "thread-1", turnId: `native-${i}` });
      await f.finish(`native-${i}`);
    }
    nextId = "native-successor";
    const m = await managedTerminalAccounting(f);
    const run = m.manager.runAgent(m.agent.id, "response-owned");
    await m.manager.waitForAgentRunStart(m.agent.id);
    f.app.startsTurn({ threadId: "thread-1", turnId: nextId });
    await f.usage(tokens(200), { threadId: "thread-1", turnId: nextId });
    await f.usage(tokens(205), { threadId: "thread-1", turnId: nextId });
    await f.finish(nextId);
    await run;
    await m.accounting.stop();
    const row = (await new InvocationLedger(m.home).snapshot()).rows[0]!;
    expect(row.usage?.inputTokens).toBe(5);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("actual Manager persists terminal-only auxiliary evidence after afterStart to a private ledger", async () => {
    const f = await setup();
    const m = await managedTerminalAccounting(f);
    const run = m.manager.runAgent(m.agent.id, "auxiliary-only");
    await f.app.waitForTurnStart();
    await m.manager.waitForAgentRunStart(m.agent.id);
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-1" });
    await f.usage({ total: { reasoningOutputTokens: 2, totalTokens: 14 } });
    await f.finish();
    await run;
    await m.accounting.stop();
    const row = (await new InvocationLedger(m.home).snapshot()).rows[0]!;
    expect(row.nativeAccounting?.auxiliaryObservations?.map((o) => [o.field, o.value])).toEqual([
      ["reasoningOutputTokens", 2],
      ["totalTokens", 14],
    ]);
    expect(row.status).toBe("completed");
    expect(row.usage).toBeUndefined();
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    expect((await stat(join(m.home, "usage", "invocations.json"))).mode & 0o777).toBe(0o600);
  });

  it("late unidentified failed launch notifications cannot claim a pending successor", async () => {
    let failed = false;
    let accept!: (value: unknown) => void;
    const response = new Promise((resolve) => {
      accept = resolve;
    });
    const f = await setup(false, {
      "turn/start": async () => {
        if (!failed) {
          failed = true;
          throw new Error("unidentified start failed");
        }
        return response;
      },
    });
    await expect(f.session.startTurn("A")).rejects.toThrow("unidentified start failed");
    const start = f.session.startTurn("B");
    await expect.poll(() => f.app.requests().filter(isTurnStart).length).toBe(2);
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-A" });
    await f.usage(tokens(9000), { threadId: "thread-1", turnId: "native-A" });
    expect(f.samples()).toHaveLength(0);
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-B" });
    await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-B" });
    await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-B" });
    accept({ turn: { id: "native-B" } });
    const { turnId } = await start;
    await f.finish("native-B");
    const row = await record(await ledger(), "successor", turnId, [f.terminal()]);
    expect(row.usage?.inputTokens).toBe(5);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    expect(
      f
        .samples()
        .flatMap((sample) => sample.observations)
        .some((o) => o.value === 9000),
    ).toBe(false);
  });

  it("buffers genuine native snapshots and completion until their request response identifies them", async () => {
    let accept!: (value: unknown) => void;
    const response = new Promise((resolve) => {
      accept = resolve;
    });
    const f = await setup(false, { "turn/start": () => response });
    const start = f.session.startTurn("before response");
    await f.app.waitForTurnStart();
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-1" });
    await f.usage();
    await f.finish();
    expect(f.samples()).toHaveLength(0);
    accept({ turn: { id: "native-1" } });
    const { turnId } = await start;
    const row = await record(await ledger(), "buffered", turnId, [f.terminal()]);
    expect(row.usage?.inputTokens).toBe(10);
    expect(row.nativeAccounting?.unknownCoverage).toBe(false);
  });

  it("an unidentified failed launch makes later notification-only ownership unproven", async () => {
    let fail = true;
    const f = await setup(false, {
      "turn/start": async () => {
        if (!fail) return {};
        fail = false;
        throw new Error("no native ID");
      },
    });
    await expect(f.session.startTurn("failed")).rejects.toThrow("no native ID");
    const turnId = await f.start("native-A");
    await f.usage(tokens(9000), { threadId: "thread-1", turnId: "native-A" });
    await f.finish("native-A");
    expect(f.samples()).toHaveLength(0);
    const row = await record(await ledger(), "unproven", turnId, [f.terminal()]);
    expect(row.usage).toBeUndefined();
  });

  it("uses total exclusively while preserving UI last/context usage and unknown cost", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage();
    await f.finish();
    const final = f.terminal();
    expect(final).toMatchObject({ type: "turn_completed", turnId, usage: toAgentUsage(tokens()) });
    expect("accountingSample" in final && final.accountingSample).toMatchObject({
      turnId,
      nativeSessionId: "thread-1",
      observations: expect.arrayContaining([
        expect.objectContaining({ field: "inputTokens", value: 10 }),
      ]),
    });
    const row = await record(await ledger(), "first", turnId, f.events);
    expect(row.usage).toEqual({ inputTokens: 10, outputTokens: 4, cachedInputTokens: 3 });
    expect(row.usage?.totalCostUsd).toBeUndefined();
  });

  it("counts two reliable turns and deduplicates repeated snapshots", async () => {
    const f = await setup();
    const store = await ledger();
    const first = await f.start();
    await f.usage();
    await f.usage();
    await f.finish();
    expect((await record(store, "first", first, f.events)).usage?.inputTokens).toBe(10);
    const second = await f.start("native-2");
    await f.usage(tokens(25, { outputTokens: 9, cachedInputTokens: 7 }), {
      threadId: "thread-1",
      turnId: "native-2",
    });
    await f.finish("native-2");
    expect((await record(store, "second", second, f.events)).usage).toEqual({
      inputTokens: 15,
      outputTokens: 5,
      cachedInputTokens: 4,
    });
    const matching = f.samples().filter((s) => s.turnId === first);
    expect(matching[0]).toEqual(matching[1]);
  });

  it("keeps the resumed prefix unknown and counts only later differences", async () => {
    const f = await setup(true);
    const turnId = await f.start();
    await f.usage(tokens(100));
    await f.usage(tokens(120, { outputTokens: 8, cachedInputTokens: 5 }));
    await f.finish();
    const row = await record(await ledger(), "resumed", turnId, f.events);
    expect(row.usage).toEqual({ inputTokens: 20, outputTokens: 4, cachedInputTokens: 2 });
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("does not fabricate absent cache writes but counts actual present zero and positive evidence", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage(tokens(0, { outputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0 }));
    await f.usage(tokens(10, { cacheWriteInputTokens: 2 }));
    await f.finish();
    const row = await record(await ledger(), "cache", turnId, f.events);
    expect(row.usage?.cachedWriteTokens).toBe(2);
    expect(f.samples()[0]?.observations.find((o) => o.field === "cachedWriteTokens")?.value).toBe(
      0,
    );
  });

  it("preserves native reasoning and total as auxiliary evidence without overlapping projection", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage(tokens(10, { reasoningOutputTokens: 1, totalTokens: 14 }));
    await f.finish();
    const sample = NativeUsageSampleSchema.parse(f.samples().at(-1));
    expect(sample).toMatchObject({
      auxiliaryObservations: expect.arrayContaining([
        expect.objectContaining({ field: "reasoningOutputTokens", value: 1 }),
        expect.objectContaining({ field: "totalTokens", value: 14 }),
      ]),
    });
    const row = await record(await ledger(), "aux", turnId, f.events);
    expect(row.usage).toEqual({ inputTokens: 10, outputTokens: 4, cachedInputTokens: 3 });
    expect(row.nativeAccounting).toMatchObject({ auxiliaryObservations: expect.any(Array) });
  });

  it("ignores child, foreign, missing IDs, and unknown native turn telemetry for baseline ownership", async () => {
    const f = await setup();
    const turnId = await f.start();
    for (const ids of [
      { threadId: "foreign", turnId: "native-1" },
      { threadId: "child", turnId: "native-1" },
      { threadId: "thread-1", turnId: "unknown" },
      { threadId: "thread-1" },
      { turnId: "native-1" },
    ])
      await f.usage(tokens(9000), ids as { threadId: string; turnId: string });
    expect(f.samples()).toHaveLength(0);
    await f.usage();
    await f.finish();
    expect((await record(await ledger(), "owned", turnId, f.events)).usage?.inputTokens).toBe(10);
  });

  it("does not adopt the UI fallback for usage before native turn identification", async () => {
    const f = await setup();
    const { turnId } = await f.session.startTurn("pending identity");
    await f.usage(tokens(9000), { threadId: "thread-1", turnId: "intruder" });
    expect(f.samples()).toHaveLength(0);
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-1" });
    await tick();
    await f.usage();
    await f.finish();
    expect((await record(await ledger(), "pending", turnId, f.events)).usage?.inputTokens).toBe(10);
  });

  it("never attaches an old native sample to the successor turn", async () => {
    const f = await setup();
    await f.start();
    await f.usage();
    await f.finish();
    const next = await f.start("native-2");
    const count = f.samples().length;
    await f.usage(tokens(9000));
    expect(f.samples()).toHaveLength(count);
    await f.usage(tokens(15), { threadId: "thread-1", turnId: "native-2" });
    await f.finish("native-2");
    const store = await ledger();
    expect((await record(store, "next", next, f.events)).usage?.inputTokens).toBe(5);
  });

  it.each(["failed", "interrupted"])("retains samples on %s terminal", async (status) => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage();
    await f.finish("native-1", status, "ordinary failure");
    expect(f.terminal()).toMatchObject({
      turnId,
      accountingSample: { turnId, observations: expect.any(Array) },
    });
  });

  it("never reuses previous latestUsage as final accounting when the new turn has no sample", async () => {
    const f = await setup();
    await f.start();
    await f.usage();
    await f.finish();
    const next = await f.start("native-2");
    await f.finish("native-2");
    expect(f.terminal()).toMatchObject({ turnId: next, usage: toAgentUsage(tokens()) });
    const final = f.terminal();
    expect("accountingSample" in final && final.accountingSample).toBeUndefined();
  });

  it("a missing or interrupted terminal breaks continuity without billing a successor gap", async () => {
    const f = await setup();
    const store = await ledger();
    const first = await f.start();
    await f.usage();
    await f.finish("native-1", "interrupted");
    await record(store, "first", first, f.events);
    const next = await f.start("native-2");
    await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-2" });
    await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-2" });
    await f.finish("native-2");
    const row = await record(store, "next", next, f.events);
    expect(row.usage?.inputTokens).toBe(5);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("keeps malformed fields absent, zero present, and incomplete coverage unknown", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage(
      tokens(0, { outputTokens: -1, cachedInputTokens: "3", cacheWriteInputTokens: null }),
    );
    await f.finish();
    const row = await record(await ledger(), "malformed", turnId, f.events);
    expect(row.usage).toEqual({ inputTokens: 0 });
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("context-only UI notifications do not poison otherwise complete native coverage", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage();
    await f.usage({ last: { totalTokens: 42 }, modelContextWindow: 1000 });
    await f.finish();
    const ui = f.events.findLast((e) => e.type === "usage_updated");
    expect(ui).toMatchObject({ accountingUsageKind: "context-only" });
    expect(
      (await record(await ledger(), "context", turnId, f.events)).nativeAccounting?.unknownCoverage,
    ).toBe(false);
  });

  it("does not refund prior contributions after a cumulative counter decrease", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage(tokens(100));
    await f.usage(tokens(5));
    await f.usage(tokens(8));
    await f.finish();
    const row = await record(await ledger(), "reset", turnId, f.events);
    expect(row.usage?.inputTokens).toBe(103);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("same native thread ID in a new runtime never proves a resumed zero baseline", async () => {
    const store = await ledger();
    const f = await setup();
    const first = await f.start();
    await f.usage();
    await f.finish();
    await record(store, "first", first, f.events);
    await f.session.close();
    const resumed = await setup(true);
    const next = await resumed.start("native-2");
    await resumed.usage(tokens(100), { threadId: "thread-1", turnId: "native-2" });
    await resumed.usage(tokens(105), { threadId: "thread-1", turnId: "native-2" });
    await resumed.finish("native-2");
    expect((await record(store, "resumed", next, resumed.events)).usage?.inputTokens).toBe(5);
  });

  it("spontaneous native compaction preserves prior work but starts an unknown counter segment", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage();
    f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
    await tick();
    await f.usage(tokens(100));
    await f.usage(tokens(105));
    await f.finish();
    const row = await record(await ledger(), "compacted", turnId, f.events);
    expect(row.usage?.inputTokens).toBe(15);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("canonical native compaction item completion also breaks counter continuity", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage();
    f.app.startsCompaction({ threadId: "thread-1", itemId: "compact-item" });
    f.app.completesCompaction({ threadId: "thread-1", itemId: "compact-item" });
    await tick();
    await f.usage(tokens(100));
    await f.usage(tokens(105));
    await f.finish();
    expect(
      (await record(await ledger(), "compact-item", turnId, f.events)).usage?.inputTokens,
    ).toBe(15);
  });

  it("rollback of the same thread never proves continuity from its reused native ID", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage();
    f.send("codex/event/thread_rolled_back", {
      threadId: "thread-1",
      msg: { type: "thread_rolled_back", num_turns: 1 },
    });
    await tick();
    await f.usage(tokens(100));
    await f.usage(tokens(105));
    await f.finish();
    expect((await record(await ledger(), "rollback", turnId, f.events)).usage?.inputTokens).toBe(
      15,
    );
  });

  it("reload acquisition does not reuse the previous runtime baseline", async () => {
    let loaded = true;
    const f = await setup(false, {
      "thread/loaded/list": () => ({ data: loaded ? ["thread-1"] : [] }),
    });
    const store = await ledger();
    const first = await f.start();
    await f.usage();
    await f.finish();
    await record(store, "first", first, f.events);
    loaded = false;
    const next = await f.start("native-2");
    await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-2" });
    await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-2" });
    await f.finish("native-2");
    expect((await record(store, "reload", next, f.events)).usage?.inputTokens).toBe(5);
  });

  it("missing native terminal identity is unknown and cannot bridge the successor gap", async () => {
    const f = await setup();
    const store = await ledger();
    const first = await f.start();
    await f.usage();
    f.app.completeTurn();
    await tick();
    const row = await record(store, "first", first, f.events);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    const next = await f.start("native-2");
    await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-2" });
    await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-2" });
    await f.finish("native-2");
    expect((await record(store, "next", next, f.events)).usage?.inputTokens).toBe(5);
  });

  it("multiple native recovery turns remain attributed to one logical foreground invocation", async () => {
    let starts = 0;
    const f = await setup(false, {
      "thread/compact/start": () => ({}),
      "turn/start": () => ({ turn: { id: starts++ === 0 ? "native-1" : "native-recovery" } }),
    });
    const turnId = await f.start();
    await f.usage();
    await f.finish("native-1", "failed", "maximum output tokens reached: max_output_tokens");
    f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
    await tick();
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-recovery" });
    await tick();
    await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-recovery" });
    await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-recovery" });
    await f.finish("native-recovery");
    expect(f.terminal()).toMatchObject({ type: "turn_completed", turnId });
    const row = await record(await ledger(), "recovery", turnId, f.events);
    expect(row.usage?.inputTokens).toBe(15);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    expect(f.samples().every((sample) => sample.turnId === turnId)).toBe(true);
  });

  it("never fabricates an absent optional cache-write counter", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage();
    await f.finish();
    const row = await record(await ledger(), "absent-cache", turnId, f.events);
    expect(row.usage?.cachedWriteTokens).toBeUndefined();
    expect(row.nativeAccounting?.observations.some((o) => o.field === "cachedWriteTokens")).toBe(
      false,
    );
  });

  it("retains the latest trusted per-field evidence when the last accounting snapshot is malformed", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.usage();
    await f.usage(tokens(15, { outputTokens: null }));
    await f.finish();
    const row = await record(await ledger(), "partial-final", turnId, f.events);
    expect(row.usage).toEqual({ inputTokens: 15, cachedInputTokens: 3, outputTokens: 4 });
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("stages actual Provider samples until Manager afterStart and keeps legacy wire unchanged", async () => {
    const f = await setup();
    const home = await mkdtemp(join(tmpdir(), "paseo-codex-staging-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const accounting = createAgentInvocationAccounting(home, createTestLogger());
    const agent = {
      id: "codex-agent",
      provider: "codex",
      persistence: null,
      config: createConfig(),
    } as ManagedAgent;
    let onEvent: (e: AgentManagerEvent) => void = () => {};
    accounting.attach({
      subscribe: (callback) => {
        onEvent = callback;
        return () => {};
      },
      getAgent: () => agent,
    });
    f.session.subscribe((event) => onEvent({ type: "agent_stream", agentId: agent.id, event }));
    await accounting.accounting.beforeStart(agent, "staged");
    const turnId = await f.start();
    await f.usage(tokens(10, { reasoningOutputTokens: 1, totalTokens: 14 }));
    await f.finish();
    expect((await accounting.ledger.snapshot()).rows[0]?.usage).toBeUndefined();
    await accounting.accounting.afterStart(agent, "staged", turnId);
    await accounting.stop();
    expect((await accounting.ledger.snapshot()).rows[0]).toMatchObject({
      status: "completed",
      turnId,
      usage: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 3 },
      nativeAccounting: { auxiliaryObservations: expect.any(Array) },
    });
    for (const event of f.events) {
      const wire = serializeAgentStreamEvent(event);
      if (!wire) continue;
      expect(wire).not.toHaveProperty("accountingSample");
      expect(wire).not.toHaveProperty("accountingUsageKind");
    }
  });

  it.each(["resumed", "gap", "compaction", "recovery"] as const)(
    "terminal-only %s retains the first trusted same-turn reading instead of zero",
    async (boundary) => {
      let starts = 0;
      const f = await setup(boundary === "resumed", {
        "thread/compact/start": () => ({}),
        ...(boundary === "recovery"
          ? { "turn/start": () => ({ turn: { id: starts++ === 0 ? "native-1" : "native-2" } }) }
          : {}),
      });
      const store = await ledger();
      let turnId = await f.start();
      let prior = 0;
      if (boundary !== "resumed") {
        await f.usage();
        if (boundary === "gap") {
          await f.finish("native-1", "interrupted");
          await record(store, "first", turnId, [f.terminal()]);
          turnId = await f.start("native-2");
        } else {
          prior = 10;
          if (boundary === "recovery") {
            await f.finish("native-1", "failed", "max_output_tokens");
            f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
            await tick();
            f.app.startsTurn({ threadId: "thread-1", turnId: "native-2" });
            await tick();
          } else {
            f.send("thread/compacted", { threadId: "thread-1", turnId: "native-1" });
            await tick();
          }
        }
      }
      const native = boundary === "gap" || boundary === "recovery" ? "native-2" : "native-1";
      await f.usage(tokens(100), { threadId: "thread-1", turnId: native });
      await f.usage(tokens(120, { outputTokens: 8, cachedInputTokens: 5 }), {
        threadId: "thread-1",
        turnId: native,
      });
      await f.finish(native);
      const row = await record(store, "terminal-only", turnId, [f.terminal()]);
      expect(row.usage?.inputTokens).toBe(prior + 20);
      expect(row.nativeAccounting?.unknownCoverage).toBe(true);
      expect(
        row.nativeAccounting?.observations.find((o) => o.field === "inputTokens")?.prefixUnknown,
      ).toBe(true);
    },
  );

  it("a suppressed failed start cannot let its late native result bridge into the successor", async () => {
    let fail = true;
    const f = await setup(false, {
      "turn/start": async () => {
        if (!fail) return { turn: { id: "native-2" } };
        f.app.startsTurn({ threadId: "thread-1", turnId: "native-suppressed" });
        f.send("thread/tokenUsage/updated", {
          threadId: "thread-1",
          turnId: "native-suppressed",
          tokenUsage: tokens(10),
        });
        throw new Error("suppressed local turn/start result");
      },
    });
    await expect(f.session.startTurn("suppressed")).rejects.toThrow("suppressed local");
    fail = false;
    const { turnId } = await f.session.startTurn("successor");
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-suppressed" });
    await f.usage(tokens(9000), { threadId: "thread-1", turnId: "native-suppressed" });
    f.app.startsTurn({ threadId: "thread-1", turnId: "native-2" });
    await tick();
    await f.usage(tokens(100), { threadId: "thread-1", turnId: "native-2" });
    await f.usage(tokens(105), { threadId: "thread-1", turnId: "native-2" });
    await f.finish("native-2");
    const row = await record(await ledger(), "suppressed-next", turnId, [f.terminal()]);
    expect(row.usage?.inputTokens).toBe(5);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("Manager persists auxiliary-only native evidence while accounting remains incomplete", async () => {
    const f = await setup();
    const home = await mkdtemp(join(tmpdir(), "paseo-codex-aux-only-"));
    cleanups.push(() => rm(home, { recursive: true, force: true }));
    const accounting = createAgentInvocationAccounting(home, createTestLogger());
    const agent = {
      id: "agent",
      provider: "codex",
      persistence: null,
      config: createConfig(),
    } as ManagedAgent;
    let onEvent: (e: AgentManagerEvent) => void = () => {};
    accounting.attach({
      subscribe: (callback) => {
        onEvent = callback;
        return () => {};
      },
      getAgent: () => agent,
    });
    f.session.subscribe((event) => onEvent({ type: "agent_stream", agentId: agent.id, event }));
    await accounting.accounting.beforeStart(agent, "aux-only");
    const turnId = await f.start();
    await f.usage({ total: { reasoningOutputTokens: 1, totalTokens: 14 }, last: tokens().last });
    await f.finish();
    await accounting.accounting.afterStart(agent, "aux-only", turnId);
    await accounting.stop();
    const row = (await accounting.ledger.snapshot()).rows[0]!;
    expect(row.nativeAccounting?.auxiliaryObservations).toHaveLength(2);
    expect(row.usage).toBeUndefined();
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });
});
