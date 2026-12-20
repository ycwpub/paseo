import type { ProviderProfileModel } from "@getpaseo/protocol/provider-config";
import type {
  ModelSourceConfig,
  ModelSourceFormat,
  ModelSourceMapping,
} from "@getpaseo/protocol/model-sources";

export interface SourceModel extends ProviderProfileModel {
  hidden?: boolean;
  priority?: number;
  contextWindowMaxTokens?: number;
  defaultThinkingOptionId?: string;
}

const EFFORT_LABELS: Record<string, string> = {
  off: "Off",
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const EFFORT_ORDER = ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function applyLabelPrefix(label: string, prefix: string | undefined): string {
  if (!prefix?.trim()) return label;
  return label.startsWith(prefix.trim()) ? label : `${prefix}${label}`;
}

function normalizeEfforts(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => {
      const raw = isRecord(entry) ? entry.effort : entry;
      const id = asNonEmptyString(raw)?.toLowerCase();
      return id ? [id] : [];
    });
  }
  const text = asNonEmptyString(value);
  if (!text) return [];
  return text
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function buildThinkingOptions(
  efforts: string[],
  preferredDefault?: string,
): Pick<SourceModel, "thinkingOptions" | "defaultThinkingOptionId"> {
  const unique = [...new Set(efforts)];
  if (unique.length === 0) return {};
  let defaultId = unique[unique.length - 1]!;
  if (preferredDefault && unique.includes(preferredDefault)) defaultId = preferredDefault;
  else if (unique.includes("xhigh")) defaultId = "xhigh";
  else if (unique.includes("max")) defaultId = "max";
  const thinkingOptions = unique.map((id) => {
    const label = EFFORT_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
    if (id === defaultId) return { id, label, isDefault: true };
    return { id, label };
  });
  return {
    thinkingOptions,
    defaultThinkingOptionId: defaultId,
  };
}

function sortEfforts(efforts: string[]): string[] {
  return [...efforts].sort((left, right) => {
    const leftIndex = EFFORT_ORDER.indexOf(left);
    const rightIndex = EFFORT_ORDER.indexOf(right);
    if (leftIndex === -1 && rightIndex === -1) return left.localeCompare(right);
    if (leftIndex === -1) return 1;
    if (rightIndex === -1) return -1;
    return leftIndex - rightIndex;
  });
}

function parseContextWindow(value: unknown): number | undefined {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0
    ? Math.trunc(parsed)
    : undefined;
}

function parsePriority(value: unknown): number | undefined {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined;
}

function sortModelsByPriority(models: SourceModel[]): SourceModel[] {
  if (!models.some((model) => model.priority !== undefined)) return models;
  return models
    .map((model, index) => ({ model, index }))
    .sort((left, right) => {
      const leftPriority = left.model.priority;
      const rightPriority = right.model.priority;
      if (leftPriority === rightPriority) return left.index - right.index;
      if (leftPriority === undefined) return 1;
      if (rightPriority === undefined) return -1;
      return rightPriority - leftPriority;
    })
    .map((entry) => entry.model);
}

function parseFerryModels(payload: unknown, labelPrefix: string | undefined): SourceModel[] {
  if (!Array.isArray(payload)) {
    throw new Error("Ferry model payload must be an array");
  }
  const models: SourceModel[] = [];
  for (const entry of payload) {
    if (!isRecord(entry)) continue;
    const id = asNonEmptyString(entry.codex);
    if (!id) continue;
    const rawLabel = asNonEmptyString(entry.name) ?? id;
    const contextWindowMaxTokens = parseContextWindow(entry.context);
    const efforts = sortEfforts(normalizeEfforts(entry.efforts));
    models.push({
      id,
      label: applyLabelPrefix(rawLabel, labelPrefix),
      ...(contextWindowMaxTokens !== undefined ? { contextWindowMaxTokens } : {}),
      ...buildThinkingOptions(efforts),
      ...(entry.hidden === true ? { hidden: true } : {}),
    });
  }
  return models;
}

function parseOpenAiModels(payload: unknown, labelPrefix: string | undefined): SourceModel[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error("OpenAI model payload must have a data array");
  }
  const models: SourceModel[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry)) continue;
    const id = asNonEmptyString(entry.id);
    if (!id) continue;
    const upstreamLabel =
      asNonEmptyString(entry.display_name) ??
      asNonEmptyString(entry.name) ??
      asNonEmptyString(entry.model_name) ??
      id;
    const contextWindowMaxTokens = parseContextWindow(entry.context_window ?? entry.contextWindow);
    const efforts = sortEfforts(normalizeEfforts(entry.supported_reasoning_levels));
    const defaultReasoning = asNonEmptyString(entry.default_reasoning_level)?.toLowerCase();
    const priority = parsePriority(entry.priority);
    models.push({
      id,
      label: applyLabelPrefix(upstreamLabel, labelPrefix),
      ...(asNonEmptyString(entry.description)
        ? { description: asNonEmptyString(entry.description) }
        : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(contextWindowMaxTokens !== undefined ? { contextWindowMaxTokens } : {}),
      ...buildThinkingOptions(efforts, defaultReasoning),
      ...(entry.hidden === true ? { hidden: true } : {}),
    });
  }
  return sortModelsByPriority(models);
}

function readPath(root: unknown, dottedPath: string | undefined): unknown {
  if (!dottedPath || dottedPath.trim() === "") return root;
  let current = root;
  for (const segment of dottedPath.split(".")) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function parseCustomModels(
  payload: unknown,
  labelPrefix: string | undefined,
  mapping: ModelSourceMapping | undefined,
): SourceModel[] {
  const effectiveMapping: ModelSourceMapping = {
    id: "id",
    label: "label",
    ...mapping,
  };
  const items = readPath(payload, effectiveMapping.items);
  if (!Array.isArray(items)) {
    throw new Error("Custom model payload items path did not resolve to an array");
  }
  const models: SourceModel[] = [];
  for (const entry of items) {
    if (!isRecord(entry)) continue;
    const id = asNonEmptyString(readPath(entry, effectiveMapping.id ?? "id"));
    if (!id) continue;
    const rawLabel = asNonEmptyString(readPath(entry, effectiveMapping.label ?? "label")) ?? id;
    const description = asNonEmptyString(readPath(entry, effectiveMapping.description));
    const contextWindowMaxTokens = parseContextWindow(
      readPath(entry, effectiveMapping.contextWindow),
    );
    const efforts = sortEfforts(normalizeEfforts(readPath(entry, effectiveMapping.efforts)));
    const hidden = readPath(entry, effectiveMapping.hidden) === true;
    models.push({
      id,
      label: applyLabelPrefix(rawLabel, labelPrefix),
      ...(description ? { description } : {}),
      ...(contextWindowMaxTokens !== undefined ? { contextWindowMaxTokens } : {}),
      ...buildThinkingOptions(efforts),
      ...(hidden ? { hidden: true } : {}),
    });
  }
  return models;
}

export function parseModelSourcePayload(
  format: ModelSourceFormat,
  payload: unknown,
  config: Pick<ModelSourceConfig, "labelPrefix" | "mapping"> = {},
): SourceModel[] {
  switch (format) {
    case "ferry":
      return parseFerryModels(payload, config.labelPrefix);
    case "openai":
      return parseOpenAiModels(payload, config.labelPrefix);
    case "custom":
      return parseCustomModels(payload, config.labelPrefix, config.mapping);
  }
}
