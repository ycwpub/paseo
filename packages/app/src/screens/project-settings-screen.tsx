import { TokenStatisticsAction } from "@/usage/token-statistics-action";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Platform, Text, View } from "react-native";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useFocusEffect } from "@react-navigation/native";
import { StyleSheet } from "react-native-unistyles";
// oxlint-disable-next-line no-restricted-imports -- Preserves the upstream grandfathered implementation in the branch overlay.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, MoreVertical, Pencil, Plus, X } from "lucide-react-native";
import { ProjectIconView } from "@/components/project-icon-view";
import type {
  PaseoConfigRaw,
  PaseoConfigRevision,
  ProjectConfigRpcError,
} from "@getpaseo/protocol/messages";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Alert } from "@/components/ui/alert";
import { ExternalLink } from "@/components/ui/external-link";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Switch } from "@/components/ui/switch";
import { CheckboxRow } from "@/components/ui/checkbox";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { ProjectEditSheet } from "@/components/project-edit-sheet";
import { FormTextInput } from "@/components/ui/form-field";

import { SettingsGroup } from "@/components/settings/headings/settings-group";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useProjects } from "@/hooks/use-projects";
import type { ProjectEditFormSnapshot } from "@/projects/edit-form";
import { useProjectIcons } from "@/projects/icons";
import { createProjectIconTarget } from "@/projects/icon-target";
import { ProjectParentLink } from "@/projects/project-parent-link";
import { resolveProjectSettingsTarget } from "@/projects/project-settings-target";
import { ProjectLarkGroupsList } from "@/projects/lark/project-lark-groups-list";
import { ProjectLinkedPluginProjects } from "@/plugins/project/project-linked-plugin-projects";
import { openProjectKnowledgeSettings } from "@/navigation/settings-feature-navigation";
import { useHostRuntimeClient, useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { useToast } from "@/contexts/toast-context";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { ProjectMemoryCard } from "@/screens/settings/memory/project-memory-card";
import { confirmDialog } from "@/utils/confirm-dialog";
import {
  applyDraftToConfig,
  configToDraft,
  METADATA_PROMPT_KEYS,
  projectDirectoryDraftError,
  type LifecycleOriginalKind,
  type MetadataPromptKey,
  type ProjectConfigDraft,
  type ProjectDirectoryDraft,
  type ProjectDirectoryKey,
  type ProjectScriptDraft,
  type ProjectVariableDraft,
} from "@/projects/config/project-config-editor-model";
import { ProjectDirectoryListSection } from "@/projects/config/project-directory-list-section";
import { ProjectAutoArchiveGroup } from "@/projects/config/auto-archive-fields";
import {
  autoArchiveDraftError,
  autoArchiveFieldsSupported,
  type AutoArchiveDraft,
} from "@/projects/config/project-auto-archive";
import { invalidateProjectAutoArchiveQueries } from "@/projects/config/use-project-auto-archive";
import {
  getProjectHostEntry,
  getProjectSummaryForHostProject,
  type ProjectHostEntry,
  type ProjectSummary,
} from "@/utils/projects";
import { ProjectCallPermissionsEditor } from "@/projects/permissions/project-call-permissions-editor";
import type {
  ProjectHttpPermissionRuleDraft,
  ProjectToolAuditRuleDraft,
} from "@/projects/permissions/project-call-permissions-model";
import { resolveProjectHttpPermissionAvailability } from "@/projects/permissions/project-call-permissions-availability";
import {
  hasEquivalentHttpRule,
  hasEquivalentToolRule,
} from "@/screens/settings/security/security-request-history-model";
import { SecurityRequestHistoryPage } from "@/screens/settings/security/security-request-history-page";
import { SecurityRequestTypesPage } from "@/screens/settings/security/security-request-types-page";
import { ExternalProxyRequestTypesPage } from "@/screens/settings/security/external-proxy-request-types-page";

const SCRIPT_SERVICE_TYPE = "service";

const ICON_SIZE = 14;

interface MetadataPromptField {
  titleKey: string;
  placeholderKey: string;
  sectionTestID: string;
  inputTestID: string;
}

const METADATA_PROMPT_FIELDS: Record<MetadataPromptKey, MetadataPromptField> = {
  branchName: {
    titleKey: "settings.project.metadata.branchName",
    placeholderKey: "settings.project.metadata.branchNamePlaceholder",
    sectionTestID: "metadata-prompt-branch-name-section",
    inputTestID: "metadata-prompt-branch-name-input",
  },
  commitMessage: {
    titleKey: "settings.project.metadata.commitMessage",
    placeholderKey: "settings.project.metadata.commitMessagePlaceholder",
    sectionTestID: "metadata-prompt-commit-message-section",
    inputTestID: "metadata-prompt-commit-message-input",
  },
  pullRequest: {
    titleKey: "settings.project.metadata.pullRequest",
    placeholderKey: "settings.project.metadata.pullRequestPlaceholder",
    sectionTestID: "metadata-prompt-pull-request-section",
    inputTestID: "metadata-prompt-pull-request-input",
  },
};

const WORKTREE_DOCS_URL = "https://paseo.sh/docs/worktrees";
const QUIET_COMPLETION_ROW_STYLE = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 12,
};

type ReadProjectConfigData = Awaited<ReturnType<DaemonClient["readProjectConfig"]>>;

export interface ProjectSettingsScreenProps {
  serverId: string;
  projectId: string;
  onBackToProjects: () => void;
  showBackToProjects: boolean;
}

export default function ProjectSettingsScreen({
  serverId,
  projectId,
  onBackToProjects,
  showBackToProjects,
}: ProjectSettingsScreenProps) {
  const { projects } = useProjects();
  const project = useMemo(
    () => getProjectSummaryForHostProject(projects, serverId, projectId),
    [projectId, projects, serverId],
  );
  const selectedHost = getProjectHostEntry(project, serverId, projectId);
  const settingsTarget = resolveProjectSettingsTarget(selectedHost);
  const selectedSnapshot = useHostRuntimeSnapshot(serverId);
  const supportsProjectConfigById = useHostFeature(serverId, "projectConfigById");
  const isHostGone =
    Boolean(serverId) &&
    (selectedSnapshot?.connectionStatus === "offline" ||
      selectedSnapshot?.connectionStatus === "error");

  const client = useHostRuntimeClient(serverId);

  if (!project || settingsTarget.kind === "unavailable" || !client || isHostGone) {
    return (
      <NoEditableTarget
        onBackToProjects={onBackToProjects}
        showBackToProjects={showBackToProjects}
      />
    );
  }

  return (
    <ProjectSettingsBody
      project={project}
      selectedHost={settingsTarget.host}
      client={client}
      isHostGone={isHostGone}
      canEditProjectConfig={settingsTarget.kind === "directory-backed" || supportsProjectConfigById}
      onBackToProjects={onBackToProjects}
      showBackToProjects={showBackToProjects}
    />
  );
}

function NoEditableTarget({
  onBackToProjects,
  showBackToProjects,
}: {
  onBackToProjects: () => void;
  showBackToProjects: boolean;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.noTargetContainer}>
      {showBackToProjects ? <BackToProjectsButton onPress={onBackToProjects} /> : null}
      <Text style={styles.noTargetText}>{t("settings.project.noEditableTarget")}</Text>
      {showBackToProjects ? (
        <Button
          testID="project-settings-back-button"
          onPress={onBackToProjects}
          variant="secondary"
          size="md"
        >
          {t("settings.project.backToProjects")}
        </Button>
      ) : null}
    </View>
  );
}

function BackToProjectsButton({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      testID="project-settings-back-link"
      accessibilityLabel={t("settings.project.backToProjects")}
      onPress={onPress}
      variant="ghost"
      size="sm"
      leftIcon={ArrowLeft}
      style={styles.backButton}
    >
      {t("settings.project.backToProjects")}
    </Button>
  );
}

