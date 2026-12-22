import { beforeEach, describe, expect, it } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import { useSidebarLocateStore } from "@/stores/sidebar-locate-store";
import { locateWorkspaceInSidebar } from "@/utils/locate-workspace-in-sidebar";

describe("locateWorkspaceInSidebar", () => {
  beforeEach(() => {
    useSidebarLocateStore.setState({ request: null, highlightedWorkspaceKey: null });
  });

  it("opens the mobile agent list on compact layouts", () => {
    usePanelStore.setState({
      layout: { isCompact: true, leftSidebar: "overlay" },
      mobilePanel: { target: "agent", revision: 0 },
      desktop: { agentListOpen: false, focusModeEnabled: false },
    });

    locateWorkspaceInSidebar({ serverId: "server-1", workspaceId: "workspace-1" });

    expect(usePanelStore.getState().mobilePanel.target).toBe("agent-list");
    expect(usePanelStore.getState().desktop.agentListOpen).toBe(false);
    expect(useSidebarLocateStore.getState().request).toMatchObject({
      serverId: "server-1",
      workspaceId: "workspace-1",
      workspaceKey: "server-1:workspace-1",
    });
  });

  it("exits focus mode and opens the desktop sidebar", () => {
    usePanelStore.setState({
      layout: { isCompact: false, leftSidebar: "hidden" },
      mobilePanel: { target: "agent", revision: 0 },
      desktop: { agentListOpen: false, focusModeEnabled: true },
    });

    locateWorkspaceInSidebar({ serverId: "server-1", workspaceId: "workspace-1" });

    expect(usePanelStore.getState().desktop).toMatchObject({
      agentListOpen: true,
      focusModeEnabled: false,
    });
    expect(useSidebarLocateStore.getState().request?.workspaceKey).toBe("server-1:workspace-1");
  });
});
