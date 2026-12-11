import { expect, it } from "vitest";
import {
  LarkUserChatSchema,
  LarkUserIdentityActionSchema,
  LarkUserIdentityResponseSchema,
} from "./user-identity.js";

it("preserves legacy chat actions and responses without new optional fields", () => {
  expect(LarkUserIdentityActionSchema.parse({ op: "chats", accountId: "account" })).toEqual({
    op: "chats",
    accountId: "account",
  });
  expect(
    LarkUserIdentityResponseSchema.safeParse({
      type: "channel.lark.user_identity.manage.response",
      payload: {
        requestId: "request",
        accounts: [],
        modes: [],
        error: null,
        chats: [{ id: "10", name: "同事", type: "private", memberCount: 2 }],
      },
    }).success,
  ).toBe(true);
});
it("preserves offset-aware range fields and rejects invalid timestamps", () => {
  const action = {
    op: "chats",
    accountId: "account",
    startTime: "2026-12-11T09:00:00+08:00",
    endTime: "2026-12-11T18:00:00+08:00",
  };
  expect(LarkUserIdentityActionSchema.parse(action)).toEqual(action);
  expect(LarkUserIdentityActionSchema.safeParse({ ...action, startTime: "invalid" }).success).toBe(
    false,
  );
});
it("ignores unknown chat fields from future daemons", () => {
  expect(
    LarkUserChatSchema.parse({
      id: "10",
      name: "同事",
      type: "private",
      memberCount: 2,
      future: true,
    }),
  ).not.toHaveProperty("future");
});