interface ProjectSettingsBodyProps {
  project: ProjectSummary;
  selectedHost: ProjectHostEntry;
  client: DaemonClient;
  isHostGone: boolean;
  canEditProjectConfig: boolean;
  onBackToProjects: () => void;
  showBackToProjects: boolean;
}

function ProjectSettingsBody({
  project,
  selectedHost,
  client,
  isHostGone,
  canEditProjectConfig,
  onBackToProjects,
  showBackToProjects,
}: ProjectSettingsBodyProps) {
  const { t } = useTranslation();
  const [isEditSheetOpen, setIsEditSheetOpen] = useState(false);
  const [editSessionId, setEditSessionId] = useState(0);
  const [securityRequestDetailVisible, setSecurityRequestDetailVisible] = useState(false);
  const openEditSheet = useCallback(() => {
    setEditSessionId((id) => id + 1);
    setIsEditSheetOpen(true);
  }, []);
  const closeEditSheet = useCallback(() => setIsEditSheetOpen(false), []);
  const queryKey = useMemo(
    () => ["project-config", selectedHost.serverId, selectedHost.projectId] as const,
    [selectedHost.projectId, selectedHost.serverId],
  );

  const readQuery = useQuery({
    queryKey,
    queryFn: () =>
      client.readProjectConfig(selectedHost.repoRoot, undefined, selectedHost.projectId),
    enabled: canEditProjectConfig,
    retry: false,
  });
  const refetchProjectConfig = readQuery.refetch;
  useFocusEffect(
    useCallback(() => {
      void refetchProjectConfig();
    }, [refetchProjectConfig]),
  );

  const data = readQuery.data;
  const supportsCustomIcon = useHostFeature(selectedHost.serverId, "projectCustomIcon");
  const customIconRevision = selectedHost.customIconRevision ?? null;
  const projectIconTargets = useMemo(() => {
    const target = createProjectIconTarget({
      projectViewKey: project.viewKey,
      placement: { ...selectedHost, iconWorkingDir: selectedHost.repoRoot },
    });
    return target ? [target] : [];
  }, [project.viewKey, selectedHost]);
  const projectIcons = useProjectIcons({ projects: projectIconTargets });
  const projectIconDataUri = projectIcons.get(project.viewKey) ?? null;
  const editSnapshot = useMemo<ProjectEditFormSnapshot>(
    () => ({
      projectName: selectedHost.projectName,
      projectCustomName: selectedHost.projectCustomName,
      hasCustomIcon: customIconRevision !== null,
      currentIconDataUri: projectIconDataUri,
    }),
    [
      customIconRevision,
      projectIconDataUri,
      selectedHost.projectCustomName,
      selectedHost.projectName,
    ],
  );
  const loadedConfig: PaseoConfigRaw | null = data?.ok ? (data.config ?? {}) : null;
  const loadedRevision: PaseoConfigRevision | null = data?.ok ? data.revision : null;
  const hasUncommittedWorktreeSetupChanges =
    data?.ok === true && data.hasUncommittedWorktreeSetupChanges === true;
  const readError: ProjectConfigRpcError | null = data && !data.ok ? data.error : null;

  const handleReload = useCallback(() => {
    void readQuery.refetch();
  }, [readQuery]);
  const handleSecurityRequestPageChange = useCallback((page: "history" | "types" | null) => {
    setSecurityRequestDetailVisible(page !== null);
  }, []);

  return (
    <View role="main" style={styles.body}>
      <View style={securityRequestDetailVisible ? styles.hidden : undefined}>
        {showBackToProjects ? <BackToProjectsButton onPress={onBackToProjects} /> : null}

        <View style={styles.headerBlock}>
          <View style={styles.titleRow}>
            <ProjectTitleIcon
              iconDataUri={projectIconDataUri}
              projectName={selectedHost.projectName}
              projectViewKey={project.viewKey}
            />
            <Text style={styles.projectTitle} numberOfLines={1}>
              {selectedHost.projectName}
            </Text>
            <ToolbarButton
              testID="project-edit-button"
              label={t("settings.project.edit.title")}
              onPress={openEditSheet}
              hitSlop={8}
            >
              <Pencil size={ICON_SIZE} color={styles.iconColor.color} />
            </ToolbarButton>
          </View>
          <Text style={styles.projectId} selectable>
            {t("settings.project.projectId")}: {selectedHost.projectId}
          </Text>
          <ProjectParentLink
            serverId={selectedHost.serverId}
            parentProjectId={selectedHost.parentProjectId ?? null}
          />
          <Text style={styles.projectPath} selectable>
            {t("settings.project.projectPath")}: {selectedHost.projectPath ?? selectedHost.repoRoot}
          </Text>
        </View>

        <ProjectEditSheet
          // A new instance per open seeds the form from the project as it stands now.
          key={`${selectedHost.serverId}:${selectedHost.projectId}:${editSessionId}`}
          visible={isEditSheetOpen}
          onClose={closeEditSheet}
          serverId={selectedHost.serverId}
          projectId={selectedHost.projectId}
          projectViewKey={project.viewKey}
          client={client}
          supportsCustomIcon={supportsCustomIcon}
          snapshot={editSnapshot}
        />

        <ProjectKnowledgeCard serverId={selectedHost.serverId} projectId={selectedHost.projectId} />
        <ProjectMemoryCard serverId={selectedHost.serverId} projectId={selectedHost.projectId} />
        <ProjectLinkedPluginProjects
          serverId={selectedHost.serverId}
          projectId={selectedHost.projectId}
        />
      </View>

      {canEditProjectConfig ? (
        renderContent({
          readQuery,
          loadedConfig,
          loadedRevision,
          hasUncommittedWorktreeSetupChanges,
          readError,
          selectedHost,
          queryKey,
          client,
          onReload: handleReload,
          isHostGone,
          onBackToProjects,
          showBackToProjects,
          onSecurityRequestPageChange: handleSecurityRequestPageChange,
        })
      ) : (
        <DirectorylessProjectNotice />
      )}
    </View>
  );
}

function DirectorylessProjectNotice() {
  const { t } = useTranslation();
  return (
    <View style={styles.errorBlock}>
      <Alert
        testID="directoryless-project-notice"
        variant="info"
        title={t("settings.project.noEditableTarget")}
        description={t("settings.project.readFailures.missingSingleHost")}
      />
    </View>
  );
}

interface RenderContentInput {
  readQuery: ReturnType<typeof useQuery<ReadProjectConfigData>>;
  loadedConfig: PaseoConfigRaw | null;
  loadedRevision: PaseoConfigRevision | null;
  hasUncommittedWorktreeSetupChanges: boolean;
  readError: ProjectConfigRpcError | null;
  selectedHost: ProjectHostEntry;
  queryKey: readonly [string, string, string];
  client: DaemonClient;
  onReload: () => void;
  isHostGone: boolean;
  onBackToProjects: () => void;
  showBackToProjects: boolean;
  onSecurityRequestPageChange(page: "history" | "types" | null): void;
}

