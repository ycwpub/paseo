import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import type { createDaemonListeners } from "./listeners.js";
import {
  loadPersistedConfig,
  loadPersistedConfigAsync,
  savePersistedConfigAsync,
  type PersistedConfig,
} from "./persisted-config.js";
import { ProviderOverrideSchema } from "./agent/provider-launch-config.js";
import {
  convertLegacyClaudeUltracode,
  convertLegacyOptions,
  foldProfileFeatureValues,
  resolveAdapter,
  withLegacyProfileFeatureValues,
} from "./agent/option-controls.js";
import type { AgentProfile } from "@getpaseo/protocol/agent-profile";
import { parseHostPort } from "@getpaseo/protocol/daemon-endpoints";
import {
  MutableDaemonConfigSchema,
  MutableDaemonConfigPatchSchema,
} from "@getpaseo/protocol/messages";
import type { AgentSkillSelection } from "@getpaseo/protocol/messages";
import { ArkConnectionsSchema } from "@getpaseo/protocol/ark-models";
import { normalizeMutableRelayPatch } from "./daemon-relay-config-patch.js";
import type { SpeechSettingsPatch } from "@getpaseo/protocol/speech/rpc-schemas";
import { mergeSpeechSettingsPatch, type SpeechSettingsOwner } from "./speech/speech-settings.js";
import { resolveDaemonToolsFromMutableConfig } from "./tools-config.js";
import { resolveProviderModelManagementPatch } from "./provider-model-management-patch.js";

export type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";

type MutableDaemonConfig = import("@getpaseo/protocol/messages").MutableDaemonConfig;
type MutableDaemonConfigPatch = import("@getpaseo/protocol/messages").MutableDaemonConfigPatch;
type ProviderOverride = import("./agent/provider-launch-config.js").ProviderOverride;

interface SupportedMutableConfigPatch {
  relay?: MutableDaemonConfigPatch["relay"];
  mcp?: { injectIntoAgents?: boolean };
  tools?: MutableDaemonConfigPatch["tools"];
  usage?: MutableDaemonConfigPatch["usage"];
  browserTools?: { enabled?: boolean };
  externalProxy?: MutableDaemonConfigPatch["externalProxy"];
  toolAudit?: MutableDaemonConfigPatch["toolAudit"];
  agentHooks?: MutableDaemonConfigPatch["agentHooks"];
  clientAccess?: MutableDaemonConfigPatch["clientAccess"];
  projectIndexing?: MutableDaemonConfigPatch["projectIndexing"];
  knowledge?: MutableDaemonConfig["knowledge"];
  instructionTemplates?: MutableDaemonConfig["instructionTemplates"];
  providers?: MutableDaemonConfigPatch["providers"];
  removeProviders?: string[];
  metadataGeneration?: Partial<MutableDaemonConfig["metadataGeneration"]>;
  autoArchiveAfterMerge?: boolean;
  enableTerminalAgentHooks?: boolean;
  idleRuntimeCleanup?: boolean;
  resumeOnStartup?: boolean;
  resumePrompt?: string;
  appendSystemPrompt?: string;
  terminalProfiles?: MutableDaemonConfig["terminalProfiles"];
  modelScenarios?: MutableDaemonConfig["modelScenarios"];
  arkConnections?: MutableDaemonConfigPatch["arkConnections"];
  removeArkConnections?: string[];
  agentProfiles?: MutableDaemonConfig["agentProfiles"];
  skills?: MutableDaemonConfig["skills"];
  pluginsEnabled?: boolean;
  plugins?: MutableDaemonConfig["plugins"];
  features?: SpeechSettingsPatch;
}

const SPEECH_PERSISTED_PATHS = ["features.dictation", "features.voiceMode"];

interface LoggerLike {
  child(bindings: Record<string, unknown>): LoggerLike;
  info(...args: unknown[]): void;
}

export interface DaemonConfigChangeDetails {
  removedProviders: readonly string[];
}

export interface DaemonConfigReloadResult {
  appliedPaths: string[];
  restartRequiredPaths: string[];
  overrideControlledPaths: string[];
}

export interface DaemonConfigReloadSource {
  resolve(persisted: PersistedConfig): {
    mutable: MutableDaemonConfig;
    listen?: string;
    overrideControlledPaths: readonly string[];
  };
}

type ConfigListener = (config: MutableDaemonConfig, details: DaemonConfigChangeDetails) => void;
type ConfigApplyRollback = () => void;
type ConfigApplyListener = (
  config: MutableDaemonConfig,
  previous: MutableDaemonConfig,
  details: DaemonConfigChangeDetails,
) => ConfigApplyRollback;
type FieldChangeHandler = (value: unknown) => void;

interface AppliedFieldChange {
  handler: FieldChangeHandler;
  previousValue: unknown;
}

