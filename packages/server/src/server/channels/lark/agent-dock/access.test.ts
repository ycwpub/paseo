import { describe, expect, it } from "vitest";
import { LarkAccessPolicySchema } from "@getpaseo/protocol/channel/lark/agent-dock-types";
import { checkLarkAccess } from "./access.js";

const authority = { authorize: async () => true, emails: async () => ["Owner@EXAMPLE.COM"] };
const operator = {
  botId: "b",
  appId: "app",
  chatId: "c",
  operatorId: "ou_peer",
  operatorIdentity: "open_id" as const,
  operatorType: "bot" as const,
};

describe("native Lark access", () => {
  it("respects peer bot exclusion even without a user allowlist", async () => {
    expect(
      await checkLarkAccess(
        LarkAccessPolicySchema.parse({ peerBotsAllowed: false }),
        operator,
        authority,
      ),
    ).toBe(false);
    expect(
      await checkLarkAccess(
        LarkAccessPolicySchema.parse({
          peerBotsAllowed: false,
          allowedBotOpenIds: [operator.operatorId],
        }),
        operator,
        authority,
      ),
    ).toBe(true);
  });
  it("keeps ordinary and high-risk user policies separate", async () => {
    const user = { ...operator, operatorType: "user" as const };
    const policy = LarkAccessPolicySchema.parse({
      allowedOpenIds: [user.operatorId],
      highRiskAllowedEmails: ["owner@example.com"],
    });
    expect(await checkLarkAccess(policy, user, authority)).toBe(true);
    expect(await checkLarkAccess(policy, user, authority, "high")).toBe(true);
    expect(await checkLarkAccess(LarkAccessPolicySchema.parse({}), user, authority, "high")).toBe(
      false,
    );
    expect(await checkLarkAccess(policy, operator, authority, "high")).toBe(false);
  });
});