function renderContent({
  readQuery,
  loadedConfig,
  loadedRevision,
  hasUncommittedWorktreeSetupChanges,
  readError,
  selectedHost,
  queryKey,
  client,
  onReload,
  isHostGone,
  onBackToProjects,
  showBackToProjects,
  onSecurityRequestPageChange,
}: RenderContentInput) {
  if (readQuery.isLoading) {
    return (
      <View style={styles.centered}>
        <LoadingSpinner color={ResolveSpinnerColor()} />
      </View>
    );
  }

  if (readQuery.isError) {
    return <ReadFailureCallout kind="transport" error={readQuery.error} onReload={onReload} />;
  }

  if (readError) {
    return <ReadFailureCallout kind={readError.code} error={null} onReload={onReload} />;
  }

  if (isHostGone) {
    return (
      <NoEditableTarget
        onBackToProjects={onBackToProjects}
        showBackToProjects={showBackToProjects}
      />
    );
  }

  if (!loadedConfig) {
    return (
      <View style={styles.centered}>
        <LoadingSpinner color={ResolveSpinnerColor()} />
      </View>
    );
  }

  const formKey = `${selectedHost.serverId}::${
    selectedHost.projectId
  }::${revisionToKey(loadedRevision)}`;
  return (
    <ProjectConfigForm
      key={formKey}
      baseConfig={loadedConfig}
      revision={loadedRevision}
      hasUncommittedWorktreeSetupChanges={hasUncommittedWorktreeSetupChanges}
      repoRoot={selectedHost.repoRoot}
      projectId={selectedHost.projectId}
      serverId={selectedHost.serverId}
      queryKey={queryKey}
      client={client}
      onReload={onReload}
      onSecurityRequestPageChange={onSecurityRequestPageChange}
    />
  );
}

function revisionToKey(revision: PaseoConfigRevision | null): string {
  if (!revision) return "none";
  return `${revision.mtimeMs}-${revision.size}`;
}

interface ReadFailureCalloutProps {
  kind: "transport" | ProjectConfigRpcError["code"];
  error: unknown;
  onReload: () => void;
}

function ReadFailureCallout({ kind, error, onReload }: ReadFailureCalloutProps) {
  const { t } = useTranslation();
  const { testID, title, description } = resolveReadFailureCopy({
    kind,
    error,
    t,
  });
  return (
    <View style={styles.errorBlock}>
      <Alert testID={testID} variant="error" title={title} description={description}>
        <Button testID={`${testID}-action-0`} onPress={onReload} variant="outline" size="sm">
          {t("settings.project.actions.reload")}
        </Button>
      </Alert>
    </View>
  );
}

function resolveReadFailureCopy(input: {
  kind: ReadFailureCalloutProps["kind"];
  error: unknown;
  t: TFunction;
}): { testID: string; title: string; description: string } {
  if (input.kind === "invalid_project_config") {
    return {
      testID: "invalid-callout",
      title: input.t("settings.project.readFailures.invalidTitle"),
      description: input.t("settings.project.readFailures.invalidDescription"),
    };
  }
  if (input.kind === "project_not_found") {
    return {
      testID: "project-not-found-callout",
      title: input.t("settings.project.readFailures.missingTitle"),
      description: input.t("settings.project.readFailures.missingSingleHost"),
    };
  }
  if (input.kind === "transport") {
    const detail = errorToDetail(input.error);
    return {
      testID: "read-transport-callout",
      title: input.t("settings.project.readFailures.transportTitle"),
      description: detail ?? input.t("settings.project.readFailures.transportFallback"),
    };
  }
  return {
    testID: "read-failed-callout",
    title: input.t("settings.project.readFailures.failedTitle"),
    description: input.t("settings.project.readFailures.failedDescription"),
  };
}

function errorToDetail(error: unknown): string | null {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return null;
}

interface ProjectConfigFormProps {
  baseConfig: PaseoConfigRaw;
  revision: PaseoConfigRevision | null;
  hasUncommittedWorktreeSetupChanges: boolean;
  repoRoot: string;
  projectId: string;
  serverId: string;
  queryKey: readonly [string, string, string];
  client: DaemonClient;
  onReload: () => void;
  onSecurityRequestPageChange(page: "history" | "types" | null): void;
}