function getLogger(logger: LoggerLike | undefined): LoggerLike | undefined {
  return logger?.child({ module: "daemon-config-store" });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMerge<T extends Record<string, unknown>>(
  current: T,
  patch: Record<string, unknown>,
): T {
  const next: Record<string, unknown> = { ...current };

  for (const [key, patchValue] of Object.entries(patch)) {
    if (patchValue === undefined) {
      continue;
    }
    const currentValue = next[key];
    if (isRecord(currentValue) && isRecord(patchValue)) {
      next[key] = deepMerge(currentValue, patchValue);
      continue;
    }
    next[key] = patchValue;
  }

  return next as T;
}

function omitProvidersFromConfig<T extends { providers?: Record<string, unknown> }>(
  config: T,
  providers: readonly string[],
): T {
  if (providers.length === 0 || !config.providers) {
    return config;
  }

  let changed = false;
  const nextProviders = { ...config.providers };
  for (const provider of providers) {
    if (provider in nextProviders) {
      delete nextProviders[provider];
      changed = true;
    }
  }

  return changed ? ({ ...config, providers: nextProviders } as T) : config;
}

function omitMetadataGenerationProvidersFromConfig<
  T extends {
    metadataGeneration?: { providers?: Array<{ provider?: unknown }> };
  },
>(config: T, providers: readonly string[]): T {
  if (providers.length === 0 || !config.metadataGeneration?.providers) {
    return config;
  }

  const removedProviderIds = new Set(providers);
  const nextProviders = config.metadataGeneration.providers.filter((entry) => {
    return typeof entry.provider !== "string" || !removedProviderIds.has(entry.provider);
  });
  if (nextProviders.length === config.metadataGeneration.providers.length) {
    return config;
  }

  return {
    ...config,
    metadataGeneration: {
      ...config.metadataGeneration,
      providers: nextProviders,
    },
  } as T;
}

function omitProvidersFromOverrides(
  overrides: Record<string, ProviderOverride> | undefined,
  providers: readonly string[],
): Record<string, ProviderOverride> | undefined {
  if (!overrides) {
    return undefined;
  }

  const nextOverrides = { ...overrides };
  for (const provider of providers) {
    delete nextOverrides[provider];
  }

  return Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined;
}

function normalizeMetadataGeneration<
  T extends { metadataGeneration?: { providers?: unknown[]; instructions?: string } },
>(config: T): T {
  const metadataGeneration = config.metadataGeneration;
  if (!metadataGeneration || metadataGeneration.instructions === undefined) return config;
  const trimmed = metadataGeneration.instructions.trim();
  const { instructions: _ignored, ...rest } = metadataGeneration;
  return {
    ...config,
    metadataGeneration: trimmed.length > 0 ? { ...rest, instructions: trimmed } : rest,
  };
}

// COMPAT(agentProfileSystemPrompt): added in v0.17.6, remove after 2027-06-01.
function foldProfileSystemPrompt(
  profile: AgentProfile,
  stored: AgentProfile | undefined,
  source: "stored" | "client write",
): AgentProfile {
  if (profile.systemPrompt === undefined) {
    return source === "client write" && stored?.systemPrompt
      ? { ...profile, systemPrompt: stored.systemPrompt }
      : profile;
  }
  const trimmed = profile.systemPrompt.trim();
  const { systemPrompt: _ignored, ...rest } = profile;
  return trimmed.length > 0 ? { ...rest, systemPrompt: trimmed } : rest;
}

function foldConfigProfiles<T extends { agentProfiles?: AgentProfile[] }>(input: {
  config: T;
  providers: Record<string, ProviderOverride> | undefined;
  source: "stored" | "client write";
  held?: AgentProfile[];
}): T {
  const { config, providers, source, held = [] } = input;
  if (!config.agentProfiles) return config;
  const convert = (provider: string, options: Record<string, unknown> | undefined) =>
    convertLegacyOptions({
      provider: resolveAdapter({ provider, extendsOf: (id) => providers?.[id]?.extends }),
      options,
    });
  const identity = (_provider: string, options: Record<string, unknown> | undefined) => options;
  const foldWith = (profile: AgentProfile, convertWith: typeof convert) => {
    const stored = held.find((candidate) => candidate.id === profile.id);
    const folded = foldProfileFeatureValues<
      Pick<AgentProfile, "provider" | "options" | "featureValues">
    >({ profile, stored, source, convert: convertWith });
    const { providerOptions, ...converted } = convertLegacyClaudeUltracode(
      { ...folded, thinkingOptionId: profile.thinkingOptionId, providerOptions: folded.options },
      resolveAdapter({ provider: profile.provider, extendsOf: (id) => providers?.[id]?.extends }),
    );
    return foldProfileSystemPrompt(
      { ...(converted as AgentProfile), options: providerOptions },
      stored,
      source,
    );
  };
  return {
    ...config,
    agentProfiles: config.agentProfiles.map((profile) => {
      if (source === "client write") return foldWith(profile, convert);
      try {
        return foldWith(profile, convert);
      } catch {
        return foldWith(profile, identity);
      }
    }),
  };
}

export function toWireDaemonConfig(config: MutableDaemonConfig): MutableDaemonConfig {
  if (!config.agentProfiles) return config;
  return { ...config, agentProfiles: config.agentProfiles.map(withLegacyProfileFeatureValues) };
}

function getValueAtPath(config: MutableDaemonConfig, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((value, segment) => (isRecord(value) ? value[segment] : undefined), config);
}

function isEqualValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function getLocalInterfaceAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .map((address) => address.address);
}

export function validateLocalRelayListenAddress(
  listen: string,
  localAddresses: readonly string[] = getLocalInterfaceAddresses(),
): void {
  const { host } = parseHostPort(listen);
  if (host === "0.0.0.0" || host === "::" || isIP(host) === 0) return;

  const normalizedHost = host.split("%", 1)[0]!;
  const normalizedAddresses = new Set(localAddresses.map((address) => address.split("%", 1)[0]!));
  if (normalizedAddresses.has(normalizedHost)) return;

  const availableAddresses = Array.from(normalizedAddresses)
    .filter((address) => isIP(address) !== 0)
    .sort()
    .join(", ");
  throw new Error(
    `LAN Relay listen IP ${host} is not assigned to this machine. Use 0.0.0.0 to listen on all interfaces${
      availableAddresses ? `, or choose a local IP: ${availableAddresses}` : ""
    }.`,
  );
}

const RELOADABLE_PATHS = [
  "daemon.relay.enabled",
  "daemon.relay.requireProtectedSecurity",
  "daemon.mcp.enabled",
  "daemon.mcp.injectIntoAgents",
  "daemon.browserTools.enabled",
  "daemon.tools.enabled",
  "daemon.tools.groups.orchestration",
  "daemon.tools.groups.schedules",
  "daemon.tools.groups.changeRequests",
  "daemon.tools.groups.browser",
  "daemon.usage.enabled",
  "daemon.externalProxy.enabled",
  "daemon.externalProxy.captureHttpsPaths",
  "daemon.externalProxy.httpsControlLevel",
  "daemon.externalProxy.httpsDomainOnlyTargets",
  "daemon.externalProxy.rules",
  "daemon.toolAudit",
  "daemon.agentHooks",
  "daemon.clientAccess.requireApproval",
  "daemon.projectIndexing.updateIntervalMinutes",
  "daemon.knowledge",
  "daemon.instructionTemplates",
  "daemon.hostnames",
  "daemon.cors.allowedOrigins",
  "daemon.trustedProxies",
  "daemon.git.maxProcessesPerSecond",
  "daemon.git.maxProcessConcurrency",
  "daemon.autoArchiveAfterMerge",
  "daemon.enableTerminalAgentHooks",
  "daemon.appendSystemPrompt",
  "daemon.terminalProfiles",
  "daemon.modelScenarios",
  "daemon.arkConnections",
  "daemon.agentProfiles",
  "app.baseUrl",
  "agents.providers",
  "agents.idleRuntimeCleanup",
  "agents.resumeOnStartup",
  "agents.resumePrompt",
  "agents.catalogRefreshTimeoutMs",
  "agents.metadataGeneration",
  "agents.skills.selection",
  "agents.skills.syncToAgents",
  "pluginsEnabled",
] as const;

const PERSISTED_TO_MUTABLE_PATH = new Map<string, string>([
  ["daemon.relay.enabled", "relay.enabled"],
  ["daemon.relay.requireProtectedSecurity", "relay.requireProtectedSecurity"],
  ["daemon.mcp.enabled", "mcp.enabled"],
  ["daemon.mcp.injectIntoAgents", "mcp.injectIntoAgents"],
  ["daemon.browserTools.enabled", "browserTools.enabled"],
  ["daemon.tools.enabled", "tools.enabled"],
  ["daemon.tools.groups.orchestration", "tools.groups.orchestration"],
  ["daemon.tools.groups.schedules", "tools.groups.schedules"],
  ["daemon.tools.groups.changeRequests", "tools.groups.changeRequests"],
  ["daemon.tools.groups.browser", "tools.groups.browser"],
  ["daemon.usage.enabled", "usage.enabled"],
  ["daemon.externalProxy.enabled", "externalProxy.enabled"],
  ["daemon.externalProxy.captureHttpsPaths", "externalProxy.captureHttpsPaths"],
  ["daemon.externalProxy.httpsControlLevel", "externalProxy.httpsControlLevel"],
  ["daemon.externalProxy.httpsDomainOnlyTargets", "externalProxy.httpsDomainOnlyTargets"],
  ["daemon.externalProxy.rules", "externalProxy.rules"],
  ["daemon.toolAudit", "toolAudit"],
  ["daemon.agentHooks", "agentHooks"],
  ["daemon.clientAccess.requireApproval", "clientAccess.requireApproval"],
  ["daemon.projectIndexing.updateIntervalMinutes", "projectIndexing.updateIntervalMinutes"],
  ["daemon.knowledge", "knowledge"],
  ["daemon.instructionTemplates", "instructionTemplates"],
  ["daemon.hostnames", "hostnames"],
  ["daemon.cors.allowedOrigins", "cors.allowedOrigins"],
  ["daemon.trustedProxies", "trustedProxies"],
  ["daemon.git.maxProcessesPerSecond", "git.maxProcessesPerSecond"],
  ["daemon.git.maxProcessConcurrency", "git.maxProcessConcurrency"],
  ["daemon.autoArchiveAfterMerge", "autoArchiveAfterMerge"],
  ["daemon.enableTerminalAgentHooks", "enableTerminalAgentHooks"],
  ["daemon.appendSystemPrompt", "appendSystemPrompt"],
  ["daemon.terminalProfiles", "terminalProfiles"],
  ["daemon.modelScenarios", "modelScenarios"],
  ["daemon.arkConnections", "arkConnections"],
  ["daemon.agentProfiles", "agentProfiles"],
  ["app.baseUrl", "app.baseUrl"],
  ["agents.providers", "providers"],
  ["agents.idleRuntimeCleanup", "idleRuntimeCleanup"],
  ["agents.resumeOnStartup", "resumeOnStartup"],
  ["agents.resumePrompt", "resumePrompt"],
  ["agents.catalogRefreshTimeoutMs", "catalogRefreshTimeoutMs"],
  ["agents.metadataGeneration", "metadataGeneration"],
  ["agents.skills.selection", "skills.selection"],
  ["agents.skills.syncToAgents", "skills.syncToAgents"],
  ["pluginsEnabled", "pluginsEnabled"],
]);

