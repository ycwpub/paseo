import { useRef, ReactNode, useCallback, useEffect } from "react";
import { Buffer } from "buffer";
import { AppState } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useClientActivity } from "@/hooks/use-client-activity";
import { useAppVisible } from "@/hooks/use-app-visible";
import { startPushNotifications } from "@/push-notifications";
import {
  createSetAgentInitializing,
  refreshAgentInitializationTimeout,
} from "@/hooks/use-agent-initialization";
import type { StreamItem } from "@/types/stream";
import { planTimelineTailFetch } from "@/timeline/resume-sync-plan";
import { requestResumeTimelineReplacement } from "@/timeline/resume-timeline-replacement";
import {
  createTimelineTailReplacementRequestId,
  createTimelineTailReplacementTracker,
} from "@/timeline/timeline-tail-replacement-tracker";
import {
  createTimelineResponseDelivery,
  fetchAndDeliverTimelineResponse,
  type TimelineResponseDelivery,
} from "@/timeline/timeline-response-delivery";
import { type TimelineResponsePayload } from "@/timeline/viewed-timeline-sync";
import type { ResumableViewedTimelineOwner } from "@/timeline/resumable-viewed-timeline-sync";
import type { AgentAttachment, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { parseServerInfoStatusPayload } from "@getpaseo/protocol/messages";
import {
  type AgentAttentionNotificationPayload,
  type NotificationPermissionRequest,
} from "@getpaseo/protocol/agent-attention-notification";

import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentSessionConfig } from "@getpaseo/protocol/agent-types";
import type { GitSetupOptions } from "@getpaseo/protocol/messages";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { getHostRuntimeStore, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useVoiceAudioEngineOptional, useVoiceRuntimeOptional } from "@/contexts/voice-context";
import type { AudioPlaybackSource } from "@/audio";
import {
  selectAgentTimelineState,
  toDaemonServerInfo,
  useSessionStore,
  type SessionState,
} from "@/stores/session-store";
import { useWorkspaceSetupStore } from "@/stores/workspace-setup-store";
import { recordBrowserNotification, sendOsNotification } from "@/utils/os-notifications";
import { browserSessionKey } from "@/notifications/browser-center";
import { handleAgentTurnIsland, showAgentAttentionIsland } from "@/desktop/island/agent-island";
import { signalDesktopAttention } from "@/desktop/attention/desktop-attention";
import {
  getAgentAttentionRouting,
  getDesktopAgentAttentionDecision,
} from "@/desktop/attention/agent-attention-policy";
import { getIsAppActivelyVisible, getIsAppVisible } from "@/utils/app-visibility";
import {
  getInitKey,
  getInitDeferred,
  createInitDeferred,
  rejectInitDeferred,
} from "@/utils/agent-initialization";
import { encodeImages } from "@/utils/encode-images";
import { derivePendingPermissionKey } from "@/utils/agent-snapshots";
import type { AttachmentMetadata } from "@/attachments/types";
import { useToast } from "@/contexts/toast-context";
import { toErrorMessage } from "@/utils/error-messages";
import { showProviderNoticeToast } from "@/utils/provider-notice-toast";
import { applyCheckoutStatusUpdateFromEvent } from "@/git/checkout-status-cache";
import { useProviderSubagentStore } from "@/subagents/provider-store";
import { observeOpenWorkspaceAgentIds } from "@/stores/workspace-layout-store";
import {
  agentBrowserNotificationEvent,
  deliverPluginOsNotification,
  getCurrentNotificationPreferences,
  resolveAgentAttentionNotification,
  shouldDispatchAgentAttentionNotification,
} from "./session-notifications";
import { UsageNotificationConsumer } from "@/usage/usage-notification-consumer";
import { RunLivenessNotificationConsumer } from "@/agent-stream/wait-state/run-liveness-notification-consumer";

// Re-export types from session-store and draft-store for backward compatibility
export type { DraftInput } from "@/stores/draft-store";
export type {
  Agent,
  ExplorerEntry,
  ExplorerFile,
  ExplorerEntryKind,
  ExplorerFileKind,
  ExplorerEncoding,
  AgentFileExplorerState,
} from "@/stores/session-store";

type AudioOutputPayload = Extract<SessionOutboundMessage, { type: "audio_output" }>["payload"];

interface BufferedAudioChunk {
  chunkIndex: number;
  audio: string;
  format: string;
  id: string;
}