function ProjectConfigForm({
  baseConfig,
  revision,
  hasUncommittedWorktreeSetupChanges,
  repoRoot,
  projectId,
  serverId,
  queryKey,
  client,
  onReload,
  onSecurityRequestPageChange,
}: ProjectConfigFormProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { config: daemonConfig, patchConfig } = useDaemonConfig(serverId);
  const externalProxyFeature = useHostFeature(serverId, "projectExternalProxy");
  const securityHistoryFeature = useHostFeature(serverId, "securityRequestHistory");
  const commandMatchModesSupported = useHostFeature(serverId, "toolCommandMatchModes");
  const autoArchiveSupported = useHostFeature(serverId, "projectAutoArchive");
  const autoDeleteSupported = useHostFeature(serverId, "projectAutoDelete");
  const httpPermissionAvailability = useMemo(
    () =>
      resolveProjectHttpPermissionAvailability({
        featureAdvertised: externalProxyFeature,
        externalProxyEnabled: daemonConfig?.externalProxy.enabled === true,
      }),
    [daemonConfig?.externalProxy.enabled, externalProxyFeature],
  );

  const [draft, setDraft] = useState<ProjectConfigDraft>(() => configToDraft(baseConfig));
  const retentionFieldsSupported = autoArchiveFieldsSupported(
    draft.projectAutoArchive,
    autoArchiveSupported,
  );
  const [writeError, setWriteError] = useState<ProjectConfigRpcError | null>(null);
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
  const [securityRequestPage, setSecurityRequestPage] = useState<
    "history" | "types" | "proxy-history" | "proxy-types" | null
  >(null);
  const globalIndexInterval = daemonConfig?.projectIndexing.updateIntervalMinutes ?? 1440;
  const [globalIndexIntervalText, setGlobalIndexIntervalText] = useState(
    String(globalIndexInterval),
  );

  useEffect(() => {
    setGlobalIndexIntervalText(String(globalIndexInterval));
  }, [globalIndexInterval]);
  useEffect(
    () => () => {
      onSecurityRequestPageChange(null);
    },
    [onSecurityRequestPageChange],
  );

  const saveMutation = useMutation({
    mutationFn: async (input: {
      config: PaseoConfigRaw;
      expectedRevision: PaseoConfigRevision | null;
    }) => {
      return client.writeProjectConfig({
        repoRoot,
        projectId,
        config: input.config,
        expectedRevision: input.expectedRevision,
      });
    },
    onSuccess: async (result) => {
      if (result.ok) {
        queryClient.setQueryData<ReadProjectConfigData>(queryKey, {
          ok: true,
          config: result.config,
          revision: result.revision,
          requestId: "local-cache",
          repoRoot,
          ...(result.hasUncommittedWorktreeSetupChanges === undefined
            ? {}
            : {
                hasUncommittedWorktreeSetupChanges: result.hasUncommittedWorktreeSetupChanges,
              }),
        });
        setWriteError(null);
        await invalidateProjectAutoArchiveQueries(queryClient, serverId);
        toast.show(t("settings.project.actions.saved"), { variant: "success" });
      } else {
        setWriteError(result.error);
      }
    },
  });

  const handleSave = useCallback(() => {
    if (
      saveMutation.isPending ||
      writeError?.code === "stale_project_config" ||
      (retentionFieldsSupported &&
        autoArchiveDraftError(draft.projectAutoArchive, autoDeleteSupported))
    )
      return;
    const config = applyDraftToConfig({
      draft,
      base: baseConfig,
      supportsAutoArchive: autoArchiveSupported,
    });
    saveMutation.mutate({
      config,
      expectedRevision: revision,
    });
  }, [
    draft,
    baseConfig,
    revision,
    writeError,
    saveMutation,
    autoArchiveSupported,
    autoDeleteSupported,
    retentionFieldsSupported,
  ]);

  const handleReload = useCallback(() => {
    setWriteError(null);
    onReload();
  }, [onReload]);

  const updateDraft = useCallback((updater: (draft: ProjectConfigDraft) => ProjectConfigDraft) => {
    setDraft((prev) => updater(prev));
  }, []);

  const handleSetupChange = useCallback(
    (text: string) => updateDraft((d) => ({ ...d, setupText: text })),
    [updateDraft],
  );
  const handleAutoArchiveChange = useCallback(
    (projectAutoArchive: AutoArchiveDraft) => updateDraft((d) => ({ ...d, projectAutoArchive })),
    [updateDraft],
  );
  const handleQuietCompletionToggle = useCallback(
    () =>
      updateDraft((current) => ({
        ...current,
        projectQuietCompletion: !current.projectQuietCompletion,
      })),
    [updateDraft],
  );
  const handleTeardownChange = useCallback(
    (text: string) => updateDraft((d) => ({ ...d, teardownText: text })),
    [updateDraft],
  );

  const handleMetadataPromptChange = useCallback(
    (key: MetadataPromptKey, text: string) =>
      updateDraft((d) => ({
        ...d,
        metadataPrompts: { ...d.metadataPrompts, [key]: text },
      })),
    [updateDraft],
  );

  const handleDirectoryChange = useCallback(
    (key: ProjectDirectoryKey, values: ProjectDirectoryDraft[]) =>
      updateDraft((d) => ({
        ...d,
        projectDirectories: { ...d.projectDirectories, [key]: values },
      })),
    [updateDraft],
  );
  const handleDirectoryModeChange = useCallback(
    (projectDirectoryMode: "single" | "multiple") =>
      updateDraft((d) => ({
        ...d,
        projectDirectoryMode,
        projectDirectories:
          projectDirectoryMode === "single"
            ? {
                ...d.projectDirectories,
                project: d.projectDirectories.project.slice(0, 1),
              }
            : d.projectDirectories,
      })),
    [updateDraft],
  );

  const handleIndexAutoGenerateChange = useCallback(
    (value: boolean) => updateDraft((d) => ({ ...d, projectIndexAutoGenerate: value })),
    [updateDraft],
  );

  const handleProjectIndexIntervalChange = useCallback(
    (value: string) => updateDraft((d) => ({ ...d, projectIndexUpdateIntervalText: value })),
    [updateDraft],
  );

  const handleVariablesChange = useCallback(
    (projectVariables: ProjectVariableDraft[]) => updateDraft((d) => ({ ...d, projectVariables })),
    [updateDraft],
  );
  const handleProjectCallPermissionsChange = useCallback(
    (projectCallPermissions: ProjectConfigDraft["projectCallPermissions"]) =>
      updateDraft((d) => ({ ...d, projectCallPermissions })),
    [updateDraft],
  );
  const handleAddEditedHttpRule = useCallback(
    (rule: ProjectHttpPermissionRuleDraft) => {
      const current = draft.projectCallPermissions;
      if (hasEquivalentHttpRule(current.externalProxy.rules, rule)) {
        throw new Error(
          rule.action === "allow" ? "该请求类型已在白名单中" : "该请求类型已在黑名单中",
        );
      }
      handleProjectCallPermissionsChange({
        ...current,
        configured: true,
        externalProxy: {
          ...current.externalProxy,
          configured: true,
          rules: [...current.externalProxy.rules, rule],
        },
      });
    },
    [draft.projectCallPermissions, handleProjectCallPermissionsChange],
  );
  const handleAddEditedToolRule = useCallback(
    (rule: ProjectToolAuditRuleDraft) => {
      const current = draft.projectCallPermissions;
      if (hasEquivalentToolRule(current.toolAudit.rules, rule)) {
        throw new Error(
          rule.action === "allow" ? "该请求类型已在白名单中" : "该请求类型已在黑名单中",
        );
      }
      handleProjectCallPermissionsChange({
        ...current,
        configured: true,
        toolAudit: {
          ...current.toolAudit,
          configured: true,
          rules: [...current.toolAudit.rules, rule],
        },
      });
    },
    [draft.projectCallPermissions, handleProjectCallPermissionsChange],
  );
  const openToolHistory = useCallback(() => {
    setSecurityRequestPage("history");
    onSecurityRequestPageChange("history");
  }, [onSecurityRequestPageChange]);
  const openToolTypes = useCallback(() => {
    setSecurityRequestPage("types");
    onSecurityRequestPageChange("types");
  }, [onSecurityRequestPageChange]);
  const openProxyHistory = useCallback(() => {
    setSecurityRequestPage("proxy-history");
    onSecurityRequestPageChange("history");
  }, [onSecurityRequestPageChange]);
  const openProxyTypes = useCallback(() => {
    setSecurityRequestPage("proxy-types");
    onSecurityRequestPageChange("types");
  }, [onSecurityRequestPageChange]);
  const closeSecurityRequestPage = useCallback(() => {
    setSecurityRequestPage(null);
    onSecurityRequestPageChange(null);
  }, [onSecurityRequestPageChange]);
  const handleSaveGlobalIndexInterval = useCallback(() => {
    const parsed = Number(globalIndexIntervalText.trim());
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return;
    void patchConfig({
      projectIndexing: { updateIntervalMinutes: parsed },
    }).catch((error) => {
      toast.show(error instanceof Error ? error.message : String(error), {
        variant: "error",
      });
    });
  }, [globalIndexIntervalText, patchConfig, toast]);

  const handleRemoveScript = useCallback(
    async (script: ProjectScriptDraft) => {
      const ok = await confirmDialog({
        title: t("settings.project.scripts.removeTitle"),
        message: t("settings.project.scripts.removeMessage", {
          name: script.name || t("settings.project.scripts.removeFallbackName"),
        }),
        confirmLabel: t("settings.project.scripts.actions.remove"),
        cancelLabel: t("settings.project.actions.cancel"),
        destructive: true,
      });
      if (!ok) return;
      updateDraft((d) => ({
        ...d,
        scripts: d.scripts.filter((entry) => entry.id !== script.id),
      }));
    },
    [t, updateDraft],
  );

  const handleEditScript = useCallback((script: ProjectScriptDraft) => {
    setEditingScriptId(script.id);
  }, []);

  const handleAddScript = useCallback(() => {
    const id = `script-draft-new-${Date.now()}`;
    updateDraft((d) => ({
      ...d,
      scripts: [
        ...d.scripts,
        {
          id,
          name: "",
          commandText: "",
          commandOriginalKind: "missing" satisfies LifecycleOriginalKind,
          type: "",
          portText: "",
          rawEntry: {},
        },
      ],
    }));
    setEditingScriptId(id);
  }, [updateDraft]);

  const handleEditingDraftChange = useCallback(
    (next: ProjectScriptDraft) => {
      updateDraft((d) => ({
        ...d,
        scripts: d.scripts.map((entry) => (entry.id === next.id ? next : entry)),
      }));
    },
    [updateDraft],
  );

  const handleCancelEditing = useCallback(() => {
    if (!editingScriptId) {
      return;
    }
    updateDraft((d) => {
      const entry = d.scripts.find((row) => row.id === editingScriptId);
      if (!entry) return d;
      const isEmpty =
        entry.name.trim().length === 0 &&
        entry.commandText.trim().length === 0 &&
        entry.type.trim().length === 0 &&
        entry.portText.trim().length === 0;
      if (!isEmpty) return d;
      return {
        ...d,
        scripts: d.scripts.filter((row) => row.id !== editingScriptId),
      };
    });
    setEditingScriptId(null);
  }, [editingScriptId, updateDraft]);

  const handleSaveEditing = useCallback(() => {
    setEditingScriptId(null);
  }, []);

  const editingScript = draft.scripts.find((entry) => entry.id === editingScriptId);

  const hasInvalidScripts = useMemo(
    () => draft.scripts.some((script) => validateScript(script, t).hasErrors),
    [draft.scripts, t],
  );
  const projectValidation = useMemo(() => validateProjectConfiguration(draft, t), [draft, t]);
  const archiveValidationError = useMemo(
    () =>
      retentionFieldsSupported
        ? autoArchiveDraftError(draft.projectAutoArchive, autoDeleteSupported)
        : null,
    [retentionFieldsSupported, autoDeleteSupported, draft.projectAutoArchive],
  );

  const scriptsTrailing = useMemo(
    () => (
      <ToolbarButton
        onPress={handleAddScript}
        hitSlop={8}
        label={t("settings.project.scripts.actions.add")}
        testID="scripts-add-button"
      >
        <Plus size={ICON_SIZE} color={styles.iconColor.color} />
      </ToolbarButton>
    ),
    [handleAddScript, t],
  );

  const setupDocsLink = useMemo(
    () => (
      <ExternalLink
        href={WORKTREE_DOCS_URL}
        label={t("settings.project.worktree.docs")}
        tooltip={t("settings.project.worktree.docsTooltip")}
        testID="worktree-setup-docs-link"
      />
    ),
    [t],
  );
  const teardownDocsLink = useMemo(
    () => (
      <ExternalLink
        href={WORKTREE_DOCS_URL}
        label={t("settings.project.worktree.docs")}
        tooltip={t("settings.project.worktree.docsTooltip")}
        testID="worktree-teardown-docs-link"
      />
    ),
    [t],
  );

  const isStale = writeError?.code === "stale_project_config";
  const isWriteFailed = writeError?.code === "write_failed";
  const saveDisabled =
    saveMutation.isPending ||
    isStale ||
    hasInvalidScripts ||
    projectValidation.hasErrors ||
    Boolean(archiveValidationError);

  if (securityRequestPage === "history") {
    return (
      <SecurityRequestHistoryPage
        serverId={serverId}
        projectId={projectId}
        scope="project"
        onBack={closeSecurityRequestPage}
      />
    );
  }
  if (securityRequestPage === "types") {
    return (
      <SecurityRequestTypesPage
        serverId={serverId}
        projectId={projectId}
        scope="project"
        onBack={closeSecurityRequestPage}
        onAddRule={handleAddEditedToolRule}
      />
    );
  }
  if (securityRequestPage === "proxy-history") {
    return (
      <SecurityRequestHistoryPage
        serverId={serverId}
        projectId={projectId}
        scope="project"
        kind="external_proxy"
        onBack={closeSecurityRequestPage}
      />
    );
  }
  if (securityRequestPage === "proxy-types") {
    return (
      <ExternalProxyRequestTypesPage
        serverId={serverId}
        projectId={projectId}
        scope="project"
        onBack={closeSecurityRequestPage}
        onAddRule={handleAddEditedHttpRule}
      />
    );
  }

  return (
    <View>
      <ProjectAutoArchiveGroup
        supported={retentionFieldsSupported}
        deleteSupported={autoDeleteSupported}
        value={draft.projectAutoArchive}
        onChange={handleAutoArchiveChange}
        disabled={saveMutation.isPending}
      />
      <SettingsGroup title="任务完成提醒" testID="project-quiet-completion-group">
        <View style={settingsStyles.card}>
          <CheckboxRow
            checked={draft.projectQuietCompletion}
            onToggle={handleQuietCompletionToggle}
            accessibilityLabel="任务完成时静默"
            disabled={saveMutation.isPending}
            style={QUIET_COMPLETION_ROW_STYLE}
          >
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>任务完成时静默</Text>
              <Text style={settingsStyles.rowHint}>
                开启后，本 Project 的会话完成或失败时 Paseo
                不抖动，也不显示感叹号提醒。飞书事项总结任务建议在对应 Project 开启。
              </Text>
            </View>
          </CheckboxRow>
        </View>
      </SettingsGroup>
      <ProjectCallPermissionsEditor
        value={draft.projectCallPermissions}
        onChange={handleProjectCallPermissionsChange}
        httpRulesEditable={httpPermissionAvailability.editable}
        httpRulesDisabledReason={httpPermissionAvailability.reason}
        httpHistoryVisible={securityHistoryFeature}
        commandMatchModesSupported={commandMatchModesSupported}
        onOpenProxyHistory={openProxyHistory}
        onOpenProxyTypes={openProxyTypes}
        onOpenToolHistory={openToolHistory}
        onOpenToolTypes={openToolTypes}
      />
      <ProjectLarkGroupsList
        serverId={serverId}
        projectId={projectId}
        groups={draft.projectLarkGroups}
      />
      <TokenStatisticsAction serverId={serverId} projectId={projectId} />

      <ProjectResourcesEditor
        draft={draft}
        projectDirectoryPath={repoRoot}
        globalIndexInterval={globalIndexInterval}
        globalIndexIntervalText={globalIndexIntervalText}
        validation={projectValidation}
        onDirectoryModeChange={handleDirectoryModeChange}
        onDirectoryChange={handleDirectoryChange}
        onIndexAutoGenerateChange={handleIndexAutoGenerateChange}
        onProjectIndexIntervalChange={handleProjectIndexIntervalChange}
        onGlobalIndexIntervalChange={setGlobalIndexIntervalText}
        onSaveGlobalIndexInterval={handleSaveGlobalIndexInterval}
        onVariablesChange={handleVariablesChange}
      />

      <SettingsGroup
        title={t("settings.project.worktree.title")}
        info={t("settings.project.worktree.info")}
        testID="worktree-group"
      >
        <SettingsSection
          title={t("settings.project.worktree.setup")}
          testID="worktree-setup-section"
          trailing={setupDocsLink}
        >
          {hasUncommittedWorktreeSetupChanges ? (
            <Alert
              variant="warning"
              title={t("settings.project.worktree.uncommittedTitle")}
              description={t("settings.project.worktree.uncommittedDescription")}
            />
          ) : null}
          <View style={settingsStyles.card}>
            <FormTextInput
              appearance="flush"
              multiline
              numberOfLines={3}
              testID="worktree-setup-input"
              accessibilityLabel={t("settings.project.worktree.setupAccessibility")}
              value={draft.setupText}
              onChangeText={handleSetupChange}
              placeholder="npm install"
            />
          </View>
        </SettingsSection>

        <SettingsSection
          title={t("settings.project.worktree.teardown")}
          testID="worktree-teardown-section"
          trailing={teardownDocsLink}
          flush
        >
          <View style={settingsStyles.card}>
            <FormTextInput
              appearance="flush"
              multiline
              numberOfLines={3}
              testID="worktree-teardown-input"
              accessibilityLabel={t("settings.project.worktree.teardownAccessibility")}
              value={draft.teardownText}
              onChangeText={handleTeardownChange}
              placeholder="docker compose down"
            />
          </View>
        </SettingsSection>
      </SettingsGroup>

      <SettingsGroup
        title={t("settings.project.scripts.title")}
        info={t("settings.project.scripts.info")}
        trailing={scriptsTrailing}
        testID="scripts-group"
      >
        <View style={settingsStyles.card} testID="scripts-list">
          {draft.scripts.length === 0 ? (
            <View style={settingsStyles.row}>
              <Text style={styles.emptyScripts}>{t("settings.project.scripts.empty")}</Text>
            </View>
          ) : (
            draft.scripts.map((script, index) => (
              <ScriptRow
                key={script.id}
                script={script}
                isFirst={index === 0}
                onEdit={handleEditScript}
                onRemove={handleRemoveScript}
              />
            ))
          )}
        </View>
      </SettingsGroup>

      <SettingsGroup
        title={t("settings.project.metadata.title")}
        info={t("settings.project.metadata.info")}
        testID="metadata-group"
      >
        {METADATA_PROMPT_KEYS.map((key, index) => (
          <MetadataPromptSection
            key={key}
            promptKey={key}
            value={draft.metadataPrompts[key]}
            onChange={handleMetadataPromptChange}
            flush={index === METADATA_PROMPT_KEYS.length - 1}
          />
        ))}
      </SettingsGroup>

      {isStale ? (
        <View style={styles.calloutWrap}>
          <Alert
            testID="stale-callout"
            variant="error"
            title={t("settings.project.writeFailures.staleTitle")}
            description={t("settings.project.writeFailures.staleDescription")}
          >
            <Button
              testID="stale-callout-action-0"
              onPress={handleReload}
              variant="outline"
              size="sm"
            >
              {t("settings.project.actions.reload")}
            </Button>
          </Alert>
        </View>
      ) : null}

      {isWriteFailed ? (
        <View style={styles.calloutWrap}>
          <Alert
            testID="write-failed-callout"
            variant="error"
            title={t("settings.project.writeFailures.failedTitle")}
            description={t("settings.project.writeFailures.failedDescription")}
          >
            <Button
              testID="write-failed-callout-action-0"
              onPress={handleSave}
              variant="outline"
              size="sm"
            >
              {t("settings.project.actions.tryAgain")}
            </Button>
            <Button
              testID="write-failed-callout-action-1"
              onPress={handleReload}
              variant="outline"
              size="sm"
            >
              {t("settings.project.actions.reload")}
            </Button>
          </Alert>
        </View>
      ) : null}

      <View style={styles.footer}>
        <Button
          testID="save-button"
          accessibilityLabel={t("settings.project.actions.save")}
          variant="default"
          size="md"
          disabled={saveDisabled}
          loading={saveMutation.isPending}
          onPress={handleSave}
        >
          {saveMutation.isPending
            ? t("settings.project.actions.saving")
            : t("settings.project.actions.save")}
        </Button>
      </View>

      {editingScript ? (
        <ScriptEditModal
          script={editingScript}
          onChange={handleEditingDraftChange}
          onCancel={handleCancelEditing}
          onSave={handleSaveEditing}
        />
      ) : null}
    </View>
  );
}

