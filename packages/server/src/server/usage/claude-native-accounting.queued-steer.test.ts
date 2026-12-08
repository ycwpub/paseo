import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import pino from "pino";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { ClaudeAgentClient } from "../agent/providers/claude/agent.js";
import { InvocationLedger } from "./invocation-ledger.js";
import { ClaudeNativeAccounting } from "./claude-native-accounting.js";
import type { NativeUsageSample } from "./native-usage-sample.js";

type Terminal = Extract<AgentStreamEvent, { type: "turn_completed" | "turn_failed" }>;

async function drain() {
  for (let i = 0; i < 8; i++) await flush();
}

async function fixture() {
  const queries: ReturnType<typeof makeQuery>[] = [];
  function makeQuery(prompt: AsyncIterable<SDKUserMessage>) {
    const messages: Record<string, unknown>[] = [];
    const waiters: Array<(value: IteratorResult<Record<string, unknown>>) => void> = [];
    let ended = false;
    const query = {
      prompts: [] as SDKUserMessage[],
      emit(message: Record<string, unknown>) {
        const waiter = waiters.shift();
        if (waiter) waiter({ done: false, value: message });
        else messages.push(message);
      },
      end() {
        ended = true;
        for (const waiter of waiters.splice(0)) waiter({ done: true, value: undefined });
      },
      async next() {
        const message = messages.shift();
        if (message) return { done: false, value: message };
        if (ended) return { done: true, value: undefined };
        return new Promise<IteratorResult<Record<string, unknown>>>((resolve) =>
          waiters.push(resolve),
        );
      },
      [Symbol.asyncIterator]() {
        return this;
      },
      close() {
        this.end();
      },
      async return() {
        this.end();
        return { done: true, value: undefined };
      },
      interrupt: vi.fn(async () => {}),
      cancelAsyncMessage: vi.fn(async (_uuid: string) => true),
      supportedModels: async () => [],
      supportedCommands: async () => [],
      setPermissionMode: async () => {},
      setModel: async () => {},
      applyFlagSettings: async () => {},
    };
    void (async () => {
      for await (const value of prompt) query.prompts.push(value);
    })();
    return query;
  }
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    queryFactory: ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) => {
      const query = makeQuery(prompt);
      queries.push(query);
      return query;
    },
    resolveBinary: async () => "/fixture/claude",
  });
  const session = await client.createSession({
    provider: "claude",
    cwd: "/tmp/paseo-u2a2-queued-steer",
    model: "opus",
  });
  onTestFinished(() => session.close());
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const first = await session.startTurn("foreground A");
  await drain();
  const query = queries[0]!;
  function terminal(turnId: string) {
    return events.find(
      (event): event is Terminal =>
        (event.type === "turn_completed" || event.type === "turn_failed") &&
        event.turnId === turnId,
    );
  }
  async function steer(turnId = first.turnId) {
    expect(await session.steerActiveTurn("queued follow-up", { expectedTurnId: turnId })).toEqual({
      status: "accepted",
    });
    await drain();
    return query.prompts.at(-1)!;
  }
  async function wake(prompt?: SDKUserMessage) {
    query.emit(rootStream(prompt));
    await drain();
    const started = events.findLast((event) => event.type === "turn_started")!;
    expect(started.turnId).not.toBe(first.turnId);
    return started.turnId!;
  }
  return { session, query, queries, first, events, terminal, steer, wake };
}

function result(input: number, prompt?: SDKUserMessage, queued = 0) {
  return {
    type: "result",
    subtype: "success",
    session_id: "native-claude",
    uuid: `result-${input}`,
    user_message_uuid: prompt?.uuid,
    queued_turn_count: queued,
    result: "",
    total_cost_usd: input / 100,
    usage: { input_tokens: 10, output_tokens: 4 },
    modelUsage: {
      opus: {
        inputTokens: input,
        outputTokens: input / 2,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        costUSD: input / 100,
        costBasis: "list",
      },
    },
  };
}

function lifecycle(prompt: SDKUserMessage, state: string) {
  return {
    type: "command_lifecycle",
    command_uuid: prompt.uuid,
    state,
    session_id: "native-claude",
  };
}

