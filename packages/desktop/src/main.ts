process.emitWarning = (() => {}) as typeof process.emitWarning;

import log from "electron-log/main";
import path from "node:path";
import { hostname as getSystemHostname } from "node:os";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  app,
  autoUpdater as electronAutoUpdater,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  Menu,
  ipcMain,
  nativeImage,
  net,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
  webContents,
} from "electron";
import { inheritLoginShellEnv } from "./login-shell-env.js";
import { registerSystemClockHandlers } from "./features/system-clock.js";
import { registerDaemonManager } from "./daemon/daemon-manager.js";
import { createDesktopAttachmentManager } from "./features/attachments.js";
import { parsePassthroughCliArgsFromArgv, runPassthroughCli } from "./daemon/cli/passthrough.js";
import { closeAllTransportSessions } from "./daemon/local-transport.js";
import {
  registerWindowManager,
  getMainWindowChromeOptions,
  getWindowBackgroundColor,
  resolveSystemWindowTheme,
  resolveWindowBounds,
  setupWindowResizeEvents,
  setupWindowStatePersistence,
  setupDefaultContextMenu,
  buildStandardContextMenuItems,
} from "./window/window-manager.js";
import {
  registerCustomWindowManagement,
  resetCustomWindowName,
  setupWindowTitleManagement,
} from "./window/custom-window-management.js";
import { resolveDesktopWindowChromeMode, windowChromeModeArgument } from "./window/chrome.js";
import { setupDarwinCompositorWatchdog } from "./window/compositor-watchdog/index.js";
import { registerDialogHandlers, showExternalProtocolPrompt } from "./features/dialogs.js";
import { createExternalProtocolPolicy } from "./features/external-protocol-policy.js";
import {
  installAppSessionPermissions,
  installBrowserWebviewSessionPermissions,
  resolveAppTrustedOrigin,
} from "./features/session-permissions.js";
import {
  registerNotificationHandlers,
  ensureNotificationCenterRegistration,
} from "./features/notifications.js";
import { applyNormalDockIcon, registerAppAttentionHandlers } from "./features/app-attention.js";
import { registerIslandHandlers } from "./island/island-controller.js";
import { createExternalUrlOpener } from "./features/opener.js";
import { registerEditorTargetHandlers } from "./features/editor-targets/ipc.js";
import { setupApplicationMenu } from "./features/menu.js";
import {
  BROWSER_NEW_TAB_REQUEST_EVENT,
  decideBrowserWindowOpenRequest,
  getPaseoBrowserIdForWebContents,
  getPaseoBrowserWebContentsForHostWindow,
  getPaseoBrowserWebviewRegistry,
  getPaseoBrowserScope,
  listRegisteredPaseoBrowserIds,
  isPaseoBrowserWebviewAttach,
  preparePaseoBrowserWebContents,
  PendingBrowserWindowOpenRequests,
  registerBrowserWebviewNavigationGuards,
  unregisterPaseoBrowserFromHost,
  registerAttachedPaseoBrowser,
  setWorkspaceActivePaseoBrowserId,
  unregisterPaseoBrowserHost,
} from "./features/browser-webviews/index.js";
import {
  clearPaseoBrowserProfile,
  getLegacyPaseoBrowserProfileSession,
  getPaseoBrowserProfileSessions,
  listPaseoBrowserProfileGuests,
  listBrowserPartitionDirectories,
  deleteBrowserProfilePartitionDirectories,
  pruneOrphanedBrowserProfilePartitions,
} from "./features/browser-profile.js";
import { createBrowserProfileCatalog } from "./features/browser-profile-catalog.js";
import { isNamedBrowserProfileSlug, parseBrowserPartition } from "./features/browser-partition.js";
import {
  createElectronBrowserProxyController,
  applyProxiedWebContentsPolicy,
} from "./features/browser-proxy/index.js";
import {
  BrowserEgressSessions,
  deleteManagedBrowserProfilePartitions,
  managedBrowserProfileSlug,
} from "./features/browser-egress.js";
import { buildBrowserPopupWebPreferences } from "./features/browser-webviews/window-open.js";
import {
  parseDesktopProjectPathFromArgv as parseOpenProjectPathFromArgv,
  runDesktopStartupForArgv,
} from "./window/ark-desktop-routing.js";
import { getDesktopSettingsStore } from "./settings/desktop-settings-electron.js";
import { clampWindowStateToWorkAreas, createWindowStateStore } from "./settings/window-state.js";
import {
  isDesktopManagedDaemonRunningSync,
  resolveDesktopDaemonStatus,
  stopDesktopDaemonViaCli,
  readDesktopManagedLocalCredential,
} from "./daemon/daemon-manager.js";
import {
  createQuitLifecycle,
  stopDesktopManagedDaemonOnQuitIfNeeded,
} from "./daemon/quit-lifecycle.js";
import { parseOpenNewWindowRequest } from "./window/open-new-window-request.js";
import { isInternalArkLaunchRequest } from "./window/ark-launch-request.js";
import { registerBrowserAutomationIpc } from "./features/browser-automation/ipc.js";
import { BrowserKeyboard } from "./features/browser-keyboard/index.js";
import { installAppUpdateOnQuit } from "./features/auto-updater.js";
import {
  buildInternalLinkRoute,
  parseInternalLink,
  type PaseoInternalLinkTarget,
} from "@getpaseo/protocol/internal-link";
import { InternalNavigationInbox, parseInternalLinkFromArgv } from "./agent-navigation.js";
import {
  createDesktopWindowOwner,
  type OwnedDesktopWindow,
} from "./window/desktop-window-owner.js";
import { resolveDesktopAppIdentity, resolveEarlyDesktopUserDataPath } from "./app-identity.js";

