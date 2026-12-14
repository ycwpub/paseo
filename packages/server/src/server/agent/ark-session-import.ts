import { arkLocalModelId } from "../ark/ark-agent-model.js";
import { importSessionFromPersistence as importPersistedSession } from "./provider-session-import.js";

/** Resolve the selected Ark model before the shared importer opens a writable session. */
export async function importSessionFromPersistence(
  input: Parameters<typeof importPersistedSession>[0],
): ReturnType<typeof importPersistedSession> {
  const selectedModel =
    input.context.storedConfig.model ?? input.context.config.model ?? input.config?.model;
  const selection = selectedModel !== undefined ? { model: selectedModel } : {};
  const config = { ...input.context.config, ...input.config, ...selection };
  const storedConfig = { ...input.context.storedConfig, ...input.config, ...selection };
  const persistence = input.persistence ?? {
    provider: input.provider,
    sessionId: input.request.providerHandleId,
    nativeHandle: input.request.providerHandleId,
    metadata: { ...storedConfig, provider: input.provider, cwd: input.request.cwd },
  };
  const launchContext = input.context.launchContext;
  const model = arkLocalModelId(config.model, launchContext?.env ?? {}) ?? undefined;
  await launchContext?.prepareModel?.(model);
  if (model !== undefined) {
    config.model = arkLocalModelId(model, launchContext?.env ?? {}) ?? undefined;
    storedConfig.model = config.model;
  }
  return importPersistedSession({
    ...input,
    config,
    persistence,
    context: { ...input.context, config, storedConfig },
  });
}
