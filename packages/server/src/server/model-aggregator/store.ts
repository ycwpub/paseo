import { readFile } from "node:fs/promises";
import {
  writePrivateFileAtomic,
  writePrivateFileAtomicSync,
  ensurePrivateDirectory,
} from "../private-files.js";
import type { AggregatorConfig } from "@getpaseo/protocol/model-aggregator";
import type {
  AggregatorCoordinationSnapshot,
  AggregatorModelLimit,
} from "@getpaseo/protocol/model-coordination";
import { aggregatorPaths } from "./paths.js";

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

/**
 * Build the private runtime snapshot consumed by the standalone runner.
 * Credential material is resolved here and embedded only in runtime.json (0600).
 */
export function buildRuntimeSnapshot(
  config: AggregatorConfig,
  secrets: SecretMap,
  extras?: AggregatorRuntimeExtras,
) {
  return {
    host: config.host,
    port: config.port,
    maxBodyBytes: config.maxBodyBytes ?? 128 * 1024 * 1024,
    defaultTargetId: config.defaultTargetId,
    targets: config.targets.map((target) => {
      const auth = target.auth;
      const common = {
        id: target.id,
        name: target.name,
        baseUrl: target.baseUrl,
        ...(target.wireApi ? { wireApi: target.wireApi } : {}),
        ...(target.modelsUrl ? { modelsUrl: target.modelsUrl } : {}),
        ...(target.models?.length ? { models: target.models } : {}),
        ...(target.modelMapping ? { modelMapping: target.modelMapping } : {}),
        ...(target.modelQuotas && Object.keys(target.modelQuotas).length
          ? { modelQuotas: target.modelQuotas }
          : {}),
        ...(target.modelConcurrency && Object.keys(target.modelConcurrency).length
          ? { modelConcurrency: target.modelConcurrency }
          : {}),
      };
      if (auth.type === "none") {
        return {
          ...common,
          auth: { type: "none" },
        };
      }
      const secret = auth.secretRef ? (secrets[auth.secretRef] ?? "") : "";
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
    routes: config.routes,
    quota: config.quota
      ? {
          enabled: config.quota.enabled,
          concurrencyEnabled: config.quota.concurrencyEnabled ?? false,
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
  };
}

export async function writeRuntimeSnapshot(
  directory: string,
  config: AggregatorConfig,
  secrets: SecretMap,
  extras?: AggregatorRuntimeExtras,
): Promise<void> {
  const snapshot = buildRuntimeSnapshot(config, secrets, extras);
  await writePrivateFileAtomic(
    aggregatorPaths(directory).runtime,
    JSON.stringify(snapshot, null, 2),
  );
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
