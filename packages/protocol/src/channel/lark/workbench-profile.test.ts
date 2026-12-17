import { expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../../messages.js";

it("preserves the optional avatar fields and profile payload through registered messages", () => {
  const profile = {
    accountId: "account",
    userId: "7400000000000000001",
    name: "Actual person",
    avatarUrl: "https://example.com/user.png",
    email: "person@example.com",
    departmentNames: ["Engineering"],
    departmentError: null,
    error: null,
  };
  const request = {
    type: "channel.lark.workbench.manage.request",
    requestId: "profile-1",
    action: { op: "profile", accountId: "account", userId: profile.userId },
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  const response = {
    type: "channel.lark.workbench.manage.response",
    payload: {
      requestId: "profile-1",
      error: null,
      profile,
      profiles: [profile],
      conversations: [
        {
          accountId: "account",
          chatId: "10",
          name: "Chat",
          chatType: "private",
          avatarUrl: "https://example.com/chat.png",
          counterpartId: profile.userId,
        },
      ],
      messages: [
        {
          id: "stored",
          accountId: "account",
          accountVersion: 1,
          messageId: "message",
          chatId: "10",
          chatType: "private",
          senderId: profile.userId,
          senderAvatarUrl: profile.avatarUrl,
          content: "original",
          createTime: 1,
          outbound: false,
          source: "realtime",
          categories: [],
          completed: false,
        },
      ],
    },
  };
  expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
});

it("preserves an explicit unavailable profile without pretending missing departments are empty", () => {
  const response = {
    type: "channel.lark.workbench.manage.response",
    payload: {
      requestId: "error",
      error: null,
      profile: {
        accountId: "account",
        userId: "2",
        name: "",
        error: "资料读取失败",
        departmentError: "部门读取失败",
      },
    },
  };
  expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
});
