/**
 * @vitest-environment jsdom
 */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const sidebarModel = vi.hoisted(() => ({
  allWorkspaceGroupsCollapsed: false,
  setAllWorkspaceGroupsCollapsed: vi.fn(),
  projects: [] as Array<{ viewKey: string }>,
  groupMode: "project" as "project" | "status",
}));
const bulkActions = vi.hoisted(() => ({
  active: false,
  selectedCount: 0,
  archiving: false,
  removing: false,
  busy: false,
  removeUnsupportedCount: 0,
  start: vi.fn(),
  startWithAll: vi.fn(),
  cancel: vi.fn(),
  archiveSelected: vi.fn(),
  removeSelected: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("lucide-react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react-native")>()),
  Archive: () => <span />,
  ChevronsDown: () => <span />,
  ChevronsUp: () => <span />,
  FolderCheck: () => <span data-testid="folder-check-icon" />,
  ListChecks: ({ color }: { color?: string }) => (
    <span data-testid="selection-icon" data-color={color} />
  ),
  Search: () => <span />,
  Trash2: () => <span />,
  X: () => <span />,
}));

vi.mock("@/components/sidebar/sidebar-model", () => ({
  useSidebarModel: () => ({
    ...sidebarModel,
    workspaceEntriesByKey: new Map(),
  }),
}));

vi.mock("@/components/sidebar/sidebar-workspace-bulk-archive", () => ({
  useSidebarWorkspaceBulkArchive: () => bulkActions,
}));

vi.mock("@/components/sidebar/display-preferences/menu", () => ({
  SidebarDisplayPreferencesMenu: () => <div />,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({
    children,
    asChild,
    testID,
    accessibilityLabel,
    disabled,
    onPress,
    onHoverIn,
    onHoverOut,
    onPressIn,
    onPressOut,
  }: {
    children: ReactNode;
    asChild?: boolean;
    testID?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
    onHoverIn?: () => void;
    onHoverOut?: () => void;
    onPressIn?: () => void;
    onPressOut?: () => void;
  }) =>
    asChild ? (
      children
    ) : (
      <button
        type="button"
        data-testid={testID}
        aria-label={accessibilityLabel}
        disabled={disabled}
        onClick={onPress}
        onMouseEnter={onHoverIn}
        onMouseLeave={onHoverOut}
        onMouseDown={onPressIn}
        onMouseUp={onPressOut}
      >
        {children}
      </button>
    ),
  TooltipContent: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: () => null,
}));

vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: () => null,
}));

vi.mock("@/stores/keyboard-shortcuts-store", () => ({
  useKeyboardShortcutsStore: (
    selector: (state: { setCommandCenterOpen: (open: boolean) => void }) => unknown,
  ) => selector({ setCommandCenterOpen: vi.fn() }),
}));

let WorkspacesSectionHeader: typeof import("./sidebar-workspaces-section-header").WorkspacesSectionHeader;