interface ProjectConfigurationValidation {
  hasErrors: boolean;
  projectDirectoryError: string | null;
  indexIntervalError: string | null;
  variableError: string | null;
}

function validateProjectConfiguration(
  draft: ProjectConfigDraft,
  t: TFunction,
): ProjectConfigurationValidation {
  const projectDirectoryError = projectDirectoryDraftError(
    draft,
    t("settings.project.resources.project.validation.singleRequired"),
  );
  const interval = draft.projectIndexUpdateIntervalText.trim();
  const parsedInterval = Number(interval);
  const indexIntervalError =
    interval.length > 0 && (!Number.isSafeInteger(parsedInterval) || parsedInterval <= 0)
      ? t("settings.project.indexSkill.validation.interval")
      : null;

  const variableNames = draft.projectVariables.map((entry) => entry.name.trim()).filter(Boolean);
  const invalidVariable = variableNames.find((name) => !/^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(name));
  const duplicateVariable = variableNames.find(
    (name, index) => variableNames.indexOf(name) !== index,
  );
  let variableError: string | null = null;
  if (invalidVariable) {
    variableError = t("settings.project.variables.validation.invalidName", {
      name: invalidVariable,
    });
  } else if (duplicateVariable) {
    variableError = t("settings.project.variables.validation.duplicateName", {
      name: duplicateVariable,
    });
  }
  return {
    hasErrors: Boolean(projectDirectoryError || indexIntervalError || variableError),
    projectDirectoryError,
    indexIntervalError,
    variableError,
  };
}

