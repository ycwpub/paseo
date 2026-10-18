import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Files } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { FileExplorerPane } from "@/components/file-explorer-pane";
import {
  SelectField,
  type SelectFieldOption,
  type SelectFieldRenderOptionInput,
} from "@/components/ui/select-field";
import { useFetchQuery } from "@/data/query";
import { usePaneContext } from "@/panels/pane-context";
import { definePanel, type PanelPresentation } from "@/panels/panel-registry";
import { useAddFileToChat } from "@/panels/use-add-file-to-chat";
import { useHostRuntimeClient, useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useWorkspace } from "@/stores/session-store-hooks";
import { buildAbsoluteExplorerPath } from "@/utils/explorer-paths";
import { formatProjectResourceDirectoryPath } from "@/utils/project-resource-directories";
import {
  FILES_PANEL_DIRECTORY_SCOPE_IDS,
  resolveFilesPanelDirectoryScopes,
  resolveFilesPanelPath,
  type FilesPanelDirectoryScopeId,
} from "./files-panel-directory-scopes";

const ThemedFiles = withUnistyles(Files);
const EMPTY_ROOTS: string[] = [];
const projectFilesPanelPresentation = {
  label: (t) => t("panels.files.label"),
  subtitle: (t) => t("panels.files.subtitle"),
  tooltip: (t) => t("panels.files.tooltip"),
  icon: ThemedFiles,
} satisfies PanelPresentation;

interface FilesPanelDirectoryBrowserProps {
  serverId: string;
  workspaceId: string;
  onOpenFile: (path: string) => void;
  onOpenFileToSide?: (path: string) => void;
  onAddToChat?: (path: string) => void;
}

export function FilesPanelDirectoryBrowser({
  serverId,
  workspaceId,
  onOpenFile,
  onOpenFileToSide,
  onAddToChat,
}: FilesPanelDirectoryBrowserProps) {
  const workspace = useWorkspace(serverId, workspaceId);
  const client = useHostRuntimeClient(serverId);
  const runtimeSnapshot = useHostRuntimeSnapshot(serverId);
  const [selectedScopeId, setSelectedScopeId] = useState<FilesPanelDirectoryScopeId>("project");
  const [selectedRootIndex, setSelectedRootIndex] = useState(0);

  const projectConfigQuery = useFetchQuery({
    queryKey: [
      "files-panel-project-config",
      serverId,
      workspace?.projectId,
      workspace?.projectRootPath,
      runtimeSnapshot?.connectionEpoch,
    ],
    enabled: Boolean(client && workspace && runtimeSnapshot?.connectionStatus === "online"),
    dataShape: "value",
    queryFn: async () => {
      if (!client || !workspace) return null;
      const result = await client.readProjectConfig(
        workspace.projectRootPath,
        undefined,
        workspace.projectId,
      );
      return result.ok ? (result.config?.project ?? null) : null;
    },
    retry: false,
    staleTimeMs: 30_000,
  });

  const scopes = useMemo(
    () =>
      workspace
        ? resolveFilesPanelDirectoryScopes({
            workspace,
            projectConfig: projectConfigQuery.data,
          })
        : [],
    [projectConfigQuery.data, workspace],
  );
  const selectedScope =
    scopes.find((scope) => scope.id === selectedScopeId) ??
    scopes.find((scope) => scope.id === FILES_PANEL_DIRECTORY_SCOPE_IDS[0]);
  const roots = selectedScope?.roots ?? EMPTY_ROOTS;
  const activeRoot = roots[selectedRootIndex] ?? "";
  const activeRootDisplayPath = formatProjectResourceDirectoryPath(activeRoot);
  const activeRootDisplay = useMemo(
    () => (activeRoot ? { label: activeRootDisplayPath } : null),
    [activeRoot, activeRootDisplayPath],
  );
  const rootOptions = useMemo<SelectFieldOption<number>[]>(
    () =>
      roots.map((root, index) => ({
        id: `directory-root-${index}`,
        value: index,
        label: root,
        testID: `files-panel-directory-root-option-${index}`,
      })),
    [roots],
  );
  const workspaceDirectory = workspace?.workspaceDirectory.trim() ?? "";

  useEffect(() => {
    setSelectedScopeId("project");
    setSelectedRootIndex(0);
  }, [serverId, workspaceId]);

  useEffect(() => {
    if (selectedRootIndex < roots.length) return;
    setSelectedRootIndex(0);
  }, [roots.length, selectedRootIndex]);

  const selectScope = useCallback((scopeId: FilesPanelDirectoryScopeId) => {
    setSelectedScopeId(scopeId);
    setSelectedRootIndex(0);
  }, []);

  const resolvePath = useCallback(
    (entryPath: string) =>
      resolveFilesPanelPath({
        root: activeRoot,
        workspaceDirectory,
        entryPath,
        buildAbsolutePath: buildAbsoluteExplorerPath,
      }),
    [activeRoot, workspaceDirectory],
  );
  const handleOpenFile = useCallback(
    (entryPath: string) => onOpenFile(resolvePath(entryPath)),
    [onOpenFile, resolvePath],
  );
  const handleOpenFileToSide = useCallback(
    (entryPath: string) => onOpenFileToSide?.(resolvePath(entryPath)),
    [onOpenFileToSide, resolvePath],
  );
  const handleAddToChat = useCallback(
    (entryPath: string) => onAddToChat?.(resolvePath(entryPath)),
    [onAddToChat, resolvePath],
  );

  if (!workspace) {
    return (
      <View style={styles.centerState}>
        <Text style={styles.emptyText}>未找到 Workspace 目录。</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.scopeTabs} testID="files-panel-directory-scopes">
        {scopes.map((scope) => (
          <DirectoryScopeTab
            key={scope.id}
            id={scope.id}
            label={scope.label}
            selected={scope.id === selectedScopeId}
            onSelect={selectScope}
          />
        ))}
      </View>

      {activeRoot ? (
        <View style={styles.rootPicker} testID="files-panel-directory-root-picker">
          {roots.length > 1 ? (
            <SelectField<number>
              label="选择目录"
              value={selectedRootIndex}
              selectedDisplay={activeRootDisplay}
              options={rootOptions}
              onChange={setSelectedRootIndex}
              placeholder="请选择目录"
              emptyText="没有可选目录"
              searchable
              searchPlaceholder="搜索目录路径"
              title="选择目录"
              field={false}
              renderOption={renderDirectoryRootOption}
              testID="files-panel-directory-root-select"
              triggerTestID="files-panel-directory-root-select-trigger"
            />
          ) : null}
          <Text selectable style={styles.rootPathText} testID="files-panel-directory-root-path">
            {activeRootDisplayPath}
          </Text>
        </View>
      ) : null}

      {activeRoot ? (
        <View style={styles.explorer}>
          <FileExplorerPane
            key={`${selectedScopeId}:${activeRoot}`}
            serverId={serverId}
            workspaceId={activeRoot === workspaceDirectory ? workspaceId : null}
            workspaceRoot={activeRoot}
            onOpenFile={handleOpenFile}
            onOpenFileToSide={onOpenFileToSide ? handleOpenFileToSide : undefined}
            onAddToChat={onAddToChat ? handleAddToChat : undefined}
          />
        </View>
      ) : (
        <View style={styles.centerState} testID="files-panel-directory-empty">
          <Text style={styles.emptyText}>此类型暂未配置目录。</Text>
        </View>
      )}
    </View>
  );
}

