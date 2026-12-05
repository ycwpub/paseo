import { webContents as allWebContents, type WebContents } from "electron";
import { getBrowserPartition, parseBrowserPartition } from "../browser-partition.js";
import {
  BROWSER_NEW_TAB_REQUEST_EVENT,
  buildBrowserPopupWebPreferences,
  decideBrowserWindowOpenRequest,
  isAllowedBrowserWebviewUrl,
  PendingBrowserWindowOpenRequests,
} from "./window-open.js";
import { PaseoBrowserWebviewRegistry, type BrowserWorkspaceScope } from "./registry.js";
export type { BrowserWorkspaceScope };

export {
  BROWSER_NEW_TAB_REQUEST_EVENT,
  buildBrowserPopupWebPreferences,
  decideBrowserWindowOpenRequest,
  PendingBrowserWindowOpenRequests,
};

const browserRegistry = new PaseoBrowserWebviewRegistry();

interface BrowserWebContentsIdentity {
  readonly id: number;
  isDestroyed(): boolean;
}

interface RegisteredBrowserWebContents extends BrowserWebContentsIdentity {
  readonly hostWebContents: BrowserWebContentsIdentity | null;
  readonly session: object;
  once(event: "destroyed", listener: () => void): void;
}

interface AttachedBrowserRegistration extends BrowserWorkspaceScope {
  browserId: string;
  workspaceId: string;
  webContentsId: number;
}

interface RegisterAttachedBrowserInput extends AttachedBrowserRegistration {
  sender: BrowserWebContentsIdentity;
  partition: string;
  sessionFromPartition(partition: string): object;
  isAllowedHostSession?: (session: object) => boolean;
  managedSession?: object;
  findWebContents(webContentsId: number): RegisteredBrowserWebContents | null;
}

export function isPaseoBrowserWebviewAttach(
  input: {
    src?: string;
    partition?: string;
    isAllowedHostPartition?: (partition: string) => boolean;
    isAllowedManagedPartition?: (partition: string) => boolean;
  },
): boolean {
  if (!isAllowedBrowserWebviewUrl(input.src) || !input.partition) return false;
  if (/^persist:paseo-browser-managed-[0-9a-f]{64}$/.test(input.partition))
    return input.isAllowedManagedPartition?.(input.partition) ?? false;
  const parsed = parseBrowserPartition(input.partition);
  return !!parsed && (parsed.route === "local" || (input.isAllowedHostPartition?.(input.partition) ?? false));
}

export function listRegisteredPaseoBrowserIds(): string[] {
  return browserRegistry.listBrowserIds();
}

export function getPaseoBrowserWebviewRegistry(): PaseoBrowserWebviewRegistry {
  return browserRegistry;
}

export function preparePaseoBrowserWebContents(contents: RegisteredBrowserWebContents): void {
  const webContentsId = contents.id;
  contents.once("destroyed", () => {
    browserRegistry.unregisterWebContents(webContentsId);
  });
}

export function registerAttachedPaseoBrowser(input: RegisterAttachedBrowserInput): boolean {
  const serverId = input.serverId.trim();
  const workspaceId = input.workspaceId.trim();
  const browserId = input.browserId.trim();
  if (!serverId || !workspaceId || !browserId) return false;
  const guest = input.findWebContents(input.webContentsId);
  if (
    !guest ||
    guest.isDestroyed() ||
    guest.hostWebContents !== input.sender
  ) {
    return false;
  }
  const managed = /^persist:paseo-browser-managed-[0-9a-f]{64}$/.test(input.partition);
  const parsed = parseBrowserPartition(input.partition);
  if (!managed && !parsed) return false;
  if (guest.session !== input.sessionFromPartition(input.partition)) return false;
  if (managed && guest.session !== input.managedSession) return false;
  if (parsed?.route === "host" &&
    (input.partition !== getBrowserPartition({ kind: "host", serverId }, parsed.profileSlug) ||
      !(input.isAllowedHostSession?.(guest.session) ?? false))) return false;

  browserRegistry.registerWebContents({
    webContentsId: input.webContentsId,
    browserId,
    hostWebContentsId: input.sender.id,
  });
  browserRegistry.registerWorkspace({
    browserId,
    serverId,
    workspaceId,
  });
  return true;
}

