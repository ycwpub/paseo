import { describe, expect, it } from "vitest";
import {
  AgentShareCreateRequestSchema,
  AgentShareCreateResponseSchema,
  AgentShareDeleteRequestSchema,
} from "./agent-share-rpc-schemas.js";
import { ServerInfoStatusPayloadSchema, SessionInboundMessageSchema } from "./messages.js";

describe("Agent share RPC schemas", () => {
  it("parses create and delete requests through the Session union", () => {
    expect(
      SessionInboundMessageSchema.parse({
        type: "agent.share.create.request",
        requestId: "request-create",
        agentId: "agent-1",
        includeDetails: true,
      }),
    ).toEqual({
      type: "agent.share.create.request",
      requestId: "request-create",
      agentId: "agent-1",
      includeDetails: true,
    });
    expect(
      AgentShareDeleteRequestSchema.parse({
        type: "agent.share.delete.request",
        requestId: "request-delete",
        shareId: "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
      }).shareId,
    ).toMatch(/^shr_/);
  });

  it("returns both the static page and long-image URLs", () => {
    expect(
      AgentShareCreateResponseSchema.parse({
        type: "agent.share.create.response",
        payload: {
          requestId: "request-create",
          share: {
            shareId: "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
            title: "会话标题",
            createdAt: "2026-10-17T00:00:00.000Z",
            url: "http://127.0.0.1:6767/share/shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
            imageUrl:
              "http://127.0.0.1:6767/share/shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890/image.png",
          },
          error: null,
        },
      }).payload.share?.title,
    ).toBe("会话标题");
  });

  it("keeps the capability optional", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-old",
        features: {},
      }).features?.agentConversationSharing,
    ).toBeUndefined();
  });

  it("keeps request schemas independently usable", () => {
    expect(
      AgentShareCreateRequestSchema.parse({
        type: "agent.share.create.request",
        requestId: "request-create",
        agentId: "agent-1",
      }).agentId,
    ).toBe("agent-1");
  });
});
