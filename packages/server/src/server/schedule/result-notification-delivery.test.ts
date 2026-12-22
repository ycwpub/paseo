import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { ScheduleStore } from "./store.js";
import {
  deliverScheduleResultNotification,
  recoverScheduleResultNotifications,
  ScheduleNotificationUnknownError,
} from "./result-notification-delivery.js";

let home: string;
let store: ScheduleStore;
const now = () => new Date("2026-12-17T01:00:00Z");
const config = {
  destination: { channel: "wecom" as const, botId: "b", chatId: "c" },
  condition: "matches" as const,
  pattern: "异常",
  content: "result" as const,
};
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "schedule-notification-"));
  store = new ScheduleStore(home, createTestLogger());
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});
async function fixture(finalOutput: string | null = "异常：磁盘", error: string | null = null) {
  const snapshot = {
    name: "巡检",
    prompt: "check",
    cadence: { type: "every" as const, everyMs: 60000 },
    target: { type: "bash" as const, config: { cwd: home } },
    expiresAt: null,
    maxRuns: null,
    resultNotification: config,
  };
  return store.create({
    ...snapshot,
    status: "active",
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
    nextRunAt: null,
    lastRunAt: null,
    pausedAt: null,
    runs: [
      {
        id: "run",
        scheduledFor: now().toISOString(),
        startedAt: now().toISOString(),
        endedAt: now().toISOString(),
        status: error ? "failed" : "succeeded",
        agentId: null,
        output: "异常：工具时间线",
        finalOutput,
        error,
        configSnapshot: snapshot,
      },
    ],
  });
}
it("persists intent before sending and deduplicates concurrent completion", async () => {
  const schedule = await fixture();
  const sender = vi.fn(async () => {
    expect((await store.get(schedule.id))?.runs[0].notification?.status).toBe("sending");
    return { messageId: "message" };
  });
  await Promise.all(
    [1, 2].map(() => deliverScheduleResultNotification(store, schedule.id, "run", sender, now)),
  );
  expect(sender).toHaveBeenCalledTimes(1);
  await deliverScheduleResultNotification(store, schedule.id, "run", sender, now);
  expect(sender).toHaveBeenCalledTimes(1);
  expect((await store.get(schedule.id))?.runs[0].notification).toMatchObject({
    status: "sent",
    text: "异常：磁盘",
    messageId: "message",
  });
});
it("uses frozen notification configuration", async () => {
  const schedule = await fixture();
  await store.update(schedule.id, (current) => ({ ...current, resultNotification: null }));
  const sender = vi.fn(async () => ({ messageId: "m" }));
  await deliverScheduleResultNotification(store, schedule.id, "run", sender, now);
  expect(sender).toHaveBeenCalledWith(expect.objectContaining({ text: "异常：磁盘" }));
});
it("does not match timeline output when final output is missing", async () => {
  const schedule = await fixture(null);
  const sender = vi.fn();
  await deliverScheduleResultNotification(store, schedule.id, "run", sender, now);
  expect(sender).not.toHaveBeenCalled();
  expect((await store.get(schedule.id))?.runs[0].notification?.status).toBe("skipped");
});
it("uses the terminal error if execution failed without a final result", async () => {
  const schedule = await fixture(null, "异常：失败");
  const sender = vi.fn(async () => ({ messageId: "m" }));
  await deliverScheduleResultNotification(store, schedule.id, "run", sender, now);
  expect(sender).toHaveBeenCalledWith(expect.objectContaining({ text: "异常：失败" }));
});
it.each([new Error("机器人停用"), new ScheduleNotificationUnknownError("ACK 超时")])(
  "keeps execution result when notification fails: %s",
  async (error) => {
    const schedule = await fixture();
    await deliverScheduleResultNotification(
      store,
      schedule.id,
      "run",
      async () => {
        throw error;
      },
      now,
    );
    expect((await store.get(schedule.id))?.runs[0]).toMatchObject({
      status: "succeeded",
      notification: {
        status: error instanceof ScheduleNotificationUnknownError ? "unknown" : "failed",
        reason: error.message,
      },
    });
  },
);
it("recovers in-flight receipts as unknown without resending", async () => {
  const schedule = await fixture();
  await store.update(schedule.id, (current) => ({
    ...current,
    runs: current.runs.map((run) => ({
      ...run,
      notification: {
        status: "sending",
        destination: config.destination,
        text: "异常",
        reason: null,
        messageId: null,
        attemptedAt: now().toISOString(),
        completedAt: null,
      },
    })),
  }));
  await recoverScheduleResultNotifications(store, now);
  const sender = vi.fn();
  await deliverScheduleResultNotification(store, schedule.id, "run", sender, now);
  expect(sender).not.toHaveBeenCalled();
  expect((await store.get(schedule.id))?.runs[0].notification?.status).toBe("unknown");
});

