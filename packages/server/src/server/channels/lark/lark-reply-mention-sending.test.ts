import { expect, test, vi } from "vitest";
import { LarkChannelService } from "./lark-channel-service.js";

function harness(extra: object = {}) {
  return Object.assign(Object.create(LarkChannelService.prototype), extra) as {
    formatTaskReply(text: string, task: unknown): string;
    sendIdentityTaskText(task: unknown, delivery: unknown, target: unknown): Promise<string>;
    registerIdentityBotTransport(
      task: unknown,
      event: unknown,
      agentId: string,
      cwd: string,
    ): Promise<void>;
    completeGroupMessageProcessorRelay(agent: unknown, relay: unknown): Promise<void>;
  };
}

function task(replyMentionSender?: boolean) {
  return {
    id: "task",
    agentId: "agent",
    messageId: "source",
    chatId: "chat",
    senderOpenId: "ou_sender",
    senderName: "发送方",
    content: "问题",
    configurationSnapshot: { replyMentionSender },
  };
}

test.each([undefined, true, false])(
  "legacy and identity task replies use captured toggle %s",
  (enabled) => {
    const service = harness();
    const source = task(enabled);
    expect(service.formatTaskReply("回答", source)).toBe(
      enabled === false ? "回答" : '<at user_id="ou_sender"></at> 回答',
    );
    expect(service.formatTaskReply('<at user_id="ou_other"></at> 回答', task(false))).toBe(
      '<at user_id="ou_other"></at> 回答',
    );
    expect(service.formatTaskReply("回答", { ...source, content: "不要 @ 我" })).toBe("回答");
    expect(service.formatTaskReply("<!-- paseo:lark-route=user -->回答", task(false))).toBe("回答");
    expect(service.formatTaskReply("<!-- paseo:lark-route=none -->回答", task(true))).toBe("回答");
  },
);

test.each([undefined, true, false])(
  "user sends a real structured mention (%s)",
  async (enabled) => {
    const sendText = vi.fn().mockResolvedValue({ messageId: "123456" });
    const service = harness({
      requireTaskIdentity: vi.fn(),
      userIdentity: { runtime: { requireConnection: () => ({ client: { sendText } }) } },
    });
    const source = {
      ...task(enabled),
      senderOpenId: "987654321012345678",
      identity: {
        read: { type: "user", accountId: "account" },
        reply: { type: "user", accountId: "account" },
      },
    };
    await service.sendIdentityTaskText(
      source,
      { chatId: "chat", body: "回答", requestId: "request" },
      { rootId: "root" },
    );
    expect(sendText).toHaveBeenCalledWith(
      enabled === false
        ? { chatId: "chat", text: "回答", requestId: "request", rootId: "root" }
        : {
            chatId: "chat",
            text: "@发送方 回答",
            requestId: "request",
            rootId: "root",
            mentions: [{ userId: "987654321012345678", content: "发送方", offset: 0 }],
          },
    );
  },
);

test.each([undefined, true, false])(
  "bot completion and streaming drafts share toggle %s",
  async (enabled) => {
    const complete = vi.fn().mockResolvedValue({ messageId: "reply" });
    const register = vi.fn().mockReturnValue(true);
    const bot = { type: "bot", botId: "bot" };
    const source = { ...task(enabled), identity: { read: bot, reply: bot } };
    const service = harness({
      requireTaskIdentity: vi.fn(),
      requireStoredBot: () => ({ id: "bot", config: { appId: "app" } }),
      getCurrentLarkInvocationContext: () => ({ receivingBotId: "bot" }),
      invocationContexts: {
        create: vi.fn().mockResolvedValue({}),
        bind: vi.fn().mockResolvedValue({}),
      },
      transport: { complete, release: vi.fn(), register },
    });
    await service.sendIdentityTaskText(
      source,
      { chatId: "chat", body: "回答", requestId: "request" },
      {},
    );
    await service.registerIdentityBotTransport(source, { messageId: "source" }, "agent", "/repo");
    const expected = enabled === false ? "回答" : '<at user_id="ou_sender"></at> 回答';
    expect(complete.mock.calls[0]?.[1]).toBe(expected);
    expect(register.mock.calls[0]?.[3]("回答")).toBe(expected);
  },
);

test("review mode suppresses draft streaming but applies mention to reviewed delivery", async () => {
  const register = vi.fn().mockReturnValue(true);
  const service = harness({
    requireTaskIdentity: vi.fn(),
    requireStoredBot: () => ({ id: "bot", config: { appId: "app" } }),
    invocationContexts: {
      create: vi.fn().mockResolvedValue({}),
      bind: vi.fn().mockResolvedValue({}),
    },
    transport: { register },
  });
  const bot = { type: "bot", botId: "bot" };
  const source = {
    ...task(false),
    identity: { read: bot, reply: bot },
    configurationSnapshot: { replyMentionSender: false, sendMode: "review" },
  };
  await service.registerIdentityBotTransport(source, { messageId: "source" }, "agent", "/repo");
  expect(register.mock.calls[0]?.[3]).toBeUndefined();
  expect(service.formatTaskReply("审核回答", source)).toBe("审核回答");
});
