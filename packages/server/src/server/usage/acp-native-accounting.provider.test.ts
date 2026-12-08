import { type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import {
  AgentSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type Agent,
  type PromptRequest,
  type PromptResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACPAgentClient } from "../agent/providers/acp-agent.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import type { AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import { serializeAgentStreamEvent } from "../messages.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import * as spawnUtils from "../../utils/spawn.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import { InvocationLedger } from "./invocation-ledger.js";
import { NativeUsageSampleSchema } from "./native-usage-sample.js";
import { projectCost } from "./decimal-cost.js";

type Terminal = Extract<
  AgentStreamEvent,
  { type: "turn_completed" | "turn_canceled" | "turn_failed" }
>;
const config = { provider: "goose", cwd: tmpdir() };
const cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
  vi.restoreAllMocks();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function tokens(overrides: Record<string, unknown> = {}) {
  return {
    inputTokens: 10,
    outputTokens: 4,
    cachedReadTokens: 3,
    cachedWriteTokens: 2,
    thoughtTokens: 1,
    totalTokens: 20,
    ...overrides,
  };
}
function response(usage: unknown = tokens(), stopReason = "end_turn"): PromptResponse {
  return { stopReason, usage } as PromptResponse;
}
function nativeFixture(setupCost?: { amount: number; currency: string }) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: 0 as number | null,
    signalCode: null,
  }) as ChildProcessWithoutNullStreams;
  const prompts: Array<{
    request: PromptRequest;
    result: ReturnType<typeof deferred<PromptResponse>>;
  }> = [];
  let canceled = 0;
  let connection!: AgentSideConnection;
  const update = (value: SessionUpdate, sessionId = "native-session") =>
    connection.sessionUpdate({ sessionId, update: value });
  const usage = (cost?: { amount: number; currency: string }, sessionId?: string) =>
    update({ sessionUpdate: "usage_update", used: 999, size: 10000, cost }, sessionId);
  const agent: Agent = {
    async initialize() {
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: { loadSession: true },
        authMethods: [],
      };
    },
    async newSession() {
      await usage(setupCost);
      return { sessionId: "native-session" };
    },
    async loadSession() {
      await usage(setupCost);
      return {};
    },
    async authenticate() {},
    async prompt(request) {
      const result = deferred<PromptResponse>();
      prompts.push({ request, result });
      return result.promise;
    },
    async cancel() {
      canceled++;
    },
  };
  connection = new AgentSideConnection(
    () => agent,
    ndJsonStream(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)),
  );
  cleanup.push(() => {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  });
  return { child, prompts, update, usage, canceled: () => canceled };
}
async function setup(resumed = false, setupCost?: { amount: number; currency: string }) {
  const native = nativeFixture(setupCost);
  vi.spyOn(spawnUtils, "spawnProcess").mockReturnValue(native.child);
  const client = new ACPAgentClient({
    provider: "goose",
    logger: createTestLogger(),
    defaultCommand: [process.execPath],
    terminateProcess: async () => "terminated",
  });
  const session = resumed
    ? await client.resumeSession(
        { provider: "goose", sessionId: "native-session", nativeHandle: "native-session" },
        config,
      )
    : await client.createSession(config);
  cleanup.push(() => session.close());
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const terminals = () =>
    events.filter((event): event is Terminal =>
      ["turn_completed", "turn_canceled", "turn_failed"].includes(event.type),
    );
  const start = async (options?: { clientMessageId: string }) => {
    const turn = await session.startTurn("prompt", options);
    await tick();
    return turn.turnId;
  };
  const finish = async (value = response(), index = native.prompts.length - 1) => {
    native.prompts[index]!.result.resolve(value);
    await tick();
    await tick();
    return terminals().at(-1)!;
  };
  return { native, session, events, terminals, start, finish };
}
async function ledger() {
  const home = await mkdtemp(join(tmpdir(), "paseo-acp-accounting-test-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  return { home, store: new InvocationLedger(home) };
}
async function record(store: InvocationLedger, id: string, event: Terminal) {
  await store.begin({
    invocationId: id,
    agentId: "agent",
    provider: "goose",
    sessionId: "native-session",
  });
  await store.update(id, { turnId: event.turnId });
  if (event.accountingSample) {
    await store.recordSample(id, event.accountingSample);
    await store.recordSample(id, event.accountingSample);
  } else await store.markCoverageUnknown(id);
  await store.finish(id, event.type === "turn_canceled" ? "canceled" : "completed");
  return (await store.snapshot()).rows.find((row) => row.invocationId === id)!;
}

describe("ACP public native accounting", () => {
  it("R1 actual ACP keeps untyped waits ordinary and emits only current-session content", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.native.update(
      {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "foreign" },
      },
      "foreign-session",
    );
    await f.native.update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "current" },
    });
    await tick();
    const timeline = f.events.filter((event) => event.type === "timeline");
    expect(
      timeline.some(
        (event) => event.item.type === "assistant_message" && event.item.text.includes("foreign"),
      ),
    ).toBe(false);
    expect(timeline).toContainEqual(
      expect.objectContaining({
        type: "timeline",
        turnId,
        item: expect.objectContaining({ type: "assistant_message", text: "current" }),
      }),
    );
    expect(timeline.every((event) => !event.providerWait)).toBe(true);
    await f.finish();
  });
  it("binds raw unknown response tokens to the actual logical/native/client request", async () => {
    const f = await setup();
    const turnId = await f.start({ clientMessageId: "client-message" });
    await f.native.usage({ amount: 0.1, currency: "USD" });
    const terminal = await f.finish();
    expect(terminal.accountingSample?.turnId).toBe(turnId);
    const sample = NativeUsageSampleSchema.parse(terminal.accountingSample);
    expect(sample.nativeSessionId).toBe(f.native.prompts[0]!.request.sessionId);
    expect(f.native.prompts[0]!.request.messageId).toBe("client-message");
    expect(sample.observations.filter((entry) => entry.field !== "totalCostUsd")).toEqual(
      expect.arrayContaining(
        [
          ["inputTokens", 10],
          ["outputTokens", 4],
          ["cachedInputTokens", 3],
          ["cachedWriteTokens", 2],
        ].map(([field, value]) =>
          expect.objectContaining({ field, value, basis: "unknown", coverage: "unknown" }),
        ),
      ),
    );
    expect(sample.observations.every((entry) => entry.value !== 999)).toBe(true);
    expect(terminal).toMatchObject({
      type: "turn_completed",
      usage: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 3 },
    });
    expect(sample.observations[0]?.source).toContain("PromptResponse.usage");
    expect(sample.observations[0]?.scopeId).toContain("client-message");
  });

  it("retains actual cancelled response usage without changing cancelled semantics", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.session.interrupt();
    expect(f.terminals()).toHaveLength(0);
    const terminal = await f.finish(response(tokens(), "cancelled"));
    expect(terminal).toMatchObject({
      type: "turn_canceled",
      turnId,
      reason: "Interrupted",
      accountingSample: { turnId, observations: expect.any(Array) },
    });
    expect(terminal).not.toHaveProperty("usage");
    expect(f.native.canceled()).toBe(1);
  });

  it.each([undefined, null])("missing final %s never reuses previous accounting", async (usage) => {
    const f = await setup();
    await f.start();
    await f.finish();
    const turnId = await f.start();
    const terminal = await f.finish({ stopReason: "end_turn", usage });
    expect(terminal).toMatchObject({
      turnId,
      usage: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 3 },
    });
    expect(terminal.accountingSample).toBeUndefined();
  });

  it("retains only finite present fields including real zero, not guessed zero", async () => {
    const f = await setup();
    await f.start();
    const terminal = await f.finish(
      response({
        inputTokens: 0,
        outputTokens: -1,
        cachedReadTokens: null,
        cachedWriteTokens: "2",
      }),
    );
    expect(terminal.accountingSample?.observations).toEqual([
      expect.objectContaining({ field: "inputTokens", value: 0, basis: "unknown" }),
    ]);
    expect(terminal.accountingSample?.auxiliaryObservations).toBeUndefined();
  });

  it("persists thought and total auxiliary evidence with no overlap, pricing or duplicate inflation", async () => {
    const f = await setup();
    await f.start();
    const terminal = await f.finish();
    const { home, store } = await ledger();
    const row = await record(store, "aux", terminal);
    expect(row.nativeAccounting?.auxiliaryObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "reasoningOutputTokens", value: 1, basis: "unknown" }),
        expect.objectContaining({ field: "totalTokens", value: 20, basis: "unknown" }),
      ]),
    );
    expect(row.nativeAccounting?.observations).toHaveLength(4);
    expect(row.usage).toBeUndefined();
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    const file = join(home, "usage", "invocations.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const physical = JSON.parse(await readFile(file, "utf8"));
    expect(physical.rows[0].nativeAccounting.auxiliaryObservations).toHaveLength(2);
    expect((await new InvocationLedger(home).snapshot()).rows[0]?.nativeAccounting).toEqual(
      row.nativeAccounting,
    );
  });

  it.each(["USD", "EUR", "JPY"])(
    "retains session cumulative %s as unknown native estimate, never a USD budget charge",
    async (currency) => {
      const f = await setup();
      await f.start();
      await f.native.usage({ amount: 12, currency });
      const terminal = await f.finish();
      expect(terminal.accountingSample?.observations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source: "acp.usage_update.cost",
            field: "totalCostUsd",
            value: 12,
            basis: "session-cumulative",
            coverage: "unknown",
            pricing: { kind: "provider-estimate", pricingSource: "unknown", currency },
          }),
        ]),
      );
      const row = await record((await ledger()).store, currency, terminal);
      expect(row.usage?.totalCostUsd).toBeUndefined();
      expect(row.nativeAccounting?.estimatedCostUsd).toBeUndefined();
    },
  );

  it.each([false, true])(
    "keeps verified setup/load cost with unknown ownership (resumed=%s), excluding foreign session",
    async (resumed) => {
      const f = await setup(resumed, { amount: 5, currency: "EUR" });
      await f.start();
      await f.native.usage({ amount: 9999, currency: "USD" }, "foreign");
      const terminal = await f.finish();
      expect(terminal.accountingSample?.observations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: "totalCostUsd", value: 5, coverage: "unknown" }),
        ]),
      );
      expect(terminal.accountingSample?.observations.some((entry) => entry.value === 9999)).toBe(
        false,
      );
    },
  );

  it("new transport with the same native session cannot reuse a ledger cursor or zero baseline", async () => {
    const f = await setup();
    await f.start();
    await f.native.usage({ amount: 100, currency: "USD" });
    const first = await f.finish();
    await f.session.close();
    const next = await setup(true);
    await next.start();
    await next.native.usage({ amount: 105, currency: "USD" });
    const second = await next.finish();
    const cost = (event: Terminal) =>
      event.accountingSample?.observations.find((entry) => entry.field === "totalCostUsd");
    expect(cost(first)?.scopeId).not.toBe(cost(second)?.scopeId);
    expect(cost(second)).toMatchObject({ coverage: "unknown", value: 105 });
    expect(cost(second)?.baseline).toBeUndefined();
    const store = (await ledger()).store;
    await record(store, "first", first);
    expect((await record(store, "second", second)).usage).toBeUndefined();
  });

  it("a counter decrease keeps unknown evidence without refund or successor gap billing", async () => {
    const f = await setup();
    const store = (await ledger()).store;
    await f.start();
    await f.native.usage({ amount: 100, currency: "USD" });
    const first = await f.finish();
    await record(store, "first", first);
    await f.start();
    await f.native.usage({ amount: 5, currency: "USD" });
    await f.native.usage({ amount: 8, currency: "USD" });
    const second = await f.finish();
    const a = first.accountingSample?.observations.find((e) => e.field === "totalCostUsd");
    const b = second.accountingSample?.observations.find((e) => e.field === "totalCostUsd");
    expect(b?.generation.id).not.toBe(a?.generation.id);
    expect(b).toMatchObject({ value: 8, coverage: "unknown" });
    expect((await record(store, "second", second)).usage).toBeUndefined();
  });

  it.each(["resolve", "reject"] as const)(
    "late old prompt %s after process exit cannot terminalize or clear the successor",
    async (action) => {
      const f = await setup();
      const old = await f.start();
      f.native.child.emit("exit", 1, null);
      expect(f.terminals().at(-1)).toMatchObject({ type: "turn_failed", turnId: old });
      const next = await f.start();
      if (action === "resolve")
        f.native.prompts[0]!.result.resolve(response(tokens({ inputTokens: 9000 })));
      else f.native.prompts[0]!.result.reject(new Error("old failure"));
      await tick();
      await tick();
      expect(f.terminals()).toHaveLength(1);
      await expect(f.session.startTurn("must remain active")).rejects.toThrow("already active");
      const terminal = await f.finish(response(), 1);
      expect(terminal.accountingSample?.turnId).toBe(next);
      expect(terminal.accountingSample?.observations[0]?.value).toBe(10);
    },
  );

  it("rejected current prompt closes as failed unknown, not previous UI accounting", async () => {
    const f = await setup();
    await f.start();
    await f.finish();
    const turnId = await f.start();
    f.native.prompts[1]!.result.reject(new Error("actual rejected response"));
    await tick();
    await tick();
    expect(f.terminals().at(-1)).toMatchObject({ type: "turn_failed", turnId });
    expect(f.terminals().at(-1)?.accountingSample).toBeUndefined();
  });

  it("missing next response does not reuse previous round cost evidence", async () => {
    const f = await setup();
    await f.start();
    await f.native.usage({ amount: 1, currency: "EUR" });
    const first = await f.finish();
    expect(first.accountingSample?.observations.some((e) => e.field === "totalCostUsd")).toBe(true);
    await f.start();
    const next = await f.finish({ stopReason: "end_turn" });
    expect(next.accountingSample).toBeUndefined();
  });

  it("rejected prompt retains actual same-round session cost as failed unknown evidence", async () => {
    const f = await setup();
    const turnId = await f.start();
    await f.native.usage({ amount: 2, currency: "EUR" });
    f.native.prompts[0]!.result.reject(new Error("response unavailable"));
    await tick();
    await tick();
    expect(f.terminals().at(-1)).toMatchObject({
      type: "turn_failed",
      turnId,
      accountingSample: {
        turnId,
        observations: [
          expect.objectContaining({
            value: 2,
            field: "totalCostUsd",
            coverage: "unknown",
            pricing: { kind: "provider-estimate", pricingSource: "unknown", currency: "EUR" },
          }),
        ],
      },
    });
  });

  it("reused client message ID never deduplicates distinct response-bound logical turns", async () => {
    const f = await setup();
    await f.start({ clientMessageId: "same-client-message" });
    const first = await f.finish();
    await f.start({ clientMessageId: "same-client-message" });
    const next = await f.finish(
      response(tokens({ inputTokens: 20, thoughtTokens: 2, totalTokens: 40 })),
    );
    expect(next.accountingSample?.observations[0]?.scopeId).not.toBe(
      first.accountingSample?.observations[0]?.scopeId,
    );
    const store = (await ledger()).store;
    await record(store, "first", first);
    const row = await record(store, "next", next);
    expect(row.usage).toBeUndefined();
    expect(projectCost(row.nativeAccounting!.observations[0]!.valueExact)).toBe(20);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("closed prompt response is suppressed", async () => {
    const f = await setup();
    await f.start();
    await f.session.close();
    const count = f.events.length;
    f.native.prompts[0]!.result.resolve(response());
    await tick();
    await tick();
    expect(f.events).toHaveLength(count);
  });

  it("Manager stages actual terminal evidence before afterStart with no legacy metadata leakage", async () => {
    const f = await setup();
    const { home } = await ledger();
    const accounting = createAgentInvocationAccounting(home, createTestLogger());
    const agent = { id: "agent", provider: "goose", config, persistence: null } as ManagedAgent;
    let onEvent: (event: AgentManagerEvent) => void = () => {};
    accounting.attach({
      getAgent: () => agent,
      subscribe(callback) {
        onEvent = callback;
        return () => {};
      },
    });
    f.session.subscribe((event) => onEvent({ type: "agent_stream", agentId: agent.id, event }));
    await accounting.accounting.beforeStart(agent, "staged");
    const turnId = await f.start();
    const terminal = await f.finish(response({ thoughtTokens: 1, totalTokens: 20 }));
    expect((await accounting.ledger.snapshot()).rows[0]?.nativeAccounting).toBeUndefined();
    await accounting.accounting.afterStart(agent, "staged", turnId);
    await accounting.stop();
    const row = (await accounting.ledger.snapshot()).rows[0]!;
    expect(row.nativeAccounting?.auxiliaryObservations).toHaveLength(2);
    expect(row.nativeAccounting?.unknownCoverage).toBe(true);
    expect(row.usage).toBeUndefined();
    expect(row.status).toBe("completed");
    expect(terminal.accountingSample?.observations).toHaveLength(0);
    for (const event of f.events) {
      const wire = serializeAgentStreamEvent(event);
      if (!wire) continue;
      expect(wire).not.toHaveProperty("accountingSample");
      expect(wire).not.toHaveProperty("accountingUsageKind");
    }
  });
});
