import { expect, test } from "vitest";
import { personalCommandReplyInput } from "./lark-command-reply-mention.js";
import { commandQualityFixture } from "./lark-command-quality-fixture.js";

test.each(["inherit", "custom"] as const)(
  "bot %s sends the command mention even when the bot default differs",
  async (targetMode) => {
    const h = await commandQualityFixture();
    try {
      const config = await h.create("respond with exactly: answer");
      await h.store.configure({
        botId: h.botId,
        target: config.target,
        replyMentionSender: false,
        answerEvaluationEnabled: false,
        voiceMessageEnabled: false,
      });
      await h.service.commandTasks.update(config.id, {
        targetMode,
        replyMentionSender: true,
        answerEvaluationEnabled: false,
        voiceMessageEnabled: false,
      });
      await h.service.handleIncomingEvent(h.botId, h.incoming("on"));
      expect(h.service.commandTasks.store.listExecutions()[0]?.status).toBe("completed");
      expect(h.successfulSends.some((send) => send.content.includes("ou_1"))).toBe(true);
      expect(h.successfulSends.some((send) => send.content.includes("【机器人代答】"))).toBe(true);
      h.sends.length = 0;
      h.successfulSends.length = 0;
      await h.store.configure({ botId: h.botId, replyMentionSender: true });
      await h.service.commandTasks.update(config.id, {
        replyMentionSender: false,
        replySignature: "【值班助手】",
      });
      await h.service.handleIncomingEvent(h.botId, h.incoming("off"));
      expect(
        h.service.commandTasks.store.listExecutions().every((run) => run.status === "completed"),
      ).toBe(true);
      expect(h.successfulSends.length).toBeGreaterThan(0);
      expect(h.successfulSends.some((send) => send.content.includes("ou_1"))).toBe(false);
      expect(h.successfulSends.some((send) => send.content.includes("【值班助手】"))).toBe(true);
      h.successfulSends.length = 0;
      await h.service.commandTasks.update(config.id, { replySignature: "" });
      await h.service.handleIncomingEvent(h.botId, h.incoming("empty"));
      expect(h.successfulSends.length).toBeGreaterThan(0);
      expect(
        h.successfulSends.some((send) => /【机器人代答】|【值班助手】/u.test(send.content)),
      ).toBe(false);
      expect(
        h.service.commandTasks.store.listExecutions().every((run) => run.status === "completed"),
      ).toBe(true);
    } finally {
      await h.close();
    }
  },
);

test("personal reply keeps precise IDs and honors source and model opt-outs", () => {
  const user = { type: "user" as const, accountId: "account" };
  const source = {
    configurationSnapshot: { identity: user, replyMentionSender: true, replySignature: "" },
    identity: { read: user, reply: user, configUpdatedAt: "now" },
    senderOpenId: "987654321012345678",
    senderName: " @发送方 ",
  };
  // Exercise the helper's authority checks with only the fields it consumes.
  const execution = source as Parameters<typeof personalCommandReplyInput>[0];
  expect(personalCommandReplyInput(execution, "request", "回答")).toEqual({
    text: "@发送方 回答",
    mentions: [{ userId: "987654321012345678", content: "发送方", offset: 0 }],
  });
  expect(personalCommandReplyInput(execution, "不要 @ 我", "回答")).toEqual({ text: "回答" });
  expect(
    personalCommandReplyInput(execution, "request", "<!-- paseo:lark-route=none -->回答"),
  ).toEqual({ text: "回答" });
  expect(
    personalCommandReplyInput({ ...execution, senderOpenId: "ou_sender" }, "request", "回答"),
  ).toEqual({ text: "回答" });
  expect(
    personalCommandReplyInput({ ...execution, senderOpenId: null }, "request", "回答"),
  ).toEqual({ text: "回答" });
});

test.each([
  [undefined, "回答", "【机器人代答】\n\n回答"],
  ["【值班助手】", "【机器人代答】\n\n回答", "【值班助手】\n\n回答"],
  ["[Custom.*+]", "[Custom.*+]\n\n[Custom.*+]回答", "[Custom.*+]\n\n回答"],
  ["", "【机器人代答】\n\n回答", "回答"],
  ["   ", "回答", "回答"],
] as const)("personal answer label %s is applied once", (replySignature, answer, expected) => {
  const identity = { type: "user" as const, accountId: "account" };
  const execution = {
    configurationSnapshot: { identity, replySignature },
    identity: { read: identity, reply: identity, configUpdatedAt: "now" },
    senderOpenId: "123",
    senderName: "Self",
  } as Parameters<typeof personalCommandReplyInput>[0];
  expect(personalCommandReplyInput(execution, "request", answer)).toEqual({
    text: `@Self ${expected}`,
    mentions: [{ userId: "123", content: "Self", offset: 0 }],
  });
  expect(personalCommandReplyInput(execution, "不要 @ 我", answer)).toEqual({ text: expected });
  expect(
    personalCommandReplyInput(execution, "request", `<!-- paseo:lark-route=none -->${answer}`),
  ).toEqual({ text: expected });
});
