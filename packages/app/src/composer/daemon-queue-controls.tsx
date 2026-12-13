import React, { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { ArrowUp, Pencil, RefreshCw, Trash2 } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { ICON_SIZE } from "@/styles/theme";
import type { DaemonQueuedInputEntry, DaemonQueuePhase } from "@/composer/use-daemon-queued-input";
import type { QueuedInputStatus } from "@getpaseo/protocol/queued-input-messages";

export interface DaemonQueueControlsProps {
  entries: readonly DaemonQueuedInputEntry[];
  phase: DaemonQueuePhase;
  error: string | null;
  disabled: boolean;
  onRefresh: () => void;
  onEdit: (entry: DaemonQueuedInputEntry) => void;
  onRemove: (entry: DaemonQueuedInputEntry) => void;
  onReorder: (entries: readonly DaemonQueuedInputEntry[]) => void;
  onSteer: (entry: DaemonQueuedInputEntry) => Promise<void>;
  onReconcile: (entry: DaemonQueuedInputEntry) => void;
}

const statusKey: Record<QueuedInputStatus, string> = {
  queued: "composer.queue.status.queued",
  delivering: "composer.queue.status.delivering",
  delivered: "composer.queue.status.delivered",
  unknown: "composer.queue.status.unknown",
  deleted: "composer.queue.status.deleted",
  expired: "composer.queue.status.expired",
};

function StatusBadge({ status }: { status: QueuedInputStatus }) {
  const { t } = useTranslation();
  return (
    <View style={styles.badge} testID={`daemon-queue-status-${status}`}>
      <Text style={styles.badgeText}>{t(statusKey[status])}</Text>
    </View>
  );
}

interface RowProps extends Omit<
  DaemonQueueControlsProps,
  "entries" | "phase" | "error" | "onRefresh" | "onReorder"
> {
  entry: DaemonQueuedInputEntry;
  index: number;
  mutableCount: number;
  mutableIndex: number;
  onMove: (entry: DaemonQueuedInputEntry, direction: "up" | "down") => void;
}

function Row({
  entry,
  index,
  mutableCount,
  mutableIndex,
  disabled,
  onEdit,
  onRemove,
  onMove,
  onSteer,
  onReconcile,
}: RowProps) {
  const { t } = useTranslation();
  const [isSteering, setIsSteering] = useState(false);
  const actionsDisabled = disabled || isSteering;
  const canMoveUp = !actionsDisabled && mutableIndex > 0;
  const canMoveDown = !actionsDisabled && mutableIndex < mutableCount - 1;

  const handleEdit = useCallback(() => onEdit(entry), [entry, onEdit]);
  const handleRemove = useCallback(() => onRemove(entry), [entry, onRemove]);
  const handleMoveUp = useCallback(() => onMove(entry, "up"), [entry, onMove]);
  const handleMoveDown = useCallback(() => onMove(entry, "down"), [entry, onMove]);
  const handleReconcile = useCallback(() => onReconcile(entry), [entry, onReconcile]);
  const handleSteer = useCallback(async () => {
    setIsSteering(true);
    try {
      await onSteer(entry);
    } finally {
      setIsSteering(false);
    }
  }, [entry, onSteer]);

  const mutable = entry.statusKind === "mutable";

  return (
    <View style={[styles.item, index > 0 ? styles.itemSpacing : null]}>
      <StatusBadge status={entry.status} />
      <View style={styles.content}>
        <Text style={styles.text} numberOfLines={2} ellipsizeMode="tail">
          {entry.text}
        </Text>
        {entry.status === "unknown" ? (
          <Text style={styles.noticeText}>{t("composer.queue.unknownHelp")}</Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        {mutable ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={ArrowUp}
              disabled={!canMoveUp}
              onPress={handleMoveUp}
              accessibilityLabel={t("composer.queue.moveUp")}
              testID={`daemon-queue-move-up-${entry.inputId}`}
            />
            <Button
              variant="ghost"
              size="sm"
              leftIcon={arrowDownIcon}
              disabled={!canMoveDown}
              onPress={handleMoveDown}
              accessibilityLabel={t("composer.queue.moveDown")}
              testID={`daemon-queue-move-down-${entry.inputId}`}
            />
            <Button
              variant="ghost"
              size="sm"
              leftIcon={Pencil}
              disabled={actionsDisabled}
              onPress={handleEdit}
              accessibilityLabel={t("composer.queue.edit")}
              testID={`daemon-queue-edit-${entry.inputId}`}
            />
            <Button
              variant="ghost"
              size="sm"
              leftIcon={Trash2}
              disabled={actionsDisabled}
              onPress={handleRemove}
              accessibilityLabel={t("composer.queue.remove")}
              testID={`daemon-queue-remove-${entry.inputId}`}
            />
            <Button
              variant="default"
              size="sm"
              loading={isSteering}
              disabled={actionsDisabled}
              onPress={handleSteer}
              accessibilityLabel={t("composer.queue.steer")}
              testID={`daemon-queue-steer-${entry.inputId}`}
            >
              {t("composer.queue.steer")}
            </Button>
          </>
        ) : null}
        {entry.statusKind === "uncertain" ? (
          <Button
            variant="secondary"
            size="sm"
            leftIcon={RefreshCw}
            disabled={actionsDisabled}
            onPress={handleReconcile}
            accessibilityLabel={t("composer.queue.reconcile")}
            testID={`daemon-queue-reconcile-${entry.inputId}`}
          >
            {t("composer.queue.reconcile")}
          </Button>
        ) : null}
        {entry.status === "unknown" ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={actionsDisabled}
            onPress={handleRemove}
            accessibilityLabel={t("composer.queue.dismiss")}
            testID={`daemon-queue-dismiss-${entry.inputId}`}
          >
            {t("composer.queue.dismiss")}
          </Button>
        ) : null}
      </View>
    </View>
  );
}

export function DaemonQueueControls({
  entries,
  phase,
  error,
  disabled,
  onRefresh,
  onEdit,
  onRemove,
  onReorder,
  onSteer,
  onReconcile,
}: DaemonQueueControlsProps) {
  const { t } = useTranslation();

  const visibleEntries = useMemo(
    () => entries.filter((entry) => entry.statusKind !== "terminal"),
    [entries],
  );
  const mutableEntries = useMemo(
    () => entries.filter((entry) => entry.statusKind === "mutable"),
    [entries],
  );

  // Move swaps two adjacent mutable entries and hands the full new mutable order
  // back to the parent (which persists it via the reorder RPC).
  const handleMove = useCallback(
    (entry: DaemonQueuedInputEntry, direction: "up" | "down") => {
      const mutableIndex = mutableEntries.indexOf(entry);
      if (mutableIndex === -1) return;
      const targetIndex = mutableIndex + (direction === "up" ? -1 : 1);
      if (targetIndex < 0 || targetIndex >= mutableEntries.length) return;
      const next = [...mutableEntries];
      const [moved] = next.splice(mutableIndex, 1);
      next.splice(targetIndex, 0, moved);
      onReorder(next);
    },
    [mutableEntries, onReorder],
  );

  if (phase === "loading") {
    return (
      <View style={styles.notice} testID="daemon-queue-loading">
        <Text style={styles.noticeText}>{t("composer.queue.loading")}</Text>
      </View>
    );
  }
  if (phase === "error") {
    return (
      <View style={styles.notice} testID="daemon-queue-error">
        <Text accessibilityRole="alert" style={styles.noticeText}>
          {error ?? t("composer.errors.failedToSend")}
        </Text>
        <Button
          variant="ghost"
          size="sm"
          onPress={onRefresh}
          accessibilityLabel={t("common.actions.retry")}
          testID="daemon-queue-refresh"
        >
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  }
  if (phase === "no-capability" || visibleEntries.length === 0) return null;

  return (
    <View style={styles.track} testID="daemon-queue">
      {visibleEntries.map((entry, index) => {
        const mutableIndex = mutableEntries.indexOf(entry);
        return (
          <Row
            key={entry.inputId}
            entry={entry}
            index={index}
            mutableCount={mutableEntries.length}
            mutableIndex={mutableIndex}
            disabled={disabled}
            onEdit={onEdit}
            onRemove={onRemove}
            onMove={handleMove}
            onSteer={onSteer}
            onReconcile={onReconcile}
          />
        );
      })}
    </View>
  );
}

// Button renders a function `leftIcon` with `length > 0` as `(color) => element`,
// so expose the down arrow in that form instead of a `{ color, size }` component.
function arrowDownIcon(color: string) {
  return (
    <View style={styles.rotate180}>
      <ArrowUp color={color} size={ICON_SIZE.sm} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  track: {
    flexDirection: "column",
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    gap: theme.spacing[2],
  },
  itemSpacing: {
    marginTop: theme.spacing[2],
  },
  badge: {
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  badgeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  content: {
    flex: 1,
    gap: theme.spacing[1],
  },
  text: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  notice: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  noticeText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  rotate180: {
    transform: [{ rotate: "180deg" }],
  },
}));
