import { describe, expect, it } from "vitest";

import {
  LarkDirectoryScanGroupUsersRequestSchema,
  LarkDirectoryScanGroupUsersResponseSchema,
} from "./directory-group-user-scan-rpc-schemas.js";

describe("Lark directory group-user scan RPC", () => {
  it("accepts a bot-scoped group and an explicit message time range", () => {
    expect(
      LarkDirectoryScanGroupUsersRequestSchema.parse({
        type: "channel.lark.directory.scan_group_users.request",
        requestId: "scan-group-users",
        appId: "cli_test",
        chatId: "oc_settlement",
        lookbackMinutes: 10_080,
        startTime: 1_797_062_400,
        endTime: 1_797_066_000,
      }),
    ).toMatchObject({
      appId: "cli_test",
      chatId: "oc_settlement",
      lookbackMinutes: 10_080,
      startTime: 1_797_062_400,
      endTime: 1_797_066_000,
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

  it("rejects incomplete, reversed, and over-seven-day explicit ranges", () => {
    for (const input of [
      { startTime: 1_797_062_400 },
      { startTime: 1_797_066_000, endTime: 1_797_062_400 },
      { startTime: 1_797_062_400, endTime: 1_797_062_400 + 10_081 * 60 },
    ]) {
      expect(
        LarkDirectoryScanGroupUsersRequestSchema.safeParse({
          type: "channel.lark.directory.scan_group_users.request",
          requestId: "invalid-range",
          appId: "cli_test",
          chatId: "oc_settlement",
          lookbackMinutes: 10_080,
          ...input,
        }).success,
      ).toBe(false);
    }
  });

  it("returns unsaved candidates with their latest message and the scanned message count", () => {
    expect(
      LarkDirectoryScanGroupUsersResponseSchema.parse({
        type: "channel.lark.directory.scan_group_users.response",
        payload: {
          requestId: "scan-group-users",
          users: [],
          candidates: [
            {
              appId: "cli_test",
              openId: "ou_alice",
              displayName: "张三",
              latestMessageContent: "请帮忙确认账单",
              latestMessageAt: "2026-10-15T00:00:00.000Z",
              messageCount: 3,
              inDirectory: false,
            },
          ],
          scannedMessageCount: 12,
          status: null,
          error: null,
        },
      }).payload,
    ).toMatchObject({
      scannedMessageCount: 12,
      candidates: [
        {
          openId: "ou_alice",
          latestMessageContent: "请帮忙确认账单",
          inDirectory: false,
        },
      ],
    });
  });
});
