import { expect, test } from "vitest";
import { LarkChannelStatusSchema } from "./types.js";
import { validateWSOutboundMessage } from "../../validation/ws-outbound.js";

const legacyStatus = {
  enabled: true,
  connectionStatus: "connected",
  error: null,
  appId: null,
  hasAppSecret: true,
  hasEncryptKey: false,
  hasVerificationToken: false,
  domain: "feishu",
  target: { kind: "workspace", cwd: null, workspaceId: null },
  bot: null,
  pendingPairings: [],
  authorizedUsers: [],
};

test("the wire validator retains the relay queue and accepts older status snapshots", () => {
  const queuedMessages = [
    {
      agentId: "agent",
      botId: "bot",
      messageId: "om_b",
      text: "Second question",
      createdAt: "2026-12-02T08:00:00.000Z",
    },
  ];
  for (const fields of [
    {},
    { queuedMessages },
    { queuedMessages: [{ ...queuedMessages[0], editing: true }] },
  ]) {
    const status = LarkChannelStatusSchema.parse({ ...legacyStatus, ...fields });
    const parsed = validateWSOutboundMessage({
      type: "session",
      message: { type: "channel.lark.status_changed", payload: { status } },
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.type !== "session") throw new Error("Invalid status");
    if (parsed.data.message.type !== "channel.lark.status_changed") {
      throw new Error("Invalid status event");
    }
    expect(parsed.data.message.payload.status.queuedMessages).toEqual(
      "queuedMessages" in fields ? fields.queuedMessages : undefined,
    );
  }
});
