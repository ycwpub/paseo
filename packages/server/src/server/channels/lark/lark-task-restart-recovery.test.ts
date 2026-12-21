import { describe, expect, it, vi } from "vitest";
import type {
  LarkGroupMessageProcessorTask,
  LarkSubstituteTask,
} from "@getpaseo/protocol/messages";
import {
  failedDuringAggregatorUpgrade,
  isLarkRestartInterruptedTask,
  LARK_DAEMON_RESTART_INTERRUPTED_ERROR,
  resetRestartInterruptedLarkTasks,
} from "./lark-task-restart-recovery.js";

const NOW = "2026-12-21T00:00:00.000Z";

function substituteTask(
  overrides: Partial<LarkSubstituteTask> & { id: string },
): LarkSubstituteTask {
  return {
    modeId: "mode-1",
    modeName: "mode",
    botId: "bot-1",
    source: "group_listener",
    chatId: "chat-1",
    chatName: "chat",
    messageId: `msg-${overrides.id}`,
    senderOpenId: "ou_1",
    senderName: "Alice",
    content: "hello",
    scheduledAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: null,
    completedAt: null,
    status: "failed",
    error: LARK_DAEMON_RESTART_INTERRUPTED_ERROR,
    failureStage: "processing",
    agentId: null,
    draft: null,
    delivery: null,
    ...overrides,
  } as LarkSubstituteTask;
}

function groupTask(
  overrides: Partial<LarkGroupMessageProcessorTask> & { id: string },
): LarkGroupMessageProcessorTask {
  return {
    processorId: "processor-1",
    processorName: "processor",
    botId: "bot-1",
    source: "listener",
    chatId: "chat-1",
    chatName: "chat",
    messageId: `msg-${overrides.id}`,
    senderOpenId: "ou_1",
    senderName: "Alice",
    senderKind: "human",
    senderAppId: null,
    senderUnionId: null,
    content: "hello",
    scheduledAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    startedAt: null,
    completedAt: null,
    status: "failed",
    error: LARK_DAEMON_RESTART_INTERRUPTED_ERROR,
    failureStage: "processing",
    agentId: null,
    ...overrides,
  } as LarkGroupMessageProcessorTask;
}

function makeStores(
  substituteTasks: LarkSubstituteTask[],
  groupTasks: LarkGroupMessageProcessorTask[],
) {
  const resetSubstitute = vi.fn(async (ids: readonly string[]) => [...ids]);
  const resetGroup = vi.fn(async (ids: readonly string[]) => [...ids]);
  return {
    stores: {
      substituteTasks: { list: () => substituteTasks, resetFailedForRetry: resetSubstitute },
      groupTasks: { list: () => groupTasks, resetFailedForRetry: resetGroup },
    },
    resetSubstitute,
    resetGroup,
  };
}

describe("Lark restart task recovery", () => {
  it("identifies tasks marked failed by daemon restart", () => {
    expect(isLarkRestartInterruptedTask(substituteTask({ id: "task-1" }))).toBe(true);
    expect(
      isLarkRestartInterruptedTask(substituteTask({ id: "task-2", error: "provider unavailable" })),
    ).toBe(false);
    expect(
      isLarkRestartInterruptedTask(substituteTask({ id: "task-3", failureStage: "listener" })),
    ).toBe(false);
  });

  it("matches transient aggregator failures inside the upgrade window only", () => {
    const window = { upgraded: true, startedAt: 1_000, endedAt: 5_000 };
    const task = (overrides: Partial<LarkSubstituteTask>) =>
      substituteTask({ id: "task", status: "failed", failureStage: "processing", ...overrides });

    expect(
      failedDuringAggregatorUpgrade(
        task({
          error: "connect ECONNREFUSED 127.0.0.1:8791",
          completedAt: "1970-01-01T00:00:02.000Z",
        }),
        window,
      ),
    ).toBe(true);
    expect(
      failedDuringAggregatorUpgrade(
        task({
          error: "connect ECONNREFUSED 127.0.0.1:8791",
          completedAt: "1970-01-01T00:00:09.000Z",
        }),
        window,
      ),
    ).toBe(false);
    expect(
      failedDuringAggregatorUpgrade(
        task({ error: "permission denied", completedAt: "1970-01-01T00:00:02.000Z" }),
        window,
      ),
    ).toBe(false);
    expect(
      failedDuringAggregatorUpgrade(
        task({
          error: "connect ECONNREFUSED 127.0.0.1:8791",
          completedAt: "1970-01-01T00:00:02.000Z",
        }),
        { ...window, upgraded: false },
      ),
    ).toBe(false);
  });

  it("resets restart-interrupted substitute and group tasks for enabled targets", async () => {
    const substituteTasks = [
      substituteTask({ id: "enabled" }),
      substituteTask({ id: "disabled-mode", modeId: "mode-off" }),
      substituteTask({ id: "disabled-bot", botId: "bot-off" }),
      substituteTask({
        id: "identity",
        botId: "bot-off",
        identity: {
          read: { type: "user", accountId: "account" },
          reply: { type: "user", accountId: "account" },
          configUpdatedAt: NOW,
        },
      }),
      substituteTask({ id: "healthy", status: "completed", error: null }),
    ];
    const groupTasks = [
      groupTask({ id: "group-enabled" }),
      groupTask({ id: "group-disabled", processorId: "processor-off" }),
    ];
    const { stores, resetSubstitute, resetGroup } = makeStores(substituteTasks, groupTasks);

    const result = await resetRestartInterruptedLarkTasks({
      stores,
      getSubstituteMode: (modeId) => ({ enabled: modeId === "mode-1" }),
      getGroupProcessor: (processorId) => ({ enabled: processorId === "processor-1" }),
      isBotEnabled: (botId) => botId === "bot-1",
      now: NOW,
    });

    expect(resetSubstitute).toHaveBeenCalledWith(["enabled", "identity"], NOW);
    expect(resetGroup).toHaveBeenCalledWith(["group-enabled"], NOW);
    expect(result.substituteTasks.map((task) => task.id)).toEqual(["enabled", "identity"]);
    expect(result.groupTasks.map((task) => task.id)).toEqual(["group-enabled"]);
  });

  it("also resets tasks that failed during an aggregator upgrade window", async () => {
    const failedAt = "2026-12-21T00:00:02.000Z";
    const substituteTasks = [
      substituteTask({
        id: "upgrade-failed",
        error: "fetch failed",
        completedAt: failedAt,
      }),
      substituteTask({
        id: "outside-window",
        error: "fetch failed",
        completedAt: "2026-12-21T00:10:00.000Z",
      }),
    ];
    const { stores } = makeStores(substituteTasks, []);

    const result = await resetRestartInterruptedLarkTasks({
      stores,
      getSubstituteMode: () => ({ enabled: true }),
      getGroupProcessor: () => ({ enabled: true }),
      isBotEnabled: () => true,
      aggregatorUpgrade: {
        upgraded: true,
        startedAt: Date.parse("2026-12-21T00:00:00.000Z"),
        endedAt: Date.parse("2026-12-21T00:00:05.000Z"),
      },
      now: NOW,
    });

    expect(result.substituteTasks.map((task) => task.id)).toEqual(["upgrade-failed"]);
  });
});
