import { randomUUID } from "node:crypto";
import { arkAgentSettings } from "@getpaseo/protocol/ark-agent-settings";
import { isDeepStrictEqual } from "node:util";
import type {
  ArkAgent,
  ArkConnection,
  ArkConnectionOperation,
  ArkConnectionDiagnostic,
} from "@getpaseo/protocol/ark-models";
import { ARK_AGENTS } from "@getpaseo/protocol/ark-models";
import {
  normalizeArkConnection,
  normalizeArkConnections,
  type NormalizedArkConnection,
  type ArkConnectionsNormalizationResult,
  type ArkNormalizationConflict,
} from "@getpaseo/protocol/ark-model-normalization";
import { DEFAULT_TERMINAL_PROFILES } from "@getpaseo/protocol/terminal-profiles";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import type { PersistedConfig } from "../persisted-config.js";
import { ProviderOverrideSchema } from "@getpaseo/protocol/provider-config";
import { ARK_AGENT_LABELS, arkProviderId } from "./ark-native-config.js";
import { ARK_AGENT_MARKER, ARK_CONNECTION_MARKER, arkLaunchCommand } from "./ark-launch-command.js";
import { arkThinkingModelFields } from "./ark-thinking-options.js";
import { withArkThinkingOptions } from "./ark-provider-thinking.js";

export function ownsArkProvider(
  config: MutableDaemonConfig,
  id: string,
  owners: readonly string[],
) {
  const env = config.providers[id]?.env;
  return (
    typeof env === "object" &&
    env !== null &&
    owners.some((owner) => (env as Record<string, unknown>)[ARK_CONNECTION_MARKER] === owner)
  );
}

export function mergeArkAdd(existing: NormalizedArkConnection, incoming: ArkConnection) {
  // A transient source sorts after the stable ID, so add never replaces existing IDs or labels.
  const sourceId = `${existing.id}-zz-${randomUUID()}`;
  const result = normalizeArkConnections({
    [existing.id]: existing,
    [sourceId]: { ...incoming, id: sourceId, legacyAliases: undefined },
  });
  const connection = result.connections[existing.id]!;
  connection.legacyAliases = {
    connectionIds: connection.legacyAliases.connectionIds?.filter((id) => id !== sourceId),
    providerIds: connection.legacyAliases.providerIds?.filter(
      (id) => !id.startsWith(`${sourceId}-`),
    ),
    modelRefs: connection.legacyAliases.modelRefs?.filter((ref) => ref.connectionId !== sourceId),
  };
  return { connection: normalizeArkConnection(connection), conflicts: result.conflicts };
}

export function resolveArkEditModels(
  existing: NormalizedArkConnection,
  incoming: NormalizedArkConnection,
) {
  const modelIds = new Map<string, string>();
  const models = new Map<string, NormalizedArkConnection["models"][string]>();
  for (const [id, model] of Object.entries(incoming.models)) {
    const reference = existing.legacyAliases.modelRefs?.find(
      (ref) =>
        ref.connectionId === incoming.id &&
        ref.modelId === id &&
        existing.models[ref.targetModelId]?.endpoint === model.endpoint,
    );
    const targetId =
      reference?.targetModelId ??
      Object.entries(existing.models).find(([, entry]) => entry.endpoint === model.endpoint)?.[0] ??
      id;
    if (models.has(targetId))
      throw new Error(`Duplicate model ID after Ark alias resolution: ${targetId}`);
    modelIds.set(id, targetId);
    models.set(targetId, model);
  }
  return normalizeArkConnection({
    ...incoming,
    id: existing.id,
    models: Object.fromEntries(models),
    defaultModelId: incoming.defaultModelId && modelIds.get(incoming.defaultModelId),
    legacyAliases: {
      ...incoming.legacyAliases,
      modelRefs: incoming.legacyAliases.modelRefs?.map((ref) =>
        Object.assign({}, ref, {
          targetModelId: modelIds.get(ref.targetModelId) ?? ref.targetModelId,
        }),
      ),
    },
  });
}

export function preserveArkEditAliases(existing: ArkConnection, incoming: NormalizedArkConnection) {
  const previous = normalizeArkConnection(existing).legacyAliases;
  return normalizeArkConnection({
    ...incoming,
    legacyAliases: {
      connectionIds: [
        ...(previous.connectionIds ?? []),
        ...(incoming.legacyAliases.connectionIds ?? []),
      ],
      providerIds: [...(previous.providerIds ?? []), ...(incoming.legacyAliases.providerIds ?? [])],
      modelRefs: [
        ...(previous.modelRefs ?? []),
        ...(incoming.legacyAliases.modelRefs ?? []),
      ].filter((ref) => Object.hasOwn(incoming.models, ref.targetModelId)),
    },
  });
}

