import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, Pressable } from "react-native";
import { Gesture } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// oxlint-disable-next-line no-restricted-imports -- Preserves the upstream grandfathered implementation in the branch overlay.
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { X } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { formatPrTabLabel, PullRequestTabIcon } from "@/git/pull-request-panel";
import { usePanelStore, selectIsCompactFileExplorerOpen } from "@/stores/panel-store";
import { useCloseFileExplorerGesture } from "@/mobile-panels/gestures";
import { MobilePanelOverlay } from "@/mobile-panels/presentation";
import {
  HEADER_INNER_HEIGHT,
  HEADER_INNER_HEIGHT_MOBILE,
  HEADER_TOP_PADDING_MOBILE,
} from "@/constants/layout";
import { ChangesSurface } from "@/git/diff-pane";
import { changesStateSchema, defaultChangesState, type ChangesState } from "@/panels/changes/state";
import { FileExplorerPane } from "./file-explorer-pane";
import { useKeyboardShiftStyle } from "@/keyboard/shift";
import { WindowChromeSafeArea } from "@/utils/desktop-window";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { RetainedPanel, RetainedPanelActivity } from "@/components/retained-panel";
import { useMountedTabSet } from "@/screens/workspace/use-mounted-tab-set";
import { usePullRequestPanelAvailability } from "@/panels/pull-request-availability";
import { PullRequestContent } from "@/panels/pull-request";
import { useAddFileToChat } from "@/panels/use-add-file-to-chat";
import { SidebarResizeHandle } from "@/components/sidebar-resize-handle";
import {
  SIDEBAR_RESIZE_ACTIVATION_OFFSET,
  SIDEBAR_RESIZE_FAIL_OFFSET,
} from "@/components/sidebar-resize-handle-layout";
import { resolveExplorerSidebarWidth } from "@/components/explorer-sidebar-layout";
import {
  collectAllTabs,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { deriveWorkspacePaneState } from "@/screens/workspace/workspace-pane-state";
import { TaskSummaryPane } from "@/task-summary/panel";
import {
  useWorkspaceTaskSummaryAgent,
  type WorkspaceTaskSummaryAgent,
} from "@/task-summary/use-workspace-task-summary-agent";

function logExplorerSidebar(_event: string, _details: Record<string, unknown>): void {}

interface ExplorerSidebarProps {
  serverId: string;
  workspaceId?: string | null;
  workspaceRoot: string;
  isGit: boolean;
  onOpenFile?: (filePath: string) => void;
}

interface ExplorerSidebarSharedState {
  explorerTab: ExplorerTab;
  handleTabPress: (tab: ExplorerTab) => void;
}

type ExplorerTab = "changes" | "files" | "pr" | "task-summary";
const EXPLORER_TARGETS: Record<ExplorerTab, WorkspaceTabTarget> = {
  changes: { kind: "changes_tree" },
  files: { kind: "files" },
  pr: { kind: "pull_request" },
  "task-summary": { kind: "task_summary" },
};

function useExplorerSidebarSharedState({
  serverId,
  workspaceId,
  isGit,
}: Pick<ExplorerSidebarProps, "serverId" | "workspaceId" | "isGit">): ExplorerSidebarSharedState {
  const selection = useActiveWorkspaceSelection();
  const resolvedWorkspaceId =
    workspaceId ?? (selection?.serverId === serverId ? selection.workspaceId : null);
  const workspaceKey = resolvedWorkspaceId ? `${serverId}:${resolvedWorkspaceId}` : null;
  const explorerTab = useWorkspaceLayoutStore((state): ExplorerTab => {
    const layout = workspaceKey ? state.layoutByWorkspace[workspaceKey] : null;
    const paneId = workspaceKey ? selectExplorerSidebarPaneId(state, workspaceKey) : null;
    const kind =
      layout && paneId
        ? deriveWorkspacePaneState({
            layout,
            paneId,
            tabs: collectAllTabs(layout.root),
          }).activeTab?.descriptor.target.kind
        : null;
    switch (kind) {
      case "changes_tree":
        return "changes";
      case "files":
        return "files";
      case "pull_request":
        return "pr";
      case "task_summary":
        return "task-summary";
      default:
        return isGit ? "changes" : "files";
    }
  });
  const handleTabPress = useCallback(
    (tab: ExplorerTab) => {
      if (!workspaceKey) return;
      const store = useWorkspaceLayoutStore.getState();
      const paneId = store.showExplorerSidebar(workspaceKey);
      if (!paneId) return;
      store.openTab({
        workspaceKey,
        target: EXPLORER_TARGETS[tab],
        intent: "reveal",
        placement: { mode: "pane", paneId },
      });
    },
    [workspaceKey],
  );

  return { explorerTab, handleTabPress };
}

export function CompactExplorerSidebar({
  serverId,
  workspaceId,
  workspaceRoot,
  isGit,
  onOpenFile,
}: ExplorerSidebarProps) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const isOpen = usePanelStore(selectIsCompactFileExplorerOpen);
  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);
  const { explorerTab, handleTabPress } = useExplorerSidebarSharedState({
    serverId,
    workspaceId,
    isGit,
  });
  const usePanelKeyboardPadding = !isGit || explorerTab !== "changes";
  const { style: mobileKeyboardInsetStyle } = useKeyboardShiftStyle({
    mode: "padding",
    enabled: usePanelKeyboardPadding,
  });
  const { gesture: closeGesture } = useCloseFileExplorerGesture();

  const handleClose = useCallback(
    (reason: string) => {
      logExplorerSidebar("handleClose", {
        reason,
        isOpen,
      });
      showMobileAgent();
    },
    [isOpen, showMobileAgent],
  );

  const handleHeaderClose = useCallback(() => handleClose("header-close-button"), [handleClose]);

  const mobileSidebarStyle = useMemo(
    () => [
      {
        paddingTop: insets.top + HEADER_TOP_PADDING_MOBILE,
        paddingBottom: usePanelKeyboardPadding ? 0 : insets.bottom,
        backgroundColor: theme.colors.surfaceSidebar,
      },
      mobileKeyboardInsetStyle,
    ],
    [
      insets.bottom,
      insets.top,
      mobileKeyboardInsetStyle,
      theme.colors.surfaceSidebar,
      usePanelKeyboardPadding,
    ],
  );

  return (
    <RetainedPanelActivity active={isOpen}>
      <MobilePanelOverlay
        panel="file-explorer"
        closeGesture={closeGesture}
        panelStyle={mobileSidebarStyle}
      >
        <ExplorerSidebarContent
          activeTab={explorerTab}
          onTabPress={handleTabPress}
          onClose={handleHeaderClose}
          serverId={serverId}
          workspaceId={workspaceId}
          workspaceRoot={workspaceRoot}
          isGit={isGit}
          isOpen={isOpen}
          onOpenFile={onOpenFile}
        />
      </MobilePanelOverlay>
    </RetainedPanelActivity>
  );
}

