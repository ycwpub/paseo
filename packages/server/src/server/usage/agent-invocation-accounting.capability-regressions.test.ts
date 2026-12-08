import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { AgentManager, type AgentManagerEvent, type ManagedAgent } from "../agent/agent-manager.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import type { NativeUsageSample } from "./native-usage-sample.js";

function fakeNativeUsage(
  turnId: string,
  inputTokens?: number,
  outputTokens?: number,
): NativeUsageSample {
  return {
    turnId,
    observations: [
      ...(inputTokens === undefined ? [] : [{ field: "inputTokens" as const, value: inputTokens }]),
      ...(outputTokens === undefined
        ? []
        : [{ field: "outputTokens" as const, value: outputTokens }]),
    ].map((field) => ({
      field: field.field,
      value: field.value,
      source: "fixture.turnStats",
      sequence: 1,
      basis: "invocation-cumulative",
      scopeId: turnId,
      generation: { id: "fixture", ordinal: 1 },
      coverage: "complete",
    })),
  };
}

describe("invocation accounting at provider admission", () => {
  it("ignores stale completion before start and fills a late native session ID", async () => {
    const directory = mkdtempSync(join(tmpdir(), "paseo-accounting-correlation-"));
    const usage = createAgentInvocationAccounting(directory, createTestLogger());
    let onEvent: (event: AgentManagerEvent) => void = () => {};
    const agent = {
      id: "agent-a",
      provider: "codex",
      persistence: null,
      workspaceId: "workspace-a",
    } as ManagedAgent;
    usage.attach({
      subscribe: (callback) => {
        onEvent = callback;
        return () => {};
      },
      getAgent: () => agent,
    });
    const emit = (event: Extract<AgentManagerEvent, { type: "agent_stream" }>["event"]) =>
      onEvent({ type: "agent_stream", agentId: agent.id, event });
    try {
      await usage.accounting.beforeStart(agent, "new-invocation", {
        invocationAttribution: { botId: "new-bot" },
      });
      emit({
        type: "turn_completed",
        provider: "codex",
        turnId: "previous-turn",
        usage: { outputTokens: 999 },
      });
      await usage.accounting.afterStart(agent, "new-invocation", "new-turn");
      emit({ type: "thread_started", provider: "codex", sessionId: "late-native-session" });
      emit({
        type: "turn_completed",
        provider: "codex",
        turnId: "new-turn",
        usage: { outputTokens: 3 },
        accountingSample: fakeNativeUsage("new-turn", undefined, 3),
      });
      await usage.stop();
      expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
        invocationId: "new-invocation",
        botId: "new-bot",
        turnId: "new-turn",
        sessionId: "late-native-session",
        status: "completed",
        usage: { outputTokens: 3 },
      });
    } finally {
      await usage.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns quota for a cancellation that never called the provider", async () => {
    const directory = mkdtempSync(join(tmpdir(), "paseo-accounting-cancel-"));
    const usage = createAgentInvocationAccounting(directory, createTestLogger());
    const agent = { id: "agent-a", provider: "codex", persistence: null } as ManagedAgent;
    try {
      await usage.ledger.setLimit({
        scope: "agent",
        subject: agent.id,
        maxCalls: 1,
        windowMs: 60000,
      });
      await usage.accounting.beforeStart(agent, "canceled-before-provider");
      await usage.accounting.failed("canceled-before-provider", false);
      await usage.accounting.beforeStart(agent, "actual-provider-invocation");
      await usage.accounting.failed("actual-provider-invocation", true);
      const state = await usage.ledger.snapshot();
      expect(state.rows.map((row) => row.status)).toEqual(["canceled", "failed"]);
      expect(state.counters[0]?.used).toBe(1);
    } finally {
      await usage.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("blocks excess calls before provider start and persists completed attributed usage", async () => {
    const directory = mkdtempSync(join(tmpdir(), "paseo-accounting-runtime-"));
    const logger = createTestLogger();
    const usage = createAgentInvocationAccounting(directory, logger);
    let starts = 0;
    const manager = new AgentManager({
      clients: createTestAgentClients({
        onStartTurn: () => {
          starts++;
        },
      }),
      logger,
      invocationAccounting: usage.accounting,
    });
    usage.attach({
      getAgent: (id) => manager.getAgent(id),
      subscribe: (callback, options) =>
        manager.subscribe((message) => {
          if (
            message.type === "agent_stream" &&
            message.event.type === "turn_completed" &&
            message.event.turnId
          ) {
            const event = message.event;
            callback({
              ...message,
              event: {
                ...event,
                accountingSample: fakeNativeUsage(
                  event.turnId!,
                  event.usage?.inputTokens,
                  event.usage?.outputTokens,
                ),
              },
            });
          } else callback(message);
        }, options),
    });
    const agent = await manager.createAgent(
      {
        provider: "codex",
        cwd: directory,
        modeId: "full-access",
      },
      undefined,
      { workspaceId: "workspace-a" },
    );
    try {
      await usage.ledger.setLimit({
        scope: "bot",
        subject: "bot-a",
        maxCalls: 1,
        windowMs: 60_000,
      });
      const options = {
        invocationAttribution: {
          botId: "bot-a",
          userId: "user-a",
          chatId: "chat-a",
          threadId: "topic-a",
        },
      };
      await manager.runAgent(agent.id, "reply hello", options);
      await expect(manager.runAgent(agent.id, "reply again", options)).rejects.toThrow("调用次数");
      expect(starts).toBe(1);
      await usage.stop();
      const state = await usage.ledger.snapshot();
      expect(state.rows[0]).toMatchObject({
        agentId: agent.id,
        workspaceId: "workspace-a",
        botId: "bot-a",
        userId: "user-a",
        status: "completed",
        usage: { inputTokens: 1, outputTokens: 1 },
        sessionId: expect.any(String),
        turnId: expect.any(String),
      });
      expect(state.rows[1]?.status).toBe("rejected");
    } finally {
      await manager.closeAgent(agent.id);
      await usage.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
