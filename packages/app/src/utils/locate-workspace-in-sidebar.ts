import { usePanelStore } from "@/stores/panel-store";
import { useSidebarLocateStore } from "@/stores/sidebar-locate-store";

export interface LocateWorkspaceInSidebarInput {
  serverId: string;
  workspaceId: string;
}

/**
 * Opens the sidebar for the layout and asks the sidebar to reveal the workspace row
 * under its project. The reveal itself runs inside the sidebar model because only it
 * can expand collapsed groups, clear a filter that hides the row, and scroll the list.
 */
export function locateWorkspaceInSidebar({
  serverId,
  workspaceId,
}: LocateWorkspaceInSidebarInput): void {
  const panel = usePanelStore.getState();
  if (panel.layout.isCompact) {
    panel.showMobileAgentList();
  } else {
    if (panel.desktop.focusModeEnabled) {
      panel.exitFocusMode();
    }
    panel.openDesktopAgentList();
  }
  useSidebarLocateStore.getState().requestLocate(serverId, workspaceId);
}
