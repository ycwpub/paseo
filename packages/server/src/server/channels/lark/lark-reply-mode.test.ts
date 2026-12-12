import { expect, test } from "vitest";
import { effectiveLarkReplyMode } from "./lark-reply-mode.js";

test("defaults to a new topic, honors direct, and keeps topic sources in their topic", () => {
  expect(effectiveLarkReplyMode(undefined, { messageId: "source" })).toBe("thread");
  expect(effectiveLarkReplyMode("direct", { messageId: "source", rootMessageId: "quoted" })).toBe(
    "direct",
  );
  expect(effectiveLarkReplyMode("direct", { messageId: "source", threadId: "topic" })).toBe(
    "thread",
  );
  expect(effectiveLarkReplyMode("direct", { messageId: "source", threadId: "source" })).toBe(
    "direct",
  );
});
