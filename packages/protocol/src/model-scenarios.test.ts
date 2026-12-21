import { describe, expect, test } from "vitest";
import {
  ModelScenariosSchema,
  resolveModelScenarioTarget,
  collectModelScenarioReferences,
  assertModelScenarioRemoval,
  assertModelScenariosSingleProvider,
  findModelScenarioProviderConflicts,
  findCandidateListProviderConflict,
  assertCandidateListSingleProvider,
  convergeCandidatesToPrimaryProvider,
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
  test("keeps same-provider candidates ordered and resolves the smallest priority number", () => {
    const models = [
      { provider: "codex", model: "backup", priority: 200 },
      { provider: "codex", model: "top", priority: 10 },
    ];
    const scene = ModelScenariosSchema.parse([
      { id: "array", name: "array", models, thinkingOptionId: null },
    ])[0]!;
    expect(scene.models).toEqual(models);
    expect(
      resolveModelScenarioTarget({ ...target, modelScenarioId: "array" }, [scene]),
    ).toMatchObject({
      provider: "codex",
      model: "top",
      models: [
        { provider: "codex", model: "top", priority: 10 },
        { provider: "codex", model: "backup", priority: 200 },
      ],
    });
    expect(
      resolveModelScenarioTarget({ ...target, modelScenarioId: null, models }, []),
    ).toMatchObject({ provider: "codex", model: "top" });
    expect(
      modelScenarioAgentMatches({ ...target, modelScenarioId: null, models }, [], {
        provider: "codex",
        config: { model: "backup" },
      }),
    ).toBe(true);
  });
  test("converges legacy cross-provider candidates to the smallest priority provider", () => {
    const models = [
      { provider: "codex", model: "top", priority: 10 },
      { provider: "claude", model: "backup", priority: 200 },
    ];
    // The read schema stays lenient so legacy persisted configs still load.
    const scene = ModelScenariosSchema.parse([
      { id: "array", name: "array", models, thinkingOptionId: null },
    ])[0]!;
    expect(scene.models).toEqual(models);
    const resolved = resolveModelScenarioTarget({ ...target, modelScenarioId: "array" }, [scene]);
    expect(resolved).toMatchObject({ provider: "codex", model: "top" });
    expect(resolved.models).toEqual([{ provider: "codex", model: "top", priority: 10 }]);
    expect(
      convergeCandidatesToPrimaryProvider(models).map((candidate) => candidate.provider),
    ).toEqual(["codex"]);
    // The abandoned provider's model no longer matches the converged scenario.
    expect(
      modelScenarioAgentMatches({ ...target, modelScenarioId: null, models }, [], {
        provider: "claude",
        config: { model: "backup" },
      }),
    ).toBe(false);
    expect(
      modelScenarioAgentMatches({ ...target, modelScenarioId: null, models }, [], {
        provider: "codex",
        config: { model: "top" },
      }),
    ).toBe(true);
  });
  test("inherits ordered same-provider candidates instead of stale task model fields", () => {
    const models = [
      { provider: "codex", model: "fallback", priority: 200 },
      { provider: "codex", model: "primary", priority: 100 },
    ];
    const resolved = resolveModelScenarioTarget(target, [{ ...scenario, models }]);
    expect(resolved).toMatchObject({
      provider: "codex",
      model: "primary",
      models: [
        { provider: "codex", model: "primary", priority: 100 },
        { provider: "codex", model: "fallback", priority: 200 },
      ],
    });
  });
  test("strict write gate rejects cross-provider scenarios but allows legacy ids", () => {
    const mixed = ModelScenariosSchema.parse([
      {
        id: "legacy",
        name: "旧场景",
        provider: "codex",
        model: "top",
        thinkingOptionId: null,
        models: [
          { provider: "codex", model: "top", priority: 200 },
          { provider: "claude", model: "backup", priority: 10 },
        ],
      },
      {
        id: "new",
        name: "新场景",
        provider: "codex",
        model: "a",
        thinkingOptionId: null,
        models: [
          { provider: "codex", model: "a", priority: 100 },
          { provider: "claude", model: "b", priority: 90 },
        ],
      },
    ]);
    expect(findModelScenarioProviderConflicts(mixed).map((c) => c.id)).toEqual(["legacy", "new"]);
    expect(() => assertModelScenariosSingleProvider(mixed)).toThrow("必须属于同一个 Provider");
    // Existing legacy conflict ids are tolerated for unrelated edits.
    expect(() =>
      assertModelScenariosSingleProvider(mixed, { allowIds: new Set(["legacy"]) }),
    ).toThrow("「新场景」");
    expect(() =>
      assertModelScenariosSingleProvider(mixed, {
        allowIds: new Set(["legacy", "new"]),
      }),
    ).not.toThrow();
    // Same-provider lists pass.
    expect(() =>
      assertModelScenariosSingleProvider(
        ModelScenariosSchema.parse([
          {
            id: "ok",
            name: "同 Provider",
            provider: "codex",
            model: "a",
            thinkingOptionId: null,
            models: [
              { provider: "codex", model: "a", priority: 100 },
              { provider: "codex", model: "b", priority: 90 },
            ],
          },
        ]),
      ),
    ).not.toThrow();
  });
  test("detects cross-provider candidates reached through nested scenario references", () => {
    const [base, child] = ModelScenariosSchema.parse([
      {
        id: "base",
        name: "基础",
        provider: "codex",
        model: "a",
        thinkingOptionId: null,
        models: [
          { provider: "codex", model: "a", priority: 100 },
          { provider: "claude", model: "b", priority: 200 },
        ],
      },
      {
        id: "child",
        name: "子场景",
        provider: "codex",
        model: "a",
        thinkingOptionId: null,
        models: [{ modelScenarioId: "base", priority: 50 }],
      },
    ]);
    expect(findModelScenarioProviderConflicts([base!, child!]).map((c) => c.id)).toEqual([
      "base",
      "child",
    ]);
    const resolved = resolveModelScenarioTarget({ modelScenarioId: "child" }, [base!, child!]);
    expect(resolved.models?.every((candidate) => candidate.provider === "codex")).toBe(true);
  });
  test("validates task-level inline candidate lists against one provider", () => {
    expect(findCandidateListProviderConflict([{ provider: "codex", model: "a" }])).toBeNull();
    expect(
      findCandidateListProviderConflict([
        { provider: "codex", model: "a" },
        { provider: "codex", model: "b" },
      ]),
    ).toBeNull();
    const conflict = findCandidateListProviderConflict([
      { provider: "codex", model: "a", priority: 200 },
      { provider: "claude", model: "b", priority: 100 },
    ]);
    expect(conflict?.providers).toEqual(["codex", "claude"]);
    expect(() =>
      assertCandidateListSingleProvider([
        { provider: "codex", model: "a" },
        { provider: "claude", model: "b" },
      ]),
    ).toThrow("同一 Provider");
    // Scenario references are expanded before comparing providers.
    const [sameProviderScenario] = ModelScenariosSchema.parse([
      {
        id: "s",
        name: "场景",
        provider: "claude",
        model: "b",
        thinkingOptionId: null,
        models: [{ provider: "claude", model: "b", priority: 100 }],
      },
    ]);
    expect(
      findCandidateListProviderConflict([{ modelScenarioId: "s" }], [sameProviderScenario!]),
    ).toBeNull();
    const mixedScenario = ModelScenariosSchema.parse([
      {
        id: "m",
        name: "混合场景",
        provider: "codex",
        model: "a",
        thinkingOptionId: null,
        models: [
          { provider: "codex", model: "a", priority: 200 },
          { provider: "claude", model: "b", priority: 100 },
        ],
      },
    ])[0]!;
    expect(
      findCandidateListProviderConflict([{ modelScenarioId: "m" }], [mixedScenario]),
    ).not.toBeNull();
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