export function getPaseoBrowserIdForWebContents(
  contents: BrowserWebContentsIdentity | null,
): string | null {
  if (!contents || contents.isDestroyed()) {
    return null;
  }
  return browserRegistry.getBrowserIdForWebContents(contents.id);
}

export function unregisterPaseoBrowser(browserId: string): void {
  browserRegistry.unregisterBrowser(browserId);
}

export function unregisterPaseoBrowserFromHost(hostWebContentsId: number, browserId: string): void {
  browserRegistry.unregisterBrowserFromHost(hostWebContentsId, browserId);
}

export function unregisterPaseoBrowserHost(hostWebContentsId: number): void {
  browserRegistry.unregisterHostWebContents(hostWebContentsId);
}

export function getPaseoBrowserScope(browserId: string): BrowserWorkspaceScope | null {
  return browserRegistry.getScope(browserId);
}

export function listRegisteredPaseoBrowserIdsForWorkspace(scope: BrowserWorkspaceScope): string[] {
  return browserRegistry.listBrowserIdsForWorkspace(scope);
}

export function setWorkspaceActivePaseoBrowserId(input: {
  hostWebContentsId: number;
  serverId: string;
  workspaceId: string;
  browserId: string | null;
}): void {
  browserRegistry.setWorkspaceActiveBrowser(input);
}

export function getWorkspaceActivePaseoBrowserId(scope: BrowserWorkspaceScope): string | null {
  return browserRegistry.getMostRecentActiveBrowserIdForWorkspace(scope);
}

export function getWorkspaceActivePaseoBrowserIdForHostWindow(
  scope: BrowserWorkspaceScope,
  hostWebContentsId: number,
): string | null {
  return browserRegistry.getActiveBrowserIdForWorkspaceInHostWindow(hostWebContentsId, scope);
}

export function getPaseoBrowserWebContentsForHostWindow(
  browserId: string,
  hostWebContentsId: number,
): WebContents | null {
  const contentsId = browserRegistry.getWebContentsIdForBrowserInHostWindow(
    hostWebContentsId,
    browserId,
  );
  if (contentsId === null) {
    return null;
  }
  const contents = allWebContents.fromId(contentsId);
  if (contents && !contents.isDestroyed()) {
    return contents;
  }
  browserRegistry.unregisterWebContents(contentsId);
  return null;
}

export function getActivePaseoBrowserWebContentsForHostWindow(
  hostWebContentsId: number,
): WebContents | null {
  const browserId = browserRegistry.getActiveBrowserIdForHostWindow(hostWebContentsId);
  if (!browserId) {
    return null;
  }
  const contentsId = browserRegistry.getWebContentsIdForBrowserInHostWindow(
    hostWebContentsId,
    browserId,
  );
  if (contentsId === null) {
    return null;
  }
  const contents = allWebContents.fromId(contentsId);
  if (contents && !contents.isDestroyed()) {
    return contents;
  }
  browserRegistry.unregisterWebContents(contentsId);
  return null;
}

function preventUnsafeBrowserWebviewNavigation(
  event: { preventDefault: () => void },
  url: string | undefined,
): void {
  if (!isAllowedBrowserWebviewUrl(url)) {
    event.preventDefault();
  }
}

export function registerBrowserWebviewNavigationGuards(contents: WebContents): void {
  contents.on("will-navigate", (event) => {
    preventUnsafeBrowserWebviewNavigation(event, event.url);
  });
  contents.on("will-frame-navigate", (event) => {
    preventUnsafeBrowserWebviewNavigation(event, event.url);
  });
  contents.on("will-redirect", (event) => {
    preventUnsafeBrowserWebviewNavigation(event, event.url);
  });
}