it("sends once to each target and stores per-target receipts", async () => {
  const destination = {
    channel: "lark" as const,
    identity: { type: "user" as const, accountId: "a" },
    chatId: "123",
    chatType: "group" as const,
    mentions: [{ id: "42", name: "张三" }],
  };
  const second = {
    channel: "lark" as const,
    identity: { type: "user" as const, accountId: "a" },
    chatId: "456",
    chatType: "private" as const,
  };
  const multiConfig = { ...config, destination, targets: [destination, second] };
  const schedule = await store.create({
    name: "巡检",
    prompt: "check",
    cadence: { type: "every" as const, everyMs: 60000 },
    target: { type: "bash" as const, config: { cwd: home } },
    expiresAt: null,
    maxRuns: null,
    status: "active",
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
    nextRunAt: null,
    lastRunAt: null,
    pausedAt: null,
    resultNotification: multiConfig,
    runs: [
      {
        id: "run",
        scheduledFor: now().toISOString(),
        startedAt: now().toISOString(),
        endedAt: now().toISOString(),
        status: "succeeded",
        agentId: null,
        output: "异常：磁盘",
        finalOutput: "异常：磁盘",
        error: null,
        configSnapshot: {
          name: "巡检",
          prompt: "check",
          cadence: { type: "every" as const, everyMs: 60000 },
          target: { type: "bash" as const, config: { cwd: home } },
          expiresAt: null,
          maxRuns: null,
          resultNotification: multiConfig,
        },
      },
    ],
  });
  const sender = vi.fn(async ({ requestId }: { requestId: string }) => ({
    messageId: `message:${requestId}`,
  }));
  await deliverScheduleResultNotification(store, schedule.id, "run", sender, now);
  expect(sender).toHaveBeenCalledTimes(2);
  expect(sender.mock.calls.map(([input]) => input.requestId)).toEqual(["run:1", "run:2"]);
  const receipt = (await store.get(schedule.id))?.runs[0].notification!;
  expect(receipt).toMatchObject({
    status: "sent",
    destination,
    reason: null,
    messageId: "message:run:1",
    targets: [
      { destination, status: "sent", messageId: "message:run:1" },
      { destination: second, status: "sent", messageId: "message:run:2" },
    ],
  });
});
it("continues other targets after a failure and reports aggregate failure", async () => {
  const destination = {
    channel: "lark" as const,
    identity: { type: "user" as const, accountId: "a" },
    chatId: "123",
    chatType: "private" as const,
  };
  const second = {
    channel: "lark" as const,
    identity: { type: "user" as const, accountId: "a" },
    chatId: "456",
    chatType: "group" as const,
  };
  const multiConfig = { ...config, destination, targets: [destination, second] };
  const schedule = await store.create({
    name: "巡检",
    prompt: "check",
    cadence: { type: "every" as const, everyMs: 60000 },
    target: { type: "bash" as const, config: { cwd: home } },
    expiresAt: null,
    maxRuns: null,
    status: "active",
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
    nextRunAt: null,
    lastRunAt: null,
    pausedAt: null,
    resultNotification: multiConfig,
    runs: [
      {
        id: "run",
        scheduledFor: now().toISOString(),
        startedAt: now().toISOString(),
        endedAt: now().toISOString(),
        status: "succeeded",
        agentId: null,
        output: "异常：磁盘",
        finalOutput: "异常：磁盘",
        error: null,
        configSnapshot: {
          name: "巡检",
          prompt: "check",
          cadence: { type: "every" as const, everyMs: 60000 },
          target: { type: "bash" as const, config: { cwd: home } },
          expiresAt: null,
          maxRuns: null,
          resultNotification: multiConfig,
        },
      },
    ],
  });
  const sender = vi.fn(async ({ destination: target }: { destination: { chatId: string } }) => {
    if (target.chatId === "123") throw new Error("机器人停用");
    return { messageId: "ok" };
  });
  await deliverScheduleResultNotification(store, schedule.id, "run", sender, now);
  expect(sender).toHaveBeenCalledTimes(2);
  const receipt = (await store.get(schedule.id))?.runs[0].notification!;
  expect(receipt.status).toBe("failed");
  expect(receipt.reason).toContain("机器人停用");
  expect(receipt.targets).toMatchObject([
    { destination, status: "failed", reason: "机器人停用", messageId: null },
    { destination: second, status: "sent", messageId: "ok" },
  ]);
});

it("passes schedule/run ownership and the frozen notification snapshot to the sender", async () => {
  const schedule = await fixture();
  const sender = vi.fn(async () => ({ messageId: "m" }));
  await deliverScheduleResultNotification(store, schedule.id, "run", sender, now);
  expect(sender).toHaveBeenCalledWith(
    expect.objectContaining({
      scheduleId: schedule.id,
      runId: "run",
      agentId: null,
      notification: config,
    }),
  );
});
