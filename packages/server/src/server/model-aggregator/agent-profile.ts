import { chmod, copyFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  AggregatorAgent,
  AggregatorAgentProfileResult,
  AggregatorModelConflict,
  AggregatorModelEntry,
} from "@getpaseo/protocol/model-aggregator";
import {
  AGGREGATOR_AGENT_WIRE_API,
  aggregatorModelsPath,
  type AggregatorModelListQuery,
} from "@getpaseo/protocol/model-aggregator-endpoint";
import { writePrivateFileAtomic } from "../private-files.js";
import {
  expandHomePath,
  renderProviderBlock,
  setRootKey,
  upsertAggregatorProviderToml,
  writeCodexAggregatorConfig,
} from "./codex-profile.js";

export interface AggregatorEndpoint {
  host: string;
  port: number;
}

export interface WriteAgentProfileOptions {
  userHome?: string;
  directory: string;
  host: string;
  port: number;
  agent: AggregatorAgent;
  mode: "profile" | "replace";
  configPath?: string;
  model?: string;
  makeDefault?: boolean;
  fetchModels?: () => Promise<AggregatorModelEntry[]>;
}

const PROVIDER = "aggregator";

function safeName(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80);
  return cleaned || "default";
}

function quote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function resolveOptionPath(
  userHome: string,
  configPath: string | undefined,
  fallback: string,
): string {
  return configPath ? path.resolve(expandHomePath(configPath, userHome)) : fallback;
}

function modelContextWindow(model: AggregatorModelEntry): number {
  const raw = model as Record<string, unknown>;
  const value =
    raw.context_window ??
    raw.max_input_tokens ??
    raw.contextWindow ??
    (raw.capabilities as Record<string, unknown> | undefined)?.context_window;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 200000;
}

function effortFromEntry(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object") return undefined;
  const effort = (entry as { effort?: unknown }).effort;
  return typeof effort === "string" ? effort : undefined;
}

