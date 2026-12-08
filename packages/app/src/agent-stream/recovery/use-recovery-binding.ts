import { useLayoutEffect, useMemo, useRef } from "react";
import type { DaemonClient } from "@getpaseo/client";
import { getHostRuntimeStore, useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useRetainedPanelActive } from "@/components/retained-panel";

const identities = new WeakMap<object, number>();
let nextIdentity = 0;
function identity(value: object) {
  if (!identities.has(value)) identities.set(value, ++nextIdentity);
  return identities.get(value)!;
}
export interface RecoveryBinding {
  key: string;
  serverId: string;
  agentId: string;
  client: DaemonClient;
  signal: AbortSignal;
  isCurrent(): boolean;
}

export function useRecoveryBinding(serverId: string, agentId: string) {
  const snapshot = useHostRuntimeSnapshot(serverId);
  const panelActive = useRetainedPanelActive();
  const client = snapshot?.client;
  const state = client?.getConnectionState();
  const generation = snapshot?.clientGeneration;
  const epoch = snapshot?.connectionEpoch;
  const connectionId = snapshot?.activeConnectionId;
  const enabled =
    panelActive && snapshot?.connectionStatus === "online" && state?.status === "connected";
  const active = useRef<RecoveryBinding | null>(null);
  const owner = useMemo(() => {
    if (!enabled || !client || !state) return null;
    let controller = new AbortController();
    const binding: RecoveryBinding = {
      key: JSON.stringify([
        serverId,
        agentId,
        identity(client),
        identity(state),
        generation,
        epoch,
        connectionId,
      ]),
      serverId,
      agentId,
      client,
      get signal() {
        return controller.signal;
      },
      isCurrent: () => {
        const current = getHostRuntimeStore().getSnapshot(serverId);
        return (
          active.current === binding &&
          !controller.signal.aborted &&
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
    return {
      binding,
      activate: () => {
        if (controller.signal.aborted) controller = new AbortController();
        active.current = binding;
      },
      deactivate: () => {
        controller.abort();
        if (active.current === binding) active.current = null;
      },
    };
  }, [enabled, client, state, serverId, agentId, generation, epoch, connectionId]);
  active.current = owner?.binding ?? null;
  useLayoutEffect(() => {
    owner?.activate();
    return () => owner?.deactivate();
  }, [owner]);
  return owner?.binding ?? null;
}
