import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import { modelPickerPresetLabelKey } from "@/agent-profiles/internal/model-picker-preset-label";
import {
  buildModelScenarioPickerRows,
  isModelScenarioPickerRowId,
  modelScenarioIdFromPickerRowId,
  modelScenarioPickerRowId,
  resolveModelScenarioToPickerProfile,
} from "./model-scenario-picker-model";

const t = ((key: string, options?: Record<string, unknown>) =>
  options?.value === undefined ? key : `${key}:${options.value}`) as unknown as TFunction;

describe("composer model scenario picker", () => {
  it("encodes and decodes scenario row ids", () => {
    const id = modelScenarioPickerRowId("fast-mode");
    expect(id).toBe("model-scenario:fast-mode");
    expect(isModelScenarioPickerRowId(id)).toBe(true);
    expect(isModelScenarioPickerRowId("profile-a")).toBe(false);
    expect(modelScenarioIdFromPickerRowId(id)).toBe("fast-mode");
  });

  it("maps a scenario's primary candidate and parameters to a materialized profile", () => {
    const scenarios: ModelScenario[] = [
      {
        id: "codex-fast",
        name: "Codex 快速",
        provider: "",
        model: "",
        thinkingOptionId: "medium",
        speed: "priority",
        planMode: true,
        models: [
          { provider: "codex", model: "gpt-5", priority: 10 },
          { provider: "codex", model: "gpt-5-mini", priority: 50 },
        ],
      },
    ];

    expect(resolveModelScenarioToPickerProfile("codex-fast", scenarios)).toEqual({
      provider: "codex",
      modelId: "gpt-5-mini",
      modeId: "",
      thinkingOptionId: "medium",
      options: { service_tier: "priority", plan_mode: true },
      systemPrompt: "",
    });
  });

  it("expands nested scenario candidates and inherits the child parameters", () => {
    const scenarios: ModelScenario[] = [
      {
        id: "child",
        name: "子场景",
        provider: "claude",
        model: "opus",
        thinkingOptionId: "high",
      },
      {
        id: "parent",
        name: "父场景",
        provider: "",
        model: "",
        thinkingOptionId: null,
        models: [{ provider: "", model: "", modelScenarioId: "child", priority: 100 }],
      },
    ];

    expect(resolveModelScenarioToPickerProfile("parent", scenarios)).toEqual({
      provider: "claude",
      modelId: "opus",
      modeId: "",
      thinkingOptionId: "high",
      options: {},
      systemPrompt: "",
    });
  });

  it("maps non-codex speed to fast_mode and planMode to plan_mode", () => {
    const scenarios: ModelScenario[] = [
      {
        id: "claude-fast",
        name: "Claude 快速",
        provider: "claude",
        model: "opus",
        thinkingOptionId: null,
        speed: "fast",
        planMode: false,
      },
    ];

    expect(resolveModelScenarioToPickerProfile("claude-fast", scenarios)).toEqual({
      provider: "claude",
      modelId: "opus",
      modeId: "",
      thinkingOptionId: "",
      options: { fast_mode: true, plan_mode: false },
      systemPrompt: "",
    });
  });

  it("returns null for missing or invalid scenarios", () => {
    expect(resolveModelScenarioToPickerProfile("missing", [])).toBeNull();
    const broken = [
      { id: "loop", name: "循环", provider: "", model: "", thinkingOptionId: null },
    ] as ModelScenario[];
    (broken[0] as unknown as { models: unknown }).models = [
      { provider: "", model: "", modelScenarioId: "loop", priority: 100 },
    ];
    expect(resolveModelScenarioToPickerProfile("loop", broken)).toBeNull();
  });

  it("builds rows only for scenarios whose primary provider is available", () => {
    const scenarios: ModelScenario[] = [
      {
        id: "codex-fast",
        name: "Codex 快速",
        provider: "codex",
        model: "gpt-5-mini",
        thinkingOptionId: "high",
        speed: "priority",
        planMode: true,
      },
      {
        id: "claude-plan",
        name: "Claude 计划",
        provider: "claude",
        model: "opus",
        thinkingOptionId: null,
      },
    ];
    const rows = buildModelScenarioPickerRows({
      scenarios,
      availableProviders: ["codex"],
      t,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "model-scenario:codex-fast",
      provider: "codex",
      modelId: "gpt-5-mini",
      name: "Codex 快速",
      kind: "modelScenario",
    });
    expect(rows[0]?.summary).toContain("codex · gpt-5-mini");
    expect(rows[0]?.summary).toContain("high");
    expect(rows[0]?.summary).toContain("priority");
  });

  it("deduplicates scenario ids", () => {
    const scenario: ModelScenario = {
      id: "same",
      name: "场景",
      provider: "codex",
      model: "gpt-5",
      thinkingOptionId: null,
    };
    const rows = buildModelScenarioPickerRows({
      scenarios: [scenario, { ...scenario, name: "另一个" }],
      availableProviders: ["codex"],
      t,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe("场景");
  });

  it("picks the pinned section label based on row kinds", () => {
    expect(modelPickerPresetLabelKey([])).toBe("modelSelector.profiles");
    expect(modelPickerPresetLabelKey([{ kind: "profile" }])).toBe("modelSelector.profiles");
    expect(modelPickerPresetLabelKey([{ kind: "modelScenario" }])).toBe(
      "modelSelector.modelScenarios",
    );
    expect(modelPickerPresetLabelKey([{ kind: "profile" }, { kind: "modelScenario" }])).toBe(
      "modelSelector.profilesAndModelScenarios",
    );
  });
});
