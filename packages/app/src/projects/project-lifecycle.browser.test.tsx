import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArchivedProjectList } from "@/components/projects/archived-project-list";
import { i18n } from "@/i18n/i18next";
import type { LifecycleProjectSummary } from "./project-summaries";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(async (_input?: unknown) => true),
  restore: vi.fn(async () => ({})),
  delete: vi.fn(async () => ({})),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirm }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({
      isConnected: true,
      getLastServerInfoMessage: () => ({ features: { projectLifecycle: true } }),
      restoreProject: mocks.restore,
      removeProject: mocks.delete,
    }),
    refreshDirectories: async () => {},
  }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: {
    getState: () => ({
      sessions: {},
      bumpHistorySyncGeneration: () => {},
    }),
  },
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  useWorkspaceLayoutStore: { getState: () => ({}) },
}));

const project: LifecycleProjectSummary = {
  viewKey: "empty",
  projectName: "Empty archived",
  hostCount: 1,
  totalWorkspaceCount: 0,
  onlineHostCount: 1,
  hosts: [
    {
      serverId: "local",
      serverName: "Local",
      projectId: "empty",
      projectName: "Empty archived",
      projectCustomName: null,
      isOnline: true,
      repoRoot: "",
      workspaces: [],
      workspaceCount: 0,
      projectArchivedAt: "2026-12-09T00:00:00Z",
    },
  ],
};
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  vi.clearAllMocks();
  mocks.confirm.mockResolvedValue(true);
});
afterEach(cleanup);

it("renders an empty archived project and views history without restoration", () => {
  const view = vi.fn();
  render(
    <ArchivedProjectList
      projects={[project]}
      serverId={null}
      selectedProject={null}
      onViewHistory={view}
    />,
  );
  expect(screen.getByTestId("history-project-row-local:empty").textContent).toContain(
    "Empty archived",
  );
  fireEvent.click(screen.getByTestId("history-project-view-local:empty"));
  expect(view).toHaveBeenCalledExactlyOnceWith("empty", "local");
  expect(mocks.restore).not.toHaveBeenCalled();
});

it("uses reversible confirmation for restore and irreversible confirmation for delete", async () => {
  const view = vi.fn();
  render(
    <ArchivedProjectList
      projects={[project]}
      serverId={null}
      selectedProject={null}
      onViewHistory={view}
    />,
  );
  fireEvent.click(screen.getByTestId("history-project-restore-local:empty"));
  await expect.poll(() => mocks.restore.mock.calls.length).toBe(1);
  expect(mocks.confirm.mock.calls[0]![0]).toMatchObject({ destructive: false });
  await expect
    .poll(
      () =>
        (screen.getByTestId("history-project-delete-local:empty") as HTMLButtonElement).disabled,
    )
    .not.toBe(true);
  fireEvent.click(screen.getByTestId("history-project-delete-local:empty"));
  await expect.poll(() => mocks.delete.mock.calls.length).toBe(1);
  expect(mocks.confirm.mock.calls[1]![0]).toMatchObject({
    destructive: true,
    message: expect.stringContaining("~/.paseo/projects/empty"),
  });
});
