// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionsScreen } from "./sessions-screen";
import { i18n } from "@/i18n/i18next";
import type { LifecycleProjectSummary as ProjectSummary } from "@/projects/project-summaries";

const mocks = vi.hoisted(() => ({
  useProjects: vi.fn(),
  history: vi.fn(),
  aggregatedAgents: vi.fn(),
  restore: vi.fn(),
  delete: vi.fn(),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("expo-router", () => ({ router: { navigate: vi.fn() } }));
vi.mock("@/projects/use-project-summaries", () => ({ useLifecycleProjects: mocks.useProjects }));
vi.mock("@/hooks/use-agent-history", () => ({ useAgentHistory: mocks.history }));
vi.mock("@/hooks/use-aggregated-agents", () => ({
  useAggregatedAgents: mocks.aggregatedAgents,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [
    { serverId: "a", label: "A" },
    { serverId: "b", label: "B" },
  ],
  getHostRuntimeStore: () => ({}),
}));
vi.mock("@/projects/use-project-lifecycle", () => ({
  useProjectLifecycle: () => ({
    pending: null,
    restore: mocks.restore,
    delete: mocks.delete,
  }),
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/components/projects/history-project-filter", () => ({
  HistoryProjectFilter: () => null,
}));
vi.mock("@/components/hosts/host-picker", () => ({ ALL_HOSTS_OPTION_ID: "__all_hosts__" }));
vi.mock("@/components/hosts/host-filter", () => ({ HostFilter: () => null }));
vi.mock("@/components/agent-list", () => ({
  AgentList: ({ agents }: { agents: unknown[] }) => (
    <div data-testid="agent-list">{agents.length}</div>
  ),
}));

function project(): ProjectSummary {
  return {
    viewKey: "shared",
    projectName: "Empty archived",
    totalWorkspaceCount: 0,
    hostCount: 2,
    onlineHostCount: 2,
    hosts: ["a", "b"].map((serverId) => ({
      serverId,
      serverName: serverId,
      projectId: "one",
      projectName: "Empty archived",
      projectCustomName: null,
      isOnline: true,
      repoRoot: "",
      workspaceCount: 0,
      workspaces: [],
      projectArchivedAt: serverId === "a" ? "2026-12-09T00:00:00Z" : null,
    })),
  };
}
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  mocks.useProjects.mockReturnValue({ projects: [project()], isLoading: false, hostErrors: [] });
  mocks.history.mockReturnValue({
    agents: [],
    hasMore: false,
    isInitialLoad: false,
    isLoadingMore: false,
    isError: false,
    isSearchSupported: false,
    isSearchTruncated: false,
    searchMatchesByAgentKey: {},
    hostErrors: [],
    loadMore: vi.fn(),
    refreshAll: vi.fn(async () => {}),
  });
  mocks.aggregatedAgents.mockReturnValue({
    agents: [],
    isLoading: false,
    isInitialLoad: false,
    isRevalidating: false,
    refreshAll: vi.fn(),
  });
});
afterEach(cleanup);

it("shows empty archived placements, keeps active equivalents out of archive list and offers restore/delete", () => {
  render(<SessionsScreen />);
  expect(mocks.useProjects).toHaveBeenCalledWith(
    expect.objectContaining({ includeArchived: true }),
  );
  expect(screen.getByTestId("history-project-row-a:one")).toBeTruthy();
  expect(screen.queryByTestId("history-project-row-b:one")).toBeNull();
  fireEvent.click(screen.getByTestId("history-project-restore-a:one"));
  expect(mocks.restore).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId("history-project-delete-a:one"));
  expect(mocks.delete).toHaveBeenCalledTimes(1);
});

it("view history selects only that archived host/project without restoring it", () => {
  render(<SessionsScreen />);
  fireEvent.click(screen.getByTestId("history-project-view-a:one"));
  expect(mocks.history).toHaveBeenLastCalledWith(
    expect.objectContaining({
      serverId: "a",
      projectKeysByServerId: { a: ["one"] },
    }),
  );
  expect(mocks.restore).not.toHaveBeenCalled();
});

it("shows locally cached sessions when the selected host is offline", () => {
  mocks.history.mockReturnValue({
    agents: [],
    hasMore: false,
    isInitialLoad: false,
    isLoadingMore: false,
    isError: false,
    isSearchSupported: false,
    isSearchTruncated: false,
    searchMatchesByAgentKey: {},
    hostErrors: [{ serverId: "a", serverName: "A" }],
    loadMore: vi.fn(),
    refreshAll: vi.fn(async () => {}),
  });
  mocks.aggregatedAgents.mockReturnValue({
    agents: [
      {
        id: "agent-1",
        serverId: "a",
        serverLabel: "A",
        title: "Cached session",
      },
    ],
    isLoading: false,
    isInitialLoad: false,
    isRevalidating: false,
    refreshAll: vi.fn(),
  });

  render(<SessionsScreen />);

  expect(screen.getByTestId("sessions-cached-notice").textContent).toBe(
    "主机离线，当前显示本机缓存会话。",
  );
  expect(screen.getByTestId("agent-list").textContent).toBe("1");
});
