import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { afterEach, expect, it } from "vitest";
import { OpenCodeAgentClient } from "../agent/providers/opencode-agent.js";
import { OpenCodeServerManager } from "../agent/providers/opencode/server-manager.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import type { AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import { AgentManager } from "../agent/agent-manager.js";
import { wrapSessionProvider } from "../agent/provider-registry.js";
import { serializeAgentStreamEvent } from "../messages.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import { InvocationLedger } from "./invocation-ledger.js";
import { NativeUsageSampleSchema } from "./native-usage-sample.js";

type Terminal = Extract<
  AgentStreamEvent,
  { type: "turn_completed" | "turn_failed" | "turn_canceled" }
>;
const cleanup: Array<() => Promise<unknown>> = [];
it("R1 actual OpenCode projects only owned structured rate limiting and preserves ordinary retry timeline", async () => {
  const f = await setup();
  const { turnId, parentID } = await f.start();
  f.send("session.status", {
    sessionID: "native",
    status: { type: "retry", attempt: 1, message: "overloaded", next: Date.now() + 1000 },
  });
  await eventually(() =>
    expect(f.events.some((e) => e.type === "timeline" && e.item.type === "error")).toBe(true),
  );
  expect(f.events.filter((e) => e.type === "timeline" && e.providerWait)).toHaveLength(0);
  f.send("message.updated", {
    info: {
      ...assistant(parentID),
      error: { name: "APIError", data: { message: "opaque", statusCode: 429, isRetryable: true } },
    },
  });
  await eventually(() =>
    expect(f.events.findLast((e) => e.type === "timeline" && e.providerWait)).toMatchObject({
      type: "timeline",
      turnId,
      providerWait: { subtype: "limit", code: "http-429" },
    }),
  );
});
it("R1 actual OpenCode never uses foreign parent or retry text as native capacity proof", async () => {
  const f = await setup();
  await f.start();
  f.send("message.updated", {
    info: {
      ...assistant("foreign"),
      error: {
        name: "APIError",
        data: { message: "overloaded", statusCode: 429, isRetryable: true },
      },
    },
  });
  f.send("session.status", {
    sessionID: "native",
    status: { type: "retry", attempt: 1, message: "capacity", next: Date.now() + 1000 },
  });
  await eventually(() =>
    expect(f.events.some((e) => e.type === "timeline" && e.item.type === "error")).toBe(true),
  );
  expect(f.events.filter((e) => e.type === "timeline" && e.providerWait)).toHaveLength(0);
});
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function eventually(assert: () => void) {
  for (let i = 0; i < 100; i++) {
    try {
      assert();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  assert();
}
function assistant(parentID: string, id = "assistant", sessionID = "native") {
  return { id, sessionID, role: "assistant", parentID, cost: 0.1, tokens: tokens() };
}
function tokens() {
  return { input: 10, output: 5, reasoning: 2, total: 42, cache: { read: 3, write: 4 } };
}
function step(id = "step", messageID = "assistant", sessionID = "native") {
  return { id, messageID, sessionID, type: "step-finish", cost: 0.1, tokens: tokens() };
}
async function setup(resumed = false, initialHistory: unknown[] = []) {
  const streams: ServerResponse[] = [];
  const dispatches: string[] = [];
  let history: unknown[] = initialHistory;
  let fetched: unknown;
  let reads = 0;
  let historyReads = 0;
  let historyFailure = false;
  let status = "idle";
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname;
    const json = (data: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(data));
    };
    if (path === "/global/event") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      streams.push(response);
      response.write(
        `data: ${JSON.stringify({ directory: "/workspace", payload: { type: "server.connected", properties: {} } })}\n\n`,
      );
      return;
    }
    if (
      request.method === "POST" &&
      (path.endsWith("/prompt_async") || path.endsWith("/command"))
    ) {
      let body = "";
      for await (const chunk of request) body += chunk;
      dispatches.push(JSON.parse(body).messageID);
      return json({});
    }
    if (/\/message\/[^/]+$/.test(path)) {
      reads++;
      return json((await fetched) ?? {});
    }
    if (path.endsWith("/message")) {
      historyReads++;
      if (historyFailure) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "unreadable" }));
        return;
      }
      return json(history);
    }
    if (path === "/session/status")
      return json(status === "idle" ? {} : { native: { type: status } });
    if (path === "/session" || path === "/session/native")
      return json({ id: "native", directory: "/workspace" });
    if (path === "/agent") return json([]);
    if (path === "/command")
      return json([{ name: "compact" }, { name: "summarize" }, { name: "test-command" }]);
    return json({});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as { port: number }).port;
  const process = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    pid: 42002,
    exitCode: null,
    signalCode: null,
  });
  const manager = new OpenCodeServerManager({
    logger: createTestLogger(),
    portAllocator: async () => port,
    resolveCommandPrefix: async () => ({ command: "opencode", args: [] }),
    resolveHomeDir: () => tmpdir(),
    spawnServerProcess: () => {
      queueMicrotask(() => process.stdout.emit("data", Buffer.from("listening on test server\n")));
      return process as unknown as ChildProcess;
    },
    terminateProcess: async () => {
      process.emit("exit", 0, null);
      return "terminated";
    },
  });
  cleanup.push(() => manager.shutdown());
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: manager,
    createClient: ({ baseUrl, directory }) => createOpencodeClient({ baseUrl, directory }),
  });
  const config = { provider: "opencode", cwd: "/workspace" };
  const session = resumed
    ? await client.resumeSession(
        { provider: "opencode", sessionId: "native", nativeHandle: "native" },
        config,
      )
    : await client.createSession(config);
  cleanup.push(() => session.close());
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const send = (type: string, properties: unknown) =>
    streams
      .at(-1)!
      .write(
        `data: ${JSON.stringify({ directory: "/workspace", payload: { type, properties } })}\n\n`,
      );
  const terminals = () =>
    events.filter((e): e is Terminal =>
      ["turn_completed", "turn_failed", "turn_canceled"].includes(e.type),
    );
  return {
    session,
    events,
    config,
    send,
    terminals,
    setHistory: (value: unknown[]) => {
      history = value;
    },
    setFetched: (value: unknown) => {
      fetched = value;
    },
    reads: () => reads,
    historyReads: () => historyReads,
    setHistoryFailure: (value: boolean) => {
      historyFailure = value;
    },
    setStatus: (value: string) => {
      status = value;
    },
    dispatches: () => [...dispatches],
    async start() {
      const count = dispatches.length;
      const turn = await session.startTurn("prompt");
      await eventually(() => expect(dispatches.length).toBe(count + 1));
      return { turnId: turn.turnId, parentID: dispatches.at(-1)! };
    },
    async finish(type = "session.status") {
      const count = terminals().length;
      send(
        type,
        type === "session.error"
          ? { sessionID: "native", error: { name: "UnknownError", data: { message: "failed" } } }
          : { sessionID: "native", status: { type: "idle" } },
      );
      await eventually(() => expect(terminals()).toHaveLength(count + 1));
      return terminals().at(-1)!;
    },
  };
}
async function store() {
  const home = await mkdtemp(join(tmpdir(), "paseo-opencode-accounting-test-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  return { home, ledger: new InvocationLedger(home) };
}
async function record(ledger: InvocationLedger, id: string, terminal: Terminal) {
  await ledger.begin({
    invocationId: id,
    agentId: "agent",
    provider: "opencode",
    sessionId: "native",
  });
  await ledger.update(id, { turnId: terminal.turnId });
  await ledger.recordSample(id, terminal.accountingSample);
  await ledger.recordSample(id, terminal.accountingSample);
  await ledger.finish(id, "completed");
  return (await ledger.snapshot()).rows.find((r) => r.invocationId === id)!;
}

it("retains real hidden OpenCode terminal accounting through provider mapping and public Manager staging", async () => {
  const f = await setup();
  const { home } = await store();
  const logger = createTestLogger();
  const usage = createAgentInvocationAccounting(home, logger);
  const wrapped = wrapSessionProvider("opencode", f.session);
  let releaseStart!: () => void;
  const startGate = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  const startTurn = wrapped.startTurn.bind(wrapped);
  wrapped.startTurn = async (...args) => {
    const accepted = await startTurn(...args);
    await startGate;
    return accepted;
  };
  const manager = new AgentManager({
    logger,
    invocationAccounting: usage.accounting,
    clients: {
      opencode: {
        provider: "opencode",
        capabilities: wrapped.capabilities,
        isAvailable: async () => true,
        createSession: async () => wrapped,
        resumeSession: async () => wrapped,
        fetchCatalog: async () => ({ models: [], modes: [] }),
      },
    },
  });
  usage.attach(manager);
  const agent = await manager.createAgent({ provider: "opencode", cwd: home }, undefined, {});
  const published: AgentStreamEvent[] = [];
  const unsubscribe = manager.subscribe(
    (message) => {
      if (message.type === "agent_stream") published.push(message.event);
    },
    { replayState: false },
  );
  const stream = manager.streamAgent(agent.id, "prompt");
  const accepted = stream.next();
  void accepted.catch(() => {});
  try {
    await eventually(() => expect(f.dispatches()).toHaveLength(1));
    f.send("message.updated", { info: assistant(f.dispatches()[0]!) });
    f.send("message.part.updated", { part: step() });
    const terminal = await f.finish();
    expect(terminal.accountingSample?.observations.length).toBeGreaterThan(0);
    expect(Object.keys(terminal)).not.toContain("accountingSample");
    releaseStart();
    await accepted;
    await eventually(() =>
      expect(published.some((event) => event.type === "turn_completed")).toBe(true),
    );
    const delivered = published.find((event) => event.type === "turn_completed")!;
    expect(delivered).toMatchObject({ accountingSample: { turnId: terminal.turnId } });
    expect(Object.keys(delivered)).not.toContain("accountingSample");
    expect(serializeAgentStreamEvent(delivered)).not.toHaveProperty("accountingSample");
    await usage.stop();
    const rows = (await usage.ledger.snapshot()).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "completed",
      turnId: terminal.turnId,
      usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 3, cachedWriteTokens: 4 },
      nativeAccounting: { estimatedCostUsd: 0.1, unknownCoverage: true },
    });
    const file = join(home, "usage", "invocations.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8")).rows).toEqual(rows);
  } finally {
    releaseStart();
    await accepted.catch(() => {});
    await stream.return();
    unsubscribe();
    await manager.closeAgent(agent.id);
    await usage.stop();
  }
});

