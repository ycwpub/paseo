import { describe, expect, it } from "vitest";
import { larkSubstituteSessionTitle } from "./lark-substitute-session-title.js";

describe("larkSubstituteSessionTitle", () => {
  it("uses the original message's first sentence instead of the mode name", () => {
    expect(
      larkSubstituteSessionTitle({
        messageText: "@袁昌旺 帮忙看下 8-10 月份的订单。处理进度咋样了？",
        topicName: "P2/问题描述：订单退款后无退分账报表",
        modeName: "oncall处理",
      }),
    ).toBe("@袁昌旺 帮忙看下 8-10 月份的订单");
  });

  it("strips the personal trigger prefix and collapses whitespace", () => {
    expect(
      larkSubstituteSessionTitle({
        messageText: "  /ai\n  帮我  查一下账单  ",
        chatName: "张三",
        modeName: "个人替身",
        triggerPrefix: "/ai",
      }),
    ).toBe("帮我 查一下账单");
  });

  it("truncates a long message to the topic title length", () => {
    const title = larkSubstituteSessionTitle({
      messageText: "这是一条非常长的消息".repeat(10),
      modeName: "个人替身",
    });
    expect(title).toHaveLength(60);
    expect(title.endsWith("…")).toBe(true);
  });

  it("falls back through topic, chat, sender and mode names when the message has no text", () => {
    expect(
      larkSubstituteSessionTitle({
        messageText: "   ",
        topicName: "发布问题",
        chatName: "研发群",
        senderName: "Alice",
        modeName: "oncall处理",
      }),
    ).toBe("发布问题");
    expect(
      larkSubstituteSessionTitle({
        messageText: "",
        chatName: "研发群",
        senderName: "Alice",
        modeName: "oncall处理",
      }),
    ).toBe("研发群");
    expect(
      larkSubstituteSessionTitle({
        messageText: "",
        senderName: "Alice",
        modeName: "oncall处理",
      }),
    ).toBe("Alice");
    expect(larkSubstituteSessionTitle({ modeName: "oncall处理" })).toBe("oncall处理");
    expect(larkSubstituteSessionTitle({})).toBe("飞书替身");
  });
});