describe("Workspaces section header", () => {
  beforeAll(async () => {
    ({ WorkspacesSectionHeader } = await import("./sidebar-workspaces-section-header"));
  });

  beforeEach(() => {
    sidebarModel.allWorkspaceGroupsCollapsed = false;
    sidebarModel.setAllWorkspaceGroupsCollapsed.mockReset();
    sidebarModel.projects = [];
    sidebarModel.groupMode = "project";
    bulkActions.active = false;
    bulkActions.selectedCount = 0;
    bulkActions.archiving = false;
    bulkActions.removing = false;
    bulkActions.busy = false;
    bulkActions.removeUnsupportedCount = 0;
    bulkActions.start.mockReset();
    bulkActions.startWithAll.mockReset();
    bulkActions.cancel.mockReset();
    bulkActions.archiveSelected.mockReset();
    bulkActions.removeSelected.mockReset();
  });

  afterEach(cleanup);

  it("collapses all Project groups with one action", () => {
    render(<WorkspacesSectionHeader />);

    fireEvent.click(screen.getByTestId("sidebar-toggle-all-workspaces"));

    expect(sidebarModel.setAllWorkspaceGroupsCollapsed).toHaveBeenCalledWith(true);
  });

  it("expands all Project groups when they are collapsed", () => {
    sidebarModel.allWorkspaceGroupsCollapsed = true;
    render(<WorkspacesSectionHeader />);

    fireEvent.click(screen.getByTestId("sidebar-toggle-all-workspaces"));

    expect(sidebarModel.setAllWorkspaceGroupsCollapsed).toHaveBeenCalledWith(false);
  });

  it("offers archive and delete actions for selected Workspaces", () => {
    bulkActions.active = true;
    bulkActions.selectedCount = 2;
    render(<WorkspacesSectionHeader />);

    fireEvent.click(screen.getByTestId("sidebar-bulk-archive-workspaces"));
    fireEvent.click(screen.getByTestId("sidebar-bulk-remove-workspaces"));

    expect(bulkActions.archiveSelected).toHaveBeenCalledTimes(1);
    expect(bulkActions.removeSelected).toHaveBeenCalledTimes(1);
  });

  it("highlights action icons while hovered or pressed", () => {
    render(<WorkspacesSectionHeader />);
    const button = screen.getByTestId("sidebar-select-workspaces");
    const icon = screen.getByTestId("selection-icon");

    expect(icon.getAttribute("data-color")).toBe("#666666");
    fireEvent.mouseEnter(button);
    expect(icon.getAttribute("data-color")).toBe("#111111");
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    expect(icon.getAttribute("data-color")).toBe("#111111");
    fireEvent.mouseLeave(button);
    expect(icon.getAttribute("data-color")).toBe("#666666");
    fireEvent.mouseDown(button);
    expect(icon.getAttribute("data-color")).toBe("#111111");
    fireEvent.mouseUp(button);
    expect(icon.getAttribute("data-color")).toBe("#666666");
  });

  it("disables archive and delete without a selection", () => {
    bulkActions.active = true;
    render(<WorkspacesSectionHeader />);
    fireEvent.click(screen.getByTestId("sidebar-bulk-archive-workspaces"));
    fireEvent.click(screen.getByTestId("sidebar-bulk-remove-workspaces"));
    expect(bulkActions.archiveSelected).not.toHaveBeenCalled();
    expect(bulkActions.removeSelected).not.toHaveBeenCalled();
  });

  it("selects every workspace from the project grouping entry button", () => {
    sidebarModel.projects = [{ viewKey: "p1" }];
    render(<WorkspacesSectionHeader />);
    fireEvent.click(screen.getByTestId("sidebar-select-all-workspaces"));
    expect(bulkActions.startWithAll).toHaveBeenCalledTimes(1);
    expect(bulkActions.start).not.toHaveBeenCalled();
  });

  it("hides the select-all entry outside project grouping or without projects", () => {
    sidebarModel.projects = [{ viewKey: "p1" }];
    sidebarModel.groupMode = "status";
    const { rerender } = render(<WorkspacesSectionHeader />);
    expect(screen.queryByTestId("sidebar-select-all-workspaces")).toBeNull();
    sidebarModel.groupMode = "project";
    sidebarModel.projects = [];
    rerender(<WorkspacesSectionHeader />);
    expect(screen.queryByTestId("sidebar-select-all-workspaces")).toBeNull();
  });

  it("keeps the empty workspace selection entry separate from select-all", () => {
    sidebarModel.projects = [{ viewKey: "p1" }];
    render(<WorkspacesSectionHeader />);
    fireEvent.click(screen.getByTestId("sidebar-select-workspaces"));
    expect(bulkActions.start).toHaveBeenCalledTimes(1);
    expect(bulkActions.startWithAll).not.toHaveBeenCalled();
  });
});