it("public owned step duplicates and assistant aggregate produce one physical contribution", async () => {
  const f = await setup();
  const { turnId, parentID } = await f.start();
  f.send("session.updated", { info: { id: "native", cost: 999 } });
  f.send("message.updated", { info: assistant(parentID) });
  f.send("message.part.updated", { part: step() });
  f.send("message.part.updated", { part: step() });
  const terminal = await f.finish();
  expect(terminal.accountingSample?.turnId).toBe(turnId);
  NativeUsageSampleSchema.parse(terminal.accountingSample);
  const { home, ledger } = await store();
  const row = await record(ledger, "first", terminal);
  expect(row.usage).toEqual({
    inputTokens: 10,
    outputTokens: 5,
    cachedInputTokens: 3,
    cachedWriteTokens: 4,
  });
  expect(row.nativeAccounting?.estimatedCostUsd).toBe(0.1);
  expect(row.nativeAccounting?.totalCostUsdExact).toBeUndefined();
  expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  expect(row.nativeAccounting?.auxiliaryObservations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: "totalTokens", value: 42 }),
      expect.objectContaining({ field: "reasoningOutputTokens", value: 2 }),
    ]),
  );
  const file = join(home, "usage", "invocations.json");
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await readFile(file, "utf8")).rows[0].usage).toEqual(row.usage);
});

