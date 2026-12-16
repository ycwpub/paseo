import { expect, it } from "vitest";
import { ArkConnectionSchema } from "./ark-models.js";
import { normalizeArkConnection } from "./ark-model-normalization.js";
import { SessionInboundMessageSchema } from "./messages.js";
import { ModelGatewayResponseSchema } from "./model-gateway.js";
import { validateWSOutboundMessage } from "./validation/ws-outbound.js";

it("preserves external proxy settings through legacy multi-model normalization", () => {
  const connection = ArkConnectionSchema.parse({
    id: "ark-generic",
    endpoint: "model",
    api_key: "UPSTREAM_KEY",
    agents: ["claude"],
    base_url: "https://provider.example/v1",
    wire_api: "messages",
    proxy: {
      mode: "external",
      base_url: "https://gateway.example:8443/api/v1",
      api_key: "GATEWAY_KEY",
      models: { model: "gateway-model" },
    },
  });
  expect(normalizeArkConnection(connection).proxy).toEqual(connection.proxy);
  expect(
    ArkConnectionSchema.safeParse({
      ...connection,
      proxy: { ...connection.proxy, api_key: "sk-literal-secret" },
    }).success,
  ).toBe(false);
});

it.each([1023, 65536, 4500.5])("rejects invalid gateway port %s at the wire boundary", (port) => {
  expect(
    SessionInboundMessageSchema.safeParse({
      type: "model_gateway.manage.request",
      requestId: "install",
      action: { type: "install", port, providerIds: ["ark-test"] },
    }).success,
  ).toBe(false);
});

it("accepts generic gateway installation with an empty legacy provider selection", () => {
  const request = {
    type: "model_gateway.manage.request",
    requestId: "install",
    action: { type: "install", port: 4500, providerIds: ["ark-test"] },
  };
  expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
  expect(
    SessionInboundMessageSchema.safeParse({
      ...request,
      action: { ...request.action, providerIds: [] },
    }).success,
  ).toBe(true);
});

it("accepts a single-agent or multi-agent profile action", () => {
  const request = {
    type: "model_gateway.manage.request",
    requestId: "profile",
    action: { type: "profile", providerId: "ark-test", makeDefault: false },
  };
  expect(
    SessionInboundMessageSchema.parse({
      ...request,
      action: { ...request.action, agent: "claude" },
    }),
  ).toMatchObject({ action: { agent: "claude" } });
  expect(
    SessionInboundMessageSchema.parse({
      ...request,
      action: { ...request.action, agents: ["claude", "codex"] },
    }),
  ).toMatchObject({ action: { agents: ["claude", "codex"] } });
  expect(
    SessionInboundMessageSchema.safeParse({
      ...request,
      action: { ...request.action, agents: [] },
    }).success,
  ).toBe(false);
});

it("preserves public model details and accepts statuses from older hosts", () => {
  const result = {
    stage: "ready",
    port: 4600,
    providerIds: [],
    running: true,
    supported: true,
    directory: "/independent",
  };
  const response = {
    type: "model_gateway.manage.response",
    payload: { requestId: "status", result, error: null },
  };
  expect(ModelGatewayResponseSchema.parse(response)).toEqual(response);
  const detailed = {
    ...response,
    payload: {
      ...response.payload,
      result: {
        ...result,
        routeCount: 1,
        models: [
          {
            alias: "provider/model",
            model: "model",
            baseUrl: "https://api.example/v1",
            wireApi: "responses",
          },
        ],
      },
    },
  };
  expect(ModelGatewayResponseSchema.parse(detailed)).toEqual(detailed);
  expect(validateWSOutboundMessage({ type: "session", message: detailed })).toMatchObject({
    success: true,
    data: { message: detailed },
  });
  const failed = {
    ...response,
    payload: { ...response.payload, result: { ...result, modelsError: "读取已接入模型失败" } },
  };
  expect(ModelGatewayResponseSchema.parse(failed)).toEqual(failed);
  expect(validateWSOutboundMessage({ type: "session", message: failed })).toMatchObject({
    success: true,
    data: { message: failed },
  });
});
