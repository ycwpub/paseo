import { describe, expect, it } from "vitest";

import {
  LarkDirectoryScanGroupUsersRequestSchema,
  LarkDirectoryScanGroupUsersResponseSchema,
} from "./directory-group-user-scan-rpc-schemas.js";

describe("Lark directory group-user scan RPC", () => {
  it("accepts a bot-scoped group and a seven-day lookback", () => {
    expect(
      LarkDirectoryScanGroupUsersRequestSchema.parse({
        type: "channel.lark.directory.scan_group_users.request",
        requestId: "scan-group-users",
        appId: "cli_test",
        chatId: "oc_settlement",
        lookbackMinutes: 10_080,
      }),
    ).toMatchObject({
      appId: "cli_test",
      chatId: "oc_settlement",
      lookbackMinutes: 10_080,
    });
  });

  it("rejects empty groups and lookbacks beyond seven days", () => {
    expect(
      LarkDirectoryScanGroupUsersRequestSchema.safeParse({
        type: "channel.lark.directory.scan_group_users.request",
        requestId: "empty-chat",
        appId: "cli_test",
        chatId: "",
        lookbackMinutes: 60,
      }).success,
    ).toBe(false);
    expect(
      LarkDirectoryScanGroupUsersRequestSchema.safeParse({
        type: "channel.lark.directory.scan_group_users.request",
        requestId: "too-long",
        appId: "cli_test",
        chatId: "oc_settlement",
        lookbackMinutes: 10_081,
      }).success,
    ).toBe(false);
  });

  it("returns saved local contacts and the scanned message count", () => {
    expect(
      LarkDirectoryScanGroupUsersResponseSchema.parse({
        type: "channel.lark.directory.scan_group_users.response",
        payload: {
          requestId: "scan-group-users",
          users: [
            {
              appId: "cli_test",
              openId: "ou_alice",
              displayName: "张三",
              email: null,
              updatedAt: "2026-10-15T00:00:00.000Z",
            },
          ],
          scannedMessageCount: 12,
          status: null,
          error: null,
        },
      }).payload.scannedMessageCount,
    ).toBe(12);
  });
});
