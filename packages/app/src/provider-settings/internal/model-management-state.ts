import { createContext, useCallback, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ArkConnectionOperation,
  ArkConnectionResult,
  ArkConnection,
} from "@getpaseo/protocol/ark-models";
import { ARK_AGENTS } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-api-context";
import { useModelManagementCapability } from "./model-management-capability";

export const ArkOperationContext = createContext<{
  active: boolean;
  change: (delta: number) => void;
} | null>(null);

export function useArkOperationScope() {
  const [count, setCount] = useState(0);
  const change = useCallback((delta: number) => setCount((value) => value + delta), []);
  return { active: count > 0, change };
}

export function useArkProviderIdentity(provider: string, ark?: ArkConnection, explicit = false) {
  const known = Boolean(ark) || explicit || provider.startsWith("ark-");
  const [identity, setIdentity] = useState({ provider, ark: known });
  if (identity.provider !== provider || (known && !identity.ark)) {
    setIdentity({ provider, ark: known });
  }
  return known || (identity.provider === provider && identity.ark);
}

export function findArkProvider(connections: Record<string, ArkConnection>, provider: string) {
  const matches = Object.values(connections).filter((connection) =>
    matchesArkProvider(connection, provider),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
function matchesArkProvider(connection: ArkConnection, provider: string) {
  return (
    connection.id === provider ||
    connection.agents.some((agent) => provider === `${connection.id}-${agent}`) ||
    connection.legacyAliases?.providerIds?.includes(provider)
  );
}
export function isArkProvider(connections: Record<string, ArkConnection>, provider: string) {
  return Object.values(connections).some((connection) => matchesArkProvider(connection, provider));
}
export function useArkProviderSnapshot(provider: string, ark?: ArkConnection, active = false) {
  const [snapshot, setSnapshot] = useState(ark);
  if (ark && ark !== snapshot) setSnapshot(ark);
  return (
    ark ?? (active && snapshot ? findArkProvider({ [snapshot.id]: snapshot }, provider) : undefined)
  );
}
export function findArkModelId(connection: ArkConnection, modelId: string, provider: string) {
  const models = arkManagementModels(connection);
  const agent = ARK_AGENTS.find((value) => provider.endsWith(`-${value}`));
  const references =
    connection.legacyAliases?.modelRefs?.filter(
      (ref) => ref.providerId === provider && ref.modelId === modelId && ref.agent === agent,
    ) ?? [];
  const targets = new Set(references.map((ref) => ref.targetModelId));
  const available = (id: string) =>
    Object.hasOwn(models, id) && (!agent || models[id].agents.includes(agent));
  if (targets.size > 0) {
    const [id] = targets;
    return targets.size === 1 && available(id) ? id : undefined;
  }
  if (
    connection.legacyAliases?.providerIds?.includes(provider) &&
    provider !== `${connection.id}-${agent}`
  )
    return undefined;
  if (available(modelId)) return modelId;
  const upstream = modelId.replace(/^paseo-ark\//, "");
  const matches = Object.keys(models).filter(
    (id) => available(id) && (id === upstream || models[id].endpoint === upstream),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
export function arkManagementModels(connection: ArkConnection) {
  // Resolve references separately so malformed aliases cannot crash the action controls.
  return normalizeArkConnection({ ...connection, legacyAliases: undefined }).models;
}
export function resolveArkManagedModel(
  connection: ArkConnection | undefined,
  modelId: string,
  provider: string,
) {
  const resolvedId = connection ? findArkModelId(connection, modelId, provider) : undefined;
  const id = resolvedId ?? modelId;
  return {
    id,
    resolved: Boolean(resolvedId),
    model: connection ? arkManagementModels(connection)[id] : undefined,
  };
}
export function savedArkProviderId(result: ArkConnectionResult) {
  const id = result.connectionId;
  if (!id) return result.providerIds[0];
  return result.providerIds.find((provider) => provider.startsWith(`${id}-`)) ?? id;
}
export function useModelManagement(serverId: string) {
  const { t } = useTranslation();
  const toast = useToast();
  const supported = useModelManagementCapability(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);
  const { entries, refresh } = useProvidersSnapshot(serverId);
  const client = useHostRuntimeClient(serverId);
  const queryClient = useQueryClient();
  const operationScope = useContext(ArkOperationContext);
  const patch = useCallback(
    async (value: MutableDaemonConfigPatch) => {
      if (!supported) throw new Error("Update the host to manage providers and models.");
      await patchConfig(value);
      try {
        await refresh();
      } catch {
        toast.error(t("arkConnections.errors.refresh"));
      }
    },
    [patchConfig, refresh, supported, t, toast],
  );
  const manageArk = useCallback(
    async (operation: ArkConnectionOperation) => {
      if (!supported) throw new Error("Update the host to manage providers and models.");
      if (!client) throw new Error("Host disconnected");
      if (typeof client.manageArkConnection !== "function") throw new Error("Unsupported host");
      operationScope?.change(1);
      try {
        const result = await client.manageArkConnection(operation);
        if (
          ["save", "remove", "remove-agent", "rename-provider", "rename-model"].includes(
            operation.action,
          )
        ) {
          if (!result.saved) {
            if (operation.action === "save") return result;
            throw new Error("The host did not save the change.");
          }
          queryClient.setQueryData<MutableDaemonConfig>(daemonConfigQueryKey(serverId), (current) =>
            current ? { ...current, arkConnections: result.connections } : current,
          );
          const refreshed = await Promise.allSettled([
            queryClient.invalidateQueries({ queryKey: daemonConfigQueryKey(serverId) }),
            refresh(),
          ]);
          if (refreshed.some((entry) => entry.status === "rejected")) {
            toast.error(t("arkConnections.errors.refresh"));
            return { ...result, refreshFailed: true };
          }
        }
        return result;
      } finally {
        operationScope?.change(-1);
      }
    },
    [client, queryClient, refresh, serverId, supported, t, toast, operationScope],
  );
  return { supported, config, entries, patch, manageArk };
}
