import { describe, expect, it } from "vitest";
import { SessionOutboundMessageSchema } from "../messages.js";
import { SessionAuthorization } from "./index.js";
import {
  FEATURE_INBOUND_PERMISSION,
  FEATURE_OUTBOUND_PERMISSION,
} from "./feature-operation-permissions.js";
import {
  requiredPermissionForInbound,
  requiredPermissionForOutbound,
} from "./operation-permissions.js";

describe("feature operation permissions", () => {
  it("derives only registered responses from every feature request", () => {
    const registered: ReadonlySet<string> = new Set(
      SessionOutboundMessageSchema.options.map((option) => option.shape.type.value),
    );
    expect(Object.keys(FEATURE_OUTBOUND_PERMISSION)).toHaveLength(
      Object.keys(FEATURE_INBOUND_PERMISSION).length,
    );
    for (const type of Object.keys(FEATURE_OUTBOUND_PERMISSION)) {
      expect(registered.has(type)).toBe(true);
    }
    expect(FEATURE_OUTBOUND_PERMISSION["workflow/run/response"]).toBe("daemon.manage");
    expect(FEATURE_OUTBOUND_PERMISSION["assistant.list.response"]).toBe("daemon.read");
  });

  it.each([
    "channel.lark.configure.request",
    "channel.miniapp.directory.create.request",
    "channel.miniapp.directory.update.request",
    "channel.miniapp.directory.delete.request",
    "channel.lark.substitute.reply.request",
    "daemon.client_access.approve.request",
    "resource_sync.local.apply.request",
    "plugin.http.submit.request",
    "workflow/run",
  ] as const)("requires management authority for %s", (type) => {
    expect(new SessionAuthorization(["daemon.read"]).allowsInbound({ type })).toBe(false);
    expect(new SessionAuthorization(["daemon.manage"]).allowsInbound({ type })).toBe(true);
  });

  it("keeps sharing under workspace authority and client approval under daemon authority", () => {
    expect(requiredPermissionForInbound("channel.miniapp.directory.list.request")).toBe(
      "daemon.read",
    );
    expect(
      requiredPermissionForOutbound({
        type: "channel.miniapp.directory.changed",
        payload: { directory: { contacts: [], revision: 0 } },
      }),
    ).toBe("daemon.read");
    expect(requiredPermissionForInbound("agent.share.create.request")).toBe("workspace.write");
    expect(requiredPermissionForInbound("daemon.client_access.list.request")).toBe("daemon.manage");
    expect(
      requiredPermissionForOutbound({ type: "assistant.changed", payload: { assistants: [] } }),
    ).toBe("daemon.read");
  });
});
