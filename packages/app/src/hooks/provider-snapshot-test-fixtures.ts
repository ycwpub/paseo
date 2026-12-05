import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { expandProviderSnapshot } from "@getpaseo/protocol/provider-snapshot-codec";
import type { CachedProviderSnapshot, ProviderSnapshotCache } from "@/data/provider-snapshot-cache";
import type { ProvidersSnapshotClient } from "@/data/provider-catalog-queries";

export type GetProvidersSnapshotResult = Awaited<ReturnType<DaemonClient["getProvidersSnapshot"]>>;
type RefreshProvidersSnapshotResult = Awaited<ReturnType<DaemonClient["refreshProvidersSnapshot"]>>;
type GetProvidersSnapshotOptions = Parameters<DaemonClient["getProvidersSnapshot"]>[0];
type RefreshProvidersSnapshotOptions = Parameters<DaemonClient["refreshProvidersSnapshot"]>[0];

interface FakeProvidersSnapshotClient extends ProvidersSnapshotClient {
  getCalls: GetProvidersSnapshotOptions[];
  refreshCalls: RefreshProvidersSnapshotOptions[];
}

export function createClient(
  input: {
    snapshots?: GetProvidersSnapshotResult[];
    refreshResult?: RefreshProvidersSnapshotResult;
  } = {},
): FakeProvidersSnapshotClient {
  const snapshots = [...(input.snapshots ?? [])];
  const refreshResult: RefreshProvidersSnapshotResult = input.refreshResult ?? {
    acknowledged: true,
    requestId: "refresh-1",
  };

  const getCalls: GetProvidersSnapshotOptions[] = [];
  const refreshCalls: RefreshProvidersSnapshotOptions[] = [];

  return {
    getCalls,
    refreshCalls,
    async getProvidersSnapshot(options) {
      getCalls.push(options ?? {});
      const next = snapshots.shift();
      if (!next) {
        throw new Error("No snapshot configured for getProvidersSnapshot call");
      }
      return next;
    },
    async refreshProvidersSnapshot(options) {
      refreshCalls.push(options ?? {});
      return refreshResult;
    },
  };
}

export function providersSnapshot(entries: ProviderSnapshotEntry[]): GetProvidersSnapshotResult {
  return {
    entries,
    generatedAt: "2026-01-01T00:00:00.000Z",
    requestId: "snapshot",
  };
}

export function codexEntry(
  status: ProviderSnapshotEntry["status"],
  models?: ProviderSnapshotEntry["models"],
): ProviderSnapshotEntry {
  return {
    provider: "codex",
    status,
    enabled: true,
    ...(models ? { models } : {}),
  };
}

export const readyCodexModel = { provider: "codex", id: "gpt-5.4", label: "GPT-5.4" } as const;
export const serverId = "server-1";

export function createCache(
  initial: CachedProviderSnapshot | null = null,
): ProviderSnapshotCache & {
  writes: Parameters<ProviderSnapshotCache["write"]>[0][];
} {
  const writes: Parameters<ProviderSnapshotCache["write"]>[0][] = [];
  return {
    writes,
    async read() {
      return initial;
    },
    async readHash(_serverId, hash) {
      return initial?.hash === hash ? initial : null;
    },
    async materialize(_serverId, snapshot) {
      const compactSnapshot =
        snapshot.compactSnapshot ??
        (snapshot.snapshotHash === initial?.hash ? initial?.compactSnapshot : undefined);
      return compactSnapshot
        ? {
            ...snapshot,
            compactSnapshot,
            entries: expandProviderSnapshot(compactSnapshot),
          }
        : snapshot;
    },
    async write(input) {
      writes.push(input);
    },
  };
}
