import { useEffect } from "react";
import { isWeb } from "@/constants/platform";
import { useSidebarLocateStore } from "@/stores/sidebar-locate-store";

const SCROLL_ATTEMPTS = 20;
const SCROLL_RETRY_MS = 50;

function findWorkspaceRow(workspaceKey: string): HTMLElement | null {
  if (!isWeb || typeof document === "undefined") return null;
  const testId = `sidebar-workspace-row-${workspaceKey}`;
  for (const element of document.querySelectorAll<HTMLElement>("[data-testid]")) {
    if (element.getAttribute("data-testid") === testId) {
      return element;
    }
  }
  return null;
}

/**
 * Scrolls a located workspace row into view once the sidebar has expanded whatever
 * hid it, then flashes the row. The retry loop covers the renders between the
 * sidebar model applying its reveal state and the row mounting.
 */
export function useSidebarLocateScroll(): void {
  const request = useSidebarLocateStore((state) => state.request);
  useEffect(() => {
    if (!request) return;
    const { requestId, workspaceKey } = request;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const complete = () => {
      const store = useSidebarLocateStore.getState();
      store.highlightWorkspace(workspaceKey);
      store.finishLocate(requestId);
    };
    if (!isWeb) {
      complete();
      return;
    }
    const attempt = () => {
      if (cancelled) return;
      const row = findWorkspaceRow(workspaceKey);
      if (row) {
        row.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
        complete();
        return;
      }
      attempts += 1;
      if (attempts >= SCROLL_ATTEMPTS) {
        complete();
        return;
      }
      timer = setTimeout(attempt, SCROLL_RETRY_MS);
    };
    attempt();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [request]);
}
