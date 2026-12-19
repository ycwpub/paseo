import { readFile } from "node:fs/promises";
import {
  ModelCoordinationConfigSchema,
  MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  MODEL_COORDINATION_DEFAULT_PORT,
  MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
  MODEL_COORDINATION_SECRET_KEY,
  type ModelCoordinationConfig,
} from "@getpaseo/protocol/model-coordination";
import {
  ensurePrivateDirectory,
  writePrivateFileAtomic,
  writePrivateFileAtomicSync,
} from "../private-files.js";
import { coordinationPaths } from "./paths.js";

export type CoordinationSecretMap = Record<string, string>;

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function defaultCoordinationConfig(): ModelCoordinationConfig {
  return ModelCoordinationConfigSchema.parse({
    version: 1,
    enabled: true,
    host: "127.0.0.1",
    port: MODEL_COORDINATION_DEFAULT_PORT,
    autostart: true,
    fallbackLocal: true,
    tpmWaitMs: MODEL_COORDINATION_DEFAULT_TPM_WAIT_MS,
    lockWaitMs: MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS,
  });
}

export async function loadCoordinationConfig(
  directory: string,
): Promise<ModelCoordinationConfig | undefined> {
  const raw = await readJson<unknown>(coordinationPaths(directory).config);
  if (raw === undefined) return undefined;
  const parsed = ModelCoordinationConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function saveCoordinationConfig(directory: string, config: ModelCoordinationConfig): void {
  ensurePrivateDirectory(directory);
  writePrivateFileAtomicSync(coordinationPaths(directory).config, JSON.stringify(config, null, 2));
}

export async function loadCoordinationSecrets(directory: string): Promise<CoordinationSecretMap> {
  return (await readJson<CoordinationSecretMap>(coordinationPaths(directory).secrets)) ?? {};
}

export function saveCoordinationSecrets(directory: string, secrets: CoordinationSecretMap): void {
  ensurePrivateDirectory(directory);
  writePrivateFileAtomicSync(
    coordinationPaths(directory).secrets,
    JSON.stringify(secrets, null, 2),
  );
}

export function mergeCoordinationSecret(
  existing: CoordinationSecretMap,
  incoming?: string,
): CoordinationSecretMap {
  const next = { ...existing };
  if (typeof incoming === "string" && incoming.trim().length > 0) {
    next[MODEL_COORDINATION_SECRET_KEY] = incoming;
  }
  return next;
}

export function buildCoordinationRuntimeSnapshot(
  config: ModelCoordinationConfig,
  secrets: CoordinationSecretMap,
) {
  return {
    host: config.host,
    port: config.port,
    secret: secrets[MODEL_COORDINATION_SECRET_KEY] ?? "",
  };
}

export async function writeCoordinationRuntime(
  directory: string,
  config: ModelCoordinationConfig,
  secrets: CoordinationSecretMap,
): Promise<void> {
  await writePrivateFileAtomic(
    coordinationPaths(directory).runtime,
    JSON.stringify(buildCoordinationRuntimeSnapshot(config, secrets), null, 2),
  );
}