// COMPAT(legacyToolsConfig): report only the alias changed on disk.
const ALIASED_TOOL_RELOAD_PATHS = new Set<string>([
  "daemon.mcp.enabled",
  "daemon.mcp.injectIntoAgents",
  "daemon.browserTools.enabled",
  "daemon.tools.enabled",
  "daemon.tools.groups.browser",
]);

function pathBelongsTo(path: string, owner: string): boolean {
  return path === owner || path.startsWith(`${owner}.`);
}

function diffPaths(previous: unknown, next: unknown, prefix = ""): string[] {
  if (isEqualValue(previous, next)) return [];
  if (!isRecord(previous) || !isRecord(next)) {
    if (isRecord(previous)) return leafPaths(previous, prefix);
    if (isRecord(next)) return leafPaths(next, prefix);
    return prefix ? [prefix] : [];
  }

  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  return Array.from(keys).flatMap((key) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return diffPaths(previous[key], next[key], path);
  });
}

function leafPaths(record: Record<string, unknown>, prefix: string): string[] {
  return Object.entries(record).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return isRecord(value) ? leafPaths(value, path) : [path];
  });
}

function compactOwnedPaths(paths: readonly string[], owners: readonly string[]): string[] {
  const compacted = new Set<string>();
  for (const path of paths) {
    const owner = owners.find((candidate) => pathBelongsTo(path, candidate));
    compacted.add(owner ?? path);
  }
  return Array.from(compacted).sort();
}

// This is intentionally an explicit allowlist so newly added mutable fields cannot
// become reloadable or persisted by accident.
// oxlint-disable-next-line complexity
function pickSupportedPatchFields(patch: MutableDaemonConfigPatch): SupportedMutableConfigPatch {
  return {
    ...(patch.relay !== undefined ? { relay: patch.relay } : {}),
    ...(patch.mcp?.injectIntoAgents !== undefined
      ? { mcp: { injectIntoAgents: patch.mcp.injectIntoAgents } }
      : {}),
    ...(patch.browserTools?.enabled !== undefined
      ? { browserTools: { enabled: patch.browserTools.enabled } }
      : {}),
    ...pickToolsPatch(patch.tools),
    ...(patch.usage !== undefined ? { usage: patch.usage } : {}),
    ...(patch.externalProxy !== undefined ? { externalProxy: patch.externalProxy } : {}),
    ...(patch.toolAudit !== undefined ? { toolAudit: patch.toolAudit } : {}),
    ...(patch.agentHooks !== undefined ? { agentHooks: patch.agentHooks } : {}),
    ...(patch.clientAccess !== undefined ? { clientAccess: patch.clientAccess } : {}),
    ...(patch.projectIndexing !== undefined ? { projectIndexing: patch.projectIndexing } : {}),
    ...(patch.knowledge !== undefined ? { knowledge: patch.knowledge } : {}),
    ...(patch.instructionTemplates !== undefined
      ? { instructionTemplates: patch.instructionTemplates }
      : {}),
    ...(patch.providers !== undefined ? { providers: patch.providers } : {}),
    ...(patch.removeProviders !== undefined ? { removeProviders: patch.removeProviders } : {}),
    ...pickMetadataGenerationPatch(patch.metadataGeneration),
    ...(patch.autoArchiveAfterMerge !== undefined
      ? { autoArchiveAfterMerge: patch.autoArchiveAfterMerge }
      : {}),
    ...(patch.enableTerminalAgentHooks !== undefined
      ? { enableTerminalAgentHooks: patch.enableTerminalAgentHooks }
      : {}),
    ...(patch.resumeOnStartup !== undefined ? { resumeOnStartup: patch.resumeOnStartup } : {}),
    ...(patch.resumePrompt !== undefined ? { resumePrompt: patch.resumePrompt } : {}),
    ...(patch.idleRuntimeCleanup !== undefined
      ? { idleRuntimeCleanup: patch.idleRuntimeCleanup }
      : {}),
    ...(patch.appendSystemPrompt !== undefined
      ? { appendSystemPrompt: patch.appendSystemPrompt }
      : {}),
    ...(patch.terminalProfiles !== undefined ? { terminalProfiles: patch.terminalProfiles } : {}),
    ...(patch.modelScenarios !== undefined ? { modelScenarios: patch.modelScenarios } : {}),
    ...(patch.arkConnections !== undefined ? { arkConnections: patch.arkConnections } : {}),
    ...(patch.removeArkConnections !== undefined
      ? { removeArkConnections: patch.removeArkConnections }
      : {}),
    ...(patch.agentProfiles !== undefined ? { agentProfiles: patch.agentProfiles } : {}),
    ...(patch.skills !== undefined ? { skills: patch.skills } : {}),
    ...(patch.pluginsEnabled !== undefined ? { pluginsEnabled: patch.pluginsEnabled } : {}),
    ...(patch.plugins !== undefined ? { plugins: patch.plugins } : {}),
    ...(patch.features !== undefined ? { features: patch.features } : {}),
  };
}

function pickMetadataGenerationPatch(
  value: MutableDaemonConfigPatch["metadataGeneration"],
): Pick<SupportedMutableConfigPatch, "metadataGeneration"> {
  const picked = {
    ...(value?.providers !== undefined ? { providers: value.providers } : {}),
    ...(value?.instructions !== undefined ? { instructions: value.instructions } : {}),
  };
  return Object.keys(picked).length > 0 ? { metadataGeneration: picked } : {};
}

function pickToolsPatch(
  tools: MutableDaemonConfigPatch["tools"],
): Pick<SupportedMutableConfigPatch, "tools"> {
  if (!tools) return {};
  const groups = {
    ...(tools.groups?.orchestration !== undefined
      ? { orchestration: tools.groups.orchestration }
      : {}),
    ...(tools.groups?.schedules !== undefined ? { schedules: tools.groups.schedules } : {}),
    ...(tools.groups?.changeRequests !== undefined
      ? { changeRequests: tools.groups.changeRequests }
      : {}),
    ...(tools.groups?.browser !== undefined ? { browser: tools.groups.browser } : {}),
  };
  const picked = {
    ...(tools.enabled !== undefined ? { enabled: tools.enabled } : {}),
    ...(Object.keys(groups).length > 0 ? { groups } : {}),
  };
  return Object.keys(picked).length > 0 ? { tools: picked } : {};
}