interface NativeExplorerSidebarDockProps extends ExplorerSidebarProps {
  persistenceKey: string;
  containerWidth: number;
}

export function NativeExplorerSidebarDock({
  serverId,
  workspaceId,
  workspaceRoot,
  isGit,
  onOpenFile,
  persistenceKey,
  containerWidth,
}: NativeExplorerSidebarDockProps) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const isOpen = usePanelStore(selectIsCompactFileExplorerOpen);
  const showMobileAgent = usePanelStore((state) => state.showMobileAgent);
  const storedWidth = useWorkspaceLayoutStore(
    (state) => state.explorerSidebarWidthByWorkspace[persistenceKey],
  );
  const resizeExplorerSidebar = useWorkspaceLayoutStore((state) => state.resizeExplorerSidebar);
  const visibleWidth = resolveExplorerSidebarWidth({
    requestedWidth: storedWidth,
    containerWidth,
  });
  const resizeWidth = useSharedValue(visibleWidth);
  const startWidthRef = useRef(visibleWidth);
  const [resizePressed, setResizePressed] = useState(false);
  const { explorerTab, handleTabPress } = useExplorerSidebarSharedState({
    serverId,
    workspaceId,
    isGit,
  });

  useEffect(() => {
    resizeWidth.value = visibleWidth;
  }, [resizeWidth, visibleWidth]);

  const showResizeGrip = useCallback(() => setResizePressed(true), []);
  const hideResizeGrip = useCallback(() => setResizePressed(false), []);
  const commitWidth = useCallback(
    (width: number) => resizeExplorerSidebar(persistenceKey, width),
    [persistenceKey, resizeExplorerSidebar],
  );
  const resizeGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(true)
        .hitSlop({ left: 8, right: 8, top: 0, bottom: 0 })
        .onBegin(() => scheduleOnRN(showResizeGrip))
        .activeOffsetX([-SIDEBAR_RESIZE_ACTIVATION_OFFSET, SIDEBAR_RESIZE_ACTIVATION_OFFSET])
        .failOffsetY([-SIDEBAR_RESIZE_FAIL_OFFSET, SIDEBAR_RESIZE_FAIL_OFFSET])
        .onStart((event) => {
          startWidthRef.current = visibleWidth + event.translationX;
          resizeWidth.value = visibleWidth;
        })
        .onUpdate((event) => {
          resizeWidth.value = resolveExplorerSidebarWidth({
            requestedWidth: startWidthRef.current - event.translationX,
            containerWidth,
          });
        })
        .onEnd(() => runOnJS(commitWidth)(resizeWidth.value))
        .onFinalize(() => scheduleOnRN(hideResizeGrip)),
    [commitWidth, containerWidth, hideResizeGrip, resizeWidth, showResizeGrip, visibleWidth],
  );
  const animatedWidthStyle = useAnimatedStyle(() => ({ width: resizeWidth.value }));
  const dockStyle = useMemo(
    () => [
      styles.nativeDock,
      {
        display: isOpen ? ("flex" as const) : ("none" as const),
        paddingTop: insets.top + HEADER_TOP_PADDING_MOBILE,
        backgroundColor: theme.colors.surfaceSidebar,
      },
      animatedWidthStyle,
    ],
    [animatedWidthStyle, insets.top, isOpen, theme.colors.surfaceSidebar],
  );
  const dockContentStyle = useMemo(
    () => [styles.nativeDockContent, { borderLeftColor: theme.colors.border }],
    [theme.colors.border],
  );

  return (
    <RetainedPanelActivity active={isOpen}>
      <Animated.View style={dockStyle} testID="native-explorer-sidebar-dock">
        <View style={dockContentStyle}>
          <SidebarResizeHandle
            edge="left"
            gesture={resizeGesture}
            pressed={resizePressed}
            testID="native-explorer-sidebar-resize-handle"
          />
          <ExplorerSidebarContent
            activeTab={explorerTab}
            onTabPress={handleTabPress}
            onClose={showMobileAgent}
            serverId={serverId}
            workspaceId={workspaceId}
            workspaceRoot={workspaceRoot}
            isGit={isGit}
            isOpen={isOpen}
            onOpenFile={onOpenFile}
          />
        </View>
      </Animated.View>
    </RetainedPanelActivity>
  );
}

