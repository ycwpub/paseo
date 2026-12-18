import { readFile } from "node:fs/promises";
import {
  writePrivateFileAtomic,
  writePrivateFileAtomicSync,
  ensurePrivateDirectory,
} from "../private-files.js";
import type { AggregatorConfig } from "@getpaseo/protocol/model-aggregator";
import { aggregatorPaths } from "./paths.js";

export type SecretMap = Record<string, string>;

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
export function buildRuntimeSnapshot(config: AggregatorConfig, secrets: SecretMap) {
  return {
    host: config.host,
    port: config.port,
    maxBodyBytes: config.maxBodyBytes ?? 128 * 1024 * 1024,
    defaultTargetId: config.defaultTargetId,
    targets: config.targets.map((target) => {
      const auth = target.auth;
      if (auth.type === "none")
        return {
          id: target.id,
          name: target.name,
          baseUrl: target.baseUrl,
          auth: { type: "none" },
        };
      const secret = secrets[auth.secretRef] ?? "";
      if (auth.type === "bearer") {
        return {
          id: target.id,
          name: target.name,
          baseUrl: target.baseUrl,
          auth: { type: "bearer", secret },
        };
      }
      return {
        id: target.id,
        name: target.name,
        baseUrl: target.baseUrl,
        auth: {
          type: "header",
          headerName: auth.headerName,
          valuePrefix: auth.valuePrefix ?? "",
          secret,
        },
      };
    }),
    routes: config.routes,
  };
}

export async function writeRuntimeSnapshot(
  directory: string,
  config: AggregatorConfig,
  secrets: SecretMap,
): Promise<void> {
  const snapshot = buildRuntimeSnapshot(config, secrets);
  await writePrivateFileAtomic(
    aggregatorPaths(directory).runtime,
    JSON.stringify(snapshot, null, 2),
  );
}

/** Public target list: never includes secret material. */
export function publicTargets(config: AggregatorConfig, secrets: SecretMap) {
  return config.targets.map((target) => ({
    ...target,
    secretConfigured: target.auth.type === "none" || Boolean(secrets[target.auth.secretRef]),
  }));
}
