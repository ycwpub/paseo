import { expect, it } from "vitest";
import {
  ModelGatewayActionSchema,
  ModelGatewayStatusSchema,
  ModelGatewayResponseSchema,
} from "../src/model-gateway.js";
import { validateWSOutboundMessage } from "../src/validation/ws-outbound.js";
import { ArkConnectionOperationSchema, ArkConnectionResultSchema } from "../src/ark-models.js";

it("accepts both generic installation and existing provider-selection requests", () => {
  expect(ModelGatewayActionSchema.parse({ type: "install", port: 4600 })).toEqual({
    type: "install",
    port: 4600,
  });
  expect(
    ModelGatewayActionSchema.parse({ type: "install", port: 4600, providerIds: ["ark-example"] })
      .providerIds,
  ).toEqual(["ark-example"]);
  expect(
    ModelGatewayActionSchema.safeParse({
      type: "profile",
      providerId: "ark-example",
      agents: ["claude"],
    }).success,
  ).toBe(true);
});
it("requires model and Agent selection for a new launcher operation", () => {
  expect(
    ArkConnectionOperationSchema.safeParse({
      action: "profile",
      connectionId: "ark-example",
      modelId: "second",
      agent: "claude",
      makeDefault: true,
    }).success,
  ).toBe(true);
  expect(
    ArkConnectionOperationSchema.safeParse({
      action: "profile",
      connectionId: "ark-example",
      agent: "claude",
    }).success,
  ).toBe(false);
});
it("continues accepting statuses and Ark results that omit the new fields", () => {
  expect(
    ModelGatewayStatusSchema.safeParse({
      stage: "ready",
      port: 4600,
      providerIds: [],
      supported: true,
      running: false,
      directory: "/independent",
    }).success,
  ).toBe(true);
  expect(
    ArkConnectionResultSchema.safeParse({ connections: {}, providerIds: [], saved: false }).success,
  ).toBe(true);
});
it("accepts inspection and confirmation without requiring new fields in legacy install requests", () => {
  const paths = {
    python: "~/.pyenv/versions/3.12.12",
    venv: "/custom/venv",
    litellm: "/custom/packages",
  };
  expect(ModelGatewayActionSchema.parse({ type: "inspect", port: 4600, paths })).toEqual({
    type: "inspect",
    port: 4600,
    paths,
  });
  expect(
    ModelGatewayActionSchema.parse({
      type: "install",
      port: 4600,
      paths,
      confirmationId: "confirmation",
    }),
  ).toMatchObject({ paths, confirmationId: "confirmation" });
  expect(ModelGatewayActionSchema.safeParse({ type: "install", port: 4600 }).success).toBe(true);
});
it("preserves installation plans through both response validators", () => {
  const response = {
    type: "model_gateway.manage.response",
    payload: {
      requestId: "inspect",
      error: null,
      result: {
        stage: "absent",
        providerIds: [],
        supported: true,
        running: false,
        directory: "/independent",
        installation: {
          paths: { python: "/python", venv: "/venv", litellm: "/packages" },
          canInstall: true,
          confirmationId: "confirmed",
          items: [
            { component: "python", operation: "download", path: "/python", version: "3.12.12" },
            { component: "installer", operation: "download", path: "/independent/uv" },
          ],
        },
      },
    },
  };
  expect(ModelGatewayResponseSchema.parse(response)).toEqual(response);
  expect(validateWSOutboundMessage({ type: "session", message: response }).success).toBe(true);
});
