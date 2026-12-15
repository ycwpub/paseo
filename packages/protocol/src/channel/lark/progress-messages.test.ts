import { expect, test } from "vitest";
import { ServerInfoStatusPayloadSchema } from "../../messages.js";
import { LarkChannelConfigureRequestSchema } from "./rpc-schemas.js";

test("progress messages remain optional and accept only explicit booleans", () => {
  const input = { type: "channel.lark.configure.request", requestId: "request" };
  expect(LarkChannelConfigureRequestSchema.parse(input).progressMessagesEnabled).toBeUndefined();
  for (const enabled of [false, true])
    expect(
      LarkChannelConfigureRequestSchema.parse({ ...input, progressMessagesEnabled: enabled }),
    ).toHaveProperty("progressMessagesEnabled", enabled);
  expect(
    LarkChannelConfigureRequestSchema.safeParse({ ...input, progressMessagesEnabled: "true" })
      .success,
  ).toBe(false);
});

test("hosts can advertise progress controls without requiring them on old hosts", () => {
  const input = { status: "server_info", serverId: "host", features: {} };
  expect(ServerInfoStatusPayloadSchema.parse(input).features?.larkProgressMessages).toBeUndefined();
  expect(
    ServerInfoStatusPayloadSchema.parse({ ...input, features: { larkProgressMessages: true } })
      .features?.larkProgressMessages,
  ).toBe(true);
});
