import { expect, test } from "vitest";
import {
  extractLarkReplyMentionDirective,
  larkReplySenderId,
  shouldMentionLarkReplySender,
} from "./lark-reply-mention.js";

test("plain answers use the switch default while explicit model opt-outs remain effective", () => {
  expect(extractLarkReplyMentionDirective("回答")).toEqual({ text: "回答", mentionUser: true });
  expect(extractLarkReplyMentionDirective("<!-- paseo:lark-route=none -->\n回答")).toEqual({
    text: "回答",
    mentionUser: false,
  });
});

test.each([undefined, true, false])("sender mention defaults on (%s)", (enabled) => {
  expect(shouldMentionLarkReplySender({ replyMentionSender: enabled }, "你好")).toBe(
    enabled !== false,
  );
});
test.each(["不要 @ 我", "不用艾特我", "do not mention me", "don't tag me"])(
  "keeps the sender's opt-out: %s",
  (text) => {
    expect(shouldMentionLarkReplySender({}, text)).toBe(false);
  },
);
test("keeps bot open IDs within the reading app and numeric IDs within user identities", () => {
  const bot = { type: "bot" as const, botId: "bot" };
  const user = { type: "user" as const, accountId: "user" };
  expect(larkReplySenderId({ read: bot, reply: bot }, "ou_sender")).toBe("ou_sender");
  expect(larkReplySenderId({ read: user, reply: user }, "123")).toBe("123");
  expect(larkReplySenderId({ read: user, reply: bot }, "123")).toBeNull();
  expect(larkReplySenderId({ read: bot, reply: user }, "ou_sender")).toBeNull();
  expect(
    larkReplySenderId({ read: bot, reply: { ...bot, botId: "other" } }, "ou_sender"),
  ).toBeNull();
  expect(larkReplySenderId({ read: user, reply: user }, "ou_sender")).toBeNull();
});
