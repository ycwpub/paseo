import { describe, expect, it, vi } from "vitest";
import { DaemonResourceRpcClient } from "./daemon-resource-rpc-client.js";

describe("DaemonResourceRpcClient Lark group-user scan", () => {
  it("sends the bot-scoped group and explicit time range", async () => {
    const sendRequest = vi.fn(async () => ({
      requestId: "scan-group-users",
      users: [],
      scannedMessageCount: 0,
      status: null,
      error: null,
    }));
    const client = new DaemonResourceRpcClient(sendRequest);

    await client.scanLarkDirectoryGroupUsers({
      requestId: "scan-group-users",
      appId: "cli_test",
      chatId: "oc_settlement",
      lookbackMinutes: 10_080,
      startTime: 1_797_062_400,
      endTime: 1_797_066_000,
    });

    expect(sendRequest).toHaveBeenCalledWith({
      requestId: "scan-group-users",
      message: {
        type: "channel.lark.directory.scan_group_users.request",
        appId: "cli_test",
        chatId: "oc_settlement",
        lookbackMinutes: 10_080,
        startTime: 1_797_062_400,
        endTime: 1_797_066_000,
      },
      responseType: "channel.lark.directory.scan_group_users.response",
    });
  });
});
