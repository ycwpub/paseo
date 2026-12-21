import { describe, expect, it } from "vitest";
import { findStrictObjectPaths } from "../../validation/wire-schema-audit.js";
import { LarkSubstituteModeCreateInputSchema } from "./substitute-types.js";
import {
  LarkUserModeInputSchema,
  LarkUserIdentityRequestSchema,
  LarkUserAccountSchema,
  LarkUserIdentityResponseSchema,
} from "./user-identity.js";

const target = {
  kind: "workspace",
  cwd: "/tmp",
  workspaceId: null,
  projectId: "project-1",
  provider: "codex",
};
describe("personal substitute protocol", () => {
  it("preserves optional direct group queries without requiring them on old requests", () => {
    const action = { op: "chats", accountId: "a", query: "袁的群" };
    expect(
      LarkUserIdentityRequestSchema.parse({
        type: "channel.lark.user_identity.manage.request",
        requestId: "r",
        action,
      }).action,
    ).toEqual(action);
    expect(
      LarkUserIdentityRequestSchema.parse({
        type: "channel.lark.user_identity.manage.request",
        requestId: "r",
        action: { op: "chats", accountId: "a" },
      }).action,
    ).not.toHaveProperty("query");
  });
  it("accepts bounded direct contact searches and preserves optional email", () => {
    const action = { op: "user_search", accountId: "a", queries: ["张", "zhang@example.com"] };
    const request = { type: "channel.lark.user_identity.manage.request", requestId: "r", action };
    expect(LarkUserIdentityRequestSchema.parse(request).action).toEqual(action);
    expect(
      LarkUserIdentityRequestSchema.safeParse({ ...request, action: { ...action, queries: [" "] } })
        .success,
    ).toBe(false);
    expect(
      LarkUserIdentityRequestSchema.safeParse({
        ...request,
        action: { ...action, queries: Array(11).fill("张") },
      }).success,
    ).toBe(false);
    const users = [
      { id: "2", name: "张", email: "zhang@example.com" },
      { id: "3", name: "李" },
    ];
    expect(
      LarkUserIdentityResponseSchema.parse({
        type: "channel.lark.user_identity.manage.response",
        payload: { requestId: "r", accounts: [], modes: [], error: null, users },
      }).payload.users,
    ).toEqual(users);
  });
  it("accepts P2P chat lookups by numeric user ID and returns the resolved chat", () => {
    const action = { op: "p2p_chat", accountId: "a", userId: "6709267287976706308" };
    const request = { type: "channel.lark.user_identity.manage.request", requestId: "r", action };
    expect(LarkUserIdentityRequestSchema.parse(request).action).toEqual(action);
    expect(
      LarkUserIdentityRequestSchema.safeParse({
        ...request,
        action: { ...action, userId: "ou_application_open_id" },
      }).success,
    ).toBe(false);
    const p2pChat = {
      id: "6709277967958147336",
      name: "",
      type: "private",
      memberCount: 1,
      counterpartId: "6709267287976706308",
    };
    expect(
      LarkUserIdentityResponseSchema.parse({
        type: "channel.lark.user_identity.manage.response",
        payload: { requestId: "r", accounts: [], modes: [], error: null, p2pChat },
      }).payload.p2pChat,
    ).toEqual(p2pChat);
  });
  it("preserves optional group-only scope on both requests and query responses", () => {
    const action = { op: "chats", accountId: "personal-1", background: true, groupsOnly: true };
    expect(
      LarkUserIdentityRequestSchema.parse({
        type: "channel.lark.user_identity.manage.request",
        requestId: "r",
        action,
      }).action,
    ).toEqual(action);
    const chatQuery = { complete: true, missingTimeCount: 0, groupsOnly: true };
    expect(
      LarkUserIdentityResponseSchema.parse({
        type: "channel.lark.user_identity.manage.response",
        payload: { requestId: "r", accounts: [], modes: [], error: null, chats: [], chatQuery },
      }).payload.chatQuery,
    ).toEqual(chatQuery);
    expect(
      LarkUserIdentityRequestSchema.parse({
        type: "channel.lark.user_identity.manage.request",
        requestId: "r",
        action: { op: "chats", accountId: "personal-1" },
      }).action,
    ).not.toHaveProperty("groupsOnly");
  });
  it("defaults new personal modes to disabled and draft review without a bot", () => {
    const mode = LarkUserModeInputSchema.parse({
      identityType: "user",
      accountId: "personal-1",
      name: "本人",
      target,
    });
    expect(mode).toMatchObject({
      enabled: false,
      sendMode: "review",
      triggerPrefix: "/ai",
      contextMessages: 10,
    });
    expect(mode).not.toHaveProperty("botId");
    expect(LarkSubstituteModeCreateInputSchema.safeParse(mode).success).toBe(false);
  });
  it("accepts secrets only on the explicit import action", () => {
    expect(
      LarkUserIdentityRequestSchema.safeParse({
        type: "channel.lark.user_identity.manage.request",
        requestId: "r",
        action: { op: "import", region: "feishu", cookie: "session=private" },
      }).success,
    ).toBe(true);
    expect(
      LarkUserAccountSchema.parse({
        id: "a",
        userId: "42",
        name: "用户",
        region: "feishu",
        version: 1,
        state: "idle",
        error: null,
        updatedAt: "now",
        cookies: { session: "private" },
      }),
    ).not.toHaveProperty("cookies");
    expect(
      LarkUserIdentityRequestSchema.parse({
        type: "channel.lark.user_identity.manage.request",
        requestId: "r",
        action: { op: "list", cookie: "private" },
      }).action,
    ).toEqual({ op: "list" });
  });
  it("rejects application open_ids in personal chat scopes", () => {
    expect(
      LarkUserModeInputSchema.safeParse({
        identityType: "user",
        accountId: "a",
        name: "本人",
        target,
        listenChats: ["oc_bot_chat"],
      }).success,
    ).toBe(false);
  });
  it("ignores future peer fields without adding strict wire objects", () => {
    expect(findStrictObjectPaths(LarkUserIdentityRequestSchema)).toEqual([]);
    expect(findStrictObjectPaths(LarkUserIdentityResponseSchema)).toEqual([]);
    expect(
      LarkUserIdentityResponseSchema.parse({
        type: "channel.lark.user_identity.manage.response",
        payload: { requestId: "r", accounts: [], modes: [], error: null, futurePeerField: true },
      }).payload,
    ).not.toHaveProperty("futurePeerField");
  });
});
