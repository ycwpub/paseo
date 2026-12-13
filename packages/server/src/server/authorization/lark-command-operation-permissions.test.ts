import { expect, test } from "vitest";
import { SessionOutboundMessageSchema } from "@getpaseo/protocol/messages";
import {
  requiredPermissionForInbound,
  requiredPermissionForOutbound,
} from "./operation-permissions.js";

test.each([
  ["list", "daemon.read"],
  ["create", "daemon.manage"],
  ["update", "daemon.manage"],
  ["delete", "daemon.manage"],
  ["execution.list", "daemon.read"],
  ["execution.pause", "daemon.manage"],
  ["execution.delete", "daemon.manage"],
] as const)("requires matching %s request and response permissions", (operation, permission) => {
  expect(requiredPermissionForInbound(`channel.lark.command.${operation}.request`)).toBe(
    permission,
  );
  const message = SessionOutboundMessageSchema.parse({
    type: `channel.lark.command.${operation}.response`,
    payload: {
      requestId: "req",
      configs: [],
      config: null,
      deleted: false,
      executions: [],
      pausedExecutionIds: [],
      deletedExecutionIds: [],
      error: null,
    },
  });
  expect(requiredPermissionForOutbound(message)).toBe(permission);
});

test("requires daemon read permission for authoritative configuration pushes", () => {
  expect(
    requiredPermissionForOutbound({
      type: "channel.lark.command.changed",
      payload: { configs: [] },
    }),
  ).toBe("daemon.read");
});
