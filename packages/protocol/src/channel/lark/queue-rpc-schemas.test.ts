import { describe, expect, test } from "vitest";
import {
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
  ServerInfoStatusPayloadSchema,
} from "../../messages.js";
import { LarkChannelStatusSchema } from "./types.js";
import { LarkQueuedMessageSchema } from "./queued-message-types.js";
import { validateWSOutboundMessage } from "../../validation/ws-outbound.js";

const target = { botId: "bot-1", messageId: "message-1" };

describe("Lark relay queue RPC schemas", () => {
  test.each([
    { type: "edit", ...target },
    { type: "save", ...target, token: "edit-1", text: "  Revised question\n" },
    { type: "cancel", ...target, token: "edit-1" },
    { type: "renew", ...target, token: "edit-1" },
    { type: "remove", ...target },
    { type: "reorder", order: [target, { botId: "bot-2", messageId: "message-1" }] },
    { type: "steer", ...target },
  ])("registers an Agent-scoped $type action with complete message identity", (action) => {
    const request = {
      type: "channel.lark.queue.mutate.request",
      requestId: "request-1",
      agentId: "agent-1",
      action,
    };
    expect(SessionInboundMessageSchema.safeParse(request)).toEqual({
      success: true,
      data: request,
    });
  });

  test("registers an edit reservation response with a safe channel snapshot", () => {
    const status = LarkChannelStatusSchema.parse({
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
      queuedMessages: [
        {
          agentId: "agent-1",
          ...target,
          text: "Original question",
          createdAt: "2026-12-02T08:00:00.000Z",
        },
      ],
    });
    const response = {
      type: "channel.lark.queue.mutate.response",
      payload: {
        requestId: "request-1",
        status,
        error: null,
        editToken: "edit-1",
        expiresAt: "2026-12-02T08:01:00.000Z",
      },
    };
    expect(SessionOutboundMessageSchema.safeParse(response)).toEqual({
      success: true,
      data: response,
    });
  });

  test("preserves optional editing state without adding tokens to the queue schema", () => {
    const row = {
      agentId: "agent-1",
      ...target,
      text: "Original question",
      createdAt: "2026-12-02T08:00:00.000Z",
    };
    expect(LarkQueuedMessageSchema.parse(row)).toEqual(row);
    expect(
      LarkQueuedMessageSchema.parse({
        ...row,
        editing: true,
        token: "private-token",
        editToken: "private-token",
      }),
    ).toEqual({ ...row, editing: true });
    expect(LarkQueuedMessageSchema.parse({ ...row, editing: false })).toEqual({
      ...row,
      editing: false,
    });
  });

  test("keeps the queue action capability optional and preserves advertised support", () => {
    const legacy = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "server-1",
      features: {},
    });
    expect(legacy.features).toEqual({});
    const current = ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "server-1",
      features: { lark_relay_queue_actions: true },
    });
    expect(current.features).toEqual({ lark_relay_queue_actions: true });
  });

  test.each([
    { type: "unknown", ...target },
    { type: "edit", botId: "bot-1" },
    { type: "edit", messageId: "message-1" },
    { type: "remove", botId: "", messageId: "message-1" },
    { type: "steer", botId: "bot-1", messageId: "" },
    { type: "save", ...target, text: "Revised question" },
    { type: "save", ...target, token: "edit-1" },
    { type: "cancel", ...target },
    { type: "renew", ...target, token: "" },
    { type: "reorder", order: [{ botId: "bot-1" }] },
    { type: "reorder", order: "message-1" },
  ])("rejects malformed actions: %j", (action) => {
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "channel.lark.queue.mutate.request",
        requestId: "request-1",
        agentId: "agent-1",
        action,
      }).success,
    ).toBe(false);
  });

  test.each([
    { requestId: "request-1" },
    { requestId: "request-1", status: null, error: null },
    { requestId: "request-1", error: "Queue item already consumed" },
    { requestId: "request-1", editToken: "edit-1", expiresAt: "2026-12-02T08:01:00.000Z" },
  ])("accepts optional response fields through the generated wire validator: %j", (payload) => {
    const envelope = {
      type: "session",
      message: { type: "channel.lark.queue.mutate.response", payload },
    };
    expect(validateWSOutboundMessage(envelope)).toEqual({
      success: true,
      data: envelope,
      skipped: [],
    });
  });

  test.each(["requestId", "agentId", "action"])("requires request field %s", (field) => {
    const request: Record<string, unknown> = {
      type: "channel.lark.queue.mutate.request",
      requestId: "request-1",
      agentId: "agent-1",
      action: { type: "edit", ...target },
    };
    delete request[field];
    expect(SessionInboundMessageSchema.safeParse(request).success).toBe(false);
  });
});
