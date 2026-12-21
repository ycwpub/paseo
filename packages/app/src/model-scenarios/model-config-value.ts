import {
  orderedModelCandidates,
  resolveModelScenarioTarget,
  type ModelCandidate,
  type ModelScenario,
} from "@getpaseo/protocol/model-scenarios";

export const MODEL_CONFIG_CUSTOM_SCENARIO = "custom";
export const MODEL_CONFIG_SCENARIO_UNSET = "";
export const MODEL_CONFIG_MAX_MODELS = 20;
export const MODEL_CONFIG_DEFAULT_PRIORITY = 100;

export interface ModelConfigValue {
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
  thinkingOptionId?: string | null;
  speed?: string | null;
  planMode?: boolean | null;
  models?: readonly ModelCandidate[] | null;
}

export interface ModelConfigEntry {
  scenario: string;
  provider: string;
  model: string;
  priority: number;
  thinkingOptionId: string | null;
  speed: string | null;
  planMode: boolean | null;
}

export interface ModelConfigPatch {
  provider: string | null;
  model: string | null;
  modelScenarioId: string | null;
  thinkingOptionId: string | null;
  speed: string | null;
  planMode: boolean | null;
  models: ModelCandidate[] | null;
}

function entryFromCandidate(candidate: ModelCandidate): ModelConfigEntry {
  return {
    scenario: candidate.modelScenarioId ?? MODEL_CONFIG_CUSTOM_SCENARIO,
    provider: candidate.provider,
    model: candidate.model,
    priority: candidate.priority,
    thinkingOptionId: candidate.thinkingOptionId ?? null,
    speed: candidate.speed ?? null,
    planMode: candidate.planMode ?? null,
  };
}

export function modelConfigEntries(value: ModelConfigValue): ModelConfigEntry[] {
  if (value.models?.length) {
    return value.models.map(entryFromCandidate);
  }
  if (value.modelScenarioId) {
    return [
      {
        scenario: value.modelScenarioId,
        provider: value.provider ?? "",
        model: value.model ?? "",
        priority: MODEL_CONFIG_DEFAULT_PRIORITY,
        thinkingOptionId: value.thinkingOptionId ?? null,
        speed: value.speed ?? null,
        planMode: value.planMode ?? null,
      },
    ];
  }
  if (value.provider || value.model) {
    return [
      {
        scenario: MODEL_CONFIG_CUSTOM_SCENARIO,
        provider: value.provider ?? "",
        model: value.model ?? "",
        priority: MODEL_CONFIG_DEFAULT_PRIORITY,
        thinkingOptionId: value.thinkingOptionId ?? null,
        speed: value.speed ?? null,
        planMode: value.planMode ?? null,
      },
    ];
  }
  return [];
}

export function findModelScenario(
  scenarios: readonly ModelScenario[],
  id: string | null | undefined,
): ModelScenario | null {
  return scenarios.find((scenario) => scenario.id === id) ?? null;
}

export function modelScenarioPrimaryModel(
  scenarios: readonly ModelScenario[],
  scenarioId: string,
): { provider: string; model: string } {
  try {
    const resolved = resolveModelScenarioTarget<{
      modelScenarioId: string;
      provider?: string | null;
      model?: string | null;
    }>({ modelScenarioId: scenarioId }, scenarios);
    return { provider: resolved.provider ?? "", model: resolved.model ?? "" };
  } catch {
    return { provider: "", model: "" };
  }
}

export function resolvedModelConfigEntry(
  entry: ModelConfigEntry,
  scenarios: readonly ModelScenario[],
): ModelConfigEntry {
  if (entry.scenario === MODEL_CONFIG_CUSTOM_SCENARIO) return entry;
  const primary = modelScenarioPrimaryModel(scenarios, entry.scenario);
  if (primary.provider || primary.model) return { ...entry, ...primary };
  return entry;
}