function ProjectKnowledgeCard({ serverId, projectId }: { serverId: string; projectId: string }) {
  const open = useCallback(() => {
    openProjectKnowledgeSettings(serverId, projectId);
  }, [projectId, serverId]);

  return (
    <SettingsGroup
      title="项目知识"
      info="管理仅对当前 Project 生效的通用知识、规范知识和项目专有知识。"
      testID="project-knowledge-entry-group"
    >
      <SettingsSection title="知识配置" flush>
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>配置知识</Text>
              <Text style={settingsStyles.rowHint}>进入知识管理页面，并自动选择当前 Project。</Text>
            </View>
            <Button size="sm" variant="outline" onPress={open} testID="project-knowledge-entry">
              配置知识
            </Button>
          </View>
        </View>
      </SettingsSection>
    </SettingsGroup>
  );
}

interface ProjectResourcesEditorProps {
  draft: ProjectConfigDraft;
  projectDirectoryPath: string;
  globalIndexInterval: number;
  globalIndexIntervalText: string;
  validation: ProjectConfigurationValidation;
  onDirectoryModeChange: (value: "single" | "multiple") => void;
  onDirectoryChange: (key: ProjectDirectoryKey, values: ProjectDirectoryDraft[]) => void;
  onIndexAutoGenerateChange: (value: boolean) => void;
  onProjectIndexIntervalChange: (value: string) => void;
  onGlobalIndexIntervalChange: (value: string) => void;
  onSaveGlobalIndexInterval: () => void;
  onVariablesChange: (values: ProjectVariableDraft[]) => void;
}

function ProjectResourcesEditor({
  draft,
  projectDirectoryPath,
  globalIndexInterval,
  globalIndexIntervalText,
  validation,
  onDirectoryModeChange,
  onDirectoryChange,
  onIndexAutoGenerateChange,
  onProjectIndexIntervalChange,
  onGlobalIndexIntervalChange,
  onSaveGlobalIndexInterval,
  onVariablesChange,
}: ProjectResourcesEditorProps) {
  const { t } = useTranslation();
  return (
    <>
      <SettingsGroup
        title={t("settings.project.resources.title")}
        info={t("settings.project.resources.info")}
        testID="project-resources-group"
      >
        <ProjectDirectoryListSection
          title={t("settings.project.resources.project.title")}
          hint={t("settings.project.resources.project.hint")}
          directoryKey="project"
          values={draft.projectDirectories.project}
          mode={draft.projectDirectoryMode}
          projectDirectoryPath={projectDirectoryPath}
          error={validation.projectDirectoryError}
          onModeChange={onDirectoryModeChange}
          onChange={onDirectoryChange}
        />
        <ProjectDirectoryListSection
          title={t("settings.project.resources.indexSkill.title")}
          hint={t("settings.project.resources.indexSkill.hint")}
          directoryKey="indexSkill"
          values={draft.projectDirectories.indexSkill}
          onChange={onDirectoryChange}
        />
        <ProjectDirectoryListSection
          title={t("settings.project.resources.workspaceData.title")}
          hint={t("settings.project.resources.workspaceData.hint")}
          directoryKey="workspaceData"
          values={draft.projectDirectories.workspaceData}
          onChange={onDirectoryChange}
          flush
        />
      </SettingsGroup>

      <SettingsGroup
        title={t("settings.project.indexSkill.title")}
        info={t("settings.project.indexSkill.info")}
        testID="project-index-group"
      >
        <View style={settingsStyles.card}>
          <View style={settingsStyles.row}>
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>
                {t("settings.project.indexSkill.autoGenerate")}
              </Text>
              <Text style={settingsStyles.rowHint}>
                {t("settings.project.indexSkill.autoGenerateHint")}
              </Text>
            </View>
            <Switch
              value={draft.projectIndexAutoGenerate}
              onValueChange={onIndexAutoGenerateChange}
              testID="project-index-auto-generate"
            />
          </View>
          <View style={styles.inlineFormRow}>
            <View style={styles.inlineFormText}>
              <Text style={settingsStyles.rowTitle}>
                {t("settings.project.indexSkill.projectInterval")}
              </Text>
              <Text style={settingsStyles.rowHint}>
                {t("settings.project.indexSkill.projectIntervalHint", {
                  minutes: globalIndexInterval,
                })}
              </Text>
            </View>
            <FormTextInput
              value={draft.projectIndexUpdateIntervalText}
              onChangeText={onProjectIndexIntervalChange}
              keyboardType="number-pad"
              placeholder={String(globalIndexInterval)}
              placeholderTextColor={styles.placeholderColor.color}
              frameStyle={styles.compactInput}
              inputStyle={styles.compactInputText}
              testID="project-index-project-interval"
            />
          </View>
          {validation.indexIntervalError ? (
            <Text style={styles.fieldError}>{validation.indexIntervalError}</Text>
          ) : null}
          <View style={styles.inlineFormRow}>
            <View style={styles.inlineFormText}>
              <Text style={settingsStyles.rowTitle}>
                {t("settings.project.indexSkill.globalInterval")}
              </Text>
              <Text style={settingsStyles.rowHint}>
                {t("settings.project.indexSkill.globalIntervalHint")}
              </Text>
            </View>
            <FormTextInput
              value={globalIndexIntervalText}
              onChangeText={onGlobalIndexIntervalChange}
              keyboardType="number-pad"
              placeholder="1440"
              placeholderTextColor={styles.placeholderColor.color}
              frameStyle={styles.compactInput}
              inputStyle={styles.compactInputText}
              testID="project-index-global-interval"
            />
            <Button variant="outline" size="sm" onPress={onSaveGlobalIndexInterval}>
              {t("settings.project.indexSkill.apply")}
            </Button>
          </View>
        </View>
      </SettingsGroup>

      <ProjectVariablesEditor
        values={draft.projectVariables}
        error={validation.variableError}
        onChange={onVariablesChange}
      />
    </>
  );
}