const DEV_SERVER_URL = process.env.EXPO_DEV_URL ?? "http://localhost:8081";
const APP_SCHEME = "paseo";
const PASEO_DEBUG = process.env.PASEO_DEBUG === "1";
const DISABLE_SINGLE_INSTANCE_LOCK = process.env.PASEO_DISABLE_SINGLE_INSTANCE_LOCK === "1";
const UPDATE_QUIT_DEADLINE_MS = 5_000;
const { appName: APP_NAME, isTestBuild: IS_TEST_BUILD } = resolveDesktopAppIdentity({
  execPath: process.execPath,
  testAppNameOverride: process.env.PASEO_TEST_APP_NAME,
});
const forcedUserDataDir = process.env.PASEO_ELECTRON_USER_DATA_DIR?.trim();
const earlyUserDataDir = resolveEarlyDesktopUserDataPath({
  appDataPath: app.getPath("appData"),
  appName: APP_NAME,
  forcedUserDataDir,
  isPackaged: app.isPackaged,
  isTestBuild: IS_TEST_BUILD,
});

app.setName(APP_NAME);
if (earlyUserDataDir) {
  app.setPath("userData", earlyUserDataDir);
}

log.transports.console.level = "info";
log.initialize({ spyRendererConsole: true });

const DESKTOP_WINDOW_CHROME_MODE = resolveDesktopWindowChromeMode({
  platform: process.platform,
  override: process.env.PASEO_DESKTOP_WINDOW_CONTROLS,
  isPackaged: app.isPackaged,
});
const pendingBrowserWindowOpenRequests = new PendingBrowserWindowOpenRequests();
const agentNavigationInbox = new InternalNavigationInbox<PaseoInternalLinkTarget>();

// A second-instance launch can arrive before the packaged protocol handler,
// IPC handlers, and first window exist. Wait for full bootstrap, not just
// app.whenReady(), before delivering navigation to the renderer.
let resolveBootstrapComplete: () => void;
const bootstrapComplete = new Promise<void>((resolve) => {
  resolveBootstrapComplete = resolve;
});
let bootstrapIsComplete = false;

// For test builds, use the same PASEO_HOME as production so that workspaces,
// providers, assistants, channels, and agent config are shared (no duplicate
// configuration needed). Electron renderer data is isolated so persisted
// production hosts, caches, and navigation state cannot leak into the test app.
// The daemon home and endpoint are shared so the test app observes the same
// process recorded in ~/.paseo/paseo.pid. A different endpoint may only be
// requested explicitly for an intentionally isolated test environment.
if (IS_TEST_BUILD) {
  const testListen = process.env.PASEO_TEST_LISTEN?.trim();
  if (!process.env.PASEO_LISTEN && testListen) {
    process.env.PASEO_LISTEN = testListen;
  }
  log.info("[test-build] shared daemon home and endpoint", {
    paseoHome: process.env.PASEO_HOME ?? "~/.paseo",
    paseoListen: process.env.PASEO_LISTEN ?? "daemon default",
    userData: app.getPath("userData"),
    execPath: process.execPath,
  });
}

interface AttachedBrowserInput {
  partition: string;
  serverId: string;
  browserId: string;
  workspaceId: string;
  webContentsId: number;
}

function readAttachedBrowserInput(input: unknown): AttachedBrowserInput | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (
    typeof record.partition !== "string" ||
    (!parseBrowserPartition(record.partition) &&
      managedBrowserProfileSlug(record.partition) === null)
  )
    return null;
  if (typeof record.serverId !== "string" || !record.serverId.trim()) return null;
  if (typeof record.browserId !== "string" || record.browserId.trim().length === 0) {
    return null;
  }
  if (typeof record.workspaceId !== "string" || record.workspaceId.trim().length === 0) {
    return null;
  }
  if (
    typeof record.webContentsId !== "number" ||
    !Number.isInteger(record.webContentsId) ||
    record.webContentsId <= 0
  ) {
    return null;
  }
  return {
    partition: record.partition,
    serverId: record.serverId.trim(),
    browserId: record.browserId.trim(),
    workspaceId: record.workspaceId.trim(),
    webContentsId: record.webContentsId,
  };
}

function readActiveBrowserInput(
  input: unknown,
): { serverId: string; workspaceId: string; browserId: string | null } | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (typeof record.serverId !== "string" || !record.serverId.trim()) return null;
  if (typeof record.workspaceId !== "string" || record.workspaceId.trim().length === 0) {
    return null;
  }
  const browserId = typeof record.browserId === "string" ? record.browserId.trim() : null;
  return {
    serverId: record.serverId.trim(),
    workspaceId: record.workspaceId.trim(),
    browserId: browserId || null,
  };
}

const desktopAttachments = createDesktopAttachmentManager();
const browserKeyboard = new BrowserKeyboard(getPaseoBrowserWebviewRegistry());
browserKeyboard.registerIpc();
const browserEgress = new BrowserEgressSessions({
  app,
  fromPartition: (partition, options) => session.fromPartition(partition, options),
  resolveLocalDaemon: resolveDesktopDaemonStatus,
});
const browserProxy = createElectronBrowserProxyController({
  readLocalCredential: readDesktopManagedLocalCredential,
});
const externalProtocolPolicy = createExternalProtocolPolicy({
  userDataPath: app.getPath("userData"),
  prompt: showExternalProtocolPrompt,
  onStorageError: (error) => log.warn("[external-protocol] storage failed", error),
});
const externalUrlOpener = createExternalUrlOpener({
  openExternal: shell.openExternal,
  openInternal: (target, options) =>
    desktopWindowOwner.openOrFocusNavigation(target, {
      preferredWindow: options?.parentWindow ? ownedDesktopWindow(options.parentWindow) : null,
    }),
  policy: externalProtocolPolicy,
  trustedOrigin: resolveAppTrustedOrigin({
    isPackaged: app.isPackaged,
    appScheme: APP_SCHEME,
    devServerUrl: DEV_SERVER_URL,
  }),
});