function syncToolsConfigOnMerged(
  merged: MutableDaemonConfig,
  current: MutableDaemonConfig,
  patch: Pick<SupportedMutableConfigPatch, "tools" | "mcp" | "browserTools">,
): void {
  if (
    patch.tools === undefined &&
    patch.mcp?.injectIntoAgents === undefined &&
    patch.browserTools?.enabled === undefined
  )
    return;
  const currentTools = resolveDaemonToolsFromMutableConfig(current);
  const nextTools = {
    enabled: patch.tools?.enabled ?? patch.mcp?.injectIntoAgents ?? currentTools.enabled,
    groups: mergePatchedToolGroups(currentTools.groups, patch),
  };
  merged.tools = nextTools;
  merged.mcp = { ...merged.mcp, injectIntoAgents: nextTools.enabled };
  merged.browserTools = { ...merged.browserTools, enabled: nextTools.groups.browser };
}

function mergePatchedToolGroups(
  current: ReturnType<typeof resolveDaemonToolsFromMutableConfig>["groups"],
  patch: Pick<SupportedMutableConfigPatch, "tools" | "browserTools">,
) {
  const groups = patch.tools?.groups;
  return {
    orchestration: groups?.orchestration ?? current.orchestration,
    schedules: groups?.schedules ?? current.schedules,
    changeRequests: groups?.changeRequests ?? current.changeRequests,
    browser: groups?.browser ?? patch.browserTools?.enabled ?? current.browser,
  };
}

function mergeToolsDaemonPatch(
  next: NonNullable<PersistedConfig["daemon"]>,
  patch: Pick<SupportedMutableConfigPatch, "tools" | "mcp" | "browserTools">,
): void {
  if (patch.tools !== undefined) {
    next.tools = {
      ...next.tools,
      ...(patch.tools.enabled !== undefined ? { enabled: patch.tools.enabled } : {}),
      ...(patch.tools.groups ? { groups: { ...next.tools?.groups, ...patch.tools.groups } } : {}),
    };
  }
  if (patch.mcp?.injectIntoAgents !== undefined) {
    next.mcp = { ...next.mcp, injectIntoAgents: patch.mcp.injectIntoAgents };
    if (patch.tools?.enabled === undefined && next.tools !== undefined) {
      next.tools = { ...next.tools, enabled: patch.mcp.injectIntoAgents };
    }
  }
  if (patch.browserTools?.enabled !== undefined) {
    next.browserTools = { ...next.browserTools, enabled: patch.browserTools.enabled };
    if (patch.tools?.groups?.browser === undefined && next.tools?.groups?.browser !== undefined) {
      next.tools = {
        ...next.tools,
        groups: { ...next.tools.groups, browser: patch.browserTools.enabled },
      };
    }
  }
}

export function applyMutableProviderConfigToOverrides(
  baseOverrides: Record<string, ProviderOverride> | undefined,
  mutableProviders: MutableDaemonConfig["providers"] | undefined,
): Record<string, ProviderOverride> | undefined {
  if (!baseOverrides && (!mutableProviders || Object.keys(mutableProviders).length === 0)) {
    return undefined;
  }

  const nextOverrides: Record<string, ProviderOverride> = { ...baseOverrides };
  for (const [providerId, providerConfig] of Object.entries(mutableProviders ?? {})) {
    const previousOverride = nextOverrides[providerId];
    const parsedOverride = ProviderOverrideSchema.strip().parse(providerConfig);
    nextOverrides[providerId] = withNormalizedShownModels({
      ...previousOverride,
      ...parsedOverride,
      ...(parsedOverride.modelLabels
        ? { modelLabels: { ...previousOverride?.modelLabels, ...parsedOverride.modelLabels } }
        : {}),
      ...(parsedOverride.paseoTools
        ? { paseoTools: { ...previousOverride?.paseoTools, ...parsedOverride.paseoTools } }
        : {}),
    });
  }

  return nextOverrides;
}

function withNormalizedShownModels<
  T extends {
    shownModels?: string[];
    enabled?: boolean;
    models?: unknown[];
    env?: Record<string, string>;
    command?: string[];
    extends?: string;
  },
>(provider: T): T {
  if (
    provider.enabled === false &&
    provider.models?.length === 0 &&
    provider.env?.PASEO_ARK_CONNECTION_ID
  ) {
    provider = { ...provider };
    delete provider.command;
    if (provider.extends === "acp") delete provider.extends;
  }
  if (provider.shownModels === undefined) return provider;
  const { shownModels, ...rest } = provider;
  const unique = [...new Set(shownModels)];
  return (unique.length > 0 ? { ...rest, shownModels: unique } : rest) as T;
}

function withNormalizedProvidersShownModels(
  providers: MutableDaemonConfig["providers"],
): MutableDaemonConfig["providers"] {
  return Object.fromEntries(
    Object.entries(providers).map(([id, provider]) => [id, withNormalizedShownModels(provider)]),
  );
}

export interface DaemonPasswordReloadOwner {
  reloadFromPersisted(persistedHash: string | undefined): { changed: boolean };
}

export class DaemonConfigStore {
  private mutations: Promise<unknown> = Promise.resolve();
  private current: MutableDaemonConfig;
  private readonly paseoHome: string;
  private readonly logger: LoggerLike | undefined;
  private readonly changeListeners = new Set<ConfigListener>();
  private readonly applyListeners = new Set<ConfigApplyListener>();
  private externalProxyTransitionHandler?: (enabled: boolean) => Promise<void>;
  private externalProxyTransition: Promise<void> | null = null;
  private readonly fieldChangeHandlers = new Map<string, Set<FieldChangeHandler>>();
  private readonly relayEnabledMutable: boolean;
  private readonly externalProxyAvailable: boolean;
  private readonly httpsPathCaptureAvailable: boolean;
  private readonly retainExternalProxyOnUnavailable: boolean;
  private readonly reloadSource: DaemonConfigReloadSource | undefined;
  private readonly startupPersisted: PersistedConfig;
  private readonly speechOwner: SpeechSettingsOwner | undefined;
  private passwordOwner?: DaemonPasswordReloadOwner;
  private listeners?: ReturnType<typeof createDaemonListeners>;
  private lastKnownPersisted: PersistedConfig;

  constructor(
    paseoHome: string,
    initial: MutableDaemonConfig,
    logger?: LoggerLike,
    options: {
      relayEnabledMutable?: boolean;
      externalProxyAvailable?: boolean;
      httpsPathCaptureAvailable?: boolean;
      retainExternalProxyOnUnavailable?: boolean;
      reloadSource?: DaemonConfigReloadSource;
      startupPersisted?: PersistedConfig;
      speech?: SpeechSettingsOwner;
    } = {},
  ) {
    this.paseoHome = paseoHome;
    this.logger = getLogger(logger);
    this.speechOwner = options.speech;
    this.startupPersisted = options.startupPersisted ?? loadPersistedConfig(paseoHome, this.logger);
    this.lastKnownPersisted = this.startupPersisted;
    const parsedInitial = MutableDaemonConfigSchema.parse({
      ...foldConfigProfiles({ config: initial, providers: initial.providers, source: "stored" }),
      relay: initial.relay ?? { enabled: true },
      ...this.readSpeech(this.startupPersisted),
    });
    this.externalProxyAvailable = options.externalProxyAvailable ?? false;
    this.httpsPathCaptureAvailable = options.httpsPathCaptureAvailable ?? false;
    this.retainExternalProxyOnUnavailable = options.retainExternalProxyOnUnavailable ?? false;
    this.current = this.applyExternalProxyAvailability(parsedInitial);
    this.relayEnabledMutable = options.relayEnabledMutable ?? true;
    this.reloadSource = options.reloadSource;
  }

