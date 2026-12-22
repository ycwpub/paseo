import { readFile } from "node:fs/promises";
import {
  writePrivateFileAtomic,
  writePrivateFileAtomicSync,
  ensurePrivateDirectory,
} from "../private-files.js";
import {
  MODEL_AGGREGATOR_ACCESS_KEY,
  MODEL_AGGREGATOR_DEFAULT_MODEL_PRIORITY,
  MODEL_AGGREGATOR_REMOTE_SECRET_KEY,
  type AggregatorConfig,
  type AggregatorDynamicConcurrency,
  type AggregatorTarget,
} from "@getpaseo/protocol/model-aggregator";
import type {
  AggregatorCoordinationSnapshot,
  AggregatorModelLimit,
} from "@getpaseo/protocol/model-coordination";
import { effectiveRoutes, targetModelEntries } from "./routing.js";
import { aggregatorPaths } from "./paths.js";
import {
  AGGREGATOR_DEFAULT_WIRE_API,
  normalizeAggregatorWireApis,
} from "@getpaseo/protocol/model-aggregator-endpoint";
import type { ConversionRuntimeSnapshot } from "./conversion-runtime.js";

export type SecretMap = Record<string, string>;

export interface AggregatorRuntimeExtras {
  modelLimits?: AggregatorModelLimit[];
  coordination?: AggregatorCoordinationSnapshot;
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function loadAggregatorConfig(
  directory: string,
): Promise<AggregatorConfig | undefined> {
  return readJson<AggregatorConfig>(aggregatorPaths(directory).config);
}

export function saveAggregatorConfig(directory: string, config: AggregatorConfig): void {
  ensurePrivateDirectory(directory);
  writePrivateFileAtomicSync(aggregatorPaths(directory).config, JSON.stringify(config, null, 2));
}

export async function loadSecrets(directory: string): Promise<SecretMap> {
  return (await readJson<SecretMap>(aggregatorPaths(directory).secrets)) ?? {};
}

export function saveSecrets(directory: string, secrets: SecretMap): void {
  ensurePrivateDirectory(directory);
  writePrivateFileAtomicSync(aggregatorPaths(directory).secrets, JSON.stringify(secrets, null, 2));
}

/** Merge newly supplied (non-empty) secret values; blank values keep the old one. */
export function mergeSecrets(existing: SecretMap, incoming?: SecretMap): SecretMap {
  const next = { ...existing };
  for (const [ref, value] of Object.entries(incoming ?? {})) {
    if (typeof value === "string" && value.trim().length > 0) next[ref] = value;
  }
  return next;
}

// oxlint-disable-next-line complexity -- Weaves structured model metadata with legacy quota and concurrency maps into one runtime shape.
function targetRuntimeModels(target: AggregatorTarget) {
  const entries = targetModelEntries(target);
  const modelConfigs: Record<
    string,
    {
      modelName?: string;
      displayName?: string;
      contextWindow?: number;
      reasoningEfforts?: string[];
      priority?: number;
    }
  > = {};
  const modelQuotas: Record<string, number> = {};
  for (const [model, tpm] of Object.entries(target.modelQuotas ?? {})) modelQuotas[model] = tpm;
  const modelConcurrency: Record<string, number> = {};
  for (const [model, concurrency] of Object.entries(target.modelConcurrency ?? {})) {
    modelConcurrency[model] = concurrency;
  }
  const modelDynamicConcurrency: Record<string, AggregatorDynamicConcurrency> = {};
  for (const entry of entries) {
    if (
      entry.modelName ||
      entry.displayName ||
      entry.contextWindow ||
      entry.reasoningEfforts?.length ||
      entry.priority !== undefined
    ) {
      modelConfigs[entry.endpoint] = {
        ...(entry.modelName ? { modelName: entry.modelName } : {}),
        ...(entry.displayName ? { displayName: entry.displayName } : {}),
        ...(entry.contextWindow ? { contextWindow: entry.contextWindow } : {}),
        ...(entry.reasoningEfforts?.length ? { reasoningEfforts: entry.reasoningEfforts } : {}),
        ...(entry.priority !== undefined ? { priority: entry.priority } : {}),
      };
    }
    if (entry.tokensPerMinute !== undefined) modelQuotas[entry.endpoint] = entry.tokensPerMinute;
    if (entry.maxConcurrency !== undefined) modelConcurrency[entry.endpoint] = entry.maxConcurrency;
    if (entry.dynamicConcurrency) {
      modelDynamicConcurrency[entry.endpoint] = entry.dynamicConcurrency;
    }
  }
  return {
    models: entries.map((entry) => entry.endpoint),
    ...(Object.keys(modelConfigs).length ? { modelConfigs } : {}),
    ...(Object.keys(modelQuotas).length ? { modelQuotas } : {}),
    ...(Object.keys(modelConcurrency).length ? { modelConcurrency } : {}),
    ...(Object.keys(modelDynamicConcurrency).length ? { modelDynamicConcurrency } : {}),
  };
}

function runtimeTargetSecret(
  auth: AggregatorConfig["targets"][number]["auth"],
  secrets: SecretMap,
  resolvedEnv?: Readonly<Record<string, string>>,
): string {
  if (auth.type === "none") return "";
  const secretRefValue = auth.secretRef ? (secrets[auth.secretRef] ?? "") : "";
  if (secretRefValue) return secretRefValue;
  return auth.envKey ? (resolvedEnv?.[auth.envKey]?.trim() ?? "") : "";
}

/** Models without a per-model priority inherit the owning downstream source priority. */
function targetSourcePriority(config: AggregatorConfig, target: AggregatorTarget): number {
  if (target.match?.priority !== undefined) return target.match.priority;
  let routePriority: number | undefined;
  for (const route of config.routes) {
    if (route.targetId !== target.id) continue;
    if (routePriority === undefined || route.priority > routePriority) {
      routePriority = route.priority;
    }
  }
  return routePriority ?? MODEL_AGGREGATOR_DEFAULT_MODEL_PRIORITY;
}

/**
 * Build the private runtime snapshot consumed by the standalone runner.
 * Credential material is resolved here and embedded only in runtime.json (0600).
 */
export function buildRuntimeSnapshot(
  config: AggregatorConfig,
  secrets: SecretMap,
  extras?: AggregatorRuntimeExtras,
  resolvedEnv?: Readonly<Record<string, string>>,
  conversionRuntime?: ConversionRuntimeSnapshot,
) {
  return {
    host: config.host,
    port: config.port,
    mode: config.mode ?? "local",
    accessKey: secrets[MODEL_AGGREGATOR_ACCESS_KEY] ?? "",
    maxBodyBytes: config.maxBodyBytes ?? 128 * 1024 * 1024,
    defaultTargetId: config.defaultTargetId,
    targets: config.targets.map((target) => {
      const auth = target.auth;
      const runtimeModels = targetRuntimeModels(target);
      const wireApis = normalizeAggregatorWireApis(target);
      const common = {
        id: target.id,
        name: target.name,
        sourcePriority: targetSourcePriority(config, target),
        ...(target.sourceType ? { sourceType: target.sourceType } : {}),
        baseUrl: target.baseUrl,
        wireApi: wireApis[0] ?? AGGREGATOR_DEFAULT_WIRE_API,
        wireApis,
        ...(target.modelsUrl ? { modelsUrl: target.modelsUrl } : {}),
        ...(runtimeModels.models.length ? { models: runtimeModels.models } : {}),
        ...(runtimeModels.modelConfigs ? { modelConfigs: runtimeModels.modelConfigs } : {}),
        ...(target.modelMapping ? { modelMapping: target.modelMapping } : {}),
        ...(runtimeModels.modelQuotas && Object.keys(runtimeModels.modelQuotas).length
          ? { modelQuotas: runtimeModels.modelQuotas }
          : {}),
        ...(runtimeModels.modelConcurrency && Object.keys(runtimeModels.modelConcurrency).length
          ? { modelConcurrency: runtimeModels.modelConcurrency }
          : {}),
        ...(runtimeModels.modelDynamicConcurrency &&
        Object.keys(runtimeModels.modelDynamicConcurrency).length
          ? { modelDynamicConcurrency: runtimeModels.modelDynamicConcurrency }
          : {}),
      };
      if (auth.type === "none") {
        return {
          ...common,
          auth: { type: "none" },
        };
      }
      const secret = runtimeTargetSecret(auth, secrets, resolvedEnv);
      const envKey = auth.envKey ? { envKey: auth.envKey } : {};
      if (auth.type === "bearer") {
        return {
          ...common,
          auth: { type: "bearer", secret, ...envKey },
        };
      }
      return {
        ...common,
        auth: {
          type: "header",
          headerName: auth.headerName,
          valuePrefix: auth.valuePrefix ?? "",
          secret,
          ...envKey,
        },
      };
    }),
    routes: effectiveRoutes(config),
    quota: config.quota
      ? {
          enabled: config.quota.enabled,
          concurrencyEnabled: config.quota.concurrencyEnabled ?? false,
          concurrencyOwner: config.quota.concurrencyOwner ?? "client",
          maxWaitMs: config.quota.maxWaitMs,
          safetyRatio: config.quota.safetyRatio,
          outputReserveTokens: config.quota.outputReserveTokens,
          groups: config.quota.groups,
          coordinatorFallbackLocal: config.quota.coordinatorFallbackLocal ?? true,
          ...(config.quota.coordinatorUrl
            ? { coordinatorUrl: config.quota.coordinatorUrl.replace(/\/+$/u, "") }
            : {}),
          ...(config.quota.coordinatorServeHost
            ? { coordinatorServeHost: config.quota.coordinatorServeHost }
            : {}),
          ...(config.quota.coordinatorServePort !== undefined
            ? { coordinatorServePort: config.quota.coordinatorServePort }
            : {}),
          ...(config.quota.coordinatorSecretRef
            ? { coordinatorSecret: secrets[config.quota.coordinatorSecretRef] ?? "" }
            : {}),
        }
      : undefined,
    ...(extras?.modelLimits?.length ? { modelLimits: extras.modelLimits } : {}),
    ...(extras?.coordination ? { coordination: extras.coordination } : {}),
    ...(conversionRuntime ? { conversionRuntime } : {}),
  };
}

export async function writeRuntimeSnapshot(
  directory: string,
  config: AggregatorConfig,
  secrets: SecretMap,
  extras?: AggregatorRuntimeExtras,
  resolvedEnv?: Readonly<Record<string, string>>,
  conversionRuntime?: ConversionRuntimeSnapshot,
): Promise<void> {
  const snapshot = buildRuntimeSnapshot(config, secrets, extras, resolvedEnv, conversionRuntime);
  await writePrivateFileAtomic(
    aggregatorPaths(directory).runtime,
    JSON.stringify(snapshot, null, 2),
  );
}

/** Secret key used for calls to a configured remote model aggregator. */
export function remoteAggregatorSecret(secrets: SecretMap): string {
  return secrets[MODEL_AGGREGATOR_REMOTE_SECRET_KEY] ?? "";
}

/** Public target list: never includes secret material. */
export function publicTargets(config: AggregatorConfig, secrets: SecretMap) {
  return config.targets.map((target) => {
    const auth = target.auth;
    return {
      ...target,
      secretConfigured:
        auth.type === "none" ||
        Boolean(auth.envKey) ||
        Boolean(auth.secretRef && secrets[auth.secretRef]),
    };
  });
}
