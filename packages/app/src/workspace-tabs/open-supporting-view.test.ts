import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import { DEFAULT_APP_SETTINGS } from "@/hooks/use-settings";
import { usePanelStore } from "@/stores/panel-store";
import {
  collectAllTabs,
  findPaneById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { openComposerChanges, openWorkspaceChanges } from "@/workspace-tabs/open-supporting-view";
import { openProjectPullRequest } from "@/workspace-tabs/pull-request-navigation";

const WORKSPACE_KEY = "server-1:workspace-1";
const CHECKOUT = { serverId: "server-1", cwd: "/tmp/repo", isGit: true };

beforeEach(() => {
  usePanelStore.setState({
    mobilePanel: { target: "agent", revision: 0 },
  });
  useWorkspaceLayoutStore.setState({
    layoutMode: "split-panes",
    layoutByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    sidePaneIdByWorkspace: {},
    splitSizesByWorkspace: {},
  });
});

function expectExplorerView(kind: "changes_tree" | "pull_request"): void {
  const state = useWorkspaceLayoutStore.getState();
  const layout = state.layoutByWorkspace[WORKSPACE_KEY];
  const paneId = state.explorerSidebarPaneIdByWorkspace[WORKSPACE_KEY];
  const pane = layout ? findPaneById(layout.root, paneId) : null;
  const focusedTab = layout
    ? collectAllTabs(layout.root).find((tab) => tab.tabId === pane?.focusedTabId)
    : null;
  expect(focusedTab?.target.kind).toBe(kind);
}

describe("openWorkspaceChanges", () => {
  it("opens Changes in the compact Explorer", () => {
    useWorkspaceLayoutStore.getState().setLayoutMode("compact");
    openWorkspaceChanges({
      isCompact: true,
      workspaceKey: WORKSPACE_KEY,
      checkout: CHECKOUT,
      preferences: DEFAULT_APP_SETTINGS.openInSidePane,
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    expectExplorerView("changes_tree");
  });
});

describe("openComposerChanges", () => {
  const input = {
    isCompact: false,
    supportsPaneSplits: true,
    workspaceKey: WORKSPACE_KEY,
    checkout: CHECKOUT,
    preferences: DEFAULT_APP_SETTINGS.openInSidePane,
  };

  it("opens the desktop Explorer with Changes and Diff when it is closed", () => {
    openComposerChanges(input);

    const state = useWorkspaceLayoutStore.getState();
    const explorerPaneId = state.explorerSidebarPaneIdByWorkspace[WORKSPACE_KEY];
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const explorerPane =
      layout && explorerPaneId ? findPaneById(layout.root, explorerPaneId) : null;
    const explorerTabKinds = layout
      ? collectAllTabs(layout.root)
          .filter((tab) => explorerPane?.tabIds.includes(tab.tabId))
          .map((tab) => tab.target.kind)
      : [];

    expect(explorerPane?.hidden).not.toBe(true);
    expect(explorerTabKinds).toContain("changes_tree");
    expect(explorerTabKinds).toContain("working_diff");
  });

  it("keeps the diff beside Changes when the desktop Explorer is open", () => {
    openComposerChanges(input);
    openComposerChanges({
      ...input,
      preferences: { ...input.preferences, diffs: true },
    });

    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const explorerPaneId = state.explorerSidebarPaneIdByWorkspace[WORKSPACE_KEY];
    const explorerPane =
      layout && explorerPaneId ? findPaneById(layout.root, explorerPaneId) : null;
    const explorerTabKinds = layout
      ? collectAllTabs(layout.root)
          .filter((tab) => explorerPane?.tabIds.includes(tab.tabId))
          .map((tab) => tab.target.kind)
      : [];

    expect(explorerTabKinds).toContain("working_diff");
    expect(state.sidePaneIdByWorkspace[WORKSPACE_KEY]).toBeUndefined();
  });

  it("keeps opening the compact Explorer on Changes", () => {
    useWorkspaceLayoutStore.getState().setLayoutMode("compact");
    openComposerChanges({ ...input, isCompact: true });
    openComposerChanges({ ...input, isCompact: true });

    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    expectExplorerView("changes_tree");
  });
});

describe("openProjectPullRequest", () => {
  const input = {
    isCompact: false,
    supportsPaneSplits: true,
    workspaceKey: WORKSPACE_KEY,
    checkout: CHECKOUT,
  };

  it.each(["main", "side", "explorer"] as const)(
    "opens the compact PR view in Explorer when the desktop preference is %s",
    (destination) => {
      useWorkspaceLayoutStore.getState().setLayoutMode("compact");
      openProjectPullRequest({ ...input, isCompact: true, destination });

      expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
      expectExplorerView("pull_request");
    },
  );

  it("opens PRs in Explorer by default", () => {
    openProjectPullRequest({
      ...input,
      destination: DEFAULT_APP_SETTINGS.pullRequestOpenLocation,
    });

    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const explorerPaneId = state.explorerSidebarPaneIdByWorkspace[WORKSPACE_KEY];
    const explorerPane =
      layout && explorerPaneId ? findPaneById(layout.root, explorerPaneId) : null;
    const pullRequestTab = layout
      ? collectAllTabs(layout.root).find(
          (tab) => explorerPane?.tabIds.includes(tab.tabId) && tab.target.kind === "pull_request",
        )
      : null;

    expect(explorerPane?.tabIds).toContain(pullRequestTab?.tabId);
    expect(explorerPane?.hidden).not.toBe(true);
  });

  it("opens PRs in the main panel when configured", () => {
    openProjectPullRequest({ ...input, destination: "main" });

    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const mainPane = layout ? findPaneById(layout.root, layout.focusedPaneId) : null;
    const pullRequestTab = layout
      ? collectAllTabs(layout.root).find(
          (tab) => mainPane?.tabIds.includes(tab.tabId) && tab.target.kind === "pull_request",
        )
      : null;

    expect(mainPane?.tabIds).toContain(pullRequestTab?.tabId);
    expect(state.sidePaneIdByWorkspace[WORKSPACE_KEY]).toBeUndefined();
  });

  it("opens PRs in the side panel when configured", () => {
    openProjectPullRequest({ ...input, destination: "side" });

    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const sidePaneId = state.sidePaneIdByWorkspace[WORKSPACE_KEY];
    const sidePane = layout && sidePaneId ? findPaneById(layout.root, sidePaneId) : null;
    const pullRequestTab = layout
      ? collectAllTabs(layout.root).find(
          (tab) => sidePane?.tabIds.includes(tab.tabId) && tab.target.kind === "pull_request",
        )
      : null;

    expect(sidePane?.tabIds).toContain(pullRequestTab?.tabId);
  });
});
