import type { ArkAgent, ArkModelMetadata } from "@getpaseo/protocol/ark-models";

interface ArkThinkingModel {
  endpoint: string;
  name?: string;
  metadata?: ArkModelMetadata;
}

export function arkReasoningEfforts(model: ArkThinkingModel): string[] {
  // An explicit empty list disables selection just as an explicit list overrides defaults.
  if (model.metadata?.reasoningEfforts !== undefined) return model.metadata.reasoningEfforts;
  // Ark's response identity can be a gateway alias or an opaque endpoint; the configured
  // model name is then the only available identity. Limit fallback to this documented family.
  // https://docs.volcengine.com/docs/ark/deepseek-v4-1-flash#reasoning-effort
  const deepseekFlash = /(?:^|\/)deepseek[\s_-]*v4[.\s_-]*1[\s_-]*flash(?:$|[\s_-])/i;
  if (
    [model.metadata?.model, model.endpoint, model.name].some((id) => id && deepseekFlash.test(id))
  ) {
    // The first listed level is the native default; keep the upstream default of high.
    return ["high", "none", "low", "max"];
  }
  return [];
}

export function arkThinkingModelFields(agent: ArkAgent, model: ArkThinkingModel) {
  if (agent !== "codex" && agent !== "traecli") return {};
  const efforts = arkReasoningEfforts(model);
  if (!efforts.length && model.metadata?.reasoningEfforts === undefined) return {};
  return {
    thinkingOptions: efforts.map((id, index) => ({ id, label: id, isDefault: index === 0 })),
  };
}
