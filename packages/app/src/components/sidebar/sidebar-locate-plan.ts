import type { StatusGroup } from "@/hooks/sidebar-status-view-model";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";

export interface SidebarLocateRevealInput {
  serverId: string;
  workspaceId: string;
  /** Host-filtered projects, before the project, label, and background filters narrow them. */
  projects: readonly SidebarProjectEntry[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  filteredWorkspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  hostFilters: readonly string[];
  resolvedProjectFilters: readonly string[];
  labelFilter: { labels: readonly string[] };
  showBackground: boolean;
  hiddenProjectKeys: ReadonlySet<string>;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  pinnedWorkspaceKeys: readonly string[];
  pinnedCollapsed: boolean;
  groupMode: SidebarGroupMode;
  statusGroups: readonly StatusGroup[];
}

export interface SidebarLocateRevealPlan {
  workspaceKey: string;
  projectViewKey: string | null;
  clearHostFilters: boolean;
  clearProjectFilters: boolean;
  clearLabelFilter: boolean;
  enableBackground: boolean;
  unhideProject: boolean;
  expandProject: boolean;
  expandPinnedSection: boolean;
  expandStatusGroupKey: string | null;
}

/**
 * Works out which sidebar state hides the target workspace row. The caller applies the
 * flags as store writes and runs the planner again after the model re-renders, so every
 * step only clears one layer that currently hides the row.
 */
export function planSidebarLocateReveal(input: SidebarLocateRevealInput): SidebarLocateRevealPlan {
  const workspaceKey = `${input.serverId}:${input.workspaceId}`;
  const plan: SidebarLocateRevealPlan = {
    workspaceKey,
    projectViewKey: null,
    clearHostFilters: false,
    clearProjectFilters: false,
    clearLabelFilter: false,
    enableBackground: false,
    unhideProject: false,
    expandProject: false,
    expandPinnedSection: false,
    expandStatusGroupKey: null,
  };

  const project = input.projects.find((entry) =>
    entry.workspaces.some(
      (workspace) =>
        workspace.serverId === input.serverId && workspace.workspaceId === input.workspaceId,
    ),
  );
  if (!project) {
    plan.clearHostFilters = input.hostFilters.length > 0;
    return plan;
  }
  plan.projectViewKey = project.viewKey;

  if (!input.filteredWorkspaceEntriesByKey.has(workspaceKey)) {
    if (
      input.resolvedProjectFilters.length > 0 &&
      !input.resolvedProjectFilters.includes(project.viewKey)
    ) {
      plan.clearProjectFilters = true;
    }
    if (input.labelFilter.labels.length > 0) {
      plan.clearLabelFilter = true;
    }
    const workspaceEntry = input.workspaceEntriesByKey.get(workspaceKey);
    if (workspaceEntry?.background && !input.showBackground) {
      plan.enableBackground = true;
    }
  }

  if (input.hiddenProjectKeys.has(project.viewKey)) {
    plan.unhideProject = true;
  }

  if (input.groupMode === "project") {
    if (input.collapsedProjectKeys.has(project.viewKey)) {
      plan.expandProject = true;
    }
  } else {
    const group = input.statusGroups.find((candidate) =>
      candidate.rows.some((row) => row.workspaceKey === workspaceKey),
    );
    if (group && input.collapsedWorkspaceGroupKeys.has(group.bucket)) {
      plan.expandStatusGroupKey = group.bucket;
    }
  }

  if (input.pinnedWorkspaceKeys.includes(workspaceKey) && input.pinnedCollapsed) {
    plan.expandPinnedSection = true;
  }

  return plan;
}
