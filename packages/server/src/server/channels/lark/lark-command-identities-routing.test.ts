import { expect, test } from "vitest";
import { resolvePersonalReplyTarget } from "./user-session/reply-target.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
const client: LarkProtocolClientLike = {
  start: () => {},
  stop: () => {},
  reconnect: () => {},
  sendText: async () => ({ messageId: "sent" }),
};
const message = {
  messageId: "source",
  chatId: "original",
  chatType: "group" as const,
  rootId: "",
  threadId: "",
  raw: {},
};
test.each([
  ["direct" as const, {}, {}],
  ["quote" as const, {}, { rootId: "source", quote: true, threadChat: false }],
  ["thread" as const, {}, { rootId: "source", quote: false, threadChat: false }],
  [
    "direct" as const,
    { rootId: "root", threadId: "thread" },
    { rootId: "root", quote: false, threadChat: false },
  ],
  [
    "quote" as const,
    { rootId: "root", threadId: "thread", raw: { chatType: 3 } },
    { rootId: "root", quote: false, threadChat: true },
  ],
])("personal %s reply keeps original chat/topic authority", async (replyMode, source, expected) => {
  expect(
    await resolvePersonalReplyTarget({ replyMode }, { ...message, ...source }, client),
  ).toEqual(expected);
});
