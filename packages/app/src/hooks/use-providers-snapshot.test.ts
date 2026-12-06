import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { compactProviderSnapshot } from "@getpaseo/protocol/provider-snapshot-codec";
import { draftAgentCommandsQueryKey } from "@/hooks/agent-commands-query";
import { applyProvidersSnapshotUpdate, type ProvidersSnapshotUpdate } from "@/data/push-router";
import {
  fetchProvidersSnapshot,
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
} from "./provider-snapshot-test-fixtures";

describe("providersSnapshotQueryKey", () => {
  it("uses separate keys for home and workspace scopes", () => {
    expect(providersSnapshotQueryKey(serverId)).toEqual(["providersSnapshot", serverId, "home"]);
    expect(providersSnapshotQueryKey(serverId, "/repo-a")).toEqual([
      "providersSnapshot",
      serverId,
      "cwd",
      "/repo-a",
    ]);
  });
});

describe("fetchProvidersSnapshot", () => {
  it("sends no cwd for the home scope", async () => {
    const client = createClient({ snapshots: [providersSnapshot([])] });

    await fetchProvidersSnapshot({ client, serverId, cwd: null, cache: createCache() });

    expect(client.getCalls).toEqual([{}]);
  });

  it("sends the workspace cwd for the workspace scope", async () => {
    const client = createClient({ snapshots: [providersSnapshot([])] });

    await fetchProvidersSnapshot({
      client,
      serverId,
      cwd: "/repo-a",
      cache: createCache(),
    });

    expect(client.getCalls).toEqual([{ cwd: "/repo-a" }]);
  });

  it("reuses a cached snapshot when the daemon reports its hash unchanged", async () => {
    const entries = [codexEntry("ready", [readyCodexModel])];
    const compactSnapshot = compactProviderSnapshot(entries);
    const cache = createCache({
      version: 2,
      hash: "snapshot-hash",
      generatedAt: "2026-01-01T00:00:00.000Z",
      compactSnapshot,
      entries,
    });
    const client = createClient({
      snapshots: [
        {
          entries: [],
          snapshotHash: "snapshot-hash",
          notModified: true,
          generatedAt: "2026-01-02T00:00:00.000Z",
          requestId: "snapshot-2",
        },
      ],
    });

    const snapshot = await fetchProvidersSnapshot({
      client,
      serverId,
      cwd: "/repo-a",
      cache,
    });

    expect(client.getCalls).toEqual([{ cwd: "/repo-a", ifNoneMatch: "snapshot-hash" }]);
    expect(snapshot.entries).toBe(entries);
    expect(cache.writes).toEqual([]);
  });

  it("persists a changed compact snapshot for the next launch", async () => {
    const entries = [codexEntry("ready", [readyCodexModel])];
    const compactSnapshot = compactProviderSnapshot(entries);
    const cache = createCache();
    const client = createClient({
      snapshots: [
        {
          entries,
          compactSnapshot,
          snapshotHash: "next-hash",
          generatedAt: "2026-01-02T00:00:00.000Z",
          requestId: "snapshot-2",
        },
      ],
    });

    await fetchProvidersSnapshot({ client, serverId, cwd: "/repo-a", cache });

    expect(cache.writes).toEqual([
      {
        serverId,
        cwd: "/repo-a",
        hash: "next-hash",
        generatedAt: "2026-01-02T00:00:00.000Z",
        compactSnapshot,
      },
    ]);
  });
});

