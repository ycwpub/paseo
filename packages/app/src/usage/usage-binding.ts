import { useMemo, useRef } from "react";
import type { DaemonClient } from "@getpaseo/client";
import { getHostRuntimeStore, useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";

const identities = new WeakMap<object, number>();
let nextIdentity = 0;
function identity(value: object) {
  if (!identities.has(value)) identities.set(value, ++nextIdentity);
  return identities.get(value)!;
}

export interface UsageBinding {
  key: string;
  serverId: string;
  client: DaemonClient;
  isCurrent: () => boolean;
}

export function useUsageBinding(
  serverId: string,
  feature: "usageAnalytics" | "usageScopes" = "usageAnalytics",
) {
  const snapshot = useHostRuntimeSnapshot(serverId);
  const supported = useHostFeature(serverId, feature) === true;
  const client = snapshot?.client;
  const state = client?.getConnectionState();
  const enabled =
    supported && snapshot?.connectionStatus === "online" && state?.status === "connected";
  const active = useRef<UsageBinding | null>(null);
  const generation = snapshot?.clientGeneration;
  const epoch = snapshot?.connectionEpoch;
  const connectionId = snapshot?.activeConnectionId;
  const binding = useMemo<UsageBinding | null>(() => {
    if (!enabled || !client || !state) return null;
    const owner: UsageBinding = {
      key: `${serverId}:${identity(client)}:${identity(state)}:${generation}:${epoch}:${connectionId}`,
      serverId,
      client,
      isCurrent: () => {
        const current = getHostRuntimeStore().getSnapshot(serverId);
        return (
          active.current === owner &&
          current?.client === client &&
          current.connectionStatus === "online" &&
          current.clientGeneration === generation &&
          current.connectionEpoch === epoch &&
          current.activeConnectionId === connectionId &&
          client.getConnectionState() === state &&
          state.status === "connected"
        );
      },
    };
    return owner;
  }, [enabled, client, state, serverId, generation, epoch, connectionId]);
  active.current = binding;
  return { binding, supported };
}
