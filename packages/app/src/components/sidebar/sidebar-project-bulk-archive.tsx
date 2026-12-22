import { useCallback, useMemo } from "react";
import { create } from "zustand";
import { useTranslation } from "react-i18next";
import type { SidebarProjectEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useToast } from "@/contexts/toast-context";
import { confirmDialog } from "@/utils/confirm-dialog";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  getProjectLifecycleReadiness,
  runProjectLifecycle,
  type ProjectLifecycleClient,
  type ProjectLifecycleReadiness,
} from "@/projects/project-lifecycle";
import { flattenProjectHierarchy } from "@/projects/project-hierarchy";
import {
  applyProjectLifecycleCompletion,
  buildProjectLifecycleWorkspacesMap,
} from "@/projects/use-project-lifecycle";
import { SidebarBulkSelectionIndicator } from "@/components/sidebar/sidebar-workspace-bulk-archive";

interface SidebarProjectBulkArchiveState {
  active: boolean;
  archiving: boolean;
  removing: boolean;
  selectedKeys: ReadonlySet<string>;
  start: () => void;
  cancel: () => void;
  toggle: (projectViewKey: string) => void;
  selectAll: (projectViewKeys: readonly string[]) => void;
  clearSelection: () => void;
  setArchiving: (archiving: boolean) => void;
  setRemoving: (removing: boolean) => void;
  keepSelected: (projectViewKeys: readonly string[]) => void;
}

export const useSidebarProjectBulkArchiveStore = create<SidebarProjectBulkArchiveState>((set) => ({
  active: false,
  archiving: false,
  removing: false,
  selectedKeys: new Set<string>(),
  start: () => set({ active: true, selectedKeys: new Set<string>() }),
  cancel: () =>
    set({
      active: false,
      archiving: false,
      removing: false,
      selectedKeys: new Set<string>(),
    }),
  toggle: (projectViewKey) =>
    set((state) => {
      if (!state.active || state.archiving || state.removing) {
        return state;
      }
      const selectedKeys = new Set(state.selectedKeys);
      if (selectedKeys.has(projectViewKey)) {
        selectedKeys.delete(projectViewKey);
      } else {
        selectedKeys.add(projectViewKey);
      }
      return { selectedKeys };
    }),
  selectAll: (projectViewKeys) =>
    set((state) => {
      if (!state.active || state.archiving || state.removing) {
        return state;
      }
      return { selectedKeys: new Set(projectViewKeys) };
    }),
  clearSelection: () =>
    set((state) => {
      if (state.archiving || state.removing) {
        return state;
      }
      return { selectedKeys: new Set<string>() };
    }),
  setArchiving: (archiving) => set({ archiving }),
  setRemoving: (removing) => set({ removing }),
  keepSelected: (projectViewKeys) =>
    set({
      active: projectViewKeys.length > 0,
      selectedKeys: new Set(projectViewKeys),
    }),
}));

export function useSidebarProjectBulkSelection(projectViewKey: string) {
  const active = useSidebarProjectBulkArchiveStore((state) => state.active);
  const archiving = useSidebarProjectBulkArchiveStore((state) => state.archiving);
  const removing = useSidebarProjectBulkArchiveStore((state) => state.removing);
  const selected = useSidebarProjectBulkArchiveStore((state) =>
    state.selectedKeys.has(projectViewKey),
  );
  const toggleSelection = useSidebarProjectBulkArchiveStore((state) => state.toggle);
  const toggle = useCallback(
    () => toggleSelection(projectViewKey),
    [toggleSelection, projectViewKey],
  );

  return { active, busy: archiving || removing, selected, toggle };
}

export function SidebarProjectBulkSelectionIndicator({ selected }: { selected: boolean }) {
  return (
    <SidebarBulkSelectionIndicator
      selected={selected}
      testID={selected ? "sidebar-project-selected" : "sidebar-project-unselected"}
    />
  );
}

type BlockedLifecycleReadiness = Exclude<ProjectLifecycleReadiness, { kind: "ready" }>;

function findBlockedLifecycleReadiness(input: {
  projects: readonly SidebarProjectEntry[];
  getClient: (serverId: string) => ProjectLifecycleClient | null;
}): BlockedLifecycleReadiness | null {
  const serverIdsByKind = new Map<BlockedLifecycleReadiness["kind"], Set<string>>();
  for (const project of input.projects) {
    const readiness = getProjectLifecycleReadiness({
      project,
      getClient: input.getClient,
    });
    if (readiness.kind === "ready") {
      continue;
    }
    const serverIds = serverIdsByKind.get(readiness.kind) ?? new Set<string>();
    for (const serverId of readiness.serverIds) {
      serverIds.add(serverId);
    }
    serverIdsByKind.set(readiness.kind, serverIds);
  }
  for (const kind of ["host_disconnected", "needs_host_update", "unavailable"] as const) {
    const serverIds = serverIdsByKind.get(kind);
    if (serverIds) {
      return { kind, serverIds: Array.from(serverIds) };
    }
  }
  return null;
}

function orderProjectsForLifecycle(
  projects: readonly SidebarProjectEntry[],
  selectedProjects: readonly SidebarProjectEntry[],
): SidebarProjectEntry[] {
  const depthByViewKey = new Map(
    flattenProjectHierarchy(projects).map((project) => [project.viewKey, project.hierarchyDepth]),
  );
  return [...selectedProjects].sort(
    (left, right) =>
      (depthByViewKey.get(right.viewKey) ?? 0) - (depthByViewKey.get(left.viewKey) ?? 0),
  );
}