/** Effective providers (scenario references resolve to their primary model). */
export function modelConfigEntryProviders(
  entries: readonly ModelConfigEntry[],
  scenarios: readonly ModelScenario[],
): string[] {
  return [
    ...new Set(
      entries
        .map((entry) => resolvedModelConfigEntry(entry, scenarios).provider.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Converge a legacy mixed-provider list to the primary (smallest priority
 * number) entry's provider. Scenario-reference entries are kept only when
 * their resolved provider matches the anchor; the returned list stays priority
 * ordered.
 */
export function convergeModelConfigEntries(
  entries: readonly ModelConfigEntry[],
  scenarios: readonly ModelScenario[],
): ModelConfigEntry[] {
  if (entries.length < 2) return [...entries];
  const ordered = [...entries].sort((a, b) => a.priority - b.priority);
  const anchor = modelConfigEntryProviders(ordered, scenarios)[0] ?? "";
  if (!anchor) return [...entries];
  return ordered.filter(
    (entry) => resolvedModelConfigEntry(entry, scenarios).provider.trim() === anchor,
  );
}

export function modelConfigEntryCandidate(
  entry: ModelConfigEntry,
  scenarios: readonly ModelScenario[] = [],
): ModelCandidate {
  const resolved = resolvedModelConfigEntry(entry, scenarios);
  const candidate: ModelCandidate = {
    provider: resolved.provider,
    model: resolved.model,
    priority: entry.priority,
    thinkingOptionId: entry.thinkingOptionId,
    speed: entry.speed,
    planMode: entry.planMode,
  };
  if (entry.scenario !== MODEL_CONFIG_CUSTOM_SCENARIO) {
    candidate.modelScenarioId = entry.scenario;
  }
  return candidate;
}

export function modelConfigEntryKey(entry: ModelConfigEntry): string {
  return entry.scenario === MODEL_CONFIG_CUSTOM_SCENARIO
    ? JSON.stringify(["custom", entry.provider.trim(), entry.model.trim()])
    : JSON.stringify(["scenario", entry.scenario]);
}

export function isDuplicateModelConfigEntry(
  entries: readonly ModelConfigEntry[],
  entry: ModelConfigEntry,
  ignoreIndex?: number | null,
): boolean {
  const key = modelConfigEntryKey(entry);
  return entries.some((item, index) => index !== ignoreIndex && modelConfigEntryKey(item) === key);
}

export function parseModelConfigPriority(text: string): {
  value: number | null;
  error: string | null;
} {
  const normalized = text.trim();
  if (!/^\d+$/u.test(normalized)) {
    return { value: null, error: "优先级必须是 0 到 1000000 的整数" };
  }
  const value = Number(normalized);
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000) {
    return { value: null, error: "优先级必须是 0 到 1000000 的整数" };
  }
  return { value, error: null };
}

export function validateModelConfigEntry(
  entries: readonly ModelConfigEntry[],
  entry: ModelConfigEntry,
  options: {
    index?: number | null;
    scenarios?: readonly ModelScenario[];
    allowDefaultModel?: boolean;
  } = {},
): string | null {
  if (!entry.scenario) return "请选择模型场景";
  if (entry.scenario !== MODEL_CONFIG_CUSTOM_SCENARIO) {
    const scenarios = options.scenarios ?? [];
    if (scenarios.length > 0 && !findModelScenario(scenarios, entry.scenario)) {
      return "模型场景不存在，请重新选择";
    }
  } else {
    if (!entry.provider.trim()) return "请选择模型提供方";
    if (!entry.model.trim() && !options.allowDefaultModel) return "请选择模型";
  }
  if (!Number.isInteger(entry.priority) || entry.priority < 0 || entry.priority > 1_000_000) {
    return "优先级必须是 0 到 1000000 的整数";
  }
  if (isDuplicateModelConfigEntry(entries, entry, options.index)) {
    return entry.scenario === MODEL_CONFIG_CUSTOM_SCENARIO
      ? "该模型已在列表中"
      : "该模型场景已在列表中";
  }
  // Candidates must stay inside one provider. A legacy mixed-provider list may
  // keep being edited for priority/parameters as long as the edit does not
  // introduce a new provider; the UI offers a one-click convergence instead.
  const scenarios = options.scenarios ?? [];
  const beforeProviders = modelConfigEntryProviders(entries, scenarios);
  const siblings = entries.filter((_, position) => position !== options.index);
  const afterProviders = modelConfigEntryProviders([...siblings, entry], scenarios);
  const introducesProvider = afterProviders.some((provider) => !beforeProviders.includes(provider));
  if (afterProviders.length > 1 && introducesProvider) {
    return `候选模型必须属于同一个 Provider，不能跨 Provider 降级（切换 Provider 成本过高），请选择同一 Provider 下的模型。当前包含：${afterProviders.join("、")}`;
  }
  return null;
}

export function modelConfigPatch(
  entries: readonly ModelConfigEntry[],
  scenarios: readonly ModelScenario[] = [],
): ModelConfigPatch {
  if (entries.length === 0) {
    return {
      provider: null,
      model: null,
      modelScenarioId: null,
      thinkingOptionId: null,
      speed: null,
      planMode: null,
      models: null,
    };
  }
  if (
    entries.length === 1 &&
    entries[0]?.scenario === MODEL_CONFIG_CUSTOM_SCENARIO &&
    entries[0].provider.trim() &&
    !entries[0].model.trim()
  ) {
    const entry = entries[0];
    return {
      provider: entry.provider,
      model: null,
      modelScenarioId: null,
      thinkingOptionId: entry.thinkingOptionId,
      speed: entry.speed,
      planMode: entry.planMode,
      models: null,
    };
  }
  const models = entries.map((entry) => modelConfigEntryCandidate(entry, scenarios));
  const primary = orderedModelCandidates({ models })[0] ?? null;
  return {
    provider: primary?.provider || null,
    model: primary?.model || null,
    modelScenarioId: null,
    thinkingOptionId: null,
    speed: null,
    planMode: null,
    models,
  };
}

export function modelConfigSignature(entries: readonly ModelConfigEntry[]): string {
  return JSON.stringify(entries);
}
