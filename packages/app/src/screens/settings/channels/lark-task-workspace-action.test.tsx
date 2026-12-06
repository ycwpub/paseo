/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { createWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { resolveCompactSheetPolicy } from "@/workspace-tabs/compact-sheet";
import {
  buildWorkspaceTabSnapshot,
  deriveWorkspaceAgentVisibility,
} from "@/workspace-tabs/agent-visibility";
import { LarkTaskWorkspaceAction } from "./lark-task-workspace-action";

const state = vi.hoisted(() => ({
  layout: null as ReturnType<typeof createWorkspaceLayoutStore> | null,
  route: vi.fn(),
  prepare: vi.fn(async (_serverId: string, _agentId: string) => {}),
  fetch: vi.fn(
    async (_input: { agentId: string }) => null as { agent: { workspaceId: string | null } } | null,
  ),
  connected: true,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    prepareAgentRoute: state.prepare,
    getClient: () => (state.connected ? { fetchAgent: state.fetch } : null),
  }),
}));
vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  Object.assign(globalThis, { indexedDB, IDBKeyRange });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => window.localStorage,
  });
});
const workspace: WorkspaceDescriptor = {
  id: "archived-workspace",
  projectId: "project",
  projectDisplayName: "项目",
  projectRootPath: "/repo",
  workspaceDirectory: "/repo",
  name: "历史任务",
  projectKind: "directory",
  workspaceKind: "directory",
  status: "done",
  createdAt: null,
  lastUserMessageAt: null,
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: null,
  scripts: [],
};
const archivedAgent: Agent = {
  serverId: "host",
  id: "archived-agent",
  provider: "codex",
  status: "idle",
  turn: { phase: "idle", cancellationRequestId: null },
  createdAt: new Date("2026-12-06T00:00:00Z"),
  updatedAt: new Date("2026-12-06T00:00:00Z"),
  lastActivityAt: new Date("2026-12-06T00:00:00Z"),
  lastUserMessageAt: null,
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: true,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  },
  currentModeId: null,
  availableModes: [],
  pendingPermissions: [],
  persistence: null,
  runtimeInfo: { provider: "codex", sessionId: null },
  title: "历史任务",
  cwd: "/repo",
  workspaceId: workspace.id,
  model: null,
  thinkingOptionId: null,
  parentAgentId: "parent-agent",
  labels: {},
  requiresAttention: false,
  attentionReason: null,
  attentionTimestamp: null,
  archivedAt: new Date("2026-12-06T00:01:00Z"),
  background: false,
};

// Only supply host lookup and route dispatch adapters. Resolution, placement, pinning
// and reconciliation use their actual implementation and an isolated real layout store.
vi.mock("@/utils/navigate-to-agent", async () => {
  const { resolveNavigateToAgent } = await import("@/utils/navigate-to-agent/resolve");
  const { navigateToWorkspace } =
    await import("@/stores/navigation-active-workspace-store/navigation");
  return {
    navigateToAgent: (input: Parameters<typeof resolveNavigateToAgent>[0]) =>
      resolveNavigateToAgent(input, {
        readAgentNavTarget: ({ serverId, agentId }) => ({
          agentWorkspaceId: useSessionStore.getState().sessions[serverId]?.agentDetails.get(agentId)
            ?.workspaceId,
        }),
        navigateToHostAgent: state.route,
        navigateToWorkspace: (target) =>
          navigateToWorkspace(target, {
            getSessionWorkspaces: () => new Map([[workspace.id, workspace]]),
            isWorkspaceLayoutHydrated: () => true,
            openTab: (request) => state.layout!.getState().openTab(request),
            deferOpenTab: (request) => state.layout!.getState().deferOpenTab(request),
            revealTab: (key, tabId) => {
              if (tabId) state.layout!.getState().focusTab(key, tabId);
            },
            revealWorkspace: (key) => state.layout!.getState().focusWorkspace(key),
            rememberLastWorkspace: () => {},
            navigateToRoute: state.route,
          }),
      }),
  };
});
beforeEach(() => {
  useSessionStore.getState().initializeSession("host", null);
  state.layout = createWorkspaceLayoutStore();
});
afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession("host");
  state.layout = null;
  state.route.mockReset();
  state.prepare.mockReset();
  state.prepare.mockResolvedValue();
  state.fetch.mockReset();
  state.fetch.mockResolvedValue(null);
  state.connected = true;
});