function modelEfforts(model: AggregatorModelEntry): string[] {
  const raw = model as Record<string, unknown>;
  const levels = raw.supported_reasoning_levels;
  if (Array.isArray(levels)) {
    const efforts = levels.map(effortFromEntry).filter((entry): entry is string => Boolean(entry));
    if (efforts.length) return [...new Set(efforts)];
  }
  const capabilities = raw.capabilities as Record<string, unknown> | undefined;
  const effort = capabilities?.effort as Record<string, unknown> | undefined;
  if (effort && typeof effort === "object") {
    const supported = Object.entries(effort)
      .filter(([, value]) => {
        if (value === true) return true;
        return Boolean(
          value &&
          typeof value === "object" &&
          (value as { supported?: unknown }).supported === true,
        );
      })
      .map(([key]) => key);
    const filtered = supported.filter((entry) =>
      ["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(entry),
    );
    if (filtered.length) return filtered;
  }
  return ["low", "medium", "high"];
}

function displayNameFor(model: AggregatorModelEntry): string {
  const raw = model as Record<string, unknown>;
  if (typeof raw.display_name === "string" && raw.display_name) return raw.display_name;
  if (typeof raw.name === "string" && raw.name) return raw.name;
  return model.id;
}

export function buildCodexCatalog(models: AggregatorModelEntry[]) {
  const instructions =
    "You are a coding agent. Follow the user's instructions and use the available tools to complete the task accurately.";
  return {
    models: models.map((model, index) => {
      const raw = model as Record<string, unknown>;
      const contextWindow = modelContextWindow(model);
      const efforts = modelEfforts(model);
      const defaultEffort = efforts.includes("high")
        ? "high"
        : (efforts[efforts.length - 1] ?? "medium");
      const inputModalities = Array.isArray(raw.input_modalities)
        ? raw.input_modalities.filter((entry): entry is string => typeof entry === "string")
        : ["text", "image"];
      return {
        slug: model.id,
        display_name: displayNameFor(model),
        description:
          typeof raw.description === "string" && raw.description
            ? raw.description
            : "Aggregated model via Paseo transparent model aggregator",
        default_reasoning_level: defaultEffort,
        supported_reasoning_levels: efforts.map((effort) => ({ effort, description: effort })),
        shell_type: "unified_exec",
        visibility: "list",
        supported_in_api: true,
        priority: -index,
        additional_speed_tiers: [],
        service_tiers: [],
        availability_nux: null,
        upgrade: null,
        base_instructions: instructions,
        supports_reasoning_summaries: true,
        supports_parallel_tool_calls: true,
        model_messages: { instructions_template: instructions },
        include_skills_usage_instructions: false,
        include_plugin_usage_instructions: false,
        include_apps_usage_instructions: true,
        default_reasoning_summary: "auto",
        support_verbosity: false,
        default_verbosity: null,
        apply_patch_tool_type: null,
        web_search_tool_type: "text",
        truncation_policy: { mode: "tokens", limit: 10000 },
        supports_image_detail_original: false,
        context_window: contextWindow,
        max_context_window: contextWindow,
        effective_context_window_percent: 95,
        experimental_supported_tools: [],
        input_modalities: inputModalities.length ? inputModalities : ["text"],
        supports_search_tool: false,
        supports_experimental_context: false,
        use_responses_lite: false,
        supports_reasoning_effort_updates: efforts.length > 0,
        node_repl_auto_review_required: false,
        node_repl_disabled: true,
      };
    }),
  };
}

export interface AggregatorModelCatalog {
  models: AggregatorModelEntry[];
  conflicts: AggregatorModelConflict[];
}

function parseModelConflicts(raw: unknown): AggregatorModelConflict[] {
  if (!Array.isArray(raw)) return [];
  const conflicts: AggregatorModelConflict[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const model = (entry as { model?: unknown }).model;
    const rawTargets = (entry as { targetIds?: unknown }).targetIds;
    if (typeof model !== "string" || !model || !Array.isArray(rawTargets)) continue;
    const targetIds = rawTargets.filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    if (targetIds.length > 0) conflicts.push({ model, targetIds });
  }
  return conflicts;
}

export async function fetchAggregatorModelCatalog(
  endpoint: AggregatorEndpoint,
  fetchImpl: typeof fetch = fetch,
  query: AggregatorModelListQuery = {},
): Promise<AggregatorModelCatalog> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  timer.unref?.();
  try {
    const url = `http://${endpoint.host}:${endpoint.port}${aggregatorModelsPath(query)}`;
    const response = await fetchImpl(url, {
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`聚合代理模型列表返回 HTTP ${response.status}`);
    const json = (await response.json()) as { data?: unknown; conflicts?: unknown };
    if (!Array.isArray(json.data)) throw new Error("聚合代理模型列表格式无效");
    return {
      models: json.data.filter(
        (entry): entry is AggregatorModelEntry =>
          Boolean(entry) &&
          typeof entry === "object" &&
          typeof (entry as { id?: unknown }).id === "string" &&
          (entry as { id: string }).id.length > 0,
      ),
      conflicts: parseModelConflicts(json.conflicts),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAggregatorModels(
  endpoint: AggregatorEndpoint,
  fetchImpl: typeof fetch = fetch,
  query: AggregatorModelListQuery = {},
): Promise<AggregatorModelEntry[]> {
  return (await fetchAggregatorModelCatalog(endpoint, fetchImpl, query)).models;
}

async function readJsonObject(file: string): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${file} 不是 JSON 对象。`);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

async function backupIfExists(file: string): Promise<string | undefined> {
  try {
    await readFile(file);
    const backupPath = `${file}.bak-paseo-aggregator-${Date.now()}`;
    await copyFile(file, backupPath);
    return backupPath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeStartCommand(
  file: string,
  env: Record<string, string | undefined>,
  command: string[],
  configFile?: string,
): Promise<void> {
  const lines = ["#!/bin/sh"];
  for (const [key, value] of Object.entries(env)) {
    lines.push(value === undefined ? `unset ${key}` : `export ${key}=${quote(value)}`);
  }
  if (configFile) lines.push(`# config: ${configFile}`);
  lines.push(`exec ${command.map(quote).join(" ")} "$@"`);
  await writePrivateFileAtomic(file, lines.join("\n") + "\n");
  await chmod(file, 0o700);
}

function providerBaseUrl(endpoint: AggregatorEndpoint): string {
  return `http://${endpoint.host}:${endpoint.port}/v1`;
}

function anthropicBaseUrl(endpoint: AggregatorEndpoint): string {
  return `http://${endpoint.host}:${endpoint.port}`;
}

function claudeEnv(
  endpoint: AggregatorEndpoint,
  model: string | undefined,
): Record<string, string | undefined> {
  return {
    ANTHROPIC_BASE_URL: anthropicBaseUrl(endpoint),
    ANTHROPIC_AUTH_TOKEN: PROVIDER,
    ANTHROPIC_API_KEY: undefined,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_USE_BEDROCK: undefined,
    CLAUDE_CODE_USE_VERTEX: undefined,
    CLAUDE_CODE_USE_FOUNDRY: undefined,
  };
}

function openCodeConfig(
  endpoint: AggregatorEndpoint,
  model: string,
  models: AggregatorModelEntry[],
): Record<string, unknown> {
  const entries = [...new Map(models.map((entry) => [entry.id, entry])).values()];
  if (!entries.some((entry) => entry.id === model)) {
    entries.unshift({ id: model });
  }
  return {
    $schema: "https://opencode.ai/config.json",
    model: `${PROVIDER}/${model}`,
    small_model: `${PROVIDER}/${model}`,
    provider: {
      [PROVIDER]: {
        npm: "@ai-sdk/openai-compatible",
        name: "聚合模型",
        options: { baseURL: providerBaseUrl(endpoint), apiKey: PROVIDER },
        models: Object.fromEntries(
          entries.map((entry) => {
            const context = modelContextWindow(entry);
            return [
              entry.id,
              {
                id: entry.id,
                name: displayNameFor(entry),
                limit: { context, output: Math.min(8192, context) },
              },
            ];
          }),
        ),
      },
    },
  };
}

function codexToml(host: string, port: number, model: string, catalogPath: string): string {
  let content = renderProviderBlock(host, port);
  content = setRootKey(content, "model_provider", `"${PROVIDER}"`);
  content = setRootKey(content, "model", JSON.stringify(model));
  content = setRootKey(content, "model_catalog_json", JSON.stringify(catalogPath));
  return content;
}

function catalogFor(models: AggregatorModelEntry[], selectedModel: string) {
  return buildCodexCatalog(models.length ? models : [{ id: selectedModel }]);
}

async function writeCodexAgent(
  options: WriteAgentProfileOptions,
  userHome: string,
  profileRoot: string,
  models: AggregatorModelEntry[],
  selectedModel: string,
): Promise<AggregatorAgentProfileResult> {
  const profile = options.mode === "profile";
  const configFile = resolveOptionPath(
    userHome,
    options.configPath,
    profile
      ? path.join(profileRoot, safeName(selectedModel), "config.toml")
      : path.join(userHome, ".codex", "config.toml"),
  );
  const catalogPath = path.join(path.dirname(configFile), "aggregator.models.json");
  await writePrivateFileAtomic(
    catalogPath,
    JSON.stringify(catalogFor(models, selectedModel), null, 2),
  );
  if (!profile) {
    const result = await writeCodexAggregatorConfig({
      userHome,
      host: options.host,
      port: options.port,
      makeDefault: options.makeDefault ?? true,
      configPath: configFile,
      model: selectedModel,
      catalogPath,
    });
    return {
      agent: options.agent,
      mode: options.mode,
      configPath: configFile,
      backupPath: result.backupPath,
      catalogPath,
      model: selectedModel,
    };
  }
  await writePrivateFileAtomic(
    configFile,
    codexToml(options.host, options.port, selectedModel, catalogPath),
  );
  const startCommandPath = path.join(path.dirname(configFile), "start.command");
  await writeStartCommand(
    startCommandPath,
    { CODEX_HOME: path.dirname(configFile) },
    ["codex"],
    configFile,
  );
  return {
    agent: options.agent,
    mode: options.mode,
    configPath: configFile,
    startCommandPath,
    catalogPath,
    model: selectedModel,
  };
}

function mergeClaudeEnv(
  existing: Record<string, unknown>,
  env: Record<string, string | undefined>,
): Record<string, unknown> {
  const merged = { ...existing };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete merged[key];
    else merged[key] = value;
  }
  return merged;
}

async function writeClaudeAgent(
  options: WriteAgentProfileOptions,
  userHome: string,
  profileRoot: string,
  selectedModel: string,
  endpoint: AggregatorEndpoint,
): Promise<AggregatorAgentProfileResult> {
  const profile = options.mode === "profile";
  const env = claudeEnv(endpoint, selectedModel);
  const configFile = resolveOptionPath(
    userHome,
    options.configPath,
    profile
      ? path.join(profileRoot, safeName(selectedModel), "settings.json")
      : path.join(userHome, ".claude", "settings.json"),
  );
  if (profile) {
    const settings = {
      env: Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)),
    };
    await writePrivateFileAtomic(configFile, JSON.stringify(settings, null, 2));
    const startCommandPath = path.join(path.dirname(configFile), "start.command");
    await writeStartCommand(
      startCommandPath,
      env,
      ["claude", "--settings", configFile],
      configFile,
    );
    return {
      agent: options.agent,
      mode: options.mode,
      configPath: configFile,
      startCommandPath,
      model: selectedModel,
    };
  }
  const backupPath = await backupIfExists(configFile);
  const previous = await readJsonObject(configFile);
  const existingEnv =
    previous.env && typeof previous.env === "object" && !Array.isArray(previous.env)
      ? (previous.env as Record<string, unknown>)
      : {};
  await writePrivateFileAtomic(
    configFile,
    JSON.stringify({ ...previous, env: mergeClaudeEnv(existingEnv, env) }, null, 2),
  );
  return {
    agent: options.agent,
    mode: options.mode,
    configPath: configFile,
    backupPath,
    model: selectedModel,
  };
}

