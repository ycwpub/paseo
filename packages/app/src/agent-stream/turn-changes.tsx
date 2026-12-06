import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { ChevronDown, ChevronUp, FileDiff, Undo2 } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { DiffStat } from "@/components/diff-stat";
import type { ToastApi } from "@/components/toast-host";
import { useFetchQueries } from "@/data/query";
import { useCheckoutGitActionsStore } from "@/git/actions-store";
import { fetchCheckoutStatus, type CheckoutStatusPayload } from "@/git/checkout-status-cache";
import { checkoutStatusQueryKey } from "@/git/query-keys";
import { useCheckoutDiffQuery } from "@/git/use-diff-query";
import { CHECKOUT_STATUS_STALE_TIME, useCheckoutStatusQuery } from "@/git/use-status-query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";
import type { StreamItem } from "@/types/stream";
import type { AgentTurnChangeFile, AgentTurnChangesSnapshot } from "@getpaseo/protocol/agent-types";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  collectTurnChangeCwds,
  collectTurnChangedPaths,
  convertTurnChangeSnapshotFiles,
  selectTurnChangedFiles,
  selectVisibleTurnChangedFiles,
  summarizeTurnChangedFiles,
} from "./turn-changes-model";
import { TurnChangeRow } from "./turn-change-row";
import { canUndoTurnChanges, collectTurnChangeUndoPaths } from "./turn-change-undo";

const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedChevronUp = withUnistyles(ChevronUp);
const ThemedFileDiff = withUnistyles(FileDiff);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface TurnChangesProps {
  serverId: string;
  cwd: string;
  readOnly: boolean;
  items: StreamItem[];
  snapshot?: AgentTurnChangesSnapshot;
  toast: ToastApi | null;
  onReview: (cwd: string, path?: string) => void;
}

export const TurnChanges = memo(function TurnChanges({
  serverId,
  cwd,
  readOnly,
  items,
  snapshot,
  toast,
  onReview,
}: TurnChangesProps) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const candidateCwds = useMemo(
    () =>
      snapshot
        ? snapshot.repositories.map((repository) => repository.cwd)
        : collectTurnChangeCwds(items, cwd),
    [cwd, items, snapshot],
  );
  const statusQueries = useFetchQueries<CheckoutStatusPayload>(
    candidateCwds.map((candidateCwd) => ({
      queryKey: checkoutStatusQueryKey(serverId, candidateCwd),
      queryFn: async () => {
        if (!client) {
          throw new Error(t("common.errors.daemonClientUnavailable"));
        }
        return await fetchCheckoutStatus({ client, serverId, cwd: candidateCwd });
      },
      enabled: Boolean(client && isConnected && candidateCwd),
      dataShape: "value",
      staleTimeMs: CHECKOUT_STATUS_STALE_TIME,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    })),
  );
  const repositoryRoots = useMemo(() => {
    if (snapshot) {
      return snapshot.repositories.map((repository) => repository.cwd);
    }
    const roots = new Set<string>();
    for (const query of statusQueries) {
      if (query.data?.isGit) {
        roots.add(query.data.repoRoot);
      }
    }
    return [...roots];
  }, [snapshot, statusQueries]);

  if (repositoryRoots.length === 0) {
    return null;
  }

  return (
    <View style={styles.cardList}>
      {repositoryRoots.map((repositoryRoot) => (
        <TurnRepositoryChanges
          key={repositoryRoot}
          serverId={serverId}
          cwd={repositoryRoot}
          sourceCwd={cwd}
          snapshotFiles={
            snapshot?.repositories.find((repository) => repository.cwd === repositoryRoot)?.files
          }
          readOnly={readOnly}
          items={items}
          toast={toast}
          onReview={onReview}
        />
      ))}
    </View>
  );
});

