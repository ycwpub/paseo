import type { TFunction } from "i18next";
import {
  modelCandidateTarget,
  modelScenarioProviderOptions,
  orderedModelCandidates,
  resolveModelScenarioTarget,
  type ModelScenario,
} from "@getpaseo/protocol/model-scenarios";

export const MODEL_SCENARIO_PICKER_ROW_PREFIX = "model-scenario:";

export interface MaterializedModelScenarioProfile {
  provider: string;
  modelId: string;
  modeId: string;
  thinkingOptionId: string;
  options: Record<string, unknown>;
  systemPrompt: string;
}

export interface ModelScenarioPickerRow {
  id: string;
  provider: string;
  modelId: string;
  icon: string;
  color: string;
  name: string;
  summary: string;
  kind: "modelScenario";
}

export function modelScenarioPickerRowId(scenarioId: string): string {
  return `${MODEL_SCENARIO_PICKER_ROW_PREFIX}${scenarioId}`;
}

export function isModelScenarioPickerRowId(rowId: string): boolean {
  return rowId.startsWith(MODEL_SCENARIO_PICKER_ROW_PREFIX);
}

export function modelScenarioIdFromPickerRowId(rowId: string): string {
  return rowId.slice(MODEL_SCENARIO_PICKER_ROW_PREFIX.length);
}

export function resolveModelScenarioToPickerProfile(
  scenarioId: string,
  scenarios: readonly ModelScenario[],
): MaterializedModelScenarioProfile | null {
  const scenario = scenarios.find((item) => item.id === scenarioId);
  if (!scenario) return null;
  try {
    const resolved = resolveModelScenarioTarget(
      { modelScenarioId: scenario.id, provider: "", model: "" },
      scenarios,
    );
    const ordered = orderedModelCandidates(resolved);
    const primary = ordered[0];
    if (!primary?.provider || !primary.model) return null;
    const selected = modelCandidateTarget(resolved, primary);
    return {
      provider: selected.provider,
      modelId: selected.model,
      modeId: "",
      thinkingOptionId: selected.thinkingOptionId ?? "",
      options: modelScenarioProviderOptions(selected),
      systemPrompt: "",
    };
  } catch {
    return null;
  }
}

function modelScenarioSummary(input: {
  scenarios: readonly ModelScenario[];
  scenario: ModelScenario;
  selected: MaterializedModelScenarioProfile;
  t: TFunction;
}): string {
  const { scenarios, scenario, selected, t } = input;
  const resolved = resolveModelScenarioTarget(
    { modelScenarioId: scenario.id, provider: "", model: "" },
    scenarios,
  );
  const models = orderedModelCandidates(resolved)
    .map((candidate) => `${candidate.provider} · ${candidate.model}`)
    .join(" → ");
  const parts = [
    t("modelSelector.modelScenarioTag"),
    models || `${selected.provider} · ${selected.modelId}`,
  ];
  if (selected.thinkingOptionId) {
    parts.push(t("modelSelector.modelScenarioThinking", { value: selected.thinkingOptionId }));
  }
  if (typeof selected.options.service_tier === "string" && selected.options.service_tier) {
    parts.push(t("modelSelector.modelScenarioSpeed", { value: selected.options.service_tier }));
  } else if (typeof selected.options.fast_mode === "boolean") {
    parts.push(
      t("modelSelector.modelScenarioSpeed", {
        value: selected.options.fast_mode ? "fast" : "default",
      }),
    );
  }
  if (typeof selected.options.plan_mode === "boolean") {
    parts.push(
      t(
        selected.options.plan_mode
          ? "modelSelector.modelScenarioPlanOn"
          : "modelSelector.modelScenarioPlanOff",
      ),
    );
  }
  return parts.join(" · ");
}

export function buildModelScenarioPickerRows(input: {
  scenarios: readonly ModelScenario[];
  availableProviders: readonly string[];
  t: TFunction;
}): ModelScenarioPickerRow[] {
  const { scenarios, availableProviders, t } = input;
  const available = new Set(availableProviders);
  const seen = new Set<string>();
  const rows: ModelScenarioPickerRow[] = [];
  for (const scenario of scenarios) {
    if (seen.has(scenario.id)) continue;
    const selected = resolveModelScenarioToPickerProfile(scenario.id, scenarios);
    if (!selected || !available.has(selected.provider)) continue;
    seen.add(scenario.id);
    rows.push({
      id: modelScenarioPickerRowId(scenario.id),
      provider: selected.provider,
      modelId: selected.modelId,
      icon: "",
      color: "",
      name: scenario.name,
      summary: modelScenarioSummary({ scenarios, scenario, selected, t }),
      kind: "modelScenario",
    });
  }
  return rows;
}
