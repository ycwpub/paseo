import { describe, expect, it } from "vitest";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store/navigation";
import {
  collectAllTabs,
  createWorkspaceLayoutStore,
  findPaneById,
} from "@/stores/workspace-layout-store";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { resolveNavigateToAgent } from "@/utils/navigate-to-agent/resolve";
import {
  openAgentHistoryEntry,
  projectAgentHistoryEntry,
  type AgentHistorySnapshot,
} from "./agent-history-selection";

const archivedAt = new Date("2026-12-06T03:36:38.069Z");
const workspaceKey = "host:workspace";

function historyRow(): AggregatedAgent {
  return {
    id: "archived",
    serverId: "host",
    serverLabel: "Host",
    provider: "codex",
    status: "idle",
    createdAt: new Date("2026-12-06T03:32:02.461Z"),
    lastActivityAt: new Date("2026-12-06T03:32:02.461Z"),
    title: "Renamed agent",
    workspaceId: "workspace",
    cwd: "/repo",
    archivedAt: null,
    turn: { phase: "idle", cancellationRequestId: null },
    labels: {},
  };
}

function createHistoryNavigation(input: {
  snapshot?: AgentHistorySnapshot;
  layoutHydrated?: boolean;
  fetchMode?: "success" | "error" | "missing";
}) {
  const savedLayouts = new Map<string, string>();
  const store = createWorkspaceLayoutStore(undefined, {
    getItem: async (key) => savedLayouts.get(key) ?? null,
    setItem: async (key, value) => {
      savedLayouts.set(key, value);
    },
    removeItem: async (key) => {
      savedLayouts.delete(key);
    },
  });
  let layoutHydrated = input.layoutHydrated ?? true;
  let snapshot = input.snapshot;
  const routes: string[] = [];
  const fetches: string[] = [];
  const revealed: Array<[string, string | null]> = [];
  const actions = store.getState();
  const fileId = actions.openTab({
    workspaceKey,
    target: { kind: "file", path: "/repo/CORE_ACCEPTANCE.md" },
    intent: "reveal",
  })!;
  actions.setTabState(workspaceKey, fileId, { draft: "unsaved file" });
  const terminalId = actions.openTab({
    workspaceKey,
    target: { kind: "terminal", terminalId: "terminal" },
    intent: "background",
  })!;
  actions.setTabState(workspaceKey, terminalId, { scrollOffset: 42 });
  const supportingTabs = collectAllTabs(store.getState().layoutByWorkspace[workspaceKey].root);
  const deps = {
    readAgentSnapshot: () => snapshot,
    fetchAgentDetail: async (serverId: string, agentId: string) => {
      fetches.push(`${serverId}:${agentId}`);
      if (input.fetchMode === "error") throw new Error("Host disconnected");
      if (input.fetchMode === "missing") return null;
      snapshot = { workspaceId: "workspace", archivedAt };
      return snapshot;
    },
    navigateToAgent: (target: Parameters<typeof resolveNavigateToAgent>[0]) =>
      resolveNavigateToAgent(target, {
        readAgentNavTarget: () => ({ agentWorkspaceId: snapshot?.workspaceId }),
        navigateToHostAgent: (route) => routes.push(route),
        navigateToWorkspace: (request) =>
          navigateToWorkspace(request, {
            getSessionWorkspaces: () =>
              new Map([["workspace", { id: "workspace" } as WorkspaceDescriptor]]),
            isWorkspaceLayoutHydrated: () => layoutHydrated,
            openTab: (open) => actions.openTab(open),
            deferOpenTab: (open) => actions.deferOpenTab(open),
            revealTab: (key, id) => {
              revealed.push([key, id]);
            },
            revealWorkspace: () => {
              throw new Error("An explicit history selection must name its Agent tab");
            },
            rememberLastWorkspace: () => {},
            navigateToRoute: (route) => routes.push(route),
          }),
      }),
  };
  const reconcile = () =>
    actions.reconcileTabs(workspaceKey, {
      agentsHydrated: true,
      terminalsHydrated: true,
      activeAgentIds: [],
      autoOpenAgentIds: [],
      knownAgentIds: ["archived"],
      knownTerminalIds: ["terminal"],
      standaloneTerminalIds: ["terminal"],
    });
  const expectSelected = () => {
    reconcile();
    const state = store.getState();
    const layout = state.layoutByWorkspace[workspaceKey];
    expect(findPaneById(layout.root, layout.focusedPaneId)?.focusedTabId).toBe("agent_archived");
    expect(state.pinnedAgentIdsByWorkspace[workspaceKey]).toEqual(new Set(["archived"]));
    const tabs = collectAllTabs(layout.root);
    expect(tabs.find((tab) => tab.tabId === "agent_archived")?.target).toEqual({
      kind: "agent",
      agentId: "archived",
    });
    expect(tabs.filter((tab) => tab.target.kind !== "agent")).toEqual(supportingTabs);
  };
  return {
    store,
    deps,
    routes,
    fetches,
    revealed,
    expectSelected,
    snapshot: () => snapshot,
    hydrateLayout: () => {
      layoutHydrated = true;
    },
  };
}