  public get(): MutableDaemonConfig {
    return this.current;
  }

  private applyExternalProxyAvailability(config: MutableDaemonConfig): MutableDaemonConfig {
    if (this.httpsPathCaptureAvailable) config.externalProxy.httpsControlLevel ??= "weak";
    return this.externalProxyAvailable ||
      this.retainExternalProxyOnUnavailable ||
      config.externalProxy.enabled === false
      ? config
      : { ...config, externalProxy: { ...config.externalProxy, enabled: false } };
  }

  public setExternalProxyTransitionHandler(handler: (enabled: boolean) => Promise<void>): void {
    this.externalProxyTransitionHandler = handler;
  }

  public getExternalProxyTransition(): Promise<void> | null {
    return this.externalProxyTransition;
  }

  public async patchAndWaitForRuntime(
    partial:
      | MutableDaemonConfigPatch
      | ((current: MutableDaemonConfig) => MutableDaemonConfigPatch),
  ): Promise<MutableDaemonConfig> {
    return this.enqueue(async () => {
      const patch = typeof partial === "function" ? partial(this.current) : partial;
      const config = await this.applyPatch(patch);
      if (patch.externalProxy !== undefined && this.externalProxyTransition) {
        await this.externalProxyTransition;
        return this.current;
      }
      return config;
    });
  }

  public async reloadAndWaitForRuntime(): Promise<DaemonConfigReloadResult> {
    return this.enqueue(async () => {
      const result = await this.reloadPersisted();
      await this.externalProxyTransition;
      return result;
    });
  }

  public patch(
    partial:
      | MutableDaemonConfigPatch
      | ((
          current: MutableDaemonConfig,
        ) => MutableDaemonConfigPatch | Promise<MutableDaemonConfigPatch>),
    validatePersisted?: (persisted: PersistedConfig) => void,
    transaction?: { rollback(): Promise<void>; commit(): Promise<void> },
  ): Promise<MutableDaemonConfig> {
    return this.enqueue(async () => {
      let config: MutableDaemonConfig;
      try {
        config = await this.applyPatch(
          typeof partial === "function" ? await partial(this.current) : partial,
          validatePersisted,
        );
      } catch (error) {
        await transaction?.rollback();
        throw error;
      }
      await transaction?.commit();
      return config;
    });
  }

  private async applyPatch(
    partial: MutableDaemonConfigPatch,
    validatePersisted?: (persisted: PersistedConfig) => void,
  ): Promise<MutableDaemonConfig> {
    const parsedPatch = pickSupportedPatchFields(MutableDaemonConfigPatchSchema.parse(partial));
    if (parsedPatch.externalProxy?.enabled === true && !this.externalProxyAvailable) {
      throw new Error(
        this.retainExternalProxyOnUnavailable
          ? "当前 Host 没有可用的外部代理网络隔离能力"
          : "外部代理仅支持 Debian 或 VE Linux 服务器",
      );
    }
    if (parsedPatch.externalProxy?.captureHttpsPaths === true && !this.httpsPathCaptureAvailable) {
      throw new Error("当前 Host 不支持 HTTPS 路径采集");
    }
    if (
      (parsedPatch.externalProxy?.httpsControlLevel !== undefined ||
        parsedPatch.externalProxy?.httpsDomainOnlyTargets !== undefined) &&
      !this.httpsPathCaptureAvailable
    ) {
      throw new Error("当前 Host 不支持 HTTPS 管控级别");
    }
    if (parsedPatch.relay?.enabled !== undefined && !this.relayEnabledMutable) {
      throw new Error(
        "Relay is controlled by a daemon launch override. Remove PASEO_RELAY_ENABLED or the relay CLI flag before changing it here.",
      );
    }
    if (parsedPatch.relay !== undefined) {
      parsedPatch.relay = normalizeMutableRelayPatch(this.current.relay, parsedPatch.relay);
    }
    return this.applySupportedPatch(parsedPatch, validatePersisted);
  }

  public setAgentSkillSelection(selection: AgentSkillSelection): Promise<MutableDaemonConfig> {
    return this.enqueue(() => this.applySupportedPatch({ skills: { selection } }));
  }

  private foldPatchProfiles<
    T extends {
      agentProfiles?: AgentProfile[];
      providers?: Record<string, ProviderOverride>;
    },
  >(patch: T): T {
    return foldConfigProfiles({
      config: patch,
      providers: deepMerge(this.current.providers, patch.providers ?? {}),
      source: "client write",
      held: this.current.agentProfiles,
    });
  }

  private validateLocalRelayPatch(
    patch: MutableDaemonConfigPatch["relay"],
    next: MutableDaemonConfig,
  ): void {
    if (patch?.local?.listen !== undefined || patch?.local?.enabled === true) {
      validateLocalRelayListenAddress(next.relay.local.listen);
    }
  }

  private async applySupportedPatch(
    parsedPatch: SupportedMutableConfigPatch,
    validatePersisted?: (persisted: PersistedConfig) => void,
  ): Promise<MutableDaemonConfig> {
    const { removeProviders = [], ...submittedPatch } = parsedPatch;
    const patch = this.foldPatchProfiles({
      ...submittedPatch,
      providers: resolveProviderModelManagementPatch(
        this.current.providers,
        submittedPatch.providers,
      ),
    });
    const { features: speechPatch, ...configPatch } = patch;
    const removedProviders = Array.from(new Set(removeProviders));
    const merged = deepMerge(this.current, configPatch);
    merged.arkConnections = mergeArkConnections(this.current.arkConnections, patch);
    merged.providers = withNormalizedProvidersShownModels(merged.providers);
    syncToolsConfigOnMerged(merged, this.current, patch);
    if (speechPatch !== undefined) Object.assign(merged, this.readPatchedSpeech(speechPatch));
    if (parsedPatch.skills !== undefined) {
      merged.skills = { ...this.current.skills, ...parsedPatch.skills };
    }
    if (parsedPatch.plugins !== undefined) merged.plugins = parsedPatch.plugins;
    const next = MutableDaemonConfigSchema.parse(
      normalizeMetadataGeneration(
        omitMetadataGenerationProvidersFromConfig(
          omitProvidersFromConfig(merged, removedProviders),
          removedProviders,
        ),
      ),
    );
    this.validateLocalRelayPatch(parsedPatch.relay, next);

    const configChanged = !isEqualValue(this.current, next);

    const profilesStaleOnDisk =
      patch.agentProfiles !== undefined &&
      !isEqualValue(patch.agentProfiles, this.lastKnownPersisted.daemon?.agentProfiles);
    if (
      !configChanged &&
      validatePersisted === undefined &&
      removedProviders.length === 0 &&
      (patch.removeArkConnections?.length ?? 0) === 0 &&
      speechPatch === undefined &&
      !profilesStaleOnDisk
    ) {
      return this.current;
    }

    const { previous: persistedBeforePatch, knownNext } = await this.persistConfig(
      patch,
      removedProviders,
      validatePersisted,
    );
    const speechChanged = this.speechPersistedChanged(this.lastKnownPersisted, knownNext);
    if (configChanged) {
      try {
        this.applyReplacement(next, { removedProviders });
      } catch (error) {
        await savePersistedConfigAsync(this.paseoHome, persistedBeforePatch, this.logger);
        throw error;
      }
    }
    this.lastKnownPersisted = knownNext;
    if (speechChanged) this.speechOwner?.apply(knownNext);

    return this.current;
  }

