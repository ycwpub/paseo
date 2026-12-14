import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  ArkConnectionOperationSchema,
  ArkConnectionSchema,
  type ArkConnection,
  type ArkConnectionOperation,
  type ArkConnectionDiagnostic,
  type ArkConnectionResult,
  type ArkModelMetadata,
  type ArkAgent,
} from "@getpaseo/protocol/ark-models";
import { DEFAULT_TERMINAL_PROFILES } from "@getpaseo/protocol/terminal-profiles";
import type {
  MutableDaemonConfig,
  MutableDaemonConfigPatch,
  TerminalProfile,
} from "@getpaseo/protocol/messages";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import type { PersistedConfig } from "../persisted-config.js";
import { resolveArkCredential, type ArkCredential } from "./ark-credentials.js";
import { ARK_AGENT_LABELS, arkProviderId } from "./ark-native-config.js";
import { ARK_AGENT_MARKER, ARK_CONNECTION_MARKER, arkLaunchCommand } from "./ark-launch-command.js";

interface ArkManagerDependencies {
  credential: (name: string) => Promise<ArkCredential>;
  executable: (name: string) => Promise<string | null>;
  verify: (connection: ArkConnection, key: string) => Promise<ArkModelMetadata>;
}
async function verify(connection: ArkConnection, key: string): Promise<ArkModelMetadata> {
  const { verifyArkUpstream } = await import("./ark-verification.js");
  return verifyArkUpstream(connection, key);
}
function ownsProvider(config: MutableDaemonConfig, id: string, connectionId: string): boolean {
  const env = config.providers[id]?.env;
  return (
    env !== null &&
    typeof env === "object" &&
    (env as Record<string, unknown>)[ARK_CONNECTION_MARKER] === connectionId
  );
}
function managedProvider(home: string, connection: ArkConnection, agent: ArkAgent) {
  const command = arkLaunchCommand(home, connection.id, agent);
  const modelLabel = connection.name ?? connection.metadata?.model ?? connection.endpoint;
  const modelId = agent === "opencode" ? `paseo-ark/${connection.endpoint}` : connection.endpoint;
  const label = `${ARK_AGENT_LABELS[agent]} · ${connection.name ?? `Ark ${modelLabel}`}`;
  const providerId = arkProviderId(connection.id, agent);
  return {
    providerId,
    provider: {
      extends: agent === "traecli" ? "acp" : agent,
      label,
      command: [...command, ...(agent === "traecli" ? ["acp"] : [])],
      env: { [ARK_CONNECTION_MARKER]: connection.id, [ARK_AGENT_MARKER]: agent },
      enabled: true,
      models: [{ id: modelId, label: modelLabel, isDefault: true }],
      shownModels: [modelId],
    },
    terminal: {
      id: `${providerId}-terminal`,
      name: label,
      command: command[0]!,
      args: command.slice(1),
      arkConnectionId: connection.id,
    },
  };
}
function persistedGuard(id: string, current: MutableDaemonConfig, connection?: ArkConnection) {
  return (persisted: PersistedConfig) => {
    if (!isDeepStrictEqual(persisted.daemon?.arkConnections?.[id], current.arkConnections[id]))
      throw new Error("Ark connection changed on disk; reload and retry");
    const agents = new Set([
      ...(current.arkConnections[id]?.agents ?? []),
      ...(connection?.agents ?? []),
    ]);
    for (const agent of agents) {
      const providerId = arkProviderId(id, agent);
      const disk = persisted.agents?.providers?.[providerId];
      if (!isDeepStrictEqual(disk, current.providers[providerId]))
        throw new Error(`Provider ${providerId} changed on disk; reload and retry`);
    }
    const diskTerminals = persisted.daemon?.terminalProfiles;
    if (!isDeepStrictEqual(diskTerminals, current.terminalProfiles))
      throw new Error("Terminal profiles changed on disk; reload and retry");
  };
}
function managedPatch(
  home: string,
  connection: ArkConnection | undefined,
  id: string,
  current: MutableDaemonConfig,
): MutableDaemonConfigPatch {
  const old = current.arkConnections[id];
  const providerIds = new Set(connection?.agents.map((agent) => arkProviderId(id, agent)) ?? []);
  const removeProviders = (old?.agents ?? [])
    .map((agent) => arkProviderId(id, agent))
    .filter((provider) => !providerIds.has(provider) && ownsProvider(current, provider, id));
  const providers: MutableDaemonConfig["providers"] = {};
  const terminalProfiles: TerminalProfile[] = [
    ...(current.terminalProfiles ?? DEFAULT_TERMINAL_PROFILES),
  ].filter((entry) => entry.arkConnectionId !== id);
  for (const agent of connection?.agents ?? []) {
    const { providerId, provider, terminal } = managedProvider(home, connection!, agent);
    if (current.providers[providerId] && !ownsProvider(current, providerId, id))
      throw new Error(`Provider ${providerId} is owned by another configuration`);
    providers[providerId] = provider;
    if (connection!.addTerminal) {
      if (terminalProfiles.some((entry) => entry.id === terminal.id))
        throw new Error(`Terminal ${terminal.id} is owned by another configuration`);
      terminalProfiles.push(terminal);
    }
  }
  return {
    ...(connection ? { arkConnections: { [id]: connection } } : { removeArkConnections: [id] }),
    providers,
    removeProviders,
    ...(connection?.addTerminal ||
    old?.addTerminal ||
    current.terminalProfiles?.some((entry) => entry.arkConnectionId === id)
      ? { terminalProfiles }
      : {}),
  };
}
function credentialDiagnostic(
  credential: ArkCredential,
): ArkConnectionDiagnostic["credential"]["status"] {
  if (credential.status === "found") return "available";
  if (credential.status === "unreadable") return "error";
  return credential.status;
}
async function verifyConnection(
  dependencies: ArkManagerDependencies,
  connection: ArkConnection,
  credential: ArkCredential,
  diagnostic: ArkConnectionDiagnostic,
) {
  if (!credential.value)
    throw new Error(
      `API Key environment variable ${connection.api_key}: ${diagnostic.credential.status}`,
    );
  const missing = diagnostic.agents.filter((agent) => agent.status !== "available");
  if (missing.length > 0)
    throw new Error(
      `Agent CLI unavailable: ${missing.map((entry) => ARK_AGENT_LABELS[entry.agent]).join(", ")}`,
    );
  try {
    diagnostic.model = {
      ...diagnostic.model,
      ...(await dependencies.verify(connection, credential.value)),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Ark connection test failed";
    const sanitized = message.replaceAll(credential.value, "[redacted]");
    // The original cause can contain the upstream credential; retain only a sanitized cause.
    // oxlint-disable-next-line preserve-caught-error
    throw new Error(sanitized, { cause: new Error(sanitized) });
  }
  diagnostic.verified = true;
}
export class ArkConnectionManager {
  private readonly dependencies: ArkManagerDependencies;
  constructor(
    private readonly home: string,
    private readonly store: DaemonConfigStore,
    dependencies: Partial<ArkManagerDependencies> = {},
  ) {
    this.dependencies = {
      credential: resolveArkCredential,
      executable: (name) => findExecutable(name),
      verify,
      ...dependencies,
    };
  }
  async manage(input: ArkConnectionOperation): Promise<ArkConnectionResult> {
    const operation = ArkConnectionOperationSchema.parse(input);
    if (operation.action === "remove") {
      const id = operation.connectionId!;
      if (!this.store.get().arkConnections[id]) throw new Error("Ark connection does not exist");
      const current = this.store.get();
      const config = await this.store.patch(
        (latest) => managedPatch(this.home, undefined, id, latest),
        persistedGuard(id, current),
      );
      return { connections: config.arkConnections, providerIds: [], saved: true };
    }
    const stored = operation.connectionId
      ? this.store.get().arkConnections[operation.connectionId]
      : undefined;
    if (!operation.connection && !stored) throw new Error("Ark connection does not exist");
    const connection = ArkConnectionSchema.parse({
      ...(operation.connection ?? stored),
      id: operation.connection?.id ?? stored?.id ?? `ark-${randomUUID()}`,
    });
    const before = this.store.get().arkConnections[connection.id];
    const credential = await this.dependencies.credential(connection.api_key);
    const agents = await Promise.all(
      connection.agents.map(async (agent) => ({
        agent,
        status: (await this.dependencies.executable(agent))
          ? ("available" as const)
          : ("missing" as const),
        providerId: arkProviderId(connection.id, agent),
      })),
    );
    const diagnostic: ArkConnectionDiagnostic = {
      credential: {
        envVar: connection.api_key,
        status: credentialDiagnostic(credential),
      },
      agents,
      warnings: ["Agent CLI runtime and native tool execution must be verified separately."],
      verified: false,
      ...(connection.metadata ? { model: { ...connection.metadata, source: "manual" } } : {}),
    };
    if (connection.contextWindow === undefined && connection.metadata?.contextWindow === undefined)
      diagnostic.warnings.push(
        "Using a conservative 128,000 token local budget; upstream context capacity is unverified.",
      );
    if (operation.action !== "check")
      await verifyConnection(this.dependencies, connection, credential, diagnostic);
    if (operation.action === "save") {
      if (diagnostic.model) connection.metadata = diagnostic.model;
      const current = this.store.get();
      const config = await this.store.patch(
        (latest) => {
          if (JSON.stringify(latest.arkConnections[connection.id]) !== JSON.stringify(before))
            throw new Error("Ark connection changed while testing; reload and retry");
          return managedPatch(this.home, connection, connection.id, latest);
        },
        persistedGuard(connection.id, current, connection),
      );
      return {
        connections: config.arkConnections,
        diagnostic,
        providerIds: agents.map((entry) => entry.providerId),
        saved: true,
      };
    }
    return {
      connections: this.store.get().arkConnections,
      diagnostic,
      providerIds: [],
      saved: false,
    };
  }
}
const managers = new WeakMap<DaemonConfigStore, ArkConnectionManager>();
export function getArkConnectionManager(
  home: string,
  store: DaemonConfigStore,
): ArkConnectionManager {
  let manager = managers.get(store);
  if (!manager) {
    manager = new ArkConnectionManager(home, store);
    managers.set(store, manager);
  }
  return manager;
}
