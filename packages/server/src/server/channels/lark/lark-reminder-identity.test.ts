import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { LarkChannelStore } from "./lark-channel-store.js";
import { LarkReminderService } from "./lark-reminder-service.js";
import type { LarkUserRuntime, PersonalMessageObservation } from "./user-session/runtime.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

describe("用户身份定时提醒", () => {
  let home: string;
  let bots: LarkChannelStore;
  const input = {
    botId: "",
    chatId: "100",
    targetOpenIds: ["200", "999"],
    message: "请确认",
    frequencySeconds: 60,
    sender: { type: "user" as const, accountId: "account" },
    enabled: true,
  };
  const account = { userId: "999", region: "feishu", version: 1 };
  const sendText = vi.fn(async () => ({ messageId: "sent" }));
  const recentHistory = vi.fn(async (): Promise<LarkIncomingMessage[]> => []);
  const requireConnection = vi.fn((id: string, version?: number) => {
    if (id !== "account" || (version !== undefined && version !== account.version))
      throw new Error("账号版本已变化");
    return { account, client: { sendText, recentHistory } } as unknown as ReturnType<
      LarkUserRuntime["requireConnection"]
    >;
  });
  const adapter = {
    sendText: vi.fn(async () => undefined),
    sendTextWithResult: vi.fn(async () => ({ messageId: "bot-sent", threadId: null })),
    listChatMessages: vi.fn(async (): Promise<unknown[]> => []),
  };
  const message = (
    fromId = "200",
    extra: Partial<LarkIncomingMessage> = {},
  ): LarkIncomingMessage => ({
    messageId: "reply",
    type: 2,
    fromId,
    chatId: "100",
    chatType: 2,
    createTime: Date.now() + 1000,
    content: "已确认",
    rootId: "",
    parentId: "",
    threadId: "",
    position: 1,
    cid: "",
    atUserIds: [],
    atMe: false,
    raw: {},
    ...extra,
  });
  const observation = (
    m = message(),
    extra: Partial<PersonalMessageObservation> = {},
  ): PersonalMessageObservation => ({
    accountId: "account",
    version: 1,
    source: "push",
    message: m,
    ...extra,
  });
  const open = async () => {
    const service = await LarkReminderService.open({
      paseoHome: home,
      channelStore: bots,
      adapter,
      logger: createTestLogger(),
      emitChanged: vi.fn(),
    });
    service.setUserRuntime({ requireConnection });
    return service;
  };
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    home = mkdtempSync(path.join(os.tmpdir(), "reminder-identity-"));
    bots = await LarkChannelStore.open({ paseoHome: home, logger: createTestLogger() });
    vi.clearAllMocks();
    account.version = 1;
    recentHistory.mockResolvedValue([]);
    sendText.mockResolvedValue({ messageId: "sent" });
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  });

  it("无需机器人，按数字身份发送真实提及并保留重载身份", async () => {
    const service = await open();
    service.start();
    await service.create(input);
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(service.list()[0]?.sendCount).toBe(1));
    expect(sendText).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "100",
        text: "@200 @999 请确认",
        mentions: [
          { userId: "200", content: "200" },
          { userId: "999", content: "999" },
        ],
        requestId: expect.any(String),
      }),
    );
    await service.stop();
    const restored = await open();
    expect(restored.list()[0]?.sender).toEqual(input.sender);
    expect(restored.list()[0]?.identity?.readAccountVersion).toBe(1);
  });

  it("只匹配同账号同会话目标回复，忽略本人、机器人、旧消息和回声", async () => {
    const service = await open();
    await service.create(input);
    for (const event of [
      observation(message(), { accountId: "other" }),
      observation(message(), { version: 2 }),
      observation(message("200", { chatId: "101" })),
      observation(message("300")),
      observation(message("999")),
      observation(message("200", { raw: { senderChatterType: 2 } })),
      observation(message("200", { createTime: Date.now() - 1000 })),
    ])
      await service.handlePersonalMessage(event);
    expect(service.list()[0]?.status).toBe("active");
    await service.handlePersonalMessage(observation());
    expect(service.list()[0]).toMatchObject({ status: "completed", reply: { openId: "200" } });
  });

  it("重启先按原账号补查回复，不发送新提醒", async () => {
    const first = await open();
    await first.create(input);
    await first.stop();
    recentHistory.mockResolvedValue([message()]);
    const restored = await open();
    restored.start();
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(restored.list()[0]?.status).toBe("completed"));
    expect(sendText).not.toHaveBeenCalled();
    await restored.stop();
  });

  it("迁移保留完整用户身份，重启将未结束发送标为未知", async () => {
    const first = await open();
    await first.create(input);
    const file = path.join(home, "channels", "lark-reminders.json");
    const payload = JSON.parse(readFileSync(file, "utf8"));
    payload.version = 2;
    payload.reminders[0].delivery = {
      requestId: "interrupted",
      status: "sending",
      messageId: null,
    };
    writeFileSync(file, JSON.stringify(payload));
    const restored = await open();
    expect(restored.list()[0]).toMatchObject({
      sender: input.sender,
      identity: { readAccountVersion: 1 },
      status: "error",
      delivery: { status: "unknown" },
    });
    restored.start();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(sendText).not.toHaveBeenCalled();
    await restored.stop();
  });

  it("重启后验证持久化账号版本，不重新绑定新登录", async () => {
    const first = await open();
    await first.create(input);
    account.version = 2;
    const restored = await open();
    restored.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(restored.list()[0]?.status).toBe("error"));
    expect(restored.list()[0]?.identity?.readAccountVersion).toBe(1);
    expect(sendText).not.toHaveBeenCalled();
    await restored.stop();
  });

  it("账号版本变化后停止，不能使用新凭证继续发送", async () => {
    const service = await open();
    await service.create(input);
    account.version = 2;
    service.start();
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(service.list()[0]?.status).toBe("error"));
    expect(sendText).not.toHaveBeenCalled();
    await service.stop();
  });

  it("未知回执不计数、不盲重发，重启仍保留错误", async () => {
    sendText.mockResolvedValue({ messageId: "" });
    const service = await open();
    service.start();
    await service.create(input);
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(service.list()[0]?.status).toBe("error"));
    expect(service.list()[0]).toMatchObject({ sendCount: 0, delivery: { status: "unknown" } });
    await vi.advanceTimersByTimeAsync(180000);
    expect(sendText).toHaveBeenCalledTimes(1);
    await service.stop();
    const restored = await open();
    restored.start();
    await vi.advanceTimersByTimeAsync(180000);
    expect(sendText).toHaveBeenCalledTimes(1);
    await restored.stop();
  });

  it.each(["pause", "delete", "edit", "reply"] as const)(
    "历史读取期间%s阻止旧配置发送",
    async (action) => {
      let resolve!: (messages: LarkIncomingMessage[]) => void;
      recentHistory.mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      const service = await open();
      service.start();
      const reminder = await service.create(input);
      const run = vi.runOnlyPendingTimersAsync();
      await vi.waitFor(() => expect(recentHistory).toHaveBeenCalledTimes(1));
      if (action === "pause") await service.setEnabled(reminder.id, false);
      if (action === "delete") await service.delete(reminder.id);
      if (action === "edit") await service.update(reminder.id, { ...input, chatId: "101" });
      if (action === "reply") await service.handlePersonalMessage(observation());
      resolve([]);
      await run;
      expect(sendText).not.toHaveBeenCalled();
      await service.stop();
    },
  );

  it("用户提醒不受无关机器人删除影响，拒绝混用目录", async () => {
    const service = await open();
    await service.create(input);
    await service.handleBotDeleted("unrelated");
    expect(service.list()[0]?.status).toBe("active");
    await expect(service.create({ ...input, chatId: "oc_bot" })).rejects.toThrow("数字");
    await expect(
      service.update(service.list()[0]!.id, { ...input, targetOpenIds: ["ou_bot"] }),
    ).rejects.toThrow("数字");
  });

  it("发送超时记为未知并停止，迟到回执不能恢复自动重发", async () => {
    let resolve!: (receipt: { messageId: string }) => void;
    sendText.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const service = await open();
    service.start();
    await service.create(input);
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(service.list()[0]?.status).toBe("error"));
    expect(service.list()[0]).toMatchObject({ sendCount: 0, delivery: { status: "unknown" } });
    resolve({ messageId: "late" });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(service.list()[0]?.sendCount).toBe(0);
    await service.stop();
  });

  it.each(["pause", "edit", "reply"] as const)(
    "发送期间%s不覆盖新状态，成功回执仍记录一次",
    async (action) => {
      let resolve!: (receipt: { messageId: string }) => void;
      sendText.mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      );
      const service = await open();
      service.start();
      const reminder = await service.create(input);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(sendText).toHaveBeenCalledTimes(1));
      if (action === "pause") await service.setEnabled(reminder.id, false);
      if (action === "edit") await service.update(reminder.id, { ...input, chatId: "101" });
      if (action === "reply") await service.handlePersonalMessage(observation());
      resolve({ messageId: "receipt" });
      await vi.waitFor(() => expect(service.list()[0]?.sendCount).toBe(1));
      expect(service.list()[0]?.delivery).toMatchObject({ status: "sent", messageId: "receipt" });
      expect(service.list()[0]?.status).toBe(
        { pause: "paused", reply: "completed", edit: "active" }[action],
      );
      expect(service.list()[0]?.chatId).toBe(action === "edit" ? "101" : "100");
      await service.stop();
    },
  );
});