test.each([
  { layoutMode: "split-panes", cold: false },
  { layoutMode: "compact", cold: false },
  { layoutMode: "split-panes", cold: true },
  { layoutMode: "compact", cold: true },
] as const)(
  "retains an archived child after real $layoutMode reconciliation (cold=$cold)",
  async ({ layoutMode, cold }) => {
    state.layout!.getState().setLayoutMode(layoutMode);
    const restore = () =>
      useSessionStore
        .getState()
        .setAgentDetails("host", new Map([[archivedAgent.id, archivedAgent]]));
    if (cold) {
      state.prepare.mockImplementationOnce(async () => restore());
    } else {
      restore();
    }
    render(<LarkTaskWorkspaceAction serverId="host" agentId="archived-agent" />);
    fireEvent.click(screen.getByRole("button", { name: "打开 workspace" }));
    await waitFor(() =>
      expect(state.route).toHaveBeenCalledExactlyOnceWith("/h/host/workspace/archived-workspace"),
    );
    expect(state.prepare).toHaveBeenCalledTimes(cold ? 1 : 0);
    expect(state.fetch).not.toHaveBeenCalled();
    const key = `host:${workspace.id}`;
    // Prove this fixture actually enters the child-agent sheet policy without asTab.
    expect(
      resolveCompactSheetPolicy(key, { kind: "agent", agentId: archivedAgent.id }),
    ).not.toBeNull();
    const visibility = deriveWorkspaceAgentVisibility({
      sessionAgents: new Map(),
      agentDetails: new Map([[archivedAgent.id, archivedAgent]]),
      workspaceId: workspace.id,
    });
    expect(visibility.activeAgentIds.size).toBe(0);
    state.layout!.getState().reconcileTabs(
      key,
      buildWorkspaceTabSnapshot({
        agentVisibility: visibility,
        agentsHydrated: true,
        terminalsHydrated: true,
        knownTerminalIds: [],
        standaloneTerminalIds: [],
        hasActivePendingTerminalCreate: false,
        hasActivePendingDraftCreate: false,
      }),
    );
    const tabs = state
      .layout!.getState()
      .getWorkspaceTabs(key)
      .filter((tab) => tab.target.kind === "agent");
    expect(tabs.map((tab) => tab.target)).toEqual([{ kind: "agent", agentId: archivedAgent.id }]);
    expect(state.layout!.getState().pinnedAgentIdsByWorkspace[key]).toEqual(
      new Set([archivedAgent.id]),
    );
    expect(state.layout!.getState().getTabDestination(key, tabs[0].tabId)?.kind).toBe("pane");
    expect(state.layout!.getState().focusRequest).toEqual({
      workspaceKey: key,
      tabId: tabs[0].tabId,
    });
    expect(state.route).toHaveBeenCalledExactlyOnceWith("/h/host/workspace/archived-workspace");
  },
);

test("reads the uncached Agent through the existing RPC and keeps the tab intent", async () => {
  state.fetch.mockResolvedValueOnce({ agent: { workspaceId: workspace.id } });
  render(<LarkTaskWorkspaceAction serverId="host" agentId="archived-agent" />);
  fireEvent.click(screen.getByRole("button", { name: "打开 workspace" }));
  await waitFor(() =>
    expect(state.route).toHaveBeenCalledExactlyOnceWith("/h/host/workspace/archived-workspace"),
  );
  expect(state.prepare).toHaveBeenCalledExactlyOnceWith("host", "archived-agent");
  expect(state.fetch).toHaveBeenCalledExactlyOnceWith({ agentId: "archived-agent" });
  expect(state.layout!.getState().pinnedAgentIdsByWorkspace[`host:${workspace.id}`]).toEqual(
    new Set([archivedAgent.id]),
  );
});

test.each([{ result: null }, { result: { agent: { workspaceId: null } } }])(
  "shows a missing Agent/workspace instead of routing to an unresolved Agent ($result)",
  async ({ result }) => {
    state.fetch.mockResolvedValueOnce(result);
    render(<LarkTaskWorkspaceAction serverId="host" agentId="archived-agent" />);
    fireEvent.click(screen.getByRole("button", { name: "打开 workspace" }));
    await screen.findByText("打开 workspace 失败：未找到此任务的 Agent 或 workspace");
    expect(state.route).not.toHaveBeenCalled();
  },
);

test("displays disconnected host errors without trying an RPC", async () => {
  state.connected = false;
  render(<LarkTaskWorkspaceAction serverId="host" agentId="archived-agent" />);
  fireEvent.click(screen.getByRole("button", { name: "打开 workspace" }));
  await screen.findByText("打开 workspace 失败：目标主机未连接，请连接后重试");
  expect(state.fetch).not.toHaveBeenCalled();
  expect(state.route).not.toHaveBeenCalled();
});

test("disables duplicate clicks during lookup, shows a failure and retries", async () => {
  let rejectLookup!: (error: Error) => void;
  state.fetch.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectLookup = reject;
      }),
  );
  render(<LarkTaskWorkspaceAction serverId="host" agentId="archived-agent" />);
  const button = screen.getByRole("button", { name: "打开 workspace" });
  fireEvent.click(button);
  await waitFor(() => expect(state.fetch).toHaveBeenCalledTimes(1));
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button);
  expect(state.prepare).toHaveBeenCalledTimes(1);
  await act(async () => rejectLookup(new Error("查询超时")));
  expect(screen.getByText("打开 workspace 失败：查询超时")).toBeTruthy();
  state.fetch.mockResolvedValueOnce({ agent: { workspaceId: workspace.id } });
  fireEvent.click(button);
  await waitFor(() => expect(state.route).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("打开 workspace 失败：查询超时")).toBeNull();
});

test.each(["unmount", "change-task"] as const)(
  "does not navigate after a pending lookup and %s",
  async (action) => {
    let finish!: () => void;
    state.prepare.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<LarkTaskWorkspaceAction serverId="host" agentId="archived-agent" />);
    fireEvent.click(screen.getByRole("button", { name: "打开 workspace" }));
    if (action === "unmount") view.unmount();
    else view.rerender(<LarkTaskWorkspaceAction serverId="host" agentId={null} />);
    await act(async () => finish());
    expect(state.fetch).not.toHaveBeenCalled();
    expect(state.route).not.toHaveBeenCalled();
  },
);
