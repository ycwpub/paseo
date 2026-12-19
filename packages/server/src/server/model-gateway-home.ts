import { constants } from "node:fs";
import { chmod, copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { writePrivateFileAtomic } from "./private-files.js";
import {
  aggregatorDirectory,
  aggregatorLabel,
  aggregatorServiceUnitFile,
} from "./model-aggregator/paths.js";
import { gatewayDirectory, gatewayLabel, gatewayServiceUnitFile } from "./model-gateway/paths.js";
import {
  coordinationDirectory,
  coordinationLabel,
  coordinationServiceUnitFile,
} from "./model-coordination/paths.js";

interface HomeMigration {
  source: string;
  target: string;
  sourceUnit: string;
  targetUnit: string;
}

export interface ModelGatewayHomeMigrationResult {
  directories: string[];
  unitFiles: string[];
}

async function listEntries(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function copyTreeExclusive(source: string, target: string): Promise<void> {
  const entries = await readdir(source, { withFileTypes: true });
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      await copyTreeExclusive(from, to);
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      await copyFile(from, to, constants.COPYFILE_EXCL);
      const info = await stat(from);
      await chmod(to, info.mode & 0o777).catch(() => undefined);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function migrateUnitFile(migration: HomeMigration): Promise<boolean> {
  const sourceUnit = path.resolve(migration.sourceUnit);
  const targetUnit = path.resolve(migration.targetUnit);
  if (sourceUnit === targetUnit || (await fileExists(targetUnit))) return false;
  let content: string;
  try {
    content = await readFile(sourceUnit, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const source = path.resolve(migration.source);
  const target = path.resolve(migration.target);
  const updated = content.replaceAll(source, target).replaceAll(migration.source, migration.target);
  await writePrivateFileAtomic(targetUnit, updated);
  return true;
}

/**
 * Move model gateway data and service units created by older builds that passed
 * PASEO_HOME as the OS user home. Existing data in the real user home always wins
 * and the legacy directory is kept intact as a backup.
 */
export async function migrateModelGatewayHome(
  paseoHome: string,
  userHome: string,
): Promise<ModelGatewayHomeMigrationResult> {
  const migrations: HomeMigration[] = [
    {
      source: aggregatorDirectory(paseoHome),
      target: aggregatorDirectory(userHome),
      sourceUnit: aggregatorServiceUnitFile(paseoHome, aggregatorLabel()),
      targetUnit: aggregatorServiceUnitFile(userHome, aggregatorLabel()),
    },
    {
      source: gatewayDirectory(paseoHome),
      target: gatewayDirectory(userHome),
      sourceUnit: gatewayServiceUnitFile(paseoHome, gatewayLabel()),
      targetUnit: gatewayServiceUnitFile(userHome, gatewayLabel()),
    },
    {
      source: coordinationDirectory(paseoHome),
      target: coordinationDirectory(userHome),
      sourceUnit: coordinationServiceUnitFile(paseoHome, coordinationLabel()),
      targetUnit: coordinationServiceUnitFile(userHome, coordinationLabel()),
    },
  ];
  if (path.resolve(paseoHome) === path.resolve(userHome)) {
    return { directories: [], unitFiles: [] };
  }
  const result: ModelGatewayHomeMigrationResult = { directories: [], unitFiles: [] };
  for (const migration of migrations) {
    const source = path.resolve(migration.source);
    const target = path.resolve(migration.target);
    if (source !== target && (await listEntries(target)).length === 0) {
      if ((await listEntries(source)).length > 0) {
        await copyTreeExclusive(source, target);
        result.directories.push(target);
      }
    }
    if (await migrateUnitFile(migration)) result.unitFiles.push(migration.targetUnit);
  }
  return result;
}
