import { describe, expect, it } from "vitest";
import { SessionAuthorization } from "../../authorization/index.js";
import { requiredPermissionForInbound } from "../../authorization/operation-permissions.js";

describe("企业微信申请权限门控", () => {
  it.each([
    "channel.wecom.apply_bot.request",
    "channel.wecom.get_bot_application.request",
    "channel.wecom.cancel_bot_application.request",
    "channel.wecom.retry_bot_application.request",
  ] as const)("%s 必须具备主机管理权限", (type) => {
    expect(requiredPermissionForInbound(type)).toBe("daemon.manage");
    expect(new SessionAuthorization(["daemon.read"]).allowsInbound({ type })).toBe(false);
    expect(new SessionAuthorization(["daemon.manage"]).allowsInbound({ type })).toBe(true);
  });
  it("运行状态只需读取权限", () => {
    expect(requiredPermissionForInbound("channel.wecom.get_status.request")).toBe("daemon.read");
  });
});
