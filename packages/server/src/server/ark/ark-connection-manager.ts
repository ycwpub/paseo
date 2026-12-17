import { randomUUID } from "node:crypto";
import os from "node:os";
import { projectArkAgentSettings } from "@getpaseo/protocol/ark-agent-settings";
import { isDeepStrictEqual } from "node:util";
import {
  ArkConnectionOperationSchema,
  ArkConnectionSchema,
  type ArkConnection,
  type ArkConnectionOperation,
  type ArkConnectionDiagnostic,
  type ArkConnectionResult,
  type ArkModelMetadata,
} from "@getpaseo/protocol/ark-models";
import {
  arkConnectionIdentity,
  normalizeArkConnection,
  normalizeArkConnections,
  type NormalizedArkConnection,
} from "@getpaseo/protocol/ark-model-normalization";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import type { PersistedConfig } from "../persisted-config.js";
import { resolveArkCredential, type ArkCredential } from "./ark-credentials.js";
import { ARK_AGENT_LABELS, arkProviderId } from "./ark-native-config.js";
import {
  arkConfigPatch,
  arkOfflineDiagnostic,
  arkPresentationPatch,
  arkPersistedGuard,
  mergeArkAdd,
  preserveArkEditAliases,
  resolveArkEditModels,
  resolveArkOperation,
} from "./ark-manager-config.js";
import { ArkRuntimeLedger, type ArkRuntimeCleanup } from "./ark-runtime-ledger.js";
import { prepareArkGateway, generateArkGatewayProfile } from "./ark-model-gateway.js";
import { getModelGatewayService } from "../model-gateway/service.js";

interface ArkManagerDependencies {
  credential: (name: string) => Promise<ArkCredential>;
  executable: (name: string) => Promise<string | null>;
  verify: (connection: ArkConnection, key: string) => Promise<ArkModelMetadata>;
}
async function verify(connection: ArkConnection, key: string): Promise<ArkModelMetadata> {
  const { verifyArkUpstream } = await import("./ark-verification.js");
  return verifyArkUpstream(connection, key);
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
  operation: ArkConnectionOperation,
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
    const normalized = normalizeArkConnection(connection);
    for (const [id, model] of Object.entries(normalized.models)) {
      if (operation.target === "provider" || (operation.modelId && operation.modelId !== id))
        continue;
      const selected = {
        ...connection,
        endpoint: model.endpoint,
        name: model.name,
        contextWindow: model.contextWindow,
        metadata: model.metadata,
        defaultModelId: id,
      };
      const metadata = {
        ...model.metadata,
        ...(await dependencies.verify(
          operation.target === "agent"
            ? {
                ...projectArkAgentSettings(selected, model, operation.agent!),
                agents: [operation.agent!],
              }
            : selected,
          credential.value,
        )),
      };
      connection.models![id]!.metadata = metadata;
      if (id === (operation.modelId ?? connection.defaultModelId)) diagnostic.model = metadata;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Ark connection test failed";
    const sanitized = message.replaceAll(credential.value, "[redacted]");
    // The original cause can contain the upstream credential; retain only a sanitized cause.
    // oxlint-disable-next-line preserve-caught-error
    throw new Error(sanitized, { cause: new Error(sanitized) });
  }
  diagnostic.verified = operation.target !== "provider";
}
function checkExpectedConnection(operation: ArkConnectionOperation, connection: ArkConnection) {
  if (
    operation.expectedConnection &&
    !isDeepStrictEqual(
      normalizeArkConnection(ArkConnectionSchema.parse(operation.expectedConnection)),
      normalizeArkConnection(connection),
    )
  )
    throw new Error("Ark connection changed on disk; reload and retry");
}

function removeAgentBinding(
  operation: ArkConnectionOperation,
  connection: NormalizedArkConnection,
  modelId?: string,
): ArkConnectionResult["cleanup"] {
  if (operation.action !== "remove-agent") return undefined;
  const model = connection.models[modelId!];
  if (!model?.agents.includes(operation.agent!))
    throw new Error("Agent is not bound to this Ark model");
  model.agents = model.agents.filter((agent) => agent !== operation.agent);
  if (model.agentSettings) delete model.agentSettings[operation.agent!];
  connection.agents = Array.from(
    new Set(Object.values(connection.models).flatMap((entry) => entry.agents)),
  );
  connection.legacyAliases.modelRefs = connection.legacyAliases.modelRefs?.filter(
    (ref) => !(ref.targetModelId === modelId && ref.agent === operation.agent),
  );
  return { scope: "paseo", agent: operation.agent, removedModelIds: [] };
}

