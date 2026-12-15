import {
  ARK_DEFAULT_BASE_URL,
  ARK_DEFAULT_WIRE_API,
  ArkConnectionInputSchema,
  type ArkConnection,
  type WireApi,
} from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { createArkFormStore, type ArkFormStore } from "./ark-form-store";

export interface ArkProviderValues {
  api_key: string;
  base_url: string;
  wire_api: WireApi;
  addTerminal: boolean;
  providerName: string;
}

export function initialArkProviderValues(connection?: ArkConnection): ArkProviderValues {
  return {
    api_key: connection?.api_key ?? "",
    base_url: connection?.base_url ?? ARK_DEFAULT_BASE_URL,
    wire_api: connection?.wire_api ?? ARK_DEFAULT_WIRE_API,
    addTerminal: connection?.addTerminal ?? false,
    providerName: connection?.providerName ?? "",
  };
}

/**
 * Projects a provider-only form into a full connection input, preserving every model untouched.
 * Changing base URL or wire API drops response-derived metadata on all models.
 */
export function parseArkProviderValues(values: ArkProviderValues, connection?: ArkConnection) {
  const normalized = connection ? normalizeArkConnection(connection) : undefined;
  const models = { ...normalized?.models };
  if (
    connection &&
    (values.base_url !== connection.base_url || values.wire_api !== connection.wire_api)
  ) {
    for (const id of Object.keys(models)) models[id] = { ...models[id], metadata: undefined };
  }
  const defaultModelId = normalized?.defaultModelId;
  const projection = defaultModelId ? models[defaultModelId] : undefined;
  const parsed = ArkConnectionInputSchema.safeParse({
    id: connection?.id,
    api_key: values.api_key,
    base_url: values.base_url,
    wire_api: values.wire_api,
    addTerminal: values.addTerminal,
    providerName: values.providerName.trim() || undefined,
    endpoint: projection?.endpoint ?? "",
    name: projection?.name,
    contextWindow: projection?.contextWindow,
    metadata: projection?.metadata,
    agents: Array.from(new Set(Object.values(models).flatMap((model) => model.agents ?? []))),
    models,
    defaultModelId,
  });
  return parsed.success
    ? { success: true as const, data: parsed.data }
    : { success: false as const, issues: parsed.error.issues };
}

export function createArkProviderForm(
  initialConnection?: ArkConnection,
): ArkFormStore<ArkProviderValues> {
  const connection = initialConnection ? structuredClone(initialConnection) : undefined;
  return createArkFormStore(
    initialArkProviderValues(connection),
    (values) => parseArkProviderValues(values, connection),
    connection,
  );
}
