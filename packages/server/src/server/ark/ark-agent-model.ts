import { z } from "zod";

export const ARK_AGENT_MODEL_ENV = "PASEO_ARK_AGENT_MODEL";
const selectionSchema = z.object({
  modelId: z.string().min(1),
  endpoint: z.string().min(1),
  requestedModelId: z.string().min(1).optional(),
  connectionId: z.string().min(1).optional(),
  overloadAutoContinueMs: z.number().int().min(0).optional(),
});

/** Prepared by the daemon; request mapping never changes persisted Agent config. */
export function arkAgentModel(env: Readonly<Record<string, string | undefined>>) {
  const raw = env[ARK_AGENT_MODEL_ENV];
  return raw === undefined ? undefined : selectionSchema.parse(JSON.parse(raw));
}

export function arkNativeModelId(
  modelId: string | null | undefined,
  env: Readonly<Record<string, string | undefined>>,
) {
  const selection = arkAgentModel(env);
  if (!selection) return modelId ?? undefined;
  if (
    modelId &&
    ![
      selection.requestedModelId,
      selection.modelId,
      selection.endpoint,
      `paseo-ark/${selection.modelId}`,
      `paseo-ark/${selection.endpoint}`,
      selection.requestedModelId &&
        `paseo-ark/${selection.requestedModelId.replace(/^paseo-ark\//, "")}`,
    ].includes(modelId)
  )
    throw new Error("Ark model changed; reopen the session to prepare its transport");
  return selection.endpoint;
}

export function arkLocalModelId(
  modelId: string | null | undefined,
  env: Readonly<Record<string, string | undefined>>,
) {
  const selection = arkAgentModel(env);
  if (!selection || !modelId) return modelId;
  return [
    selection.endpoint,
    selection.modelId,
    `paseo-ark/${selection.modelId}`,
    `paseo-ark/${selection.endpoint}`,
    selection.requestedModelId &&
      `paseo-ark/${selection.requestedModelId.replace(/^paseo-ark\//, "")}`,
  ].includes(modelId)
    ? (selection.requestedModelId ?? selection.modelId)
    : modelId;
}

export function arkNativeModelOverride(
  modelId: string | null | undefined,
  env: Readonly<Record<string, string | undefined>>,
) {
  return arkAgentModel(env) ? { model: arkNativeModelId(modelId, env) } : {};
}
