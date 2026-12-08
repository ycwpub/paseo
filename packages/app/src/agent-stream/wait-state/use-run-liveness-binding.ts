import { useMemo, useRef } from "react";
import type { DaemonClient } from "@getpaseo/client";
import { getHostRuntimeStore, useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";

export interface RunLivenessBinding {
  serverId: string;
  client: DaemonClient;
  isCurrent(): boolean;
}
export function useRunLivenessBinding(serverId: string) {
  const snapshot = useHostRuntimeSnapshot(serverId);
  const supported = useHostFeature(serverId, "runLiveness");
  const client = snapshot?.client;
  const state = client?.getConnectionState();
  const generation = snapshot?.clientGeneration;
  const epoch = snapshot?.connectionEpoch;
  const connectionId = snapshot?.activeConnectionId;
  const online = snapshot?.connectionStatus === "online" && state?.status === "connected";
  const active = useRef<RunLivenessBinding | null>(null);
  const binding = useMemo<RunLivenessBinding | null>(() => {
    if (!supported || !online || !client) return null;
    const owner: RunLivenessBinding = {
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
          state?.status === "connected" &&
          client.supportsRunLiveness()
        );
      },
    };
    return owner;
  }, [serverId, supported, online, client, state, generation, epoch, connectionId]);
  active.current = binding;
  return { supported, binding };
}
