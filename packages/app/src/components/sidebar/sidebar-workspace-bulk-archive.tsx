import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Check } from "lucide-react-native";
import { create } from "zustand";
import { useTranslation } from "react-i18next";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  buildWorktreeArchiveRiskReasons,
  toWorktreeArchiveRisk,
} from "@/git/worktree-archive-warning";
import { archiveWorkspacesOptimistically } from "@/workspace/workspace-archive";
import { removeWorkspaces } from "@/workspace/workspace-remove";
import { redirectIfArchivingActiveWorkspace } from "@/utils/sidebar-workspace-archive-redirect";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { useHostFeatureMap } from "@/runtime/host-features";
import type { Theme } from "@/styles/theme";

interface SidebarWorkspaceBulkArchiveState {
  active: boolean;
  archiving: boolean;
  removing: boolean;
  selectedKeys: ReadonlySet<string>;
  start: (initialKeys?: readonly string[]) => void;
  cancel: () => void;
  toggle: (workspaceKey: string) => void;
  setArchiving: (archiving: boolean) => void;
  setRemoving: (removing: boolean) => void;
  keepSelected: (workspaceKeys: string[]) => void;
}

export const useSidebarWorkspaceBulkArchiveStore = create<SidebarWorkspaceBulkArchiveState>(
  (set) => ({
    active: false,
    archiving: false,
    removing: false,
    selectedKeys: new Set<string>(),
    start: (initialKeys) => set({ active: true, selectedKeys: new Set<string>(initialKeys ?? []) }),
    cancel: () =>
      set({
        active: false,
        archiving: false,
        removing: false,
        selectedKeys: new Set<string>(),
      }),
    toggle: (workspaceKey) =>
      set((state) => {
        if (!state.active || state.archiving || state.removing) {
          return state;
        }
        const selectedKeys = new Set(state.selectedKeys);
        if (selectedKeys.has(workspaceKey)) {
          selectedKeys.delete(workspaceKey);
        } else {
          selectedKeys.add(workspaceKey);
        }
        return { selectedKeys };
      }),
    setArchiving: (archiving) => set({ archiving }),
    setRemoving: (removing) => set({ removing }),
    keepSelected: (workspaceKeys) =>
      set({
        active: workspaceKeys.length > 0,
        selectedKeys: new Set(workspaceKeys),
      }),
  }),
);

export function useSidebarWorkspaceBulkSelection(workspaceKey: string) {
  const active = useSidebarWorkspaceBulkArchiveStore((state) => state.active);
  const archiving = useSidebarWorkspaceBulkArchiveStore((state) => state.archiving);
  const removing = useSidebarWorkspaceBulkArchiveStore((state) => state.removing);
  const selected = useSidebarWorkspaceBulkArchiveStore((state) =>
    state.selectedKeys.has(workspaceKey),
  );
  const toggleSelection = useSidebarWorkspaceBulkArchiveStore((state) => state.toggle);
  const toggle = useCallback(() => toggleSelection(workspaceKey), [toggleSelection, workspaceKey]);

  return { active, busy: archiving || removing, selected, toggle };
}

