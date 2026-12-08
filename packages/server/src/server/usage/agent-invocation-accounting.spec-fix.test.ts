import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager, type AgentManagerEvent, type ManagedAgent } from "../agent/agent-manager.js";
import type { AgentRunState } from "../agent/agent-run-state.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { serializeAgentStreamEvent } from "../messages.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import type { NativeUsageSample } from "./native-usage-sample.js";

function sample(value = 5, sequence = 1): NativeUsageSample {
  return {
    turnId: "turn",
    observations: [
      {
        source: "fixture.native",
        field: "inputTokens",
        value,
        sequence,
        basis: "session-cumulative",
        baseline: { value: 0, sequence: 0 },
        scopeId: "native-scope",
        generation: { id: "generation", ordinal: 1 },
        coverage: "complete",
      },
      {
        source: "fixture.native",
        field: "totalCostUsd",
        value,
        sequence,
        basis: "invocation-cumulative",
        scopeId: "native-cost",
        generation: { id: "generation", ordinal: 1 },
        coverage: "complete",
        pricing: { kind: "billed", pricingSource: "list", currency: "USD" },
      },
    ],
  };
}
function terminal(
  accountingSample?: NativeUsageSample,
): Extract<AgentStreamEvent, { type: "turn_completed" }> {
  return { type: "turn_completed", provider: "codex", turnId: "turn", accountingSample };
}
interface ManagerBoundary {
  runs: AgentRunState;
  steerEventBarriers: Map<string, { events: AgentStreamEvent[] }>;
  enqueueSessionEvent(agentId: string, event: AgentStreamEvent): void;
  drainSessionEvents(agentId: string): Promise<void>;
}

describe("U2a1 SPEC P1 Manager sample boundary", () => {
  it.each(["pending-run", "steer-barrier", "async-queue"])(
    "snapshots nested accounting evidence at the real Manager %s boundary",
    async (boundary) => {
      const home = await mkdtemp(join(tmpdir(), "paseo-spec-manager-freeze-"));
      const logger = createTestLogger();
      const usage = createAgentInvocationAccounting(home, logger);
      const manager = new AgentManager({ clients: createTestAgentClients(), logger });
      const internal = manager as unknown as ManagerBoundary;
      usage.attach(manager);
      const agent = await manager.createAgent(
        { provider: "codex", cwd: home, modeId: "full-access" },
        undefined,
        {},
      );
      const pending = internal.runs.createPendingRun(agent.id);
      const barrier = { events: [] as AgentStreamEvent[] };
      const published: AgentStreamEvent[] = [];
      manager.subscribe(
        (message) => {
          if (message.type === "agent_stream") published.push(message.event);
        },
        { replayState: false },
      );
      try {
        await usage.accounting.beforeStart(agent, pending.token);
        if (boundary === "async-queue") {
          pending.started = true;
          await usage.accounting.afterStart(agent, pending.token, "turn");
        } else if (boundary === "steer-barrier") {
          internal.steerEventBarriers.set(agent.id, barrier);
        }
        const original = sample();
        const expected = sample();
        const uiUsage = { inputTokens: 99, totalCostUsd: 99 };
        const event: AgentStreamEvent = { ...terminal(original), usage: uiUsage };
        internal.enqueueSessionEvent(agent.id, event);
        original.turnId = "mutated-turn";
        for (const observation of original.observations) {
          observation.value = 999;
          observation.generation.id = "mutated-generation";
          observation.generation.ordinal = 999;
          if (observation.baseline) observation.baseline.value = 999;
          if (observation.pricing) {
            observation.pricing.currency = "EUR";
            observation.pricing.pricingSource = "unknown";
          }
        }
        original.observations.push({ ...original.observations[0]!, scopeId: "mutated-scope" });
        let retained: AgentStreamEvent | undefined;
        if (boundary === "async-queue") {
          await internal.drainSessionEvents(agent.id);
          retained = published.find((entry) => entry.type === "turn_completed");
        } else {
          const events = boundary === "pending-run" ? pending.stagedEvents : barrier.events;
          retained = events[0];
          await usage.accounting.failed(pending.token, true, events);
        }
        await usage.stop();
        expect(retained).toMatchObject({ accountingSample: expected });
        expect(retained && "usage" in retained && retained.usage).toBe(uiUsage);
        expect(serializeAgentStreamEvent(retained!)).toMatchObject({ usage: uiUsage });
        expect(serializeAgentStreamEvent(retained!)).not.toHaveProperty("accountingSample");
        expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
          usage: { inputTokens: 5, totalCostUsd: 5 },
          nativeAccounting: {
            unknownCoverage: false,
            observations: [
              { baseline: { value: 0, sequence: 0 }, generation: { id: "generation", ordinal: 1 } },
              {
                generation: { id: "generation", ordinal: 1 },
                pricing: { kind: "billed", pricingSource: "list", currency: "USD" },
              },
            ],
          },
        });
      } finally {
        internal.steerEventBarriers.delete(agent.id);
        internal.runs.clearAgentRun(agent.id);
        await manager.closeAgent(agent.id);
        await usage.stop();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it.each(["invalid", "uncloneable", "unreadable-sample"])(
    "does not abort the real Manager when accounting evidence is %s",
    async (kind) => {
      const home = await mkdtemp(join(tmpdir(), "paseo-spec-manager-invalid-"));
      const logger = createTestLogger();
      const usage = createAgentInvocationAccounting(home, logger);
      const manager = new AgentManager({ clients: createTestAgentClients(), logger });
      const internal = manager as unknown as ManagerBoundary;
      usage.attach(manager);
      const agent = await manager.createAgent(
        { provider: "codex", cwd: home, modeId: "full-access" },
        undefined,
        {},
      );
      try {
        await usage.accounting.beforeStart(agent, "call");
        await usage.accounting.afterStart(agent, "call", "turn");
        const accountingSample = sample();
        if (kind === "invalid") accountingSample.observations[0]!.value = -1;
        else
          Object.defineProperty(accountingSample.observations[0], "value", {
            get: () => {
              throw new Error("Cannot clone provider evidence");
            },
          });
        const event = terminal(accountingSample);
        if (kind === "unreadable-sample")
          Object.defineProperty(event, "accountingSample", {
            get: () => {
              throw new Error("Cannot read provider evidence");
            },
          });
        expect(() => internal.enqueueSessionEvent(agent.id, event)).not.toThrow();
        await internal.drainSessionEvents(agent.id);
        await usage.stop();
        expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
          status: "completed",
          nativeAccounting: { unknownCoverage: true },
        });
        expect((await usage.ledger.snapshot()).rows[0]?.usage).toBeUndefined();
      } finally {
        await manager.closeAgent(agent.id);
        await usage.stop();
        await rm(home, { recursive: true, force: true });
      }
    },
  );
});

