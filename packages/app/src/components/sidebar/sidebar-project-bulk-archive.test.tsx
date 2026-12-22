// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarProjectEntry } from "@/hooks/use-sidebar-workspaces-list";
import { i18n } from "@/i18n/i18next";
import {
  useSidebarProjectBulkArchive,
  useSidebarProjectBulkArchiveStore,
} from "./sidebar-project-bulk-archive";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(
    async (_options: {
      title: string;
      message: string;
      confirmLabel: string;
      cancelLabel?: string;
      destructive?: boolean;
    }) => true,
  ),
  error: vi.fn(),
  refresh: vi.fn(async () => {}),
  bump: vi.fn(),
  retain: vi.fn(),
  purge: vi.fn(),
  client: {
    isConnected: true,
    getLastServerInfoMessage: () => ({ features: { projectLifecycle: true } }),
    archiveProject: vi.fn(async (_projectId: string) => ({})),
    restoreProject: vi.fn(async (_projectId: string) => ({})),
    removeProject: vi.fn(async (_projectId: string) => ({})),
  },
}));

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirm }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: mocks.error }) }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => mocks.client,
    refreshDirectories: mocks.refresh,
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: {
        a: {
          workspaces: new Map([
            ["ws-1", { id: "ws-1", projectId: "one" }],
            ["ws-2", { id: "ws-2", projectId: "two" }],
          ]),
        },
      },
      bumpHistorySyncGeneration: mocks.bump,
    }),
  },
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: {
    getState: () => ({
      retainArchivedWorkspaceTabs: mocks.retain,
      purgeWorkspace: mocks.purge,
    }),
  },
}));

function project(
  overrides: Partial<SidebarProjectEntry> & { projectId: string },
): SidebarProjectEntry {
  const { projectId, ...rest } = overrides;
  return {
    viewKey: `a:${projectId}`,
    projectName: projectId,
    projectKind: "git",
    iconWorkingDir: `/tmp/${projectId}`,
    hosts: [
      {
        serverId: "a",
        projectId,
        iconWorkingDir: `/tmp/${projectId}`,
        worktreeSupport: "supported",
      },
    ],
    workspaces: [],
    parentViewKey: null,
    ...rest,
  };
}

const parentProject = project({ projectId: "one", projectName: "Parent" });
const childProject = project({
  projectId: "two",
  projectName: "Child",
  parentViewKey: parentProject.viewKey,
});
const projects = [parentProject, childProject];

function lastConfirmOptions() {
  return (
    mocks.confirm.mock.calls[0] as unknown as [
      { title: string; message: string; confirmLabel: string; destructive?: boolean },
    ]
  )[0];
}

beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  mocks.client.isConnected = true;
  mocks.client.archiveProject.mockResolvedValue({});
  mocks.client.restoreProject.mockResolvedValue({});
  mocks.client.removeProject.mockResolvedValue({});
  mocks.confirm.mockResolvedValue(true);
  useSidebarProjectBulkArchiveStore.setState({
    active: false,
    archiving: false,
    removing: false,
    selectedKeys: new Set<string>(),
  });
});
afterEach(cleanup);

describe("project bulk selection store", () => {
  it("selects all, clears selection, and keeps only failed projects", () => {
    const store = useSidebarProjectBulkArchiveStore.getState();
    store.start();
    store.selectAll(["a:one", "a:two"]);
    expect([...useSidebarProjectBulkArchiveStore.getState().selectedKeys]).toEqual([
      "a:one",
      "a:two",
    ]);
    useSidebarProjectBulkArchiveStore.getState().toggle("a:two");
    expect([...useSidebarProjectBulkArchiveStore.getState().selectedKeys]).toEqual(["a:one"]);
    useSidebarProjectBulkArchiveStore.getState().keepSelected(["a:two"]);
    expect(useSidebarProjectBulkArchiveStore.getState().active).toBe(true);
    expect([...useSidebarProjectBulkArchiveStore.getState().selectedKeys]).toEqual(["a:two"]);
    useSidebarProjectBulkArchiveStore.getState().cancel();
    expect(useSidebarProjectBulkArchiveStore.getState().active).toBe(false);
    expect(useSidebarProjectBulkArchiveStore.getState().selectedKeys.size).toBe(0);
  });

  it("toggles all projects on and off", () => {
    useSidebarProjectBulkArchiveStore.getState().start();
    const { result, rerender } = renderHook(() => useSidebarProjectBulkArchive(projects));
    expect(result.current.allSelected).toBe(false);
    act(() => result.current.toggleAll());
    expect(result.current.allSelected).toBe(true);
    expect(result.current.selectedCount).toBe(2);
    act(() => result.current.toggleAll());
    expect(result.current.selectedCount).toBe(0);
    rerender();
  });
});

