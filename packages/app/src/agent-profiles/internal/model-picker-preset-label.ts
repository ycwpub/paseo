export type ModelPickerPresetLabelKey =
  | "modelSelector.profiles"
  | "modelSelector.modelScenarios"
  | "modelSelector.profilesAndModelScenarios";

export function modelPickerPresetLabelKey(
  rows: readonly { kind?: "profile" | "modelScenario" }[],
): ModelPickerPresetLabelKey {
  const hasProfiles = rows.some((row) => row.kind !== "modelScenario");
  const hasModelScenarios = rows.some((row) => row.kind === "modelScenario");
  if (hasModelScenarios && !hasProfiles) return "modelSelector.modelScenarios";
  if (hasModelScenarios && hasProfiles) return "modelSelector.profilesAndModelScenarios";
  return "modelSelector.profiles";
}
