import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { app, ipcMain, powerMonitor } from "electron";
import log from "electron-log/main";
import {
  resolvePaseoHome,
  startDaemonInstance,
  DaemonInstanceError,
  stopDaemonInstance,
  readDaemonInstance,
  isSameDaemonInstance,
  readLocalCredentialForTarget,
  type DaemonInstance,
} from "@getpaseo/server/daemon-control";
import {
  createDesktopAttachmentManager,
  type DesktopAttachmentManager,
} from "../features/attachments.js";
import {
  checkForAppUpdate,
  downloadAndInstallUpdate,
  type AppUpdateCheckIntent,
  type AppReleaseChannel,
} from "../features/auto-updater.js";
import {
  getBundledCliShimPath,
  getCliInstallStatus,
  installCli,
  uninstallCli,
} from "../integrations/cli-install/index.js";
import {
  openLocalTransportSession,
  sendLocalTransportMessage,
  closeLocalTransportSession,
} from "./local-transport.js";
import { createNodeEntrypointInvocation, resolveDaemonRunnerEntrypoint } from "./runtime-paths.js";
import { readDesktopDaemonBuildId, writeDesktopDaemonBuildId } from "./desktop-build-marker.js";
import {
  ExternalCliCommandError,
  runExternalCliJsonCommand,
  runExternalCliTextCommand,
} from "./cli/external.js";
import {
  createDesktopSettingsCommandHandlers,
  type DesktopCommandHandler,
} from "../settings/desktop-settings-commands.js";
import type { DesktopSettings } from "../settings/desktop-settings.js";
import { getDesktopSettingsStore } from "../settings/desktop-settings-electron.js";
import { getExtendedDesktopSettingsStore } from "../settings/desktop-settings-extensions-electron.js";
import { isRunningUnderARM64Translation } from "../system/arm64-translation.js";
import { getDesktopAppLogs } from "../diagnostics/app-logs.js";
import { describeSandbox } from "../diagnostics/sandbox.js";
import { getDesktopUpdaterDiagnostics } from "../diagnostics/updater.js";
import {
  deleteLegacySkillSelection,
  readLegacySkillSelection,
} from "../integrations/legacy-skill-selection.js";
import { tailFile } from "../diagnostics/tail-file.js";

const DAEMON_LOG_FILENAME = "daemon.log";
let ownedLaunch: { home: string; instance: DaemonInstance } | null = null;

type DesktopDaemonState = "starting" | "running" | "stopped" | "errored";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toTrimmedString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}
const DESKTOP_DAEMON_STOP_REASON_VALUES = [
  "manual_ipc",
  "settings",
  "host_remove",
  "quit",
  "app_update",
  "version_mismatch",
  "restart",
] as const;
export type DesktopDaemonStopReason = (typeof DESKTOP_DAEMON_STOP_REASON_VALUES)[number];

const DESKTOP_DAEMON_STOP_REASONS = new Set<string>(DESKTOP_DAEMON_STOP_REASON_VALUES);
const DEFAULT_DESKTOP_DAEMON_STOP_REASON: DesktopDaemonStopReason = "manual_ipc";

export interface DesktopDaemonStatus {
  serverId: string;
  status: DesktopDaemonState;
  listen: string | null;
  hostname: string | null;
  pid: number | null;
  home: string;
  version: string | null;
  desktopManaged: boolean;
  ownedByDesktop: boolean;
  startedAt: string | null;
  error: string | null;
}

interface DesktopDaemonLogs {
  logPath: string;
  contents: string;
}

interface DesktopPairingOffer {
  relayEnabled: boolean;
  url: string | null;
  qr: string | null;
  offers: Array<{
    endpoint: string;
    useTls: boolean;
    pairingBaseUrl: string | null;
    url: string;
    qr: string | null;
  }>;
}