it("public part-before-parent reconciles through the actual message endpoint", async () => {
  const f = await setup();
  const { parentID } = await f.start();
  f.setFetched({ info: assistant(parentID), parts: [step()] });
  f.send("message.part.updated", { part: step() });
  const terminal = await f.finish();
  expect(f.reads()).toBe(1);
  expect((await record((await store()).ledger, "fetched", terminal)).usage?.inputTokens).toBe(10);
});

it("public reordered parent repairs a failed read, excluding old, child and foreign native owners", async () => {
  const f = await setup(true);
  const { parentID } = await f.start();
  f.send("message.part.updated", { part: step() });
  f.send("message.updated", { info: assistant("old-parent", "old") });
  f.send("message.part.updated", { part: step("old-step", "old") });
  f.send("message.updated", { info: assistant(parentID, "child", "child-native") });
  f.send("message.part.updated", { part: step("child-step", "child", "child-native") });
  f.send("message.part.updated", { part: step("foreign-step", "foreign", "foreign-native") });
  f.send("message.updated", { info: assistant(parentID) });
  const terminal = await f.finish();
  expect((await record((await store()).ledger, "reordered", terminal)).usage?.inputTokens).toBe(10);
});

it("public failed and cancelled terminals retain their exact owner; successor missing final has no stale sample", async () => {
  const f = await setup();
  const first = await f.start();
  f.send("message.updated", { info: assistant(first.parentID) });
  f.send("message.part.updated", { part: step() });
  const failed = await f.finish("session.error");
  expect(failed).toMatchObject({ type: "turn_failed", accountingSample: { turnId: first.turnId } });
  const second = await f.start();
  f.send("message.updated", { info: assistant(second.parentID, "second") });
  f.send("message.part.updated", { part: step("second-step", "second") });
  await eventually(() =>
    expect(f.events.filter((e) => e.type === "usage_updated").length).toBeGreaterThan(1),
  );
  await f.session.interrupt();
  await eventually(() => expect(f.terminals()).toHaveLength(2));
  expect(f.terminals()[1]).toMatchObject({
    type: "turn_canceled",
    accountingSample: { turnId: second.turnId },
  });
  f.send("session.status", { sessionID: "native", status: { type: "idle" } });
  await tick();
  const third = await f.start();
  f.send("message.updated", { info: assistant(first.parentID, "old-late") });
  f.send("message.part.updated", { part: step("late-step", "old-late") });
  const terminal = await f.finish();
  expect(terminal.turnId).toBe(third.turnId);
  expect(terminal.accountingSample?.observations).toEqual([]);
});

