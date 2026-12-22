import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  Archive,
  CheckCheck,
  ChevronsDown,
  ChevronsUp,
  FolderCheck,
  ListChecks,
  Search,
  Trash2,
  X,
} from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { SidebarDisplayPreferencesMenu } from "@/components/sidebar/display-preferences/menu";
import { useSidebarModel } from "@/components/sidebar/sidebar-model";
import { useSidebarProjectBulkArchive } from "@/components/sidebar/sidebar-project-bulk-archive";
import { useSidebarWorkspaceBulkArchive } from "@/components/sidebar/sidebar-workspace-bulk-archive";
import { Shortcut } from "@/components/ui/shortcut";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useShortcutKeys } from "@/hooks/use-shortcut-keys";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import type { Theme } from "@/styles/theme";

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const foregroundMutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const ThemedArchive = withUnistyles(Archive);
const ThemedCheckCheck = withUnistyles(CheckCheck);
const ThemedChevronsDown = withUnistyles(ChevronsDown);
const ThemedChevronsUp = withUnistyles(ChevronsUp);
const ThemedFolderCheck = withUnistyles(FolderCheck);
const ThemedListChecks = withUnistyles(ListChecks);
const ThemedSearch = withUnistyles(Search);
const ThemedTrash2 = withUnistyles(Trash2);
const ThemedX = withUnistyles(X);

type HeaderIconName =
  | "archive"
  | "check-check"
  | "chevrons-down"
  | "chevrons-up"
  | "folder-check"
  | "list-checks"
  | "search"
  | "trash"
  | "x";

function HeaderIcon({ highlighted, name }: { highlighted: boolean; name: HeaderIconName }) {
  const uniProps = highlighted ? foregroundColorMapping : foregroundMutedColorMapping;
  let icon: ReactNode;

  switch (name) {
    case "archive":
      icon = <ThemedArchive size={14} uniProps={uniProps} />;
      break;
    case "check-check":
      icon = <ThemedCheckCheck size={14} uniProps={uniProps} />;
      break;
    case "chevrons-down":
      icon = <ThemedChevronsDown size={14} uniProps={uniProps} />;
      break;
    case "chevrons-up":
      icon = <ThemedChevronsUp size={14} uniProps={uniProps} />;
      break;
    case "folder-check":
      icon = <ThemedFolderCheck size={14} uniProps={uniProps} />;
      break;
    case "list-checks":
      icon = <ThemedListChecks size={14} uniProps={uniProps} />;
      break;
    case "search":
      icon = <ThemedSearch size={14} uniProps={uniProps} />;
      break;
    case "trash":
      icon = <ThemedTrash2 size={14} uniProps={uniProps} />;
      break;
    case "x":
      icon = <ThemedX size={14} uniProps={uniProps} />;
      break;
  }

  return icon;
}

function HeaderTooltipContent({
  label,
  shortcutKeys,
}: {
  label: string;
  shortcutKeys?: ReturnType<typeof useShortcutKeys>;
}) {
  return (
    <View style={styles.tooltipRow}>
      <Text style={styles.tooltipText}>{label}</Text>
      {shortcutKeys ? <Shortcut chord={shortcutKeys} /> : null}
    </View>
  );
}

function HeaderIconButton({
  label,
  testID,
  icon,
  onPress,
  disabled = false,
  shortcutKeys,
}: {
  label: string;
  testID: string;
  icon: HeaderIconName;
  onPress: () => void;
  disabled?: boolean;
  shortcutKeys?: ReturnType<typeof useShortcutKeys>;
}) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const handleHoverIn = useCallback(() => setHovered(true), []);
  const handleHoverOut = useCallback(() => setHovered(false), []);
  const handlePressIn = useCallback(() => setPressed(true), []);
  const handlePressOut = useCallback(() => setPressed(false), []);

  return (
    <ToolbarButton
      label={label}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      shortcut={shortcutKeys}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
    >
      <HeaderIcon name={icon} highlighted={hovered || pressed} />
    </ToolbarButton>
  );
}

