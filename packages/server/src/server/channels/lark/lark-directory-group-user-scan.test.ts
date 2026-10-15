import { describe, expect, it } from "vitest";

import { collectLarkGroupDirectoryUsers } from "./lark-directory-group-user-scan.js";

function groupMessage(input: {
  messageId: string;
  openId: string;
  displayName: string;
  senderType?: "user" | "app";
  createTime: number;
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
    body: { content: JSON.stringify({ text: "消息" }) },
  };
}

describe("collectLarkGroupDirectoryUsers", () => {
  it("deduplicates human speakers by ou_id and keeps the newest visible name", () => {
    expect(
      collectLarkGroupDirectoryUsers({
        appId: "cli_test",
        rawMessages: [
          groupMessage({
            messageId: "om_1",
            openId: "ou_alice",
            displayName: "Alice",
            createTime: 1_760_000_000_000,
          }),
          groupMessage({
            messageId: "om_2",
            openId: "ou_bob",
            displayName: "李四",
            createTime: 1_760_000_030_000,
          }),
          groupMessage({
            messageId: "om_3",
            openId: "ou_alice",
            displayName: "张三",
            createTime: 1_760_000_060_000,
          }),
        ],
      }),
    ).toEqual({
      scannedMessageCount: 3,
      identities: [
        { openId: "ou_alice", displayName: "张三" },
        { openId: "ou_bob", displayName: "李四" },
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
    ).toEqual({ scannedMessageCount: 2, identities: [] });
  });
});
