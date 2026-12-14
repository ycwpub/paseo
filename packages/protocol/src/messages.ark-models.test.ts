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
  it("roundtrips an optional expected connection without requiring it from older clients", () => {
    const expectedConnection = {
      ...connection,
      id: "ark-a",
      models: { a: { endpoint: "ep-a" }, b: { endpoint: "ep-b" } },
      defaultModelId: "a",
    };
    const request = {
      type: "ark_connection_request",
      requestId: "baseline",
      operation: { action: "save", connection: expectedConnection, expectedConnection },
    };
    const parsed = SessionInboundMessageSchema.parse(request);
    expect(parsed).toMatchObject(request);
    expect(
      SessionInboundMessageSchema.safeParse({
        ...request,
        operation: { action: "save", connection: expectedConnection },
      }).success,
    ).toBe(true);
    expect(
      SessionInboundMessageSchema.safeParse({
        ...request,
        operation: {
          ...request.operation,
          expectedConnection: { ...expectedConnection, id: "../bad" },
        },
      }).success,
    ).toBe(false);
  });

  it("rejects mismatched connection ids through generated outbound validation", () => {
    const message = {
      type: "ark_connection_response",
      payload: {
        requestId: "mismatch",
        error: null,
        result: {
          connections: { "ark-a": { ...connection, id: "ark-b" } },
          providerIds: [],
          saved: true,
        },
      },
    };
    expect(SessionOutboundMessageSchema.safeParse(message).success).toBe(false);
    const result = validateWSOutboundMessage({ type: "session", message });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({
          code: "custom",
          path: ["message", "payload", "result", "connections", "ark-a", "id"],
        }),
      );
  });

  it.each(["get_daemon_config_response", "set_daemon_config_response"])(
    "enforces connection ids and preserves defaults in generated %s",
    (type) => {
      const message = {
        type,
        payload: {
          requestId: "config",
          config: {
            mcp: { injectIntoAgents: true },
            arkConnections: { "ark-a": { ...connection, id: "ark-b" } },
          },
        },
      };
      expect(SessionOutboundMessageSchema.safeParse(message).success).toBe(false);
      const mismatch = validateWSOutboundMessage({ type: "session", message });
      expect(mismatch.success).toBe(false);
      if (!mismatch.success)
        expect(mismatch.error.issues).toContainEqual(
          expect.objectContaining({
            code: "custom",
            path: ["message", "payload", "config", "arkConnections", "ark-a", "id"],
          }),
        );
      const valid = {
        ...message,
        payload: {
          ...message.payload,
          config: {
            ...message.payload.config,
            arkConnections: { "ark-a": { ...connection, id: "ark-a" } },
          },
        },
      };
      expect(validateWSOutboundMessage({ type: "session", message: valid })).toMatchObject({
        success: true,
        data: { type: "session", message: SessionOutboundMessageSchema.parse(valid) },
      });
      expect(valid.payload.config.arkConnections["ark-a"]).toEqual({
        ...connection,
        id: "ark-a",
      });
    },
  );

  it("roundtrips multi-model config and response through Zod and generated validators", () => {
    const provider = {
      ...connection,
      id: "ark-a",
      providerName: "Provider label",
      base_url: "https://example.com/API/v1/",
      wire_api: "responses",
      addTerminal: false,
      models: {
        primary: { endpoint: "Raw/Model.V1", name: "Model label", agents: ["codex"] },
        secondary: { endpoint: "raw/Model.V1" },
      },
      defaultModelId: "primary",
      legacyAliases: {
        connectionIds: ["ark-old"],
        providerIds: ["ark-old-codex"],
        modelRefs: [
          {
            connectionId: "ark-old",
            providerId: "ark-old-codex",
            agent: "codex",
            modelId: "ep-old",
            targetModelId: "primary",
            isDefault: true,
          },
        ],
      },
    };
    const config = { arkConnections: { "ark-a": provider } };
    expect(MutableDaemonConfigPatchSchema.parse(config)).toEqual(config);
    const message = {
      type: "ark_connection_response",
      payload: {
        requestId: "multi",
        error: null,
        result: {
          connections: config.arkConnections,
          providerIds: ["ark-a-codex"],
          saved: true,
          reused: true,
          connectionId: "ark-a",
          cleanup: { scope: "paseo", removedModelIds: ["old"] },
        },
      },
    };
    expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
    expect(validateWSOutboundMessage({ type: "session", message })).toMatchObject({
      success: true,
      data: { type: "session", message },
    });
  });

  it("accepts future keys and empty providers throughout Ark wire containers", () => {
    const provider = {
      id: "ark-empty",
      endpoint: "",
      api_key: "KEY",
      base_url: "https://example.com",
      wire_api: "responses",
      agents: [],
      addTerminal: false,
      models: {},
      future: true,
    };
    const message = {
      type: "ark_connection_response",
      payload: {
        requestId: "empty",
        error: null,
        result: {
          connections: { "ark-empty": provider },
          providerIds: [],
          saved: true,
          future: true,
        },
      },
    };
    expect(SessionOutboundMessageSchema.safeParse(message).success).toBe(true);
    expect(validateWSOutboundMessage({ type: "session", message }).success).toBe(true);
    const request = {
      type: "ark_connection_request",
      requestId: "rename",
      operation: {
        action: "rename-model",
        connectionId: "ark-empty",
        modelId: "local-id",
        name: "Renamed",
        future: true,
      },
    };
    expect(SessionInboundMessageSchema.safeParse(request).success).toBe(true);
  });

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
