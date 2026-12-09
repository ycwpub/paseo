import { describe, expect, it } from "vitest";

import { collectLarkGroupDirectoryUsers } from "./lark-directory-group-user-scan.js";

function groupMessage(input: {
  messageId: string;
  openId: string;
  displayName: string;
  senderType?: "user" | "app";
  createTime: number;
  text?: string;
}) {
  return {
    message_id: input.messageId,
    chat_id: "oc_settlement",
    chat_type: "group",
    msg_type: "text",
    create_time: String(input.createTime),
    sender_name: input.displayName,
    sender: {
      sender_type: input.senderType ?? "user",
      sender_id: {
        open_id: input.openId,
        ...(input.senderType === "app" ? { app_id: "cli_peer_bot" } : {}),
      },
    },
    body: { content: JSON.stringify({ text: input.text ?? "消息" }) },
  };
}

describe("collectLarkGroupDirectoryUsers", () => {
  it.each([false, true])("retains the latest real name regardless of API order (%s)", (reverse) => {
    const messages = ["旧姓名", " 新姓名 ", "Lark user", "", "飞书用户"].map((displayName, index) =>
      groupMessage({
        messageId: `om_${index}`,
        openId: "ou_alice",
        displayName,
        createTime: 1_760_000_000_000 + index * 1_000,
        text: `消息${index}`,
      }),
    );
    const result = collectLarkGroupDirectoryUsers({
      appId: "cli_test",
      rawMessages: reverse ? messages.toReversed() : messages,
    });
    expect(result.candidates).toEqual([
      expect.objectContaining({
        displayName: "新姓名",
        latestMessageContent: "消息4",
        messageCount: 5,
      }),
    ]);
  });

  it("leaves an all-generic sender unnamed", () => {
    const result = collectLarkGroupDirectoryUsers({
      appId: "cli_test",
      rawMessages: [
        groupMessage({
          messageId: "om_1",
          openId: "ou_alice",
          displayName: "Feishu user",
          createTime: 1_760_000_000_000,
        }),
      ],
    });
    expect(result.candidates[0]?.displayName).toBeNull();
  });

  it("deduplicates human speakers and keeps their newest name and message", () => {
    expect(
      collectLarkGroupDirectoryUsers({
        appId: "cli_test",
        rawMessages: [
          groupMessage({
            messageId: "om_1",
            openId: "ou_alice",
            displayName: "Alice",
            createTime: 1_760_000_000_000,
            text: "第一条",
          }),
          groupMessage({
            messageId: "om_2",
            openId: "ou_bob",
            displayName: "李四",
            createTime: 1_760_000_030_000,
            text: "李四的消息",
          }),
          groupMessage({
            messageId: "om_3",
            openId: "ou_alice",
            displayName: "张三",
            createTime: 1_760_000_060_000,
            text: "最新消息",
          }),
        ],
      }),
    ).toEqual({
      scannedMessageCount: 3,
      candidates: [
        {
          openId: "ou_alice",
          displayName: "张三",
          latestMessageContent: "最新消息",
          latestMessageAt: "2025-10-09T08:54:20.000Z",
          messageCount: 2,
        },
        {
          openId: "ou_bob",
          displayName: "李四",
          latestMessageContent: "李四的消息",
          latestMessageAt: "2025-10-09T08:53:50.000Z",
          messageCount: 1,
        },
      ],
    });
  });

  it("ignores app senders, malformed Open IDs, and non-message records", () => {
    expect(
      collectLarkGroupDirectoryUsers({
        appId: "cli_test",
        rawMessages: [
          groupMessage({
            messageId: "om_bot",
            openId: "ou_bot",
            displayName: "机器人",
            senderType: "app",
            createTime: 1_760_000_000_000,
          }),
          groupMessage({
            messageId: "om_invalid",
            openId: "user-1",
            displayName: "无效用户",
            createTime: 1_760_000_030_000,
          }),
          { invalid: true },
        ],
      }),
    ).toEqual({ scannedMessageCount: 2, candidates: [] });
  });
});