describe("refreshAndApplyProvidersSnapshot", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
  });

  it("refreshes then re-fetches the home snapshot and writes it into the home query cache", async () => {
    const client = createClient({
      snapshots: [providersSnapshot([codexEntry("ready", [readyCodexModel])])],
    });

    await refreshAndApplyProvidersSnapshot({
      client,
      queryClient,
      serverId,
      cwd: null,
      providers: ["codex"],
      cache: createCache(),
    });

    expect(client.refreshCalls).toEqual([{ providers: ["codex"] }]);
    expect(client.getCalls).toEqual([{}]);
    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId))).toEqual(
      providersSnapshot([codexEntry("ready", [readyCodexModel])]),
    );
  });

  it("refreshes then re-fetches the workspace snapshot with the cwd preserved", async () => {
    const client = createClient({
      snapshots: [providersSnapshot([codexEntry("ready", [readyCodexModel])])],
    });

    await refreshAndApplyProvidersSnapshot({
      client,
      queryClient,
      serverId,
      cwd: "/repo-a",
      providers: ["codex"],
      cache: createCache(),
    });

    expect(client.refreshCalls).toEqual([{ cwd: "/repo-a", providers: ["codex"] }]);
    expect(client.getCalls).toEqual([{ cwd: "/repo-a" }]);
    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId, "/repo-a"))).toEqual(
      providersSnapshot([codexEntry("ready", [readyCodexModel])]),
    );
  });

  it("invalidates every scope under the server when refreshing the home snapshot", async () => {
    const client = createClient({ snapshots: [providersSnapshot([])] });
    queryClient.setQueryData(providersSnapshotQueryKey(serverId, "/repo-a"), providersSnapshot([]));
    queryClient.setQueryData(providersSnapshotQueryKey(serverId, "/repo-b"), providersSnapshot([]));

    await refreshAndApplyProvidersSnapshot({
      client,
      queryClient,
      serverId,
      cwd: null,
      cache: createCache(),
    });

    expect(
      queryClient.getQueryState(providersSnapshotQueryKey(serverId, "/repo-a"))?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(providersSnapshotQueryKey(serverId, "/repo-b"))?.isInvalidated,
    ).toBe(true);
  });

  it("does not invalidate sibling scopes when refreshing a workspace snapshot", async () => {
    const client = createClient({ snapshots: [providersSnapshot([])] });
    queryClient.setQueryData(providersSnapshotQueryKey(serverId), providersSnapshot([]));
    queryClient.setQueryData(providersSnapshotQueryKey(serverId, "/repo-b"), providersSnapshot([]));

    await refreshAndApplyProvidersSnapshot({
      client,
      queryClient,
      serverId,
      cwd: "/repo-a",
      cache: createCache(),
    });

    expect(queryClient.getQueryState(providersSnapshotQueryKey(serverId))?.isInvalidated).toBe(
      false,
    );
    expect(
      queryClient.getQueryState(providersSnapshotQueryKey(serverId, "/repo-b"))?.isInvalidated,
    ).toBe(false);
  });

  it("invalidates cached agent commands when refreshing providers", async () => {
    const client = createClient({ snapshots: [providersSnapshot([])] });
    const commandsKey = draftAgentCommandsQueryKey({
      serverId,
      draftConfig: { provider: "codex", cwd: "/repo-a" },
    });
    queryClient.setQueryData(commandsKey, [{ name: "compact", description: "", argumentHint: "" }]);

    await refreshAndApplyProvidersSnapshot({
      client,
      queryClient,
      serverId,
      cwd: "/repo-a",
      cache: createCache(),
    });

    expect(queryClient.getQueryState(commandsKey)?.isInvalidated).toBe(true);
  });
});

