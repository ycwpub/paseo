import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { serializeAgentStreamEvent } from "../messages.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";

const homes: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
function native(value: number, sequence = 1, turnId = "turn") {
  return {
    turnId,
    observations: [
      {
        source: "test.native",
        field: "inputTokens" as const,
        value,
        sequence,
        basis: "invocation-cumulative" as const,
        scopeId: turnId,
        generation: { id: "g1", ordinal: 1 },
        coverage: "complete" as const,
      },
    ],
  };
}
async function setup() {
  const home = await mkdtemp(join(tmpdir(), "paseo-accounting-native-"));
  homes.push(home);
  const usage = createAgentInvocationAccounting(home, createTestLogger());
  const agent = {
    id: "agent",
    provider: "custom",
    persistence: null,
    config: { model: "config-model" },
    runtimeInfo: { model: "runtime-model" },
  } as ManagedAgent;
  let onEvent: (event: AgentManagerEvent) => void = () => {};
  usage.attach({
    subscribe: (callback, options) => {
      expect(options).toEqual({ replayState: false });
      onEvent = callback;
      return () => {};
    },
    getAgent: () => agent,
  });
  const emit = (event: AgentStreamEvent) =>
    onEvent({ type: "agent_stream", agentId: agent.id, event });
  await usage.accounting.beforeStart(agent, "call");
  return { usage, agent, emit };
}

