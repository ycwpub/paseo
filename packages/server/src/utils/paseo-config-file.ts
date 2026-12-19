import { constants, type Stats } from "node:fs";
import { open, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import pLimit from "p-limit";
import { withTimeout } from "./promise-timeout.js";
import { randomUUID } from "node:crypto";
import {
  PaseoConfigRawSchema,
  PaseoConfigSchema,
  type PaseoConfig,
  type PaseoConfigRaw,
  type PaseoConfigRevision,
  type ProjectConfigRpcError,
} from "@getpaseo/protocol/paseo-config-schema";
export {
  PaseoConfigRevisionSchema,
  ProjectConfigRpcErrorSchema,
  type PaseoConfigRevision,
  type ProjectConfigRpcError,
} from "@getpaseo/protocol/paseo-config-schema";

export const PASEO_CONFIG_FILE_NAME = "paseo.json";
export const MAX_PASEO_CONFIG_BYTES = 256 * 1024;

export type ReadPaseoConfigResult =
  | { ok: true; config: PaseoConfig | null }
  | { ok: false; configPath: string; error: unknown };

export type ReadPaseoConfigForEditResult =
  | { ok: true; config: PaseoConfigRaw | null; revision: PaseoConfigRevision | null }
  | { ok: false; error: ProjectConfigRpcError };

export type WritePaseoConfigForEditResult =
  | { ok: true; config: PaseoConfigRaw; revision: PaseoConfigRevision }
  | { ok: false; error: ProjectConfigRpcError };

export interface WritePaseoConfigForEditInput {
  repoRoot: string;
  config: PaseoConfigRaw;
  expectedRevision: PaseoConfigRevision | null;
}

export interface WritePaseoConfigFileForEditInput {
  configPath: string;
  config: PaseoConfigRaw;
  expectedRevision: PaseoConfigRevision | null;
}

export function resolvePaseoConfigPath(repoRoot: string): string {
  return join(repoRoot, PASEO_CONFIG_FILE_NAME);
}

export async function statPaseoConfigFile(configPath: string): Promise<PaseoConfigRevision | null> {
  const stats = await inspect(configPath);
  return stats ? revision(stats) : null;
}

export function statPaseoConfigPath(repoRoot: string): Promise<PaseoConfigRevision | null> {
  return statPaseoConfigFile(resolvePaseoConfigPath(repoRoot));
}

export async function readPaseoConfigJsonFile(configPath: string): Promise<unknown> {
  const stats = await inspect(configPath);
  return stats ? readBoundedConfig(configPath, stats) : null;
}

export function readPaseoConfigJson(repoRoot: string): Promise<unknown> {
  return readPaseoConfigJsonFile(resolvePaseoConfigPath(repoRoot));
}

export async function readPaseoConfigFileForEdit(
  configPath: string,
): Promise<ReadPaseoConfigForEditResult> {
  try {
    return (await projectConfig.read(configPath)).edit;
  } catch {
    return {
      ok: false,
      error: { code: "invalid_project_config" },
    };
  }
}

export function readPaseoConfigForEdit(repoRoot: string): Promise<ReadPaseoConfigForEditResult> {
  return readPaseoConfigFileForEdit(resolvePaseoConfigPath(repoRoot));
}

export async function writePaseoConfigFileForEdit(
  input: WritePaseoConfigFileForEditInput,
): Promise<WritePaseoConfigForEditResult> {
  try {
    return await projectConfig.write(input);
  } catch {
    return { ok: false, error: { code: "write_failed" } };
  }
}

export function writePaseoConfigForEdit(
  input: WritePaseoConfigForEditInput,
): Promise<WritePaseoConfigForEditResult> {
  return writePaseoConfigFileForEdit({
    configPath: resolvePaseoConfigPath(input.repoRoot),
    config: input.config,
    expectedRevision: input.expectedRevision,
  });
}

export function paseoConfigRevisionsEqual(
  left: PaseoConfigRevision | null,
  right: PaseoConfigRevision | null,
): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return left.mtimeMs === right.mtimeMs && left.size === right.size;
}

function revision(stats: Stats): PaseoConfigRevision {
  return { mtimeMs: stats.mtimeMs, size: stats.size };
}

