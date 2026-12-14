import { describe, expect, it } from "vitest";
import {
  MutableDaemonConfigSchema,
  MutableDaemonConfigPatchSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "./messages.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

const connection = { endpoint: "ep-model-1", api_key: "ARK_API_KEY", agents: ["codex"] };

describe("Ark config and messages", () => {
  it("defaults saved connections to an empty record", () => {
    expect(
      MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: true } }).arkConnections,
    ).toEqual({});
  });

  it("validates partial patches without supplying connection defaults", () => {
    const patch = {
      arkConnections: { "ark-model-1": { name: "New name" } },
      removeArkConnections: ["ark-old"],
    };
    expect(MutableDaemonConfigPatchSchema.parse(patch)).toEqual(patch);
    expect(
      MutableDaemonConfigPatchSchema.safeParse({
        arkConnections: { "ark-model-1": { api_key: "sk-secret" } },
      }).success,
    ).toBe(false);
    expect(
      MutableDaemonConfigSchema.safeParse({
        mcp: { injectIntoAgents: true },
        arkConnections: { "../bad": { ...connection, id: "ark-model-1" } },
      }).success,
    ).toBe(false);
  });

  it("rejects mismatched patch ids through config and inbound message schemas", () => {
    const config = { arkConnections: { "ark-a": { id: "ark-b" } } };
    const mismatch = MutableDaemonConfigPatchSchema.safeParse(config);
    expect(mismatch.success).toBe(false);
    if (!mismatch.success)
      expect(mismatch.error.issues[0]?.path).toEqual(["arkConnections", "ark-a", "id"]);
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "set_daemon_config_request",
        requestId: "ark-patch",
        config,
      }).success,
    ).toBe(false);
  });

  it("accepts full saved connections in config patches without changing ids", () => {
    const config = {
      arkConnections: {
        "ark-a": {
          ...connection,
          id: "ark-a",
          base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
          wire_api: "responses",
          addTerminal: false,
        },
      },
    };
    const request = { type: "set_daemon_config_request", requestId: "ark-patch", config };
    expect(MutableDaemonConfigPatchSchema.parse(config)).toEqual(config);
    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  });

  it.each(["responses", "chat/completions", "messages"])(
    "rejects the %s request suffix through config, messages and generated validation",
    (suffix) => {
      const invalidConnection = {
        ...connection,
        id: "ark-a",
        base_url: `https://example.com/api/v3/${suffix}`,
        wire_api: "responses",
        addTerminal: false,
      };
      expect(
        MutableDaemonConfigPatchSchema.safeParse({
          arkConnections: { "ark-a": { base_url: invalidConnection.base_url } },
        }).success,
      ).toBe(false);
      expect(
        SessionInboundMessageSchema.safeParse({
          type: "ark_connection_request",
          requestId: "ark-url",
          operation: { action: "save", connection: invalidConnection },
        }).success,
      ).toBe(false);
      expect(
        validateWSOutboundMessage({
          type: "session",
          message: {
            type: "ark_connection_response",
            payload: {
              requestId: "ark-url",
              error: null,
              result: { connections: { "ark-a": invalidConnection }, providerIds: [], saved: true },
            },
          },
        }).success,
      ).toBe(false);
    },
  );

  it("roundtrips requests with defaults and typed results through the message unions", () => {
    const request = SessionInboundMessageSchema.parse({
      type: "ark_connection_request",
      requestId: "ark-req",
      operation: { action: "save", connection },
    });
    expect(request).toMatchObject({
      operation: {
        connection: {
          base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
          wire_api: "responses",
          addTerminal: false,
        },
      },
    });
    expect(SessionInboundMessageSchema.parse(JSON.parse(JSON.stringify(request)))).toEqual(request);
    const response = {
      type: "ark_connection_response",
      payload: {
        requestId: "ark-req",
        error: null,
        result: {
          connections: {
            "ark-model-1": {
              ...connection,
              id: "ark-model-1",
              base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
              wire_api: "responses",
              addTerminal: false,
            },
          },
          providerIds: ["ark-model-1"],
          saved: true,
          diagnostic: {
            credential: { envVar: "ARK_API_KEY", status: "available" },
            agents: [{ agent: "codex", status: "available", providerId: "ark-model-1" }],
            model: { model: "doubao", source: "response" },
            warnings: [],
            verified: true,
          },
        },
      },
    };
    expect(SessionOutboundMessageSchema.parse(JSON.parse(JSON.stringify(response)))).toEqual(
      response,
    );
  });

  it("roundtrips failure responses", () => {
    const response = {
      type: "ark_connection_response",
      payload: { requestId: "ark-req", result: null, error: "Credential unavailable" },
    };
    expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
  });
});
