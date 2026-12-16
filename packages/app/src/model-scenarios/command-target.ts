import type { LarkCommandForm } from "@/screens/settings/channels/lark-command-form";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";

export function buildModelScenarioCommandTarget({
  form,
  projectId,
  provider,
}: {
  form: LarkCommandForm;
  projectId: string | null;
  provider: string | null;
}): LarkCommandConfigCreateInput["target"] {
  if (form.targetMode === "inherit") return form.target;
  return {
    ...form.target,
    cwd: form.cwd.trim(),
    projectId,
    provider: form.modelScenarioId ? null : provider,
    model: form.modelScenarioId ? null : form.model?.trim() || null,
    modelScenarioId: form.modelScenarioId || undefined,
    modeId: form.modeId,
    thinkingOptionId: form.thinkingOptionId,
    speed: form.speed,
    planMode: form.planMode,
    models: form.modelScenarioId ? undefined : form.models,
  };
}