function ProjectFilesPanel() {
  const { serverId, workspaceId, target, openPreferredTarget, openTargetToSide } = usePaneContext();
  const { addFile, canAddToChat } = useAddFileToChat({ serverId, workspaceId });
  if (target.kind !== "files") {
    throw new Error("ProjectFilesPanel requires files target");
  }
  const onOpenFile = useCallback(
    (path: string) => openPreferredTarget({ kind: "file", path }, "explorerFiles"),
    [openPreferredTarget],
  );
  const onOpenFileToSide = useCallback(
    (path: string) => openTargetToSide?.({ kind: "file", path }),
    [openTargetToSide],
  );
  return (
    <FilesPanelDirectoryBrowser
      serverId={serverId}
      workspaceId={workspaceId}
      onOpenFile={onOpenFile}
      onOpenFileToSide={openTargetToSide ? onOpenFileToSide : undefined}
      onAddToChat={canAddToChat ? addFile : undefined}
    />
  );
}

export const projectFilesPanelRegistration = definePanel("files", {
  component: ProjectFilesPanel,
  presentation: projectFilesPanelPresentation,
});

function DirectoryScopeTab({
  id,
  label,
  selected,
  onSelect,
}: {
  id: FilesPanelDirectoryScopeId;
  label: string;
  selected: boolean;
  onSelect: (id: FilesPanelDirectoryScopeId) => void;
}) {
  const handlePress = useCallback(() => onSelect(id), [id, onSelect]);
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={selected ? SELECTED_TAB_STATE : UNSELECTED_TAB_STATE}
      onPress={handlePress}
      style={[styles.scopeTab, selected && styles.scopeTabSelected]}
      testID={`files-panel-directory-scope-${id}`}
    >
      <Text numberOfLines={1} style={[styles.scopeLabel, selected && styles.scopeLabelSelected]}>
        {label}
      </Text>
    </Pressable>
  );
}

function renderDirectoryRootOption({
  option,
  selected,
  active,
  onPress,
}: SelectFieldRenderOptionInput<number>) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={option.label}
      accessibilityState={selected ? SELECTED_TAB_STATE : UNSELECTED_TAB_STATE}
      onPress={onPress}
      style={[styles.rootOption, (selected || active) && styles.rootOptionActive]}
      testID={option.testID}
    >
      <Text style={[styles.rootOptionText, selected && styles.rootOptionTextSelected]}>
        {formatProjectResourceDirectoryPath(option.label)}
      </Text>
    </Pressable>
  );
}

const SELECTED_TAB_STATE = { selected: true } as const;
const UNSELECTED_TAB_STATE = { selected: false } as const;

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  scopeTabs: {
    flexGrow: 0,
    flexShrink: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.spacing[1],
    rowGap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  scopeTab: {
    minHeight: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  scopeTabSelected: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  scopeLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  scopeLabelSelected: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
  rootPicker: {
    flexShrink: 0,
    gap: theme.spacing[1],
    width: "100%",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  rootPathText: {
    flexShrink: 1,
    width: "100%",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  rootOption: {
    width: "100%",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  rootOptionActive: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  rootOptionText: {
    flexShrink: 1,
    width: "100%",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  rootOptionTextSelected: {
    fontWeight: theme.fontWeight.semibold,
  },
  explorer: {
    flex: 1,
    minHeight: 0,
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
}));
