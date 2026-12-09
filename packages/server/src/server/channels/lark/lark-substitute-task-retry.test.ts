import { describe, expect, test } from "vitest";
import type { LarkSubstituteTask } from "@getpaseo/protocol/messages";
import { createLarkSubstituteRetryEvent } from "./lark-substitute-task-retry.js";

function task(rawMessage?: LarkSubstituteTask["rawMessage"]): LarkSubstituteTask {
  return {
    id: "task-1",
    botId: "bot-1",
    modeId: "mode-1",
    modeName: "Mode",
    source: "private_scan",
    chatId: "oc_private",
    chatName: null,
    messageId: "om_source",
    senderOpenId: "ou_peer",
    senderName: "Peer",
    content: "[图片 1]",
    rawMessage,
    status: "failed",
    failureStage: "reply",
    scheduledAt: null,
    startedAt: null,
    completedAt: null,
    agentId: null,
    error: "timeout",
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
  };
}

describe("createLarkSubstituteRetryEvent", () => {
  test("restores resources and threading from the persisted raw source", () => {
    const rawMessage = {
      message_id: "om_source",
      chat_id: "oc_private",
      msg_type: "image",
      root_id: "om_root",
      body: { content: '{"image_key":"img_private"}' },
      sender: { id: "ou_peer", id_type: "open_id" },
    };
    expect(createLarkSubstituteRetryEvent(task(rawMessage))).toMatchObject({
      eventId: "substitute-retry:task-1",
      messageType: "image",
      rootMessageId: "om_root",
      chatType: "p2p",
      rawMessage,
      resources: [{ type: "image", key: "img_private" }],
    });
  });

  test("does not restore a snapshot belonging to a different source message", () => {
    const rawMessage = {
      message_id: "om_other",
      msg_type: "image",
      content: '{"image_key":"img_wrong"}',
    };
    const event = createLarkSubstituteRetryEvent(task(rawMessage));
    expect(event.messageId).toBe("om_source");
    expect(event.resources).toBeUndefined();
    expect(event.rawMessage).toBeUndefined();
  });

  test("keeps legacy tasks usable as source-ID hydration requests", () => {
    expect(createLarkSubstituteRetryEvent(task())).toMatchObject({
      messageId: "om_source",
      chatId: "oc_private",
      openId: "ou_peer",
      text: "[图片 1]",
    });
  });
});