export function arkProviderLabel(connection: ArkConnection, agent: ArkAgent) {
  return `${ARK_AGENT_LABELS[agent]} · ${connection.providerName ?? connection.name ?? `Ark ${connection.metadata?.model ?? connection.endpoint}`}`;
}

export function arkOfflineDiagnostic(
  connection: ArkConnection,
  conflicts: ArkNormalizationConflict[],
): ArkConnectionDiagnostic | undefined {
  if (conflicts.length === 0) return undefined;
  return {
    credential: {
      envVar: connection.api_key,
      status: "error",
      message: "Not checked: offline operation.",
    },
    agents: [],
    warnings: conflicts.map(
      (conflict) =>
        `Ark ${conflict.kind} conflict; retained canonical configuration ${conflict.connectionId}`,
    ),
    verified: false,
  };
}

export function resolveArkOperation(
  normalized: ArkConnectionsNormalizationResult,
  operation: ArkConnectionOperation,
) {
  const sourceId = operation.connectionId!;
  const id = normalized.references.connectionIds[sourceId] ?? sourceId;
  const connection = normalized.connections[id];
  if (!connection) throw new Error("Ark connection does not exist");
  if (operation.scope === "agent" && !connection.agents.includes(operation.agent!))
    throw new Error("Agent is not bound to this Ark connection");
  const modelId =
    operation.modelId &&
    (normalized.references.modelRefs.find(
      (ref) =>
        ref.connectionId === sourceId &&
        ref.modelId === operation.modelId &&
        (!operation.agent || !ref.agent || ref.agent === operation.agent),
    )?.targetModelId ??
      operation.modelId);
  if (modelId && !Object.hasOwn(connection.models, modelId))
    throw new Error("Ark model does not exist");
  if (
    operation.scope === "agent" &&
    modelId &&
    !connection.models[modelId]!.agents.includes(operation.agent!)
  )
    throw new Error("Agent is not bound to this Ark model");
  return { id, connection, modelId };
}

export function arkPresentationPatch(
  current: MutableDaemonConfig,
  patch: MutableDaemonConfigPatch,
  connection: NormalizedArkConnection,
  action: "rename-provider" | "rename-model",
  modelId?: string,
) {
  // Offline rename patches presentation and visibility, never executable configuration.
  patch.providers = Object.fromEntries(
    Object.entries(patch.providers ?? {})
      .filter(
        ([provider]) =>
          ownsArkProvider(
            current,
            provider,
            connection.legacyAliases.connectionIds ?? [connection.id],
          ) || connection.agents.some((agent) => provider === arkProviderId(connection.id, agent)),
      )
      .filter(([provider]) => Object.hasOwn(current.providers, provider))
      .map(([provider, value]) => {
        if (action === "rename-provider")
          return [provider, { label: value.label, selectable: value.selectable }];
        const previous = ProviderOverrideSchema.pick({ models: true }).parse(
          current.providers[provider],
        );
        const models = current.providers[provider]!.models as typeof previous.models;
        const renamedIds = new Set(
          connection.legacyAliases.modelRefs
            ?.filter((ref) => ref.providerId === provider && ref.targetModelId === modelId)
            .map((ref) => ref.modelId),
        );
        return [
          provider,
          {
            selectable: value.selectable,
            models: models?.map((model) =>
              renamedIds.has(model.id)
                ? Object.assign({}, model, { label: connection.models[modelId!]!.name })
                : model,
            ),
          },
        ];
      }),
  );
  if (action === "rename-provider" && current.terminalProfiles) {
    const labels = new Map(
      patch.terminalProfiles
        ?.filter((entry) =>
          Object.hasOwn(patch.providers ?? {}, entry.id.replace(/-terminal$/, "")),
        )
        .map((entry) => [entry.id, entry.name]),
    );
    patch.terminalProfiles = current.terminalProfiles.map((entry) =>
      labels.has(entry.id) ? Object.assign({}, entry, { name: labels.get(entry.id)! }) : entry,
    );
  } else delete patch.terminalProfiles;
  delete patch.removeProviders;
}

