import type { AgentMetric } from "@getpaseo/protocol/agent-types";
import type { AgentPendingPrompt } from "@getpaseo/protocol/messages";
import React, { memo, useCallback, useMemo, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SPACING, type Theme } from "@/styles/theme";
import type { TurnTiming } from "@/timeline/turn-time";
import { getAssistantReply, type StreamItem } from "@/types/stream";
import {
  collectAssistantResponseContentForStreamRenderStrategy,
  type StreamStrategy,
} from "./strategy";
import { resolveAssistantTurnForkBoundary, type AssistantTurnForkBoundary } from "./turn-boundary";
import {
  AssistantTurnFooter,
  LiveElapsed,
  STREAM_METADATA_FONT_SIZE,
  UserMessage,
  type AssistantForkTarget,
} from "@/components/message";
import type { TurnFooterHost } from "./layout";
import { AssistantForkMenu } from "@/components/assistant-fork-menu";
import { SyncedLoader } from "@/components/synced-loader";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { collectAssistantTurnItems } from "./turn-items";
import { TurnChanges } from "./turn-changes";
import { TurnMemoryFeedback } from "./turn-memory-feedback";
import type { ToastApi } from "@/components/toast-host";
import { AgentWaitIndicator, usePendingAgentStartWait } from "./wait-state/agent-wait-indicator";
import { RecoveryEntry } from "./recovery/recovery-entry";
import { useSessionStore } from "@/stores/session-store";

const ThemedSyncedLoader = withUnistyles(SyncedLoader);
const workingIndicatorColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
export const TURN_FOOTER_BOTTOM_SPACING = SPACING[8];
// Every footer variant (running, completed with Copy, completed with only its duration) gets
// this content height, so a turn ending swaps the footer's controls without moving the rows
// above it.
const TURN_FOOTER_CONTENT_HEIGHT = 24;

export type TurnContentStrategy = StreamStrategy;
export type AssistantTurnForkHandler = (input: {
  target: AssistantForkTarget;
  boundary: AssistantTurnForkBoundary;
}) => Promise<void> | void;
/**
 * Fork handler for the turn that is still streaming. It deliberately takes no
 * boundary: `selectForkContextRows` projects the entire timeline when neither
 * boundary field is given, which is what captures the partially streamed text
 * the user is watching. Pinning a boundary here would silently drop the live
 * response — the opposite of what a fork button next to the loader promises.
 *
 * Kept separate from `AssistantTurnForkHandler` (whose `boundary` stays
 * required) so the compiler keeps enforcing that completed turns always pin one.
 */
export type InFlightTurnForkHandler = (target: AssistantForkTarget) => Promise<void> | void;

export interface TurnChangesContext {
  serverId: string;
  cwd: string;
  readOnly: boolean;
  toast: ToastApi | null;
  onReview: (cwd: string, path?: string) => void;
}

export const TurnFooter = memo(function TurnFooter({
  isRunning,
  inFlightTurnStartedAt,
  host,
  strategy,
  supportsTimelineCursor,
  onForkAssistantTurn,
  onForkInFlightTurn,
  changes,
  changeItems,
  waitSource,
  pendingPrompt,
}: {
  isRunning: boolean;
  inFlightTurnStartedAt: Date | null;
  host: TurnFooterHost | null;
  strategy: TurnContentStrategy;
  supportsTimelineCursor: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
  onForkInFlightTurn?: InFlightTurnForkHandler;
  changes?: TurnChangesContext;
  changeItems?: StreamItem[];
  waitSource?: { serverId: string; agentId: string };
  pendingPrompt?: AgentPendingPrompt | null;
}) {
  const pendingStartWait = usePendingAgentStartWait(waitSource);
  const working = isRunning || pendingStartWait;
  const failedTerminal = useSessionStore(
    (state) =>
      state.sessions[waitSource?.serverId ?? ""]?.agents.get(waitSource?.agentId ?? "")?.status ===
      "error",
  );
  let footer = null;
  if (working) {
    footer = (
      <TurnFooterRow>
        <RunningTurnFooter
          inFlightTurnStartedAt={inFlightTurnStartedAt}
          onForkInFlightTurn={onForkInFlightTurn}
          waitSource={waitSource}
        />
      </TurnFooterRow>
    );
  } else if (host) {
    footer = (
      <CompletedTurnFooterRow
        strategy={strategy}
        items={host.items}
        timing={host.timing}
        startIndex={host.startIndex}
        turnMetrics={host.turnMetrics}
        supportsTimelineCursor={supportsTimelineCursor}
        onForkAssistantTurn={onForkAssistantTurn}
        changes={changes}
        changeItems={changeItems}
      />
    );
  }
  return (
    <>
      {pendingPrompt ? (
        <PendingPromptRow pendingPrompt={pendingPrompt} waitSource={waitSource} />
      ) : null}
      {footer}
      {/* Re-read settled offers without retaining the running wait choice. */}
      <RecoveryEntry
        key={working ? "working" : "settled"}
        source={waitSource}
        allowOffers={working || failedTerminal}
      />
    </>
  );
});

