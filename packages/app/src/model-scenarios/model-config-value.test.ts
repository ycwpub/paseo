import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import { describe, expect, it } from "vitest";
import {
  MODEL_CONFIG_CUSTOM_SCENARIO,
  MODEL_CONFIG_DEFAULT_PRIORITY,
  convergeModelConfigEntries,
  isDuplicateModelConfigEntry,
  modelConfigEntries,
  modelConfigEntryCandidate,
  modelConfigEntryKey,
  modelConfigPatch,
  modelConfigSignature,
  modelScenarioPrimaryModel,
  parseModelConfigPriority,
  resolvedModelConfigEntry,
  validateModelConfigEntry,
  type ModelConfigEntry,
} from "./model-config-value";

const scenarios = [
  {
    id: "daily",
    name: "每日任务",
    provider: "claude",
    model: "sonnet",
    models: [
      { provider: "claude", model: "sonnet", priority: 150 },
      { provider: "codex", model: "gpt", priority: 50 },
    ],
  },
  {
    id: "review",
    name: "代码审查",
    provider: "codex",
    model: "gpt-review",
  },
] as unknown as ModelScenario[];

function custom(overrides: Partial<ModelConfigEntry> = {}): ModelConfigEntry {
  return {
    scenario: MODEL_CONFIG_CUSTOM_SCENARIO,
    provider: "claude",
    model: "m1",
    priority: MODEL_CONFIG_DEFAULT_PRIORITY,
    thinkingOptionId: null,
    speed: null,
    planMode: null,
    ...overrides,
  };
}

describe("modelConfigEntries", () => {
  it("returns an empty list for unset or empty values", () => {
    expect(modelConfigEntries({})).toEqual([]);
    expect(modelConfigEntries({ models: [] })).toEqual([]);
  });

  it("keeps legacy single-model fields editable", () => {
    expect(
      modelConfigEntries({
        provider: "claude",
        model: "m1",
        thinkingOptionId: "low",
        speed: "fast",
        planMode: true,
      }),
    ).toEqual([
      {
        scenario: MODEL_CONFIG_CUSTOM_SCENARIO,
        provider: "claude",
        model: "m1",
        priority: MODEL_CONFIG_DEFAULT_PRIORITY,
        thinkingOptionId: "low",
        speed: "fast",
        planMode: true,
      },
    ]);
    expect(modelConfigEntries({ provider: "claude", model: null })).toEqual([
      expect.objectContaining({
        scenario: MODEL_CONFIG_CUSTOM_SCENARIO,
        provider: "claude",
        model: "",
      }),
    ]);
  });

  it("keeps a legacy scenario selection and prefers the models array when both exist", () => {
    expect(
      modelConfigEntries({
        provider: "claude",
        model: "stale",
        modelScenarioId: "daily",
        speed: "priority",
        planMode: false,
      }),
    ).toEqual([
      {
        scenario: "daily",
        provider: "claude",
        model: "stale",
        priority: MODEL_CONFIG_DEFAULT_PRIORITY,
        thinkingOptionId: null,
        speed: "priority",
        planMode: false,
      },
    ]);
    expect(
      modelConfigEntries({
        modelScenarioId: "daily",
        models: [{ provider: "codex", model: "gpt", priority: 200 }],
      }),
    ).toEqual([
      {
        scenario: MODEL_CONFIG_CUSTOM_SCENARIO,
        provider: "codex",
        model: "gpt",
        priority: 200,
        thinkingOptionId: null,
        speed: null,
        planMode: null,
      },
    ]);
  });
});

