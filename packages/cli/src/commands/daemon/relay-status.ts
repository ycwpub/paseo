import type { DaemonGetStatusResponse } from "@getpaseo/protocol/messages";

type RelayStatusConfig = Pick<
  NonNullable<DaemonGetStatusResponse["payload"]["relay"]>,
  "enabled"
> & {
  endpoint?: string | null;
  publicEndpoint?: string | null;
  useTls?: boolean;
  publicUseTls?: boolean;
};

export function selectRelayStatus(input: {
  persisted: RelayStatusConfig;
  live?: RelayStatusConfig;
}): string {
  const relay = input.live ?? input.persisted;
  if (!relay.enabled) return "disabled";
  const endpoint = relay.publicEndpoint ?? relay.endpoint;
  if (!endpoint) return "LAN Relay enabled";
  const useTls = relay.publicEndpoint != null ? relay.publicUseTls : relay.useTls;
  return `${useTls ? "wss" : "ws"}://${endpoint}`;
}

export function selectObservedRelayStatus(
  relay: RelayStatusConfig | null | undefined,
  fallback: unknown,
): unknown {
  if (relay == null) return fallback;
  return selectRelayStatus({ persisted: relay });
}