/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop -- Dynamic form rows bind edits to their current row values. */
function ProjectVariablesEditor({
  values,
  error,
  onChange,
}: {
  values: ProjectVariableDraft[];
  error: string | null;
  onChange: (values: ProjectVariableDraft[]) => void;
}) {
  const { t } = useTranslation();
  const add = useCallback(
    () => onChange([...values, { id: `variable-${Date.now()}`, name: "", value: "" }]),
    [onChange, values],
  );
  return (
    <SettingsGroup
      title={t("settings.project.variables.title")}
      info={t("settings.project.variables.info")}
      trailing={
        <ToolbarButton label={t("settings.project.variables.title")} onPress={add} hitSlop={8}>
          <Plus size={ICON_SIZE} color={styles.iconColor.color} />
        </ToolbarButton>
      }
      testID="project-variables-group"
    >
      <View style={settingsStyles.card}>
        {values.length === 0 ? (
          <View style={settingsStyles.row}>
            <Text style={styles.emptyScripts}>{t("settings.project.variables.empty")}</Text>
          </View>
        ) : (
          values.map((entry) => (
            <View key={entry.id} style={styles.variableRow}>
              <FormTextInput
                value={entry.name}
                onChangeText={(name) =>
                  onChange(
                    values.map((value) => (value.id === entry.id ? { ...value, name } : value)),
                  )
                }
                placeholder={t("settings.project.variables.namePlaceholder")}
                placeholderTextColor={styles.placeholderColor.color}
                frameStyle={styles.flexInput}
                inputStyle={styles.flexInputText}
              />
              <FormTextInput
                value={entry.value}
                onChangeText={(value) =>
                  onChange(values.map((item) => (item.id === entry.id ? { ...item, value } : item)))
                }
                placeholder={t("settings.project.variables.valuePlaceholder")}
                placeholderTextColor={styles.placeholderColor.color}
                frameStyle={styles.flexInput}
                inputStyle={styles.flexInputText}
              />
              <ToolbarButton
                label={t("settings.project.variables.remove")}
                onPress={() => onChange(values.filter((value) => value.id !== entry.id))}
              >
                <X size={ICON_SIZE} color={styles.iconColor.color} />
              </ToolbarButton>
            </View>
          ))
        )}
        {error ? <Text style={styles.fieldError}>{error}</Text> : null}
      </View>
    </SettingsGroup>
  );
}

/* oxlint-enable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-jsx-as-prop */

function ResolveSpinnerColor(): string {
  return styles.spinnerColor.color;
}

function ProjectTitleIcon({
  iconDataUri,
  projectName,
  projectViewKey,
}: {
  iconDataUri: string | null;
  projectName: string;
  projectViewKey: string;
}) {
  const initial = projectName.trim().charAt(0).toUpperCase() || "?";
  return (
    <ProjectIconView
      iconDataUri={iconDataUri}
      initial={initial}
      projectViewKey={projectViewKey}
      size={28}
      textStyle={styles.titleIconFallbackText}
    />
  );
}

interface MetadataPromptSectionProps {
  promptKey: MetadataPromptKey;
  value: string;
  onChange: (key: MetadataPromptKey, text: string) => void;
  flush?: boolean;
}

function MetadataPromptSection({ promptKey, value, onChange, flush }: MetadataPromptSectionProps) {
  const { t } = useTranslation();
  const meta = METADATA_PROMPT_FIELDS[promptKey];
  const title = t(meta.titleKey);
  const handleChange = useCallback(
    (text: string) => onChange(promptKey, text),
    [onChange, promptKey],
  );
  return (
    <SettingsSection title={title} testID={meta.sectionTestID} flush={flush}>
      <View style={settingsStyles.card}>
        <FormTextInput
          appearance="flush"
          multiline
          numberOfLines={3}
          testID={meta.inputTestID}
          accessibilityLabel={title}
          value={value}
          onChangeText={handleChange}
          placeholder={t(meta.placeholderKey)}
        />
      </View>
    </SettingsSection>
  );
}

interface ScriptRowProps {
  script: ProjectScriptDraft;
  isFirst: boolean;
  onEdit: (script: ProjectScriptDraft) => void;
  onRemove: (script: ProjectScriptDraft) => void;
}