function rootStream(prompt?: SDKUserMessage) {
  return {
    type: "stream_event",
    uuid: `stream-${prompt?.uuid ?? "legacy"}`,
    session_id: "native-claude",
    parent_tool_use_id: null,
    user_message_uuid: prompt?.uuid,
    event: {
      type: "message_start",
      message: {
        id: `assistant-${prompt?.uuid ?? "legacy"}`,
        type: "message",
        role: "assistant",
        model: "opus",
        content: [],
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
  };
}

async function ledger() {
  const home = await mkdtemp(join(tmpdir(), "paseo-queued-steer-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const usage = new InvocationLedger(home);
  return async (id: string, sample: NativeUsageSample) => {
    await usage.begin({ invocationId: id, agentId: "agent", provider: "claude" });
    await usage.update(id, { turnId: sample.turnId, sessionId: sample.nativeSessionId });
    await usage.recordSample(id, sample);
    return (await usage.snapshot()).rows.find((row) => row.invocationId === id)!;
  };
}

describe("Claude queued steer identity", () => {
  test.each(["legacy", "root A", "root S while A held"] as const)(
    "delayed A result preserves a next native command already started and completed: %s",
    async (replyJoin) => {
      const { query, first, terminal, steer, wake } = await fixture();
      const record = await ledger();
      const a = query.prompts[0]!;
      const s = await steer();
      if (replyJoin !== "legacy") query.emit(rootStream(a));
      query.emit(lifecycle(s, "queued"));
      query.emit(lifecycle(a, "completed"));
      query.emit(lifecycle(s, "started"));
      if (replyJoin === "root S while A held") query.emit(rootStream(s));
      query.emit(lifecycle(s, "completed"));
      query.emit(result(20, a, 0));
      await drain();
      const firstSample = terminal(first.turnId)?.accountingSample;
      expect(firstSample?.turnId).toBe(first.turnId);
      const rowA = await record("a", firstSample!);
      expect(rowA.usage?.inputTokens).toBe(20);
      const b = await wake(replyJoin === "root S while A held" ? undefined : s);
      query.emit(result(40, s));
      await drain();
      const sampleB = terminal(b)?.accountingSample;
      expect(sampleB?.turnId).toBe(b);
      const rowB = await record("b", sampleB!);
      expect(rowB.usage).toMatchObject({ inputTokens: 20, totalCostUsd: 0.2 });
      expect(rowA.usage?.totalCostUsd).toBe(0.2);
    },
  );

  test("unsupported current_user_message_uuid cannot override a held foreground result", async () => {
    const { query, first, terminal, steer, wake } = await fixture();
    const s = await steer();
    query.emit(lifecycle(query.prompts[0]!, "completed"));
    query.emit(lifecycle(s, "started"));
    query.emit({
      type: "system",
      subtype: "status",
      status: "requesting",
      current_user_message_uuid: s.uuid,
      session_id: "native-claude",
    });
    query.emit(result(20, query.prompts[0], 1));
    await drain();
    expect(terminal(first.turnId)?.accountingSample?.turnId).toBe(first.turnId);
    const b = await wake(s);
    query.emit(result(40, s));
    await drain();
    expect(terminal(b)?.accountingSample?.turnId).toBe(b);
  });

  test("a stale root of completed A cannot replace the held native S fold scope", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const a = query.prompts[0]!;
    const s = await steer();
    const t = await steer();
    query.emit(rootStream(a));
    query.emit(lifecycle(a, "completed"));
    query.emit(lifecycle(s, "started"));
    query.emit(rootStream(s));
    query.emit(rootStream(a));
    query.emit(lifecycle(t, "started"));
    query.emit(result(20, a, 1));
    await drain();
    const b = await wake();
    query.emit(result(40, s));
    await drain();
    expect(terminal(b)?.accountingSample?.turnId).toBe(b);
    const c = await wake();
    query.emit(lifecycle(t, "completed"));
    query.emit(result(60, t));
    await drain();
    expect(terminal(c)).toBeUndefined();
    query.emit(result(80));
    await drain();
    expect(terminal(c)?.type).toBe("turn_completed");
  });

  test.each(["child", "ping", "status", "old", "foreign"] as const)(
    "%s UUID frame cannot replace a verified root first-stream join",
    async (kind) => {
      const { query, terminal, steer, wake } = await fixture();
      const a = query.prompts[0]!;
      const s = await steer();
      const t = await steer();
      query.emit(result(20, a, 2));
      await drain();
      const b = await wake(s);
      const frame: Record<string, unknown> = rootStream(t);
      if (kind === "child") frame.parent_tool_use_id = "child-tool";
      if (kind === "ping") frame.event = { type: "ping" };
      if (kind === "status") {
        frame.type = "system";
        frame.subtype = "status";
        frame.status = "requesting";
      }
      if (kind === "old") frame.user_message_uuid = a.uuid;
      if (kind === "foreign") frame.user_message_uuid = "foreign";
      query.emit(frame);
      query.emit(result(30, t, 1));
      await drain();
      expect(terminal(b)).toBeUndefined();
      query.emit(result(40, s, 1));
      await drain();
      expect(terminal(b)?.accountingSample?.turnId).toBe(b);
      const c = await wake(t);
      query.emit(result(60, t));
      await drain();
      expect(terminal(c)?.accountingSample?.turnId).toBe(c);
    },
  );

  test("completion alone under a verified root is not proof of same-turn consumption", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const s = await steer();
    query.emit(rootStream(query.prompts[0]));
    query.emit(lifecycle(s, "completed"));
    query.emit(result(20, query.prompts[0], 0));
    await drain();
    const b = await wake(s);
    query.emit(result(40, s));
    await drain();
    expect(terminal(b)?.accountingSample?.turnId).toBe(b);
  });

  test("zero queue count on held A cannot retire backlog acknowledged in native S", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const a = query.prompts[0]!;
    const s = await steer();
    const t = await steer();
    query.emit(rootStream(a));
    query.emit(lifecycle(a, "completed"));
    query.emit(lifecycle(s, "started"));
    query.emit(rootStream(s));
    query.emit(lifecycle(t, "queued"));
    query.emit(result(20, a, 0));
    await drain();
    const b = await wake();
    query.emit(result(40, s, 1));
    await drain();
    expect(terminal(b)?.type).toBe("turn_completed");
    const c = await wake(t);
    query.emit(result(60, t));
    await drain();
    expect(terminal(c)?.accountingSample?.turnId).toBe(c);
  });

  test("Q1 echoed queued UUID terminalizes its autonomous turn and accounts only its model delta", async () => {
    const { query, first, terminal, steer, wake } = await fixture();
    const record = await ledger();
    const queued = await steer();
    expect(query.prompts).toHaveLength(2);
    expect(queued.priority).toBe("next");
    query.emit(result(20, query.prompts[0], 1));
    await drain();
    const a = terminal(first.turnId)!;
    expect(a?.accountingSample?.turnId).toBe(first.turnId);
    await record("a", a.accountingSample!);
    const b = await wake();
    query.emit(result(40, queued));
    await drain();
    const final = terminal(b);
    expect(final?.type).toBe("turn_completed");
    expect(final?.accountingSample).toMatchObject({ turnId: b, nativeSessionId: "native-claude" });
    expect(final!.accountingSample!.observations[0]?.scopeId).toBe(
      a.accountingSample!.observations[0]?.scopeId,
    );
    const row = await record("b", final!.accountingSample!);
    expect(row.usage).toMatchObject({ inputTokens: 20, outputTokens: 10, totalCostUsd: 0.2 });
    expect(row.nativeAccounting?.unknownCoverage).toBe(false);
  });

  test("multiple accepted queued steers survive distinct autonomous rounds", async () => {
    const { query, first, terminal, steer, wake } = await fixture();
    const s = await steer();
    const t = await steer();
    query.emit(result(20, query.prompts[0], 2));
    await drain();
    expect(terminal(first.turnId)?.type).toBe("turn_completed");
    const b = await wake();
    query.emit(result(40, s, 1));
    await drain();
    expect(terminal(b)?.accountingSample?.turnId).toBe(b);
    const u = await wake();
    query.emit(result(60, t));
    await drain();
    expect(terminal(u)?.accountingSample?.turnId).toBe(u);
    expect(u).not.toBe(b);
  });

  test("a steer submitted during an autonomous turn cannot erase an older unconsumed steer", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const s = await steer();
    const t = await steer();
    query.emit(result(20, query.prompts[0], 2));
    await drain();
    const b = await wake();
    const u = await steer(b);
    query.emit(result(40, s, 2));
    await drain();
    expect(terminal(b)?.type).toBe("turn_completed");
    const c = await wake();
    query.emit(result(60, t, 1));
    await drain();
    expect(terminal(c)?.type).toBe("turn_completed");
    const d = await wake();
    query.emit(result(80, u));
    await drain();
    expect(terminal(d)?.type).toBe("turn_completed");
  });

  test.each(["before result", "after result"] as const)(
    "a queued native turn lifecycle completes %s without losing its echoed result",
    async (order) => {
      const { query, terminal, steer, wake } = await fixture();
      const s = await steer();
      query.emit(lifecycle(s, "queued"));
      query.emit(result(20, query.prompts[0], 1));
      await drain();
      // A fresh queued command starts while the provider is between turns.
      query.emit(lifecycle(s, "started"));
      await drain();
      const b = await wake();
      if (order === "before result") query.emit(lifecycle(s, "completed"));
      query.emit(result(40, s));
      if (order === "after result") query.emit(lifecycle(s, "completed"));
      await drain();
      expect(terminal(b)?.accountingSample?.turnId).toBe(b);
      const c = await wake();
      query.emit({ ...result(40, s), uuid: "duplicate-trigger-new-result" });
      await drain();
      expect(terminal(c)).toBeUndefined();
      query.emit(result(60));
      await drain();
      expect(terminal(c)?.accountingSample?.observations[0]?.value).toBe(60);
    },
  );

  test("duplicate, old foreground, and foreign UUIDs cannot terminalize B or advance its usage", async () => {
    const { query, first, terminal, steer, wake } = await fixture();
    const record = await ledger();
    const s = await steer();
    const a = result(20, query.prompts[0], 1);
    query.emit(a);
    await drain();
    await record("a", terminal(first.turnId)!.accountingSample!);
    const b = await wake();
    query.emit(a);
    query.emit({ ...result(300, query.prompts[0]), uuid: "old-A-new-result" });
    query.emit({ ...result(400), user_message_uuid: "foreign", uuid: "foreign-result" });
    await drain();
    expect(terminal(b)).toBeUndefined();
    query.emit(result(40, s));
    await drain();
    const final = terminal(b)!;
    expect(final.accountingSample?.turnId).toBe(b);
    expect((await record("b", final.accountingSample!)).usage?.inputTokens).toBe(20);
  });

  test("a same-turn folded steer cannot become a later autonomous trigger", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const s = await steer();
    const t = await steer();
    query.emit(rootStream(query.prompts[0]));
    query.emit(lifecycle(s, "queued"));
    query.emit(lifecycle(s, "started"));
    query.emit(lifecycle(s, "completed"));
    query.emit(result(20, query.prompts[0], 1));
    await drain();
    const b = await wake();
    query.emit(result(30, s));
    await drain();
    expect(terminal(b)).toBeUndefined();
    query.emit(result(40, t));
    await drain();
    expect(terminal(b)?.type).toBe("turn_completed");
  });

  test.each(["cancelled", "discarded", "refused"] as const)(
    "native %s retires only that queued UUID even across turn boundaries",
    async (state) => {
      const { query, terminal, steer, wake } = await fixture();
      const s = await steer();
      const t = await steer();
      query.emit(result(20, query.prompts[0], 2));
      await drain();
      const b = await wake();
      query.emit(rootStream(s));
      query.emit(lifecycle(s, state));
      query.emit(result(30, s));
      await drain();
      expect(terminal(b)).toBeUndefined();
      query.emit(result(40, t));
      await drain();
      expect(terminal(b)?.type).toBe("turn_completed");
    },
  );

  test.each([true, false] as const)(
    "interrupt retires queued UUID even when native cancel returns %s",
    async (cancelled) => {
      const { session, query, terminal, steer } = await fixture();
      const record = await ledger();
      const s = await steer();
      query.cancelAsyncMessage.mockResolvedValue(cancelled);
      await session.interrupt();
      await drain();
      expect(query.cancelAsyncMessage).toHaveBeenCalledWith(s.uuid);
      const b = await session.startTurn("recovery B");
      await drain();
      query.emit(result(30, s));
      await drain();
      expect(terminal(b.turnId)).toBeUndefined();
      query.emit(result(40, query.prompts.at(-1)));
      await drain();
      const sample = terminal(b.turnId)!.accountingSample!;
      expect(sample.turnId).toBe(b.turnId);
      expect(sample.observations[0]?.coverage).toBe("unknown");
      expect((await record("b", sample)).usage?.inputTokens).toBeUndefined();
    },
  );

  test("autonomous interrupt with no native result preserves an unknown consumption prefix", async () => {
    const { session, query, first, terminal, steer, wake } = await fixture();
    const record = await ledger();
    const s = await steer();
    query.emit(result(20, query.prompts[0], 1));
    await drain();
    await record("a", terminal(first.turnId)!.accountingSample!);
    const b = await wake();
    await steer(b);
    await session.interrupt();
    await drain();
    const c = await session.startTurn("recovery");
    await drain();
    query.emit(result(30, s));
    await drain();
    expect(terminal(c.turnId)).toBeUndefined();
    query.emit(result(60, query.prompts.at(-1)));
    await drain();
    const sample = terminal(c.turnId)!.accountingSample!;
    expect(sample.observations[0]?.coverage).toBe("unknown");
    expect((await record("c", sample)).usage?.inputTokens).toBeUndefined();
  });

  test("a replacement query cannot inherit pending UUIDs or cumulative accounting zero", async () => {
    const { session, query, queries, terminal, steer } = await fixture();
    const s = await steer();
    query.end();
    await drain();
    const b = await session.startTurn("new query");
    await drain();
    expect(queries).toHaveLength(2);
    const replacement = queries[1]!;
    replacement.emit(result(30, s));
    await drain();
    expect(terminal(b.turnId)).toBeUndefined();
    replacement.emit(result(40, replacement.prompts[0]));
    await drain();
    expect(terminal(b.turnId)?.accountingSample?.observations[0]).toMatchObject({
      value: 40,
      coverage: "complete",
      baseline: { value: 0, sequence: 0 },
    });
  });

  test.each(["throwing", "closed"] as const)(
    "%s input never fabricates accepted steer ownership",
    async (state) => {
      const { session, query, terminal, wake } = await fixture();
      const internal = session as unknown as {
        input: { push(message: SDKUserMessage): void; end(): void };
        toSdkUserMessage(prompt: string): SDKUserMessage;
      };
      const message = internal.toSdkUserMessage("rejected");
      const convert = vi.spyOn(internal, "toSdkUserMessage").mockReturnValueOnce(message);
      onTestFinished(() => convert.mockRestore());
      if (state === "closed") internal.input.end();
      else {
        const push = vi.spyOn(internal.input, "push").mockImplementationOnce(() => {
          throw new Error("write rejected");
        });
        onTestFinished(() => push.mockRestore());
      }
      await expect(
        session.steerActiveTurn("rejected", { expectedTurnId: "foreground-turn-1" }),
      ).rejects.toThrow();
      expect(query.prompts).toHaveLength(1);
      query.emit(result(20, query.prompts[0], 1));
      await drain();
      const b = await wake();
      query.emit(result(30, message));
      await drain();
      expect(terminal(b)).toBeUndefined();
      query.emit(result(40));
      await drain();
      expect(terminal(b)?.type).toBe("turn_completed");
    },
  );

  test("zero queue metadata retires acknowledged backlog but not a send still in transit", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const acknowledged = await steer();
    const inTransit = await steer();
    query.emit(lifecycle(acknowledged, "queued"));
    query.emit(result(20, query.prompts[0], 0));
    await drain();
    const b = await wake();
    query.emit(result(30, acknowledged));
    await drain();
    expect(terminal(b)).toBeUndefined();
    query.emit(result(40, inTransit));
    await drain();
    expect(terminal(b)?.type).toBe("turn_completed");
  });

  test("ownership capacity rejects delivery instead of reporting an untrackable accepted steer", async () => {
    const { session, query, first, terminal, steer, wake } = await fixture();
    let s!: SDKUserMessage;
    for (let i = 0; i < 63; i++) s = await steer();
    expect(query.prompts).toHaveLength(64);
    expect(
      await session.steerActiveTurn("over capacity", { expectedTurnId: first.turnId }),
    ).toEqual({
      status: "unavailable",
    });
    await drain();
    expect(query.prompts).toHaveLength(64);
    query.emit(result(20, query.prompts[0], 63));
    await drain();
    const b = await wake();
    query.emit(result(40, s, 62));
    await drain();
    expect(terminal(b)?.type).toBe("turn_completed");
  });

  test("root first-stream identity rejects another known pending UUID for the consuming turn", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const s = await steer();
    const t = await steer();
    query.emit(result(20, query.prompts[0], 2));
    await drain();
    const b = await wake(s);
    query.emit(result(30, t, 1));
    await drain();
    expect(terminal(b)).toBeUndefined();
    query.emit(result(40, s, 1));
    await drain();
    expect(terminal(b)?.accountingSample?.turnId).toBe(b);
    const c = await wake();
    query.emit(result(60, t));
    await drain();
    expect(terminal(c)?.accountingSample?.turnId).toBe(c);
  });

  test("an unknown root first-stream UUID cannot claim an accepted queued UUID", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const s = await steer();
    query.emit(result(20, query.prompts[0], 1));
    await drain();
    const b = await wake({ ...s, uuid: "foreign" });
    query.emit(result(40, s));
    await drain();
    expect(terminal(b)?.type).toBe("turn_completed");
  });

  test("a started same-turn fold is retired even when its completed marker arrives late", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const s = await steer();
    const t = await steer();
    query.emit(rootStream(query.prompts[0]));
    query.emit(lifecycle(s, "started"));
    query.emit(result(20, query.prompts[0], 1));
    await drain();
    const b = await wake();
    query.emit(lifecycle(s, "completed"));
    query.emit(result(30, s));
    await drain();
    expect(terminal(b)).toBeUndefined();
    query.emit(result(40, t));
    await drain();
    expect(terminal(b)?.type).toBe("turn_completed");
  });

  test("a next-round started marker before a held foreground result cannot bind to the visible foreground", async () => {
    const { query, terminal, steer, wake } = await fixture();
    const s = await steer();
    query.emit(lifecycle(s, "queued"));
    query.emit(lifecycle(s, "started"));
    query.emit(result(20, query.prompts[0], 0));
    await drain();
    const b = await wake();
    query.emit(result(40, s));
    query.emit(lifecycle(s, "completed"));
    await drain();
    expect(terminal(b)?.type).toBe("turn_completed");
  });

  test("synthetic autonomous end-turn retires consumed UUIDs but retains an unconsumed accepted steer", async () => {
    const { session, query, terminal, steer, wake } = await fixture();
    const s = await steer();
    const t = await steer();
    query.emit(result(20, query.prompts[0], 2));
    await drain();
    await wake(s);
    await drain();
    const c = await session.startTurn("new foreground");
    await drain();
    query.emit(result(30, s, 1));
    await drain();
    expect(terminal(c.turnId)).toBeUndefined();
    query.emit(result(40, query.prompts.at(-1), 1));
    await drain();
    expect(terminal(c.turnId)?.type).toBe("turn_completed");
    const d = await wake();
    query.emit(result(60, t));
    await drain();
    expect(terminal(d)?.accountingSample?.turnId).toBe(d);
  });

  test("a missing queued final never reuses the previous native usage sample", async () => {
    const { query, first, terminal, steer, wake } = await fixture();
    await steer();
    query.emit(result(20, query.prompts[0], 1));
    await drain();
    expect(terminal(first.turnId)?.accountingSample).toBeDefined();
    const b = await wake();
    query.end();
    await drain();
    expect(terminal(b)?.type).toBe("turn_failed");
    expect(terminal(b)?.accountingSample).toBeUndefined();
  });
});