function canonicalProvider(
  home: string,
  current: MutableDaemonConfig,
  connection: NormalizedArkConnection,
  agent: ArkAgent,
) {
  const providerId = arkProviderId(connection.id, agent);
  const owners = connection.legacyAliases.connectionIds ?? [connection.id];
  if (current.providers[providerId] && !ownsArkProvider(current, providerId, owners))
    throw new Error(`Provider ${providerId} is owned by another configuration`);
  const entries = Object.entries(connection.models).filter(([, model]) =>
    model.agents.includes(agent),
  );
  const previous =
    current.providers[providerId] &&
    ProviderOverrideSchema.passthrough().parse(current.providers[providerId]);
  const previousDefault = previous?.models?.find((model) => model.isDefault)?.id;
  const modelId = (id: string) => (agent === "opencode" ? `paseo-ark/${id}` : id);
  const selected =
    entries.find(([id]) => id === connection.defaultModelId)?.[0] ??
    entries.find(([id]) => modelId(id) === previousDefault)?.[0] ??
    entries[0]?.[0];
  const command = arkLaunchCommand(home, connection.id, agent);
  const provider = {
    ...previous,
    extends: agent === "traecli" ? "acp" : agent,
    label: arkProviderLabel(connection, agent),
    command: [...command, ...(agent === "traecli" ? ["acp", "serve"] : [])],
    env: {
      ...previous?.env,
      [ARK_CONNECTION_MARKER]: connection.id,
      [ARK_AGENT_MARKER]: agent,
    },
    enabled: entries.length > 0,
    selectable: true,
    models: entries.map(([id, model]) => ({
      id: modelId(id),
      label: model.name ?? model.metadata?.model ?? model.endpoint,
      isDefault: id === selected,
      ...arkThinkingModelFields(agent, model),
    })),
    shownModels: entries.map(([id]) => modelId(id)),
  };
  return { providerId, provider, command, hasModels: entries.length > 0 };
}

function aliasProviders(
  current: MutableDaemonConfig,
  connection: NormalizedArkConnection,
  providers: MutableDaemonConfig["providers"],
) {
  const owners = connection.legacyAliases.connectionIds ?? [connection.id];
  // Keep executable aliases for persisted Agent/terminal restoration until runtime resolves old IDs.
  for (const alias of connection.legacyAliases.providerIds ?? []) {
    if (Object.hasOwn(providers, alias) || !current.providers[alias]) continue;
    if (!ownsArkProvider(current, alias, owners)) continue;
    const agent = ARK_AGENTS.find((value) => alias.endsWith(`-${value}`));
    if (!agent || !connection.agents.includes(agent)) continue;
    const previous = ProviderOverrideSchema.passthrough().parse(current.providers[alias]);
    const references = new Map(
      connection.legacyAliases.modelRefs
        ?.filter((ref) => ref.providerId === alias && ref.agent === agent)
        .map((ref) => [ref.modelId, ref.targetModelId]),
    );
    const models = (previous.models ?? []).flatMap((model) => {
      const targetId = references.get(model.id);
      const target = targetId === undefined ? undefined : connection.models[targetId];
      return target?.agents.includes(agent)
        ? [
            Object.assign({}, model, {
              label: target.name ?? target.metadata?.model ?? target.endpoint,
              ...arkThinkingModelFields(agent, target),
            }),
          ]
        : [];
    });
    const selected =
      models.find((model) => model.isDefault) ??
      models.find((model) =>
        connection.legacyAliases.modelRefs?.some(
          (ref) => ref.providerId === alias && ref.modelId === model.id && ref.isDefault,
        ),
      ) ??
      models.find((model) => references.get(model.id) === connection.defaultModelId) ??
      models[0];
    for (const model of models) model.isDefault = model === selected;
    const selectedId = selected ? references.get(selected.id) : undefined;
    connection.legacyAliases.modelRefs = connection.legacyAliases.modelRefs?.map((ref) =>
      ref.providerId === alias && ref.agent === agent
        ? { ...ref, isDefault: selectedId !== undefined && ref.targetModelId === selectedId }
        : ref,
    );
    providers[alias] = {
      ...previous,
      label: arkProviderLabel(connection, agent),
      enabled: models.length > 0,
      selectable: false,
      models,
      shownModels: models.map((model) => model.id),
    };
  }
}

function aliasTerminals(
  current: MutableDaemonConfig,
  connection: NormalizedArkConnection,
  providers: MutableDaemonConfig["providers"],
) {
  const terminals = [];
  const owners = connection.legacyAliases.connectionIds ?? [connection.id];
  for (const terminal of current.terminalProfiles ?? []) {
    if (
      typeof terminal.arkConnectionId === "string" &&
      terminal.arkConnectionId !== connection.id &&
      owners.includes(terminal.arkConnectionId) &&
      connection.addTerminal
    ) {
      const agent = ARK_AGENTS.find((value) => terminal.id.endsWith(`-${value}-terminal`));
      if (
        agent &&
        providers[terminal.id.replace(/-terminal$/, "")]?.enabled &&
        !Object.values(connection.models).some((model) => model.agentSettings?.[agent])
      )
        terminals.push({
          ...terminal,
          name: arkProviderLabel(connection, agent),
          icon: terminal.icon ?? agent,
        });
    }
  }
  return terminals;
}

