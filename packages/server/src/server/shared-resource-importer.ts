import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import type { Dirent } from "node:fs";
import os from "node:os";
import path from "node:path";
import type pino from "pino";
import type { McpServerCreateInput, McpTransport } from "@getpaseo/protocol/messages";
import type { McpStore } from "./mcp/mcp-store.js";
import type { SkillStore } from "./skill/skill-store.js";
import { pathExists } from "./plugin/async-io.js";
import {
  legacySkillsMaterializedRoot,
  paseoSkillsRoot,
  sanitizeSkillDirName,
} from "./skill/skill-paths.js";

export interface SharedResourceImportResult {
  skillsImported: number;
  mcpServersImported: number;
}

export interface SharedResourceImporterOptions {
  paseoHome: string;
  mcpStore: McpStore;
  skillStore: SkillStore;
  logger: pino.Logger;
  homeDir?: string;
  codexHome?: string;
}

interface ProviderImportSource {
  provider: "agents" | "codex" | "claude" | "trae";
  skillDirs: string[];
  mcpConfigFiles: Array<{ path: string; format: "json" | "toml" | "yaml" }>;
}

interface DiscoveredSkill {
  name: string;
  description?: string;
  content: string;
  path: string;
  sourceDir: string;
  provider: ProviderImportSource["provider"];
}

interface DiscoveredMcpServer {
  name: string;
  description?: string;
  transport: McpTransport;
  rawConfig: Record<string, unknown>;
  provider: ProviderImportSource["provider"];
  sourcePath: string;
}

const RESERVED_MCP_SERVER_NAMES = new Set(["paseo"]);

function canonicalName(name: string): string {
  return name.trim().toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry) => String(entry));
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined || entry === null) continue;
    result[key] = String(entry);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function pathContainsOrEquals(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseFrontMatter(content: string): { name?: string; description?: string } {
  const normalized = content.replace(/^\uFEFF/u, "");
  const match = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/u.exec(normalized);
  if (!match) return {};
  const fields: Record<string, string> = {};
  for (const rawLine of match[1]!.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = stripOuterQuotes(line.slice(separator + 1).trim());
    fields[key] = value;
  }
  return {
    name: stringValue(fields.name),
    description: stringValue(fields.description),
  };
}

async function discoverSkillsFromDir(input: {
  dir: string;
  provider: ProviderImportSource["provider"];
  paseoHome: string;
  logger: pino.Logger;
}): Promise<DiscoveredSkill[]> {
  if (!(await pathExists(input.dir))) return [];
  const paseoRoot = paseoSkillsRoot(input.paseoHome);
  const legacyRoot = legacySkillsMaterializedRoot(input.paseoHome);
  const paseoRoots = (
    await Promise.all(
      [paseoRoot, legacyRoot].map(async (root) => [root, await realpath(root).catch(() => root)]),
    )
  ).flat();
  const result: DiscoveredSkill[] = [];
  let entries: Dirent[];
  try {
    entries = await readdir(input.dir, { withFileTypes: true });
  } catch (error) {
    input.logger.warn({ err: error, dir: input.dir }, "Failed to scan provider skill directory");
    return result;
  }

  for (const entry of entries) {
    const entryPath = path.join(input.dir, entry.name);
    try {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const entryStats = await lstat(entryPath);
      if (entryStats.isSymbolicLink()) {
        const rawTarget = await readlink(entryPath);
        const targetPath = path.resolve(path.dirname(entryPath), rawTarget);
        const resolvedTarget = await realpath(entryPath).catch(() => targetPath);
        if (
          paseoRoots.some((root) => pathContainsOrEquals(root, targetPath)) ||
          paseoRoots.some((root) => pathContainsOrEquals(root, resolvedTarget))
        ) {
          continue;
        }
      }
      const resolvedEntryPath = await realpath(entryPath);
      if (paseoRoots.some((root) => pathContainsOrEquals(root, resolvedEntryPath))) {
        continue;
      }
      const skillPath = path.join(entryPath, "SKILL.md");
      if (!(await pathExists(skillPath)) || !(await stat(skillPath)).isFile()) continue;
      const content = await readFile(skillPath, "utf8");
      if (!content.trim()) continue;
      const frontMatter = parseFrontMatter(content);
      result.push({
        name: frontMatter.name ?? entry.name,
        description: frontMatter.description,
        content,
        path: skillPath,
        sourceDir: path.dirname(skillPath),
        provider: input.provider,
      });
    } catch (error) {
      input.logger.warn({ err: error, path: entryPath }, "Failed to import provider skill");
    }
  }
  return result;
}

async function mirrorSkillDirectory(sourceDir: string, destinationDir: string): Promise<void> {
  await mkdir(destinationDir, { recursive: true });
  const sourceNames = new Set<string>();
  for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
    if (entry.name === ".paseo-managed-files.json") continue;
    const sourcePath = path.join(sourceDir, entry.name);
    const destinationPath = path.join(destinationDir, entry.name);
    if (entry.isDirectory()) {
      sourceNames.add(entry.name);
      await mirrorSkillDirectory(sourcePath, destinationPath);
      continue;
    }
    if (!entry.isFile()) continue;
    sourceNames.add(entry.name);
    const [sourceContent, destinationContent] = await Promise.all([
      readFile(sourcePath),
      readFile(destinationPath).catch(() => null),
    ]);
    if (!destinationContent || !sourceContent.equals(destinationContent)) {
      await writeFile(destinationPath, sourceContent);
    }
  }
  for (const entry of await readdir(destinationDir, { withFileTypes: true })) {
    if (sourceNames.has(entry.name)) continue;
    await rm(path.join(destinationDir, entry.name), { recursive: true, force: true });
  }
}