async function inspect(configPath: string): Promise<Stats | null> {
  try {
    return await stat(configPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

function admit(stats: Stats): void {
  if (!stats.isFile() || stats.size > MAX_PASEO_CONFIG_BYTES) {
    throw new Error(`paseo.json must be a regular file of at most ${MAX_PASEO_CONFIG_BYTES} bytes`);
  }
}

function fingerprint(stats: Stats | null): string {
  return stats
    ? `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`
    : "missing";
}

async function readBoundedConfig(configPath: string, expectedStats: Stats): Promise<unknown> {
  admit(expectedStats);
  const handle = await open(configPath, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const openedStats = await handle.stat();
    admit(openedStats);
    const bytes = Buffer.alloc(
      Math.min(MAX_PASEO_CONFIG_BYTES + 1, Math.max(openedStats.size, 0) + 1),
    );
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_PASEO_CONFIG_BYTES) throw new Error("paseo.json exceeds byte limit");
    if (
      fingerprint(await handle.stat()) !== fingerprint(openedStats) ||
      fingerprint(openedStats) !== fingerprint(expectedStats)
    ) {
      throw new Error("paseo.json changed while reading; retry the operation");
    }
    return JSON.parse(bytes.toString("utf8", 0, length));
  } finally {
    await handle.close();
  }
}

async function validateConfig(json: unknown): Promise<{
  edit: ReturnType<typeof PaseoConfigRawSchema.safeParse>;
  runtime: PaseoConfig;
}> {
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    return { edit: PaseoConfigRawSchema.safeParse(json), runtime: PaseoConfigSchema.parse(json) };
  }
  const scripts = (json as Record<string, unknown>).scripts;
  if (scripts === null || typeof scripts !== "object" || Array.isArray(scripts)) {
    return { edit: PaseoConfigRawSchema.safeParse(json), runtime: PaseoConfigSchema.parse(json) };
  }
  const withoutScripts = { ...json, scripts: {} };
  let edit = PaseoConfigRawSchema.safeParse(withoutScripts);
  const runtime = PaseoConfigSchema.parse(withoutScripts);
  const entries = Object.entries(scripts);
  if (entries.length > 32) await nextTurn();
  let lastYield = performance.now();
  for (let offset = 0; offset < entries.length; offset += 32) {
    const group = { scripts: Object.fromEntries(entries.slice(offset, offset + 32)) };
    if (edit.success) {
      const parsed = PaseoConfigRawSchema.safeParse(group);
      if (parsed.success) Object.assign(edit.data.scripts!, parsed.data.scripts);
      else edit = parsed;
    }
    Object.assign(runtime.scripts!, PaseoConfigSchema.parse(group).scripts);
    if (performance.now() - lastYield >= 2) {
      await nextTurn();
      lastYield = performance.now();
    }
  }
  return { edit, runtime };
}

interface Snapshot {
  fingerprint: string;
  edit: ReadPaseoConfigForEditResult;
  runtime: ReadPaseoConfigResult;
}

const READ_BUDGET_MS = 5_000;
const MAX_SNAPSHOTS = 1_024;
const UNAVAILABLE = Symbol("project config unavailable");

// All root and explicit-file APIs share admission, snapshots and write ordering.
class ProjectConfigOwner {
  private readonly filesystemOperations = pLimit(8);
  private readonly pendingAliases = new Map<string, Promise<string>>();
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly pending = new Map<
    string,
    { kind: "read" | "write"; promise: Promise<unknown> }
  >();

  async resolveRoot(repoRoot: string, activeRoots: Set<string>): Promise<string | null> {
    const root = resolve(repoRoot);
    if (activeRoots.has(root)) return root;
    let pending = this.pendingAliases.get(root);
    if (!pending) {
      pending = this.filesystemOperations(() => realpath(root)).finally(() =>
        this.pendingAliases.delete(root),
      );
      this.pendingAliases.set(root, pending);
    }
    try {
      const alias = await withTimeout(pending, READ_BUDGET_MS, "Project root unavailable");
      return activeRoots.has(alias) ? alias : null;
    } catch {
      return null;
    }
  }

  private async serialized<T>(
    path: string,
    kind: "read" | "write",
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.pending.get(path);
    if (kind === "read" && previous?.kind === "read") return previous.promise as Promise<T>;
    const next = (async () => {
      await previous?.promise.catch(() => undefined);
      return this.filesystemOperations(operation);
    })();
    this.pending.set(path, { kind, promise: next });
    try {
      return await next;
    } finally {
      if (this.pending.get(path)?.promise === next) this.pending.delete(path);
    }
  }

  private remember(path: string, snapshot: Snapshot): Snapshot {
    this.snapshots.delete(path);
    this.snapshots.set(path, snapshot);
    if (this.snapshots.size > MAX_SNAPSHOTS)
      this.snapshots.delete(this.snapshots.keys().next().value!);
    return snapshot;
  }

  async read(configPath: string): Promise<Snapshot> {
    const checked = await this.check(resolve(configPath));
    if (checked === UNAVAILABLE) throw new Error("Project config unavailable");
    return checked;
  }

  async readOrLastKnown(configPath: string): Promise<Snapshot> {
    const path = resolve(configPath);
    const checked = await this.check(path);
    if (checked !== UNAVAILABLE) return checked;
    const known = this.snapshots.get(path);
    if (!known) throw new Error("Project config unavailable");
    return known;
  }

  private async check(path: string): Promise<Snapshot | typeof UNAVAILABLE> {
    let budget: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.serialized(path, "read", () => this.load(path)),
        new Promise<typeof UNAVAILABLE>((settle) => {
          budget = setTimeout(settle, READ_BUDGET_MS, UNAVAILABLE);
        }),
      ]);
    } finally {
      clearTimeout(budget);
    }
  }

  private async load(path: string): Promise<Snapshot> {
    const stats = await inspect(path);
    if (stats) admit(stats);
    const key = fingerprint(stats);
    const cached = this.snapshots.get(path);
    if (cached?.fingerprint === key) return this.remember(path, cached);
    let json: unknown = null;
    if (stats) {
      try {
        json = await readBoundedConfig(path, stats);
      } catch (error) {
        return this.remember(path, {
          fingerprint: key,
          edit: { ok: false, error: { code: "invalid_project_config" } },
          runtime: { ok: false, configPath: path, error },
        });
      }
    }
    const validated = json === null ? null : await validateConfig(json);
    const parsed = validated?.edit ?? null;
    let edit: ReadPaseoConfigForEditResult;
    if (parsed === null) {
      edit = { ok: true, config: null, revision: null };
    } else if (parsed.success) {
      edit = { ok: true, config: parsed.data, revision: stats ? revision(stats) : null };
    } else {
      edit = { ok: false, error: { code: "invalid_project_config" } };
    }
    return this.remember(path, {
      fingerprint: key,
      edit,
      runtime: { ok: true, config: validated?.runtime ?? null },
    });
  }

  async write(input: WritePaseoConfigFileForEditInput): Promise<WritePaseoConfigForEditResult> {
    const path = resolve(input.configPath);
    return this.serialized(path, "write", async () => {
      let validated: Awaited<ReturnType<typeof validateConfig>>;
      try {
        validated = await validateConfig(input.config);
      } catch {
        return { ok: false, error: { code: "invalid_project_config" } };
      }
      const { edit: parsed, runtime } = validated;
      if (!parsed.success) return { ok: false, error: { code: "invalid_project_config" } };
      const content = `${JSON.stringify(parsed.data, null, 2)}\n`;
      if (Buffer.byteLength(content) > MAX_PASEO_CONFIG_BYTES)
        return { ok: false, error: { code: "invalid_project_config" } };
      const tempPath = join(
        dirname(path),
        `.${PASEO_CONFIG_FILE_NAME}.${process.pid}.${randomUUID()}.tmp`,
      );
      try {
        await writeFile(tempPath, content, { flag: "wx" });
        const savedStats = await stat(tempPath);
        const savedRevision = revision(savedStats);
        const currentStats = await inspect(path);
        if (currentStats) admit(currentStats);
        const currentRevision = currentStats ? revision(currentStats) : null;
        if (!paseoConfigRevisionsEqual(currentRevision, input.expectedRevision)) {
          return { ok: false, error: { code: "stale_project_config", currentRevision } };
        }
        await rename(tempPath, path);
        this.remember(path, {
          fingerprint: fingerprint(savedStats),
          edit: { ok: true, config: parsed.data, revision: savedRevision },
          runtime: { ok: true, config: runtime },
        });
        return { ok: true, config: parsed.data, revision: savedRevision };
      } catch {
        return { ok: false, error: { code: "write_failed" } };
      } finally {
        await rm(tempPath, { force: true }).catch(() => undefined);
      }
    });
  }
}

const projectConfig = new ProjectConfigOwner();

export function resolveProjectConfigRoot(
  repoRoot: string,
  activeRoots: Set<string>,
): Promise<string | null> {
  return projectConfig.resolveRoot(repoRoot, activeRoots);
}

export async function readPaseoConfig(repoRoot: string): Promise<ReadPaseoConfigResult> {
  const configPath = resolvePaseoConfigPath(repoRoot);
  try {
    return (await projectConfig.read(configPath)).runtime;
  } catch (error) {
    return { ok: false, configPath, error };
  }
}

export async function readPaseoConfigOrLastKnown(repoRoot: string): Promise<ReadPaseoConfigResult> {
  const configPath = resolvePaseoConfigPath(repoRoot);
  try {
    return (await projectConfig.readOrLastKnown(configPath)).runtime;
  } catch (error) {
    return { ok: false, configPath, error };
  }
}