function showBrowserWebviewContextMenu(
  win: BrowserWindow,
  contents: Electron.WebContents,
  params: Electron.ContextMenuParams,
): void {
  const menu = Menu.buildFromTemplate([
    ...buildStandardContextMenuItems(contents, params),
    ...(app.isPackaged
      ? []
      : [
          { type: "separator" as const },
          {
            label: "Inspect Element",
            click: () => {
              log.info("[browser-devtools] inspect-element.request", {
                webContentsId: contents.id,
                browserId: getPaseoBrowserIdForWebContents(contents),
                x: params.x,
                y: params.y,
                isDevToolsOpened: contents.isDevToolsOpened(),
              });
              contents.openDevTools({ mode: "detach" });
              contents.inspectElement(params.x, params.y);
              log.info("[browser-devtools] inspect-element.done", {
                webContentsId: contents.id,
                isDevToolsOpened: contents.isDevToolsOpened(),
              });
            },
          },
        ]),
  ]);
  menu.popup({ window: win });
}

function getBrowserPopupWindowOptions(
  mainWindow: BrowserWindow,
  browserSession: Electron.Session,
): Electron.BrowserWindowConstructorOptions {
  return {
    parent: mainWindow,
    show: true,
    autoHideMenuBar: true,
    webPreferences: buildBrowserPopupWebPreferences(browserSession),
  };
}

function installBrowserWindowOpenHandler(input: {
  contents: Electron.WebContents;
  sourceContents: Electron.WebContents;
  mainWindow: BrowserWindow;
}): void {
  const { contents, sourceContents, mainWindow } = input;

  contents.setWindowOpenHandler(({ url, disposition, frameName, features, postBody }) => {
    const decision = decideBrowserWindowOpenRequest({
      url,
      disposition,
      frameName,
      features,
      hasPostBody: postBody !== undefined && postBody !== null,
    });

    if (decision.kind === "deny") {
      return { action: "deny" };
    }
    if (decision.kind === "popup") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: getBrowserPopupWindowOptions(mainWindow, contents.session),
      };
    }

    const sourceBrowserId = getPaseoBrowserIdForWebContents(sourceContents);
    if (sourceBrowserId) {
      mainWindow.webContents.send(BROWSER_NEW_TAB_REQUEST_EVENT, {
        sourceBrowserId,
        url: decision.url,
      });
    } else {
      pendingBrowserWindowOpenRequests.add(sourceContents.id, decision.url);
    }
    return { action: "deny" };
  });

  contents.on("did-create-window", (popupWindow) => {
    const popupContents = popupWindow.webContents;
    popupContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    registerBrowserWebviewNavigationGuards(popupContents);
    popupContents.on("context-menu", (_event, params) => {
      showBrowserWebviewContextMenu(popupWindow, popupContents, params);
    });
    installBrowserWindowOpenHandler({
      contents: popupContents,
      sourceContents,
      mainWindow,
    });
  });
}

// In dev mode, detect git worktrees and isolate each instance so multiple
// Electron windows can run side-by-side (separate userData = separate lock).
let devWorktreeName: string | null = null;
if (forcedUserDataDir) {
  log.info("[dev-user-data] forced userData dir:", forcedUserDataDir);
} else if (!app.isPackaged) {
  try {
    const topLevel = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf-8",
      timeout: 3000,
      windowsHide: true,
    }).trim();
    devWorktreeName = path.basename(topLevel);
    // Main checkout (e.g. "paseo") gets default userData — only worktrees diverge.
    const commonDir = path.resolve(
      topLevel,
      execFileSync("git", ["rev-parse", "--git-common-dir"], {
        cwd: topLevel,
        encoding: "utf-8",
        timeout: 3000,
        windowsHide: true,
      }).trim(),
    );
    const isWorktree = path.resolve(topLevel, ".git") !== commonDir;
    if (isWorktree) {
      app.setPath("userData", path.join(app.getPath("appData"), `Paseo-${devWorktreeName}`));
      log.info("[worktree] isolated userData for worktree:", devWorktreeName);
    } else {
      devWorktreeName = null;
    }
  } catch {
    devWorktreeName = null;
  }
}

// AppImage runtimes mount the app from /tmp under the user's UID, so the SUID
// chrome-sandbox helper we ship in .deb/.rpm cannot work there. Disable the
// sandbox only in that case; .deb/.rpm keep the sandbox on, matching VS Code.
if (process.platform === "linux" && process.env.APPIMAGE) {
  app.commandLine.appendSwitch("no-sandbox");
}

// Allow users to pass Chromium flags via PASEO_ELECTRON_FLAGS for debugging
// rendering issues (e.g. "--disable-gpu --ozone-platform=x11").
// Must run before app.whenReady().
const electronFlags = process.env.PASEO_ELECTRON_FLAGS?.trim();
if (electronFlags) {
  for (const token of electronFlags.split(/\s+/)) {
    const [key, ...rest] = token.replace(/^--/, "").split("=");
    app.commandLine.appendSwitch(key, rest.join("=") || undefined);
  }
  log.info("[electron-flags]", electronFlags);
}
app.commandLine.appendSwitch("disable-quic");
app.commandLine.appendSwitch("force-webrtc-ip-handling-policy", "disable_non_proxied_udp");

let pendingOpenProjectPath = parseOpenProjectPathFromArgv({
  argv: process.argv,
  isDefaultApp: process.defaultApp,
});
let pendingAgentNavigation = parseInternalLinkFromArgv(process.argv);

// Each window pulls its own pending open-project path on mount, keyed by
// webContents id, so deep-linked windows (second-instance launches, the
// in-app "Open in new window" action) land on the right project without
// racing a global.

ipcMain.on("paseo:get-device-name", (event) => {
  event.returnValue = getSystemHostname();
});
registerSystemClockHandlers(ipcMain, {
  platform: process.platform,
  getSystemLocale: () => app.getSystemLocale(),
  getUserDefault: (key, type) => systemPreferences.getUserDefault(key, type),
});

if (PASEO_DEBUG) {
  log.info("[open-project] argv:", process.argv);
  log.info("[open-project] isDefaultApp:", process.defaultApp);
  log.info("[open-project] pendingOpenProjectPath:", pendingOpenProjectPath);
}