describe("applyProvidersSnapshotUpdate", () => {
  let queryClient: QueryClient;
  let unsubscribes: Array<() => void>;

  beforeEach(() => {
    queryClient = new QueryClient();
    unsubscribes = [];
  });

  afterEach(() => {
    unsubscribes.forEach((unsubscribe) => unsubscribe());
    queryClient.clear();
  });

  function observe(cwd?: string) {
    const queryKey = providersSnapshotQueryKey(serverId, cwd);
    if (!queryClient.getQueryData(queryKey)) {
      queryClient.setQueryData(queryKey, providersSnapshot([]));
    }
    const observer = new QueryObserver(queryClient, {
      queryKey,
      staleTime: Infinity,
      queryFn: async () => providersSnapshot([]),
    });
    unsubscribes.push(observer.subscribe(() => {}));
  }

  function updateMessage(entries: ProviderSnapshotEntry[], cwd?: string): ProvidersSnapshotUpdate {
    return {
      type: "providers_snapshot_update",
      payload: {
        ...(cwd ? { cwd } : {}),
        entries,
        generatedAt: "2026-01-01T00:00:01.000Z",
      },
    };
  }

  it("routes updates to an observed home query when the message carries no cwd", async () => {
    observe();
    await applyProvidersSnapshotUpdate({
      serverId,
      queryClient,
      client: createClient(),
      cache: createCache(),
      message: updateMessage([codexEntry("ready", [readyCodexModel])]),
    });

    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId))).toEqual({
      entries: [codexEntry("ready", [readyCodexModel])],
      generatedAt: "2026-01-01T00:00:01.000Z",
      requestId: "providers_snapshot_update",
    });
  });

  it("routes observed workspace updates to the matching scope without touching siblings", async () => {
    queryClient.setQueryData(providersSnapshotQueryKey(serverId, "/repo-b"), providersSnapshot([]));
    observe("/repo-a");
    await applyProvidersSnapshotUpdate({
      serverId,
      queryClient,
      client: createClient(),
      cache: createCache(),
      message: updateMessage([codexEntry("ready", [readyCodexModel])], "/repo-a"),
    });

    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId, "/repo-a"))).toEqual({
      cwd: "/repo-a",
      entries: [codexEntry("ready", [readyCodexModel])],
      generatedAt: "2026-01-01T00:00:01.000Z",
      requestId: "providers_snapshot_update",
    });
    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId, "/repo-b"))).toEqual(
      providersSnapshot([]),
    );
  });

  it("materializes and persists compact updates for an observed workspace", async () => {
    const entries = [codexEntry("ready", [readyCodexModel])];
    const compactSnapshot = compactProviderSnapshot(entries);
    const cache = createCache();
    const message = updateMessage(entries, "/repo-a");
    message.payload.compactSnapshot = compactSnapshot;
    message.payload.snapshotHash = "push-hash";
    observe("/repo-a");

    await applyProvidersSnapshotUpdate({
      serverId,
      queryClient,
      client: createClient(),
      message,
      cache,
    });

    expect(cache.writes).toEqual([
      expect.objectContaining({
        serverId,
        cwd: "/repo-a",
        hash: "push-hash",
        generatedAt: "2026-01-01T00:00:01.000Z",
        compactSnapshot,
      }),
    ]);
    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId, "/repo-a"))).toMatchObject({
      entries,
    });
  });

  it("applies Windows daemon updates to observed app-normalized workspace paths", async () => {
    const workspaceCwd = "C:/Users/Ezekiel Bulver/project";
    const daemonCwd = "C:\\Users\\Ezekiel Bulver\\project";
    queryClient.setQueryData(
      providersSnapshotQueryKey(serverId, workspaceCwd),
      providersSnapshot([codexEntry("loading")]),
    );

    observe(workspaceCwd);
    await applyProvidersSnapshotUpdate({
      serverId,
      queryClient,
      client: createClient(),
      cache: createCache(),
      message: updateMessage([codexEntry("ready", [readyCodexModel])], daemonCwd),
    });

    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId, workspaceCwd))).toEqual({
      cwd: daemonCwd,
      entries: [codexEntry("ready", [readyCodexModel])],
      generatedAt: "2026-01-01T00:00:01.000Z",
      requestId: "providers_snapshot_update",
    });
  });

  it("invalidates cached agent commands when an observed provider changes", async () => {
    const commandsKey = draftAgentCommandsQueryKey({
      serverId,
      draftConfig: { provider: "codex", cwd: "/repo-a" },
    });
    queryClient.setQueryData(commandsKey, [{ name: "compact", description: "", argumentHint: "" }]);

    observe("/repo-a");
    await applyProvidersSnapshotUpdate({
      serverId,
      queryClient,
      client: createClient(),
      cache: createCache(),
      message: updateMessage([codexEntry("ready", [readyCodexModel])], "/repo-a"),
    });

    expect(queryClient.getQueryState(commandsKey)?.isInvalidated).toBe(true);
  });

  it("does not fetch or create a query for an unopened workspace", async () => {
    const client = createClient();
    const cache = createCache();
    await applyProvidersSnapshotUpdate({
      serverId,
      queryClient,
      client,
      cache,
      message: updateMessage([codexEntry("ready")], "/unopened"),
    });
    expect(
      queryClient.getQueryData(providersSnapshotQueryKey(serverId, "/unopened")),
    ).toBeUndefined();
    expect(client.getCalls).toEqual([]);
    expect(cache.writes).toEqual([]);
  });

  it("invalidates an unobserved catalog without downloading or replacing it", async () => {
    const queryKey = providersSnapshotQueryKey(serverId, "/repo-a");
    const initial = providersSnapshot([codexEntry("loading")]);
    queryClient.setQueryData(queryKey, initial);
    const client = createClient();
    const cache = createCache();
    await applyProvidersSnapshotUpdate({
      serverId,
      queryClient,
      client,
      cache,
      message: updateMessage([codexEntry("ready")], "/repo-a"),
    });
    expect(queryClient.getQueryData(queryKey)).toEqual(initial);
    expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
    expect(client.getCalls).toEqual([]);
    expect(cache.writes).toEqual([]);
  });

  it("reuses a referenced body from the async hash cache without downloading", async () => {
    const entries = [codexEntry("ready", [readyCodexModel])];
    const compactSnapshot = compactProviderSnapshot(entries);
    const cache = createCache({
      version: 2,
      hash: "resident-hash",
      generatedAt: "2026-01-01T00:00:00.000Z",
      entries,
      compactSnapshot,
    });
    const message = updateMessage([], "/repo-a");
    message.payload.snapshotHash = "resident-hash";
    observe("/repo-a");
    const client = createClient();

    await applyProvidersSnapshotUpdate({ serverId, queryClient, client, cache, message });

    expect(client.getCalls).toEqual([]);
    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId, "/repo-a"))).toMatchObject({
      entries,
      compactSnapshot,
      snapshotHash: "resident-hash",
    });
  });

  it("downloads and materializes a missing referenced body for an observed workspace", async () => {
    const entries = [codexEntry("ready", [readyCodexModel])];
    const compactSnapshot = compactProviderSnapshot(entries);
    const client = createClient({
      snapshots: [
        {
          ...providersSnapshot([]),
          cwd: "/repo-a",
          compactSnapshot,
          snapshotHash: "missing-hash",
        },
      ],
    });
    const message = updateMessage([], "/repo-a");
    message.payload.snapshotHash = "missing-hash";
    observe("/repo-a");

    await applyProvidersSnapshotUpdate({
      serverId,
      queryClient,
      client,
      message,
      cache: createCache(),
    });

    expect(client.getCalls).toEqual([{ cwd: "/repo-a" }]);
    expect(queryClient.getQueryData(providersSnapshotQueryKey(serverId, "/repo-a"))).toMatchObject({
      entries,
      snapshotHash: "missing-hash",
    });
  });
});