function parseReleaseChannel(
  args: Record<string, unknown> | undefined,
): AppReleaseChannel | undefined {
  if (args?.releaseChannel === "beta") {
    return "beta";
  }
  if (args?.releaseChannel === "stable") {
    return "stable";
  }
  return undefined;
}

function parseAppUpdateCheckIntent(
  args: Record<string, unknown> | undefined,
): AppUpdateCheckIntent {
  return args?.intent === "manual" ? "manual" : "automatic";
}

function parseDesktopDaemonStopReason(
  args: Record<string, unknown> | undefined,
): DesktopDaemonStopReason {
  const reason = args?.reason;
  if (typeof reason === "string" && DESKTOP_DAEMON_STOP_REASONS.has(reason)) {
    return reason as DesktopDaemonStopReason;
  }
  return DEFAULT_DESKTOP_DAEMON_STOP_REASON;
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function getPaseoHome(): string {
  return resolvePaseoHome(process.env);
}

export async function readDesktopManagedLocalCredential(listen: string): Promise<string | null> {
  const home = getPaseoHome();
  const instance = await readDaemonInstance(home);
  if (!instance?.desktopManaged) return null;
  return readLocalCredentialForTarget(home, listen);
}

function logFilePath(): string {
  return path.join(getPaseoHome(), DAEMON_LOG_FILENAME);
}

export function isDesktopManagedDaemonRunningSync(): boolean {
  try {
    if (!ownedLaunch || isRegularDesktopAppAttachedToTestDaemon()) return false;
    const raw = readFileSync(path.join(ownedLaunch.home, "paseo.pid"), "utf-8");
    const lock: unknown = JSON.parse(raw);
    return (
      isRecord(lock) &&
      lock.pid === ownedLaunch.instance.pid &&
      lock.startedAt === ownedLaunch.instance.startedAt &&
      isProcessRunning(ownedLaunch.instance.pid)
    );
  } catch {
    return false;
  }
}

export async function stopDesktopDaemonViaCli(
  reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
): Promise<void> {
  await stopDesktopDaemon(reason);
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}

function logDesktopDaemonLifecycle(message: string, details?: Record<string, unknown>): void {
  log.info("[desktop daemon]", message, {
    pid: process.pid,
    ...details,
  });
}

function resolveDesktopAppVersion(): string {
  if (app.isPackaged) {
    return app.getVersion();
  }

  try {
    const packageJsonPath = path.join(__dirname, "..", "..", "package.json");
    const pkg = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      version?: unknown;
    };
    if (typeof pkg.version === "string" && pkg.version.trim().length > 0) {
      return pkg.version.trim();
    }
  } catch {
    // Fall back to Electron's default version if the package metadata is unavailable.
  }

  return app.getVersion();
}