  private readSpeech(
    persisted: PersistedConfig,
  ): Pick<MutableDaemonConfig, "features" | "envOverrides"> {
    return this.speechOwner ? this.speechOwner.read(persisted) : {};
  }

  private readPatchedSpeech(
    patch: SpeechSettingsPatch,
  ): Pick<MutableDaemonConfig, "features" | "envOverrides"> {
    if (!this.speechOwner)
      throw new Error("Speech settings are unavailable for this daemon instance");
    return this.speechOwner.read(mergeSpeechSettingsPatch(this.lastKnownPersisted, patch));
  }

  private speechPersistedChanged(previous: PersistedConfig, next: PersistedConfig): boolean {
    return diffPaths(previous, next).some((path) =>
      SPEECH_PERSISTED_PATHS.some((owner) => pathBelongsTo(path, owner)),
    );
  }

  public attachListeners(listeners: ReturnType<typeof createDaemonListeners>): void {
    this.listeners = listeners;
  }

  public attachPasswordOwner(owner: DaemonPasswordReloadOwner): void {
    this.passwordOwner = owner;
  }

  public persistAuthPasswordHash(hash: string | null): Promise<void> {
    return this.enqueue(async () => {
      const persisted = await loadPersistedConfigAsync(this.paseoHome, this.logger);
      const next = applyAuthPasswordHashToPersisted(persisted, hash);
      const knownNext = applyAuthPasswordHashToPersisted(this.lastKnownPersisted, hash);
      await savePersistedConfigAsync(this.paseoHome, next, this.logger);
      this.lastKnownPersisted = knownNext;
    });
  }

  public setTailscaleEnabled(
    enabled: boolean,
    localEndpoint: string | undefined,
    confirmed: boolean,
  ) {
    return this.enqueue(async () => {
      const listeners = this.listeners;
      if (!listeners) throw new Error("Tailscale is unavailable");
      const persisted = await loadPersistedConfigAsync(this.paseoHome, this.logger);
      const change = listeners.prepareTailscaleChange(
        persisted.daemon?.listen,
        enabled,
        localEndpoint,
        confirmed,
      );
      if (change.confirmationRequired) {
        return { confirmationRequired: true, ...listeners.status(localEndpoint) };
      }
      await savePersistedConfigAsync(
        this.paseoHome,
        {
          ...persisted,
          daemon: { ...persisted.daemon, listen: change.listen },
        },
        this.logger,
      );
      await change.apply();
      return { confirmationRequired: false, ...listeners.status(localEndpoint) };
    });
  }

  public reload(): Promise<DaemonConfigReloadResult> {
    return this.enqueue(() => this.reloadPersisted());
  }

  private async reloadPersisted(): Promise<DaemonConfigReloadResult> {
    if (!this.reloadSource) {
      throw new Error("Daemon config reload is unavailable for this daemon instance");
    }

    const persisted = await loadPersistedConfigAsync(this.paseoHome, this.logger);
    const resolved = this.reloadSource.resolve(persisted);
    // Plugin source changes require the plugin lifecycle operation or a daemon
    // restart. The global switch is independently reloadable.
    const parsedDesired = MutableDaemonConfigSchema.parse({
      ...foldConfigProfiles({
        config: resolved.mutable,
        providers: resolved.mutable.providers,
        source: "stored",
      }),
      plugins: this.current.plugins,
      ...this.readSpeech(persisted),
    });
    const desired = this.applyExternalProxyAvailability(parsedDesired);
    const changedSinceLastApply = diffPaths(this.lastKnownPersisted, persisted);
    const overrideControlledPaths = compactOwnedPaths(
      changedSinceLastApply.filter((path) =>
        resolved.overrideControlledPaths.some((owner) => pathBelongsTo(path, owner)),
      ),
      resolved.overrideControlledPaths,
    );
    const appliedPaths: string[] = RELOADABLE_PATHS.filter((persistedPath) => {
      if (resolved.overrideControlledPaths.some((owner) => pathBelongsTo(persistedPath, owner))) {
        return false;
      }
      if (
        ALIASED_TOOL_RELOAD_PATHS.has(persistedPath) &&
        !changedSinceLastApply.some((path) => pathBelongsTo(path, persistedPath))
      )
        return false;
      const mutablePath = PERSISTED_TO_MUTABLE_PATH.get(persistedPath);
      return (
        mutablePath !== undefined &&
        !isEqualValue(
          getValueAtPath(this.current, mutablePath),
          getValueAtPath(desired, mutablePath),
        )
      );
    });
    const listenChange = await this.listeners?.apply(resolved.listen ?? persisted.daemon?.listen);
    if (listenChange?.applied) appliedPaths.push("daemon.listen");
    const passwordOverrideControlled = resolved.overrideControlledPaths.some((owner) =>
      pathBelongsTo("daemon.auth.password", owner),
    );
    const passwordChange =
      this.passwordOwner && !passwordOverrideControlled
        ? this.passwordOwner.reloadFromPersisted(persisted.daemon?.auth?.password)
        : null;
    if (passwordChange?.changed) appliedPaths.push("daemon.auth.password");
    const restartRequiredPaths = compactOwnedPaths(
      diffPaths(this.startupPersisted, persisted).filter((path) => {
        if (path === "daemon.listen" && listenChange) return false;
        if (this.passwordOwner && pathBelongsTo(path, "daemon.auth.password")) return false;
        if (path === "$schema" || path === "version") return false;
        if (RELOADABLE_PATHS.some((owner) => pathBelongsTo(path, owner))) return false;
        if (this.speechOwner && SPEECH_PERSISTED_PATHS.some((owner) => pathBelongsTo(path, owner)))
          return false;
        return !resolved.overrideControlledPaths.some((owner) => pathBelongsTo(path, owner));
      }),
      [],
    );
    if (listenChange?.restartRequired) {
      restartRequiredPaths.push("daemon.listen");
      restartRequiredPaths.sort();
    }

    const removedProviders = Object.keys(this.current.providers).filter(
      (provider) => !(provider in desired.providers),
    );
    const speechChanged = this.speechPersistedChanged(this.lastKnownPersisted, persisted);
    this.applyReplacement(desired, { removedProviders });
    this.lastKnownPersisted = persisted;
    if (speechChanged && this.speechOwner) {
      this.speechOwner.apply(persisted);
      appliedPaths.push(
        ...SPEECH_PERSISTED_PATHS.filter((owner) =>
          changedSinceLastApply.some((path) => pathBelongsTo(path, owner)),
        ),
      );
    }

    return {
      appliedPaths: [...appliedPaths].sort(),
      restartRequiredPaths,
      overrideControlledPaths,
    };
  }

