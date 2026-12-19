import {
  ARK_DEFAULT_BASE_URL,
  ARK_DEFAULT_PROVIDER_TYPE,
  ARK_DEFAULT_WIRE_API,
  ArkConnectionInputSchema,
  type ArkConnection,
  type ArkProviderType,
  type WireApi,
} from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { createArkFormStore, type ArkFormStore } from "./ark-form-store";

export interface ArkProviderValues {
  providerType: ArkProviderType;
  api_key: string;
  base_url: string;
  wire_api: WireApi;
  addTerminal: boolean;
  providerName: string;
  overloadAutoContinueSeconds: string;
  proxyMode?: "direct" | "local" | "external";
  proxyUrl?: string;
  proxyKey?: string;
  proxyModels?: string;
}

export function initialArkProviderValues(connection?: ArkConnection): ArkProviderValues {
  return {
    providerType: connection?.providerType ?? ARK_DEFAULT_PROVIDER_TYPE,
    api_key: connection?.api_key ?? "",
    base_url: connection?.base_url ?? ARK_DEFAULT_BASE_URL,
    wire_api: connection?.wire_api ?? ARK_DEFAULT_WIRE_API,
    addTerminal: connection?.addTerminal ?? false,
    providerName: connection?.providerName ?? "",
    overloadAutoContinueSeconds: connection?.overloadAutoContinueSeconds?.toString() ?? "",
    ...initialProxyValues(connection?.proxy),
  };
}
export function initialProxyValues(proxy: ArkConnection["proxy"]) {
  return {
    proxyMode: proxy?.mode ?? "direct",
    proxyUrl: proxy?.base_url ?? "",
    proxyKey: proxy?.api_key ?? "",
    proxyModels: JSON.stringify(proxy?.models ?? {}),
  };
}
export function parseProxy(
  values: Pick<ArkProviderValues, "proxyMode" | "proxyUrl" | "proxyKey" | "proxyModels">,
) {
  if (values.proxyMode !== "external") return { proxy: { mode: values.proxyMode ?? "direct" } };
  let models: unknown;
  try {
    models = JSON.parse(values.proxyModels || "{}");
  } catch {
    return {
      issue: { code: "custom" as const, path: ["proxyModels"], message: "模型映射需要 JSON 对象" },
    };
  }
  if (!values.proxyUrl || !values.proxyKey)
    return {
      issue: {
        code: "custom" as const,
        path: ["proxyUrl"],
        message: "请填写代理地址和代理 Key 环境变量名",
      },
    };
  return {
    proxy: { mode: "external", base_url: values.proxyUrl, api_key: values.proxyKey, models },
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
  const proxy = parseProxy(values);
  if (proxy.issue) return { success: false as const, issues: [proxy.issue] };
  const rawAutoContinue = values.overloadAutoContinueSeconds.trim();
  let overloadAutoContinueSeconds: number | undefined;
  if (rawAutoContinue !== "") {
    if (!/^\d+$/.test(rawAutoContinue)) {
      return {
        success: false as const,
        issues: [
          {
            code: "custom" as const,
            path: ["overloadAutoContinueSeconds"],
            message: "请填写 1 到 3600 之间的整数秒数",
          },
        ],
      };
    }
    overloadAutoContinueSeconds = Number(rawAutoContinue);
  }
  const parsed = ArkConnectionInputSchema.safeParse({
    id: connection?.id,
    providerType: values.providerType,
    api_key: values.api_key,
    base_url: values.base_url,
    wire_api: values.wire_api,
    addTerminal: values.addTerminal,
    providerName: values.providerName.trim() || undefined,
    overloadAutoContinueSeconds,
    endpoint: projection?.endpoint ?? "",
    name: projection?.name,
    contextWindow: projection?.contextWindow,
    metadata: projection?.metadata,
    agents: Array.from(new Set(Object.values(models).flatMap((model) => model.agents ?? []))),
    models,
    defaultModelId,
    proxy: proxy.proxy,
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