it("Manager stages public terminal samples before afterStart and never exposes internal accounting on wire", async () => {
  const f = await setup();
  const { home } = await store();
  const accounting = createAgentInvocationAccounting(home, createTestLogger());
  const agent = {
    id: "agent",
    provider: "opencode",
    config: f.config,
    persistence: null,
  } as ManagedAgent;
  let onEvent: (e: AgentManagerEvent) => void = () => {};
  accounting.attach({
    getAgent: () => agent,
    subscribe(callback) {
      onEvent = callback;
      return () => {};
    },
  });
  f.session.subscribe((event) => onEvent({ type: "agent_stream", agentId: agent.id, event }));
  await accounting.accounting.beforeStart(agent, "staged");
  const { turnId, parentID } = await f.start();
  f.send("message.updated", { info: assistant(parentID) });
  f.send("message.part.updated", { part: step() });
  await f.finish();
  expect((await accounting.ledger.snapshot()).rows[0]?.nativeAccounting).toBeUndefined();
  await accounting.accounting.afterStart(agent, "staged", turnId);
  await accounting.stop();
  expect((await accounting.ledger.snapshot()).rows[0]?.usage?.inputTokens).toBe(10);
  for (const event of f.events) {
    const wire = serializeAgentStreamEvent(event);
    if (!wire) continue;
    expect(wire).not.toHaveProperty("accountingSample");
    expect(wire).not.toHaveProperty("accountingUsageKind");
  }
});

it("public live revisions replace the step and a second step adds once through ledger snapshots", async () => {
  const f = await setup();
  const { turnId, parentID } = await f.start();
  const { ledger } = await store();
  await ledger.begin({
    invocationId: "revisions",
    agentId: "agent",
    provider: "opencode",
    sessionId: "native",
  });
  await ledger.update("revisions", { turnId });
  f.send("message.updated", { info: assistant(parentID) });
  f.send("message.part.updated", { part: step() });
  await eventually(() =>
    expect(f.events.filter((e) => e.type === "usage_updated")).toHaveLength(1),
  );
  const first = f.events.find((e) => e.type === "usage_updated")!;
  await ledger.recordSample("revisions", first.accountingSample);
  await ledger.recordSample("revisions", first.accountingSample);
  f.send("message.part.updated", {
    part: { ...step(), tokens: { ...tokens(), input: 15 }, cost: 0.2 },
  });
  f.send("message.part.updated", { part: step("second") });
  const terminal = await f.finish();
  await ledger.recordSample("revisions", terminal.accountingSample);
  await ledger.recordSample("revisions", terminal.accountingSample);
  const row = (await ledger.snapshot()).rows[0]!;
  expect(row.usage).toEqual({
    inputTokens: 25,
    outputTokens: 10,
    cachedInputTokens: 6,
    cachedWriteTokens: 8,
  });
  expect(row.nativeAccounting?.estimatedCostUsd).toBe(0.3);
  expect(row.nativeAccounting?.auxiliaryObservations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ field: "totalTokens", value: 84 }),
      expect.objectContaining({ field: "reasoningOutputTokens", value: 4 }),
    ]),
  );
});

