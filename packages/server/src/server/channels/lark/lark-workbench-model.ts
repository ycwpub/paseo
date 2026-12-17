import type {
  LarkWorkbenchConfig,
  LarkWorkbenchConversationSettings,
} from "@getpaseo/protocol/channel/lark/workbench-types";

export function effectiveWorkbenchModel(
  config: LarkWorkbenchConfig,
  settings?: LarkWorkbenchConversationSettings,
) {
  return {
    provider: settings?.provider ?? config.defaultProvider,
    model: settings?.model ?? config.defaultModel,
    modelScenarioId:
      settings?.modelScenarioId ??
      (settings?.provider || settings?.model ? undefined : config.defaultModelScenarioId),
  };
}