function decodeBase64Chunk(base64: string): Uint8Array {
  return Buffer.from(base64, "base64");
}

function buildAudioPlaybackSource(chunks: BufferedAudioChunk[]): AudioPlaybackSource {
  const decodedChunks = chunks.map((chunk) => decodeBase64Chunk(chunk.audio));
  const totalSize = decodedChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Uint8Array(totalSize);
  let offset = 0;
  for (const chunk of decodedChunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  const format = chunks[0]?.format ?? "pcm";
  let mimeType: string;
  if (format === "pcm") mimeType = "audio/pcm;rate=24000;bits=16";
  else if (format === "mp3") mimeType = "audio/mpeg";
  else mimeType = `audio/${format}`;

  const bytes = output.slice();
  return {
    size: bytes.byteLength,
    type: mimeType,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

const findLatestAssistantMessageText = (items: StreamItem[]): string | null => {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === "assistant_message") {
      return item.text;
    }
  }
  return null;
};

const getLatestPermissionRequest = (
  session: SessionState | undefined,
  agentId: string,
): NotificationPermissionRequest | null => {
  if (!session) {
    return null;
  }

  let latest: NotificationPermissionRequest | null = null;
  for (const pending of session.pendingPermissions.values()) {
    if (pending.agentId === agentId) {
      latest = pending.request;
    }
  }
  if (latest) {
    return latest;
  }

  const agentPending = session.agents.get(agentId)?.pendingPermissions;
  if (agentPending && agentPending.length > 0) {
    return agentPending[agentPending.length - 1] as NotificationPermissionRequest;
  }

  return null;
};

type WorkspaceSetupProgressPayload = Extract<
  SessionOutboundMessage,
  { type: "workspace_setup_progress" }
>["payload"];

function notifyVoiceAbortFailure(
  data: Extract<SessionOutboundMessage, { type: "activity_log" }>["payload"],
  notifyError: (message: string) => void,
): void {
  if (data.type === "error" && data.metadata?.voiceAbortFailed === true) {
    notifyError(data.content);
  }
}

interface SessionProviderSharedProps {
  children: ReactNode;
  serverId: string;
}

interface SessionProviderClientProps extends SessionProviderSharedProps {
  client: DaemonClient;
}

export type SessionProviderProps = SessionProviderClientProps;

function SessionProviderWithClient({ children, serverId, client }: SessionProviderClientProps) {
  return (
    <SessionProviderInternal serverId={serverId} client={client}>
      <UsageNotificationConsumer serverId={serverId} />
      <RunLivenessNotificationConsumer serverId={serverId} />
      {children}
    </SessionProviderInternal>
  );
}

// SessionProvider: Daemon client message handler that updates Zustand store
export function SessionProvider(props: SessionProviderProps) {
  return <SessionProviderWithClient {...props} />;
}

function SessionProviderInternal({ children, serverId, client }: SessionProviderClientProps) {
  const { t } = useTranslation();
  const voiceRuntime = useVoiceRuntimeOptional();
  const voiceAudioEngine = useVoiceAudioEngineOptional();
  const queryClient = useQueryClient();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const toast = useToast();

  // Zustand store actions
  const setIsPlayingAudio = useSessionStore((state) => state.setIsPlayingAudio);
  const setAgentStreamTail = useSessionStore((state) => state.setAgentStreamTail);
  const setAgentStreamHead = useSessionStore((state) => state.setAgentStreamHead);
  const clearAgentStreamHead = useSessionStore((state) => state.clearAgentStreamHead);
  const setInitializingAgents = useSessionStore((state) => state.setInitializingAgents);
  const bumpHistorySyncGeneration = useSessionStore((state) => state.bumpHistorySyncGeneration);
  const setAgents = useSessionStore((state) => state.setAgents);
  const flushAgentLastActivity = useSessionStore((state) => state.flushAgentLastActivity);
  const setPendingPermissions = useSessionStore((state) => state.setPendingPermissions);
  const updateSessionServerInfo = useSessionStore((state) => state.updateSessionServerInfo);
  const setViewedTimelineSync = useSessionStore((state) => state.setViewedTimelineSync);
  const applyWorkspaceSetupSnapshot = useWorkspaceSetupStore((state) => state.applySnapshot);

  // Track focused agent for heartbeat
  const focusedAgentId = useSessionStore(
    (state) => state.sessions[serverId]?.focusedAgentId ?? null,
  );
  const focusedTerminalId = useSessionStore(
    (state) => state.sessions[serverId]?.focusedTerminalId ?? null,
  );
  const historySyncGeneration = useSessionStore(
    (state) => state.sessions[serverId]?.historySyncGeneration ?? 0,
  );
  const lastHistorySyncGenerationRef = useRef(historySyncGeneration);
  const _sessionStateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attentionNotifiedRef = useRef<Map<string, number>>(new Map());
  const appStateRef = useRef(AppState.currentState);
  const timelineTailReplacementTracker = useRef(createTimelineTailReplacementTracker());
  const viewedTimelineSyncRef = useRef<ResumableViewedTimelineOwner | null>(null);
  const timelineResponseDeliveryRef = useRef<TimelineResponseDelivery | null>(null);
  const audioOutputBuffersRef = useRef<Map<string, BufferedAudioChunk[]>>(new Map());
  const activeAudioGroupsRef = useRef<Set<string>>(new Set());
  const isAppVisible = useAppVisible();

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
    });

    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    viewedTimelineSyncRef.current?.setActive(isAppVisible);
  }, [isAppVisible]);

  const handleAppResumed = useCallback(
    (awayMs: number) => {
      if (awayMs >= 60_000) {
        bumpHistorySyncGeneration(serverId);
      }
    },
    [bumpHistorySyncGeneration, serverId],
  );

  // Client activity tracking (heartbeat, push token registration)
  useClientActivity({
    client,
    focusedAgentId,
    focusedTerminalId,
    onAppResumed: handleAppResumed,
  });
  useEffect(() => startPushNotifications({ client, serverId }), [client, serverId]);

  const notifyAgentAttention = useCallback(
    (params: {
      agentId: string;
      reason: "finished" | "error" | "permission";
      timestamp: string;
      shouldNotify: boolean;
      notification?: AgentAttentionNotificationPayload;
    }) => {
      const appState = appStateRef.current;
      const session = useSessionStore.getState().sessions[serverId];
      const attentionFocusedAgentId = session?.focusedAgentId ?? null;
      const agent = session?.agents?.get(params.agentId);
      const head = session?.agentStreamHead.get(params.agentId) ?? [];
      const tail = session?.agentStreamTail.get(params.agentId) ?? [];
      const assistantMessage =
        findLatestAssistantMessageText(head) ?? findLatestAssistantMessageText(tail);
      const permissionRequest = getLatestPermissionRequest(session, params.agentId);
      const workspaceId = agent?.workspaceId;
      const notification = resolveAgentAttentionNotification({
        notification: params.notification,
        reason: params.reason,
        serverId,
        workspaceId,
        agentId: params.agentId,
        assistantMessage,
        permissionRequest,
      });
      showAgentAttentionIsland({
        serverId,
        agentId: params.agentId,
        agentTitle: agent?.title,
        reason: params.reason,
        notification,
      });
      const browserNotification = agentBrowserNotificationEvent(serverId, params);
      recordBrowserNotification({
        ...browserNotification,
        title: notification?.title,
      });
      if (!shouldDispatchAgentAttentionNotification(params)) {
        return;
      }
      const isActivelyVisible = getIsAppActivelyVisible(appState);
      const isAwayFromAgent = !isActivelyVisible || attentionFocusedAgentId !== params.agentId;
      if (!isAwayFromAgent) {
        return;
      }

      const timestampMs = new Date(params.timestamp).getTime();
      const lastNotified = attentionNotifiedRef.current.get(params.agentId);
      if (lastNotified && lastNotified >= timestampMs) {
        return;
      }
      attentionNotifiedRef.current.set(params.agentId, timestampMs);

      if (!notification) {
        return;
      }

      void sendOsNotification({
        title: notification.title,
        body: notification.body,
        data: notification.data,
        browserNotification,
      });
    },
    [serverId],
  );

  useEffect(() => {
    const serverInfo = client.getLastServerInfoMessage();
    if (!serverInfo) {
      return;
    }

    updateSessionServerInfo(serverId, toDaemonServerInfo(serverInfo));
  }, [client, serverId, updateSessionServerInfo]);

  useEffect(() => {
    const unregister = voiceRuntime?.registerSession({
      serverId,
      setVoiceMode: async (enabled, agentId) => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        await client.setVoiceMode(enabled, agentId);
      },
      sendVoiceAudioChunk: async (audioData, mimeType) => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        await client.sendVoiceAudioChunk(audioData, mimeType);
      },
      audioPlayed: async (chunkId) => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        await client.audioPlayed(chunkId);
      },
      abortRequest: async () => {
        if (!client) {
          throw new Error(t("common.errors.daemonUnavailable"));
        }
        await client.abortRequest();
      },
      setAssistantAudioPlaying: (isPlaying) => {
        setIsPlayingAudio(serverId, isPlaying);
      },
    });
    return () => unregister?.();
  }, [client, serverId, setIsPlayingAudio, t, voiceRuntime]);

  useEffect(() => {
    voiceRuntime?.updateSessionConnection(serverId, isConnected);
  }, [isConnected, serverId, voiceRuntime]);

  // If the client drops mid-initialization, clear pending flags
  useEffect(() => {
    if (!isConnected) {
      flushAgentLastActivity();
      setInitializingAgents(serverId, new Map());
    }
  }, [flushAgentLastActivity, serverId, isConnected, setInitializingAgents]);

  const applyWorkspaceSetupProgress = useCallback(
    (payload: WorkspaceSetupProgressPayload) => {
      applyWorkspaceSetupSnapshot({
        serverId,
        workspaceId: payload.workspaceId,
        snapshot: payload,
      });
    },
    [serverId, applyWorkspaceSetupSnapshot],
  );

  const applyTimelineResponse = useCallback((receivedPayload: TimelineResponsePayload) => {
    const payload = timelineTailReplacementTracker.current.apply(receivedPayload);
    const delivery = timelineResponseDeliveryRef.current;
    if (!delivery) throw new Error("Timeline response delivery is unavailable");
    delivery.deliver(payload);
  }, []);

  useEffect(() => {
    const setAgentInitializing = createSetAgentInitializing(serverId, setInitializingAgents);
    const sync = getHostRuntimeStore().createViewedTimelineOwner(serverId, {
      canCheckFreshness: () =>
        client.getLastServerInfoMessage()?.features?.timelineFreshnessCheck === true,
      observe: (agentIds, cursors) => {
        const observation = client.observeTimeline(agentIds, { cursors });
        observation.subscribe({
          snapshot: () => {},
          update: (message) => {
            if (message.type === "agent_stream") {
              const { agentId, event, timestamp, seq, epoch } = message.payload;
              if (
                event.type === "turn_started" ||
                event.type === "turn_completed" ||
                event.type === "turn_failed" ||
                event.type === "turn_canceled"
              ) {
                voiceRuntime?.onTurnEvent(serverId, agentId, event.type);
              }
              const agent = useSessionStore.getState().sessions[serverId]?.agents.get(agentId);
              handleAgentTurnIsland({
                serverId,
                agentId,
                eventType: event.type,
                agentTitle: agent?.title,
                workspaceId: agent?.workspaceId,
                body: t("settings.notifications.islandWorking"),
              });
              sync.applyStreamEvent(agentId, {
                event,
                seq,
                epoch,
                timestamp: new Date(timestamp),
              });
            } else if (message.type === "agent.timeline.rewind") {
              const { agentId, epoch, seq, retireFromSeq } = message.payload;
              sync.applyStreamEvent(agentId, {
                event: { type: "rewind", retireFromSeq },
                seq,
                epoch,
                timestamp: new Date(),
              });
            } else if (message.type === "agent.timeline.replacement") {
              void requestResumeTimelineReplacement(
                {
                  fetchAgentTimeline: (agentId, request) =>
                    getHostRuntimeStore().fetchAgentTimeline(serverId, agentId, request),
                },
                message.payload.agentId,
              ).catch((error: unknown) => {
                console.warn("[Session] timeline replacement refresh failed", { serverId, error });
              });
            }
          },
        });
        return observation;
      },
      readCursor: (agentId) => {
        const timeline = selectAgentTimelineState(
          useSessionStore.getState().sessions[serverId],
          agentId,
        );
        return timeline.status === "synced" && timeline.range
          ? { epoch: timeline.range.epoch, endSeq: timeline.range.endSeq }
          : undefined;
      },
      fetchPage: async (agentId, request) => {
        const session = useSessionStore.getState().sessions[serverId];
        const initKey = getInitKey(serverId, agentId);
        const shouldInitialize = selectAgentTimelineState(session, agentId).status !== "synced";
        if (shouldInitialize) {
          if (!getInitDeferred(initKey)) {
            const deferred = createInitDeferred(initKey, request.direction ?? "tail");
            void deferred.promise.catch(() => undefined);
          }
          refreshAgentInitializationTimeout({
            key: initKey,
            agentId,
            setAgentInitializing,
          });
          setAgentInitializing(agentId, true);
        }
        try {
          const page = await fetchAndDeliverTimelineResponse(
            () => getHostRuntimeStore().fetchAgentTimeline(serverId, agentId, request),
            applyTimelineResponse,
          );
          if (shouldInitialize && getInitDeferred(initKey)) {
            refreshAgentInitializationTimeout({
              key: initKey,
              agentId,
              setAgentInitializing,
            });
          }
          return page;
        } catch (error) {
          if (shouldInitialize) {
            setAgentInitializing(agentId, false);
            rejectInitDeferred(initKey, error instanceof Error ? error : new Error(String(error)));
          }
          throw error;
        }
      },
      fetchLatestTail: async (agentId) => {
        const requestId = createTimelineTailReplacementRequestId();
        timelineTailReplacementTracker.current.track(requestId);
        try {
          return await fetchAndDeliverTimelineResponse(
            () =>
              getHostRuntimeStore().fetchAgentTimeline(serverId, agentId, {
                ...planTimelineTailFetch(),
                requestId,
              }),
            applyTimelineResponse,
          );
        } finally {
          timelineTailReplacementTracker.current.clear(requestId);
        }
      },
      reportError: (error) => {
        console.warn("[Session] viewed timeline synchronization failed", {
          serverId,
          error,
        });
      },
    });
    viewedTimelineSyncRef.current = sync;
    timelineResponseDeliveryRef.current = createTimelineResponseDelivery((payload) => {
      sync.flushStreamAgent(payload.agentId);
      sync.applyTimelineResponse(payload);
    });
    setViewedTimelineSync(serverId, sync);
    sync.setActive(getIsAppVisible(appStateRef.current));
    sync.setConnected(client.getConnectionState().status === "connected");
    const stopObservingOpenChats = observeOpenWorkspaceAgentIds(serverId, (agentIds) =>
      sync.replaceOpenTabAgentIds(agentIds),
    );

    return () => {
      stopObservingOpenChats();
      if (viewedTimelineSyncRef.current === sync) {
        viewedTimelineSyncRef.current = null;
      }
      timelineResponseDeliveryRef.current = null;
      setViewedTimelineSync(serverId, null);
      sync.dispose();
    };
  }, [
    applyTimelineResponse,
    client,
    serverId,
    setInitializingAgents,
    setViewedTimelineSync,
    t,
    voiceRuntime,
  ]);

  useEffect(() => {
    viewedTimelineSyncRef.current?.setConnected(isConnected);
  }, [isConnected]);

  // A reconnect can bump the generation without toggling `isConnected` (a transport
  // upgrade keeps the connection online), so timeline sync would never recheck its
  // opened chats and they would stay in "updating" forever.
  useEffect(() => {
    if (lastHistorySyncGenerationRef.current === historySyncGeneration) return;
    lastHistorySyncGenerationRef.current = historySyncGeneration;
    viewedTimelineSyncRef.current?.refreshTimelines();
  }, [historySyncGeneration]);

  // Daemon message handlers - directly update Zustand store
  useEffect(() => {
    const feeds = client.observeEvents(
      [
        "agent_attention_required",
        "terminal_attention_required",
        "agent_permission_request",
        "agent_permission_resolved",
        "agent.provider_subagents.update",
        "checkout_status_update",
        "workspace_setup_progress",
        "activity_log",
        "status.server_info",
      ],
      { notifications: true },
    );
    const onFeed = (
      type: SessionOutboundMessage["type"],
      handler: (message: SessionOutboundMessage) => void,
    ) =>
      feeds.subscribe({
        snapshot: () => {},
        update: (message) => {
          if (message.type === type) handler(message);
        },
      });
    const unsubAgentAttention = onFeed("agent_attention_required", (message) => {
      if (message.type !== "agent_attention_required") return;
      const notification = message.payload;
      const routing = getAgentAttentionRouting(notification);
      const currentSession = useSessionStore.getState().sessions[serverId];
      const desktopAttention = getDesktopAgentAttentionDecision({
        reason: notification.reason,
        agentId: notification.agentId,
        focusedAgentId: currentSession?.focusedAgentId ?? null,
        isAppActivelyVisible: getIsAppActivelyVisible(appStateRef.current),
      });
      if (routing.shouldSignalDesktop && desktopAttention.shouldSignal) {
        signalDesktopAttention("finished", {
          // A focused Paseo window may be showing Settings, another Project, or another
          // conversation. Only the completed conversation itself suppresses Dock attention.
          allowWhenFocused: desktopAttention.allowWhenFocused,
        });
      }
      if (routing.shouldProcessNotification) {
        notifyAgentAttention(notification);
      }
    });

    const unsubAgentTimeline = client.on("fetch_agent_timeline_response", (message) => {
      if (message.type !== "fetch_agent_timeline_response") return;
      try {
        applyTimelineResponse(message.payload);
      } catch (error) {
        console.warn("[Session] failed to apply timeline response event", {
          serverId,
          agentId: message.payload.agentId,
          requestId: message.payload.requestId,
          error,
        });
      }
    });

    const unsubProviderSubagentUpdate = onFeed("agent.provider_subagents.update", (message) => {
      if (message.type !== "agent.provider_subagents.update") return;
      useProviderSubagentStore.getState().applyUpdate(serverId, message.payload);
    });

    const unsubCheckoutStatusUpdate = onFeed("checkout_status_update", (message) => {
      if (message.type !== "checkout_status_update") return;
      applyCheckoutStatusUpdateFromEvent({ queryClient, serverId, message });
    });

    const unsubWorkspaceSetupProgress = onFeed("workspace_setup_progress", (message) => {
      if (message.type !== "workspace_setup_progress") return;
      applyWorkspaceSetupProgress(message.payload);
    });

    const unsubWorkspaceSetupStatusResponse = client.on(
      "workspace_setup_status_response",
      (message) => {
        if (message.type !== "workspace_setup_status_response") return;
        const { workspaceId, snapshot } = message.payload;
        if (snapshot) {
          applyWorkspaceSetupProgress({ workspaceId, ...snapshot });
        }
      },
    );

    const unsubStatus = onFeed("status", (message) => {
      if (message.type !== "status") return;
      const serverInfo = parseServerInfoStatusPayload(message.payload);
      if (serverInfo) {
        updateSessionServerInfo(serverId, toDaemonServerInfo(serverInfo));
        return;
      }
    });

    const unsubPermissionRequest = onFeed("agent_permission_request", (message) => {
      if (message.type !== "agent_permission_request") return;
      const { agentId, request } = message.payload;

      signalDesktopAttention("intervention");
      setPendingPermissions(serverId, (prev) => {
        const next = new Map(prev);
        const key = derivePendingPermissionKey(agentId, request);
        next.set(key, { key, agentId, request });
        return next;
      });
    });

    const unsubPermissionResolved = onFeed("agent_permission_resolved", (message) => {
      if (message.type !== "agent_permission_resolved") return;
      const { requestId, agentId } = message.payload;

      setPendingPermissions(serverId, (prev) => {
        const next = new Map(prev);
        const derivedKey = `${agentId}:${requestId}`;
        if (!next.delete(derivedKey)) {
          for (const [key, pending] of next.entries()) {
            if (pending.agentId === agentId && pending.request.id === requestId) {
              next.delete(key);
              break;
            }
          }
        }
        return next;
      });
    });

    const unsubAudioOutput = client.on("audio_output", async (message) => {
      if (message.type !== "audio_output") return;
      if (!voiceAudioEngine) {
        return;
      }

      const payload: AudioOutputPayload = message.payload;
      if (payload.isVoiceMode && voiceRuntime) {
        voiceRuntime.handleAudioOutput(serverId, payload);
        return;
      }

      const playbackGroupId = payload.groupId ?? payload.id;
      const chunkIndex = payload.chunkIndex ?? 0;
      const isFinalChunk = payload.isLastChunk ?? true;

      if (!audioOutputBuffersRef.current.has(playbackGroupId)) {
        audioOutputBuffersRef.current.set(playbackGroupId, []);
      }

      const bufferedChunks = audioOutputBuffersRef.current.get(playbackGroupId)!;
      bufferedChunks.push({
        chunkIndex,
        audio: payload.audio,
        format: payload.format,
        id: payload.id,
      });

      activeAudioGroupsRef.current.add(playbackGroupId);
      setIsPlayingAudio(serverId, true);

      if (!isFinalChunk) {
        return;
      }

      bufferedChunks.sort((left, right) => left.chunkIndex - right.chunkIndex);
      const chunkIds = bufferedChunks.map((chunk) => chunk.id);
      const shouldPlay =
        !payload.isVoiceMode || (voiceRuntime?.shouldPlayVoiceAudio(serverId) ?? false);
      const audioBlob = buildAudioPlaybackSource(bufferedChunks);
      function logAudioPlayedError(error: unknown): void {
        console.warn("[Session] Failed to confirm audio playback:", error);
      }
      const confirmAudioPlayed = async () => {
        await Promise.all(
          chunkIds.map((chunkId) => client.audioPlayed(chunkId).catch(logAudioPlayedError)),
        );
      };

      let startedVoicePlayback = false;
      try {
        if (shouldPlay) {
          if (payload.isVoiceMode) {
            startedVoicePlayback = true;
            voiceRuntime?.onAssistantAudioStarted(serverId);
          }
          await voiceAudioEngine.play(audioBlob);
        }
        await confirmAudioPlayed();
      } catch (error) {
        console.error("[Session] Audio playback error:", error);
        await confirmAudioPlayed();
      } finally {
        audioOutputBuffersRef.current.delete(playbackGroupId);
        activeAudioGroupsRef.current.delete(playbackGroupId);
        setIsPlayingAudio(serverId, activeAudioGroupsRef.current.size > 0);

        if (startedVoicePlayback) {
          voiceRuntime?.onAssistantAudioFinished(serverId);
        }
      }
    });

    const unsubActivity = onFeed("activity_log", (message) => {
      if (message.type !== "activity_log") return;
      notifyVoiceAbortFailure(message.payload, toast.error);
    });

    const unsubTranscription = client.on("transcription_result", (message) => {
      if (message.type !== "transcription_result") return;

      const transcriptText = message.payload.text.trim();
      voiceRuntime?.onTranscriptionResult(serverId, transcriptText);
    });

    const unsubVoiceInputState = client.on("voice_input_state", (message) => {
      if (message.type !== "voice_input_state") return;
      voiceRuntime?.onServerSpeechStateChanged(serverId, message.payload.isSpeaking);
    });

    const unsubTerminalAttention = onFeed("terminal_attention_required", (message) => {
      if (message.type !== "terminal_attention_required") {
        return;
      }
      const browserNotification = {
        sessionKey: browserSessionKey(serverId, "terminal", message.payload.terminalId),
        // Terminal attention has no wire event id. Coalesce contemporaneous copies only;
        // later commands with the same title must remain eligible for reminders.
        eventId: `${serverId}/terminal/${message.payload.terminalId}:${message.payload.reason}:${message.payload.title}:${message.payload.body ?? ""}:${Math.floor(Date.now() / 1000)}`,
        at: Date.now(),
        reason:
          message.payload.reason === "needs_input"
            ? ("permission" as const)
            : ("finished" as const),
      };
      recordBrowserNotification({ ...browserNotification, title: message.payload.title });
      if (!message.payload.shouldNotify) {
        return;
      }
      void sendOsNotification({
        title: message.payload.title,
        body: message.payload.body,
        browserNotification,
        // serverId + workspaceId + terminalId route a tap to the terminal tab; cwd is
        // carried as a fallback identifier when the daemon resolved no workspace.
        data: {
          serverId: message.payload.serverId ?? serverId,
          terminalId: message.payload.terminalId,
          cwd: message.payload.cwd,
          ...(message.payload.workspaceId ? { workspaceId: message.payload.workspaceId } : {}),
        },
      });
    });

    const unsubPluginNotification = onFeed("plugin.notification", (message) => {
      if (message.type !== "plugin.notification") return;
      deliverPluginOsNotification({
        serverId,
        payload: message.payload,
        preferences: getCurrentNotificationPreferences(queryClient),
        sendNotification: sendOsNotification,
      });
    });

    return () => {
      unsubAgentTimeline();
      unsubProviderSubagentUpdate();
      unsubAgentAttention();
      unsubCheckoutStatusUpdate();
      unsubWorkspaceSetupProgress();
      unsubWorkspaceSetupStatusResponse();
      unsubStatus();
      unsubPermissionRequest();
      unsubPermissionResolved();
      unsubAudioOutput();
      unsubActivity();
      unsubTranscription();
      unsubVoiceInputState();
      unsubTerminalAttention();
      unsubPluginNotification();
      void feeds.release().catch((error: unknown) => {
        console.warn("[Session] failed to release notification feeds", { serverId, error });
      });
    };
  }, [
    client,
    queryClient,
    serverId,
    setIsPlayingAudio,
    setAgentStreamTail,
    setAgentStreamHead,
    clearAgentStreamHead,
    setInitializingAgents,
    setAgents,
    setPendingPermissions,
    notifyAgentAttention,
    applyWorkspaceSetupProgress,
    applyTimelineResponse,
    updateSessionServerInfo,
    toast,
    voiceRuntime,
    voiceAudioEngine,
  ]);

  const _cancelAgentRun = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] cancelAgent skipped: daemon unavailable");
        return;
      }
      void client.cancelAgent(agentId).catch((error) => {
        console.error("[Session] Failed to cancel agent:", error);
      });
    },
    [client],
  );

  const _deleteAgent = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] deleteAgent skipped: daemon unavailable");
        return;
      }
      void client.deleteAgent(agentId).catch((error) => {
        console.error("[Session] Failed to delete agent:", error);
      });
    },
    [client],
  );

  const _archiveAgent = useCallback(
    (agentId: string) => {
      if (!client) {
        console.warn("[Session] archiveAgent skipped: daemon unavailable");
        return;
      }
      void client.archiveAgent(agentId).catch((error) => {
        console.error("[Session] Failed to archive agent:", error);
      });
    },
    [client],
  );

  const _restartServer = useCallback(
    (reason?: string) => {
      if (!client) {
        console.warn("[Session] restartServer skipped: daemon unavailable");
        return;
      }
      void client.restartServer(reason).catch((error) => {
        console.error("[Session] Failed to restart server:", error);
      });
    },
    [client],
  );

  const _createAgent = useCallback(
    async ({
      config,
      initialPrompt,
      images,
      attachments,
      git,
      worktreeName,
      requestId,
    }: {
      config: AgentSessionConfig;
      initialPrompt: string;
      images?: AttachmentMetadata[];
      attachments?: AgentAttachment[];
      git?: GitSetupOptions;
      worktreeName?: string;
      requestId?: string;
    }) => {
      if (!client) {
        console.warn("[Session] createAgent skipped: daemon unavailable");
        return;
      }
      const trimmedPrompt = initialPrompt.trim();
      let imagesData: Array<{ data: string; mimeType: string }> | undefined;
      try {
        imagesData = await encodeImages(images);
      } catch (error) {
        console.error("[Session] Failed to prepare images for agent creation:", error);
      }
      await client.createAgent({
        config,
        ...(trimmedPrompt ? { initialPrompt: trimmedPrompt } : {}),
        ...(imagesData && imagesData.length > 0 ? { images: imagesData } : {}),
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(git ? { git } : {}),
        ...(worktreeName ? { worktreeName } : {}),
        ...(requestId ? { requestId } : {}),
      });
    },
    [client],
  );

  const _setAgentMode = useCallback(
    (agentId: string, modeId: string) => {
      if (!client) {
        console.warn("[Session] setAgentMode skipped: daemon unavailable");
        return;
      }
      void client
        .setAgentMode(agentId, modeId)
        .then((notice) => showProviderNoticeToast(toast, notice))
        .catch((error) => {
          console.error("[Session] Failed to set agent mode:", error);
          toast.error(toErrorMessage(error));
        });
    },
    [client, toast],
  );

  const _setAgentModel = useCallback(
    (agentId: string, modelId: string | null) => {
      if (!client) {
        console.warn("[Session] setAgentModel skipped: daemon unavailable");
        return;
      }
      void client.setAgentModel(agentId, modelId).catch((error) => {
        console.error("[Session] Failed to set agent model:", error);
        toast.error(toErrorMessage(error));
      });
    },
    [client, toast],
  );

  const _setAgentThinkingOption = useCallback(
    (agentId: string, thinkingOptionId: string | null) => {
      if (!client) {
        console.warn("[Session] setAgentThinkingOption skipped: daemon unavailable");
        return;
      }
      void client
        .setAgentThinkingOption(agentId, thinkingOptionId)
        .then((notice) => showProviderNoticeToast(toast, notice))
        .catch((error) => {
          console.error("[Session] Failed to set agent thinking option:", error);
          toast.error(toErrorMessage(error));
        });
    },
    [client, toast],
  );

  const _respondToPermission = useCallback(
    (agentId: string, requestId: string, response: AgentPermissionResponse) => {
      if (!client) {
        console.warn("[Session] respondToPermission skipped: daemon unavailable");
        return;
      }
      void client.respondToPermission(agentId, requestId, response).catch((error) => {
        console.error("[Session] Failed to respond to permission:", error);
      });
    },
    [client],
  );

  return children;
}
