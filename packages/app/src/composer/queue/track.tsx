import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import {
  ArrowRightLeft,
  ArrowUp,
  Bot,
  ChevronDown,
  ChevronUp,
  GitPullRequest,
  GripVertical,
  Paperclip,
  Pause,
  Pencil,
  X,
} from "lucide-react-native";
import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { useAgentQueue } from "@/agent-queue";
import { Button } from "@/components/ui/button";
import {
  DraggableList,
  DraggableListHandle,
  type DraggableRenderItemInfo,
} from "@/components/draggable-list";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { paneContentToolbarIconSize, ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { ScrollView } from "@/components/ui/scroll-view";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { SendBehavior } from "@/composer/input/state";
import { COMPOSER_PADDING_HORIZONTAL } from "@/composer/input/toolbar-rails";
import { useSessionStore } from "@/stores/session-store";
import { ICON_SIZE } from "@/styles/theme";
import {
  cancelQueuedMessage,
  editQueuedMessage,
  sendQueuedMessageNow,
  type RestoredQueuedMessage,
} from "./actions";
import { presentQueue, type QueueRowView } from "./view";

const ThemedArrowRightLeft = withUnistyles(ArrowRightLeft);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedBot = withUnistyles(Bot);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronUp = withUnistyles(ChevronUp);
const ThemedGitPullRequest = withUnistyles(GitPullRequest);
const ThemedGripVertical = withUnistyles(GripVertical);
const ThemedPaperclip = withUnistyles(Paperclip);
const ThemedPause = withUnistyles(Pause);
const ThemedPencil = withUnistyles(Pencil);
const ThemedX = withUnistyles(X);

/** A few rows and the top of the next, so a longer queue reads as scrollable. */
const QUEUE_MAX_HEIGHT = 240;
/** Keep ~2 rows readable on phones without crowding the conversation or composer. */
const QUEUE_MAX_HEIGHT_COMPACT = 140;
const DISABLED_ACCESSIBILITY_STATE = { disabled: true };

interface ComposerQueueTrackProps {
  serverId: string;
  agentId: string;
  /** The user's send behavior setting. Send now interrupts only when it is `interrupt`; otherwise it steers. */
  sendBehavior: SendBehavior;
  providerLabel: (provider: string) => string;
  onRestore: (message: RestoredQueuedMessage) => void;
  onAlreadySending: () => void;
  onError: (error: unknown) => void;
}

/** The messages the host holds for this agent, in the order it will send them. */
export function ComposerQueueTrack({
  serverId,
  agentId,
  sendBehavior,
  providerLabel,
  onRestore,
  onAlreadySending,
  onError,
}: ComposerQueueTrackProps): ReactElement | null {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const { model, queue } = useAgentQueue(serverId, agentId);
  const [listRevision, setListRevision] = useState(0);
  const movableIds = useMemo(
    () => queue.items.filter((item) => item.state === "queued").map((item) => item.id),
    [queue.items],
  );
  const reorderDisabled = queue.busy.size > 0 || queue.status !== "ready";
  const titles = useSessionStore(useShallow(selectSenderTitles(queue.items, serverId)));
  const view = useMemo(
    () =>
      presentQueue(queue, {
        t,
        agentTitle: (senderId) => titles[senderId] ?? null,
        providerLabel,
      }),
    [providerLabel, queue, t, titles],
  );

  const handleEdit = useCallback(
    (messageId: string) => {
      editQueuedMessage({
        model,
        messageId,
        restore: onRestore,
        alreadySending: onAlreadySending,
      }).catch(onError);
    },
    [model, onRestore, onAlreadySending, onError],
  );
  const handleCancel = useCallback(
    (messageId: string) => {
      cancelQueuedMessage({ model, messageId, alreadySending: onAlreadySending }).catch(onError);
    },
    [model, onAlreadySending, onError],
  );
  const handleSendNow = useCallback(
    (messageId: string) => {
      sendQueuedMessageNow({ model, messageId, sendBehavior }).catch(onError);
    },
    [model, sendBehavior, onError],
  );

  const failedToLoad = queue.status === "error";
  const handleReorder = useCallback(
    async (rows: QueueRowView[]) => {
      // A drag cannot move the fixed slots of messages already being dispatched.
      const fixedMoved = queue.items.some(
        (item, index) => item.state === "dispatching" && rows[index]?.id !== item.id,
      );
      if (reorderDisabled || fixedMoved) {
        setListRevision((revision) => revision + 1);
        return;
      }
      try {
        const ids = new Set(movableIds);
        const result = await model.reorder(
          rows.filter((row) => ids.has(row.id)).map((row) => row.id),
        );
        if (!result?.reordered) setListRevision((revision) => revision + 1);
      } catch (error) {
        setListRevision((revision) => revision + 1);
        onError(error);
      }
    },
    [model, movableIds, onError, queue.items, reorderDisabled],
  );
  const handleMove = useCallback(
    (messageId: string, direction: "up" | "down") => {
      const ids = [...movableIds];
      const index = ids.indexOf(messageId);
      const target = index + (direction === "up" ? -1 : 1);
      if (reorderDisabled || index < 0 || target < 0 || target >= ids.length) return;
      [ids[index], ids[target]] = [ids[target]!, ids[index]!];
      let next = 0;
      const byId = new Map(view.rows.map((row) => [row.id, row]));
      void handleReorder(
        view.rows.map((row) => (movableIds.includes(row.id) ? byId.get(ids[next++]!)! : row)),
      );
    },
    [handleReorder, movableIds, reorderDisabled, view.rows],
  );
  const renderQueueRow = useCallback(
    ({ item: row }: DraggableRenderItemInfo<QueueRowView>) => (
      <QueueRow
        row={row}
        reorderDisabled={reorderDisabled || !movableIds.includes(row.id)}
        canMoveUp={!reorderDisabled && movableIds.indexOf(row.id) > 0}
        canMoveDown={
          !reorderDisabled &&
          movableIds.includes(row.id) &&
          movableIds.indexOf(row.id) < movableIds.length - 1
        }
        onMove={handleMove}
        onEdit={handleEdit}
        onCancel={handleCancel}
        onSendNow={handleSendNow}
      />
    ),
    [handleCancel, handleEdit, handleMove, handleSendNow, movableIds, reorderDisabled],
  );
  if (view.rows.length === 0 && !failedToLoad) return null;

  return (
    <View style={styles.track}>
      {failedToLoad ? (
        <View style={styles.status}>
          <Text style={styles.muted}>{t("composer.queue.loadFailed")}</Text>
          <Button variant="ghost" size="sm" onPress={model.retry}>
            {t("composer.queue.retry")}
          </Button>
        </View>
      ) : null}
      {view.notice ? (
        <View style={styles.status}>
          <LineIcon>
            <ThemedPause size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
          </LineIcon>
          <Text style={styles.muted}>{view.notice}</Text>
        </View>
      ) : null}
      {/* The frame sizes the list: a style on this ScrollView is dropped on web. */}
      <View style={[styles.rowsFrame, isCompact && styles.rowsFrameCompact]}>
        <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled>
          <View style={styles.rows} role="list" aria-label={t("composer.queue.title")}>
            <DraggableList
              key={`${serverId}:${agentId}:${listRevision}`}
              data={view.rows}
              keyExtractor={queueRowKey}
              useDragHandle
              scrollEnabled={false}
              contentContainerStyle={styles.rows}
              extraData={queue}
              onDragEnd={handleReorder}
              renderItem={renderQueueRow}
            />
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

function queueRowKey(row: QueueRowView): string {
  return row.id;
}

/** An icon beside text that truncates keeps its size; the text gives up the width. */
function LineIcon({ children }: { children: ReactNode }): ReactElement {
  return <View style={styles.lineIcon}>{children}</View>;
}

function selectSenderTitles(items: readonly PaseoAgentQueueItem[], hostId: string) {
  return (state: ReturnType<typeof useSessionStore.getState>): Record<string, string> => {
    const titles: Record<string, string> = {};
    for (const { sender } of items) {
      if (sender.kind !== "agent_message" && sender.kind !== "agent_notification") continue;
      const session = state.sessions[sender.serverId ?? hostId];
      const agent =
        session?.agents.get(sender.agentId) ?? session?.agentDetails.get(sender.agentId);
      if (agent?.title) titles[sender.agentId] = agent.title;
    }
    return titles;
  };
}

function QueueRow({
  row,
  onEdit,
  onCancel,
  onSendNow,
  reorderDisabled,
  canMoveUp,
  canMoveDown,
  onMove,
}: {
  row: QueueRowView;
  onEdit: (messageId: string) => void;
  onCancel: (messageId: string) => void;
  onSendNow: (messageId: string) => void;
  reorderDisabled: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (messageId: string, direction: "up" | "down") => void;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const iconSize = paneContentToolbarIconSize(isCompact);
  const handleEdit = useCallback(() => onEdit(row.id), [onEdit, row.id]);
  const handleCancel = useCallback(() => onCancel(row.id), [onCancel, row.id]);
  const handleSendNow = useCallback(() => onSendNow(row.id), [onSendNow, row.id]);
  const handleMoveUp = useCallback(() => onMove(row.id, "up"), [onMove, row.id]);
  const handleMoveDown = useCallback(() => onMove(row.id, "down"), [onMove, row.id]);

  return (
    <View style={styles.row} role="listitem" testID={`agent-queue-row-${row.id}`}>
      {reorderDisabled ? (
        <View
          style={[styles.dragHandle, styles.dragHandleDisabled]}
          accessibilityRole="button"
          accessibilityLabel={t("composer.queue.reorder")}
          accessibilityState={DISABLED_ACCESSIBILITY_STATE}
          aria-disabled
        >
          <ThemedGripVertical size={iconSize} uniProps={mutedIconColorMapping} />
        </View>
      ) : (
        <DraggableListHandle
          style={styles.dragHandle}
          accessibilityLabel={t("composer.queue.reorder")}
        >
          <ThemedGripVertical size={iconSize} uniProps={mutedIconColorMapping} />
        </DraggableListHandle>
      )}
      <View style={styles.body}>
        {row.label ? (
          <View style={styles.meta}>
            <LineIcon>
              {row.icon === "change_request" ? (
                <ThemedGitPullRequest size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
              ) : (
                <ThemedBot size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
              )}
            </LineIcon>
            <Text style={styles.metaText} numberOfLines={1}>
              {row.label}
            </Text>
          </View>
        ) : null}
        {row.preview ? (
          <Text style={styles.preview} numberOfLines={2} ellipsizeMode="tail">
            {row.preview}
          </Text>
        ) : null}
        {row.attachmentLabel ? (
          <View style={styles.meta}>
            <LineIcon>
              <ThemedPaperclip size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
            </LineIcon>
            <Text style={styles.metaText}>{row.attachmentLabel}</Text>
          </View>
        ) : null}
        {row.switchLabel ? (
          <View style={styles.meta}>
            <LineIcon>
              <ThemedArrowRightLeft size={ICON_SIZE.xs} uniProps={mutedIconColorMapping} />
            </LineIcon>
            <Text style={styles.metaText} numberOfLines={1}>
              {row.switchLabel}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.actions}>
        <ToolbarButton
          label={t("composer.queue.moveUp")}
          tooltipSide="top"
          compact={isCompact}
          disabled={!canMoveUp}
          onPress={handleMoveUp}
        >
          <ThemedChevronUp size={iconSize} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
        <ToolbarButton
          label={t("composer.queue.moveDown")}
          tooltipSide="top"
          compact={isCompact}
          disabled={!canMoveDown}
          onPress={handleMoveDown}
        >
          <ThemedChevronDown size={iconSize} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
        {row.canEdit ? (
          <ToolbarButton
            label={t("composer.queue.edit")}
            tooltipSide="top"
            compact={isCompact}
            disabled={row.disabled}
            onPress={handleEdit}
          >
            <ThemedPencil size={iconSize} uniProps={mutedIconColorMapping} />
          </ToolbarButton>
        ) : null}
        <ToolbarButton
          label={t("composer.queue.sendNow")}
          tooltipSide="top"
          compact={isCompact}
          disabled={row.disabled}
          onPress={handleSendNow}
        >
          <ThemedArrowUp size={iconSize} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
        <ToolbarButton
          label={t("composer.queue.cancel")}
          tooltipSide="top"
          compact={isCompact}
          disabled={row.disabled}
          onPress={handleCancel}
        >
          <ThemedX size={iconSize} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The composer's height is capped. When it runs out, the queue gives up height and its rows
  // scroll before the message input shrinks.
  track: {
    flexShrink: 1000,
    minHeight: 0,
    gap: theme.spacing[2],
  },
  // Rows put their text on the composer's text rail: the same border, then the same padding.
  // The status line carries a clear border to land there too.
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: COMPOSER_PADDING_HORIZONTAL,
    borderLeftWidth: theme.borderWidth[1],
    borderColor: "transparent",
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  rowsFrame: {
    flexShrink: 1,
    minHeight: 0,
    maxHeight: QUEUE_MAX_HEIGHT,
  },
  rowsFrameCompact: {
    maxHeight: QUEUE_MAX_HEIGHT_COMPACT,
  },
  rows: {
    gap: theme.spacing[2],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingLeft: COMPOSER_PADDING_HORIZONTAL,
    paddingRight: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  body: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  dragHandle: {
    width: theme.spacing[8],
    height: theme.spacing[8],
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dragHandleDisabled: {
    opacity: theme.opacity[50],
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  lineIcon: {
    flexShrink: 0,
  },
  metaText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  preview: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
}));
