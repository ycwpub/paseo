import { describe, expect, test } from "vitest";
import {
  DEFAULT_MODEL_REVIEW_MAX_ROUNDS,
  ModelReviewConfigSchema,
  resolveModelReviewTarget,
} from "./model-review.js";
import { ModelScenariosSchema, resolveModelScenarioTarget } from "./model-scenarios.js";
import { ScheduleNewAgentTargetConfigSchema } from "./schedule/types.js";

describe("model review config", () => {
  test("accepts reviewer provider/model, scenario reference and explicit disable", () => {
    expect(
      ModelReviewConfigSchema.parse({
        enabled: true,
        provider: "openai",
        model: "gpt-5",
        maxRounds: 3,
      }),
    ).toMatchObject({ provider: "openai", model: "gpt-5", maxRounds: 3 });
    expect(ModelReviewConfigSchema.parse({ modelScenarioId: "reviewer" })).toMatchObject({
      modelScenarioId: "reviewer",
    });
    expect(ModelReviewConfigSchema.parse({ enabled: false })).toMatchObject({ enabled: false });
    expect(ModelReviewConfigSchema.parse({ enabled: true, mode: 0 })).toMatchObject({
      enabled: true,
      mode: 0,
    });
    expect(ModelReviewConfigSchema.safeParse({ enabled: true, mode: 1 }).success).toBe(false);
    expect(ModelReviewConfigSchema.safeParse({ enabled: true, mode: 2 }).success).toBe(false);
    expect(
      ModelReviewConfigSchema.safeParse({
        enabled: true,
        mode: 1,
        provider: "openai",
        model: "gpt",
      }).success,
    ).toBe(true);
    expect(ModelReviewConfigSchema.safeParse({ enabled: true, mode: 3 }).success).toBe(false);
    expect(ModelReviewConfigSchema.safeParse({ enabled: true }).success).toBe(false);
    expect(ModelReviewConfigSchema.safeParse({ enabled: true, provider: "openai" }).success).toBe(
      false,
    );
    expect(
      ModelReviewConfigSchema.safeParse({
        enabled: true,
        provider: "openai",
        model: "gpt",
        maxRounds: 0,
      }).success,
    ).toBe(false);
    expect(
      ModelReviewConfigSchema.safeParse({
        enabled: true,
        provider: "openai",
        model: "gpt",
        maxRounds: 11,
      }).success,
    ).toBe(false);
  });

  test("resolves direct, scenario and inherited reviewer targets", () => {
    const scenarios = ModelScenariosSchema.parse([
      {
        id: "reviewer",
        name: "审核",
        provider: "openai",
        model: "gpt-5",
        thinkingOptionId: "high",
      },
      {
        id: "worker",
        name: "执行",
        provider: "deepseek",
        model: "deepseek-v4",
        thinkingOptionId: null,
        review: { modelScenarioId: "reviewer", maxRounds: 3, prompt: "只检查事实" },
      },
    ]);
    const resolved = resolveModelReviewTarget({ provider: "openai", model: "gpt-5" }, scenarios);
    expect(resolved).toEqual({
      mode: 2,
      provider: "openai",
      model: "gpt-5",
      thinkingOptionId: null,
      speed: null,
      planMode: null,
      maxRounds: DEFAULT_MODEL_REVIEW_MAX_ROUNDS,
    });
    expect(
      resolveModelReviewTarget({ modelScenarioId: "reviewer", maxRounds: 4 }, scenarios),
    ).toEqual({
      mode: 2,
      provider: "openai",
      model: "gpt-5",
      thinkingOptionId: "high",
      speed: null,
      planMode: null,
      maxRounds: 4,
    });
    expect(
      resolveModelReviewTarget({ enabled: true, mode: 0, maxRounds: 1 }, scenarios, {
        provider: "deepseek",
        model: "deepseek-v4",
        thinkingOptionId: "medium",
        speed: "fast",
        planMode: true,
      }),
    ).toEqual({
      mode: 0,
      provider: "deepseek",
      model: "deepseek-v4",
      thinkingOptionId: "medium",
      speed: "fast",
      planMode: true,
      maxRounds: 1,
    });
    expect(resolveModelReviewTarget({ enabled: true, mode: 0 }, scenarios)).toBeNull();
    expect(
      resolveModelReviewTarget({ enabled: true, mode: 1, modelScenarioId: "reviewer" }, scenarios, {
        provider: "openai",
        model: "gpt-5",
      }),
    ).toMatchObject({ mode: 1, provider: "openai", model: "gpt-5" });
    expect(resolveModelReviewTarget({ enabled: false }, scenarios)).toBeNull();
    expect(resolveModelReviewTarget({ modelScenarioId: "missing" }, scenarios)).toBeNull();

    const worker = scenarios.find((item) => item.id === "worker")!;
    const inherited = resolveModelScenarioTarget(
      { modelScenarioId: "worker", cwd: "/tmp" },
      scenarios,
    );
    expect(inherited.review).toMatchObject({ modelScenarioId: "reviewer", maxRounds: 3 });
    expect(resolveModelReviewTarget(inherited.review, scenarios)).toMatchObject({
      provider: "openai",
      model: "gpt-5",
      thinkingOptionId: "high",
      maxRounds: 3,
      prompt: "只检查事实",
    });
    const overridden = resolveModelScenarioTarget(
      { modelScenarioId: "worker", review: { enabled: false }, cwd: "/tmp" },
      scenarios,
    );
    expect(resolveModelReviewTarget(overridden.review, scenarios)).toBeNull();
    expect(worker.review?.modelScenarioId).toBe("reviewer");
  });

  test("schedule new-agent target accepts reviewer configuration", () => {
    const parsed = ScheduleNewAgentTargetConfigSchema.parse({
      provider: "deepseek",
      cwd: "/tmp",
      model: "deepseek-v4",
      review: { provider: "openai", model: "gpt-5", maxRounds: 2 },
    });
    expect(parsed.review).toMatchObject({ provider: "openai", model: "gpt-5", maxRounds: 2 });
  });
});