function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === "\\") {
      i += 1;
      continue;
    }
    if ((char === '"' || char === "'") && quote === null) {
      quote = char;
      continue;
    }
    if (char === quote) {
      quote = null;
      continue;
    }
    if (char === "#" && quote === null) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitTopLevel(value: string, delimiter = ","): string[] {
  const parts: string[] = [];
  let quote: '"' | "'" | null = null;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === "\\") {
      i += 1;
      continue;
    }
    if ((char === '"' || char === "'") && quote === null) {
      quote = char;
      continue;
    }
    if (char === quote) {
      quote = null;
      continue;
    }
    if (quote === null) {
      if (char === "[" || char === "{") depth += 1;
      if (char === "]" || char === "}") depth -= 1;
      if (char === delimiter && depth === 0) {
        parts.push(value.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = value.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function parseLooseScalar(rawValue: string): unknown {
  const value = rawValue.trim();
  if (!value) return "";
  if (value === "true") return true;
  if (value === "false") return false;
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    return inner ? splitTopLevel(inner).map(parseLooseScalar) : [];
  }
  if (value.startsWith("{") && value.endsWith("}")) {
    const inner = value.slice(1, -1).trim();
    const result: Record<string, unknown> = {};
    for (const part of inner ? splitTopLevel(inner) : []) {
      const eq = part.indexOf("=") >= 0 ? part.indexOf("=") : part.indexOf(":");
      if (eq <= 0) continue;
      const key = stripOuterQuotes(part.slice(0, eq).trim());
      result[key] = parseLooseScalar(part.slice(eq + 1).trim());
    }
    return result;
  }
  return value;
}

function parseTomlMcpServers(content: string): Record<string, Record<string, unknown>> {
  const servers: Record<string, Record<string, unknown>> = {};
  let current: { name: string; path: string[] } | null = null;
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const section = /^\[([^\]]+)\]$/u.exec(line);
    if (section) {
      const parts = section[1]!.split(".").map(stripOuterQuotes);
      const root = parts[0];
      if ((root === "mcp_servers" || root === "mcpServers") && parts[1]) {
        current = { name: parts[1], path: parts.slice(2) };
        servers[current.name] ??= {};
      } else {
        current = null;
      }
      continue;
    }
    if (!current) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = stripOuterQuotes(line.slice(0, eq).trim());
    const value = parseLooseScalar(line.slice(eq + 1).trim());
    let target = servers[current.name]!;
    for (const part of current.path) {
      const existing = target[part];
      if (!isRecord(existing)) {
        target[part] = {};
      }
      target = target[part] as Record<string, unknown>;
    }
    target[key] = value;
  }
  return servers;
}

function parseJsonMcpServers(content: string): Record<string, Record<string, unknown>> {
  const parsed = JSON.parse(content) as unknown;
  return extractMcpServersFromObject(parsed);
}

function countLeadingSpaces(value: string): number {
  const match = /^\s*/u.exec(value);
  return match?.[0].length ?? 0;
}

function parseYamlBlock(lines: string[], startIndex: number, indent: number): [unknown, number] {
  const result: Record<string, unknown> = {};
  const list: unknown[] = [];
  let isList = false;
  let index = startIndex;
  while (index < lines.length) {
    const rawLine = lines[index]!;
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) {
      index += 1;
      continue;
    }
    const lineIndent = countLeadingSpaces(rawLine);
    if (lineIndent < indent) break;
    if (lineIndent > indent) {
      index += 1;
      continue;
    }
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("- ")) {
      isList = true;
      list.push(parseLooseScalar(trimmed.slice(2)));
      index += 1;
      continue;
    }
    const separator = trimmed.indexOf(":");
    if (separator <= 0) {
      index += 1;
      continue;
    }
    const key = stripOuterQuotes(trimmed.slice(0, separator).trim());
    const rawValue = trimmed.slice(separator + 1).trim();
    if (rawValue) {
      result[key] = parseLooseScalar(rawValue);
      index += 1;
      continue;
    }
    const [nested, nextIndex] = parseYamlBlock(lines, index + 1, indent + 2);
    result[key] = nested;
    index = nextIndex;
  }
  return [isList ? list : result, index];
}

