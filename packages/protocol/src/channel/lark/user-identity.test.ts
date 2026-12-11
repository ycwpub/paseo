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
