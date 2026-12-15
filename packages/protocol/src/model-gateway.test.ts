import { expect, it } from "vitest";
import { ArkConnectionSchema } from "./ark-models.js";
import { normalizeArkConnection } from "./ark-model-normalization.js";
import { SessionInboundMessageSchema } from "./messages.js";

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

it("accepts gateway installation and rejects an empty provider selection", () => {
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
  ).toBe(false);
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