export function WorkspacesSectionHeader() {
  const { t } = useTranslation();
  const {
    allWorkspaceGroupsCollapsed,
    setAllWorkspaceGroupsCollapsed,
    workspaceEntriesByKey,
    projects,
    groupMode,
  } = useSidebarModel();
  const bulkArchive = useSidebarWorkspaceBulkArchive(workspaceEntriesByKey);
  const projectBulkArchive = useSidebarProjectBulkArchive(projects);
  const projectSelectionActive = projectBulkArchive.active;
  const cancelProjectSelection = projectBulkArchive.cancel;
  useEffect(() => {
    if (projectSelectionActive && groupMode !== "project") {
      cancelProjectSelection();
    }
  }, [cancelProjectSelection, groupMode, projectSelectionActive]);
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const commandCenterKeys = useShortcutKeys("toggle-command-center");
  const handleSearchPress = useCallback(() => setCommandCenterOpen(true), [setCommandCenterOpen]);
  const handleToggleAllPress = useCallback(
    () => setAllWorkspaceGroupsCollapsed(!allWorkspaceGroupsCollapsed),
    [allWorkspaceGroupsCollapsed, setAllWorkspaceGroupsCollapsed],
  );
  const handleBulkArchivePress = useCallback(() => {
    void bulkArchive.archiveSelected();
  }, [bulkArchive]);
  const handleBulkRemovePress = useCallback(() => {
    void bulkArchive.removeSelected();
  }, [bulkArchive]);
  const handleSelectWorkspacesPress = useCallback(() => {
    projectBulkArchive.cancel();
    bulkArchive.start();
  }, [bulkArchive, projectBulkArchive]);
  const handleSelectProjectsPress = useCallback(() => {
    bulkArchive.cancel();
    projectBulkArchive.start();
  }, [bulkArchive, projectBulkArchive]);
  const handleProjectBulkArchivePress = useCallback(() => {
    void projectBulkArchive.archiveSelected();
  }, [projectBulkArchive]);
  const handleProjectBulkRemovePress = useCallback(() => {
    void projectBulkArchive.removeSelected();
  }, [projectBulkArchive]);
  const toggleAllIcon = allWorkspaceGroupsCollapsed ? "chevrons-down" : "chevrons-up";
  const toggleAllLabel = allWorkspaceGroupsCollapsed
    ? t("sidebar.actions.expandAllWorkspaces")
    : t("sidebar.actions.collapseAllWorkspaces");
  let title = t("shell.commandCenter.workspaces");
  if (projectBulkArchive.active) {
    title = t("sidebar.project.bulkArchive.selected", {
      count: projectBulkArchive.selectedCount,
    });
  } else if (bulkArchive.active) {
    title = t("sidebar.workspace.bulkArchive.selected", { count: bulkArchive.selectedCount });
  }

  return (
    <View style={styles.header}>
      <Text style={styles.title}>{title}</Text>
      <View style={styles.actions}>
        {projectBulkArchive.active ? (
          <>
            <HeaderIconButton
              label={
                projectBulkArchive.allSelected
                  ? t("sidebar.project.bulkArchive.clearSelection")
                  : t("sidebar.project.bulkArchive.selectAll")
              }
              testID="sidebar-toggle-all-projects"
              icon="check-check"
              onPress={projectBulkArchive.toggleAll}
              disabled={projects.length === 0 || projectBulkArchive.busy}
            />
            <HeaderIconButton
              label={t("sidebar.project.bulkArchive.archiveConfirm")}
              testID="sidebar-bulk-archive-projects"
              icon="archive"
              onPress={handleProjectBulkArchivePress}
              disabled={projectBulkArchive.selectedCount === 0 || projectBulkArchive.busy}
            />
            <HeaderIconButton
              label={t("sidebar.project.bulkArchive.removeConfirm")}
              testID="sidebar-bulk-remove-projects"
              icon="trash"
              onPress={handleProjectBulkRemovePress}
              disabled={projectBulkArchive.selectedCount === 0 || projectBulkArchive.busy}
            />
            <HeaderIconButton
              label={t("sidebar.project.bulkArchive.cancel")}
              testID="sidebar-cancel-project-selection"
              icon="x"
              onPress={projectBulkArchive.cancel}
              disabled={projectBulkArchive.busy}
            />
          </>
        ) : null}
        {!projectBulkArchive.active && bulkArchive.active ? (
          <>
            <HeaderIconButton
              label={t("sidebar.workspace.bulkArchive.confirm")}
              testID="sidebar-bulk-archive-workspaces"
              icon="archive"
              onPress={handleBulkArchivePress}
              disabled={bulkArchive.selectedCount === 0 || bulkArchive.busy}
            />
            <HeaderIconButton
              label={
                bulkArchive.removeUnsupportedCount > 0
                  ? t("sidebar.workspace.bulkArchive.removeUnsupported", {
                      count: bulkArchive.removeUnsupportedCount,
                    })
                  : t("sidebar.workspace.bulkArchive.removeConfirm")
              }
              testID="sidebar-bulk-remove-workspaces"
              icon="trash"
              onPress={handleBulkRemovePress}
              disabled={
                bulkArchive.selectedCount === 0 ||
                bulkArchive.busy ||
                bulkArchive.removeUnsupportedCount > 0
              }
            />
            <HeaderIconButton
              label={t("sidebar.workspace.bulkArchive.cancel")}
              testID="sidebar-cancel-workspace-selection"
              icon="x"
              onPress={bulkArchive.cancel}
              disabled={bulkArchive.busy}
            />
          </>
        ) : null}
        {!projectBulkArchive.active && !bulkArchive.active ? (
          <>
            {groupMode === "project" && projects.length > 0 ? (
              <HeaderIconButton
                label={t("sidebar.project.bulkArchive.select")}
                testID="sidebar-select-projects"
                icon="folder-check"
                onPress={handleSelectProjectsPress}
              />
            ) : null}
            <HeaderIconButton
              label={t("sidebar.workspace.bulkArchive.select")}
              testID="sidebar-select-workspaces"
              icon="list-checks"
              onPress={handleSelectWorkspacesPress}
            />
            <HeaderIconButton
              label={toggleAllLabel}
              testID="sidebar-toggle-all-workspaces"
              icon={toggleAllIcon}
              onPress={handleToggleAllPress}
            />
            <HeaderIconButton
              label="搜索"
              testID="sidebar-command-center-search"
              icon="search"
              onPress={handleSearchPress}
              shortcutKeys={commandCenterKeys}
            />
            <Tooltip delayDuration={300}>
              <TooltipTrigger asChild>
                <View>
                  <SidebarDisplayPreferencesMenu />
                </View>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="center" offset={8}>
                <HeaderTooltipContent label="显示偏好" />
              </TooltipContent>
            </Tooltip>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingLeft: theme.spacing[2],
    paddingRight: 4,
    paddingTop: theme.spacing[1],
    paddingBottom: theme.spacing[1],
  },
  title: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
}));