async function setupAccounting(home: string) {
  const usage = createAgentInvocationAccounting(home, createTestLogger());
  const agent = { id: "agent", provider: "codex", persistence: null } as ManagedAgent;
  let listener: (message: AgentManagerEvent) => void = () => {};
  usage.attach({
    getAgent: () => agent,
    subscribe: (callback) => {
      listener = callback;
      return () => {};
    },
  });
  await usage.accounting.beforeStart(agent, "call");
  const emit = (event: AgentStreamEvent) =>
    listener({ type: "agent_stream", agentId: agent.id, event });
  return { usage, agent, emit };
}

describe("U2a1 SPEC P2 terminal coverage", () => {
  it("marks associated ordinary terminal foreign-session evidence unknown without charging it", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-spec-terminal-foreign-session-"));
    const { usage, agent, emit } = await setupAccounting(home);
    try {
      emit({ type: "thread_started", provider: "codex", sessionId: "session" });
      await usage.accounting.afterStart(agent, "call", "turn");
      const priorSample = sample(5);
      priorSample.nativeSessionId = "session";
      priorSample.observations[1]!.value = 0.5;
      emit({
        type: "usage_updated",
        provider: "codex",
        turnId: "turn",
        usage: {},
        accountingSample: priorSample,
      });
      const finalSample = sample(7, 2);
      finalSample.nativeSessionId = "foreign-session";
      finalSample.observations[1]!.value = 0.7;
      emit(terminal(finalSample));
      emit(terminal({ ...finalSample, nativeSessionId: "session" }));
      await usage.stop();
      const completed = await usage.ledger.snapshot();
      expect(completed.rows[0]).toMatchObject({
        status: "completed",
        sessionId: "session",
        usage: { inputTokens: 5, totalCostUsd: 0.5 },
        nativeAccounting: { unknownCoverage: true },
      });
      expect((await usage.ledger.getBudget()).actualCostUsd).toBe(0.5);
    } finally {
      await usage.stop();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.each(["terminal", "failed", "stop"] as const)(
    "%s retains billed contributions and marks an empty final sample unknown",
    async (ending) => {
      const home = await mkdtemp(join(tmpdir(), "paseo-spec-terminal-empty-"));
      const { usage, agent, emit } = await setupAccounting(home);
      try {
        if (ending === "terminal") await usage.accounting.afterStart(agent, "call", "turn");
        emit({
          type: "usage_updated",
          provider: "codex",
          turnId: "turn",
          usage: {},
          accountingSample: sample(),
        });
        emit(terminal({ turnId: "turn", observations: [] }));
        if (ending === "failed") await usage.accounting.failed("call", true);
        await usage.stop();
        expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
          status: { terminal: "completed", failed: "failed", stop: "canceled" }[ending],
          usage: { inputTokens: 5, totalCostUsd: 5 },
          nativeAccounting: { unknownCoverage: true },
        });
        expect((await usage.ledger.getBudget()).actualCostUsd).toBe(5);
      } finally {
        await usage.stop();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it.each(["failed", "stop", "terminal"] as const)(
    "%s retains billed contributions and marks missing terminal evidence unknown",
    async (ending) => {
      const home = await mkdtemp(join(tmpdir(), "paseo-spec-terminal-missing-"));
      const { usage, agent, emit } = await setupAccounting(home);
      try {
        await usage.accounting.afterStart(agent, "call", "turn");
        emit({
          type: "usage_updated",
          provider: "codex",
          turnId: "turn",
          usage: {},
          accountingSample: sample(),
        });
        if (ending === "failed") {
          await usage.accounting.failed("call", true);
          await usage.accounting.failed("call", true, [terminal(sample())]);
        } else if (ending === "terminal") emit(terminal());
        await usage.stop();
        expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
          status: { failed: "failed", terminal: "completed", stop: "canceled" }[ending],
          usage: { inputTokens: 5, totalCostUsd: 5 },
          nativeAccounting: { unknownCoverage: true },
        });
        expect((await usage.ledger.getBudget()).actualCostUsd).toBe(5);
      } finally {
        await usage.stop();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it.each(["failed", "stop"] as const)(
    "%s accepts only a reliable current-turn staged final sample",
    async (ending) => {
      const home = await mkdtemp(join(tmpdir(), "paseo-spec-terminal-staged-"));
      const { usage, emit } = await setupAccounting(home);
      try {
        emit({
          type: "usage_updated",
          provider: "codex",
          turnId: "turn",
          usage: {},
          accountingSample: sample(),
        });
        emit(terminal(sample(7, 2)));
        if (ending === "failed") {
          await usage.accounting.failed("call", true);
          await usage.accounting.failed("call", true, [terminal(sample(7, 2))]);
        }
        await usage.stop();
        expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
          usage: { inputTokens: 7, totalCostUsd: 7 },
          nativeAccounting: { unknownCoverage: false },
        });
        expect((await usage.ledger.getBudget()).actualCostUsd).toBe(7);
      } finally {
        await usage.stop();
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it.each(["old-turn", "invalid", "missing-turn", "foreign-session"])(
    "rejects %s staged final evidence in both fallback termination paths",
    async (kind) => {
      for (const ending of ["failed", "stop"] as const) {
        const home = await mkdtemp(join(tmpdir(), "paseo-spec-terminal-invalid-"));
        const { usage, agent, emit } = await setupAccounting(home);
        try {
          emit({ type: "thread_started", provider: "codex", sessionId: "session" });
          const finalSample = sample(999, 2);
          let final: AgentStreamEvent = terminal(finalSample);
          if (kind === "old-turn") {
            finalSample.turnId = "old-turn";
            final = { ...final, turnId: "old-turn" };
          } else if (kind === "invalid") finalSample.observations[0]!.value = -1;
          else if (kind === "missing-turn") {
            Reflect.deleteProperty(finalSample, "turnId");
            final = { ...final, turnId: undefined };
          } else finalSample.nativeSessionId = "foreign-session";
          if (ending === "failed") {
            await usage.accounting.afterStart(agent, "call", "turn");
            emit({
              type: "usage_updated",
              provider: "codex",
              turnId: "turn",
              usage: {},
              accountingSample: sample(),
            });
            await usage.accounting.failed("call", true, [final]);
          } else {
            emit({
              type: "usage_updated",
              provider: "codex",
              turnId: "turn",
              usage: {},
              accountingSample: sample(),
            });
            if (kind === "old-turn") await usage.accounting.afterStart(agent, "call", "turn");
            emit(final);
          }
          await usage.stop();
          expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
            usage: { inputTokens: 5, totalCostUsd: 5 },
            nativeAccounting: { unknownCoverage: true },
          });
        } finally {
          await usage.stop();
          await rm(home, { recursive: true, force: true });
        }
      }
    },
  );

  it("never accounts staged provider evidence for a noninvoked admission refund", async () => {
    const home = await mkdtemp(join(tmpdir(), "paseo-spec-terminal-refund-"));
    const { usage, agent } = await setupAccounting(home);
    try {
      await usage.accounting.failed("call", false, [terminal(sample())]);
      expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({ status: "canceled" });
      expect((await usage.ledger.snapshot()).rows[0]?.nativeAccounting).toBeUndefined();
      expect((await usage.ledger.snapshot()).rows[0]?.usage).toBeUndefined();
      await usage.accounting.beforeStart(agent, "retry");
      await usage.accounting.failed("retry", false);
      expect((await usage.ledger.getBudget()).actualCostUsd).toBe(0);
    } finally {
      await usage.stop();
      await rm(home, { recursive: true, force: true });
    }
  });
});