const TurnRepositoryChanges = memo(function TurnRepositoryChanges({
  serverId,
  cwd,
  sourceCwd,
  readOnly,
  items,
  toast,
  onReview,
  snapshotFiles,
}: Omit<TurnChangesProps, "cwd" | "snapshot"> & {
  cwd: string;
  sourceCwd: string;
  snapshotFiles?: readonly AgentTurnChangeFile[];
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const { status } = useCheckoutStatusQuery({ serverId, cwd });
  const baseRef = status?.isGit ? (status.baseRef ?? undefined) : undefined;
  const { files: uncommittedFiles } = useCheckoutDiffQuery({
    serverId,
    cwd,
    mode: "uncommitted",
    enabled: Boolean(status?.isGit && cwd),
    queryScope: "agent-turn-uncommitted-changes",
  });
  const explicitPaths = useMemo(
    () => collectTurnChangedPaths(items, cwd, sourceCwd),
    [cwd, items, sourceCwd],
  );
  const { files: baseFiles } = useCheckoutDiffQuery({
    serverId,
    cwd,
    mode: "base",
    baseRef,
    enabled: Boolean(!snapshotFiles && status?.isGit && cwd && explicitPaths.size > 0),
    queryScope: "agent-turn-base-changes",
  });
  const turnFiles = useMemo(() => {
    if (snapshotFiles) {
      return convertTurnChangeSnapshotFiles(snapshotFiles);
    }
    const uncommittedTurnFiles = selectTurnChangedFiles({
      items,
      files: uncommittedFiles,
      cwd,
      sourceCwd,
    });
    if (explicitPaths.size === 0) {
      return uncommittedTurnFiles;
    }
    const selectedPaths = new Set(uncommittedTurnFiles.map((file) => file.path));
    const committedTurnFiles = selectTurnChangedFiles({
      items,
      files: baseFiles,
      cwd,
      sourceCwd,
    }).filter((file) => !selectedPaths.has(file.path));
    return [...uncommittedTurnFiles, ...committedTurnFiles];
  }, [baseFiles, cwd, explicitPaths.size, items, snapshotFiles, sourceCwd, uncommittedFiles]);
  const revertablePaths = useMemo(
    () => new Set(uncommittedFiles.map((file) => file.path)),
    [uncommittedFiles],
  );
  const discardChanges = useCheckoutGitActionsStore((state) => state.discardChanges);
  const discardPending = useCheckoutGitActionsStore(
    (state) => state.statusByCheckout[`${serverId}::${cwd}`]?.["discard-changes"] === "pending",
  );
  const summary = useMemo(() => summarizeTurnChangedFiles(turnFiles), [turnFiles]);
  const visibleFiles = useMemo(
    () => selectVisibleTurnChangedFiles(turnFiles, expanded),
    [expanded, turnFiles],
  );
  const hiddenFileCount = Math.max(0, turnFiles.length - visibleFiles.length);
  const canRevertTurn = canUndoTurnChanges({
    readOnly,
    files: turnFiles,
    uncommittedPaths: revertablePaths,
  });

  const revertTurn = useCallback(async () => {
    const paths = collectTurnChangeUndoPaths(turnFiles);
    if (paths.length === 0) {
      return;
    }
    const confirmed = await confirmDialog({
      title: t("agentStream.changes.confirmUndoTitle"),
      message: t("agentStream.changes.confirmUndoMessage", { count: turnFiles.length }),
      confirmLabel: t("agentStream.changes.confirmUndo"),
      cancelLabel: t("workspace.fileActions.confirmRevert.cancel"),
      destructive: true,
    });
    if (!confirmed) {
      return;
    }
    try {
      await discardChanges({
        serverId,
        cwd,
        paths,
      });
    } catch (cause) {
      toast?.error(
        cause instanceof Error ? cause.message : t("workspace.fileActions.confirmRevert.failed"),
      );
    }
  }, [cwd, discardChanges, serverId, t, toast, turnFiles]);
  const reviewTurn = useCallback(() => onReview(cwd), [cwd, onReview]);
  const toggleExpanded = useCallback(() => setExpanded((current) => !current), []);
  const expandedAccessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const expandIcon = useMemo(
    () =>
      expanded ? (
        <ThemedChevronUp size={16} uniProps={mutedIconMapping} />
      ) : (
        <ThemedChevronDown size={16} uniProps={mutedIconMapping} />
      ),
    [expanded],
  );

  if (turnFiles.length === 0) {
    return null;
  }

  return (
    <View style={styles.card} testID="turn-changes">
      <View style={styles.header}>
        <View style={styles.summaryGroup}>
          <View style={styles.fileIcon}>
            <ThemedFileDiff size={20} uniProps={mutedIconMapping} />
          </View>
          <View style={styles.summaryText}>
            <Text style={styles.title}>
              {t("agentStream.changes.summary", { count: summary.fileCount })}
            </Text>
            <DiffStat additions={summary.additions} deletions={summary.deletions} />
          </View>
        </View>
        <View style={styles.actions}>
          {canRevertTurn ? (
            <Button
              size="sm"
              variant="ghost"
              leftIcon={Undo2}
              disabled={discardPending}
              loading={discardPending}
              testID="turn-changes-undo"
              onPress={revertTurn}
            >
              {t("agentStream.changes.undo")}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" testID="turn-changes-review" onPress={reviewTurn}>
            {t("agentStream.changes.review")}
          </Button>
        </View>
      </View>
      <View style={styles.divider} />
      <View style={styles.files}>
        {visibleFiles.map((file) => (
          <TurnChangeRow key={file.path} cwd={cwd} file={file} onReview={onReview} />
        ))}
      </View>
      {hiddenFileCount > 0 || expanded ? (
        <Button
          variant="ghost"
          size="sm"
          accessibilityRole="button"
          accessibilityState={expandedAccessibilityState}
          onPress={toggleExpanded}
          style={styles.expandButton}
          trailing={expandIcon}
          testID="turn-changes-expand"
        >
          {expanded
            ? t("agentStream.changes.showLess")
            : t("agentStream.changes.showMore", { count: hiddenFileCount })}
        </Button>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  cardList: {
    width: "100%",
    gap: theme.spacing[3],
    paddingBottom: theme.spacing[6],
  },
  card: {
    width: "100%",
    overflow: "hidden",
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.xl,
    paddingBottom: theme.spacing[6],
  },
  header: {
    minHeight: 88,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  summaryGroup: {
    minWidth: 180,
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  fileIcon: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
  },
  summaryText: {
    minWidth: 0,
    flex: 1,
    gap: theme.spacing[1],
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  divider: {
    height: theme.borderWidth[1],
    backgroundColor: theme.colors.border,
  },
  files: {
    paddingHorizontal: theme.spacing[2],
    paddingTop: theme.spacing[2],
  },
  expandButton: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    marginHorizontal: theme.spacing[4],
    marginTop: theme.spacing[1],
    paddingVertical: theme.spacing[1],
  },
  expandText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
}));
