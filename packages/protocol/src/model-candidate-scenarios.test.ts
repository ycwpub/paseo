import { expect, test } from "vitest";
import {
  ModelCandidatesSchema,
  ModelScenariosSchema,
  resolveModelScenarioTarget,
  modelScenarioAgentMatches,
  collectModelScenarioReferences,
  assertModelScenarioRemoval,
} from "./model-scenarios.js";

const scene = {
  id: "saved",
  name: "已有场景",
  provider: "codex",
  model: "current",
  thinkingOptionId: "high",
  speed: "priority",
  planMode: true,
};
const custom = {
  provider: "claude",
  model: "custom",
  priority: 200,
  thinkingOptionId: "medium",
  speed: "default",
  planMode: false,
};
const reference = { provider: "codex", model: "stale", priority: 10, modelScenarioId: "saved" };

test("candidate schema preserves independent scene references and custom parameters", () => {
  expect(ModelCandidatesSchema.parse([custom, reference])).toEqual([custom, reference]);
  expect(
    ModelCandidatesSchema.safeParse([{ modelScenarioId: "saved", priority: 10 }]).success,
  ).toBe(true);
  expect(ModelCandidatesSchema.safeParse([{ provider: "", model: "", priority: 10 }]).success).toBe(
    false,
  );
});
test("candidates resolve current scene models and parameters independently", () => {
  const target = { provider: "claude", model: "custom", models: [custom, reference] };
  expect(resolveModelScenarioTarget(target, [scene]).models).toEqual([
    custom,
    {
      provider: "codex",
      model: "current",
      priority: 10,
      thinkingOptionId: "high",
      speed: "priority",
      planMode: true,
    },
  ]);
  expect(
    resolveModelScenarioTarget(target, [{ ...scene, model: "renamed" }]).models?.[1]?.model,
  ).toBe("renamed");
});
test("candidate scene overrides preserve explicit normal speed and false plan mode", () => {
  expect(
    resolveModelScenarioTarget({ models: [{ ...reference, speed: "default", planMode: false }] }, [
      scene,
    ]).models?.[0],
  ).toMatchObject({ thinkingOptionId: "high", speed: "default", planMode: false });
});
test("scene candidate groups keep outer priority and inner priority order", () => {
  const grouped = {
    ...scene,
    models: [
      { provider: "codex", model: "inner-low", priority: 5 },
      { provider: "codex", model: "inner-high", priority: 900 },
    ],
  };
  expect(
    resolveModelScenarioTarget({ models: [reference, custom] }, [grouped]).models,
  ).toMatchObject([
    custom,
    { model: "inner-high", priority: 10 },
    { model: "inner-low", priority: 10 },
  ]);
});
test("different scene references can target the same model while duplicates are rejected", () => {
  expect(
    ModelCandidatesSchema.safeParse([reference, { ...reference, modelScenarioId: "other" }])
      .success,
  ).toBe(true);
  expect(ModelCandidatesSchema.safeParse([reference, reference]).success).toBe(false);
});
test("missing and cyclic candidate scenes fail explicitly", () => {
  expect(() => resolveModelScenarioTarget({ models: [reference] }, [])).toThrow("模型场景不存在");
  expect(() =>
    resolveModelScenarioTarget({ models: [reference] }, [{ ...scene, models: [reference] }]),
  ).toThrow("循环引用");
  expect(ModelScenariosSchema.safeParse([{ ...scene, models: [reference] }]).success).toBe(false);
});
test("agent reuse checks the fallback candidate's own parameters", () => {
  const target = { provider: "claude", model: "custom", models: [custom, reference] };
  const agent = {
    provider: "codex",
    config: {
      model: "current",
      thinkingOptionId: "high",
      providerOptions: { service_tier: "priority", plan_mode: true },
    },
  };
  expect(modelScenarioAgentMatches(target, [scene], agent)).toBe(true);
  expect(modelScenarioAgentMatches(target, [{ ...scene, thinkingOptionId: "low" }], agent)).toBe(
    false,
  );
});
test("candidate references count once per task and protect scenes from removal", () => {
  const sources = {
    bots: [],
    commands: [
      { id: "task", name: "任务", enabled: false, target: { models: [reference, reference] } },
    ],
    processors: [],
    modes: [],
  };
  const references = collectModelScenarioReferences(sources);
  expect(references).toMatchObject([{ scenarioId: "saved", id: "task", enabled: false }]);
  expect(references).toHaveLength(1);
  expect(() => assertModelScenarioRemoval([scene], [], references)).toThrow("任务");
  expect(() =>
    assertModelScenarioRemoval([scene], [{ ...scene, id: "parent", models: [reference] }], []),
  ).toThrow("已有场景");
  expect(
    collectModelScenarioReferences({
      ...sources,
      commands: [],
      scenarios: [{ ...scene, id: "parent", models: [reference] }],
    }),
  ).toMatchObject([{ scenarioId: "saved", id: "parent", kind: "scenario" }]);
});
