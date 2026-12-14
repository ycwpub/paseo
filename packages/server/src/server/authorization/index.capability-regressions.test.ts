import { describe, expect, test } from "vitest";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { OWNER_PERMISSIONS, SessionAuthorization } from "./index.js";

function inboundMessage(type: SessionInboundMessage["type"]): SessionInboundMessage {
  return { type } as SessionInboundMessage;
}

function outboundMessage(type: SessionOutboundMessage["type"]): SessionOutboundMessage {
  return { type } as SessionOutboundMessage;
}

describe("SessionAuthorization scope restrictions", () => {
  test.each([
    { permissions: ["workspace.read"], allowed: false },
    { permissions: ["workspace.write"], allowed: true },
    { permissions: ["hub.execute"], allowed: true },
  ] as const)(
    "queue reorder requires write authority ($permissions)",
    ({ permissions, allowed }) => {
      const authorization = new SessionAuthorization([...permissions]);
      expect(authorization.allowsInbound(inboundMessage("agent.queue.reorder.request"))).toBe(
        allowed,
      );
      expect(authorization.allowsOutbound(outboundMessage("agent.queue.reorder.response"))).toBe(
        allowed,
      );
    },
  );

  test("wildcard scopes never elevate permissions", () => {
    const authorization = new SessionAuthorization(["hub.execute"], ["*"]);
    expect(authorization.allowsInbound(inboundMessage("hub.execution.agent.create.request"))).toBe(
      true,
    );
    expect(authorization.allowsInbound(inboundMessage("get_daemon_config_request"))).toBe(false);
    expect(authorization.allowsOutbound(outboundMessage("get_daemon_config_response"))).toBe(false);
    authorization.replaceScopes(["get_daemon_config_request", "get_daemon_config_response"]);
    expect(authorization.allowsInbound(inboundMessage("get_daemon_config_request"))).toBe(false);
    expect(authorization.listPermissions()).toEqual(["hub.execute"]);
  });

  test("empty scopes deny every operation except correlated errors", () => {
    const authorization = new SessionAuthorization(OWNER_PERMISSIONS, []);
    expect(authorization.allowsInbound(inboundMessage("ping"))).toBe(false);
    expect(authorization.allowsOutbound(outboundMessage("pong"))).toBe(false);
    expect(authorization.allowsOutbound(outboundMessage("rpc_error"))).toBe(true);
  });

  test("exact request and response scopes are independent", () => {
    const authorization = new SessionAuthorization(OWNER_PERMISSIONS, ["ping"]);
    expect(authorization.allowsInbound(inboundMessage("ping"))).toBe(true);
    expect(authorization.allowsOutbound(outboundMessage("pong"))).toBe(false);
    authorization.replaceScopes(["pong"]);
    expect(authorization.allowsInbound(inboundMessage("ping"))).toBe(false);
    expect(authorization.allowsOutbound(outboundMessage("pong"))).toBe(true);
  });

  test("scope inputs are copied and permission replacement does not discard restrictions", () => {
    const initialScopes = ["hub.execution.*"];
    const authorization = new SessionAuthorization(["hub.execute"], initialScopes);
    initialScopes.push("*");
    authorization.replacePermissions(OWNER_PERMISSIONS);
    expect(authorization.allowsInbound(inboundMessage("ping"))).toBe(false);
    expect(authorization.allowsInbound(inboundMessage("hub.execution.agent.create.request"))).toBe(
      true,
    );
    const replacementScopes = ["ping", "pong"];
    authorization.replaceScopes(replacementScopes);
    replacementScopes.push("*");
    expect(authorization.allowsInbound(inboundMessage("get_daemon_config_request"))).toBe(false);
    authorization.replacePermissions([]);
    expect(authorization.allowsInbound(inboundMessage("ping"))).toBe(false);
    expect(authorization.allowsOutbound(outboundMessage("pong"))).toBe(false);
    expect(authorization.listPermissions()).toEqual([]);
  });

  test("explicit scopes restrict owner authority in both directions", () => {
    const authorization = new SessionAuthorization(OWNER_PERMISSIONS, ["hub.execution.*"]);
    expect(authorization.allowsInbound(inboundMessage("hub.execution.agent.create.request"))).toBe(
      true,
    );
    expect(authorization.allowsOutbound(outboundMessage("hub.execution.agent.update"))).toBe(true);
    expect(authorization.allowsInbound(inboundMessage("ping"))).toBe(false);
    expect(authorization.allowsOutbound(outboundMessage("pong"))).toBe(false);
    expect(authorization.listPermissions()).toEqual(OWNER_PERMISSIONS);
  });
});