interface ExplorerTabButtonProps {
  tab: ExplorerTab;
  active: boolean;
  label?: string;
  onTabPress: (tab: ExplorerTab) => void;
  testID: string;
  children?: React.ReactNode;
}

function ExplorerTabButton({
  tab,
  active,
  label,
  onTabPress,
  testID,
  children,
}: ExplorerTabButtonProps) {
  const handlePress = useCallback(() => onTabPress(tab), [onTabPress, tab]);
  const tabStyle = useMemo(() => [styles.tab, active && styles.tabActive], [active]);
  const tabTextStyle = useMemo(() => [styles.tabText, active && styles.tabTextActive], [active]);
  return (
    <Pressable testID={testID} style={tabStyle} onPress={handlePress}>
      {children}
      {label !== undefined ? (
        <Text numberOfLines={1} style={tabTextStyle}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

function resolveExplorerSidebarTab(input: {
  activeTab: ExplorerTab;
  isGit: boolean;
  showPrTab: boolean;
}): ExplorerTab {
  if (!input.isGit && (input.activeTab === "changes" || input.activeTab === "pr")) {
    return "files";
  }
  if (input.activeTab === "pr" && !input.showPrTab) {
    return input.isGit ? "changes" : "files";
  }
  return input.activeTab;
}

function TaskSummaryExplorerPane({
  active,
  agent,
  serverId,
  workspaceRoot,
  onOpenFile,
}: {
  active: boolean;
  agent: WorkspaceTaskSummaryAgent | null;
  serverId: string;
  workspaceRoot: string;
  onOpenFile?: (filePath: string) => void;
}) {
  const { t } = useTranslation();
  if (!active) {
    return null;
  }
  if (!agent) {
    return (
      <View style={styles.taskSummaryEmpty} testID="task-summary-empty">
        <Text style={styles.taskSummaryEmptyTitle}>{t("agentPanel.taskSummary.emptyTitle")}</Text>
        <Text style={styles.taskSummaryEmptyDescription}>
          {t("agentPanel.taskSummary.emptyDescription")}
        </Text>
      </View>
    );
  }
  return (
    <TaskSummaryPane
      serverId={serverId}
      agentId={agent.agentId}
      cwd={agent.cwd ?? workspaceRoot}
      onOpenFile={onOpenFile}
    />
  );
}

interface SidebarContentProps {
  activeTab: ExplorerTab;
  onTabPress: (tab: ExplorerTab) => void;
  onClose: () => void;
  serverId: string;
  workspaceId?: string | null;
  workspaceRoot: string;
  isGit: boolean;
  isOpen: boolean;
  onOpenFile?: (filePath: string) => void;
}

function ExplorerSidebarContent({
  activeTab,
  onTabPress,
  onClose,
  serverId,
  workspaceId,
  workspaceRoot,
  isGit,
  isOpen,
  onOpenFile,
}: SidebarContentProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const { prPane, showPullRequest: showPrTab } = usePullRequestPanelAvailability({
    serverId,
    cwd: workspaceRoot,
    isGit,
    requested: activeTab === "pr",
    enabled: isOpen,
    timelineEnabled: activeTab === "pr",
  });
  const taskSummaryAgent = useWorkspaceTaskSummaryAgent(serverId, workspaceId);
  const resolvedTab = resolveExplorerSidebarTab({ activeTab, isGit, showPrTab });
  const prTabLabel = formatPrTabLabel(prPane.prNumber);
  const availableTabs = useMemo<ExplorerTab[]>(() => {
    const tabs: ExplorerTab[] = isGit
      ? ["changes", "files", "task-summary"]
      : ["files", "task-summary"];
    if (isGit && showPrTab) tabs.push("pr");
    return tabs;
  }, [isGit, showPrTab]);
  const { mountedTabIds } = useMountedTabSet({
    activeTabId: resolvedTab,
    allTabIds: availableTabs,
    cap: availableTabs.length,
  });

  return (
    <View style={styles.sidebarContent} pointerEvents="auto">
      {/* Header with tabs and close button */}
      <WindowChromeSafeArea
        placement="inline"
        horizontalPadding={theme.spacing[2]}
        style={styles.header}
        testID="explorer-header"
      >
        <TitlebarDragRegion />
        <View style={styles.tabsContainer}>
          {isGit && (
            <ExplorerTabButton
              tab="changes"
              active={resolvedTab === "changes"}
              label={t("workspace.tabs.explorerSidebar.changes")}
              onTabPress={onTabPress}
              testID="explorer-tab-changes"
            />
          )}
          <ExplorerTabButton
            tab="files"
            active={resolvedTab === "files"}
            label={t("workspace.tabs.explorerSidebar.files")}
            onTabPress={onTabPress}
            testID="explorer-tab-files"
          />
          <ExplorerTabButton
            tab="task-summary"
            active={resolvedTab === "task-summary"}
            label={t("agentPanel.taskSummary.title")}
            onTabPress={onTabPress}
            testID="explorer-tab-task-summary"
          />
          {isGit && showPrTab && (
            <ExplorerTabButton
              tab="pr"
              active={resolvedTab === "pr"}
              label={prTabLabel}
              onTabPress={onTabPress}
              testID="explorer-tab-pr"
            >
              <PullRequestTabIcon
                forge={prPane.forge}
                size={13}
                color={
                  resolvedTab === "pr" ? theme.colors.foreground : theme.colors.foregroundMuted
                }
              />
            </ExplorerTabButton>
          )}
        </View>
        <View style={styles.headerRightSection}>
          <Pressable
            onPress={onClose}
            style={styles.closeButton}
            testID="explorer-close"
            nativeID="explorer-close"
            accessible
            accessibilityRole="button"
            accessibilityLabel={t("workspace.tabs.explorerSidebar.close")}
            hitSlop={8}
          >
            {({ hovered, pressed }) => (
              <X
                size={18}
                color={hovered || pressed ? theme.colors.foreground : theme.colors.foregroundMuted}
              />
            )}
          </Pressable>
        </View>
      </WindowChromeSafeArea>

      {/* Content based on active tab */}
      <View style={styles.contentArea} testID="explorer-content-area">
        {mountedTabIds.has("changes") ? (
          <RetainedPanel active={resolvedTab === "changes"}>
            <ChangedFilesPane
              serverId={serverId}
              workspaceId={workspaceId}
              workspaceRoot={workspaceRoot}
              isOpen={isOpen}
              onOpenFile={onOpenFile}
            />
          </RetainedPanel>
        ) : null}
        {mountedTabIds.has("files") ? (
          <RetainedPanel active={resolvedTab === "files"}>
            <FilesPane
              serverId={serverId}
              workspaceId={workspaceId}
              workspaceRoot={workspaceRoot}
              onOpenFile={onOpenFile}
            />
          </RetainedPanel>
        ) : null}
        {mountedTabIds.has("task-summary") ? (
          <RetainedPanel active={resolvedTab === "task-summary"}>
            <TaskSummaryExplorerPane
              active={resolvedTab === "task-summary"}
              agent={taskSummaryAgent}
              serverId={serverId}
              workspaceRoot={workspaceRoot}
              onOpenFile={onOpenFile}
            />
          </RetainedPanel>
        ) : null}
        {mountedTabIds.has("pr") ? (
          <RetainedPanel active={resolvedTab === "pr"}>
            <PrTabContent
              serverId={serverId}
              workspaceId={workspaceId}
              cwd={workspaceRoot}
              prPane={prPane}
            />
          </RetainedPanel>
        ) : null}
      </View>
    </View>
  );
}

function ChangedFilesPane({
  serverId,
  workspaceId,
  workspaceRoot,
  isOpen,
  onOpenFile,
}: Pick<
  SidebarContentProps,
  "serverId" | "workspaceId" | "workspaceRoot" | "isOpen" | "onOpenFile"
>) {
  const { addFile, canAddToChat } = useAddFileToChat({ serverId, workspaceId });
  const [changesState, setChangesState] = useState<ChangesState>(() =>
    changesStateSchema.parse(defaultChangesState),
  );
  return (
    <ChangesSurface
      serverId={serverId}
      workspaceId={workspaceId}
      cwd={workspaceRoot}
      enabled={isOpen}
      onOpenFile={onOpenFile}
      onAddToChat={canAddToChat ? addFile : undefined}
      state={changesState}
      onStateChange={setChangesState}
    />
  );
}

function FilesPane({
  serverId,
  workspaceId,
  workspaceRoot,
  onOpenFile,
}: Pick<SidebarContentProps, "serverId" | "workspaceId" | "workspaceRoot" | "onOpenFile">) {
  const { addFile, canAddToChat } = useAddFileToChat({ serverId, workspaceId });
  return (
    <FileExplorerPane
      serverId={serverId}
      workspaceId={workspaceId}
      workspaceRoot={workspaceRoot}
      onOpenFile={onOpenFile}
      onAddToChat={canAddToChat ? addFile : undefined}
    />
  );
}

const PrTabContent = PullRequestContent;

const styles = StyleSheet.create((theme) => ({
  nativeDock: {
    position: "relative",
    height: "100%",
    minHeight: 0,
    overflow: "hidden",
  },
  nativeDockContent: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    borderLeftWidth: 1,
  },
  sidebarContent: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },
  header: {
    position: "relative",
    height: {
      xs: HEADER_INNER_HEIGHT_MOBILE,
      md: HEADER_INNER_HEIGHT,
    },
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  tabsContainer: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    gap: theme.spacing[1],
  },
  tab: {
    minWidth: 0,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
  },
  tabActive: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  tabText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  tabTextActive: {
    color: theme.colors.foreground,
  },
  tabTextMuted: {
    opacity: 0.8,
  },
  headerRightSection: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  closeButton: {
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  contentArea: {
    flex: 1,
    minHeight: 0,
  },
  taskSummaryEmpty: {
    flex: 1,
    minHeight: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[6],
  },
  taskSummaryEmptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    textAlign: "center",
  },
  taskSummaryEmptyDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
    textAlign: "center",
  },
}));