function appendAgentTerminals(
  connection: NormalizedArkConnection,
  agent: ArkAgent,
  canonical: ReturnType<typeof canonicalProvider>,
  terminalProfiles: NonNullable<MutableDaemonConfig["terminalProfiles"]>,
) {
  const { providerId, provider, command, hasModels } = canonical;
  const boundModels = Object.entries(connection.models).filter(([, model]) =>
    model.agents.includes(agent),
  );
  const explicitSettings = boundModels.some(
    ([, model]) => model.agentSettings?.[agent] !== undefined,
  );
  if (explicitSettings) {
    for (const [modelId, model] of boundModels) {
      if (!arkAgentSettings(connection, model, agent).addTerminal) continue;
      const terminalId = `${providerId}-${encodeURIComponent(modelId)}-terminal`;
      if (terminalProfiles.some((entry) => entry.id === terminalId))
        throw new Error(`Terminal ${terminalId} is owned by another configuration`);
      terminalProfiles.push({
        id: terminalId,
        name: provider.label,
        icon: agent,
        command: command[0]!,
        args: [...command.slice(1), "--model", modelId],
        arkConnectionId: connection.id,
      });
    }
  } else if (connection.addTerminal && hasModels) {
    const terminalId = `${providerId}-terminal`;
    if (terminalProfiles.some((entry) => entry.id === terminalId))
      throw new Error(`Terminal ${terminalId} is owned by another configuration`);
    terminalProfiles.push({
      id: terminalId,
      name: provider.label,
      icon: agent,
      command: command[0]!,
      args: command.slice(1),
      arkConnectionId: connection.id,
    });
  }
}

export function arkConfigPatch(
  home: string,
  current: MutableDaemonConfig,
  connections: Record<string, NormalizedArkConnection>,
): MutableDaemonConfigPatch {
  const providers: MutableDaemonConfig["providers"] = {};
  const oldOwners = new Set(
    Object.values(current.arkConnections).flatMap((connection) =>
      [connection.id].concat(connection.legacyAliases?.connectionIds ?? []),
    ),
  );
  const terminalProfiles = [...(current.terminalProfiles ?? DEFAULT_TERMINAL_PROFILES)].filter(
    (entry) => typeof entry.arkConnectionId !== "string" || !oldOwners.has(entry.arkConnectionId),
  );
  for (const connection of Object.values(connections)) {
    for (const agent of connection.agents) {
      const canonical = canonicalProvider(home, current, connection, agent);
      const { providerId, provider } = canonical;
      providers[providerId] = provider;
      appendAgentTerminals(connection, agent, canonical, terminalProfiles);
    }
    aliasProviders(current, connection, providers);
    terminalProfiles.push(...aliasTerminals(current, connection, providers));
  }
  const removeProviders = Object.keys(current.providers).filter(
    (id) => ownsArkProvider(current, id, [...oldOwners]) && !Object.hasOwn(providers, id),
  );
  return {
    arkConnections: connections,
    removeArkConnections: Object.keys(current.arkConnections).filter(
      (id) => !Object.hasOwn(connections, id),
    ),
    providers,
    removeProviders,
    ...(current.terminalProfiles ||
    Object.values(connections).some(
      (connection) =>
        connection.addTerminal ||
        Object.values(connection.models).some((model) =>
          model.agents.some((agent) => arkAgentSettings(connection, model, agent).addTerminal),
        ),
    )
      ? { terminalProfiles }
      : {}),
  };
}

export function arkPersistedGuard(current: MutableDaemonConfig, patch: MutableDaemonConfigPatch) {
  const providerIds = [
    ...new Set([...Object.keys(patch.providers ?? {}), ...(patch.removeProviders ?? [])]),
  ];
  const currentProviders = withArkThinkingOptions(current.providers, current.arkConnections);
  return (persisted: PersistedConfig) => {
    for (const id of new Set([
      ...Object.keys(current.arkConnections),
      ...Object.keys(patch.arkConnections ?? {}),
    ])) {
      if (!isDeepStrictEqual(persisted.daemon?.arkConnections?.[id], current.arkConnections[id]))
        throw new Error("Ark connection changed on disk; reload and retry");
    }
    // Startup fills missing thinking capabilities without writing them to disk. Compare the
    // same effective provider configuration while retaining explicit disk overrides.
    const persistedProviders = withArkThinkingOptions(
      Object.fromEntries(
        providerIds.flatMap((id) => {
          const provider = persisted.agents?.providers?.[id];
          return provider === undefined
            ? []
            : [[id, ProviderOverrideSchema.passthrough().parse(provider)]];
        }),
      ),
      persisted.daemon?.arkConnections ?? {},
    );
    for (const id of providerIds) {
      if (!isDeepStrictEqual(persistedProviders?.[id], currentProviders?.[id]))
        throw new Error(`Provider ${id} changed on disk; reload and retry`);
    }
    if (
      patch.terminalProfiles &&
      !isDeepStrictEqual(persisted.daemon?.terminalProfiles, current.terminalProfiles)
    )
      throw new Error("Terminal profiles changed on disk; reload and retry");
  };
}