function resolveDesktopBuildId(): string | null {
  const resourcesPath =
    typeof process.resourcesPath === "string" && process.resourcesPath.trim().length > 0
      ? process.resourcesPath
      : null;
  const appAsarPath = resourcesPath ? path.join(resourcesPath, "app.asar") : null;
  const statParts = (() => {
    if (!appAsarPath) {
      return null;
    }
    try {
      const stat = statSync(appAsarPath);
      return `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    } catch {
      return null;
    }
  })();

  return [
    normalizeVersion(resolveDesktopAppVersion()) ?? "unknown-version",
    process.execPath,
    resourcesPath,
    statParts,
  ]
    .filter((part): part is string => Boolean(part))
    .join("|");
}

function readDesktopBuildIdFromPidLock(): string | null {
  return readDesktopDaemonBuildId(getPaseoHome());
}

function isTestDesktopBuild(): boolean {
  return path.basename(process.execPath).toLowerCase().includes("test");
}

function isTestDesktopBuildId(buildId: string): boolean {
  return buildId.toLowerCase().includes("test");
}

function isRegularDesktopAppAttachedToTestDaemon(): boolean {
  const daemonBuildId = readDesktopBuildIdFromPidLock();
  return Boolean(!isTestDesktopBuild() && daemonBuildId && isTestDesktopBuildId(daemonBuildId));
}

// ---------------------------------------------------------------------------
// Daemon lifecycle
// ---------------------------------------------------------------------------

function daemonPayloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" ? value : null;
}

function desktopDaemonStatusFromPayload(
  home: string,
  payload: Record<string, unknown>,
): DesktopDaemonStatus {
  const localDaemon = daemonPayloadString(payload, "localDaemon") ?? "stopped";
  const connectedDaemon = daemonPayloadString(payload, "connectedDaemon") ?? "not_probed";
  const hasRunningLocalProcess = localDaemon === "running";
  const hasLocalProcess =
    hasRunningLocalProcess || localDaemon === "unresponsive" || localDaemon === "not_ready";
  let status: DesktopDaemonState = "stopped";
  if (connectedDaemon === "reachable" || hasRunningLocalProcess) {
    status = "running";
  } else if (localDaemon === "unresponsive") {
    status = "errored";
  } else if (localDaemon === "not_ready") {
    status = "starting";
  }

  return {
    serverId: daemonPayloadString(payload, "serverId") ?? "",
    status,
    listen: daemonPayloadString(payload, "listen"),
    hostname: status === "running" ? daemonPayloadString(payload, "hostname") : null,
    pid: hasLocalProcess && typeof payload.pid === "number" ? payload.pid : null,
    home,
    version: daemonPayloadString(payload, "daemonVersion"),
    desktopManaged: payload.desktopManaged === true,
    startedAt: daemonPayloadString(payload, "startedAt"),
    ownedByDesktop: Boolean(
      ownedLaunch &&
      ownedLaunch.home === home &&
      payload.pid === ownedLaunch.instance.pid &&
      payload.startedAt === ownedLaunch.instance.startedAt,
    ),
    error: null,
  };
}

export async function resolveDesktopDaemonStatus(): Promise<DesktopDaemonStatus> {
  const home = getPaseoHome();

  try {
    if (!(await readDaemonInstance(home))) {
      return {
        serverId: "",
        status: "stopped",
        listen: null,
        hostname: null,
        pid: null,
        home,
        version: null,
        desktopManaged: false,
        ownedByDesktop: false,
        startedAt: null,
        error: null,
      };
    }
    const payload = (await runExternalCliJsonCommand([
      "daemon",
      "status",
      "--home",
      home,
      "--json",
    ])) as Record<string, unknown>;
    return desktopDaemonStatusFromPayload(home, payload);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logDesktopDaemonLifecycle("resolveStatus CLI command failed", { error: errorMessage });
    return {
      serverId: "",
      status: "errored",
      listen: null,
      hostname: null,
      pid: null,
      home,
      version: null,
      desktopManaged: false,
      ownedByDesktop: false,
      startedAt: null,
      error: errorMessage,
    };
  }
}

function normalizeVersion(version: string | null): string | null {
  const trimmed = version?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^v/i, "");
}

function shouldRestartForVersion(current: DesktopDaemonStatus): boolean {
  if (!current.desktopManaged) return false;
  const appVersion = normalizeVersion(resolveDesktopAppVersion());
  const daemonVersion = normalizeVersion(current.version);
  return Boolean(appVersion && daemonVersion && appVersion !== daemonVersion);
}

function shouldRestartForDesktopBuild(current: DesktopDaemonStatus): boolean {
  if (current.status !== "running" && current.status !== "errored") return false;
  if (!current.desktopManaged && !isTestDesktopBuild()) return false;
  const appBuildId = resolveDesktopBuildId();
  if (!appBuildId) return false;
  const daemonBuildId = readDesktopBuildIdFromPidLock();
  if (!daemonBuildId) {
    return isTestDesktopBuild();
  }
  if (!isTestDesktopBuild() && isTestDesktopBuildId(daemonBuildId)) {
    return false;
  }
  return daemonBuildId !== appBuildId;
}

function assertBuiltInDaemonManagementEnabled(settings: DesktopSettings): void {
  if (!settings.daemon.manageBuiltInDaemon) {
    throw new Error("Built-in daemon management is disabled.");
  }
}

async function startDaemon(): Promise<DesktopDaemonStatus> {
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());

  const current = await resolveDesktopDaemonStatus();
  logDesktopDaemonLifecycle("initial status check before start", {
    status: current.status,
    pid: current.pid,
    listen: current.listen,
    serverId: current.serverId || null,
    error: current.error,
    desktopManaged: current.desktopManaged,
  });
  if (current.status === "running" || current.status === "starting") {
    if (isRegularDesktopAppAttachedToTestDaemon()) {
      logDesktopDaemonLifecycle("regular desktop attached to test-build daemon", {
        daemonBuildId: readDesktopBuildIdFromPidLock(),
      });
      return current;
    }
    if (shouldRestartForVersion(current)) {
      logDesktopDaemonLifecycle("daemon version mismatch, restarting", {
        appVersion: normalizeVersion(resolveDesktopAppVersion()),
        daemonVersion: normalizeVersion(current.version),
      });
      await stopDesktopDaemon("version_mismatch");
    } else if (shouldRestartForDesktopBuild(current)) {
      logDesktopDaemonLifecycle("daemon build mismatch, restarting", {
        appBuildId: resolveDesktopBuildId(),
        daemonBuildId: readDesktopBuildIdFromPidLock(),
        desktopManaged: current.desktopManaged,
      });
      await stopDesktopDaemon("version_mismatch");
    } else {
      return current;
    }
  } else if (shouldRestartForDesktopBuild(current)) {
    logDesktopDaemonLifecycle("daemon build mismatch on errored daemon, force-stopping", {
      appBuildId: resolveDesktopBuildId(),
      daemonBuildId: readDesktopBuildIdFromPidLock(),
      desktopManaged: current.desktopManaged,
      status: current.status,
      pid: current.pid,
    });
    await stopDesktopDaemon("version_mismatch");
  }

  const daemonRunner = resolveDaemonRunnerEntrypoint();
  const invocation = createNodeEntrypointInvocation({
    entrypoint: daemonRunner,
    argvMode: "node-script",
    args: [],
    baseEnv: process.env,
  });

  logDesktopDaemonLifecycle("starting detached daemon", {
    appIsPackaged: app.isPackaged,
    daemonRunnerEntry: daemonRunner.entryPath,
    daemonRunnerExecArgv: daemonRunner.execArgv,
    command: invocation.command,
    args: invocation.args,
    electronRunAsNode: invocation.env.ELECTRON_RUN_AS_NODE ?? null,
    parentExecPath: process.execPath,
    parentElectronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
    electronVersion: process.versions.electron ?? null,
    nodeVersion: process.versions.node,
    platform: process.platform,
    arch: process.arch,
  });

  const desktopBuildId = resolveDesktopBuildId();
  const home = getPaseoHome();
  try {
    await startDaemonInstance({
      home,
      timeoutMs: 30_000,
      ...invocation,
      env: {
        ...invocation.env,
        PASEO_CLI: getBundledCliShimPath(),
        PASEO_WEB_UI_ENABLED: "false",
      },
      mode: "managed",
      desktopManaged: true,
      onAcquired: (instance) => {
        ownedLaunch = { home, instance };
      },
    });
  } catch (error) {
    if (!(error instanceof DaemonInstanceError && error.code === "DAEMON_NOT_READY")) throw error;
  }
  const running = await resolveDesktopDaemonStatus();
  const launched = ownedLaunch;
  if (desktopBuildId && launched?.home === home) {
    const instance = await readDaemonInstance(home);
    if (instance && isSameDaemonInstance(instance, launched.instance)) {
      writeDesktopDaemonBuildId(home, desktopBuildId);
    }
  }
  return running;
}

async function canReplaceDesktopDaemon(
  instance: DaemonInstance | null,
  reason: DesktopDaemonStopReason,
): Promise<boolean> {
  if (reason !== "app_update" && reason !== "version_mismatch") return false;
  const testBuildReplacement = reason === "version_mismatch" && isTestDesktopBuild();
  if (!instance || (instance.desktopManaged !== true && !testBuildReplacement)) return false;
  return (await getDesktopSettingsStore().get()).daemon.manageBuiltInDaemon;
}

function isConfirmedDaemonStop(
  instance: DaemonInstance | null,
  reason: DesktopDaemonStopReason,
  confirmedInstance: { pid: number; startedAt: string } | undefined,
): boolean {
  return Boolean(
    reason === "manual_ipc" &&
    confirmedInstance &&
    instance &&
    instance.pid === confirmedInstance.pid &&
    instance.startedAt === confirmedInstance.startedAt,
  );
}

export async function stopDesktopDaemon(
  reason: DesktopDaemonStopReason = DEFAULT_DESKTOP_DAEMON_STOP_REASON,
  confirmedInstance?: { pid: number; startedAt: string },
): Promise<DesktopDaemonStatus> {
  if (isRegularDesktopAppAttachedToTestDaemon()) {
    logDesktopDaemonLifecycle("regular desktop leaving test-build daemon running", {
      reason,
      daemonBuildId: readDesktopBuildIdFromPidLock(),
    });
    return resolveDesktopDaemonStatus();
  }
  const home = getPaseoHome();
  const instance = await readDaemonInstance(home);
  const launchedThisSession = Boolean(
    instance &&
    ownedLaunch &&
    ownedLaunch.home === home &&
    isSameDaemonInstance(instance, ownedLaunch.instance),
  );
  const replacement = await canReplaceDesktopDaemon(instance, reason);
  const explicit = isConfirmedDaemonStop(instance, reason, confirmedInstance);
  if (confirmedInstance && !explicit) {
    throw new Error(
      "Daemon changed since confirmation; inspect its current home and PID before stopping it.",
    );
  }
  if (!instance || (!launchedThisSession && !replacement && !explicit)) {
    return resolveDesktopDaemonStatus();
  }
  const keepTerminals = keepsTerminalsOnStop(reason, process.platform);
  logDesktopDaemonLifecycle("stopping captured supervisor", {
    reason,
    pid: instance.pid,
    owned: launchedThisSession || replacement,
    keepTerminals,
  });
  await stopCapturedDaemon({ home, instance, reason, keepTerminals });
  if (launchedThisSession) ownedLaunch = null;
  return resolveDesktopDaemonStatus();
}

export interface StopCapturedDaemonInput {
  home: string;
  instance: DaemonInstance;
  reason: DesktopDaemonStopReason;
  keepTerminals: boolean;
  stopInstance?: typeof stopDaemonInstance;
  runCliJson?: typeof runExternalCliJsonCommand;
  log?: typeof logDesktopDaemonLifecycle;
}

export async function stopCapturedDaemon(input: StopCapturedDaemonInput): Promise<void> {
  const stopInstance = input.stopInstance ?? stopDaemonInstance;
  const runCliJson = input.runCliJson ?? runExternalCliJsonCommand;
  const logLifecycle = input.log ?? logDesktopDaemonLifecycle;
  const stop = (keep: boolean) =>
    stopInstance(input.home, {
      instance: input.instance,
      timeoutMs: 15_000,
      keepTerminals: keep,
      requestShutdown: async (ready) => {
        await runCliJson([
          "daemon",
          "stop",
          "--host",
          ready.listen,
          ...(keep ? ["--keep-terminals"] : []),
          "--json",
        ]);
      },
    });
  try {
    await stop(input.keepTerminals);
  } catch (error) {
    if (
      !input.keepTerminals ||
      !(error instanceof ExternalCliCommandError) ||
      error.code !== "TERMINALS_KEEP_UNSUPPORTED"
    ) {
      throw error;
    }
    const version = typeof error.error?.version === "string" ? error.error.version : "unknown";
    logLifecycle(`daemon v${version} cannot keep terminals; stopping it and closing them`, {
      reason: input.reason,
      pid: input.instance.pid,
    });
    await stop(false);
  }
}

export function keepsTerminalsOnStop(
  reason: DesktopDaemonStopReason,
  platform: NodeJS.Platform,
): boolean {
  return platform !== "win32" && (reason === "app_update" || reason === "version_mismatch");
}

async function restartDaemon(): Promise<DesktopDaemonStatus> {
  assertBuiltInDaemonManagementEnabled(await getDesktopSettingsStore().get());
  if (isRegularDesktopAppAttachedToTestDaemon()) return resolveDesktopDaemonStatus();
  await runExternalCliJsonCommand(["daemon", "restart", "--home", getPaseoHome(), "--json"]);
  return resolveDesktopDaemonStatus();
}

function getDaemonLogs(): DesktopDaemonLogs {
  const logPath = logFilePath();
  return {
    logPath,
    contents: tailFile(logPath, 100),
  };
}

async function getCliDaemonStatus(): Promise<string> {
  return await runExternalCliTextCommand(["daemon", "status", "--home", getPaseoHome()]);
}

async function getDaemonPairing(): Promise<DesktopPairingOffer> {
  const status = await resolveDesktopDaemonStatus();
  if (status.status !== "running") {
    return {
      relayEnabled: false,
      url: null,
      qr: null,
      offers: [],
    };
  }

  const payload = await runExternalCliJsonCommand([
    "daemon",
    "pair",
    "--home",
    getPaseoHome(),
    "--json",
  ]);
  if (!isRecord(payload)) {
    throw new Error("Daemon pairing response was not an object.");
  }

  return {
    relayEnabled: payload.relayEnabled === true,
    url: toTrimmedString(payload.url),
    qr: toTrimmedString(payload.qr),
    offers: Array.isArray(payload.offers)
      ? payload.offers.flatMap((offer) => {
          if (!isRecord(offer)) return [];
          const endpoint = toTrimmedString(offer.endpoint);
          const url = toTrimmedString(offer.url);
          if (!endpoint || !url) return [];
          return [
            {
              endpoint,
              useTls: offer.useTls === true,
              pairingBaseUrl: toTrimmedString(offer.pairingBaseUrl),
              url,
              qr: toTrimmedString(offer.qr),
            },
          ];
        })
      : [],
  };
}

async function getLocalDaemonVersion(): Promise<{ version: string | null; error: string | null }> {
  const status = await resolveDesktopDaemonStatus();
  if (status.status !== "running") {
    return { version: null, error: "Daemon is not running." };
  }
  return {
    version: status.version,
    error: status.version ? null : "Running daemon did not report a version.",
  };
}

async function resolveRequestedReleaseChannel(
  args: Record<string, unknown> | undefined,
): Promise<AppReleaseChannel> {
  const explicit = parseReleaseChannel(args);
  if (explicit) return explicit;
  try {
    return (await getDesktopSettingsStore().get()).releaseChannel;
  } catch (error) {
    console.warn("[auto-updater] Failed to read release channel; defaulting to stable:", error);
    return "stable";
  }
}

// ---------------------------------------------------------------------------
// IPC registration
// ---------------------------------------------------------------------------

export function createDaemonCommandHandlers(options?: {
  attachments?: DesktopAttachmentManager;
}): Record<string, DesktopCommandHandler> {
  const attachments = options?.attachments ?? createDesktopAttachmentManager();
  return {
    ...createDesktopSettingsCommandHandlers({ settingsStore: getExtendedDesktopSettingsStore() }),
    desktop_get_runtime_info: () => ({
      appVersion: resolveDesktopAppVersion(),
      runningUnderARM64Translation: isRunningUnderARM64Translation(),
    }),
    desktop_daemon_status: () => resolveDesktopDaemonStatus(),
    desktop_local_credential: (args) =>
      typeof args?.listen === "string" ? readDesktopManagedLocalCredential(args.listen) : null,
    start_desktop_daemon: () => startDaemon(),
    stop_desktop_daemon: (args) =>
      stopDesktopDaemon(
        parseDesktopDaemonStopReason(args),
        typeof args?.pid === "number" && typeof args.startedAt === "string"
          ? { pid: args.pid, startedAt: args.startedAt }
          : undefined,
      ),
    restart_desktop_daemon: () => restartDaemon(),
    desktop_daemon_logs: () => getDaemonLogs(),
    desktop_daemon_pairing: () => getDaemonPairing(),
    desktop_app_logs: () => getDesktopAppLogs(),
    desktop_sandbox_diagnostics: () =>
      describeSandbox({
        disabled: app.commandLine.hasSwitch("no-sandbox"),
        launcherReason: process.env.PASEO_DESKTOP_SANDBOX_REASON,
      }),
    desktop_update_diagnostics: () => getDesktopUpdaterDiagnostics(),
    desktop_get_system_idle_time: () => powerMonitor.getSystemIdleTime() * 1000,
    cli_daemon_status: () => getCliDaemonStatus(),
    write_attachment_base64: (args, context) =>
      attachments.writeAttachmentBase64(args ?? {}, context?.senderWebContentsId),
    write_attachment_bytes: (args, context) =>
      attachments.writeAttachmentBytes(args ?? {}, context?.senderWebContentsId),
    copy_attachment_file: (args, context) =>
      attachments.copyAttachmentFileToManagedStorage(args ?? {}, context?.senderWebContentsId),
    read_file_base64: (args, context) =>
      attachments.readManagedFileBase64(args ?? {}, context?.senderWebContentsId),
    delete_attachment_file: (args, context) =>
      attachments.deleteManagedAttachmentFile(args ?? {}, context?.senderWebContentsId),
    garbage_collect_attachment_files: (args, context) =>
      attachments.garbageCollectManagedAttachmentFiles(args ?? {}, context?.senderWebContentsId),
    open_local_daemon_transport: async (args) => await openLocalTransportSession(args),
    send_local_daemon_transport_message: async (args) => {
      await sendLocalTransportMessage(
        args as { sessionId: string; text?: string; binaryBase64?: string },
      );
    },
    close_local_daemon_transport: (args) => {
      const sessionId =
        typeof args === "object" && args !== null && "sessionId" in args
          ? (args as { sessionId: string }).sessionId
          : "";
      if (sessionId) closeLocalTransportSession(sessionId);
    },
    check_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      return checkForAppUpdate({
        currentVersion,
        releaseChannel: await resolveRequestedReleaseChannel(args),
        intent: parseAppUpdateCheckIntent(args),
      });
    },
    install_app_update: async (args) => {
      const currentVersion = resolveDesktopAppVersion();
      return downloadAndInstallUpdate(
        { currentVersion, releaseChannel: await resolveRequestedReleaseChannel(args) },
        async () => {
          await stopDesktopDaemon("app_update");
        },
      );
    },
    get_local_daemon_version: () => getLocalDaemonVersion(),
    install_cli: () => installCli(),
    uninstall_cli: () => uninstallCli(),
    get_cli_install_status: () => getCliInstallStatus(),
    read_legacy_skill_selection: () => readLegacySkillSelection(),
    delete_legacy_skill_selection: () => deleteLegacySkillSelection(),
  };
}

export function registerDaemonManager(options?: { attachments?: DesktopAttachmentManager }): void {
  const handlers = createDaemonCommandHandlers(options);

  ipcMain.handle("paseo:invoke", async (event, command: string, args?: Record<string, unknown>) => {
    const handler = handlers[command];
    if (!handler) {
      throw new Error(`Unknown desktop command: ${command}`);
    }
    return await handler(args, { senderWebContentsId: event.sender.id });
  });
}
