import { describe, expect, it } from "vitest";
import { bytedcliLarkAuthNoticeLabels } from "./bytedcli-lark-auth-notice-model";

describe("bytedcli Lark authorization notices", () => {
  it("shows check failure without claiming authorization expired", () => {
    expect(bytedcliLarkAuthNoticeLabels("error", null)).toEqual({
      title: "无法检查 bytedcli 飞书授权",
      actionLabel: "重新检查",
      canVerify: false,
    });
  });
  it("offers the pending authorization URL", () => {
    expect(bytedcliLarkAuthNoticeLabels("needs_authorization", "https://example.com")).toEqual({
      title: "bytedcli 飞书需要授权",
      actionLabel: "打开授权链接",
      canVerify: true,
    });
  });
});