describe("scenario resolution and patches", () => {
  it("resolves a scenario to its live primary model", () => {
    expect(modelScenarioPrimaryModel(scenarios, "daily")).toEqual({
      provider: "claude",
      model: "sonnet",
    });
    expect(modelScenarioPrimaryModel(scenarios, "review")).toEqual({
      provider: "codex",
      model: "gpt-review",
    });
    expect(modelScenarioPrimaryModel(scenarios, "missing")).toEqual({
      provider: "",
      model: "",
    });
  });

  it("uses the live scenario primary model instead of a stale stored snapshot", () => {
    const entry: ModelConfigEntry = {
      scenario: "daily",
      provider: "stale",
      model: "stale-model",
      priority: 100,
      thinkingOptionId: "high",
      speed: null,
      planMode: null,
    };
    expect(resolvedModelConfigEntry(entry, scenarios)).toMatchObject({
      provider: "claude",
      model: "sonnet",
      thinkingOptionId: "high",
    });
    expect(modelConfigEntryCandidate(entry, scenarios)).toEqual({
      modelScenarioId: "daily",
      provider: "claude",
      model: "sonnet",
      priority: 100,
      thinkingOptionId: "high",
      speed: null,
      planMode: null,
    });
  });

  it("clears every model field when the array is empty", () => {
    expect(modelConfigPatch([], scenarios)).toEqual({
      provider: null,
      model: null,
      modelScenarioId: null,
      thinkingOptionId: null,
      speed: null,
      planMode: null,
      models: null,
    });
  });

  it("keeps a provider-only single model in legacy fields", () => {
    expect(
      modelConfigPatch(
        [custom({ model: "", thinkingOptionId: "medium", speed: "priority", planMode: false })],
        scenarios,
      ),
    ).toEqual({
      provider: "claude",
      model: null,
      modelScenarioId: null,
      thinkingOptionId: "medium",
      speed: "priority",
      planMode: false,
      models: null,
    });
  });

  it("writes a models array with the highest-priority candidate as the top-level primary", () => {
    const patch = modelConfigPatch(
      [
        {
          scenario: "daily",
          provider: "stale",
          model: "stale",
          priority: 100,
          thinkingOptionId: null,
          speed: "priority",
          planMode: true,
        },
        custom({ provider: "codex", model: "gpt-custom", priority: 200 }),
      ],
      scenarios,
    );
    expect(patch).toEqual({
      provider: "codex",
      model: "gpt-custom",
      modelScenarioId: null,
      thinkingOptionId: null,
      speed: null,
      planMode: null,
      models: [
        {
          modelScenarioId: "daily",
          provider: "claude",
          model: "sonnet",
          priority: 100,
          thinkingOptionId: null,
          speed: "priority",
          planMode: true,
        },
        {
          provider: "codex",
          model: "gpt-custom",
          priority: 200,
          thinkingOptionId: null,
          speed: null,
          planMode: null,
        },
      ],
    });
  });

  it("breaks equal priorities by array order", () => {
    const patch = modelConfigPatch(
      [custom({ provider: "claude", model: "m1" }), custom({ provider: "codex", model: "m2" })],
      scenarios,
    );
    expect(patch.provider).toBe("claude");
    expect(patch.model).toBe("m1");
    expect(patch.models).toHaveLength(2);
  });

  it("changes the signature with entry values and order", () => {
    const first = modelConfigSignature([custom({ provider: "claude", model: "m1" })]);
    const second = modelConfigSignature([custom({ provider: "claude", model: "m2" })]);
    const reversed = modelConfigSignature([
      custom({ provider: "codex", model: "m2" }),
      custom({ provider: "claude", model: "m1" }),
    ]);
    expect(first).not.toBe(second);
    expect(second).not.toBe(reversed);
  });
});