export function useSidebarWorkspaceBulkArchive(
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>,
) {
  const { t } = useTranslation();
  const toast = useToast();
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const active = useSidebarWorkspaceBulkArchiveStore((state) => state.active);
  const archiving = useSidebarWorkspaceBulkArchiveStore((state) => state.archiving);
  const removing = useSidebarWorkspaceBulkArchiveStore((state) => state.removing);
  const selectedKeys = useSidebarWorkspaceBulkArchiveStore((state) => state.selectedKeys);
  const start = useSidebarWorkspaceBulkArchiveStore((state) => state.start);
  const cancel = useSidebarWorkspaceBulkArchiveStore((state) => state.cancel);
  const setArchiving = useSidebarWorkspaceBulkArchiveStore((state) => state.setArchiving);
  const setRemoving = useSidebarWorkspaceBulkArchiveStore((state) => state.setRemoving);
  const keepSelected = useSidebarWorkspaceBulkArchiveStore((state) => state.keepSelected);

  const selectedWorkspaces = useMemo(
    () =>
      Array.from(selectedKeys).flatMap((workspaceKey) => {
        const workspace = workspaceEntriesByKey.get(workspaceKey);
        return workspace && workspace.archivingAt === null ? [workspace] : [];
      }),
    [selectedKeys, workspaceEntriesByKey],
  );
  const selectedServerIds = useMemo(
    () => Array.from(new Set(selectedWorkspaces.map((workspace) => workspace.serverId))),
    [selectedWorkspaces],
  );
  const removeSupportedByServerId = useHostFeatureMap(selectedServerIds, "workspaceRemove");
  const removeUnsupportedCount = selectedWorkspaces.filter(
    (workspace) => removeSupportedByServerId.get(workspace.serverId) !== true,
  ).length;
  const busy = archiving || removing;
  const startWithAll = useCallback(() => {
    start(
      Array.from(workspaceEntriesByKey.values())
        .filter((workspace) => workspace.archivingAt === null)
        .map((workspace) => workspace.workspaceKey),
    );
  }, [start, workspaceEntriesByKey]);

  const archiveSelected = useCallback(async () => {
    if (busy || selectedWorkspaces.length === 0) {
      return;
    }

    const riskyWorktreeCount = selectedWorkspaces.filter(
      (workspace) =>
        workspace.workspaceKind === "worktree" &&
        buildWorktreeArchiveRiskReasons(toWorktreeArchiveRisk(workspace)).length > 0,
    ).length;
    const messageParts = [
      t("sidebar.workspace.bulkArchive.message", { count: selectedWorkspaces.length }),
    ];
    if (riskyWorktreeCount > 0) {
      messageParts.push(
        t("sidebar.workspace.bulkArchive.riskyWorktrees", { count: riskyWorktreeCount }),
      );
    }

    const confirmed = await confirmDialog({
      title: t("sidebar.workspace.bulkArchive.title", { count: selectedWorkspaces.length }),
      message: messageParts.join("\n\n"),
      confirmLabel: t("sidebar.workspace.bulkArchive.confirm"),
      cancelLabel: t("common.actions.cancel"),
      destructive: true,
    });
    if (!confirmed) {
      return;
    }

    setArchiving(true);
    try {
      for (const workspace of selectedWorkspaces) {
        redirectIfArchivingActiveWorkspace({
          serverId: workspace.serverId,
          workspaceId: workspace.workspaceId,
          activeWorkspaceSelection,
        });
      }

      const failures = await archiveWorkspacesOptimistically({
        getClient: (serverId) => getHostRuntimeStore().getClient(serverId),
        workspaces: selectedWorkspaces.map(({ serverId, workspaceId }) => ({
          serverId,
          workspaceId,
        })),
      });
      const failedKeys = new Set(
        failures.map(({ serverId, workspaceId }) => `${serverId}:${workspaceId}`),
      );

      for (const workspace of selectedWorkspaces) {
        if (failedKeys.has(workspace.workspaceKey)) {
          continue;
        }
        const persistenceKey = buildWorkspaceTabPersistenceKey(workspace);
        if (persistenceKey) {
          useWorkspaceLayoutStore.getState().retainArchivedWorkspaceTabs(persistenceKey);
        }
      }

      if (failures.length > 0) {
        keepSelected(Array.from(failedKeys));
        toast.error(
          t("sidebar.workspace.bulkArchive.failed", {
            count: failures.length,
          }),
        );
      } else {
        cancel();
      }
    } finally {
      setArchiving(false);
    }
  }, [
    activeWorkspaceSelection,
    busy,
    cancel,
    keepSelected,
    selectedWorkspaces,
    setArchiving,
    t,
    toast,
  ]);

  const removeSelected = useCallback(async () => {
    if (busy || selectedWorkspaces.length === 0 || removeUnsupportedCount > 0) {
      return;
    }

    const confirmed = await confirmDialog({
      title: t("sidebar.workspace.bulkArchive.removeTitle", {
        count: selectedWorkspaces.length,
      }),
      message: t("sidebar.workspace.bulkArchive.removeMessage", {
        count: selectedWorkspaces.length,
      }),
      confirmLabel: t("sidebar.workspace.bulkArchive.removeConfirm"),
      cancelLabel: t("common.actions.cancel"),
      destructive: true,
    });
    if (!confirmed) {
      return;
    }

    setRemoving(true);
    try {
      for (const workspace of selectedWorkspaces) {
        redirectIfArchivingActiveWorkspace({
          serverId: workspace.serverId,
          workspaceId: workspace.workspaceId,
          activeWorkspaceSelection,
        });
      }

      const failures = await removeWorkspaces({
        getClient: (serverId) => getHostRuntimeStore().getClient(serverId),
        workspaces: selectedWorkspaces.map(({ serverId, workspaceId }) => ({
          serverId,
          workspaceId,
        })),
      });
      const failedKeys = new Set(
        failures.map(({ serverId, workspaceId }) => `${serverId}:${workspaceId}`),
      );

      for (const workspace of selectedWorkspaces) {
        if (failedKeys.has(workspace.workspaceKey)) {
          continue;
        }
        const persistenceKey = buildWorkspaceTabPersistenceKey(workspace);
        if (persistenceKey) {
          useWorkspaceLayoutStore.getState().purgeWorkspace(persistenceKey);
        }
      }

      if (failures.length > 0) {
        keepSelected(Array.from(failedKeys));
        toast.error(
          t("sidebar.workspace.bulkArchive.removeFailed", {
            count: failures.length,
          }),
        );
      } else {
        cancel();
      }
    } finally {
      setRemoving(false);
    }
  }, [
    activeWorkspaceSelection,
    busy,
    cancel,
    keepSelected,
    removeUnsupportedCount,
    selectedWorkspaces,
    setRemoving,
    t,
    toast,
  ]);

  return {
    active,
    archiving,
    removing,
    busy,
    selectedCount: selectedWorkspaces.length,
    removeUnsupportedCount,
    start,
    startWithAll,
    cancel,
    archiveSelected,
    removeSelected,
  };
}

const checkColorMapping = (theme: Theme) => ({
  color: theme.colors.primaryForeground,
});
const ThemedCheck = withUnistyles(Check);

export function SidebarBulkSelectionIndicator({
  selected,
  testID,
}: {
  selected: boolean;
  testID?: string;
}) {
  return (
    <View
      style={[styles.checkbox, selected && styles.checkboxSelected]}
      testID={testID ?? (selected ? "sidebar-workspace-selected" : "sidebar-workspace-unselected")}
    >
      {selected ? <ThemedCheck size={12} uniProps={checkColorMapping} /> : null}
    </View>
  );
}

export function SidebarWorkspaceBulkSelectionIndicator({ selected }: { selected: boolean }) {
  return <SidebarBulkSelectionIndicator selected={selected} />;
}

const styles = StyleSheet.create((theme) => ({
  checkbox: {
    width: theme.iconSize.md,
    height: theme.iconSize.md,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: theme.colors.foregroundExtraMuted,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  checkboxSelected: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primary,
  },
}));
