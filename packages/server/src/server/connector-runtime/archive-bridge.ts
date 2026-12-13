import {
  ArchiveLoopPageSchema,
  type ArchiveLoopPage,
  type ArchiveScope,
} from "@getpaseo/protocol/knowledge-archive";
import type { ArchiveLoopPort } from "../knowledge-archive/archive-loop.js";
import type { ConnectorAdapter, ConnectorIdentity } from "./connector-service.js";

/**
 * Read-only bridge from a connector's `archive`/`history` read port to the
 * archive loop contract. It only normalizes already-authorized connector JSON
 * into `ArchiveLoopPage`; ingestion and cursor authority stay with the archive
 * service. It imports connector types only and edits no existing connector file.
 */
export interface ConnectorArchiveSource {
  sourceId: string;
  ownerId: string;
  scope: ArchiveScope;
}

export function connectorArchiveSource(identity: ConnectorIdentity): ConnectorArchiveSource {
  const ownerId = identity.ownerId;
  const scope: ArchiveScope =
    identity.scopeId === `personal:${ownerId}`
      ? { type: "owner" }
      : { type: "project", id: identity.scopeId };
  return {
    sourceId: `connector:${identity.scopeId}:${identity.connectorId}`,
    ownerId,
    scope,
  };
}

export function createConnectorArchiveBridge(
  adapter: ConnectorAdapter,
  identity: ConnectorIdentity,
): {
  capability: "archive" | "history";
  loopPort: ArchiveLoopPort;
  source: ConnectorArchiveSource;
} {
  const capability: "archive" | "history" = adapter.capabilities?.includes("archive")
    ? "archive"
    : "history";
  const port = adapter[capability];
  if (typeof port !== "function") throw new Error("Connector has no archive/history read port");
  return {
    capability,
    loopPort: {
      async readPage({ cursor, limit, signal }): Promise<ArchiveLoopPage> {
        return ArchiveLoopPageSchema.parse(await port({ cursor, limit }, signal));
      },
    },
    source: connectorArchiveSource(identity),
  };
}