// The renderer pulls the pending path on mount via IPC — this avoids
// a race where the push event arrives before React registers its listener.
ipcMain.handle("paseo:get-pending-open-project", (event) => {
  const webContentsId = event.sender.id;
  const result = desktopWindowOwner.takePendingProject(webContentsId);
  log.info("[open-project] renderer requested pending path:", {
    webContentsId,
    pendingPath: result,
  });
  return result;
});

ipcMain.handle("paseo:agent-navigation:ready", (event) => {
  return agentNavigationInbox.windowReady(event.sender.id);
});

function normalizeBrowserCaptureRect(
  rect: unknown,
): { x: number; y: number; width: number; height: number } | null {
  if (!rect || typeof rect !== "object") {
    return null;
  }
  const candidate = rect as Record<string, unknown>;
  const x = candidate.x;
  const y = candidate.y;
  const width = candidate.width;
  const height = candidate.height;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return {
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    width: Math.round(width),
    height: Math.round(height),
  };
}

ipcMain.handle("paseo:browser:prepare-egress", (event, input: unknown) => {
  const record = input as Record<string, unknown> | null;
  const { browserId, workspaceId, serverId, partition } = record ?? {};
  if (
    event.senderFrame !== event.sender.mainFrame ||
    typeof browserId !== "string" ||
    !browserId.trim() ||
    browserId.length > 512 ||
    typeof workspaceId !== "string" ||
    !workspaceId.trim() ||
    workspaceId.length > 512 ||
    typeof serverId !== "string" ||
    !serverId.trim() ||
    serverId.length > 512 ||
    (partition !== undefined && !parseBrowserPartition(partition))
  ) {
    throw new Error("Invalid browser workspace identity");
  }
  return browserEgress.prepare(event.sender, {
    browserId,
    workspaceId,
    serverId,
    partition: partition as string | undefined,
  });
});

ipcMain.handle("paseo:browser:register-attached", (event, rawInput: unknown) => {
  const input = readAttachedBrowserInput(rawInput);
  if (!input) {
    throw new Error("Invalid attached browser registration");
  }
  const profileSession = browserEgress.getRegisteredSession(event.sender.id, input);
  if (input.partition.startsWith("persist:paseo-browser-managed-") && !profileSession)
    throw new Error("Browser workspace egress is unavailable");
  const registered = registerAttachedPaseoBrowser({
    ...input,
    sender: event.sender,
    managedSession: profileSession ?? undefined,
    sessionFromPartition: (partition) => session.fromPartition(partition),
    isAllowedHostSession: (candidate) => browserProxy.manager.isProxiedSession(candidate),
    findWebContents: (webContentsId) => webContents.fromId(webContentsId) ?? null,
  });
  if (!registered) {
    throw new Error("Attached browser registration was rejected");
  }
  const guest = webContents.fromId(input.webContentsId);
  if (!guest) {
    throw new Error("Attached browser guest disappeared after registration");
  }
  browserKeyboard.attach({ contents: guest, hostContents: event.sender });
  log.info("[browser-webview] registered", {
    browserId: input.browserId,
    webContentsId: input.webContentsId,
    registeredBrowserIds: listRegisteredPaseoBrowserIds(),
  });
  for (const url of pendingBrowserWindowOpenRequests.take(input.webContentsId)) {
    event.sender.send(BROWSER_NEW_TAB_REQUEST_EVENT, {
      sourceBrowserId: input.browserId,
      url,
    });
  }
});

ipcMain.handle("paseo:browser:unregister-workspace-browser", async (event, browserId: unknown) => {
  if (typeof browserId === "string" && browserId.trim().length > 0) {
    const normalizedBrowserId = browserId.trim();
    browserEgress.release(event.sender.id, normalizedBrowserId);
    const hasOtherHost = getPaseoBrowserWebviewRegistry().hasBrowserInOtherHostWindow(
      event.sender.id,
      normalizedBrowserId,
    );
    unregisterPaseoBrowserFromHost(event.sender.id, normalizedBrowserId);
    // COMPAT(browserProfile): added in v0.1.108; remove after 2027-01-15.
    const legacyProfile = hasOtherHost
      ? null
      : getLegacyPaseoBrowserProfileSession(
          session,
          normalizedBrowserId,
          await listBrowserPartitionDirectories(app.getPath("userData")),
        );
    if (legacyProfile) {
      try {
        await clearPaseoBrowserProfile({
          profileSessions: [legacyProfile],
          listGuests: () => [],
          logReloadError: () => {},
        });
      } catch (error) {
        log.warn("[browser-profile] failed to clear legacy tab profile", {
          browserId: normalizedBrowserId,
          error,
        });
      }
    }
  }
});

ipcMain.handle("paseo:browser:set-workspace-active-browser", (event, rawInput: unknown) => {
  const input = readActiveBrowserInput(rawInput);
  if (input) {
    setWorkspaceActivePaseoBrowserId({ ...input, hostWebContentsId: event.sender.id });
  }
});

const profileCatalog = createBrowserProfileCatalog(app.getPath("userData"));
ipcMain.handle("paseo:browser:list-profiles", () => profileCatalog.list());
ipcMain.handle("paseo:browser:create-profile", (_event, input: unknown) =>
  profileCatalog.create(input),
);
ipcMain.handle("paseo:browser:rename-profile", (_event, input: unknown) =>
  profileCatalog.rename(input),
);
ipcMain.handle("paseo:browser:remove-profile", async (_event, input: unknown) => {
  const slug =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as { slug?: unknown }).slug
      : undefined;
  if (slug === "default") return { ok: false, code: "reserved" } as const;
  if (typeof slug !== "string" || !isNamedBrowserProfileSlug(slug))
    return { ok: false, code: "invalid" } as const;
  const removed = await profileCatalog.remove({ slug });
  if (!removed.ok) return removed;
  const userData = app.getPath("userData");
  const directories = await listBrowserPartitionDirectories(userData);
  const profileSessions = [
    ...new Set([
      ...getPaseoBrowserProfileSessions(session, directories, {
        slug,
        hostPartitions: browserProxy.manager.listKnownPartitions(),
      }),
      ...browserEgress.listSessions(slug, directories),
    ]),
  ];
  browserEgress.releaseProfile(slug);
  browserProxy.manager.releaseProfile(slug);
  for (const guest of listPaseoBrowserProfileGuests({
    profileSessions,
    webContents: webContents.getAllWebContents(),
  })) {
    getPaseoBrowserWebviewRegistry().unregisterWebContents(guest.id);
    try {
      guest.close({ waitForBeforeUnload: false });
    } catch (error) {
      log.warn("[browser-profile] failed to close removed profile guest", { slug, error });
    }
  }
  try {
    await clearPaseoBrowserProfile({
      profileSessions,
      listGuests: () => [],
      logReloadError: () => {},
    });
    for (const profile of profileSessions) profile.flushStorageData();
    await deleteBrowserProfilePartitionDirectories(userData, slug);
    await deleteManagedBrowserProfilePartitions(userData, slug);
  } catch (error) {
    log.warn("[browser-profile] failed to clear removed profile", { slug, error });
  }
  return { ok: true } as const;
});

