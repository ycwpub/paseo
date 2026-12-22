import { create } from "zustand";

export interface SidebarLocateRequest {
  requestId: number;
  serverId: string;
  workspaceId: string;
  workspaceKey: string;
}

interface SidebarLocateState {
  request: SidebarLocateRequest | null;
  highlightedWorkspaceKey: string | null;
  requestLocate: (serverId: string, workspaceId: string) => void;
  finishLocate: (requestId: number) => void;
  highlightWorkspace: (workspaceKey: string, durationMs?: number) => void;
}

export const SIDEBAR_LOCATE_HIGHLIGHT_MS = 1600;

let nextRequestId = 0;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;

export function sidebarWorkspaceKey(serverId: string, workspaceId: string): string {
  return `${serverId}:${workspaceId}`;
}

export const useSidebarLocateStore = create<SidebarLocateState>((set) => ({
  request: null,
  highlightedWorkspaceKey: null,
  requestLocate: (serverId, workspaceId) => {
    nextRequestId += 1;
    set({
      request: {
        requestId: nextRequestId,
        serverId,
        workspaceId,
        workspaceKey: sidebarWorkspaceKey(serverId, workspaceId),
      },
    });
  },
  finishLocate: (requestId) =>
    set((state) => (state.request?.requestId === requestId ? { request: null } : state)),
  highlightWorkspace: (workspaceKey, durationMs = SIDEBAR_LOCATE_HIGHLIGHT_MS) => {
    if (highlightTimer) {
      clearTimeout(highlightTimer);
    }
    set({ highlightedWorkspaceKey: workspaceKey });
    highlightTimer = setTimeout(() => {
      highlightTimer = null;
      set((state) =>
        state.highlightedWorkspaceKey === workspaceKey ? { highlightedWorkspaceKey: null } : state,
      );
    }, durationMs);
  },
}));