  private applyReplacement(
    next: MutableDaemonConfig,
    changeDetails: DaemonConfigChangeDetails,
  ): void {
    const changedFieldPaths = Array.from(this.fieldChangeHandlers.keys()).filter((path) => {
      return !isEqualValue(getValueAtPath(this.current, path), getValueAtPath(next, path));
    });
    if (isEqualValue(this.current, next) && changeDetails.removedProviders.length === 0) return;

    const previous = this.current;
    const appliedFieldChanges: AppliedFieldChange[] = [];
    const applyRollbacks: ConfigApplyRollback[] = [];
    this.current = next;
    try {
      for (const path of changedFieldPaths) {
        const handlers = this.fieldChangeHandlers.get(path);
        if (!handlers) {
          continue;
        }
        const value = getValueAtPath(next, path);
        const previousValue = getValueAtPath(previous, path);
        for (const handler of handlers) {
          appliedFieldChanges.push({ handler, previousValue });
          handler(value);
        }
      }
      for (const listener of this.applyListeners) {
        applyRollbacks.push(listener(next, previous, changeDetails));
      }
    } catch (error) {
      this.current = previous;
      const rollbackErrors: unknown[] = [];
      for (const rollback of applyRollbacks.toReversed()) {
        try {
          rollback();
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      for (const change of appliedFieldChanges.toReversed()) {
        try {
          change.handler(change.previousValue);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length > 0) {
        const rollbackFailure = new Error(
          "Daemon config apply failed and one or more live owners could not roll back",
          { cause: error },
        );
        Object.assign(rollbackFailure, { rollbackErrors });
        throw rollbackFailure;
      }
      throw error;
    }

    if (
      previous.externalProxy.enabled !== next.externalProxy.enabled &&
      this.externalProxyTransitionHandler
    ) {
      let transition: Promise<void>;
      try {
        transition = this.externalProxyTransitionHandler(next.externalProxy.enabled);
      } catch (error) {
        transition = Promise.reject(error);
      }
      this.externalProxyTransition = transition;
      // The policy takes effect immediately. A failed teardown stays visible to
      // subsequent save/reload callers until the runtime can confirm completion.
      void transition.then(
        () => {
          if (this.externalProxyTransition === transition) this.externalProxyTransition = null;
          return undefined;
        },
        (error) => this.logger?.info({ error }, "Host network policy transition failed"),
      );
    }
    for (const listener of this.changeListeners) {
      try {
        listener(next, changeDetails);
      } catch (error) {
        this.logger?.info({ error }, "Daemon config change notification failed");
      }
    }
  }

  public onFieldChange(path: string, handler: FieldChangeHandler): () => void {
    const handlers = this.fieldChangeHandlers.get(path) ?? new Set<FieldChangeHandler>();
    handlers.add(handler);
    this.fieldChangeHandlers.set(path, handlers);

    return () => {
      const currentHandlers = this.fieldChangeHandlers.get(path);
      if (!currentHandlers) {
        return;
      }
      currentHandlers.delete(handler);
      if (currentHandlers.size === 0) {
        this.fieldChangeHandlers.delete(path);
      }
    };
  }

  public onChange(listener: ConfigListener): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  public onApply(listener: ConfigApplyListener): () => void {
    // A live owner must either throw before changing its state or return a
    // rollback that restores the previous config. Notifications belong in
    // onChange so they run only after every live owner commits.
    this.applyListeners.add(listener);
    return () => {
      this.applyListeners.delete(listener);
    };
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(operation);
    this.mutations = result.catch(() => {});
    return result;
  }

  public readServicePorts(): Promise<NonNullable<PersistedConfig["worktrees"]>["servicePorts"]> {
    return this.enqueue(
      async () =>
        (await loadPersistedConfigAsync(this.paseoHome, this.logger)).worktrees?.servicePorts,
    );
  }

  private async persistConfig(
    patch: Omit<SupportedMutableConfigPatch, "removeProviders">,
    removeProviders: readonly string[],
    validatePersisted?: (persisted: PersistedConfig) => void,
  ): Promise<{ previous: PersistedConfig; knownNext: PersistedConfig }> {
    const persisted = await loadPersistedConfigAsync(this.paseoHome, this.logger);
    validatePersisted?.(persisted);
    const merge = (source: PersistedConfig) =>
      mergeMutablePatchIntoPersistedConfig({
        persisted: source,
        patch,
        removeProviders,
        persistRelayEnabled: this.relayEnabledMutable,
        pluginsBeforePatch: this.current.plugins ?? {},
      });
    const nextPersisted = merge(persisted);
    const knownNext = merge(this.lastKnownPersisted);
    await savePersistedConfigAsync(this.paseoHome, nextPersisted, this.logger);
    return { previous: persisted, knownNext };
  }
}

function applyAuthPasswordHashToPersisted(
  persisted: PersistedConfig,
  hash: string | null,
): PersistedConfig {
  const daemon: NonNullable<PersistedConfig["daemon"]> = { ...persisted.daemon };
  if (hash !== null) daemon.auth = { ...daemon.auth, password: hash };
  else if (daemon.auth) {
    const { password: _removed, ...rest } = daemon.auth;
    if (Object.keys(rest).length > 0) daemon.auth = rest;
    else delete daemon.auth;
  }
  const { daemon: _previous, ...rest } = persisted;
  return Object.keys(daemon).length > 0 ? { ...rest, daemon } : rest;
}

function mergeMutablePatchIntoPersistedConfig(params: {
  persisted: PersistedConfig;
  patch: Omit<SupportedMutableConfigPatch, "removeProviders">;
  removeProviders: readonly string[];
  persistRelayEnabled: boolean;
  pluginsBeforePatch: NonNullable<MutableDaemonConfig["plugins"]>;
}): PersistedConfig {
  const { persisted, patch, removeProviders, persistRelayEnabled, pluginsBeforePatch } = params;
  const daemon = mergeMutableDaemonPatch(persisted.daemon, patch, persistRelayEnabled);
  const agents = mergeMutableAgentPatch(persisted.agents, patch, removeProviders);
  return {
    ...(patch.features ? mergeSpeechSettingsPatch(persisted, patch.features) : persisted),
    ...(patch.pluginsEnabled !== undefined ? { pluginsEnabled: patch.pluginsEnabled } : {}),
    ...(patch.plugins !== undefined
      ? {
          plugins: applyChangedPluginEntries({
            persisted: persisted.plugins,
            before: pluginsBeforePatch,
            after: patch.plugins,
          }),
        }
      : {}),
    ...(daemon ? { daemon } : { daemon: undefined }),
    ...(agents ? { agents } : { agents: undefined }),
  } as PersistedConfig;
}

function applyChangedPluginEntries(params: {
  persisted: PersistedConfig["plugins"];
  before: NonNullable<MutableDaemonConfig["plugins"]>;
  after: NonNullable<MutableDaemonConfig["plugins"]>;
}): NonNullable<MutableDaemonConfig["plugins"]> {
  const { persisted, before, after } = params;
  const next = { ...persisted };
  for (const [id, source] of Object.entries(after)) {
    if (!isEqualValue(before[id], source)) next[id] = source;
  }
  for (const id of Object.keys(before)) {
    if (!(id in after)) delete next[id];
  }
  return next;
}

function mergePersistedSkillsPatch(
  existingSkills: NonNullable<PersistedConfig["agents"]>["skills"],
  patchSkills: SupportedMutableConfigPatch["skills"],
): NonNullable<PersistedConfig["agents"]>["skills"] {
  const selection = patchSkills?.selection ?? existingSkills?.selection;
  const syncToAgents = patchSkills?.syncToAgents ?? existingSkills?.syncToAgents;
  if (selection === undefined && syncToAgents === undefined) return undefined;
  return {
    ...(selection !== undefined ? { selection } : {}),
    ...(syncToAgents !== undefined ? { syncToAgents } : {}),
  };
}

function mergeMutableAgentPatch(
  persistedAgents: PersistedConfig["agents"],
  patch: Omit<SupportedMutableConfigPatch, "removeProviders">,
  removeProviders: readonly string[],
): PersistedConfig["agents"] {
  if (
    patch.providers === undefined &&
    patch.metadataGeneration === undefined &&
    patch.skills === undefined &&
    patch.resumeOnStartup === undefined &&
    patch.resumePrompt === undefined &&
    patch.idleRuntimeCleanup === undefined &&
    removeProviders.length === 0
  ) {
    return persistedAgents;
  }

  const next = { ...persistedAgents } as Record<string, unknown>;
  const persistedProviderOverrides = omitProvidersFromOverrides(
    persistedAgents?.providers as Record<string, ProviderOverride> | undefined,
    removeProviders,
  );
  const providerOverrides = applyMutableProviderConfigToOverrides(
    persistedProviderOverrides,
    patch.providers,
  );
  if (providerOverrides) next["providers"] = providerOverrides;
  else delete next["providers"];

  const metadata = mergeMetadataGenerationPatch(
    persistedAgents?.metadataGeneration,
    patch.metadataGeneration,
    removeProviders,
  );
  if (metadata) next["metadataGeneration"] = metadata;
  else delete next["metadataGeneration"];

  const skills = mergePersistedSkillsPatch(persistedAgents?.skills, patch.skills);
  if (skills !== undefined) next["skills"] = skills;
  if (patch.resumeOnStartup !== undefined) next["resumeOnStartup"] = patch.resumeOnStartup;
  if (patch.resumePrompt !== undefined) next["resumePrompt"] = patch.resumePrompt;
  if (patch.idleRuntimeCleanup !== undefined) next["idleRuntimeCleanup"] = patch.idleRuntimeCleanup;

  return Object.keys(next).length > 0 ? (next as PersistedConfig["agents"]) : undefined;
}

// Keep each persisted daemon field explicit so partial reloads never overwrite
// unrelated configuration owned by another surface.
// oxlint-disable-next-line complexity
function mergeMutableDaemonPatch(
  persistedDaemon: PersistedConfig["daemon"],
  patch: Omit<SupportedMutableConfigPatch, "removeProviders">,
  persistRelayEnabled: boolean,
): PersistedConfig["daemon"] {
  const next = { ...persistedDaemon } as NonNullable<PersistedConfig["daemon"]>;
  if (patch.relay !== undefined) {
    const explicitEnabled = (patch.relay as { enabled?: unknown }).enabled;
    const relayEnabled =
      typeof explicitEnabled === "boolean"
        ? explicitEnabled
        : (patch.relay.endpoints?.length ?? 0) > 0 || patch.relay.local?.enabled === true;
    next.relay = {
      ...next.relay,
      ...(persistRelayEnabled ? { enabled: relayEnabled } : {}),
      ...(patch.relay.endpoints !== undefined ? { endpoints: patch.relay.endpoints } : {}),
      ...(patch.relay.local !== undefined
        ? { local: { ...next.relay?.local, ...patch.relay.local } }
        : {}),
      ...(patch.relay.requireProtectedSecurity !== undefined
        ? { requireProtectedSecurity: patch.relay.requireProtectedSecurity }
        : {}),
      // Canonical multi-relay fields replace the legacy single-relay fields.
      endpoint: undefined,
      publicEndpoint: undefined,
      useTls: undefined,
      publicUseTls: undefined,
    };
  }
  mergeToolsDaemonPatch(next, patch);
  if (patch.usage !== undefined) next.usage = patch.usage;
  if (patch.externalProxy !== undefined) {
    next.externalProxy = {
      ...next.externalProxy,
      ...patch.externalProxy,
    };
  }
  if (patch.toolAudit !== undefined) next.toolAudit = { ...next.toolAudit, ...patch.toolAudit };
  if (patch.agentHooks !== undefined) {
    next.agentHooks = {
      enabled: patch.agentHooks.enabled ?? next.agentHooks?.enabled ?? false,
      hooks: patch.agentHooks.hooks ?? next.agentHooks?.hooks ?? [],
    };
  }
  if (patch.clientAccess?.requireApproval !== undefined) {
    next.clientAccess = {
      ...next.clientAccess,
      requireApproval: patch.clientAccess.requireApproval,
    };
  }
  if (patch.projectIndexing?.updateIntervalMinutes !== undefined) {
    next.projectIndexing = {
      ...next.projectIndexing,
      updateIntervalMinutes: patch.projectIndexing.updateIntervalMinutes,
    };
  }
  if (patch.knowledge !== undefined) next.knowledge = patch.knowledge;
  if (patch.instructionTemplates !== undefined) {
    next.instructionTemplates = patch.instructionTemplates;
  }
  if (patch.autoArchiveAfterMerge !== undefined) {
    next.autoArchiveAfterMerge = patch.autoArchiveAfterMerge;
  }
  if (patch.enableTerminalAgentHooks !== undefined) {
    next.enableTerminalAgentHooks = patch.enableTerminalAgentHooks;
  }
  if (patch.appendSystemPrompt !== undefined) next.appendSystemPrompt = patch.appendSystemPrompt;
  if (patch.terminalProfiles !== undefined) next.terminalProfiles = patch.terminalProfiles;
  if (patch.modelScenarios !== undefined) next.modelScenarios = patch.modelScenarios;
  if (patch.arkConnections !== undefined || patch.removeArkConnections !== undefined) {
    next.arkConnections = mergeArkConnections(next.arkConnections, patch);
  }
  if (patch.agentProfiles !== undefined) next.agentProfiles = patch.agentProfiles;
  return Object.keys(next).length > 0 ? next : undefined;
}

function mergeArkConnections(
  current: MutableDaemonConfig["arkConnections"] | undefined,
  patch: Pick<SupportedMutableConfigPatch, "arkConnections" | "removeArkConnections">,
): MutableDaemonConfig["arkConnections"] {
  const next: Record<string, unknown> = { ...current };
  for (const [id, entry] of Object.entries(patch.arkConnections ?? {})) {
    next[id] =
      entry.endpoint !== undefined && entry.api_key !== undefined && entry.agents !== undefined
        ? entry
        : { ...current?.[id], ...entry };
  }
  for (const id of patch.removeArkConnections ?? []) delete next[id];
  return ArkConnectionsSchema.parse(next);
}

function mergeMetadataGenerationPatch(
  persisted: NonNullable<PersistedConfig["agents"]>["metadataGeneration"],
  patch: SupportedMutableConfigPatch["metadataGeneration"],
  removeProviders: readonly string[],
): NonNullable<PersistedConfig["agents"]>["metadataGeneration"] {
  if (patch === undefined && removeProviders.length === 0) return persisted;
  const next: NonNullable<NonNullable<PersistedConfig["agents"]>["metadataGeneration"]> = {
    ...persisted,
  };
  if (patch?.providers !== undefined) next.providers = patch.providers;
  else if (removeProviders.length > 0 && persisted?.providers) {
    const removed = new Set(removeProviders);
    next.providers = persisted.providers.filter((entry) => !removed.has(entry.provider));
  }
  if (patch?.instructions !== undefined) {
    const trimmed = patch.instructions.trim();
    if (trimmed.length > 0) next.instructions = trimmed;
    else delete next.instructions;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}
