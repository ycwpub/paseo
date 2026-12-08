import type { DaemonConnectionTransport } from "@getpaseo/client";
import type { ActiveConnection } from "@/runtime/host-runtime";
import { describeActiveConnection, type HostConnectionDisplay } from "./connection-display";

export function describeRuntimeConnection(
  connection: ActiveConnection,
  options: { isLocalHost?: boolean; transport?: DaemonConnectionTransport | null },
): HostConnectionDisplay {
  const transport = options.transport;
  if (transport && (connection.type === "relay" || connection.type === "directTcp")) {
    return describeActiveConnection(
      transport.type === "relay"
        ? { type: "relay", endpoint: transport.endpoint, display: "relay" }
        : { type: "directTcp", endpoint: transport.endpoint, display: transport.endpoint },
      options,
    );
  }
  return describeActiveConnection(connection, options);
}
