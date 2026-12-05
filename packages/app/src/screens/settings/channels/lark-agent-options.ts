import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { SelectFieldOption } from "@/components/ui/select-field";
import { formatAgentModeLabel, formatThinkingOptionLabel } from "@/agent-controls/labels";

export function buildProviderOptions(
  entries: readonly ProviderSnapshotEntry[],
): SelectFieldOption<string>[] {
  return entries
    .filter((entry) => entry.enabled !== false)
    .map((entry) => ({
      id: entry.provider,
      value: entry.provider,
      label: entry.label ?? entry.provider,
      description: entry.description ?? entry.provider,
    }));
}

export function buildModelOptions(
  models: readonly AgentModelDefinition[],
): SelectFieldOption<string>[] {
  return models.map((model) => ({
    id: model.id,
    value: model.id,
    label: model.label,
    description: model.description ?? model.id,
  }));
}

export function buildModeOptions(
  modes: NonNullable<ProviderSnapshotEntry["modes"]>,
): SelectFieldOption<string>[] {
  return modes.map((mode) => ({
    id: mode.id,
    value: mode.id,
    label: formatAgentModeLabel(mode),
    description: mode.description ?? mode.id,
  }));
}

export function buildThinkingOptions(
  model: AgentModelDefinition | null,
): SelectFieldOption<string>[] {
  return (model?.thinkingOptions ?? []).map((option) => ({
    id: option.id,
    value: option.id,
    label: formatThinkingOptionLabel(option),
    description: option.description ?? option.id,
  }));
}

export function getDefaultModeId(entry: ProviderSnapshotEntry | null): string | null {
  const modes = entry?.modes ?? [];
  if (entry?.defaultModeId && modes.some((mode) => mode.id === entry.defaultModeId)) {
    return entry.defaultModeId;
  }
  return modes[0]?.id ?? null;
}

export function getDefaultThinkingOptionId(model: AgentModelDefinition | null): string | null {
  return (
    model?.defaultThinkingOptionId ??
    model?.thinkingOptions?.find((option) => option.isDefault)?.id ??
    model?.thinkingOptions?.[0]?.id ??
    null
  );
}
