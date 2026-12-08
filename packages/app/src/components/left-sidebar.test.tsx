// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCallback, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LeftSidebar } from "./left-sidebar";

const controls = vi.hoisted(() => ({
  compact: false,
  chooseHost: vi.fn(),
  showMobileAgent: vi.fn(),
  closePluginPanel: vi.fn(),
  openProjectPicker: vi.fn(),
  openProject: vi.fn(),
  navigateToAgent: vi.fn(),
  push: vi.fn(),
  openUsage: vi.fn(),
  client: { id: "import-client" },
}));

vi.mock("expo-router", () => ({
  router: { push: controls.push },
  usePathname: () => "/",
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/constants/layout", () => ({
  HEADER_INNER_HEIGHT: 36,
  useIsCompactFormFactor: () => controls.compact,
}));

vi.mock("@/components/desktop-sidebar-layout", () => ({
  resolveDesktopSidebarWidth: () => 280,
}));

vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: () => null,
}));

// Keep the import/navigation fixture independent of host report fetching.
// The real summary and modal are exercised by usage/sidebar-footer.browser.test.tsx.
vi.mock("@/usage/sidebar-item", async () => {
  const { createContext, useContext } = await import("react");
  const UsageContext = createContext<(() => void) | null>(null);
  return {
    UsageSidebarRoot: ({ children }: { children: ReactNode }) => (
      <UsageContext.Provider value={controls.openUsage}>{children}</UsageContext.Provider>
    ),
    useOpenSidebarUsage: () => {
      const open = useContext(UsageContext);
      if (!open) throw new Error("Usage footer must be mounted inside its owner");
      return open;
    },
    useUsageSummary: () => [],
    UsageSidebarItem: () => null,
  };
});

vi.mock("@/hooks/use-open-add-project", () => ({
  useOpenAddProject: () => controls.openProjectPicker,
}));

vi.mock("@/hooks/use-open-project", () => ({
  useOpenProject: () => controls.openProject,
}));

vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: controls.navigateToAgent,
}));

vi.mock("@/hosts/host-chooser", () => ({
  useHostChooser: () => controls.chooseHost,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  useHostRuntimeClient: (serverId: string) => (serverId === "host-one" ? controls.client : null),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => false,
}));

vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useActiveWorkspaceSelection: () => null,
}));

vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: () => null,
}));

vi.mock("@/stores/panel-store", () => ({
  usePanelStore: (selector: (state: object) => unknown) =>
    selector({
      showMobileAgent: controls.showMobileAgent,
      sidebarWidth: 280,
      setSidebarWidth: vi.fn(),
    }),
}));

vi.mock("@/plugins/sidebar-panel/selection-store", () => ({
  usePluginAppPanelStore: (selector: (state: object) => unknown) =>
    selector({ close: controls.closePluginPanel }),
}));

vi.mock("@/stores/sidebar-view-store", () => ({
  useSidebarViewStore: (selector: (state: object) => unknown) => selector({ hostFilters: [] }),
}));

vi.mock("@/components/sidebar/sidebar-model", () => ({
  useSidebarModel: () => ({
    projects: [],
    hasProjectsBeforeFilter: false,
    resolvedProjectFilters: [],
    workspaceEntriesByKey: new Map(),
    isInitialLoad: false,
    isRevalidating: false,
    refreshAll: vi.fn(),
    workspaceGroups: [],
    projectIconTargets: [],
    pinnedGroups: [],
    hiddenProjects: [],
    hiddenProjectsCollapsed: false,
    collapsedProjectKeys: new Set(),
    toggleProjectCollapsed: vi.fn(),
    toggleHiddenProjectsCollapsed: vi.fn(),
    setProjectHidden: vi.fn(),
    groupMode: "project",
    shortcutModel: { shortcutIndexByWorkspaceKey: new Map() },
  }),
}));

// Exercise the existing empty-state buttons, without mounting unrelated virtual list machinery.
vi.mock("@/components/sidebar-workspace-list", async () => {
  const { SidebarProjectEmptyState } = await import("./sidebar/empty-states");
  return {
    SidebarWorkspaceList: ({
      onAddProject,
      onImportSession,
      onWorkspacePress,
    }: {
      onAddProject?: () => void;
      onImportSession?: () => void;
      onWorkspacePress?: () => void;
    }) => (
      <>
        <SidebarProjectEmptyState onAddProject={onAddProject} onImportSession={onImportSession} />
        <button type="button" onClick={onWorkspacePress}>
          Workspace navigation
        </button>
      </>
    ),
  };
});

vi.mock("@/components/import-session-sheet", () => ({
  ImportSessionSheet: ({
    visible,
    client,
    serverId,
    onClose,
    onImported,
  }: {
    visible: boolean;
    client: unknown;
    serverId: string | null;
    onClose: () => void;
    onImported: (agent: { id: string; cwd: string }) => Promise<void>;
  }) => {
    const handleImported = useCallback(() => {
      void onImported({ id: "agent-one", cwd: "/imported" });
    }, [onImported]);
    return (
      <section
        data-testid="import-sheet"
        data-visible={String(visible)}
        data-server={serverId}
        data-has-client={String(client === controls.client)}
      >
        {visible ? (
          <>
            <button type="button" onClick={onClose}>
              Close import
            </button>
            <button type="button" onClick={handleImported}>
              Complete import
            </button>
          </>
        ) : null}
      </section>
    );
  },
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ onPress, children }: { onPress?: () => void; children: ReactNode }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: () => null,
}));

