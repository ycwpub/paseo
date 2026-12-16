import { expect, it } from "vitest";
import { ModelGatewayActionSchema, ModelGatewayStatusSchema } from "../src/model-gateway.js";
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