describe("archived history selection", () => {
  it("keeps an archived child visible in compact layouts instead of a discarded sheet", async () => {
    const previous = useSessionStore.getState().sessions;
    try {
      useSessionStore.getState().initializeSession("host", null);
      const makeAgent = (id: string, parentAgentId: string | null): Agent => ({
        ...historyRow(),
        id,
        parentAgentId,
        updatedAt: archivedAt,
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
        lastError: null,
        model: null,
        requiresAttention: false,
        attentionReason: null,
        attentionTimestamp: null,
        projectPlacement: null,
        archivedAt,
      });
      useSessionStore.getState().setAgents(
        "host",
        new Map([
          ["parent", makeAgent("parent", null)],
          ["archived", makeAgent("archived", "parent")],
        ]),
      );
      const env = createHistoryNavigation({ snapshot: { workspaceId: "workspace", archivedAt } });
      env.store.getState().setLayoutMode("compact");
      await openAgentHistoryEntry(historyRow(), env.deps);
      env.expectSelected();
      expect(env.store.getState().sheetsByWorkspace[workspaceKey] ?? []).toEqual([]);
    } finally {
      useSessionStore.setState({ sessions: previous });
    }
  });

  it("reopens a stale pre-archive history row alongside file and terminal tabs", async () => {
    const env = createHistoryNavigation({ snapshot: { workspaceId: "workspace", archivedAt } });
    await openAgentHistoryEntry(historyRow(), env.deps);
    expect(env.routes).toEqual(["/h/host/workspace/workspace"]);
    expect(env.fetches).toEqual(["host:archived"]);
    expect(env.revealed).toEqual([[workspaceKey, "agent_archived"]]);
    env.expectSelected();
    expect(env.snapshot()?.archivedAt).toEqual(archivedAt);
  });

  it.each(["error", "missing"] as const)(
    "keeps an explicit archived history open when fetching details returns %s",
    async (fetchMode) => {
      const snapshot = { workspaceId: "workspace", archivedAt };
      const env = createHistoryNavigation({ snapshot, fetchMode });
      await openAgentHistoryEntry(historyRow(), env.deps);
      env.expectSelected();
      expect(env.snapshot()).toBe(snapshot);
      expect(env.routes).toEqual(["/h/host/workspace/workspace"]);
    },
  );

  it("fetches an uncached Agent before opening a stale history row", async () => {
    const env = createHistoryNavigation({});
    await openAgentHistoryEntry(historyRow(), env.deps);
    expect(env.fetches).toEqual(["host:archived"]);
    env.expectSelected();
    expect(env.snapshot()?.archivedAt).toEqual(archivedAt);
  });

  it("defers the archived target until layout hydration without replacing other tabs", async () => {
    const env = createHistoryNavigation({
      snapshot: { workspaceId: "workspace", archivedAt },
      layoutHydrated: false,
    });
    const before = env.store.getState().layoutByWorkspace[workspaceKey];
    await openAgentHistoryEntry(historyRow(), env.deps);
    expect(env.store.getState().layoutByWorkspace[workspaceKey]).toBe(before);
    expect(env.revealed).toEqual([]);
    expect(env.store.getState().pendingOpenByWorkspace[workspaceKey]).toMatchObject({
      workspaceKey,
      target: { kind: "agent", agentId: "archived" },
      intent: "reveal",
      pin: true,
    });
    await env.store.persist.rehydrate();
    env.hydrateLayout();
    expect(env.store.getState().consumePendingOpen("other-host:workspace")).toBeNull();
    expect(env.store.getState().consumePendingOpen("host:other-workspace")).toBeNull();
    expect(env.store.getState().consumePendingOpen(workspaceKey)).toBe("agent_archived");
    expect(env.store.getState().consumePendingOpen(workspaceKey)).toBeNull();
    expect(env.store.getState().pendingOpenByWorkspace).toEqual({});
    env.expectSelected();
  });

  it("releases a history pin for an active Agent so later archiving still closes its tab", async () => {
    const snapshot = { workspaceId: "workspace", archivedAt: null };
    const env = createHistoryNavigation({ snapshot });
    await openAgentHistoryEntry(historyRow(), env.deps);
    expect(env.fetches).toEqual([]);
    env.store.getState().reconcileTabs(workspaceKey, {
      agentsHydrated: true,
      terminalsHydrated: true,
      activeAgentIds: ["archived"],
      autoOpenAgentIds: ["archived"],
      standaloneTerminalIds: ["terminal"],
    });
    expect(env.store.getState().pinnedAgentIdsByWorkspace[workspaceKey]).toBeUndefined();
    env.store.getState().reconcileTabs(workspaceKey, {
      agentsHydrated: true,
      terminalsHydrated: true,
      activeAgentIds: [],
      autoOpenAgentIds: [],
      standaloneTerminalIds: ["terminal"],
    });
    expect(
      env.store
        .getState()
        .getWorkspaceTabs(workspaceKey)
        .map((tab) => tab.target.kind),
    ).not.toContain("agent");
    expect(env.snapshot()).toBe(snapshot);
  });

  it("reflects a live archive in a cached history row without changing search metadata", () => {
    const cached = historyRow();
    const projected = projectAgentHistoryEntry(cached, {
      serverLabel: "Renamed host",
      snapshot: { workspaceId: "workspace", archivedAt },
    });
    expect(projected).toEqual({ ...cached, serverLabel: "Renamed host", archivedAt });
    expect(cached.archivedAt).toBeNull();
  });

  it("does not overwrite a newer active history row with an older archived snapshot", () => {
    const cached = { ...historyRow(), lastActivityAt: new Date("2026-12-06T03:40:00.000Z") };
    expect(projectAgentHistoryEntry(cached, { snapshot: { archivedAt } })).toEqual(cached);
  });

  it("clears a cached archive badge when the live snapshot proves a later active state", () => {
    const cached = { ...historyRow(), archivedAt };
    expect(
      projectAgentHistoryEntry(cached, {
        snapshot: { archivedAt: null, updatedAt: new Date("2026-12-06T03:40:00.000Z") },
      }),
    ).toEqual({ ...cached, archivedAt: null });
    expect(cached.archivedAt).toEqual(archivedAt);
  });
});
