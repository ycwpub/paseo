import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { compactProviderSnapshot } from "@getpaseo/protocol/provider-snapshot-codec";
import { createProviderSnapshotCache } from "@/data/provider-snapshot-cache";
import { applyProvidersSnapshotUpdate, type ProvidersSnapshotUpdate } from "@/data/push-router";
import {
  fetchProvidersSnapshot,
  refetchProvidersSnapshotOnSelectorOpen,
  refreshAndApplyProvidersSnapshot,
} from "@/data/provider-catalog-queries";
import { providersSnapshotQueryKey } from "@/data/providers-snapshot";
import {
  codexEntry,
  createCache,
  createClient,
  providersSnapshot,
  readyCodexModel,
  serverId,
  type GetProvidersSnapshotResult,
} from "./provider-snapshot-test-fixtures";

describe("refetchProvidersSnapshotOnSelectorOpen", () => {
  it.each(["selector", "manual"] as const)(
    "keeps the pushed catalog in memory and storage during a late %s cache write",
    async (flow) => {
      const queryClient = new QueryClient();
      const queryKey = providersSnapshotQueryKey(serverId, "/repo-a");
      const oldEntries = [codexEntry("ready", [readyCodexModel])];
      const newEntries = [
        codexEntry("ready", [{ provider: "codex", id: "ferry-gpt-6-2-sol", label: "GPT-6.2" }]),
      ];
      const values = new Map<string, string>();
      let releaseWrite!: () => void;
      let writeStarted = false;
      const cache = createProviderSnapshotCache({
        async getItem(key) {
          return values.get(key) ?? null;
        },
        async setItem(key, value) {
          if (JSON.parse(value).hash === "old-hash") {
            writeStarted = true;
            await new Promise<void>((resolve) => {
              releaseWrite = resolve;
            });
          }
          values.set(key, value);
        },
        async removeItem(key) {
          values.delete(key);
        },
        async getAllKeys() {
          return [...values.keys()];
        },
        async multiGet(keys) {
          return keys.map((key) => [key, values.get(key) ?? null] as const);
        },
        async multiRemove(keys) {
          for (const key of keys) values.delete(key);
        },
      });
      const client = createClient({
        snapshots: [
          {
            ...providersSnapshot(oldEntries),
            compactSnapshot: compactProviderSnapshot(oldEntries),
            snapshotHash: "old-hash",
          },
        ],
      });
      queryClient.setQueryData(queryKey, providersSnapshot(oldEntries));
      const observer = new QueryObserver(queryClient, {
        queryKey,
        staleTime: Infinity,
        queryFn: ({ signal }) =>
          fetchProvidersSnapshot({ client, serverId, cwd: "/repo-a", cache, signal }),
      });
      const unsubscribe = observer.subscribe(() => {});
      try {
        const reading =
          flow === "selector"
            ? refetchProvidersSnapshotOnSelectorOpen(queryClient, queryKey)
            : refreshAndApplyProvidersSnapshot({
                client,
                queryClient,
                serverId,
                cwd: "/repo-a",
                cache,
              });
        await vi.waitFor(() => expect(writeStarted).toBe(true));
        const pushing = applyProvidersSnapshotUpdate({
          serverId,
          queryClient,
          client: createClient(),
          cache,
          message: {
            type: "providers_snapshot_update",
            payload: {
              cwd: "/repo-a",
              entries: newEntries,
              generatedAt: "2026-01-01T00:00:01.000Z",
              compactSnapshot: compactProviderSnapshot(newEntries),
              snapshotHash: "new-hash",
            },
          },
        });
        releaseWrite();
        await reading;
        await pushing;
        expect(queryClient.getQueryData<GetProvidersSnapshotResult>(queryKey)?.entries).toEqual(
          newEntries,
        );
        expect((await cache.read(serverId, "/repo-a"))?.hash).toBe("new-hash");
      } finally {
        unsubscribe();
        queryClient.clear();
      }
    },
  );

  it("keeps a pushed catalog when an older read finishes afterward", async () => {
    const queryClient = new QueryClient();
    const queryKey = providersSnapshotQueryKey(serverId, "/repo-a");
    const oldEntries = [codexEntry("ready", [readyCodexModel])];
    const newEntries = [
      codexEntry("ready", [{ provider: "codex", id: "ferry-gpt-6-2-sol", label: "GPT-6.2" }]),
    ];
    queryClient.setQueryData(queryKey, providersSnapshot(oldEntries));
    let finishRead!: (value: GetProvidersSnapshotResult) => void;
    let finishQuery!: () => void;
    const queryFinished = new Promise<void>((resolve) => {
      finishQuery = resolve;
    });
    const cache = createCache();
    const client = createClient();
    client.getProvidersSnapshot = vi.fn(
      () =>
        new Promise<GetProvidersSnapshotResult>((resolve) => {
          finishRead = resolve;
        }),
    );
    const observer = new QueryObserver(queryClient, {
      queryKey,
      staleTime: Infinity,
      queryFn: async ({ signal }) => {
        try {
          return await fetchProvidersSnapshot({ client, serverId, cwd: "/repo-a", cache, signal });
        } finally {
          finishQuery();
        }
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    try {
      const reading = refetchProvidersSnapshotOnSelectorOpen(queryClient, queryKey);
      await vi.waitFor(() => expect(client.getProvidersSnapshot).toHaveBeenCalledTimes(1));
      const message: ProvidersSnapshotUpdate = {
        type: "providers_snapshot_update",
        payload: {
          cwd: "/repo-a",
          entries: newEntries,
          generatedAt: "2026-01-01T00:00:01.000Z",
          compactSnapshot: compactProviderSnapshot(newEntries),
          snapshotHash: "new-hash",
        },
      };
      await applyProvidersSnapshotUpdate({
        serverId,
        queryClient,
        client: createClient(),
        message,
        cache,
      });
      finishRead({
        ...providersSnapshot(oldEntries),
        compactSnapshot: compactProviderSnapshot(oldEntries),
        snapshotHash: "old-hash",
      });
      await reading;
      await queryFinished;
      expect(queryClient.getQueryData<GetProvidersSnapshotResult>(queryKey)?.entries).toEqual(
        newEntries,
      );
      expect(cache.writes.map((write) => write.hash)).toEqual(["new-hash"]);
    } finally {
      unsubscribe();
      queryClient.clear();
    }
  });

  it.each([{ models: [] }, { models: [readyCodexModel] }])(
    "reads the daemon for a fresh ready catalog without forcing discovery",
    async ({ models }) => {
      const queryClient = new QueryClient();
      const queryKey = providersSnapshotQueryKey(serverId, "/repo-a");
      const initial = providersSnapshot([codexEntry("ready", models)]);
      queryClient.setQueryData(queryKey, initial);
      const client = createClient({ snapshots: [providersSnapshot([])] });
      const observer = new QueryObserver(queryClient, {
        queryKey,
        staleTime: Infinity,
        queryFn: () =>
          fetchProvidersSnapshot({
            client,
            serverId,
            cwd: "/repo-a",
            cache: createCache(),
          }),
      });
      const unsubscribe = observer.subscribe(() => {});
      try {
        expect(observer.getCurrentResult().isStale).toBe(false);
        await refetchProvidersSnapshotOnSelectorOpen(queryClient, queryKey);
        expect(client.getCalls).toEqual([{ cwd: "/repo-a" }]);
        expect(client.refreshCalls).toEqual([]);
      } finally {
        unsubscribe();
        queryClient.clear();
      }
    },
  );

  it("does not fetch a sibling workspace", async () => {
    const queryClient = new QueryClient();
    function observeWorkspace(cwd: string) {
      const queryKey = providersSnapshotQueryKey(serverId, cwd);
      queryClient.setQueryData(queryKey, providersSnapshot([]));
      const queryFn = vi.fn(async () => providersSnapshot([]));
      const observer = new QueryObserver(queryClient, {
        queryKey,
        queryFn,
        staleTime: Infinity,
      });
      return { queryKey, queryFn, unsubscribe: observer.subscribe(() => {}) };
    }
    const selected = observeWorkspace("/repo-a");
    const sibling = observeWorkspace("/repo-b");
    try {
      await refetchProvidersSnapshotOnSelectorOpen(queryClient, selected.queryKey);
      expect(selected.queryFn).toHaveBeenCalledTimes(1);
      expect(sibling.queryFn).not.toHaveBeenCalled();
    } finally {
      selected.unsubscribe();
      sibling.unsubscribe();
      queryClient.clear();
    }
  });
});