it("public resume and reconnect history/live overlap never rebill a previous dispatch", async () => {
  const prior = {
    info: assistant("previous-request", "prior"),
    parts: [step("prior-step", "prior")],
  };
  const f = await setup(true, [prior]);
  const { parentID } = await f.start();
  const owned = { info: assistant(parentID), parts: [step()] };
  f.setHistory([
    prior,
    { info: { id: parentID, sessionID: "native", role: "user" }, parts: [] },
    owned,
  ]);
  f.send("message.updated", { info: owned.info });
  f.send("message.part.updated", { part: step() });
  await eventually(() =>
    expect(f.events.filter((e) => e.type === "usage_updated")).toHaveLength(1),
  );
  f.send("server.connected", {});
  await eventually(() => expect(f.terminals()).toHaveLength(1));
  expect(f.historyReads()).toBeGreaterThan(0);
  const row = await record((await store()).ledger, "reconnect", f.terminals()[0]!);
  expect(row.usage?.inputTokens).toBe(10);
  expect(row.nativeAccounting?.estimatedCostUsd).toBe(0.1);
});

it.each(["failed", "truncated", "busy"])(
  "public %s history is unknown, not an empty-zero baseline",
  async (kind) => {
    const f = await setup(true);
    const { parentID } = await f.start();
    f.setHistoryFailure(kind === "failed");
    f.setStatus("busy");
    f.setHistory(
      kind === "truncated"
        ? [{ info: assistant("old"), parts: [step()] }]
        : [{ info: { id: parentID, sessionID: "native", role: "user" }, parts: [] }],
    );
    f.send("server.connected", {});
    await eventually(() => expect(f.historyReads()).toBeGreaterThan(0));
    f.send("message.updated", { info: assistant(parentID) });
    f.send("message.part.updated", { part: step() });
    const terminal = await f.finish();
    const row = await record((await store()).ledger, kind, terminal);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    expect(row.usage?.inputTokens).toBe(10);
    expect(row.usage?.totalCostUsd).toBeUndefined();
  },
);

it("public committed steer parent belongs to the same logical turn", async () => {
  const f = await setup();
  const { turnId, parentID } = await f.start();
  f.send("message.updated", { info: assistant(parentID) });
  f.send("message.part.updated", { part: step() });
  expect(await f.session.steerActiveTurn!("steer", { expectedTurnId: turnId })).toMatchObject({
    status: "accepted",
  });
  await eventually(() => expect(f.dispatches()).toHaveLength(2));
  const steerID = f.dispatches()[1]!;
  f.send("message.updated", { info: assistant(steerID, "steered") });
  f.send("message.part.updated", { part: step("steered-step", "steered") });
  const terminal = await f.finish();
  expect(terminal.accountingSample?.turnId).toBe(turnId);
  expect((await record((await store()).ledger, "steer", terminal)).usage?.inputTokens).toBe(20);
});

it("public compaction and autonomous execution without submitted ownership stay unknown", async () => {
  const f = await setup();
  const { turnId } = await f.session.startTurn("/compact");
  expect(f.dispatches()).toEqual([]);
  f.send("message.updated", { info: assistant("not-submitted") });
  f.send("message.part.updated", { part: step() });
  const compact = await f.finish();
  expect(compact.accountingSample).toMatchObject({
    turnId,
    observations: [],
    unknownCoverage: true,
  });
  f.send("session.status", { sessionID: "native", status: { type: "busy" } });
  await eventually(() => expect(f.events.filter((e) => e.type === "turn_started")).toHaveLength(2));
  f.send("message.updated", { info: assistant("autonomous", "auto") });
  f.send("message.part.updated", { part: step("auto-step", "auto") });
  const auto = await f.finish();
  expect(auto.accountingSample).toMatchObject({ observations: [], unknownCoverage: true });
});