function ScriptRow({ script, isFirst, onEdit, onRemove }: ScriptRowProps) {
  const { t } = useTranslation();
  const handleEdit = useCallback(() => onEdit(script), [onEdit, script]);
  const handleRemove = useCallback(() => onRemove(script), [onRemove, script]);
  const rowStyle = isFirst ? styles.scriptRow : styles.scriptRowWithBorder;

  return (
    <View style={rowStyle} testID={`script-row-${script.id}`}>
      <PressHighlight
        style={styles.scriptRowMain}
        highlightStyle={styles.rowHighlight}
        onPress={handleEdit}
      >
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {script.name || t("settings.project.scripts.untitled")}
        </Text>
        <Text style={settingsStyles.rowHint} numberOfLines={1}>
          {scriptHint(script, t)}
        </Text>
      </PressHighlight>
      <DropdownMenu>
        <DropdownMenuTrigger
          accessibilityLabel={t("settings.project.scripts.menuAccessibility")}
          testID={`script-row-menu-${script.id}`}
          style={styles.scriptKebab}
        >
          <MoreVertical size={ICON_SIZE} color={styles.chevronColor.color} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" minWidth={160}>
          <DropdownMenuItem testID={`script-action-${script.id}-edit`} onSelect={handleEdit}>
            {t("settings.project.scripts.actions.edit")}
          </DropdownMenuItem>
          <DropdownMenuItem
            testID={`script-action-${script.id}-remove`}
            destructive
            onSelect={handleRemove}
          >
            {t("settings.project.scripts.actions.remove")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </View>
  );
}

function scriptHint(script: ProjectScriptDraft, t: TFunction): string {
  const pieces: string[] = [];
  if (script.type) pieces.push(script.type);
  if (script.portText) pieces.push(t("settings.project.scripts.port", { port: script.portText }));
  if (script.commandText) pieces.push(script.commandText.split("\n")[0] ?? "");
  return pieces.join(" · ");
}

interface ScriptValidation {
  hasErrors: boolean;
  nameError: string | null;
  commandError: string | null;
}

function validateScript(script: ProjectScriptDraft, t: TFunction): ScriptValidation {
  const nameError =
    script.name.trim().length === 0 ? t("settings.project.scripts.nameRequired") : null;
  const commandError =
    script.commandText.trim().length === 0 ? t("settings.project.scripts.commandRequired") : null;
  return {
    hasErrors: Boolean(nameError || commandError),
    nameError,
    commandError,
  };
}

interface ScriptEditModalProps {
  script: ProjectScriptDraft;
  onChange: (next: ProjectScriptDraft) => void;
  onCancel: () => void;
  onSave: () => void;
}

interface ScriptFieldsTouched {
  name: boolean;
  command: boolean;
}

const ALL_TOUCHED: ScriptFieldsTouched = { name: true, command: true };
const NONE_TOUCHED: ScriptFieldsTouched = { name: false, command: false };

function ScriptEditModal({ script, onChange, onCancel, onSave }: ScriptEditModalProps) {
  const { t } = useTranslation();
  const [touched, setTouched] = useState<ScriptFieldsTouched>(NONE_TOUCHED);

  useEffect(() => {
    setTouched(NONE_TOUCHED);
  }, [script.id]);

  const markTouched = useCallback((field: keyof ScriptFieldsTouched) => {
    setTouched((prev) => (prev[field] ? prev : { ...prev, [field]: true }));
  }, []);

  const handleNameChange = useCallback(
    (text: string) => onChange({ ...script, name: text }),
    [onChange, script],
  );
  const handleCommandChange = useCallback(
    (text: string) => onChange({ ...script, commandText: text }),
    [onChange, script],
  );
  const handleServiceToggle = useCallback(
    (next: boolean) => onChange({ ...script, type: next ? SCRIPT_SERVICE_TYPE : "" }),
    [onChange, script],
  );

  const handleNameBlur = useCallback(() => markTouched("name"), [markTouched]);
  const handleCommandBlur = useCallback(() => markTouched("command"), [markTouched]);

  const validation = validateScript(script, t);

  const handleSavePress = useCallback(() => {
    if (validation.hasErrors) {
      setTouched(ALL_TOUCHED);
      return;
    }
    onSave();
  }, [validation.hasErrors, onSave]);

  const showNameError = touched.name && validation.nameError;
  const showCommandError = touched.command && validation.commandError;
  const isService = script.type === SCRIPT_SERVICE_TYPE;
  const sheetHeader = useMemo<SheetHeader>(
    () => ({
      title: script.name
        ? t("settings.project.scripts.editScript", { name: script.name })
        : t("settings.project.scripts.newScript"),
    }),
    [script.name, t],
  );

  return (
    <AdaptiveModalSheet
      visible
      header={sheetHeader}
      onClose={onCancel}
      testID="script-edit-modal"
      desktopMaxWidth={560}
    >
      <View style={styles.modalSection}>
        <Text style={styles.modalLabel}>{t("settings.project.scripts.name")}</Text>
        <FormTextInput
          testID="script-edit-name"
          accessibilityLabel={t("settings.project.scripts.nameAccessibility")}
          initialValue={script.name}
          onChangeText={handleNameChange}
          onBlur={handleNameBlur}
          placeholder="dev"
          placeholderTextColor={styles.placeholderColor.color}
          frameStyle={styles.modalInput}
          inputStyle={styles.modalInputText}
        />
        {showNameError ? (
          <Text testID="script-edit-name-error" style={styles.fieldError}>
            {validation.nameError}
          </Text>
        ) : null}
      </View>
      <View style={styles.modalSection}>
        <Text style={styles.modalLabel}>{t("settings.project.scripts.command")}</Text>
        <FormTextInput
          testID="script-edit-command"
          accessibilityLabel={t("settings.project.scripts.commandAccessibility")}
          multiline
          initialValue={script.commandText}
          onChangeText={handleCommandChange}
          onBlur={handleCommandBlur}
          placeholder="npm run dev"
          placeholderTextColor={styles.placeholderColor.color}
          frameStyle={styles.modalMultilineInput}
          inputStyle={styles.modalMultilineInputText}
        />
        {showCommandError ? (
          <Text testID="script-edit-command-error" style={styles.fieldError}>
            {validation.commandError}
          </Text>
        ) : null}
      </View>
      <View style={styles.modalSection}>
        <View style={styles.serviceToggleRow}>
          <View style={styles.serviceToggleText}>
            <Text style={styles.serviceToggleLabel}>
              {t("settings.project.scripts.runAsService")}
            </Text>
            <Text style={styles.modalHint}>{t("settings.project.scripts.serviceHint")}</Text>
          </View>
          <Switch
            value={isService}
            onValueChange={handleServiceToggle}
            accessibilityLabel={t("settings.project.scripts.runAsService")}
            testID="script-edit-service-toggle"
          />
        </View>
      </View>
      <View style={styles.modalFooter}>
        <Button onPress={onCancel} variant="ghost" size="md" testID="script-edit-cancel">
          {t("settings.project.actions.cancel")}
        </Button>
        <Button onPress={handleSavePress} variant="default" size="md" testID="script-edit-save">
          {t("settings.project.actions.save")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  noTargetContainer: {
    padding: theme.spacing[4],
    alignItems: "flex-start",
    gap: theme.spacing[3],
  },
  noTargetText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  body: {
    padding: theme.spacing[4],
    gap: theme.spacing[2],
  },
  hidden: {
    display: "none",
  },
  backButton: {
    alignSelf: "flex-start",
    paddingHorizontal: 0,
  },
  headerBlock: {
    marginTop: theme.spacing[2],
    marginBottom: theme.spacing[4],
    gap: theme.spacing[2],
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  projectTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    flexShrink: 1,
  },
  editButton: {
    padding: theme.spacing[1],
  },
  projectId: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontFamily: Platform.select({ web: "monospace", default: undefined }),
  },
  projectPath: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontFamily: Platform.select({ web: "monospace", default: undefined }),
    flexShrink: 1,
  },
  nameEditorRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  nameEditorIconButton: {
    padding: theme.spacing[1],
  },
  titleIconFallbackText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  iconColor: {
    color: theme.colors.foregroundMuted,
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
  },
  errorBlock: {
    marginTop: theme.spacing[2],
  },
  noticeBlock: {
    marginTop: theme.spacing[2],
  },
  emptyScripts: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  variableRow: {
    flexDirection: {
      xs: "column",
      md: "row",
    },
    alignItems: {
      xs: "stretch",
      md: "center",
    },
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
  },
  flexInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  flexInputText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  compactInput: {
    width: 120,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  compactInputText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  rowHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  inlineFormRow: {
    flexDirection: {
      xs: "column",
      md: "row",
    },
    alignItems: {
      xs: "stretch",
      md: "center",
    },
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  inlineFormText: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  scriptRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
  },
  scriptRowWithBorder: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  scriptRowMain: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  scriptKebab: {
    padding: theme.spacing[1],
  },
  calloutWrap: {
    marginTop: theme.spacing[3],
  },
  footer: {
    marginTop: theme.spacing[4],
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  modalSection: {
    gap: theme.spacing[2],
  },
  modalLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  modalInput: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  modalInputText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  modalMultilineInput: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    minHeight: 100,
  },
  modalMultilineInputText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlignVertical: "top",
  },
  modalFooter: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
    marginTop: theme.spacing[2],
  },
  fieldError: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
  serviceToggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  serviceToggleText: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  serviceToggleLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  modalHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  placeholderColor: {
    color: theme.colors.foregroundMuted,
  },
  chevronColor: {
    color: theme.colors.foregroundMuted,
  },
  spinnerColor: {
    color: theme.colors.foregroundMuted,
  },
}));
