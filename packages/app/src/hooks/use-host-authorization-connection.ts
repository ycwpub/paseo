import { useCallback, useEffect, useMemo } from "react";
import {
  getHostRuntimeStore,
  isHostRuntimeConnected,
  useHostRuntimeSnapshot,
} from "@/runtime/host-runtime";

export function useHostAuthorizationConnection(serverId: string) {
  const snapshot = useHostRuntimeSnapshot(serverId);
  const client = snapshot?.client ?? null;
  const connected = isHostRuntimeConnected(snapshot);
  const epoch = snapshot?.connectionEpoch;
  const lifetime = useMemo(
    () => ({
      active: true,
      matchesConnection: () => {
        const current = getHostRuntimeStore().getSnapshot(serverId);
        return (
          connected &&
          client !== null &&
          isHostRuntimeConnected(current) &&
          current?.client === client &&
          current.connectionEpoch === epoch
        );
      },
    }),
    [client, connected, epoch, serverId],
  );
  useEffect(() => {
    lifetime.active = true;
    return () => {
      lifetime.active = false;
    };
  }, [lifetime]);

  // Relay-to-direct upgrades keep the client online but invalidate its pending RPCs.
  // Read the store here as a reply may settle before React observes the new epoch.
  const isCurrent = useCallback(() => lifetime.active && lifetime.matchesConnection(), [lifetime]);

  return { client, connected, isCurrent };
}
