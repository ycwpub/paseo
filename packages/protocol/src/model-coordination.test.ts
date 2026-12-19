import { describe, expect, it } from "vitest";
import {
  MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  MODEL_COORDINATION_DEFAULT_PORT,
  MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
  MODEL_COORDINATION_MAX_LOCK_WAIT_MS,
  MODEL_COORDINATION_MAX_TPM_WAIT_MS,
  ModelCoordinationConfigSchema,
  ModelCoordinationRequestSchema,
} from "./model-coordination.js";
import { ArkConnectionInputSchema } from "./ark-models.js";

describe("model coordination protocol", () => {
  it("defaults to a local coordinator with 24-hour waits and local fallback", () => {
    const config = ModelCoordinationConfigSchema.parse({ version: 1 });
    expect(config).toMatchObject({
      enabled: true,
      host: "127.0.0.1",
      port: MODEL_COORDINATION_DEFAULT_PORT,
      autostart: true,
      fallbackLocal: true,
      tpmWaitMs: MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
      lockWaitMs: MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
    });
    expect(config.tpmWaitMs).toBe(24 * 60 * 60 * 1000);
    expect(config.lockWaitMs).toBe(24 * 60 * 60 * 1000);
  });

  it("allows configurable waits and local fallback while bounding them to 7 days", () => {
    expect(
      ModelCoordinationConfigSchema.safeParse({
        version: 1,
        fallbackLocal: false,
        tpmWaitMs: 0,
        lockWaitMs: MODEL_COORDINATION_MAX_LOCK_WAIT_MS,
      }).success,
    ).toBe(true);
    expect(
      ModelCoordinationConfigSchema.safeParse({
        version: 1,
        tpmWaitMs: MODEL_COORDINATION_MAX_TPM_WAIT_MS + 1,
      }).success,
    ).toBe(false);
    expect(
      ModelCoordinationConfigSchema.safeParse({
        version: 1,
        coordinatorUrl: "ftp://invalid",
      }).success,
    ).toBe(false);
  });

  it("accepts the coordination RPC envelope", () => {
    const parsed = ModelCoordinationRequestSchema.parse({
      type: "model_coordination.manage.request",
      requestId: "req-1",
      action: { type: "status" },
    });
    expect(parsed.action.type).toBe("status");
  });

  it("accepts optional Ark per-model TPM and concurrency limits", () => {
    const parsed = ArkConnectionInputSchema.parse({
      endpoint: "ep-model",
      api_key: "ARK_API_KEY",
      agents: ["codex"],
      models: {
        one: {
          endpoint: "ep-model",
          tokensPerMinute: 120_000,
          maxConcurrency: 3,
        },
      },
    });
    expect(parsed.models?.one).toMatchObject({
      tokensPerMinute: 120_000,
      maxConcurrency: 3,
    });
    expect(
      ArkConnectionInputSchema.safeParse({
        endpoint: "ep-model",
        api_key: "ARK_API_KEY",
        agents: ["codex"],
        models: { one: { endpoint: "ep-model", tokensPerMinute: 0 } },
      }).success,
    ).toBe(false);
    expect(
      ArkConnectionInputSchema.safeParse({
        endpoint: "ep-model",
        api_key: "ARK_API_KEY",
        agents: ["codex"],
        models: { one: { endpoint: "ep-model", maxConcurrency: 1.5 } },
      }).success,
    ).toBe(false);
  });
});