function PendingPromptRow({
  pendingPrompt,
  waitSource,
}: {
  pendingPrompt: AgentPendingPrompt;
  waitSource?: { serverId: string; agentId: string };
}) {
  const parsedTimestamp = Date.parse(pendingPrompt.since);
  const rowStyle = useMemo(() => [stylesheet.streamItemWrapper, stylesheet.pendingPromptRow], []);
  return (
    <View style={rowStyle} testID="pending-user-prompt">
      <UserMessage
        itemId={`pending-prompt:${pendingPrompt.clientMessageId ?? pendingPrompt.since}`}
        serverId={waitSource?.serverId}
        agentId={waitSource?.agentId}
        message={pendingPrompt.text}
        timestamp={Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now()}
        isPending
      />
    </View>
  );
}

export const CompletedTurnFooterRow = memo(function CompletedTurnFooterRow({
  strategy,
  items,
  timing,
  startIndex,
  turnMetrics,
  supportsTimelineCursor,
  onForkAssistantTurn,
  changes,
  changeItems,
}: {
  strategy: TurnContentStrategy;
  items: StreamItem[];
  timing?: TurnTiming;
  startIndex: number;
  turnMetrics?: AgentMetric[];
  supportsTimelineCursor: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
  changes?: TurnChangesContext;
  changeItems?: StreamItem[];
}) {
  const turnItems = useMemo(
    () =>
      collectAssistantTurnItems({
        strategy,
        items,
        assistantIndex: startIndex,
      }),
    [items, startIndex, strategy],
  );
  const snapshot = useMemo(
    () =>
      (changeItems ?? turnItems).findLast(
        (item): item is Extract<StreamItem, { kind: "assistant_message" }> =>
          item.kind === "assistant_message" && item.turnChanges !== undefined,
      )?.turnChanges,
    [changeItems, turnItems],
  );
  return (
    <TurnFooterRow>
      <CompletedTurnFooter
        strategy={strategy}
        items={items}
        timing={timing}
        startIndex={startIndex}
        turnMetrics={turnMetrics}
        supportsTimelineCursor={supportsTimelineCursor}
        onForkAssistantTurn={onForkAssistantTurn}
      />
      <TurnMemoryFeedback item={items[startIndex]} />
      {changes ? (
        <TurnChanges {...changes} items={changeItems ?? turnItems} snapshot={snapshot} />
      ) : null}
    </TurnFooterRow>
  );
});

