import { useEffect, useLayoutEffect, useRef } from "react";
import { isNative } from "@/constants/platform";
import { getDesktopHost } from "@/desktop/host";
import { useAppSettings } from "@/hooks/use-settings";
import { useSessionStore } from "@/stores/session-store";
import { collectAllPanes, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { parseHostWorkspaceRouteFromPathname } from "@/utils/host-routes";
import { buildWorkspaceTabPersistenceKey, type WorkspaceTab } from "@/workspace-tabs/model";
import { browserSessionKey, getBrowserNotificationCenter } from "./browser-center";
import { unlockBrowserNotificationAudio } from "./browser-sound";

function viewedSessions(pathname: string) {
  const selection = parseHostWorkspaceRouteFromPathname(pathname);
  if (!selection) return [];
  const workspaceKey = buildWorkspaceTabPersistenceKey(selection);
  if (!workspaceKey) return [];
  const store = useWorkspaceLayoutStore.getState();
  const sheets = store.sheetsByWorkspace[workspaceKey];
  const layout = store.layoutByWorkspace[workspaceKey];
  let selected: WorkspaceTab[] = [];
  if (sheets?.length) selected = [sheets[sheets.length - 1].tab];
  else if (layout) {
    const focusedIds = new Set(collectAllPanes(layout.root).map((pane) => pane.focusedTabId));
    selected = store.getWorkspaceTabs(workspaceKey).filter((tab) => focusedIds.has(tab.tabId));
  }
  return selected.flatMap(({ target }) => {
    if (target.kind === "agent")
      return [browserSessionKey(selection.serverId, "agent", target.agentId)];
    if (target.kind === "terminal")
      return [browserSessionKey(selection.serverId, "terminal", target.terminalId)];
    return [];
  });
}

/** Root-lived state only. Popup and click routing remain on the existing OS notification path. */
export function useBrowserNotifications(pathname: string) {
  const { settings } = useAppSettings();
  const current = useRef({ settings, pathname });
  useLayoutEffect(() => {
    current.current = { settings, pathname };
  }, [settings, pathname]);
  useEffect(() => {
    if (
      isNative ||
      typeof window === "undefined" ||
      getDesktopHost()?.notification?.sendNotification
    )
      return;
    const center = getBrowserNotificationCenter();
    const stop = center.start({
      getViewedSessions: () => viewedSessions(current.current.pathname),
      getPreferences: () =>
        current.current.settings.notifications.enabled
          ? current.current.settings.browserNotifications
          : {
              ...current.current.settings.browserNotifications,
              systemPopup: false,
              soundEnabled: false,
              tabTitleBadge: false,
              sessionUnread: false,
            },
    });
    const agentMaps = new Map<string, unknown>();
    const sync = () => {
      for (const [serverId, session] of Object.entries(useSessionStore.getState().sessions)) {
        if (!session.hasHydratedAgents || agentMaps.get(serverId) === session.agents) continue;
        agentMaps.set(serverId, session.agents);
        const activeKeys = new Set(
          [...session.agents.values()]
            .filter((agent) => !agent.archivedAt)
            .map((agent) => browserSessionKey(serverId, "agent", agent.id)),
        );
        center.pruneSessions(`${encodeURIComponent(serverId)}/agent/`, activeKeys);
      }
      center.syncViewed();
    };
    const unsubscribeSession = useSessionStore.subscribe(sync);
    const unsubscribeLayout = useWorkspaceLayoutStore.subscribe(sync);
    const unlock = () => {
      void unlockBrowserNotificationAudio();
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    sync();
    return () => {
      unsubscribeSession();
      unsubscribeLayout();
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      stop();
    };
  }, []);
  useEffect(() => {
    if (
      !isNative &&
      typeof window !== "undefined" &&
      !getDesktopHost()?.notification?.sendNotification
    )
      getBrowserNotificationCenter().syncViewed();
  }, [pathname, settings.browserNotifications, settings.notifications.enabled]);
}