function buildProjectListText(
  projects: readonly SidebarProjectEntry[],
  includeManagedPaths: boolean,
): string {
  return projects
    .map((project) => {
      if (!includeManagedPaths) {
        return `• ${project.projectName}`;
      }
      const paths = project.hosts
        .map((host) => `  ${host.serverId}: ~/.paseo/projects/${host.projectId}`)
        .join("\n");
      return `• ${project.projectName}\n${paths}`;
    })
    .join("\n");
}

export function useSidebarProjectBulkArchive(projects: readonly SidebarProjectEntry[]) {
  const { t } = useTranslation();
  const toast = useToast();
  const active = useSidebarProjectBulkArchiveStore((state) => state.active);
  const archiving = useSidebarProjectBulkArchiveStore((state) => state.archiving);
  const removing = useSidebarProjectBulkArchiveStore((state) => state.removing);
  const selectedKeys = useSidebarProjectBulkArchiveStore((state) => state.selectedKeys);
  const start = useSidebarProjectBulkArchiveStore((state) => state.start);
  const cancel = useSidebarProjectBulkArchiveStore((state) => state.cancel);
  const selectAll = useSidebarProjectBulkArchiveStore((state) => state.selectAll);
  const clearSelection = useSidebarProjectBulkArchiveStore((state) => state.clearSelection);
  const setArchiving = useSidebarProjectBulkArchiveStore((state) => state.setArchiving);
  const setRemoving = useSidebarProjectBulkArchiveStore((state) => state.setRemoving);
  const keepSelected = useSidebarProjectBulkArchiveStore((state) => state.keepSelected);

  const selectedProjects = useMemo(
    () => projects.filter((project) => selectedKeys.has(project.viewKey)),
    [projects, selectedKeys],
  );
  const busy = archiving || removing;
  const allSelected = projects.length > 0 && selectedProjects.length === projects.length;

  const toggleAll = useCallback(() => {
    if (busy || projects.length === 0) {
      return;
    }
    if (allSelected) {
      clearSelection();
      return;
    }
    selectAll(projects.map((project) => project.viewKey));
  }, [allSelected, busy, clearSelection, projects, selectAll]);

  const runSelected = useCallback(
    async (action: "archive" | "delete") => {
      if (busy || selectedProjects.length === 0) {
        return;
      }
      const runtime = getHostRuntimeStore();
      const getClient = (serverId: string) => runtime.getClient(serverId);
      const blocked = findBlockedLifecycleReadiness({ projects: selectedProjects, getClient });
      if (blocked) {
        toast.error(
          t(`projectLifecycle.errors.${blocked.kind}`, { hosts: blocked.serverIds.join(", ") }),
        );
        return;
      }

      const orderedProjects = orderProjectsForLifecycle(projects, selectedProjects);
      const confirmed = await confirmDialog({
        title: t(
          `sidebar.project.bulkArchive.${action === "archive" ? "archiveTitle" : "removeTitle"}`,
          {
            count: orderedProjects.length,
          },
        ),
        message: t(
          `sidebar.project.bulkArchive.${action === "archive" ? "archiveMessage" : "removeMessage"}`,
          {
            count: orderedProjects.length,
            projects: buildProjectListText(orderedProjects, action === "delete"),
          },
        ),
        confirmLabel: t(
          `sidebar.project.bulkArchive.${action === "archive" ? "archiveConfirm" : "removeConfirm"}`,
        ),
        cancelLabel: t("common.actions.cancel"),
        destructive: action === "delete",
      });
      if (!confirmed) {
        return;
      }

      if (action === "archive") {
        setArchiving(true);
      } else {
        setRemoving(true);
      }
      try {
        const failedViewKeys: string[] = [];
        for (const project of orderedProjects) {
          const workspacesByTarget = buildProjectLifecycleWorkspacesMap(project);
          const outcome = await runProjectLifecycle({
            project,
            getClient,
            action,
            onCompleted: (target) =>
              applyProjectLifecycleCompletion({
                action,
                target,
                workspacesByTarget,
                runtime,
              }),
          });
          if (outcome.kind !== "completed") {
            failedViewKeys.push(project.viewKey);
          }
        }
        if (failedViewKeys.length > 0) {
          keepSelected(failedViewKeys);
          toast.error(
            t(
              `sidebar.project.bulkArchive.${action === "archive" ? "archiveFailed" : "removeFailed"}`,
              { count: failedViewKeys.length },
            ),
          );
        } else {
          cancel();
        }
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("projectLifecycle.errors.unavailable"),
        );
      } finally {
        if (action === "archive") {
          setArchiving(false);
        } else {
          setRemoving(false);
        }
      }
    },
    [busy, cancel, keepSelected, projects, selectedProjects, setArchiving, setRemoving, t, toast],
  );

  const archiveSelected = useCallback(() => runSelected("archive"), [runSelected]);
  const removeSelected = useCallback(() => runSelected("delete"), [runSelected]);

  return {
    active,
    archiving,
    removing,
    busy,
    selectedCount: selectedProjects.length,
    allSelected,
    toggleAll,
    start,
    cancel,
    archiveSelected,
    removeSelected,
  };
}