const WorkingIndicator = memo(function WorkingIndicator({
  inFlightTurnStartedAt = null,
  onForkInFlightTurn,
  waitSource,
}: {
  inFlightTurnStartedAt?: Date | null;
  onForkInFlightTurn?: InFlightTurnForkHandler;
  waitSource?: { serverId: string; agentId: string };
}) {
  const active = useRetainedPanelActive();
  return (
    <View style={stylesheet.turnFooterContent}>
      <View style={stylesheet.workingLoader}>
        <ThemedSyncedLoader size={14} uniProps={workingIndicatorColorMapping} />
      </View>
      {/* Match the completed-turn footer: actions precede timing metadata. */}
      {onForkInFlightTurn ? <AssistantForkMenu onFork={onForkInFlightTurn} /> : null}
      {waitSource ? <AgentWaitIndicator {...waitSource} /> : null}
      {!waitSource && inFlightTurnStartedAt ? (
        <LiveElapsed
          startedAt={inFlightTurnStartedAt}
          active={active}
          style={stylesheet.workingElapsed}
          testID="turn-working-elapsed"
        />
      ) : null}
    </View>
  );
});

function RunningTurnFooter({
  inFlightTurnStartedAt,
  onForkInFlightTurn,
  waitSource,
}: {
  inFlightTurnStartedAt: Date | null;
  onForkInFlightTurn?: InFlightTurnForkHandler;
  waitSource?: { serverId: string; agentId: string };
}) {
  return (
    <View style={stylesheet.turnFooterSlot} testID="turn-working-indicator">
      <WorkingIndicator
        inFlightTurnStartedAt={inFlightTurnStartedAt}
        onForkInFlightTurn={onForkInFlightTurn}
        waitSource={waitSource}
      />
    </View>
  );
}

function CompletedTurnFooter({
  strategy,
  items,
  timing,
  startIndex,
  turnMetrics,
  supportsTimelineCursor,
  onForkAssistantTurn,
}: {
  strategy: TurnContentStrategy;
  items: StreamItem[];
  timing?: TurnTiming;
  startIndex: number;
  turnMetrics?: AgentMetric[];
  supportsTimelineCursor: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
}) {
  const getContent = useCallback(
    () =>
      collectAssistantResponseContentForStreamRenderStrategy({
        strategy,
        items,
        startIndex,
      }),
    [strategy, items, startIndex],
  );
  const boundary = resolveAssistantTurnForkBoundary({
    items,
    startIndex,
    supportsTimelineCursor,
  });
  const handleFork = useCallback(
    (target: AssistantForkTarget) => {
      if (!boundary) {
        return;
      }
      return onForkAssistantTurn?.({ target, boundary });
    },
    [boundary, onForkAssistantTurn],
  );
  return (
    <View style={stylesheet.turnFooterSlot}>
      <AssistantTurnFooter
        getContent={getAssistantReply(items[startIndex]) ? getContent : undefined}
        completedAt={timing?.completedAt}
        durationMs={timing?.durationMs}
        onFork={boundary && onForkAssistantTurn ? handleFork : undefined}
        metrics={turnMetrics}
      />
    </View>
  );
}

function TurnFooterRow({ children }: { children: ReactNode }) {
  const rowStyle = useMemo(() => [stylesheet.streamItemWrapper, stylesheet.turnFooterRow], []);
  return (
    <View style={rowStyle} testID="turn-footer">
      {children}
    </View>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  streamItemWrapper: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  // The message above drops its bottom padding for the footer (compactBottom), so this margin
  // alone sets the gap. 20 puts the footer as far below the text as the text sits below a
  // tool row: 12 message padding + 4 stream gap + 5 badge padding/border, less the footer's
  // 1px taller row.
  turnFooterRow: {
    marginTop: theme.spacing[4] + theme.spacing[1],
  },
  pendingPromptRow: {
    marginTop: theme.spacing[4],
  },
  turnFooterSlot: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "stretch",
    minHeight: TURN_FOOTER_CONTENT_HEIGHT + TURN_FOOTER_BOTTOM_SPACING,
    paddingBottom: TURN_FOOTER_BOTTOM_SPACING,
  },
  turnFooterContent: {
    height: TURN_FOOTER_CONTENT_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: theme.spacing[3],
  },
  workingElapsed: {
    color: theme.colors.foregroundMuted,
    fontSize: STREAM_METADATA_FONT_SIZE,
    fontVariant: ["tabular-nums"],
  },
  workingLoader: {
    marginLeft: -2,
  },
}));
