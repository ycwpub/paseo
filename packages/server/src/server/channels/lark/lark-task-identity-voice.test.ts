import { expect, it, vi } from "vitest";
import { LarkChannelService } from "./lark-channel-service.js";

it.each([null, [], [{ id: "docs", type: "link", label: "任务文档", url: "https://example.com" }]])(
  "reviewed bot replies use captured task buttons even after losing the active binding: %j",
  async (answerCardActions) => {
    const sendReviewedReply = vi.fn().mockResolvedValue({ messageId: "reply" });
    const complete = vi.fn();
    const directSend = vi.fn();
    const service = Object.assign(Object.create(LarkChannelService.prototype), {
      requireStoredBot: () => ({
        id: "bot",
        config: { appId: "app", enabled: true, answerCardActions: [] },
      }),
      getCurrentLarkInvocationContext: () => null,
      personalIdentityReplyRoot: () => "source-root",
      transport: { complete, sendReviewedReply },
      adapter: { sendMessage: directSend },
    }) as {
      sendIdentityTaskText(
        task: unknown,
        delivery: unknown,
        target: unknown,
        reviewed: boolean,
      ): Promise<string>;
    };
    const task = {
      id: "task",
      agentId: "agent",
      messageId: "source",
      chatId: "personal-chat",
      identity: {
        read: { type: "user", accountId: "reader" },
        reply: { type: "bot", botId: "bot" },
      },
      configurationSnapshot: {
        answerEvaluationEnabled: true,
        answerCardActions,
        replyMode: "thread",
      },
    };
    expect(
      await service.sendIdentityTaskText(
        task,
        { chatId: "mapped", body: "answer", requestId: "request" },
        { rootId: "om-root" },
        true,
      ),
    ).toBe("reply");
    expect(sendReviewedReply).toHaveBeenCalledWith(
      expect.objectContaining({
        answerCardActions,
        answerEvaluationEnabled: true,
        text: "answer",
        chatId: "mapped",
        replyMessageId: "om-root",
        invocation: expect.objectContaining({
          receivingBotId: "bot",
          invocationId: "request",
          messageId: "source",
        }),
      }),
    );
    expect(complete).not.toHaveBeenCalled();
    expect(directSend).not.toHaveBeenCalled();
  },
);

it.each([undefined, false, true])(
  "uses the captured identity task voice setting %s",
  async (voiceMessageEnabled) => {
    const complete = vi.fn().mockResolvedValue({ messageId: "reply" });
    const release = vi.fn();
    const service = Object.assign(Object.create(LarkChannelService.prototype), {
      requireStoredBot: () => ({
        id: "bot",
        config: { voiceMessageEnabled: !voiceMessageEnabled },
      }),
      getCurrentLarkInvocationContext: () => ({ receivingBotId: "bot" }),
      transport: { complete, release },
    }) as {
      sendIdentityTaskText(task: unknown, delivery: unknown, target: unknown): Promise<string>;
    };
    const task = {
      agentId: "agent",
      messageId: "source",
      identity: {
        read: { type: "user", accountId: "reader" },
        reply: { type: "bot", botId: "bot" },
      },
      configurationSnapshot: { answerEvaluationEnabled: true, voiceMessageEnabled },
    };
    expect(
      await service.sendIdentityTaskText(
        task,
        { chatId: "mapped", body: "answer", requestId: "request" },
        {},
      ),
    ).toBe("reply");
    expect(complete).toHaveBeenCalledWith(
      "agent",
      "answer",
      "source",
      undefined,
      true,
      voiceMessageEnabled === true,
      undefined,
      undefined,
    );
    expect(release).toHaveBeenCalledWith("agent", "source");
  },
);