function operationAgents(operation: ArkConnectionOperation, connection: ArkConnection) {
  if (operation.target === "provider" || operation.target === "model") return [];
  if (operation.target === "agent") return [operation.agent!];
  return connection.agents;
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
  private async manageOffline(operation: ArkConnectionOperation): Promise<ArkConnectionResult> {
    let guard: (persisted: PersistedConfig) => void = () => {};
    let id = operation.connectionId!;
    let cleanup: ArkConnectionResult["cleanup"];
    let diagnostic: ArkConnectionResult["diagnostic"];
    let transaction: ArkRuntimeCleanup | undefined;
    const renameAction =
      operation.action === "rename-provider" || operation.action === "rename-model"
        ? operation.action
        : undefined;
    const config = await this.store.patch(
      async (latest) => {
        const normalized = normalizeArkConnections(latest.arkConnections);
        const target = resolveArkOperation(normalized, operation);
        id = target.id;
        const { connection, modelId } = target;
        diagnostic = arkOfflineDiagnostic(connection, normalized.conflicts);
        checkExpectedConnection(operation, connection);
        cleanup = removeAgentBinding(operation, connection, modelId);
        if (operation.action === "rename-provider") connection.providerName = operation.name;
        if (operation.action === "rename-model") connection.models[modelId!]!.name = operation.name;
        if (operation.action === "remove") {
          cleanup = {
            scope: operation.scope ?? "paseo",
            ...(operation.agent ? { agent: operation.agent } : {}),
            removedModelIds: modelId ? [modelId] : Object.keys(connection.models),
            warnings: normalized.conflicts.map(
              (conflict) =>
                `Ark ${conflict.kind} conflict; retained canonical configuration ${conflict.connectionId}`,
            ),
          };
          if (operation.scope === "agent") {
            const modelRefs = modelId
              ? (connection.legacyAliases.modelRefs ?? []).filter(
                  (ref) =>
                    ref.targetModelId === modelId && (!ref.agent || ref.agent === operation.agent),
                )
              : undefined;
            transaction = await new ArkRuntimeLedger(this.home).prepareCleanup({
              connectionIds: connection.legacyAliases.connectionIds ?? [id],
              agent: operation.agent!,
              ...(modelRefs ? { modelRefs } : {}),
            });
            cleanup.warnings!.push(...transaction.warnings);
          }
          if (modelId) {
            delete connection.models[modelId];
            connection.legacyAliases.modelRefs = connection.legacyAliases.modelRefs?.filter(
              (ref) => ref.targetModelId !== modelId,
            );
          } else delete normalized.connections[id];
        }
        if (normalized.connections[id])
          normalized.connections[id] = normalizeArkConnection(connection);
        const patch = arkConfigPatch(this.home, latest, normalized.connections);
        if (cleanup) {
          cleanup.removedProviderIds = patch.removeProviders ?? [];
          cleanup.removedTerminalIds =
            latest.terminalProfiles
              ?.filter((entry) => !patch.terminalProfiles?.some((next) => next.id === entry.id))
              .map((entry) => entry.id) ?? [];
        }
        if (renameAction) arkPresentationPatch(latest, patch, connection, renameAction, modelId);
        guard = arkPersistedGuard(latest, patch);
        return patch;
      },
      (persisted) => guard(persisted),
      {
        rollback: async () => {
          await transaction?.rollback();
        },
        commit: async () => {
          await transaction?.commit();
          if (transaction && cleanup)
            cleanup.warnings = [...new Set([...(cleanup.warnings ?? []), ...transaction.warnings])];
        },
      },
    );
    return {
      connections: config.arkConnections,
      providerIds: config.arkConnections[id]?.agents.map((agent) => arkProviderId(id, agent)) ?? [],
      saved: true,
      connectionId: id,
      ...(cleanup ? { cleanup } : {}),
      ...(diagnostic ? { diagnostic } : {}),
    };
  }
  async manage(input: ArkConnectionOperation): Promise<ArkConnectionResult> {
    const operation = ArkConnectionOperationSchema.parse(input);
    if (["remove", "remove-agent", "rename-provider", "rename-model"].includes(operation.action))
      return this.manageOffline(operation);
    const { connection, explicitId, before } = this.prepareConnection(operation);
    if (
      operation.target === "agent" &&
      !connection.models[operation.modelId!]?.agents.includes(operation.agent!)
    )
      throw new Error("Agent is not bound to this Ark model");
    if (before) checkExpectedConnection(operation, before);
    if (operation.action === "profile") {
      const profilePath = await generateArkGatewayProfile(
        connection,
        operation.modelId!,
        operation.agent!,
        operation.makeDefault === true,
        getModelGatewayService(this.home),
        os.homedir(),
      );
      return {
        connections: this.store.get().arkConnections,
        providerIds: [],
        saved: false,
        connectionId: connection.id,
        profilePath,
      };
    }
    const credential = await this.dependencies.credential(connection.api_key);
    const agents = await Promise.all(
      operationAgents(operation, connection).map(async (agent) => ({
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
    if (operation.target === "agent" && agents.every((entry) => entry.status === "available"))
      await prepareArkGateway(
        connection,
        operation.modelId!,
        operation.agent!,
        getModelGatewayService(this.home),
        this.dependencies.credential,
      );
    if (operation.action !== "check") {
      await verifyConnection(this.dependencies, connection, credential, diagnostic, operation);
      // The probe discovers capabilities after initial route preparation. Refresh the
      // selected route so native Agent reasoning/image requests use the same metadata.
      if (operation.target === "agent")
        await prepareArkGateway(
          connection,
          operation.modelId!,
          operation.agent!,
          getModelGatewayService(this.home),
          this.dependencies.credential,
        );
    }
    if (operation.action === "save") {
      let guard: (persisted: PersistedConfig) => void = () => {};
      let savedId = connection.id;
      let reused = false;
      const config = await this.store.patch(
        (latest) => {
          const expected = operation.expectedConnection;
          if (expected) {
            const current = latest.arkConnections[expected.id];
            if (
              expected.id !== (operation.connection?.id ?? operation.connectionId) ||
              !current ||
              !isDeepStrictEqual(normalizeArkConnection(current), normalizeArkConnection(expected))
            )
              throw new Error("Ark connection changed on disk; reload and retry");
          }
          if (explicitId && !isDeepStrictEqual(latest.arkConnections[explicitId], before))
            throw new Error("Ark connection changed while testing; reload and retry");
          const normalized = normalizeArkConnections(latest.arkConnections);
          let saved = connection;
          const existing = normalized.connections[saved.id] ?? latest.arkConnections[saved.id];
          if (explicitId && existing) saved = preserveArkEditAliases(existing, saved);
          const match = Object.values(normalized.connections).find(
            (entry) =>
              entry.id !== saved.id &&
              arkConnectionIdentity(entry) === arkConnectionIdentity(connection),
          );
          if (explicitId && match)
            throw new Error(
              "Ark service identity conflicts with another connection; reload and retry",
            );
          if (!explicitId) {
            if (match) {
              const merged = mergeArkAdd(match, connection);
              saved = merged.connection;
              diagnostic.warnings.push(
                ...merged.conflicts.map(
                  (conflict) =>
                    `Ark ${conflict.kind} conflict; retained canonical configuration ${match.id}`,
                ),
              );
              reused = true;
            }
          }
          savedId = saved.id;
          normalized.connections[savedId] = normalizeArkConnection(saved);
          diagnostic.warnings.push(
            ...normalized.conflicts.map(
              (conflict) =>
                `Ark ${conflict.kind} conflict; retained canonical configuration ${conflict.connectionId}`,
            ),
          );
          const patch = arkConfigPatch(this.home, latest, normalized.connections);
          guard = arkPersistedGuard(latest, patch);
          return patch;
        },
        (persisted) => guard(persisted),
      );
      diagnostic.agents = diagnostic.agents.map((entry) =>
        Object.assign({}, entry, {
          providerId: arkProviderId(savedId, entry.agent),
        }),
      );
      return {
        connections: config.arkConnections,
        diagnostic,
        providerIds: config.arkConnections[savedId]!.agents.map((agent) =>
          arkProviderId(savedId, agent),
        ),
        saved: true,
        connectionId: savedId,
        reused,
      };
    }
    return {
      connections: this.store.get().arkConnections,
      diagnostic,
      providerIds: [],
      saved: false,
    };
  }
  private prepareConnection(operation: ArkConnectionOperation) {
    const current = this.store.get().arkConnections;
    const sourceId = operation.connection?.id ?? operation.connectionId;
    // Resolve aliases even while their pre-migration records still exist.
    const normalized = sourceId ? normalizeArkConnections(current) : undefined;
    const explicitId = sourceId && (normalized!.references.connectionIds[sourceId] ?? sourceId);
    const stored = explicitId ? current[explicitId] : undefined;
    if (!operation.connection && !stored) throw new Error("Ark connection does not exist");
    const existing = explicitId ? normalized!.connections[explicitId] : undefined;
    let connection = normalizeArkConnection(
      ArkConnectionSchema.parse({
        ...(operation.connection ?? stored),
        id: operation.connection && existing ? sourceId : (explicitId ?? `ark-${randomUUID()}`),
      }),
    );
    if (operation.connection && existing) connection = resolveArkEditModels(existing, connection);
    return { connection, explicitId, before: stored };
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