ipcMain.handle("paseo:browser:focus", (event, browserId: unknown): boolean => {
  if (typeof browserId !== "string" || browserId.trim().length === 0) {
    return false;
  }
  const contents = getPaseoBrowserWebContentsForHostWindow(browserId, event.sender.id);
  if (!contents) {
    return false;
  }
  contents.focus();
  return true;
});

ipcMain.handle("paseo:browser:open-devtools", (event, browserId: unknown) => {
  if (typeof browserId !== "string" || browserId.trim().length === 0) {
    const result = {
      ok: false,
      reason: "invalid-browser-id",
      browserId,
      registeredBrowserIds: listRegisteredPaseoBrowserIds(),
    };
    log.warn("[browser-devtools] open-devtools.invalid", result);
    return result;
  }
  const contents = getPaseoBrowserWebContentsForHostWindow(browserId, event.sender.id);
  if (!contents) {
    const result = {
      ok: false,
      reason: "browser-webcontents-not-found",
      browserId,
      registeredBrowserIds: listRegisteredPaseoBrowserIds(),
    };
    log.warn("[browser-devtools] open-devtools.not-found", result);
    return result;
  }
  log.info("[browser-devtools] open-devtools.request", {
    browserId,
    webContentsId: contents.id,
    isDestroyed: contents.isDestroyed(),
    isDevToolsOpened: contents.isDevToolsOpened(),
    registeredBrowserIds: listRegisteredPaseoBrowserIds(),
  });
  contents.openDevTools({ mode: "detach" });
  const result = {
    ok: true,
    reason: "opened",
    browserId,
    webContentsId: contents.id,
    isDevToolsOpened: contents.isDevToolsOpened(),
  };
  log.info("[browser-devtools] open-devtools.done", result);
  return result;
});

ipcMain.handle("paseo:browser:clear-profile", async (_event, input: unknown) => {
  const slug =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as { slug?: unknown }).slug
      : undefined;
  if (
    slug !== undefined &&
    (typeof slug !== "string" || (slug !== "default" && !isNamedBrowserProfileSlug(slug)))
  )
    throw new Error("Invalid browser profile");
  const directories = await listBrowserPartitionDirectories(app.getPath("userData"));
  const managedSessions = browserEgress.listSessions(slug, directories);
  const profileSessions = getPaseoBrowserProfileSessions(session, directories, {
    slug,
    hostPartitions: browserProxy.manager.listKnownPartitions(),
    liveSessions: managedSessions,
  });
  const sessions = [...new Set([...profileSessions, ...managedSessions])];
  await clearPaseoBrowserProfile({
    profileSessions: sessions,
    listGuests: () =>
      listPaseoBrowserProfileGuests({
        profileSessions: sessions,
        webContents: webContents.getAllWebContents(),
      }),
    logReloadError: (webContentsId, error) => {
      log.warn("[browser-profile] failed to reload guest", { webContentsId, error });
    },
  });
});