describe("native invocation accounting wiring", () => {
  it("freezes admitted model and queued samples, and attributes session before staging flush", async () => {
    const { usage, agent, emit } = await setup();
    agent.runtimeInfo!.model = "later-model";
    emit({ type: "thread_started", provider: "custom", sessionId: "native-session" });
    const accountingSample = native(100);
    emit({
      type: "usage_updated",
      provider: "custom",
      turnId: "turn",
      usage: { inputTokens: 999 },
      accountingSample,
    });
    accountingSample.observations[0]!.value = 9999;
    await usage.accounting.afterStart(agent, "call", "turn");
    emit({
      type: "turn_completed",
      provider: "custom",
      turnId: "turn",
      accountingSample: native(150, 2),
    });
    await usage.stop();
    expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
      model: "runtime-model",
      turnId: "turn",
      sessionId: "native-session",
      usage: { inputTokens: 150 },
      status: "completed",
    });
  });

  it("does not charge context-window UI snapshots with no native accounting evidence", async () => {
    const { usage, agent, emit } = await setup();
    await usage.accounting.afterStart(agent, "call", "turn");
    emit({
      type: "usage_updated",
      provider: "custom",
      turnId: "turn",
      usage: { inputTokens: 1000, totalCostUsd: 9 },
    });
    emit({
      type: "turn_completed",
      provider: "custom",
      turnId: "turn",
      usage: { totalCostUsd: 99 },
    });
    await usage.stop();
    expect((await usage.ledger.snapshot()).rows[0]?.usage).toBeUndefined();
    expect((await usage.ledger.getBudget()).actualCostUsd).toBe(0);
  });

  it.each(["turn_completed", "turn_failed", "turn_canceled"] as const)(
    "flushes %s once and isolates the next invocation",
    async (type) => {
      const { usage, agent, emit } = await setup();
      await usage.accounting.afterStart(agent, "call", "turn");
      const event = {
        type,
        provider: "custom",
        turnId: "turn",
        error: "failed",
        reason: "canceled",
        accountingSample: native(7),
      } as AgentStreamEvent;
      emit(event);
      emit(event);
      await usage.accounting.beforeStart(agent, "next");
      await usage.accounting.afterStart(agent, "next", "next-turn");
      emit(event);
      emit({
        type: "usage_updated",
        provider: "custom",
        turnId: "next-turn",
        usage: {},
        accountingSample: native(3, 1, "next-turn"),
      });
      await usage.stop();
      expect(
        (await usage.ledger.snapshot()).rows.map((row) => [row.status, row.usage?.inputTokens]),
      ).toEqual([
        [
          { turn_completed: "completed", turn_failed: "failed", turn_canceled: "canceled" }[type],
          7,
        ],
        ["canceled", 3],
      ]);
    },
  );

  it("accounts synchronous failure samples even when startTurn never returned a turn ID", async () => {
    const { usage } = await setup();
    await usage.accounting.failed("call", true, [
      { type: "thread_started", provider: "custom", sessionId: "session" },
      {
        type: "turn_failed",
        provider: "custom",
        turnId: "turn",
        error: "start failed",
        accountingSample: native(5),
      },
    ]);
    expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
      status: "failed",
      turnId: "turn",
      sessionId: "session",
      usage: { inputTokens: 5 },
    });
    await usage.stop();
  });

  it("retains staged failure usage even if the cleanup correlation update fails", async () => {
    const { usage, agent } = await setup();
    await usage.accounting.afterStart(agent, "call", "turn");
    vi.spyOn(usage.ledger, "update").mockRejectedValueOnce(new Error("cleanup update failed"));
    await expect(
      usage.accounting.failed("call", true, [
        {
          type: "usage_updated",
          provider: "custom",
          turnId: "turn",
          usage: {},
          accountingSample: native(5),
        },
      ]),
    ).rejects.toThrow("cleanup update failed");
    expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
      status: "failed",
      usage: { inputTokens: 5 },
    });
    await usage.stop();
  });

  it("degrades staging overflow rather than claiming complete coverage", async () => {
    const { usage, agent, emit } = await setup();
    for (let i = 1; i <= 65; i++)
      emit({
        type: "usage_updated",
        provider: "custom",
        turnId: "turn",
        usage: {},
        accountingSample: native(i, i),
      });
    await usage.accounting.afterStart(agent, "call", "turn");
    await usage.stop();
    expect((await usage.ledger.snapshot()).rows[0]?.nativeAccounting?.unknownCoverage).toBe(true);
  });

  it("does not broadcast cursor metadata on the existing wire", () => {
    const event: AgentStreamEvent = {
      type: "turn_completed",
      provider: "codex",
      turnId: "turn",
      usage: { inputTokens: 3 },
      accountingSample: native(3),
    };
    expect(serializeAgentStreamEvent(event)).toEqual({
      type: "turn_completed",
      provider: "codex",
      turnId: "turn",
      usage: { inputTokens: 3 },
    });
    expect(serializeAgentStreamEvent({ ...event, type: "usage_updated", usage: {} })).toBeNull();
  });

  it("flushes unassociated shutdown staging through the same native normalizer", async () => {
    const { usage, emit } = await setup();
    emit({ type: "thread_started", provider: "custom", sessionId: "session" });
    emit({
      type: "usage_updated",
      provider: "custom",
      turnId: "turn",
      usage: {},
      accountingSample: native(5),
    });
    await usage.stop();
    expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
      status: "canceled",
      turnId: "turn",
      sessionId: "session",
      usage: { inputTokens: 5 },
    });
  });

  it("ignores old terminal samples even if their outer event has no turn ID", async () => {
    const { usage, agent, emit } = await setup();
    await usage.accounting.afterStart(agent, "call", "turn");
    emit({
      type: "turn_completed",
      provider: "custom",
      accountingSample: native(999, 1, "old-turn"),
    });
    emit({
      type: "usage_updated",
      provider: "custom",
      turnId: "turn",
      usage: {},
      accountingSample: native(5),
    });
    await usage.stop();
    expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
      status: "canceled",
      usage: { inputTokens: 5 },
    });
  });

  it("freezes already-associated samples before the asynchronous write queue runs", async () => {
    const { usage, agent, emit } = await setup();
    await usage.accounting.afterStart(agent, "call", "turn");
    const accountingSample = native(5);
    emit({
      type: "usage_updated",
      provider: "custom",
      turnId: "turn",
      usage: {},
      accountingSample,
    });
    accountingSample.observations[0]!.value = 999;
    emit({
      type: "usage_updated",
      provider: "custom",
      turnId: "turn",
      usage: {},
      accountingSample: native(7, 2),
    });
    await usage.stop();
    expect((await usage.ledger.snapshot()).rows[0]?.usage?.inputTokens).toBe(7);
  });

  it("freezes failure session evidence before awaiting queued writes", async () => {
    const { usage } = await setup();
    const thread: AgentStreamEvent = {
      type: "thread_started",
      provider: "custom",
      sessionId: "original-session",
    };
    const failure = usage.accounting.failed("call", true, [
      thread,
      {
        type: "turn_failed",
        provider: "custom",
        turnId: "turn",
        error: "failed",
        accountingSample: native(5),
      },
    ]);
    thread.sessionId = "mutated-session";
    await failure;
    expect((await usage.ledger.snapshot()).rows[0]?.sessionId).toBe("original-session");
    await usage.stop();
  });
});