describe("validation and entry keys", () => {
  it("builds stable keys and detects duplicates", () => {
    expect(modelConfigEntryKey(custom())).toBe(modelConfigEntryKey(custom()));
    expect(modelConfigEntryKey({ ...custom(), scenario: "daily" })).not.toBe(
      modelConfigEntryKey(custom()),
    );
    const entries = [custom()];
    expect(isDuplicateModelConfigEntry(entries, custom())).toBe(true);
    expect(isDuplicateModelConfigEntry(entries, custom(), 0)).toBe(false);
    expect(
      validateModelConfigEntry(entries, custom({ provider: "claude", model: "m2" })),
    ).toBeNull();
    expect(validateModelConfigEntry(entries, custom({ provider: "codex", model: "m1" }))).toMatch(
      /同一个 Provider/,
    );
    expect(isDuplicateModelConfigEntry(entries, custom({ model: "m2" }))).toBe(false);
  });

  it("enforces one provider for new candidates while tolerating legacy mixed lists", () => {
    // A consistent claude list rejects a new codex candidate.
    const claudeOnly = [custom({ provider: "claude", model: "m1" })];
    expect(
      validateModelConfigEntry(claudeOnly, custom({ provider: "codex", model: "m1" })),
    ).toMatch(/同一个 Provider/);
    expect(
      validateModelConfigEntry(claudeOnly, custom({ provider: "claude", model: "m2" })),
    ).toBeNull();

    // A pre-existing mixed list may edit priority/parameters without adding a
    // new provider; introducing a third provider is still rejected.
    const legacyMixed = [
      custom({ provider: "claude", model: "m1", priority: 200 }),
      custom({ provider: "codex", model: "gpt", priority: 100 }),
    ];
    expect(
      validateModelConfigEntry(
        legacyMixed,
        custom({ provider: "codex", model: "gpt", priority: 150 }),
        { index: 1 },
      ),
    ).toBeNull();
    expect(validateModelConfigEntry(legacyMixed, custom({ provider: "ark", model: "x" }))).toMatch(
      /同一个 Provider/,
    );
  });

  it("converges a mixed list to the highest-priority provider", () => {
    const mixed = [
      custom({ provider: "codex", model: "gpt", priority: 100 }),
      custom({ provider: "claude", model: "m1", priority: 300 }),
      custom({ provider: "claude", model: "m2", priority: 200 }),
    ];
    const converged = convergeModelConfigEntries(mixed, []);
    expect(converged.map((entry) => entry.model)).toEqual(["m1", "m2"]);
    expect(converged.every((entry) => entry.provider === "claude")).toBe(true);
    expect(modelConfigPatch(converged, []).models?.map((candidate) => candidate.model)).toEqual([
      "m1",
      "m2",
    ]);
  });

  it("reports missing and invalid fields", () => {
    expect(validateModelConfigEntry([], custom({ scenario: "" }))).toBe("请选择模型场景");
    expect(validateModelConfigEntry([], custom({ provider: "" }))).toBe("请选择模型提供方");
    expect(validateModelConfigEntry([], custom({ model: "" }))).toBe("请选择模型");
    expect(
      validateModelConfigEntry([], custom({ model: "" }), { allowDefaultModel: true }),
    ).toBeNull();
    expect(validateModelConfigEntry([], custom({ scenario: "missing" }), { scenarios })).toBe(
      "模型场景不存在，请重新选择",
    );
    expect(
      validateModelConfigEntry([], { ...custom(), scenario: "daily" }, { scenarios }),
    ).toBeNull();
    expect(validateModelConfigEntry([custom()], custom(), { index: 0 })).toBeNull();
    expect(validateModelConfigEntry([custom()], custom())).toBe("该模型已在列表中");
    expect(
      validateModelConfigEntry(
        [{ ...custom(), scenario: "daily" }],
        { ...custom(), scenario: "daily" },
        { scenarios },
      ),
    ).toBe("该模型场景已在列表中");
    expect(validateModelConfigEntry([], custom({ priority: 1_000_001 }))).toBe(
      "优先级必须是 0 到 1000000 的整数",
    );
  });

  it("parses priority integers within the protocol range", () => {
    expect(parseModelConfigPriority("0")).toEqual({ value: 0, error: null });
    expect(parseModelConfigPriority(" 1000000 ")).toEqual({ value: 1_000_000, error: null });
    for (const invalid of ["", "-1", "1.5", "abc", "1000001"]) {
      expect(parseModelConfigPriority(invalid)).toEqual({
        value: null,
        error: "优先级必须是 0 到 1000000 的整数",
      });
    }
  });
});
