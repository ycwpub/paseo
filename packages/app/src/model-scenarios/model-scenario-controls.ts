import {
  orderedModelCandidates,
  type ModelScenario,
  type ModelCandidate,
} from "@getpaseo/protocol/model-scenarios";
import type { SelectFieldDisplay, SelectFieldOption } from "@/components/ui/select-field";

type CandidateParameters = { value: { models?: readonly ModelCandidate[] | null } } | undefined;
export function modelScenarioModels(parameters: CandidateParameters) {
  return parameters?.value.models;
}
export function hasCustomModelCandidates(
  id: string | null | undefined,
  models?: readonly ModelCandidate[] | null,
) {
  return !id && Boolean(models?.length);
}
export function modelScenarioProviderDisabled(
  id: string | null | undefined,
  parameters?: CandidateParameters,
) {
  return Boolean(id) || Boolean(parameters?.value.models?.length);
}
export function modelScenarioModelDisabled(
  id: string | null | undefined,
  provider: string | null,
  parameters?: CandidateParameters,
) {
  return modelScenarioProviderDisabled(id, parameters) || !provider;
}

export function modelScenarioParameters(
  scene: ModelScenario | null,
  target: {
    provider: string | null;
    model: string | null;
    modelScenarioId?: string | null;
    models?: readonly ModelCandidate[] | null;
  },
) {
  const primary = orderedModelCandidates(scene ?? target)[0];
  return {
    provider: primary?.provider ?? scene?.provider ?? target.provider ?? "",
    model: primary?.model ?? scene?.model ?? target.model ?? "",
    locked: Boolean(target.modelScenarioId) || Boolean(target.models?.length),
    modelDisabled: Boolean(target.modelScenarioId) || !(scene?.provider ?? target.provider),
  };
}
export function modelScenarioSelectionId(scene: ModelScenario | null) {
  return scene?.id ?? null;
}
export function modelScenarioThinking(input: {
  id: string | null;
  override: string | null;
  effective: string | null;
  options: SelectFieldOption<string>[];
  display: SelectFieldDisplay | null;
}) {
  if (!input.id)
    return {
      saved: input.effective,
      value: input.effective,
      options: input.options,
      display: input.display,
    };
  return {
    saved: input.override,
    value: input.override ?? "",
    options: [{ id: "inherit", value: "", label: "继承场景智能等级" }, ...input.options],
    display: input.override ? input.display : { label: "继承场景智能等级" },
  };
}
export function scenarioOptionDisplay(
  options: readonly SelectFieldOption<string>[],
  value: string,
  fallback: string,
) {
  return options.find((item) => item.value === value) ?? { label: value || fallback };
}
