import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkReminderService } from "./lark-reminder-service.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

function createAdapter() {
  return {
    sendText: vi.fn(async () => undefined),
    sendTextWithResult: vi.fn(async () => ({ messageId: "sent-1", threadId: null })),
    listChatMessages: vi.fn(async () => []),
  } satisfies Pick<
    LarkChannelClientAdapter,
    "sendText" | "sendTextWithResult" | "listChatMessages"
  >;
}

function replyEvent(openId: string, createTime: number): NormalizedLarkMessageEvent {
  return {
    eventId: "event-1",
    messageId: "message-reply",
    chatId: "oc_team",
    chatType: "group",
    threadId: null,
    rootMessageId: null,
    openId,
    unionId: null,
    senderType: "user",
    displayName: "Alice",
    topicName: "Reminder",
    text: "已确认",
    createTime,
  };
}

describe("LarkReminderService", () => {
  let tempRoot: string;
  let channelStore: LarkChannelStore;
  let botId: string;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-18T08:00:00.000Z"));
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-lark-reminder-"));
    channelStore = await LarkChannelStore.open({
      paseoHome: tempRoot,
      logger: createTestLogger(),
    });
    const bot = await channelStore.configure({
      createNew: true,
      name: "Reminder bot",
      appId: "cli_test",
      appSecret: "secret",
    });
    botId = bot.id;
    await channelStore.setEnabled(botId, true);
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("sends immediately and repeats until a target user replies", async () => {
    const adapter = createAdapter();
    const emitChanged = vi.fn();
    const service = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter,
      logger: createTestLogger(),
      emitChanged,
    });
    service.start();
    const reminder = await service.create({
      name: "等待确认",
      botId,
      chatId: "oc_team",
      targetOpenIds: ["ou_alice", "ou_bob"],
      message: "请回复确认",
      frequencySeconds: 60,
      sender: { type: "bot" },
      enabled: true,
    });

    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(service.list()[0]?.sendCount).toBe(1));
    expect(adapter.sendTextWithResult).toHaveBeenCalledWith(
      expect.any(Object),
      "oc_team",
      '<at user_id="ou_alice"></at> <at user_id="ou_bob"></at> 请回复确认',
    );
    expect(service.list()[0]).toMatchObject({ id: reminder.id, status: "active", sendCount: 1 });

    await service.handleIncomingEvent(botId, replyEvent("ou_alice", Date.now() + 1_000));
    expect(service.list()[0]).toMatchObject({
      status: "completed",
      reply: { openId: "ou_alice", text: "已确认" },
      nextRunAt: null,
    });

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(adapter.sendTextWithResult).toHaveBeenCalledTimes(1);
    expect(emitChanged).toHaveBeenCalled();
    await service.stop();
  });

  it("ignores replies from users who are not being reminded", async () => {
    const adapter = createAdapter();
    const service = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter,
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });
    service.start();
    await service.create({
      botId,
      chatId: "oc_team",
      targetOpenIds: ["ou_alice"],
      message: "请回复确认",
      frequencySeconds: 60,
      sender: { type: "bot" },
      enabled: true,
    });

    await service.handleIncomingEvent(botId, replyEvent("ou_charlie", Date.now() + 1_000));
    expect(service.list()[0]?.status).toBe("active");
    await service.stop();
  });

  it("rejects user identity without its required account binding", async () => {
    const service = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter: createAdapter(),
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });

    await expect(
      service.create({
        botId,
        chatId: "oc_team",
        targetOpenIds: ["ou_alice"],
        message: "请回复确认",
        frequencySeconds: 60,
        // Validate backward/invalid callers at the service boundary.
        // @ts-expect-error User identity requires an account ID.
        sender: { type: "user" },
        enabled: true,
      }),
    ).rejects.toThrow();
  });

  it("migrates old user-authored reminders to bot identity", async () => {
    const channelsDirectory = path.join(tempRoot, "channels");
    mkdirSync(channelsDirectory, { recursive: true });
    const reminderFile = path.join(channelsDirectory, "lark-reminders.json");
    writeFileSync(
      reminderFile,
      JSON.stringify({
        version: 1,
        reminders: [
          {
            id: "reminder-legacy-user",
            name: "旧提醒",
            botId,
            chatId: "oc_team",
            targetOpenIds: ["ou_alice"],
            message: "请回复确认",
            frequencySeconds: 60,
            sender: { type: "user" },
            status: "paused",
            createdAt: "2026-08-18T08:00:00.000Z",
            updatedAt: "2026-08-18T08:00:00.000Z",
            startedAt: null,
            completedAt: null,
            lastSentAt: null,
            nextRunAt: null,
            sendCount: 0,
            lastError: null,
            reply: null,
          },
        ],
      }),
      { mode: 0o600 },
    );

    const service = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter: createAdapter(),
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });

    expect(service.list()[0]?.sender).toEqual({ type: "bot" });
    expect(JSON.parse(readFileSync(reminderFile, "utf8"))).toMatchObject({
      version: 3,
      reminders: [{ sender: { type: "bot" } }],
    });
  });

  it("updates a reminder without losing its execution history", async () => {
    const adapter = createAdapter();
    const service = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter,
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });
    service.start();
    const reminder = await service.create({
      name: "等待确认",
      botId,
      chatId: "oc_team",
      targetOpenIds: ["ou_alice"],
      message: "旧提醒",
      frequencySeconds: 60,
      sender: { type: "bot" },
      enabled: true,
    });
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(service.list()[0]?.sendCount).toBe(1));

    const updated = await service.update(reminder.id, {
      name: "更新后的提醒",
      botId,
      chatId: "oc_updated",
      targetOpenIds: ["ou_bob"],
      message: "新提醒",
      frequencySeconds: 300,
      sender: { type: "bot" },
    });

    expect(updated).toMatchObject({
      id: reminder.id,
      name: "更新后的提醒",
      chatId: "oc_updated",
      targetOpenIds: ["ou_bob"],
      message: "新提醒",
      frequencySeconds: 300,
      status: "active",
      sendCount: 1,
    });
    expect(updated.createdAt).toBe(reminder.createdAt);

    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(service.list()[0]?.sendCount).toBe(2));
    expect(adapter.sendTextWithResult).toHaveBeenLastCalledWith(
      expect.any(Object),
      "oc_updated",
      '<at user_id="ou_bob"></at> 新提醒',
    );
    expect(service.list()[0]?.sendCount).toBe(2);
    await service.stop();
  });

  it("rejects updates for unknown reminders", async () => {
    const service = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter: createAdapter(),
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });

    await expect(
      service.update("missing", {
        name: "不存在",
        botId,
        chatId: "oc_team",
        targetOpenIds: ["ou_alice"],
        message: "请确认",
        frequencySeconds: 60,
        sender: { type: "bot" },
      }),
    ).rejects.toThrow("Lark reminder not found");
  });

  it.each(["disabled", "credentials"] as const)(
    "stops bot reminder when %s changes",
    async (change) => {
      const adapter = createAdapter();
      const service = await LarkReminderService.open({
        paseoHome: tempRoot,
        channelStore,
        adapter,
        logger: createTestLogger(),
        emitChanged: vi.fn(),
      });
      const reminder = await service.create({
        botId: "",
        sender: { type: "bot", botId },
        chatId: "oc_team",
        targetOpenIds: ["ou_alice"],
        message: "请确认",
        frequencySeconds: 60,
        enabled: true,
      });
      expect(reminder.botId).toBe(botId);
      if (change === "disabled") await channelStore.setEnabled(botId, false);
      else await channelStore.configure({ id: botId, appId: "cli_test", appSecret: "new-secret" });
      service.start();
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(service.list()[0]?.status).toBe("error"));
      expect(adapter.sendTextWithResult).not.toHaveBeenCalled();
      await service.stop();
    },
  );

  it("restores active tasks after a daemon restart without duplicating the schedule", async () => {
    const firstAdapter = createAdapter();
    const first = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter: firstAdapter,
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });
    first.start();
    await first.create({
      botId,
      chatId: "oc_team",
      targetOpenIds: ["ou_alice"],
      message: "请回复确认",
      frequencySeconds: 60,
      sender: { type: "bot" },
      enabled: true,
    });
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(first.list()[0]?.sendCount).toBe(1));
    await first.stop();

    const secondAdapter = createAdapter();
    const second = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter: secondAdapter,
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });
    second.start();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(second.list()[0]?.sendCount).toBe(2));

    expect(secondAdapter.sendTextWithResult).toHaveBeenCalledTimes(1);
    expect(second.list()[0]?.sendCount).toBe(2);
    await second.stop();
  });

  it("does not send after the task is stopped during an in-flight reply check", async () => {
    let resolveMessages: ((messages: unknown[]) => void) | null = null;
    const adapter = createAdapter();
    adapter.listChatMessages.mockImplementation(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveMessages = resolve;
        }),
    );
    const service = await LarkReminderService.open({
      paseoHome: tempRoot,
      channelStore,
      adapter,
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });
    service.start();
    const reminder = await service.create({
      botId,
      chatId: "oc_team",
      targetOpenIds: ["ou_alice"],
      message: "请回复确认",
      frequencySeconds: 60,
      sender: { type: "bot" },
      enabled: true,
    });

    const timerRun = vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(adapter.listChatMessages).toHaveBeenCalledTimes(1));
    await service.setEnabled(reminder.id, false);
    resolveMessages?.([]);
    await timerRun;

    expect(adapter.sendTextWithResult).not.toHaveBeenCalled();
    expect(service.list()[0]?.status).toBe("paused");
    await service.stop();
  });
});
