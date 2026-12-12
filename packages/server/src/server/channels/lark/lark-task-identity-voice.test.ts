import { expect, it, vi } from "vitest";
import { LarkChannelService } from "./lark-channel-service.js";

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
    );
    expect(release).toHaveBeenCalledWith("agent", "source");
  },
);