ipcMain.handle(
  "paseo:browser:capture-element",
  async (event, browserId: unknown, rect: unknown) => {
    if (typeof browserId !== "string" || browserId.trim().length === 0) {
      return null;
    }
    const contents = getPaseoBrowserWebContentsForHostWindow(browserId, event.sender.id);
    if (!contents || contents.isDestroyed()) {
      return null;
    }
    const captureRect = normalizeBrowserCaptureRect(rect);
    if (!captureRect) {
      return null;
    }
    try {
      // capturePage expects an integer rect in CSS pixels relative to the
      // guest viewport, which matches getBoundingClientRect() on the page.
      const image = await contents.capturePage(captureRect);
      if (image.isEmpty()) {
        return null;
      }
      return image.toDataURL();
    } catch (error) {
      log.warn("[browser-capture] capture-element.failed", {
        browserId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  },
);

ipcMain.handle("paseo:browser:copy-element", async (_event, payload: unknown): Promise<boolean> => {
  if (!payload || typeof payload !== "object") {
    return false;
  }
  const { text, imageDataUrl } = payload as { text?: unknown; imageDataUrl?: unknown };
  const copyText = typeof text === "string" && text.length > 0 ? text : null;

  // Resolve the image first so we can write the clipboard exactly once and
  // avoid flashing an intermediate text-only state.
  let image: Electron.NativeImage | null = null;
  if (typeof imageDataUrl === "string" && imageDataUrl.startsWith("data:image")) {
    try {
      const candidate = nativeImage.createFromDataURL(imageDataUrl);
      if (!candidate.isEmpty()) {
        image = candidate;
      }
    } catch (error) {
      log.warn("[browser-capture] copy-element.image-failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Writing from the main process avoids the renderer's navigator.clipboard
  // NotAllowedError, which fires when focus is inside the guest <webview>.
  const items: Record<string, Blob> = {};
  if (copyText) items["text/plain"] = new Blob([copyText], { type: "text/plain" });
  if (image) items["image/png"] = new Blob([Uint8Array.from(image.toPNG())], { type: "image/png" });
  if (Object.keys(items).length > 0) {
    await clipboard.write([new ClipboardItem(items)]);
    return true;
  }
  return false;
});

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

// ---------------------------------------------------------------------------
// Window creation
// ---------------------------------------------------------------------------

function getPreloadPath(): string {
  return path.join(__dirname, "preload.js");
}

function getBrowserKeyboardPreloadPath(): string {
  return path.join(__dirname, "features", "browser-keyboard", "guest-preload.js");
}

function getAppDistDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app-dist");
  }

  return path.resolve(__dirname, "../../app/dist");
}

function getWindowIconCandidates(): string[] {
  if (app.isPackaged) {
    if (process.platform === "win32") {
      return [
        path.join(process.resourcesPath, "icon.ico"),
        path.join(process.resourcesPath, "icon.png"),
      ];
    }
    return [path.join(process.resourcesPath, "icon.png")];
  }
  if (process.platform === "win32") {
    return [
      path.resolve(__dirname, "../assets/icon.ico"),
      path.resolve(__dirname, "../assets/icon.png"),
    ];
  }
  return [path.resolve(__dirname, "../assets/icon.png")];
}

function getWindowIconPath(): string | null {
  const candidates = getWindowIconCandidates();
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

// Work areas with the primary display first, so window-state clamping treats
// it as the fallback. getAllDisplays() order is not guaranteed to lead with it.
function getWorkAreasPrimaryFirst(): Electron.Rectangle[] {
  const primary = screen.getPrimaryDisplay();
  const others = screen.getAllDisplays().filter((display) => display.id !== primary.id);
  return [primary, ...others].map((display) => display.workArea);
}

async function createWindow(
  options: {
    initialRoute?: string | null;
    restoreWindowState?: boolean;
    onCreated?: (webContentsId: number) => void;
    onClosed?: (webContentsId: number) => void;
  } = {},
): Promise<BrowserWindow> {
  const iconPath = getWindowIconPath();
  const systemTheme = resolveSystemWindowTheme();

  // Only the first window of a session restores and persists saved geometry.
  // Additional windows (⌘N, second-instance, "Open in new window") open at the
  // default size and let the OS cascade them, so they neither stack on top of
  // the restored window nor fight over the single window-state store.
  const restoreWindowState = options.restoreWindowState ?? false;
  const windowStateStore = restoreWindowState
    ? createWindowStateStore({ userDataPath: app.getPath("userData") })
    : null;
  const savedWindowState = windowStateStore ? await windowStateStore.load() : null;
  const restoredWindowState = savedWindowState
    ? clampWindowStateToWorkAreas(savedWindowState, getWorkAreasPrimaryFirst())
    : null;

  const title = devWorktreeName ? `${APP_NAME} (${devWorktreeName})` : APP_NAME;
  const mainWindow = new BrowserWindow({
    title,
    ...resolveWindowBounds(restoredWindowState),
    show: false,
    backgroundColor: getWindowBackgroundColor(systemTheme),
    ...(iconPath ? { icon: iconPath } : {}),
    ...getMainWindowChromeOptions({
      mode: DESKTOP_WINDOW_CHROME_MODE,
    }),
    webPreferences: {
      preload: getPreloadPath(),
      additionalArguments: [windowChromeModeArgument(DESKTOP_WINDOW_CHROME_MODE)],
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  setupWindowTitleManagement(mainWindow, title);

  const webContentsId = mainWindow.webContents.id;
  desktopAttachments.registerWindow(webContentsId);
  options.onCreated?.(webContentsId);
  mainWindow.webContents.on("did-start-navigation", (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) {
      agentNavigationInbox.windowLoading(webContentsId);
      desktopAttachments.windowLoading(webContentsId);
    }
  });
  mainWindow.webContents.once("destroyed", () => {
    desktopAttachments.unregisterWindow(webContentsId);
  });
  mainWindow.on("closed", () => {
    options.onClosed?.(webContentsId);
    agentNavigationInbox.removeWindow(webContentsId);
    desktopAttachments.unregisterWindow(webContentsId);
    unregisterPaseoBrowserHost(webContentsId);
    browserEgress.release(webContentsId);
    browserKeyboard.detachHost(webContentsId);
  });

  if (devWorktreeName) {
    app.dock?.setBadge(devWorktreeName);
  }

  if (restoredWindowState?.isMaximized) {
    mainWindow.maximize();
  }

  setupDarwinCompositorWatchdog(mainWindow);
  setupWindowResizeEvents(mainWindow);
  if (windowStateStore) {
    setupWindowStatePersistence(mainWindow, windowStateStore);
  }
  setupDefaultContextMenu(mainWindow, {
    onOpenLink: (url) => {
      void externalUrlOpener
        .open(url, { parentWindow: mainWindow })
        .catch((error) => log.warn("[window] link failed", error));
    },
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    externalUrlOpener.handleWillNavigate(
      event,
      url,
      (error) => log.warn("[window] navigation failed", error),
      { parentWindow: mainWindow },
    );
  });
  mainWindow.webContents.setWindowOpenHandler((details) =>
    externalUrlOpener.handleWindowOpen(
      details,
      (error) => log.warn("[window] external link failed", error),
      { parentWindow: mainWindow },
    ),
  );
  mainWindow.webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) return;
    try {
      if (
        new URL(event.url).protocol === `${APP_SCHEME}:` ||
        new URL(event.url).protocol === "file:"
      )
        event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    if (
      !isPaseoBrowserWebviewAttach({
        ...params,
        isAllowedManagedPartition: (partition) => browserEgress.canAttach(webContentsId, partition),
        isAllowedHostPartition: (partition) =>
          browserProxy.manager.isAllowedHostPartition(partition),
      })
    ) {
      event.preventDefault();
      return;
    }
    webPreferences.nodeIntegration = false;
    // The sandboxed keyboard preload must run in every frame so focused iframes keep
    // the same page-first shortcut boundary. Node integration remains disabled.
    webPreferences.nodeIntegrationInSubFrames = true;
    webPreferences.nodeIntegrationInWorker = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.webviewTag = false;
    webPreferences.allowRunningInsecureContent = false;
    delete webPreferences.preload;
    delete params.preload;
    delete (webPreferences as { preloadURL?: string }).preloadURL;
    delete (params as { preloadURL?: string }).preloadURL;
    webPreferences.preload = getBrowserKeyboardPreloadPath();
  });
  mainWindow.webContents.on("did-attach-webview", (_event, contents) => {
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    installBrowserWebviewSessionPermissions(contents.session);
    applyProxiedWebContentsPolicy(contents, browserProxy.manager);
    preparePaseoBrowserWebContents(contents);
    contents.once("destroyed", () => {
      pendingBrowserWindowOpenRequests.delete(contents.id);
    });
    installBrowserWindowOpenHandler({
      contents,
      sourceContents: contents,
      mainWindow,
    });
    contents.on("context-menu", (_contextMenuEvent, params) => {
      showBrowserWebviewContextMenu(mainWindow, contents, params);
    });
    registerBrowserWebviewNavigationGuards(contents);
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  if (!app.isPackaged) {
    const { loadReactDevTools } = await import("./features/react-devtools.js");
    await loadReactDevTools();
    const initialUrl = options.initialRoute
      ? new URL(options.initialRoute, `${DEV_SERVER_URL}/`).toString()
      : DEV_SERVER_URL;
    await mainWindow.loadURL(initialUrl);
    return mainWindow;
  }

  await mainWindow.loadURL(`${APP_SCHEME}://app${options.initialRoute ?? "/"}`);
  return mainWindow;
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------

function ownedDesktopWindow(win: BrowserWindow): OwnedDesktopWindow<PaseoInternalLinkTarget> {
  return {
    webContentsId: win.webContents.id,
    isDestroyed: () => win.isDestroyed(),
    isVisible: () => win.isVisible(),
    isMinimized: () => win.isMinimized(),
    restore: () => win.restore(),
    show: () => win.show(),
    focus: () => win.focus(),
    sendNavigation: (target) => win.webContents.send("paseo:event:open-agent", target),
  };
}

const desktopWindowOwner = createDesktopWindowOwner<PaseoInternalLinkTarget>({
  create: async (input) => ownedDesktopWindow(await createWindow(input)),
  windows: () =>
    BrowserWindow.getAllWindows()
      .filter((win) => !win.isDestroyed())
      .map(ownedDesktopWindow),
  focusedWindow: () => {
    const win = BrowserWindow.getFocusedWindow();
    return win ? ownedDesktopWindow(win) : null;
  },
  navigationRoute: buildInternalLinkRoute,
  deliverNavigation: (id, target) => agentNavigationInbox.deliverOrQueue(id, target),
});

function focusExistingWindowOnAgent(target: PaseoInternalLinkTarget): void {
  void desktopWindowOwner
    .openOrFocusNavigation(target)
    .catch((error) => log.error("[window] failed to deliver internal link", error));
}

function receiveAgentDeepLink(input: string): void {
  const target = parseInternalLink(input);
  if (!target) {
    return;
  }

  if (bootstrapIsComplete) {
    focusExistingWindowOnAgent(target);
    return;
  }

  pendingAgentNavigation = target;
  void bootstrapComplete.then(() => {
    if (pendingAgentNavigation !== target) {
      return undefined;
    }
    pendingAgentNavigation = null;
    focusExistingWindowOnAgent(target);
    return undefined;
  });
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  receiveAgentDeepLink(url);
});

function setupSingleInstanceLock(): boolean {
  if (DISABLE_SINGLE_INSTANCE_LOCK) {
    log.info("[single-instance] disabled by PASEO_DISABLE_SINGLE_INSTANCE_LOCK");
    return true;
  }

  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
    return false;
  }

  app.on("second-instance", (_event, commandLine) => {
    if (isInternalArkLaunchRequest(commandLine)) {
      log.warn("[ark-launch] ignored internal launcher request received by desktop");
      return;
    }
    const agentTarget = parseInternalLinkFromArgv(commandLine);
    if (agentTarget) {
      void bootstrapComplete.then(() => focusExistingWindowOnAgent(agentTarget));
      return;
    }

    log.info("[open-project] second-instance commandLine:", commandLine);
    const openProjectPath = parseOpenProjectPathFromArgv({
      argv: commandLine,
      isDefaultApp: false,
    });
    log.info("[open-project] second-instance openProjectPath:", openProjectPath);
    // Relaunching the app (CLI `paseo [path]`, double-click, etc.) opens a new
    // window rather than focusing the existing one. Wait for bootstrap (not just
    // app.whenReady) so the protocol + IPC handlers exist before the window loads.
    void bootstrapComplete
      .then(() => desktopWindowOwner.openAdditional({ pendingProjectPath: openProjectPath }))
      .catch((error) => {
        log.error("[window] failed to create window from second-instance", error);
      });
  });

  return true;
}

async function runCliPassthroughIfRequested(): Promise<boolean> {
  const cliArgs = parsePassthroughCliArgsFromArgv(process.argv);
  if (!cliArgs) {
    return false;
  }

  try {
    const exitCode = await runPassthroughCli(cliArgs);
    app.exit(exitCode);
  } catch (error) {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`${message}\n`);
    app.exit(1);
  }

  return true;
}

async function bootstrap(): Promise<void> {
  if (!setupSingleInstanceLock()) {
    return;
  }

  await app.whenReady();

  const appDistDir = getAppDistDir();
  protocol.handle(APP_SCHEME, (request) => {
    const { pathname, search, hash } = new URL(request.url);
    const decodedPath = decodeURIComponent(pathname);

    // Chromium can occasionally request the exported entrypoint directly.
    // Canonicalize it back to the route URL so Expo Router sees `/`, not `/index.html`.
    if (decodedPath.endsWith("/index.html")) {
      const normalizedPath = decodedPath.slice(0, -"/index.html".length) || "/";
      return Response.redirect(`${APP_SCHEME}://app${normalizedPath}${search}${hash}`, 307);
    }

    const filePath = path.join(appDistDir, decodedPath);
    const relativePath = path.relative(appDistDir, filePath);

    if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      return new Response("Not found", { status: 404 });
    }

    // SPA fallback: serve index.html for routes without a file extension
    if (!relativePath || !path.extname(relativePath)) {
      return net.fetch(pathToFileURL(path.join(appDistDir, "index.html")).toString());
    }

    return net.fetch(pathToFileURL(filePath).toString());
  });

  applyNormalDockIcon();
  setupApplicationMenu({
    onNewWindow: () => {
      void desktopWindowOwner.openAdditional().catch((error) => {
        log.error("[window] failed to create window from menu", error);
      });
    },
    onRenameWindow: (win) => {
      win.webContents.send("paseo:event:rename-window", {});
    },
    onResetWindowName: (win) => {
      resetCustomWindowName(win);
    },
  });
  ensureNotificationCenterRegistration();
  registerDaemonManager({ attachments: desktopAttachments });
  registerWindowManager({ mode: DESKTOP_WINDOW_CHROME_MODE });
  registerCustomWindowManagement({ mode: DESKTOP_WINDOW_CHROME_MODE });
  registerDialogHandlers();
  registerNotificationHandlers();
  registerAppAttentionHandlers();
  registerIslandHandlers();
  ipcMain.handle("paseo:opener:openUrl", (event, value: unknown) =>
    externalUrlOpener.open(value, { parentWindow: BrowserWindow.fromWebContents(event.sender) }),
  );
  ipcMain.handle("paseo:external-protocols:list", () =>
    externalProtocolPolicy.listAllowedProtocols(),
  );
  ipcMain.handle("paseo:external-protocols:reset", () =>
    externalProtocolPolicy.resetAllowedProtocols(),
  );
  installAppSessionPermissions(session.defaultSession, {
    trustedOrigin: resolveAppTrustedOrigin({
      isPackaged: app.isPackaged,
      appScheme: APP_SCHEME,
      devServerUrl: DEV_SERVER_URL,
    }),
    externalProtocolPolicy,
    resolveParentWindow: (contents) => BrowserWindow.fromWebContents(contents),
  });
  browserProxy.registerIpc();
  const profiles = await profileCatalog.list();
  await pruneOrphanedBrowserProfilePartitions(
    app.getPath("userData"),
    new Set(profiles.map((profile) => profile.slug)),
  );
  registerEditorTargetHandlers();
  registerBrowserAutomationIpc({
    sessionIsLive: ({ hostId, browserId, contents }) => {
      const scope = getPaseoBrowserScope(browserId);
      const workspaceId = scope?.workspaceId;
      return Boolean(
        workspaceId &&
        contents.session ===
          browserEgress.getRegisteredSession(hostId, {
            browserId,
            workspaceId,
            serverId: scope!.serverId,
          }),
      );
    },
  });

  // In-app "Open in new window": opens a window that lands on the given project
  // via the same open-project flow as a CLI launch (no move, no ownership).
  ipcMain.handle("paseo:window:openNew", async (_event, options?: unknown) => {
    const request = parseOpenNewWindowRequest(options);
    await desktopWindowOwner.openAdditional({
      pendingProjectPath: request.pendingOpenProjectPath,
      initialRoute: request.initialRoute,
    });
  });

  // The first window of the session restores and persists saved geometry.
  const initialAgentNavigation = pendingAgentNavigation;
  pendingAgentNavigation = null;
  await desktopWindowOwner.openPrimary({
    initialRoute: initialAgentNavigation ? buildInternalLinkRoute(initialAgentNavigation) : null,
    pendingProjectPath: pendingOpenProjectPath,
  });
  pendingOpenProjectPath = null;

  // Protocol + IPC handlers and the first window now exist: release any
  // second-instance launches that arrived during cold start.
  bootstrapIsComplete = true;
  resolveBootstrapComplete();

  if (pendingAgentNavigation) {
    const target = pendingAgentNavigation;
    pendingAgentNavigation = null;
    focusExistingWindowOnAgent(target);
  }

  app.on("activate", async () => {
    await desktopWindowOwner.restoreWhenActivated();
  });
}

void runDesktopStartupForArgv(process.argv, {
  hasPendingGuiLaunchRequest: Boolean(pendingOpenProjectPath || pendingAgentNavigation),
  runCliPassthroughIfRequested,
  inheritLoginShellEnv,
  bootstrapGui: bootstrap,
}).catch((error) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});

function showDaemonShutdownDialog(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send("paseo:event:quitting", {});
  }
}

const quitLifecycle = createQuitLifecycle({
  app,
  closeTransportSessions: closeAllTransportSessions,
  stopDesktopManagedDaemonIfNeeded: () =>
    stopDesktopManagedDaemonOnQuitIfNeeded({
      settingsStore: getDesktopSettingsStore(),
      isDesktopManagedDaemonRunning: isDesktopManagedDaemonRunningSync,
      stopDaemon: () => stopDesktopDaemonViaCli("quit"),
      showShutdownFeedback: showDaemonShutdownDialog,
    }),
  installAppUpdateOnQuit: async (signal) => {
    const settings = await getDesktopSettingsStore().get();
    return installAppUpdateOnQuit({
      currentVersion: app.getVersion(),
      releaseChannel: settings.releaseChannel,
      signal,
    });
  },
  createUpdateDeadlineSignal: () => AbortSignal.timeout(UPDATE_QUIT_DEADLINE_MS),
  onStopError: (error) => {
    log.error("[desktop daemon] failed to stop managed daemon on quit", error);
  },
  onUpdateError: (error) => {
    log.error("[auto-updater] failed to validate downloaded update on quit", error);
  },
});

// electron-updater forwards this event through Electron's built-in autoUpdater.
electronAutoUpdater.on("before-quit-for-update", quitLifecycle.handleBeforeQuitForUpdate);
app.on("before-quit", quitLifecycle.handleBeforeQuit);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