describe("project bulk selection wiring", () => {
  it("keeps project selection controls and row checkbox wiring", () => {
    const header = readFileSync(
      "src/components/sidebar/sidebar-workspaces-section-header.tsx",
      "utf8",
    );
    expect(header).toContain('testID="sidebar-select-projects"');
    expect(header).toContain('testID="sidebar-toggle-all-projects"');
    expect(header).toContain('testID="sidebar-bulk-archive-projects"');
    expect(header).toContain('testID="sidebar-bulk-remove-projects"');
    expect(header).toContain('testID="sidebar-cancel-project-selection"');

    const list = readFileSync("src/components/sidebar-workspace-list.tsx", "utf8");
    expect(list).toContain("useSidebarProjectBulkSelection(project.viewKey)");
    expect(list).toContain("SidebarProjectBulkSelectionIndicator");
    expect(list).toContain('accessibilityRole="checkbox"');
  });
});

describe("project bulk lifecycle actions", () => {
  it("archives children before parents and retains archived workspace tabs", async () => {
    useSidebarProjectBulkArchiveStore.getState().start();
    useSidebarProjectBulkArchiveStore.getState().selectAll(["a:one", "a:two"]);
    const { result } = renderHook(() => useSidebarProjectBulkArchive(projects));

    await act(async () => {
      await result.current.archiveSelected();
    });

    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: false }));
    expect(lastConfirmOptions().message).toContain("Parent");
    expect(lastConfirmOptions().message).toContain("Child");
    expect(mocks.client.archiveProject.mock.calls.map(([id]) => id)).toEqual(["two", "one"]);
    expect(mocks.retain).toHaveBeenCalledWith("a:ws-1");
    expect(mocks.retain).toHaveBeenCalledWith("a:ws-2");
    expect(mocks.purge).not.toHaveBeenCalled();
    expect(mocks.bump).toHaveBeenCalledWith("a");
    expect(mocks.refresh).toHaveBeenCalledWith("a");
    expect(useSidebarProjectBulkArchiveStore.getState().active).toBe(false);
  });

  it("deletes children before parents and purges deleted workspace tabs", async () => {
    useSidebarProjectBulkArchiveStore.getState().start();
    useSidebarProjectBulkArchiveStore.getState().selectAll(["a:one", "a:two"]);
    const { result } = renderHook(() => useSidebarProjectBulkArchive(projects));

    await act(async () => {
      await result.current.removeSelected();
    });

    const confirmation = lastConfirmOptions();
    expect(confirmation.destructive).toBe(true);
    expect(confirmation.message).toContain("~/.paseo/projects/one");
    expect(confirmation.message).toContain("~/.paseo/projects/two");
    expect(mocks.client.removeProject.mock.calls.map(([id]) => id)).toEqual(["two", "one"]);
    expect(mocks.purge).toHaveBeenCalledWith("a:ws-1");
    expect(mocks.purge).toHaveBeenCalledWith("a:ws-2");
    expect(mocks.retain).not.toHaveBeenCalled();
    expect(useSidebarProjectBulkArchiveStore.getState().active).toBe(false);
  });

  it("blocks when a selected project host is disconnected", async () => {
    mocks.client.isConnected = false;
    useSidebarProjectBulkArchiveStore.getState().start();
    useSidebarProjectBulkArchiveStore.getState().selectAll(["a:one"]);
    const { result } = renderHook(() => useSidebarProjectBulkArchive(projects));

    await act(async () => {
      await result.current.archiveSelected();
    });

    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.client.archiveProject).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledTimes(1);
  });

  it("keeps failed projects selected and reports the failure", async () => {
    mocks.client.removeProject.mockRejectedValue(new Error("boom"));
    useSidebarProjectBulkArchiveStore.getState().start();
    useSidebarProjectBulkArchiveStore.getState().selectAll(["a:one", "a:two"]);
    const { result } = renderHook(() => useSidebarProjectBulkArchive(projects));

    await act(async () => {
      await result.current.removeSelected();
    });

    expect(useSidebarProjectBulkArchiveStore.getState().active).toBe(true);
    expect([...useSidebarProjectBulkArchiveStore.getState().selectedKeys].sort()).toEqual([
      "a:one",
      "a:two",
    ]);
    expect(mocks.error).toHaveBeenCalledTimes(1);
  });
});
