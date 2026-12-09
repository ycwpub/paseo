import { describe, expect, test } from "vitest";
import { collectRecentLarkPrivateUsers } from "./lark-directory-private-user-scan.js";

function privateMessage(
  messageId: string,
  openId: string,
  displayName: string,
  content: string,
  createTime: number,
) {
  return {
    message_id: messageId,
    chat_id: `oc_${openId}`,
    chat_type: "p2p",
    create_time: String(createTime),
    sender: {
      id: openId,
      id_type: "open_id",
      sender_type: "user",
      sender_name: displayName,
    },
    body: { content: JSON.stringify({ text: content }) },
  };
}

describe("collectRecentLarkPrivateUsers", () => {
  test("keeps the newest real peer name across blank and generic messages", () => {
    const users = collectRecentLarkPrivateUsers({
      appId: "cli_test",
      rawMessages: [
        privateMessage("om_1", "ou_alice", "", "第一条", 1_788_768_000_000),
        privateMessage("om_2", "ou_alice", " 张三 ", "有姓名", 1_788_768_010_000),
        privateMessage("om_3", "ou_alice", "Feishu user", "最新消息", 1_788_768_020_000),
      ],
      currentUserOpenId: "ou_owner",
      directory: { users: [], chats: [] },
      now: "2026-09-07T08:30:00.000Z",
    });
    expect(users[0]).toMatchObject({ displayName: "张三", lastMessageContent: "最新消息" });
  });

  test("does not borrow the current user's name for an unnamed peer or outgoing-only chat", () => {
    const incoming = privateMessage("om_1", "ou_alice", "飞书用户", "对方", 1_788_768_000_000);
    const outgoing = privateMessage("om_2", "ou_owner", "自己的姓名", "回复", 1_788_768_010_000);
    outgoing.chat_id = incoming.chat_id;
    const users = collectRecentLarkPrivateUsers({
      appId: "cli_test",
      rawMessages: [
        incoming,
        outgoing,
        privateMessage("om_3", "ou_owner", "自己的姓名", "单向消息", 1_788_768_020_000),
      ],
      currentUserOpenId: "ou_owner",
      directory: { users: [], chats: [] },
      now: "2026-09-07T08:30:00.000Z",
    });
    expect(users).toEqual([
      expect.objectContaining({ openId: "ou_alice", displayName: null, messageCount: 2 }),
    ]);
  });

  test("treats message details without chat_type as private search results", () => {
    const message = privateMessage(
      "om_without_chat_type",
      "ou_alice",
      "张三",
      "最近的私聊消息",
      1_788_768_000_000,
    );
    delete (message as { chat_type?: string }).chat_type;

    const users = collectRecentLarkPrivateUsers({
      appId: "cli_test",
      rawMessages: [message],
      currentUserOpenId: "ou_owner",
      directory: { users: [], chats: [] },
      now: "2026-09-07T08:30:00.000Z",
    });

    expect(users).toEqual([
      expect.objectContaining({
        openId: "ou_alice",
        displayName: "张三",
        lastMessageContent: "最近的私聊消息",
      }),
    ]);
  });

  test("still rejects messages explicitly identified as group messages", () => {
    const message = privateMessage("om_group", "ou_alice", "张三", "群消息", 1_788_768_000_000);
    message.chat_type = "group";

    const users = collectRecentLarkPrivateUsers({
      appId: "cli_test",
      rawMessages: [message],
      currentUserOpenId: "ou_owner",
      directory: { users: [], chats: [] },
      now: "2026-09-07T08:30:00.000Z",
    });

    expect(users).toEqual([]);
  });

  test("groups recent private messages by peer and excludes the authorized user", () => {
    const users = collectRecentLarkPrivateUsers({
      appId: "cli_test",
      rawMessages: [
        privateMessage("om_1", "ou_alice", "张三", "第一条", 1_788_768_000_000),
        privateMessage("om_2", "ou_owner", "授权用户", "我的回复", 1_788_768_030_000),
        privateMessage("om_3", "ou_alice", "张三", "第二条", 1_788_768_060_000),
        privateMessage("om_4", "ou_existing", "李四", "已有联系人", 1_788_768_090_000),
      ],
      currentUserOpenId: "ou_owner",
      directory: {
        users: [
          {
            appId: "cli_test",
            openId: "ou_existing",
            displayName: "李四",
            email: null,
            firstMessageContent: null,
            firstMessageAt: null,
            updatedAt: "2026-09-07T08:00:00.000Z",
          },
        ],
        chats: [],
      },
      now: "2026-09-07T08:30:00.000Z",
    });

    expect(users).toEqual([
      expect.objectContaining({
        openId: "ou_existing",
        inDirectory: true,
        messageCount: 1,
      }),
      expect.objectContaining({
        openId: "ou_alice",
        displayName: "张三",
        firstMessageContent: "第一条",
        lastMessageContent: "第二条",
        messageCount: 2,
        inDirectory: false,
      }),
    ]);
  });

  test("counts authorized-user replies under the private-chat peer", () => {
    const firstMessage = privateMessage(
      "om_1",
      "ou_alice",
      "张三",
      "请帮忙看一下",
      1_788_768_000_000,
    );
    const firstReply = privateMessage(
      "om_2",
      "ou_owner",
      "授权用户",
      "收到，我来处理",
      1_788_768_030_000,
    );
    const secondReply = privateMessage(
      "om_3",
      "ou_owner",
      "授权用户",
      "已经处理好了",
      1_788_768_060_000,
    );
    firstReply.chat_id = firstMessage.chat_id;
    secondReply.chat_id = firstMessage.chat_id;
    const users = collectRecentLarkPrivateUsers({
      appId: "cli_test",
      rawMessages: [firstMessage, firstReply, secondReply],
      currentUserOpenId: "ou_owner",
      directory: { users: [], chats: [] },
      now: "2026-09-07T08:30:00.000Z",
    });

    expect(users).toEqual([
      expect.objectContaining({
        openId: "ou_alice",
        displayName: "张三",
        firstMessageContent: "请帮忙看一下",
        lastMessageContent: "已经处理好了",
        messageCount: 3,
      }),
    ]);
    expect(users.some((user) => user.openId === "ou_owner")).toBe(false);
  });
});