function parseYamlMcpServers(content: string): Record<string, Record<string, unknown>> {
  const [parsed] = parseYamlBlock(content.split(/\r?\n/u), 0, 0);
  return extractMcpServersFromObject(parsed);
}

function extractMcpServersFromObject(value: unknown): Record<string, Record<string, unknown>> {
  if (!isRecord(value)) return {};
  const rawServers = value.mcpServers ?? value.mcp_servers;
  if (!isRecord(rawServers)) return {};
  const servers: Record<string, Record<string, unknown>> = {};
  for (const [name, config] of Object.entries(rawServers)) {
    if (isRecord(config)) servers[name] = config;
  }
  return servers;
}

function normalizeMcpServer(input: {
  name: string;
  rawConfig: Record<string, unknown>;
  provider: ProviderImportSource["provider"];
  sourcePath: string;
}): DiscoveredMcpServer | null {
  const name = input.name.trim();
  if (!name || RESERVED_MCP_SERVER_NAMES.has(canonicalName(name))) return null;
  const transportRecord = isRecord(input.rawConfig.transport) ? input.rawConfig.transport : {};
  const type = stringValue(input.rawConfig.type) ?? stringValue(transportRecord.type);
  const command = stringValue(input.rawConfig.command) ?? stringValue(transportRecord.command);
  const url = stringValue(input.rawConfig.url) ?? stringValue(transportRecord.url);
  const args = stringArray(input.rawConfig.args) ?? stringArray(transportRecord.args);
  const env = stringRecord(input.rawConfig.env) ?? stringRecord(transportRecord.env);
  const headers = stringRecord(input.rawConfig.headers) ?? stringRecord(transportRecord.headers);
  const description = stringValue(input.rawConfig.description);

  if (command) {
    return {
      name,
      description,
      provider: input.provider,
      sourcePath: input.sourcePath,
      rawConfig: input.rawConfig,
      transport: {
        type: "stdio",
        command,
        ...(args ? { args } : {}),
        ...(env ? { env } : {}),
      },
    };
  }
  if (!url) return null;
  const normalizedType = type === "sse" || /\/sse(?:\?|$)/u.test(url) ? "sse" : "http";
  return {
    name,
    description,
    provider: input.provider,
    sourcePath: input.sourcePath,
    rawConfig: input.rawConfig,
    transport: {
      type: normalizedType,
      url,
      ...(headers ? { headers } : {}),
    },
  };
}

async function discoverMcpServersFromFile(input: {
  configFile: ProviderImportSource["mcpConfigFiles"][number];
  provider: ProviderImportSource["provider"];
  logger: pino.Logger;
}): Promise<DiscoveredMcpServer[]> {
  if (!(await pathExists(input.configFile.path))) return [];
  try {
    const content = await readFile(input.configFile.path, "utf8");
    let rawServers: Record<string, Record<string, unknown>>;
    if (input.configFile.format === "json") {
      rawServers = parseJsonMcpServers(content);
    } else if (input.configFile.format === "toml") {
      rawServers = parseTomlMcpServers(content);
    } else {
      rawServers = parseYamlMcpServers(content);
    }
    return Object.entries(rawServers)
      .map(([name, rawConfig]) =>
        normalizeMcpServer({
          name,
          rawConfig,
          provider: input.provider,
          sourcePath: input.configFile.path,
        }),
      )
      .filter((server): server is DiscoveredMcpServer => server !== null);
  } catch (error) {
    input.logger.warn(
      { err: error, path: input.configFile.path, provider: input.provider },
      "Failed to import provider MCP config",
    );
    return [];
  }
}

