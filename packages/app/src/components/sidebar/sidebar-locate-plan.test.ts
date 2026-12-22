import { describe, expect, it } from "vitest";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
} from "@/hooks/use-sidebar-workspaces-list";
import type { StatusGroup } from "@/hooks/sidebar-status-view-model";
import {
  planSidebarLocateReveal,
  type SidebarLocateRevealInput,
} from "@/components/sidebar/sidebar-locate-plan";

const WORKSPACE_KEY = "server-1:workspace-1";

function createProject(viewKey = "project-1"): SidebarProjectEntry {
  return {
    viewKey,
    projectName: "Project",
    projectKind: "single",
    iconWorkingDir: "/tmp/project",
    hosts: [],
    workspaces: [
      {
        workspaceKey: WORKSPACE_KEY,
        serverId: "server-1",
        workspaceId: "workspace-1",
        projectViewKey: viewKey,
        projectName: "Project",
        projectKind: "single",
        workspaceKind: "worktree",
        name: "main",
      },
    ],
  } as unknown as SidebarProjectEntry;
}

function createWorkspaceEntry(background = false): SidebarWorkspaceEntry {
  return {
    workspaceKey: WORKSPACE_KEY,
    serverId: "server-1",
    workspaceId: "workspace-1",
    background,
  } as unknown as SidebarWorkspaceEntry;
}

function createInput(overrides: Partial<SidebarLocateRevealInput> = {}): SidebarLocateRevealInput {
  const workspaceEntry = createWorkspaceEntry();
  return {
    serverId: "server-1",
    workspaceId: "workspace-1",
    projects: [createProject()],
    workspaceEntriesByKey: new Map([[WORKSPACE_KEY, workspaceEntry]]),
    filteredWorkspaceEntriesByKey: new Map([[WORKSPACE_KEY, workspaceEntry]]),
    hostFilters: [],
    resolvedProjectFilters: [],
    labelFilter: { labels: [] },
    showBackground: true,
    hiddenProjectKeys: new Set(),
    collapsedProjectKeys: new Set(),
    collapsedWorkspaceGroupKeys: new Set(),
    pinnedWorkspaceKeys: [],
    pinnedCollapsed: false,
    groupMode: "project",
    statusGroups: [],
    ...overrides,
  };
}

describe("planSidebarLocateReveal", () => {
  it("clears host filters when the host-filtered projects no longer contain the workspace", () => {
    const plan = planSidebarLocateReveal(
      createInput({
        projects: [],
        workspaceEntriesByKey: new Map(),
        filteredWorkspaceEntriesByKey: new Map(),
        hostFilters: ["other-server"],
      }),
    );

    expect(plan).toMatchObject({
      workspaceKey: WORKSPACE_KEY,
      projectViewKey: null,
      clearHostFilters: true,
    });
  });

  it("clears every workspace-level filter hiding the target", () => {
    const backgroundEntry = createWorkspaceEntry(true);
    const plan = planSidebarLocateReveal(
      createInput({
        workspaceEntriesByKey: new Map([[WORKSPACE_KEY, backgroundEntry]]),
        filteredWorkspaceEntriesByKey: new Map(),
        resolvedProjectFilters: ["other-project"],
        labelFilter: { labels: ["bug"] },
        showBackground: false,
      }),
    );

    expect(plan).toMatchObject({
      projectViewKey: "project-1",
      clearProjectFilters: true,
      clearLabelFilter: true,
      enableBackground: true,
    });
  });

  it("unhides and expands a hidden collapsed project", () => {
    const plan = planSidebarLocateReveal(
      createInput({
        hiddenProjectKeys: new Set(["project-1"]),
        collapsedProjectKeys: new Set(["project-1"]),
      }),
    );

    expect(plan).toMatchObject({
      unhideProject: true,
      expandProject: true,
      expandPinnedSection: false,
      expandStatusGroupKey: null,
    });
  });

  it("expands the collapsed status group and pinned section in status mode", () => {
    const statusGroups = [
      {
        bucket: "active",
        label: "Active",
        rows: [createWorkspaceEntry()],
      },
    ] as unknown as StatusGroup[];
    const plan = planSidebarLocateReveal(
      createInput({
        groupMode: "status",
        statusGroups,
        collapsedWorkspaceGroupKeys: new Set(["active"]),
        pinnedWorkspaceKeys: [WORKSPACE_KEY],
        pinnedCollapsed: true,
      }),
    );

    expect(plan).toMatchObject({
      expandStatusGroupKey: "active",
      expandPinnedSection: true,
      expandProject: false,
    });
  });

  it("keeps the plan empty when the workspace row is already visible", () => {
    const plan = planSidebarLocateReveal(createInput());

    expect(plan).toEqual({
      workspaceKey: WORKSPACE_KEY,
      projectViewKey: "project-1",
      clearHostFilters: false,
      clearProjectFilters: false,
      clearLabelFilter: false,
      enableBackground: false,
      unhideProject: false,
      expandProject: false,
      expandPinnedSection: false,
      expandStatusGroupKey: null,
    });
  });
});
