// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { HostProjectListItem } from "@/projects/host-project-model";
import type { DevelopmentFlow } from "./flow-model";
import { useDevelopmentDelete } from "./use-development-delete";

const mocks = vi.hoisted(() => ({
  supported: true,
  connected: true,
  error: vi.fn(),
  deleted: vi.fn(),
  query: { setQueryData: vi.fn() },
  client: {
    get isConnected() {
      return mocks.connected;
    },
    getLastServerInfoMessage: () => ({
      features: { projectRemove: true, projectLifecycle: mocks.supported },
    }),
    archiveProject: vi.fn(),
    restoreProject: vi.fn(),
    removeProject: vi.fn(async () => ({})),
    deletePluginAppJob: vi.fn(async () => ({ deleted: true, error: null })),
  },
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => mocks.query }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => mocks.client }),
}));
vi.mock("@/projects/host-projects", () => ({
  getHostProjectId: (project: HostProjectListItem, serverId: string) =>
    project.hosts.find((host) => host.serverId === serverId)?.projectId,
}));
vi.mock("./use-development-flows", () => ({
  developmentFlowsQueryKey: (serverId: string) => ["development", serverId],
  removeDevelopmentFlow: (flows: DevelopmentFlow[] | undefined, id: string) =>
    flows?.filter((flow) => flow.id !== id),
}));

const flow = { id: "flow", projectId: "project" } as DevelopmentFlow;
const project: HostProjectListItem = {
  viewKey: "project",
  projectKey: null,
  projectName: "Project",
  projectKind: "non_git",
  iconWorkingDir: "/project",
  hosts: [
    {
      serverId: "host",
      projectId: "project",
      iconWorkingDir: "/project",
      worktreeSupport: "unsupported",
    },
  ],
  workspaceKeys: [],
};

function renderDeletion() {
  return renderHook(() =>
    useDevelopmentDelete({
      client: mocks.client as unknown as DaemonClient,
      serverId: "host",
      flows: [flow],
      projects: [project],
      onDeleted: mocks.deleted,
      onError: mocks.error,
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connected = true;
  mocks.supported = true;
});
afterEach(cleanup);

it.each(["capability", "connection"])(
  "rechecks %s at confirmation before deleting the plugin or associated project",
  async (changed) => {
    const { result } = renderDeletion();
    act(() => result.current.open(flow));
    if (changed === "capability") mocks.supported = false;
    else mocks.connected = false;
    act(() => result.current.confirm("plugin_and_project"));
    expect(mocks.client.deletePluginAppJob).not.toHaveBeenCalled();
    expect(mocks.client.removeProject).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenLastCalledWith(expect.any(String));
  },
);

it("dispatches permanent deletion for the associated project after the plugin is deleted", async () => {
  const { result } = renderDeletion();
  act(() => result.current.open(flow));
  act(() => result.current.confirm("plugin_and_project"));
  await waitFor(() =>
    expect(mocks.client.removeProject).toHaveBeenCalledExactlyOnceWith("project"),
  );
  expect(mocks.client.deletePluginAppJob).toHaveBeenCalledExactlyOnceWith("flow");
  expect(mocks.deleted).toHaveBeenCalledOnce();
});

it("allows deleting only the plugin on hosts without project lifecycle support", async () => {
  mocks.supported = false;
  const { result } = renderDeletion();
  act(() => result.current.open(flow));
  act(() => result.current.confirm("plugin_only"));
  await waitFor(() => expect(mocks.deleted).toHaveBeenCalledOnce());
  expect(mocks.client.removeProject).not.toHaveBeenCalled();
});
