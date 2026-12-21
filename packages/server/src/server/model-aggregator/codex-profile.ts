import { copyFile, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { MODEL_AGGREGATOR_PROVIDER_ID } from "@getpaseo/protocol/model-aggregator";

export function expandHomePath(value: string, userHome = os.homedir()): string {
  if (value === "~") return userHome;
  if (value.startsWith("~/")) return path.join(userHome, value.slice(2));
  return value;
}

export function codexHome(userHome = os.homedir()): string {
  return process.env.CODEX_HOME ?? path.join(userHome, ".codex");
}
export function codexConfigPath(userHome = os.homedir()): string {
  return path.join(codexHome(userHome), "config.toml");
}
export function codexProfilePath(userHome = os.homedir(), profile = "agg"): string {
  return path.join(codexHome(userHome), `${profile}.config.toml`);
}

const PROVIDER = MODEL_AGGREGATOR_PROVIDER_ID;

export interface CodexProviderOptions {
  protocol?: "http" | "https";
  apiKey?: string;
}

export function renderProviderBlock(
  host: string,
  port: number,
  options: CodexProviderOptions = {},
): string {
  const protocol = options.protocol ?? "http";
  const baseUrl = `${protocol}://${host}:${port}/v1`;
  const credential = options.apiKey || PROVIDER;
  return [
    `[model_providers.${PROVIDER}]`,
    'name = "聚合模型（模型聚合代理）"',
    `base_url = "${baseUrl}"`,
    'wire_api = "responses"',
    "request_max_retries = 4",
    "stream_max_retries = 10",
    "stream_idle_timeout_ms = 600000",
    "",
    `[model_providers.${PROVIDER}.auth]`,
    'command = "printf"',
    `args = [${JSON.stringify(credential)}]`,
    "",
  ].join("\n");
}

const HEADER_RE = /^\s*\[([^[\]]+)\]\s*$/;

function tableName(line: string): string | undefined {
  const match = HEADER_RE.exec(line);
  return match?.[1]?.trim().replace(/^["']|["']$/g, "");
}

function isAggregatorTable(name: string | undefined): boolean {
  if (!name) return false;
  return name === `model_providers.${PROVIDER}` || name.startsWith(`model_providers.${PROVIDER}.`);
}

/**
 * Remove any existing `[model_providers.aggregator...]` blocks and append the
 * freshly rendered one. Other providers, profiles and comments are preserved.
 */
export function upsertAggregatorProviderToml(
  content: string,
  host: string,
  port: number,
  options: CodexProviderOptions = {},
): string {
  const lines = content.split("\n");
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const header = tableName(line);
    if (header !== undefined) {
      skipping = isAggregatorTable(header);
      if (skipping) continue;
    }
    if (!skipping) kept.push(line);
  }
  // Trim trailing blank lines before appending.
  while (kept.length && kept[kept.length - 1]!.trim() === "") kept.pop();
  const prefix = kept.length ? kept.join("\n") + "\n\n" : "";
  return prefix + renderProviderBlock(host, port, options);
}

/** Set/replace a top-level (root table) key. Root keys precede the first header. */
export function setRootKey(content: string, key: string, valueToml: string): string {
  const lines = content.split("\n");
  const firstHeader = lines.findIndex((line) => HEADER_RE.test(line));
  const rootEnd = firstHeader === -1 ? lines.length : firstHeader;
  const keyRe = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);
  let replaced = false;
  for (let i = 0; i < rootEnd; i++) {
    if (keyRe.test(lines[i]!)) {
      lines[i] = `${key} = ${valueToml}`;
      replaced = true;
      break;
    }
  }
  if (!replaced) {
    lines.splice(0, 0, `${key} = ${valueToml}`);
  }
  return lines.join("\n");
}

export function rootKeyEquals(content: string, key: string, expected: string): boolean {
  const lines = content.split("\n");
  const firstHeader = lines.findIndex((line) => HEADER_RE.test(line));
  const rootEnd = firstHeader === -1 ? lines.length : firstHeader;
  const keyRe = new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`);
  for (let i = 0; i < rootEnd; i++) {
    const match = keyRe.exec(lines[i]!);
    if (match) return match[1]!.replace(/["']/g, "") === expected;
  }
  return false;
}

export interface CodexWriteResult {
  configPath: string;
  profilePath?: string;
  backupPath?: string;
  providerPresent: boolean;
  isDefault: boolean;
  profilePresent: boolean;
}

/**
 * Idempotently write the aggregator provider into ~/.codex/config.toml.
 * Creates a timestamped backup before modifying an existing file.
 */
export async function writeCodexAggregatorConfig(options: {
  userHome?: string;
  host: string;
  port: number;
  protocol?: "http" | "https";
  apiKey?: string;
  makeDefault?: boolean;
  writeProfileFile?: boolean;
  configPath?: string;
  model?: string;
  catalogPath?: string;
}): Promise<CodexWriteResult> {
  const userHome = options.userHome ?? os.homedir();
  const configFile = options.configPath
    ? path.resolve(expandHomePath(options.configPath, userHome))
    : codexConfigPath(userHome);
  await mkdir(path.dirname(configFile), { recursive: true, mode: 0o700 });

  let original = "";
  let backupPath: string | undefined;
  try {
    original = await readFile(configFile, "utf8");
    backupPath = `${configFile}.bak-paseo-aggregator-${Date.now()}`;
    await copyFile(configFile, backupPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  let updated = upsertAggregatorProviderToml(original, options.host, options.port, {
    protocol: options.protocol,
    apiKey: options.apiKey,
  });
  if (options.makeDefault) {
    updated = setRootKey(updated, "model_provider", `"${PROVIDER}"`);
  }
  if (options.model) {
    updated = setRootKey(updated, "model", JSON.stringify(options.model));
  }
  if (options.catalogPath) {
    updated = setRootKey(updated, "model_catalog_json", JSON.stringify(options.catalogPath));
  }
  await writeFile(configFile, updated, { mode: 0o600 });

  let profilePath: string | undefined;
  let profilePresent = false;
  if (options.writeProfileFile) {
    profilePath = codexProfilePath(userHome);
    const profileContent = `# Paseo 聚合模型 profile（由 Paseo 生成）\nmodel_provider = "${PROVIDER}"\n`;
    await writeFile(profilePath, profileContent, { mode: 0o600 });
    profilePresent = true;
  }

  const finalContent = await readFile(configFile, "utf8");
  return {
    configPath: configFile,
    profilePath,
    backupPath,
    providerPresent: finalContent.includes(`[model_providers.${PROVIDER}]`),
    isDefault: rootKeyEquals(finalContent, "model_provider", PROVIDER),
    profilePresent,
  };
}

export async function readCodexStatus(
  userHome = os.homedir(),
  port?: number,
): Promise<{
  configPath: string;
  profilePath: string;
  providerPresent: boolean;
  isDefault: boolean;
  profilePresent: boolean;
}> {
  const configFile = codexConfigPath(userHome);
  const profileFile = codexProfilePath(userHome);
  let content = "";
  try {
    content = await readFile(configFile, "utf8");
  } catch {
    content = "";
  }
  let profilePresent = false;
  try {
    await readFile(profileFile, "utf8");
    profilePresent = true;
  } catch {
    profilePresent = false;
  }
  const expectedBase = port ? `http://127.0.0.1:${port}/v1` : undefined;
  const blockMatches = expectedBase ? content.includes(`base_url = "${expectedBase}"`) : true;
  return {
    configPath: configFile,
    profilePath: profileFile,
    providerPresent: content.includes(`[model_providers.${PROVIDER}]`) && blockMatches,
    isDefault: rootKeyEquals(content, "model_provider", PROVIDER),
    profilePresent,
  };
}