vi.mock("@/components/ui/shortcut", () => ({ Shortcut: () => null }));
vi.mock("@/components/hosts/host-picker", () => ({
  HostPicker: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/sidebar/sidebar-header-row", () => ({
  SidebarHeaderRow: ({
    onPress,
    label,
    testID,
  }: {
    onPress: () => void;
    label: string;
    testID: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@/components/sidebar/sidebar-workspaces-section-header", () => ({
  WorkspacesSectionHeader: () => null,
}));
vi.mock("@/components/sidebar/sidebar-help-menu", () => ({ SidebarHelpMenu: () => null }));
vi.mock("@/components/sidebar-resize-handle", () => ({ SidebarResizeHandle: () => null }));
vi.mock("@/components/sidebar-callout-slot", () => ({ SidebarCalloutSlot: () => null }));
vi.mock("@/components/desktop/titlebar-drag-region", () => ({
  TitlebarDragRegion: () => null,
}));
vi.mock("@/plugins/sidebar-panel/sidebar-section", () => ({
  InstalledPluginSidebarSection: () => null,
}));
vi.mock("@/plugins/sidebar-panel/hidden-section-restore-button", () => ({
  HiddenPluginSidebarRestoreButton: () => null,
}));
vi.mock("@/plugins", () => ({ PluginSidebarItems: () => null }));
vi.mock("@/utils/desktop-window", () => ({
  useOwnsWindowChromeCorner: () => false,
  WindowChromeSafeArea: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/navigation/settings-feature-navigation", () => ({
  openHostOverview: vi.fn(),
}));
vi.mock("@/mobile-panels/gestures", () => ({
  useCloseAgentListGesture: () => ({ gesture: null, gestureRef: { current: null } }),
}));
vi.mock("@/mobile-panels/provider", () => ({ useIsMobilePanelActive: () => true }));
vi.mock("@/mobile-panels/presentation", () => ({
  MobilePanelOverlay: ({ children }: { children: ReactNode }) => children,
}));

describe.each([
  ["desktop", false],
  ["mobile", true],
] as const)("LeftSidebar import on %s", (_layout, compact) => {
  beforeEach(() => {
    vi.clearAllMocks();
    controls.compact = compact;
    controls.openProject.mockResolvedValue({ ok: true });
  });

  afterEach(cleanup);

  it("keeps the usage icon reachable without summary data and connects it to its owner", () => {
    render(<LeftSidebar active />);
    fireEvent.click(screen.getByTestId("sidebar-usage-icon"));
    expect(controls.openUsage).toHaveBeenCalledTimes(1);
  });

  it("opens host selection and keeps the import sheet mounted across sidebar visibility", async () => {
    const view = render(<LeftSidebar active />);
    fireEvent.click(screen.getByText("importSession.title"));
    expect(controls.chooseHost).toHaveBeenCalledTimes(1);
    expect(controls.closePluginPanel).toHaveBeenCalledTimes(1);
    expect(controls.showMobileAgent).toHaveBeenCalledTimes(compact ? 1 : 0);
    expect(controls.push).not.toHaveBeenCalled();
    expect(controls.navigateToAgent).not.toHaveBeenCalled();

    act(() => {
      controls.chooseHost.mock.calls[0][0].onChooseHost("host-one");
    });
    view.rerender(<LeftSidebar active={false} />);
    const sheet = screen.getByTestId("import-sheet");
    expect(sheet.getAttribute("data-visible")).toBe("true");
    expect(sheet.getAttribute("data-server")).toBe("host-one");
    expect(sheet.getAttribute("data-has-client")).toBe("true");

    await act(async () => {
      fireEvent.click(screen.getByText("Complete import"));
    });
    expect(controls.openProject).toHaveBeenCalledWith("/imported");
    expect(controls.navigateToAgent).toHaveBeenCalledWith({
      serverId: "host-one",
      agentId: "agent-one",
    });
    fireEvent.click(screen.getByText("Close import"));
    expect(sheet.getAttribute("data-visible")).toBe("false");
  });

  it("preserves existing project, workspace and workflow navigation", () => {
    render(<LeftSidebar active />);
    fireEvent.click(screen.getAllByText("sidebar.actions.addProject")[0]);
    expect(controls.openProjectPicker).toHaveBeenCalledTimes(1);
    expect(controls.closePluginPanel).toHaveBeenCalledTimes(1);
    expect(controls.showMobileAgent).toHaveBeenCalledTimes(compact ? 1 : 0);

    vi.clearAllMocks();
    fireEvent.click(screen.getByText("Workspace navigation"));
    expect(controls.closePluginPanel).toHaveBeenCalledTimes(1);
    expect(controls.showMobileAgent).toHaveBeenCalledTimes(compact ? 1 : 0);

    vi.clearAllMocks();
    fireEvent.click(screen.getByTestId("sidebar-workflows"));
    expect(controls.push).toHaveBeenCalledWith("/workflows");
    expect(controls.closePluginPanel).toHaveBeenCalledTimes(1);
    expect(controls.showMobileAgent).toHaveBeenCalledTimes(compact ? 1 : 0);
    expect(controls.chooseHost).not.toHaveBeenCalled();
  });
});
