import { describe, expect, test } from "vitest";
import {
  ModelScenariosSchema,
  resolveModelScenarioTarget,
  collectModelScenarioReferences,
  assertModelScenarioRemoval,
  modelScenarioAgentMatches,
} from "./model-scenarios.js";

const scenario = {
  id: "reasoning",
  name: "推理",
  provider: "claude",
  model: "m1",
  thinkingOptionId: "medium",
};
const target = {
  kind: "workspace" as const,
  provider: "stale",
  model: "old",
  cwd: "/tmp",
  workspaceId: null,
  modelScenarioId: "reasoning",
  thinkingOptionId: null,
};

describe("model scenarios", () => {
  test("accepts array-only scenes and resolves the highest priority pair", () => {
    const models = [
      { provider: "codex", model: "top", priority: 200 },
      { provider: "claude", model: "backup", priority: 10 },
    ];
    const scene = ModelScenariosSchema.parse([
      { id: "array", name: "array", models, thinkingOptionId: null },
    ])[0]!;
    expect(scene.models).toEqual(models);
    expect(
      resolveModelScenarioTarget({ ...target, modelScenarioId: "array" }, [scene]),
    ).toMatchObject({ provider: "codex", model: "top" });
    expect(
      resolveModelScenarioTarget({ ...target, modelScenarioId: null, models }, []),
    ).toMatchObject({ provider: "codex", model: "top" });
    expect(
      modelScenarioAgentMatches({ ...target, modelScenarioId: null, models }, [], {
        provider: "claude",
        config: { model: "backup" },
      }),
    ).toBe(true);
  });
  test("inherits ordered provider/model candidates instead of stale task model fields", () => {
    const models = [
      { provider: "claude", model: "fallback", priority: 10 },
      { provider: "codex", model: "primary", priority: 100 },
    ];
    const resolved = resolveModelScenarioTarget(target, [{ ...scenario, models }]);
    expect(resolved).toMatchObject({ provider: "codex", model: "primary", models });
  });
  test("rejects duplicate provider/model pairs and invalid priorities", () => {
    const candidate = { provider: "codex", model: "primary", priority: 100 };
    expect(
      ModelScenariosSchema.safeParse([{ ...scenario, models: [candidate, candidate] }]).success,
    ).toBe(false);
    expect(
      ModelScenariosSchema.safeParse([{ ...scenario, models: [{ ...candidate, priority: 1.5 }] }])
        .success,
    ).toBe(false);
    expect(ModelScenariosSchema.safeParse([{ ...scenario, models: [] }]).success).toBe(false);
  });
  test("inherits speed and planning while preserving explicit normal and false overrides", () => {
    const scene = { ...scenario, provider: "codex", speed: "fast", planMode: true };
    expect(ModelScenariosSchema.parse([scene])[0]).toMatchObject({ speed: "fast", planMode: true });
    expect(
      resolveModelScenarioTarget({ ...target, speed: null, planMode: null }, [scene]),
    ).toMatchObject({ speed: "fast", planMode: true });
    expect(
      resolveModelScenarioTarget({ ...target, speed: "default", planMode: false }, [scene]),
    ).toMatchObject({ speed: "default", planMode: false });
  });
  test("rejects reuse after speed or plan mode changes including returning to defaults", () => {
    const scene = { ...scenario, speed: "fast", planMode: true };
    const agent = {
      provider: "claude",
      config: {
        model: "m1",
        thinkingOptionId: "medium",
        providerOptions: { fast_mode: true, plan_mode: true },
      },
    };
    expect(modelScenarioAgentMatches(target, [scene], agent)).toBe(true);
    expect(modelScenarioAgentMatches(target, [{ ...scene, speed: "default" }], agent)).toBe(false);
    expect(modelScenarioAgentMatches(target, [{ ...scene, planMode: false }], agent)).toBe(false);
    expect(modelScenarioAgentMatches(target, [scenario], agent)).toBe(false);
    expect(
      modelScenarioAgentMatches(
        { ...target, modelScenarioId: null, provider: "claude", speed: "default", planMode: false },
        [],
        agent,
      ),
    ).toBe(false);
    expect(
      modelScenarioAgentMatches(target, [scene], {
        ...agent,
        effectiveOptions: { fast_mode: false, plan_mode: true },
      }),
    ).toBe(false);
  });
  test("does not reuse a session after scenario model, provider or intelligence drift", () => {
    const agent = { provider: "claude", config: { model: "m1", thinkingOptionId: "medium" } };
    expect(modelScenarioAgentMatches(target, [scenario], agent)).toBe(true);
    expect(modelScenarioAgentMatches(target, [{ ...scenario, model: "m2" }], agent)).toBe(false);
    expect(modelScenarioAgentMatches(target, [{ ...scenario, provider: "codex" }], agent)).toBe(
      false,
    );
    expect(
      modelScenarioAgentMatches(target, [{ ...scenario, thinkingOptionId: "high" }], agent),
    ).toBe(false);
    expect(
      modelScenarioAgentMatches(target, [{ ...scenario, thinkingOptionId: null }], agent),
    ).toBe(false);
    expect(
      modelScenarioAgentMatches(target, [scenario], {
        ...agent,
        runtimeInfo: { model: "changed" },
      }),
    ).toBe(false);
    expect(modelScenarioAgentMatches({ ...target, modelScenarioId: null }, [], agent)).toBe(true);
  });
  test("resolves each run against the current model and inherits intelligence", () => {
    expect(resolveModelScenarioTarget(target, [scenario])).toMatchObject({
      provider: "claude",
      model: "m1",
      thinkingOptionId: "medium",
    });
    expect(resolveModelScenarioTarget(target, [{ ...scenario, model: "m2" }])).toMatchObject({
      model: "m2",
    });
  });
  test("allows only task intelligence to override the scenario", () => {
    expect(
      resolveModelScenarioTarget({ ...target, thinkingOptionId: "high" }, [scenario]),
    ).toMatchObject({ provider: "claude", model: "m1", thinkingOptionId: "high" });
  });
  test("fails explicitly for missing scenarios and keeps legacy targets", () => {
    expect(() => resolveModelScenarioTarget(target, [])).toThrow("模型场景不存在");
    const legacy = { ...target, modelScenarioId: null };
    expect(resolveModelScenarioTarget(legacy, [])).toBe(legacy);
  });
  test("rejects duplicate stable identifiers", () => {
    expect(ModelScenariosSchema.safeParse([scenario, scenario]).success).toBe(false);
  });
  test("counts current disabled tasks and bot inheritance without historical snapshots", () => {
    const references = collectModelScenarioReferences({
      bots: [{ id: "bot", name: "机器人", enabled: true, target }],
      commands: [
        {
          id: "command",
          name: "指令",
          enabled: false,
          botId: "bot",
          targetMode: "inherit",
          target: { modelScenarioId: "unrelated" },
        },
      ],
      processors: [{ id: "group", name: "群处理", enabled: true, target }],
      modes: [{ id: "mode", name: "替身", enabled: false, target }],
    });
    expect(references.map((r) => [r.kind, r.scenarioId, r.enabled])).toEqual([
      ["bot", "reasoning", true],
      ["command", "reasoning", false],
      ["processor", "reasoning", true],
      ["mode", "reasoning", false],
    ]);
    expect(() => assertModelScenarioRemoval([scenario], [], references)).toThrow("机器人");
    expect(() =>
      assertModelScenarioRemoval([scenario], [{ ...scenario, model: "m2" }], references),
    ).not.toThrow();
  });
});