describe("Claude prompt ownership bounds", () => {
  test("count limit cannot evict the live foreground ownership to admit more pending UUIDs", () => {
    const query = {};
    const accounting = new ClaudeNativeAccounting(() => ({ query, turnId: "a", closed: false }));
    accounting.queryCreated(query);
    accounting.promptSubmitted(query, "a", "a");
    for (let i = 0; i < 65; i++) accounting.promptSubmitted(query, "a", `s-${i}`, true);
    const native = result(20);
    expect(
      accounting.acceptMessage(query, "a", { ...native, user_message_uuid: "s-64" } as SDKMessage),
    ).toBe(false);
    expect(
      accounting.acceptMessage(query, "a", { ...native, user_message_uuid: "a" } as SDKMessage),
    ).toBe(true);
  });

  test("pending UUID expires after 24 hours without allowing native lifecycle to resurrect it", () => {
    let now = 1000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    onTestFinished(() => clock.mockRestore());
    const query = {};
    let turnId = "a";
    const accounting = new ClaudeNativeAccounting(() => ({ query, turnId, closed: false }));
    accounting.queryCreated(query);
    accounting.promptSubmitted(query, "a", "s", true);
    now += 24 * 60 * 60 * 1000;
    turnId = "b";
    accounting.acceptMessage(query, "b", {
      type: "command_lifecycle",
      command_uuid: "s",
      state: "started",
    } as unknown as SDKMessage);
    expect(
      accounting.acceptMessage(query, "b", { ...result(40), user_message_uuid: "s" } as SDKMessage),
    ).toBe(false);
  });
});