function createProviderSources(homeDir: string, codexHome: string): ProviderImportSource[] {
  return [
    {
      provider: "agents",
      skillDirs: [path.join(homeDir, ".agents", "skills")],
      mcpConfigFiles: [],
    },
    {
      provider: "codex",
      skillDirs: [path.join(codexHome, "skills")],
      mcpConfigFiles: [{ path: path.join(codexHome, "config.toml"), format: "toml" }],
    },
    {
      provider: "claude",
      skillDirs: [path.join(homeDir, ".claude", "skills")],
      mcpConfigFiles: [
        { path: path.join(homeDir, ".claude", "settings.json"), format: "json" },
        {
          path: path.join(
            homeDir,
            "Library",
            "Application Support",
            "Claude",
            "claude_desktop_config.json",
          ),
          format: "json",
        },
      ],
    },
    {
      provider: "trae",
      skillDirs: [path.join(homeDir, ".trae", "skills"), path.join(homeDir, ".trae-cn", "skills")],
      mcpConfigFiles: [
        { path: path.join(homeDir, ".trae", "traecli.toml"), format: "toml" },
        { path: path.join(homeDir, ".trae", "traecli.yaml"), format: "yaml" },
        { path: path.join(homeDir, ".trae", "traecli.yml"), format: "yaml" },
        { path: path.join(homeDir, ".trae-cn", "traecli.toml"), format: "toml" },
        { path: path.join(homeDir, ".trae-cn", "traecli.yaml"), format: "yaml" },
        { path: path.join(homeDir, ".trae-cn", "traecli.yml"), format: "yaml" },
      ],
    },
  ];
}

function toMcpCreateInput(server: DiscoveredMcpServer): McpServerCreateInput {
  return {
    name: server.name,
    description: server.description ?? `Imported from ${server.provider}`,
    enabled: server.rawConfig.enabled !== false,
    transport: server.transport,
    originalJson: JSON.stringify(
      {
        __paseoImported: true,
        provider: server.provider,
        sourcePath: server.sourcePath,
        mcpServers: { [server.name]: server.rawConfig },
      },
      null,
      2,
    ),
  };
}

export async function importProviderResources(
  options: SharedResourceImporterOptions,
): Promise<SharedResourceImportResult> {
  const homeDir = options.homeDir ?? os.homedir();
  const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(homeDir, ".codex");
  const logger = options.logger.child({ module: "shared-resource-importer" });
  const sources = createProviderSources(homeDir, codexHome);
  const discoveredSkills = new Map<
    string,
    { skill: DiscoveredSkill; providers: Set<ProviderImportSource["provider"]> }
  >();
  const seenMcpNames = new Set<string>();
  let skillsImported = 0;
  let mcpServersImported = 0;

  for (const source of sources) {
    for (const skillDir of source.skillDirs) {
      for (const skill of await discoverSkillsFromDir({
        dir: skillDir,
        provider: source.provider,
        paseoHome: options.paseoHome,
        logger,
      })) {
        const canonical = canonicalName(skill.name);
        const existing = discoveredSkills.get(canonical);
        if (existing) {
          existing.providers.add(source.provider);
          continue;
        }
        discoveredSkills.set(canonical, { skill, providers: new Set([source.provider]) });
      }
    }

    for (const configFile of source.mcpConfigFiles) {
      for (const server of await discoverMcpServersFromFile({
        configFile,
        provider: source.provider,
        logger,
      })) {
        const canonical = canonicalName(server.name);
        if (seenMcpNames.has(canonical)) continue;
        seenMcpNames.add(canonical);
        await options.mcpStore.upsertImported(toMcpCreateInput(server));
        mcpServersImported += 1;
      }
    }
  }

  const existingSkills = await options.skillStore.list();
  const existingByCanonical = new Map(
    existingSkills.map((skill) => [canonicalName(skill.name), skill]),
  );
  const paseoRoot = paseoSkillsRoot(options.paseoHome);
  for (const { skill, providers } of discoveredSkills.values()) {
    const canonical = canonicalName(skill.name);
    const existing = existingByCanonical.get(canonical);
    if (
      existing &&
      ((existing.source === "user" && !(existing.tags ?? []).includes("imported")) ||
        Boolean(existing.pluginId))
    ) {
      logger.warn(
        { name: skill.name, existingSkillId: existing.id },
        "Skipping imported skill because a Paseo-owned skill with the same name already exists",
      );
      continue;
    }
    const destinationDir = path.join(paseoRoot, sanitizeSkillDirName(skill.name));
    await mirrorSkillDirectory(skill.sourceDir, destinationDir);
    await options.skillStore.upsertImported({
      name: skill.name,
      description: skill.description,
      content: skill.content,
      path: path.join(destinationDir, "SKILL.md"),
      source: "builtin",
      enabled: true,
      tags: ["imported", ...providers],
    });
    skillsImported += 1;
  }

  if (skillsImported > 0 || mcpServersImported > 0) {
    logger.info({ skillsImported, mcpServersImported }, "Imported provider MCP servers and skills");
  }
  return { skillsImported, mcpServersImported };
}

export const importProviderResourcesOnStartup = importProviderResources;
