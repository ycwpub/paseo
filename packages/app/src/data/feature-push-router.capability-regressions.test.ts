import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  LarkSubstituteModeSchema,
  type MutableDaemonConfig,
  type SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { daemonPairingQueryKey } from "@/data/daemon-pairing-model";
import {
  invalidateFeatureServerDataQueriesAfterReconnect,
  mountFeatureServerDataPushRouter,
} from "@/data/feature-push-router";
import { larkChannelQueryKey } from "@/data/lark-channel";
import { mcpServersQueryKey } from "@/data/mcp";
import { pluginsQueryKey } from "@/data/plugin";
import { skillsQueryKey } from "@/data/skill";
import { teamsQueryKey } from "@/data/team";
import { replicaQueryOptions } from "@/data/query";

type FeatureMessage = Extract<
  SessionOutboundMessage,
  { type: "status" | "channel.lark.status_changed" | "channel.lark.substitute.changed" }
>;
type FeatureMessageType = FeatureMessage["type"];

function createFeaturePushClient() {
  const handlers = new Map<FeatureMessageType, Set<(message: never) => void>>();
  return {
    client: {
      on<TType extends FeatureMessageType>(
        type: TType,
        handler: (message: Extract<FeatureMessage, { type: TType }>) => void,
      ) {
        const listeners = handlers.get(type) ?? new Set();
        listeners.add(handler as (message: never) => void);
        handlers.set(type, listeners);
        return () => listeners.delete(handler as (message: never) => void);
      },
    },
    emit(message: FeatureMessage) {
      for (const handler of handlers.get(message.type) ?? []) {
        handler(message as never);
      }
    },
  };
}

describe("feature server data push router", () => {
  it("replaces an inactive substitute list with personal modes from another window", () => {
    const queryClient = new QueryClient();
    const fake = createFeaturePushClient();
    const key = ["lark-substitute-modes", "server-1"];
    const otherKey = ["lark-substitute-modes", "server-2"];
    queryClient.setQueryData(key, [{ id: "deleted-bot-mode" }]);
    queryClient.setQueryData(otherKey, [{ id: "other-host-mode" }]);
    const unmount = mountFeatureServerDataPushRouter({
      client: fake.client,
      queryClient,
      serverId: "server-1",
    });
    const mode = LarkSubstituteModeSchema.parse({
      id: "personal-oncall",
      name: "oncall处理",
      enabled: true,
      botId: "",
      readIdentity: { type: "user", accountId: "personal-user" },
      replyIdentity: { type: "user", accountId: "personal-user" },
      disclosure: { enabled: false, prompt: "" },
      target: { kind: "workspace", cwd: null, workspaceId: null },
      createdAt: "2026-12-13T05:34:01.218Z",
      updatedAt: "2026-12-13T05:34:01.218Z",
    });
    fake.emit({ type: "channel.lark.substitute.changed", payload: { modes: [mode] } });
    expect(queryClient.getQueryData(key)).toEqual([mode]);
    expect(queryClient.getQueryData(otherKey)).toEqual([{ id: "other-host-mode" }]);
    fake.emit({ type: "channel.lark.substitute.changed", payload: { modes: [] } });
    expect(queryClient.getQueryData(key)).toEqual([]);
    unmount();
    fake.emit({ type: "channel.lark.substitute.changed", payload: { modes: [mode] } });
    expect(queryClient.getQueryData(key)).toEqual([]);
    queryClient.clear();
  });

  it("refetches an inactive substitute replica after reconnect when its page opens again", async () => {
    const queryClient = new QueryClient();
    const key = ["lark-substitute-modes", "server-1"];
    queryClient.setQueryData(key, ["deleted-bot-mode"]);
    invalidateFeatureServerDataQueriesAfterReconnect({ queryClient, serverId: "server-1" });
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    const observer = new QueryObserver(
      queryClient,
      replicaQueryOptions({
        queryKey: key,
        pushEvent: "channel.lark.substitute.changed",
        queryFn: async () => ["personal-oncall"],
      }),
    );
    const refreshed = new Promise<unknown>((resolve) => {
      const unsubscribe = observer.subscribe((result) => {
        if (!result.isFetching) {
          unsubscribe();
          resolve(result.data);
        }
      });
    });
    expect(await refreshed).toEqual(["personal-oncall"]);
    observer.destroy();
    queryClient.clear();
  });

  it("normalizes daemon config and routes Lark status until detached", () => {
    const queryClient = new QueryClient();
    const fake = createFeaturePushClient();
    const serverId = "server-1";
    const pairingKey = daemonPairingQueryKey(serverId);
    queryClient.setQueryData(pairingKey, []);
    const unmount = mountFeatureServerDataPushRouter({
      client: fake.client,
      queryClient,
      serverId,
    });
    const legacyConfig = {
      mcp: { injectIntoAgents: true },
      browserTools: { enabled: false },
      clientAccess: { requireApproval: true },
      projectIndexing: { updateIntervalMinutes: 1440 },
      relay: { local: { enabled: true, listen: "10.0.0.8:6769" } },
      providers: {},
      metadataGeneration: { providers: [] },
      autoArchiveAfterMerge: false,
      enableTerminalAgentHooks: false,
      appendSystemPrompt: "",
    } as unknown as MutableDaemonConfig;

    fake.emit({
      type: "status",
      payload: { status: "daemon_config_changed", config: legacyConfig },
    });
    fake.emit({
      type: "channel.lark.status_changed",
      payload: {
        status: {
          enabled: true,
          connectionStatus: "connected",
          error: null,
          appId: null,
          hasAppSecret: false,
          hasEncryptKey: false,
          hasVerificationToken: false,
          domain: "feishu",
          target: { kind: "workspace", cwd: null, workspaceId: null },
          substitute: { enabled: false, openId: null, name: null },
          bot: null,
          pendingPairings: [],
          authorizedUsers: [],
          activeBotId: null,
          bots: [],
        },
      },
    });

    expect(
      queryClient.getQueryData<MutableDaemonConfig>(daemonConfigQueryKey(serverId))?.relay,
    ).toEqual({
      endpoints: [],
      pairingBaseUrls: [],
      local: { enabled: true, listen: "10.0.0.8:6769" },
    });
    expect(queryClient.getQueryState(pairingKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryData(larkChannelQueryKey(serverId))).toMatchObject({
      connectionStatus: "connected",
    });

    unmount();
  });

  it("invalidates feature-owned query roots after reconnect", () => {
    const queryClient = new QueryClient();
    const serverId = "server-1";
    const keys = [
      daemonPairingQueryKey(serverId),
      larkChannelQueryKey(serverId),
      ["lark-substitute-modes", serverId],
      teamsQueryKey(serverId),
      mcpServersQueryKey(serverId),
      skillsQueryKey(serverId),
      pluginsQueryKey(serverId),
    ];
    for (const key of keys) queryClient.setQueryData(key, {});

    invalidateFeatureServerDataQueriesAfterReconnect({ queryClient, serverId });

    for (const key of keys) {
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
  });
});