async function writeTraeAgent(
  options: WriteAgentProfileOptions,
  userHome: string,
  profileRoot: string,
  models: AggregatorModelEntry[],
  selectedModel: string,
): Promise<AggregatorAgentProfileResult> {
  const profile = options.mode === "profile";
  const configFile = resolveOptionPath(
    userHome,
    options.configPath,
    profile
      ? path.join(profileRoot, safeName(selectedModel), "traecli.toml")
      : path.join(userHome, ".trae", "traecli.toml"),
  );
  const catalogPath = path.join(
    path.dirname(configFile),
    profile ? "models.json" : "aggregator.models.json",
  );
  const catalog = catalogFor(models, selectedModel);
  await writePrivateFileAtomic(catalogPath, JSON.stringify(catalog, null, 2));
  const providerBlock = codexToml(options.host, options.port, selectedModel, catalogPath);
  if (profile) {
    await writePrivateFileAtomic(configFile, providerBlock);
    const startCommandPath = path.join(path.dirname(configFile), "start.command");
    await writeStartCommand(
      startCommandPath,
      { TRAE_HOME: path.dirname(configFile) },
      ["traecli"],
      configFile,
    );
    return {
      agent: options.agent,
      mode: options.mode,
      configPath: configFile,
      startCommandPath,
      catalogPath,
      model: selectedModel,
    };
  }
  const backupPath = await backupIfExists(configFile);
  let original = "";
  try {
    original = await readFile(configFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let updated = upsertAggregatorProviderToml(original, options.host, options.port);
  updated = setRootKey(updated, "model_provider", `"${PROVIDER}"`);
  updated = setRootKey(updated, "model", JSON.stringify(selectedModel));
  updated = setRootKey(updated, "model_catalog_json", JSON.stringify(catalogPath));
  await writePrivateFileAtomic(configFile, updated);
  return {
    agent: options.agent,
    mode: options.mode,
    configPath: configFile,
    backupPath,
    catalogPath,
    model: selectedModel,
  };
}

async function writeOpenCodeAgent(
  options: WriteAgentProfileOptions,
  userHome: string,
  profileRoot: string,
  models: AggregatorModelEntry[],
  selectedModel: string,
  endpoint: AggregatorEndpoint,
): Promise<AggregatorAgentProfileResult> {
  const profile = options.mode === "profile";
  const configFile = resolveOptionPath(
    userHome,
    options.configPath,
    profile
      ? path.join(profileRoot, safeName(selectedModel), "opencode.json")
      : path.join(userHome, ".config", "opencode", "opencode.json"),
  );
  const generated = openCodeConfig(endpoint, selectedModel, models);
  if (profile) {
    await writePrivateFileAtomic(configFile, JSON.stringify(generated, null, 2));
    const startCommandPath = path.join(path.dirname(configFile), "start.command");
    await writePrivateFileAtomic(
      startCommandPath,
      `#!/bin/sh\n# config: ${configFile}\nexport OPENCODE_CONFIG_CONTENT="$(cat ${quote(configFile)})"\nexec opencode "$@"\n`,
    );
    await chmod(startCommandPath, 0o700);
    return {
      agent: options.agent,
      mode: options.mode,
      configPath: configFile,
      startCommandPath,
      model: selectedModel,
    };
  }
  const backupPath = await backupIfExists(configFile);
  const previous = await readJsonObject(configFile);
  const previousProvider =
    previous.provider && typeof previous.provider === "object" && !Array.isArray(previous.provider)
      ? (previous.provider as Record<string, unknown>)
      : {};
  const generatedProvider = generated.provider as Record<string, unknown>;
  await writePrivateFileAtomic(
    configFile,
    JSON.stringify(
      {
        ...previous,
        ...generated,
        provider: { ...previousProvider, ...generatedProvider },
      },
      null,
      2,
    ),
  );
  return {
    agent: options.agent,
    mode: options.mode,
    configPath: configFile,
    backupPath,
    model: selectedModel,
  };
}

export async function writeAgentProfile(
  options: WriteAgentProfileOptions,
): Promise<AggregatorAgentProfileResult> {
  const userHome = options.userHome ?? os.homedir();
  const endpoint = { host: options.host, port: options.port };
  const profileRoot = path.join(options.directory, "profiles", options.agent);
  const fetchModels =
    options.fetchModels ??
    (() =>
      fetchAggregatorModels(endpoint, fetch, {
        agent: options.agent,
        wireApi: AGGREGATOR_AGENT_WIRE_API[options.agent],
      }));
  const models = await fetchModels().catch(() => [] as AggregatorModelEntry[]);
  const selectedModel = options.model?.trim() || models[0]?.id || "";
  if (!selectedModel) {
    throw new Error("聚合代理没有可用模型，请先配置模型或指定模型名称。");
  }
  switch (options.agent) {
    case "codex":
      return writeCodexAgent(options, userHome, profileRoot, models, selectedModel);
    case "claude":
      return writeClaudeAgent(options, userHome, profileRoot, selectedModel, endpoint);
    case "traecli":
      return writeTraeAgent(options, userHome, profileRoot, models, selectedModel);
    default:
      return writeOpenCodeAgent(options, userHome, profileRoot, models, selectedModel, endpoint);
  }
}
