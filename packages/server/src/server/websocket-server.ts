import type { PersonaParityRuntime } from "./persona-parity/runtime.js";
import { WebSocket, WebSocketServer } from "ws";
import {
  FrameTransport,
  FrameTransportProtocolError,
  type FrameCodec,
} from "@getpaseo/protocol/frame-transport";
import { createNodeDeflateRawCodec } from "@getpaseo/protocol/node-frame-codec";
import type { WorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
  type AgentMessageDelivery,
  type AgentMessageQueueStore,
} from "./agent/agent-messages/index.js";
import { createAgentQueueBackend, type AgentQueueBackend } from "./session/agent-queue-source.js";
import {
  sendPreparedPromptToAgent,
  waitForAgentRunStartWithTimeout,
  waitForQueuedRunStart,
} from "./agent/agent-prompt.js";
import { runQueuedProviderSwitch } from "./agent/provider-switch-turn.js";
import { loadAgentHistory } from "./agent/agent-loading.js";
import { MessageReceipts } from "./message-receipts/index.js";
import { CreationService } from "./creation/index.js";
import { WorkspaceArchiveOperations } from "./workspace-archive-operations.js";
import { WorkspaceSetupObservation } from "./workspace-setup-observation.js";
import type { TunnelManager } from "./tunnels/index.js";
import { NetworkTunnelService } from "./network-tunnel/index.js";
import { ConnectedHosts, DaemonLinkEndpoint, VirtualHostSocket } from "./connected-hosts/index.js";
import { createToolHosts } from "./agent/host-operations/index.js";
import {
  buildConnectedClientsSnapshot,
  createConnectedClientsNotifier,
  type ConnectedClientIdentity,
  type ConnectedClientRecord,
} from "./connected-clients.js";
import {
  OWNER_PERMISSIONS,
  permissionsForLegacyHubScopes,
  type DaemonPermission,
} from "./authorization/index.js";
import { resolveSessionAdmission } from "./session-admission-auth.js";
import { createHelperInstallService } from "./project-call-permissions/helper-install/runtime.js";
import { getUsageLedger } from "./usage/usage-runtime.js";
import { getModelApiRuntime } from "./model-api/model-api-runtime.js";
import { getExecutionProfileRuntime } from "./host-execution/execution-profile-runtime.js";
import { getExternalSessionRuntime } from "../terminal/external-session-runtime.js";
import {
  decodeHelperInstallFrame,
  HelperInstallOpcode,
} from "@getpaseo/protocol/security/helper-install-frames";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, Server as HTTPServer } from "http";
import { join } from "path";
import { hostname as getHostname, networkInterfaces } from "node:os";
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { KeyPair } from "@getpaseo/relay/e2ee";
import type { AgentManager, AgentMetricsSnapshot } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import type pino from "pino";
import type { ProjectRegistry, WorkspaceRegistry } from "./workspace-registry.js";
import type { ProjectUpdate } from "./workspace-reconciliation-service.js";
import type { ScheduleService } from "./schedule/service.js";
import type { WorkflowService } from "./workflow/service.js";
import type { LoopService } from "./loop-service.js";
import type { CheckoutDiffManager, CheckoutDiffMetrics } from "./checkout-diff-manager.js";
import type { DaemonConfigStore, MutableDaemonConfig } from "./daemon-config-store.js";
import {
  type ServerInfoStatusPayload,
  type DaemonClientAccessEntry,
  type SessionOutboundMessage,
  type WSHelloMessage,
  type WSHelloRejectedMessage,
  type KnownHelloRejectedReason,
  KNOWN_HELLO_REJECTED_REASONS,
  type WSTunnelHelloMessage,
  type ScriptStatusUpdateMessage,
  type WSInboundMessage,
  WSInboundMessageSchema,
  type ServerCapabilityState,
  type ServerCapabilities,
  type WSOutboundMessage,
  wrapSessionMessage,
} from "./messages.js";
import { asUint8Array, decodeBinaryFrame } from "@getpaseo/protocol/binary-frames/index";
import type { TerminalActivity } from "@getpaseo/protocol/terminal-activity";
import type { HostnamesConfig } from "./hostnames.js";
import { isHostnameAllowed } from "./hostnames.js";
import {
  Session,
  type SessionLifecycleIntent,
  type SessionOptions,
  type SessionRuntimeMetrics,
} from "./session.js";
import type { HubRelationshipManagement } from "./hub/relationship-controller.js";
import { WorkspaceSetupRuntime } from "./workspace-setup-runtime.js";
import type { HubExecutionAgents } from "./hub/daemon-executions.js";
import type { AgentProvider } from "./agent/agent-sdk-types.js";
import { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { attachMutableProviderConfigOwner } from "./agent/mutable-provider-config-owner.js";
import type {
  WorkspaceGitRuntimeSnapshot,
  WorkspaceGitService,
  WorkspaceGitServiceMetrics,
} from "./workspace-git-service.js";
import type { GitCommandRuntimeMetricsSnapshot } from "../utils/git-command-runtime-metrics.js";
import { snapshotGitCommandRuntimeMetrics } from "../utils/run-git-command.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import { deriveProjectSlug } from "./workspace-git-metadata.js";
import {
  createPushNotifications,
  type PushNotifications,
  type PushNotificationSender,
} from "./push/index.js";
import type { ScriptHealthState } from "./script-health-monitor.js";
import type { WorkspaceScriptRuntimeStore } from "./workspace-script-runtime-store.js";
import type { SpeechReadinessSnapshot, SpeechService } from "./speech/speech-runtime.js";
import type { VoiceCallerContext, VoiceSpeakHandler } from "./voice-types.js";
import {
  computeNotificationPlan,
  isPushEligibleAttentionReason,
  type ClientPresenceState,
} from "./agent-attention-policy.js";
import {
  buildAgentAttentionNotificationPayload,
  findLatestPermissionRequest,
} from "@getpaseo/protocol/agent-attention-notification";
import { createGitHubService } from "../services/github-service.js";
import type { ForgeService } from "../services/forge-service.js";
import {
  extractWsBearerProtocol,
  extractWsBearerToken,
  extractHttpBearerToken,
  type DaemonAuthConfig,
} from "./auth.js";
import { DaemonPasswordStore } from "./auth/daemon-password-store.js";
import {
  WebSocketRuntimeMetricsWindow,
  type WebSocketRuntimeCounters,
  type WebSocketRuntimeDiagnosticSnapshot,
} from "./websocket/runtime-metrics.js";
import { getProcessMemoryDiagnostics, getProcessUptimeSeconds } from "./process-diagnostics.js";
import {
  CLIENT_SHUTDOWN_RPC_REASON,
  normalizeClientRestartRpcReason,
} from "./lifecycle-reasons.js";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import {
  WORKFLOW_PROTOCOL_REVISION,
  WORKFLOW_PROTOCOL_VERSION,
} from "@getpaseo/protocol/workflow/protocol-version";
import {
  BrowserAutomationHostCapabilitySchema,
  type BrowserAutomationHostCapability,
} from "@getpaseo/protocol/browser-automation/capabilities";
import type { BrowserToolsBroker } from "./browser-tools/broker.js";
import type { ProjectBrowserProxyLeases } from "./project-call-permissions/project-browser-proxy-leases.js";
import type { DaemonRuntimeConfig } from "./session/daemon/daemon-session.js";
import type { LarkChannelService } from "./channels/lark/lark-channel-service.js";
import type { WecomChannelStore } from "./channels/wecom/wecom-channel-store.js";
import type { WecomChannelService } from "./channels/wecom/wecom-channel-service.js";
import type { WecomChannelManagement } from "./channels/wecom/wecom-management.js";
import type { MiniappContactStore } from "./channels/miniapp/miniapp-contact-store.js";
import type { AssistantStore } from "./assistants/assistant-store.js";
import type { PaseoMemoryService } from "./memory/memory-service.js";
import type { CloudDocumentCacheService } from "./knowledge/cloud-cache/service.js";
import type { TeamStore } from "./team/team-store.js";
import type { McpStore } from "./mcp/mcp-store.js";
import type { SkillStore } from "./skill/skill-store.js";
import type { UnifiedPluginService } from "./plugins/unified-plugin-service.js";
import { DirectorySyncService } from "./directory-sync/index.js";
import type { WorkspaceLabelService } from "./workspace-labels/index.js";
import { BytedcliLarkAuthService } from "./bytedcli-lark-auth-service.js";
import {
  CLIENT_ACCESS_HISTORY_RETENTION_DAYS,
  ClientAccessStore,
  type ApprovedClientAccessRecord,
} from "./client-access-store.js";
import { admitSecuredRelaySocket } from "./websocket/secure-relay-ingress.js";
import {
  APPLICATION_SOCKET_LEASE_CHECK_INTERVAL_MS,
  ApplicationSocketLease,
  MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
  outboundFrameByteLength,
  physicalSocketHasCapacity,
  sendBoundedPhysicalFrame,
  sendBoundedPhysicalFrameAndWait,
} from "./websocket/physical-socket.js";

const WS_CLOSE_DAEMON_AUTH_FAILED = 4401;
const WS_CLOSE_DIRECT_UPGRADE_DENIED = 4403;
const WS_CLOSE_CLIENT_ACCESS_REVOKED = 4404;
const CLIENT_ACCESS_DENIED_MESSAGE = "无权限，联系服务端通过连接申请";
const DIRECT_UPGRADE_TOKEN_TTL_MS = 30_000;

export interface ExternalSocketMetadata {
  transport: "relay" | "direct_e2ee";
  securityMode?: "protected" | "legacy";
  externalSessionKey?: string;
  relayConnectionId?: string;
  directUpgradeClientId?: string;
  remoteAddress?: string;
  remotePort?: number;
  userAgent?: string;
}

export interface SessionAdmission {
  principalId: string;
  permissions: readonly DaemonPermission[];
  scopes?: readonly string[];
  authMethod?: "local_credential" | "password" | "unprotected" | "header_bearer" | "hub" | "plugin";
  hubExecutionAgents?: HubExecutionAgents;
}

interface SocketDetachDetails {
  code?: number;
  reason?: unknown;
  error?: Error;
}

interface PendingConnection {
  connectionLogger: pino.Logger;
  helloTimeout: ReturnType<typeof setTimeout> | null;
  identity: WebSocketConnectionIdentity;
  admission: SessionAdmission | null;
  authenticating: boolean;
}

interface PendingClientAdmission {
  connectionLogger: pino.Logger;
  identity: WebSocketConnectionIdentity;
  hello: WSHelloMessage & { clientType: Exclude<WSHelloMessage["clientType"], "hub"> };
  admission: SessionAdmission;
  requestedAt: string;
}

type ImplicitlyAllowedClientAccessEntry = Omit<DaemonClientAccessEntry, "connected" | "status">;

interface WebSocketConnectionIdentity {
  connectionId: string;
  transport: "direct" | "relay";
  securityMode?: "protected" | "legacy";
  peer: "loopback" | "local_ipc" | "external";
  browserOrigin: boolean;
  host?: string;
  origin?: string;
  userAgent?: string;
  remoteAddress?: string;
  remotePort?: number;
  relayConnectionId?: string;
  directUpgradeClientId?: string;
  clientId?: string;
  sessionId?: string;
  appVersion?: string;
  projectBrowserProxy?: true;
}

interface WebSocketServerConfig {
  allowedOrigins?: Set<string>;
  hostnames?: HostnamesConfig;
  getAllowedOrigins?: () => Set<string>;
  getHostnames?: () => HostnamesConfig | undefined;
  daemonStatusRpc?: boolean;
  relayConfig?: boolean;
  projectExternalProxy?: boolean;
  projectHttpsInspection?: boolean;
  browserProxyLeases?: ProjectBrowserProxyLeases;
  startPaused?: boolean;
}

type WebSocketRuntimeMetrics = SessionRuntimeMetrics & CheckoutDiffMetrics;
interface GitRuntimeMetrics {
  commands: GitCommandRuntimeMetricsSnapshot;
  workspaceService: WorkspaceGitServiceMetrics;
}
type WebSocketRuntimeDiagnosticPayload = WebSocketRuntimeDiagnosticSnapshot<
  WebSocketRuntimeMetrics,
  AgentMetricsSnapshot,
  GitRuntimeMetrics
>;
type WebSocketRuntimeMetricsLogPayload = Omit<WebSocketRuntimeDiagnosticPayload, "collectedAt">;

type TerminalAttentionReason = "finished" | "needs_input";

function resolveTerminalAttentionReason(input: {
  attentionReason?: TerminalActivity["attentionReason"];
  previousState: "working" | "idle" | "attention" | null;
  state: "working" | "idle" | "attention" | null;
}): TerminalAttentionReason | null {
  if (input.attentionReason === "finished") return "finished";
  if (input.attentionReason === "needs_input") return "needs_input";
  if (input.state === "attention") return "needs_input";
  if (input.previousState === "working" && input.state === "idle") return "finished";
  return null;
}

function terminalAttentionTitle(reason: TerminalAttentionReason): string {
  return reason === "needs_input" ? "Terminal needs input" : "Terminal finished";
}

function createFallbackWorkspaceGitSnapshot(cwd: string): WorkspaceGitRuntimeSnapshot {
  return {
    cwd,
    git: {
      isGit: false,
      repoRoot: null,
      mainRepoRoot: null,
      currentBranch: null,
      remoteUrl: null,
      isPaseoOwnedWorktree: false,
      isDirty: null,
      baseRef: null,
      aheadBehind: null,
      upstreamRef: null,
      upstreamState: "none",
      pullRemote: null,
      pushRemote: null,
      firstPushRemote: null,
      aheadOfOrigin: null,
      behindOfOrigin: null,
      hasRemote: false,
      diffStat: null,
    },
    forge: {
      featuresEnabled: false,
      authState: "no_remote",
      pullRequest: null,
      error: null,
    },
  };
}

function createFallbackWorkspaceGitService(): WorkspaceGitService {
  return {
    registerWorkspace: () => ({
      unsubscribe: () => {},
    }),
    onSnapshotUpdated: () => ({
      unsubscribe: () => {},
    }),
    getCheckout: async (cwd: string) => ({
      cwd,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    }),
    getSnapshot: async (cwd: string) => createFallbackWorkspaceGitSnapshot(cwd),
    resolveForge: async () => null,
    getCheckoutDiff: async () => ({ diff: "" }),
    validateBranchRef: async () => ({ kind: "not-found" }),
    hasLocalBranch: async () => false,
    suggestBranchesForCwd: async () => [],
    listStashes: async () => [],
    listWorktrees: async () => [],
    getProjectSlug: async (cwd: string) => {
      const snapshot = createFallbackWorkspaceGitSnapshot(cwd);
      return deriveProjectSlug(cwd, snapshot.git.isGit ? snapshot.git.remoteUrl : null);
    },
    resolveRepoRoot: async (cwd: string) => cwd,
    resolveDefaultBranch: async () => "main",
    resolveRepoRemoteUrl: async () => null,
    refresh: async () => {},
    requestWorkingTreeWatch: async () => ({
      repoRoot: null,
      unsubscribe: () => {},
    }),
    scheduleRefreshForCwd: () => {},
    onWorkspaceStateMayHaveChanged: () => {},
    invalidateForge: () => {},
    invalidateWorktrees: () => {},
    getMetrics: () => ({
      workspaceTargetCount: 0,
      workspaceListenerCount: 0,
      repositoryTargetCount: 0,
      repositoryWorkspaceLinkCount: 0,
      workingTreeWatchTargetCount: 0,
      workingTreeWatchListenerCount: 0,
      workspaceObservationSetupInFlightCount: 0,
      workingTreeWatchSetupInFlightCount: 0,
      workspaceRefreshInFlightCount: 0,
      workspaceRefreshQueuedCount: 0,
      workspaceRefreshAdmissionActiveCount: 0,
      workspaceRefreshAdmissionPendingCount: 0,
      workspaceObservationSetupAdmissionActiveCount: 0,
      workspaceObservationSetupAdmissionPendingCount: 0,
      fetchInFlightCount: 0,
      snapshotUpdatedListenerCount: 0,
      watcherErrorCallbackCount: 0,
      fileObserver: {
        activeObservationCount: 0,
        nativeHandleCount: 0,
        nativeTrackedFileCount: 0,
        pendingEventCount: 0,
        pendingClassificationCount: 0,
        pendingReconciliationWorkCount: 0,
        reconciliationInFlightCount: 0,
        reconciliationCount: 0,
        scopedReconciliationCount: 0,
        fullReconciliationCount: 0,
        reconciliationFailureCount: 0,
        observerFailureCount: 0,
        directoryLimitFailureCount: 0,
        nativeEventCount: 0,
        nativeChangeEventCount: 0,
        nativeRenameEventCount: 0,
        nativePathlessEventCount: 0,
        nativeClassificationCount: 0,
        nativeShallowScanCount: 0,
        lastReconciliationDurationMs: 0,
        maxReconciliationDurationMs: 0,
      },
    }),
    dispose: async () => {},
  };
}

function createNoopProjectRegistry(): ProjectRegistry {
  return {
    initialize: async () => {},
    existsOnDisk: async () => true,
    list: async () => [],
    get: async () => null,
    getOrCreateActiveByRoot: async (input) => ({
      projectId: "prj_noop",
      rootPath: input.rootPath,
      kind: input.kind,
      displayName: input.displayName,
      projectKey: input.projectKey ?? null,
      customName: null,
      customIconRevision: null,
      parentProjectId: null,
      createdAt: input.timestamp,
      updatedAt: input.timestamp,
      archivedAt: null,
    }),
    upsert: async () => {},
    update: async () => null,
    archive: async () => {},
    remove: async () => {},
  };
}

function createNoopWorkspaceRegistry(): WorkspaceRegistry {
  return {
    initialize: async () => {},
    existsOnDisk: async () => true,
    listActive: async () => [],
    listAll: async () => [],
    get: async () => null,
    update: async () => null,
    upsert: async () => {},
    archive: async () => false,
    remove: async () => {},
  };
}

function toServerCapabilityState(params: {
  state: SpeechReadinessSnapshot["dictation"];
  reason: string;
}): ServerCapabilityState {
  const { state, reason } = params;
  return {
    enabled: state.enabled,
    reason,
  };
}

function resolveCapabilityReason(params: {
  state: SpeechReadinessSnapshot["dictation"];
  readiness: SpeechReadinessSnapshot;
}): string {
  const { state, readiness } = params;
  if (state.available) {
    return "";
  }

  if (readiness.voiceFeature.reasonCode === "model_download_in_progress") {
    const baseMessage = readiness.voiceFeature.message.trim();
    if (baseMessage.includes("Try again in a few minutes")) {
      return baseMessage;
    }
    return `${baseMessage} Try again in a few minutes.`;
  }

  return state.message;
}

function buildServerCapabilities(params: {
  readiness: SpeechReadinessSnapshot | null;
}): ServerCapabilities | undefined {
  const readiness = params.readiness;
  if (!readiness) {
    return undefined;
  }
  return {
    voice: {
      dictation: toServerCapabilityState({
        state: readiness.dictation,
        reason: resolveCapabilityReason({
          state: readiness.dictation,
          readiness,
        }),
      }),
      voice: toServerCapabilityState({
        state: readiness.realtimeVoice,
        reason: resolveCapabilityReason({
          state: readiness.realtimeVoice,
          readiness,
        }),
      }),
    },
  };
}

function areServerCapabilitiesEqual(
  current: ServerCapabilities | undefined,
  next: ServerCapabilities | undefined,
): boolean {
  return JSON.stringify(current ?? null) === JSON.stringify(next ?? null);
}

function bufferFromWsData(data: Buffer | ArrayBuffer | Buffer[] | string): Buffer {
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (Array.isArray(data)) {
    return Buffer.concat(
      data.map((item) => (Buffer.isBuffer(item) ? item : Buffer.from(item as ArrayBuffer))),
    );
  }
  if (Buffer.isBuffer(data)) return data;
  return Buffer.from(data);
}

function getBrowserHostCapability(
  capabilities: Record<string, unknown> | null,
): BrowserAutomationHostCapability | null {
  const parsed = BrowserAutomationHostCapabilitySchema.safeParse(
    capabilities?.[CLIENT_CAPS.browserHost],
  );
  return parsed.success ? parsed.data : null;
}

export interface WebSocketLike {
  maxFrameBytes?: number;
  supportsConcurrentWrites?: boolean;
  readyState: number;
  bufferedAmount?: number;
  send: (
    data: string | Uint8Array | ArrayBuffer,
    callback?: (error?: Error) => void,
  ) => void | Promise<void>;
  close: (code?: number, reason?: string) => void;
  terminate?: () => void;
  on: (event: "message" | "close" | "error", listener: (...args: unknown[]) => void) => void;
  once: (event: "close" | "error", listener: (...args: unknown[]) => void) => void;
}

interface TrustedSessionConnection {
  kind: "trusted";
  session: Session;
  clientId: string;
  appVersion: string | null;
  clientCapabilities: Record<string, unknown> | null;
  connectionLogger: pino.Logger;
  sockets: Set<WebSocketLike>;
  externalDisconnectCleanupTimeout: ReturnType<typeof setTimeout> | null;
  ephemeralPluginId?: string;
  principalId: string;
  authMethod: NonNullable<SessionAdmission["authMethod"]>;
  sessionKey: string;
  permissionCeiling?: readonly DaemonPermission[];
  clientType: WSHelloMessage["clientType"];
  clientInfo: NonNullable<WSHelloMessage["clientInfo"]> | null;
  connectedAt: string;
  servesHostLink: boolean;
  lastIdentity: ConnectedClientIdentity | null;
  viaSessionId: string | null;
}

interface HubConnection {
  kind: "hub";
  session: Session;
  daemonId: string;
  principalId: string;
  connectionLogger: pino.Logger;
  socket: WebSocketLike;
  connectedAt: string;
}

type SessionInboundMessage = Extract<WSInboundMessage, { type: "session" }>["message"];
type ClientHelloMessage = WSHelloMessage;

type SessionConnection = TrustedSessionConnection | HubConnection;

type TrustedLifecycleKey =
  | "clientId"
  | "appVersion"
  | "clientCapabilities"
  | "sockets"
  | "externalDisconnectCleanupTimeout";
type HubLifecycleOverlap = Extract<keyof HubConnection, TrustedLifecycleKey>;
const HUB_HAS_NO_TRUSTED_LIFECYCLE_STATE: HubLifecycleOverlap extends never ? true : never = true;
void HUB_HAS_NO_TRUSTED_LIFECYCLE_STATE;

interface SocketSessionOptions {
  clientId: string;
  appVersion: string | null;
  clientCapabilities: Record<string, unknown> | null;
  permissions: readonly DaemonPermission[];
  scopes?: readonly string[];
  connectionLogger: pino.Logger;
  onMessage: (message: SessionOutboundMessage) => void;
  onMessageToSource?: (source: object, message: SessionOutboundMessage) => void;
  onBinaryMessage?: (frame: Uint8Array) => void;
  onBinaryMessageToSource?: (source: object, frame: Uint8Array) => Promise<void>;
  getTransportBufferedAmount?: (source?: object) => number | null;
  onLifecycleIntent?: (intent: SessionLifecycleIntent) => void;
  hubExecutionAgents?: HubExecutionAgents;
  hubRelationships?: HubRelationshipManagement;
  sourceId?: string;
  getPasswordStatus?: SessionOptions["getPasswordStatus"];
  setDaemonPassword?: SessionOptions["setDaemonPassword"];
  createNetworkTunnelTicket?: SessionOptions["createNetworkTunnelTicket"];
  listConnectedClients?: SessionOptions["listConnectedClients"];
  observeConnectedClients?: SessionOptions["observeConnectedClients"];
}

interface ClosePhysicalSocketParams {
  ws: WebSocketLike;
  logMessage: string;
  logFields?: Record<string, unknown>;
}

const SLOW_REQUEST_THRESHOLD_MS = 500;
const EXTERNAL_SESSION_DISCONNECT_GRACE_MS = 90_000;
const HELLO_TIMEOUT_MS = 15_000;
const WS_CLOSE_HELLO_TIMEOUT = 4001;
const WS_CLOSE_INVALID_HELLO = 4002;
const WS_CLOSE_INCOMPATIBLE_PROTOCOL = 4003;
const WS_CLOSE_SERVER_SHUTDOWN = 1001;
const WS_PROTOCOL_VERSION = 1;
const WS_RUNTIME_METRICS_FLUSH_MS = 30_000;

export function canRetainDisconnectedSession(params: {
  acceptingConnections: boolean;
  connection: object;
  currentConnection: object | undefined;
}): boolean {
  return params.acceptingConnections && params.currentConnection === params.connection;
}

export class MissingDaemonVersionError extends Error {
  constructor() {
    super("VoiceAssistantWebSocketServer requires a non-empty daemonVersion.");
    this.name = "MissingDaemonVersionError";
  }
}

export interface HelloRejectionSpec {
  readonly reason: string;
  readonly accepts?: readonly string[];
  readonly message?: string;
}

const KNOWN_HELLO_REJECTED_REASON_SET = new Set<string>(KNOWN_HELLO_REJECTED_REASONS);

export function formatHelloRejectedFrame(
  hello: WSHelloMessage,
  rejection: HelloRejectionSpec,
): WSHelloRejectedMessage | null {
  const accepts = rejection.accepts ? [...rejection.accepts] : [];
  if (hello.capabilities?.[CLIENT_CAPS.evolvableHelloRejection] === true) {
    return {
      type: "hello.rejected",
      reason: rejection.reason,
      accepts,
      ...(rejection.message ? { message: rejection.message } : {}),
    };
  }
  if (!hello.auth && hello.capabilities?.[CLIENT_CAPS.helloRejection] !== true) return null;
  // COMPAT(evolvableHelloRejection): added in v0.20.0, remove after 2027-06-03 once client floor >= v0.20.0.
  const acceptsPassword = accepts.includes("password");
  let legacyReason: KnownHelloRejectedReason = "incompatible_protocol";
  if (KNOWN_HELLO_REJECTED_REASON_SET.has(rejection.reason)) {
    legacyReason = rejection.reason as KnownHelloRejectedReason;
  } else if (acceptsPassword) {
    legacyReason = "password_required";
  }
  return {
    type: "hello.rejected",
    reason: legacyReason,
    accepts: legacyReason !== "incompatible_protocol" && acceptsPassword ? ["password"] : [],
  };
}

function closeReasonForHelloRejection(reason: string): string {
  switch (reason) {
    case "password_required":
      return "Password required";
    case "incorrect_password":
      return "Incorrect password";
    case "incompatible_protocol":
      return "Incompatible protocol version";
    default:
      return "Connection refused";
  }
}

interface RequiredWebSocketServices {
  scheduleService: ScheduleService;
  checkoutDiffManager: CheckoutDiffManager;
}

function requireWebSocketServices(params: {
  scheduleService?: ScheduleService;
  checkoutDiffManager?: CheckoutDiffManager;
}): RequiredWebSocketServices {
  const { scheduleService, checkoutDiffManager } = params;
  if (!scheduleService) {
    throw new Error("VoiceAssistantWebSocketServer requires a schedule service.");
  }
  if (!checkoutDiffManager) {
    throw new Error("VoiceAssistantWebSocketServer requires a checkout diff manager.");
  }
  return { scheduleService, checkoutDiffManager };
}

/**
 * WebSocket server that only accepts sockets + parses/forwards messages to the session layer.
 */
export class VoiceAssistantWebSocketServer {
  private readonly logger: pino.Logger;
  private readonly wss: WebSocketServer;
  private readonly pendingConnections: Map<WebSocketLike, PendingConnection> = new Map();
  private readonly pendingClientAdmissions = new Map<WebSocketLike, PendingClientAdmission>();
  private readonly sessions: Map<WebSocketLike, SessionConnection> = new Map();
  private readonly socketIdentities: Map<WebSocketLike, WebSocketConnectionIdentity> = new Map();
  private readonly clientAccessHistoryIds = new Map<WebSocketLike, string>();
  private clientAccessOperations: Promise<unknown> = Promise.resolve();
  private readonly externalSessionsByKey: Map<string, TrustedSessionConnection> = new Map();
  private readonly connectionCleanups = new WeakMap<SessionConnection, Promise<void>>();
  private readonly socketConnectionCleanups = new WeakMap<WebSocketLike, Promise<void>>();
  private readonly pendingConnectionCleanups = new Set<Promise<void>>();
  private readonly pluginSocketIds = new WeakMap<WebSocketLike, string>();
  private readonly pluginSocketCleanup = new WeakMap<WebSocketLike, () => void>();
  private readonly implicitlyAllowedClientAccess = new Map<
    string,
    ImplicitlyAllowedClientAccessEntry
  >();
  private readonly serverId: string;
  private readonly daemonVersion: string;
  private readonly daemonRuntimeConfig: DaemonRuntimeConfig | undefined;
  private readonly agentManager: AgentManager;
  private readonly agentStorage: AgentStorage;
  private readonly projectRegistry: ProjectRegistry;
  private readonly workspaceRegistry: WorkspaceRegistry;
  private readonly scheduleService: ScheduleService;
  private readonly workflowService: WorkflowService | null;
  private readonly loopService: LoopService | null;
  private readonly checkoutDiffManager: CheckoutDiffManager;
  private readonly github: ForgeService;
  private readonly workspaceGitService: WorkspaceGitService;
  private readonly workspaceAutoName: WorkspaceAutoName;
  private readonly downloadTokenStore: DownloadTokenStore;
  private readonly paseoHome: string;
  private readonly userHome: string;
  private readonly worktreesRoot: string | undefined;
  private readonly daemonConfigStore: DaemonConfigStore;
  private readonly pushNotifications: PushNotifications;
  private readonly pushNotificationSender: PushNotificationSender;
  private readonly mcpBaseUrl: string | null;
  private speech!: SpeechService | null;
  private terminalManager!: TerminalManager | null;
  private scriptRuntimeStore!: WorkspaceScriptRuntimeStore | null;
  private getDaemonTcpPort!: (() => number | null) | null;
  private getDaemonTcpHost!: (() => string | null) | null;
  private resolveScriptHealth!:
    | ((workspaceId: string, scriptName: string) => ScriptHealthState | null)
    | null;
  private dictation!: {
    finalTimeoutMs?: number;
  } | null;
  private readonly voiceSpeakHandlers = new Map<string, VoiceSpeakHandler>();
  private readonly voiceCallerContexts = new Map<string, VoiceCallerContext>();
  private readonly workspaceSetupRuntime: WorkspaceSetupRuntime;
  private readonly workspaceSetupObservation = new WorkspaceSetupObservation();
  private readonly networkTunnel = new NetworkTunnelService();
  private readonly handedOffTunnelSockets = new WeakSet<WebSocketLike>();
  private readonly hostLinks = new Map<WebSocketLike, DaemonLinkEndpoint>();
  private readonly socketViaSessionIds = new WeakMap<WebSocketLike, string>();
  private readonly socketLocalEndpoints = new WeakMap<object, string>();
  private readonly connectedClientsNotifier = createConnectedClientsNotifier();
  private readonly connectedHosts: ConnectedHosts;
  private readonly frameCodecs: readonly FrameCodec[] = [createNodeDeflateRawCodec()];
  private readonly frameSockets = new WeakMap<WebSocketLike, FrameTransport>();
  private readonly providerSnapshotManager: ProviderSnapshotManager;
  private onLifecycleIntent!: ((intent: SessionLifecycleIntent) => void) | null;
  private onBranchChanged!:
    | ((workspaceId: string, oldBranch: string | null, newBranch: string | null) => void)
    | null;
  private serverCapabilities: ServerCapabilities | undefined;
  private readonly runtimeMetrics = new WebSocketRuntimeMetricsWindow();
  private lastRuntimeMetricsSnapshot: WebSocketRuntimeDiagnosticPayload | null = null;
  private runtimeMetricsInterval: ReturnType<typeof setInterval> | null = null;
  private applicationSocketLeaseInterval: ReturnType<typeof setInterval> | null = null;
  private readonly applicationSocketLease = new ApplicationSocketLease<WebSocketLike>();
  private eventLoopDelayMonitor: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private unsubscribeSpeechReadiness: (() => void) | null = null;
  private unsubscribeDaemonConfigChange: (() => void) | null = null;
  private readonly messageReceipts: MessageReceipts;
  readonly agentMessages: AgentMessageDelivery;
  readonly agentQueue: AgentQueueBackend;
  private readonly creationService: CreationService;
  private readonly pluginRuntime: SessionOptions["pluginRuntime"];
  private readonly tunnelManager: TunnelManager | null;
  private readonly workspaceArchiveOperations: WorkspaceArchiveOperations;
  private readonly credentialSource: DaemonAuthConfig | undefined;
  private readonly passwordStore: DaemonPasswordStore;
  private unsubscribePasswordChange: (() => void) | null = null;
  private unsubscribeTerminalActivity: (() => void) | null = null;
  private readonly browserToolsBroker: BrowserToolsBroker | null;
  private readonly browserProxyLeases?: ProjectBrowserProxyLeases;
  private readonly hubRelationships: HubRelationshipManagement | null;
  private readonly larkChannelService: LarkChannelService | null;
  private readonly wecomChannelStore: WecomChannelStore | null;
  private readonly wecomChannelService: WecomChannelService | null;
  private readonly wecomChannelManagement: WecomChannelManagement | null;
  private readonly miniappContactStore: MiniappContactStore | null;
  private readonly assistantStore: AssistantStore | null;
  private readonly memoryService: PaseoMemoryService | null;
  private readonly cloudDocumentCacheService: CloudDocumentCacheService | null;
  private readonly teamStore: TeamStore | null;
  private readonly mcpStore: McpStore | null;
  private readonly skillStore: SkillStore | null;
  private readonly pluginService: UnifiedPluginService | null;
  private readonly orchestrationSkills: SessionOptions["orchestrationSkills"];
  private readonly workspaceLabelService: WorkspaceLabelService | null;
  private readonly bytedcliLarkAuthService = new BytedcliLarkAuthService();
  private readonly directorySync = new DirectorySyncService();
  private readonly clientAccessStore: ClientAccessStore;
  private readonly daemonKeyPair: KeyPair | null;
  private readonly directUpgradeTokens = new Map<
    string,
    { clientId: string; expiresAtMs: number }
  >();
  private directHttpServer: HTTPServer | null = null;
  private directWss: WebSocketServer | null = null;
  private directCandidateBaseUrls: string[] = [];
  private connectionLifecycle: "starting" | "accepting" | "stopping" = "accepting";
  private readonly advertiseDaemonStatusRpc: boolean;
  private readonly advertiseRelayConfig: boolean;
  private readonly advertiseProjectExternalProxy: boolean;
  private readonly advertiseProjectHttpsInspection: boolean;
  private readonly helperInstallService = createHelperInstallService();

  // oxlint-disable-next-line complexity
  constructor(
    server: HTTPServer,
    logger: pino.Logger,
    serverId: string,
    agentManager: AgentManager,
    agentStorage: AgentStorage,
    downloadTokenStore: DownloadTokenStore,
    paseoHome: string,
    daemonConfigStore: DaemonConfigStore,
    mcpBaseUrl: string | null,
    wsConfig: WebSocketServerConfig,
    workspaceAutoName: WorkspaceAutoName,
    private readonly workspaceRuntimeStore: WorkspaceRuntimeStore,
    auth?: DaemonAuthConfig,
    speech?: SpeechService | null,
    terminalManager?: TerminalManager | null,
    dictation?: {
      finalTimeoutMs?: number;
    },
    daemonVersion?: string,
    onLifecycleIntent?: (intent: SessionLifecycleIntent) => void,
    projectRegistry?: ProjectRegistry,
    workspaceRegistry?: WorkspaceRegistry,
    scheduleService?: ScheduleService,
    checkoutDiffManager?: CheckoutDiffManager,
    scriptRuntimeStore?: WorkspaceScriptRuntimeStore | null,
    onBranchChanged?: (
      workspaceId: string,
      oldBranch: string | null,
      newBranch: string | null,
    ) => void,
    getDaemonTcpPort?: () => number | null,
    getDaemonTcpHost?: () => string | null,
    resolveScriptHealth?: (workspaceId: string, scriptName: string) => ScriptHealthState | null,
    workspaceGitService?: WorkspaceGitService,
    github?: ForgeService,
    pushNotificationSender?: PushNotificationSender,
    providerSnapshotManager?: ProviderSnapshotManager,
    daemonRuntimeConfig?: DaemonRuntimeConfig,
    browserToolsBroker?: BrowserToolsBroker | null,
    hubRelationships?: HubRelationshipManagement | null,
    larkChannelService?: LarkChannelService | null,
    wecomChannelStore?: WecomChannelStore | null,
    assistantStore?: AssistantStore | null,
    teamStore?: TeamStore | null,
    mcpStore?: McpStore | null,
    skillStore?: SkillStore | null,
    pluginService?: UnifiedPluginService | null,
    daemonKeyPair?: KeyPair,
    workflowService?: WorkflowService | null,
    loopService?: LoopService | null,
    memoryService?: PaseoMemoryService | null,
    workspaceSetupRuntime: WorkspaceSetupRuntime = new WorkspaceSetupRuntime(),
    cloudDocumentCacheService?: CloudDocumentCacheService | null,
    orchestrationSkills?: SessionOptions["orchestrationSkills"],
    workspaceLabelService?: WorkspaceLabelService,
    pluginRuntime?: SessionOptions["pluginRuntime"],
    workspaceArchiveOperations?: WorkspaceArchiveOperations,
    pushNotifications?: PushNotifications,
    tunnelManager?: TunnelManager | null,
    agentMessageQueueStore?: AgentMessageQueueStore,
    miniappContactStore?: MiniappContactStore | null,
    wecomChannelService?: WecomChannelService | null,
    wecomChannelManagement?: WecomChannelManagement | null,
    private readonly personaParity?: PersonaParityRuntime,
  ) {
    this.logger = logger.child({ module: "websocket-server" });
    this.workspaceSetupRuntime = workspaceSetupRuntime;
    this.workspaceArchiveOperations =
      workspaceArchiveOperations ?? new WorkspaceArchiveOperations();
    this.credentialSource = auth;
    this.passwordStore =
      auth?.passwordStore ??
      new DaemonPasswordStore({
        initialHash: auth?.getPasswordHash?.() ?? auth?.password,
        managedByEnv: auth?.managedByEnv,
      });
    this.unsubscribePasswordChange = this.passwordStore.onChange((event) => {
      if (event.source === "reload" && event.configured) {
        void this.evictSessionsAfterPasswordChange(
          event.previousConfigured ? "Incorrect password" : "Password required",
        );
      } else {
        this.broadcastCapabilitiesUpdate();
      }
    });
    this.pluginRuntime = pluginRuntime;
    this.tunnelManager = tunnelManager ?? null;
    this.advertiseDaemonStatusRpc = wsConfig.daemonStatusRpc !== false;
    this.advertiseRelayConfig = wsConfig.relayConfig !== false;
    this.advertiseProjectExternalProxy = wsConfig.projectExternalProxy === true;
    this.advertiseProjectHttpsInspection = wsConfig.projectHttpsInspection === true;
    this.connectionLifecycle = wsConfig.startPaused === true ? "starting" : "accepting";
    this.serverId = serverId;
    if (typeof daemonVersion !== "string" || daemonVersion.trim().length === 0) {
      throw new MissingDaemonVersionError();
    }
    this.daemonVersion = daemonVersion.trim();
    this.connectedHosts = new ConnectedHosts(paseoHome, {
      serverId,
      label: getHostname(),
      version: this.daemonVersion,
    });
    this.daemonRuntimeConfig = daemonRuntimeConfig;
    this.browserToolsBroker = browserToolsBroker ?? null;
    this.browserProxyLeases = wsConfig.browserProxyLeases;
    this.hubRelationships = hubRelationships ?? null;
    this.larkChannelService = larkChannelService ?? null;
    this.wecomChannelStore = wecomChannelStore ?? null;
    this.wecomChannelService = wecomChannelService ?? null;
    this.wecomChannelManagement = wecomChannelManagement ?? null;
    this.miniappContactStore = miniappContactStore ?? null;
    this.assistantStore = assistantStore ?? null;
    this.memoryService = memoryService ?? null;
    this.cloudDocumentCacheService = cloudDocumentCacheService ?? null;
    this.teamStore = teamStore ?? null;
    this.mcpStore = mcpStore ?? null;
    this.skillStore = skillStore ?? null;
    this.pluginService = pluginService ?? null;
    this.orchestrationSkills = orchestrationSkills;
    this.workspaceLabelService = workspaceLabelService ?? null;
    this.workflowService = workflowService ?? null;
    this.loopService = loopService ?? null;
    this.daemonKeyPair = daemonKeyPair ?? null;
    this.agentManager = agentManager;
    this.agentStorage = agentStorage;
    this.messageReceipts = new MessageReceipts(join(paseoHome, "agent-requests"));
    this.creationService = new CreationService(
      join(paseoHome, "creations"),
      this.logger.child({ module: "creation" }),
      async (snapshot) => {
        if (snapshot.agent) {
          const agent = await agentStorage.get(snapshot.agent.id);
          if (!agent || agent.archivedAt)
            throw new Error("Previously created agent no longer exists");
        }
        if (snapshot.workspace) {
          const workspace = await this.workspaceRegistry.get(snapshot.workspace.id);
          if (!workspace || workspace.archivedAt)
            throw new Error("Previously created workspace no longer exists");
        }
      },
      join(paseoHome, "agent-requests"),
    );
    this.agentMessages = createAgentMessageDelivery({
      store: agentMessageQueueStore ?? createMemoryAgentMessageQueueStore(),
      paseoHome,
      recipientStatus: async (agentId) => {
        const record = await agentStorage.get(agentId);
        if (!record) return "deleted";
        return record.archivedAt ? "archived" : "active";
      },
      readHistory: async (agentId) => {
        await loadAgentHistory(agentId, {
          agentManager,
          agentStorage,
          logger: this.logger,
          purpose: "history",
        });
        return agentManager.getTimeline(agentId);
      },
      onDelivered: async ({ recipientId, id, fingerprint }) => {
        if (fingerprint)
          await this.messageReceipts.complete({ agentId: recipientId, messageId: id, fingerprint });
      },
      tryRunOutOfBand: (request, onAccepted) =>
        agentManager.tryRunOutOfBand(
          request.recipientId,
          request.prompt,
          {
            clientMessageId: request.messageIds[0],
            ...(request.uploadedImages.length ? { uploadedImages: request.uploadedImages } : {}),
          },
          onAccepted,
        ),
      isRunning: (agentId) => agentManager.hasInFlightRun(agentId),
      canSteer: (agentId) => agentManager.canSteer(agentId),
      hasPendingPermission: (agentId) => agentManager.hasPendingPermissions(agentId),
      subscribe: (notify) =>
        agentManager.subscribe(
          (event) => {
            if (event.type === "agent_state") notify(event.agent.id);
          },
          { replayState: false },
        ),
      onStop: (notify) => agentManager.onStop(notify),
      dispatch: async (batch) => {
        const send = {
          agentManager,
          agentStorage,
          agentId: batch.recipientId,
          prompt: batch.prompt,
          ...(batch.uploadedImages.length ? { uploadedImages: batch.uploadedImages } : {}),
          activeTurnBehavior: batch.activeTurnBehavior,
          idleOnly: batch.idleOnly,
          admit: batch.admit,
          clearPendingPermissions: batch.clearPendingPermissions,
          unarchive: batch.unarchive,
          logger: this.logger,
        };
        const dispatch = batch.providerSwitch
          ? await runQueuedProviderSwitch({
              ...send,
              providerSwitch: batch.providerSwitch,
              messageId: batch.messageIds[0]!,
            })
          : await sendPreparedPromptToAgent({
              ...send,
              replaceRunning: batch.replaceRunning,
              sessionMode: batch.sessionMode,
              runOptions: { clientMessageId: batch.messageIds[0] },
            });
        if (dispatch.disposition === "turn_started")
          await waitForQueuedRunStart(agentManager, batch.recipientId, dispatch.started);
        return dispatch.disposition;
      },
      awaitStart: (agentId, started) =>
        waitForAgentRunStartWithTimeout(agentManager, agentId, started),
      onError: (err, batch) =>
        this.logger.error(
          { err, agentId: batch.recipientId, messageIds: batch.messageIds },
          "Agent message delivery failed",
        ),
    });
    this.agentQueue = createAgentQueueBackend({
      agentMessages: this.agentMessages,
      onError: (err, { agentId }) =>
        this.logger.error({ err, agentId }, "Failed to emit agent queue update"),
    });
    this.projectRegistry = projectRegistry ?? createNoopProjectRegistry();
    this.workspaceRegistry = workspaceRegistry ?? createNoopWorkspaceRegistry();
    const requiredServices = requireWebSocketServices({
      scheduleService,
      checkoutDiffManager,
    });
    this.scheduleService = requiredServices.scheduleService;
    this.checkoutDiffManager = requiredServices.checkoutDiffManager;
    this.github = github ?? createGitHubService();
    this.workspaceGitService = workspaceGitService ?? createFallbackWorkspaceGitService();
    this.workspaceAutoName = workspaceAutoName;
    this.downloadTokenStore = downloadTokenStore;
    this.paseoHome = paseoHome;
    this.userHome = daemonRuntimeConfig?.userHome ?? paseoHome;
    this.clientAccessStore = new ClientAccessStore(
      this.logger,
      join(paseoHome, "client-access.json"),
    );
    this.worktreesRoot = daemonRuntimeConfig?.worktreesRoot;
    this.daemonConfigStore = daemonConfigStore;
    this.mcpBaseUrl = mcpBaseUrl;
    this.assignOptionalServices({
      speech,
      terminalManager,
      dictation,
      onLifecycleIntent,
      scriptRuntimeStore,
      onBranchChanged,
      getDaemonTcpPort,
      getDaemonTcpHost,
      resolveScriptHealth,
    });
    if (!providerSnapshotManager) {
      throw new Error("providerSnapshotManager is required");
    }
    this.providerSnapshotManager = providerSnapshotManager;
    this.serverCapabilities = buildServerCapabilities({
      readiness: this.speech?.getReadiness() ?? null,
    });
    this.unsubscribeSpeechReadiness =
      this.speech?.onReadinessChange((snapshot) => {
        this.publishSpeechReadiness(snapshot);
      }) ?? null;
    const unsubscribeProviderConfig = attachMutableProviderConfigOwner({
      store: this.daemonConfigStore,
      providerSnapshotManager: this.providerSnapshotManager,
      updateProviderRegistry: (state) => this.agentManager.updateProviderRegistry(state),
    });
    const unsubscribeChange = this.daemonConfigStore.onChange((config) => {
      // Raw TCP cannot enforce workspace-bound HTTP policy.
      if (config.externalProxy.enabled) this.networkTunnel.close();
      if (!config.clientAccess.requireApproval) {
        void this.acceptPendingClientAdmissions().catch((error) => {
          this.logger.warn({ err: error }, "Failed to accept pending client admissions");
        });
      }
      const transition = this.daemonConfigStore.getExternalProxyTransition();
      if (transition) {
        void transition
          .then(() => {
            if (this.daemonConfigStore.get() === config) this.broadcastDaemonConfigChanged(config);
            return undefined;
          })
          .catch(() => {});
      } else {
        this.broadcastDaemonConfigChanged(config);
      }
    });
    this.unsubscribeDaemonConfigChange = () => {
      unsubscribeProviderConfig();
      unsubscribeChange();
    };

    const pushLogger = this.logger.child({ module: "push" });
    this.pushNotifications =
      pushNotifications ??
      createPushNotifications({
        logger: pushLogger,
        filePath: join(paseoHome, "push-tokens.json"),
      });
    this.pushNotificationSender = pushNotificationSender ?? this.pushNotifications;

    this.agentManager.setAgentAttentionCallback((params) => {
      void this.broadcastAgentAttention(params).catch((err) => {
        this.logger.warn({ err, agentId: params.agentId }, "Failed to broadcast agent attention");
      });
    });

    this.wss = this.createWebSocketServer(server, wsConfig, auth);
    this.startRuntimeMetricsInterval();
    this.startApplicationSocketLeaseInterval();

    this.logger.info("WebSocket server initialized on /ws");
  }

  public async startLanDirectListener(): Promise<void> {
    if (this.directHttpServer || !this.daemonKeyPair) {
      return;
    }

    const httpServer = createHttpServer((_request, response) => {
      response.statusCode = 404;
      response.end("Not found");
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          httpServer.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          httpServer.off("error", onError);
          resolve();
        };
        httpServer.once("error", onError);
        httpServer.once("listening", onListening);
        httpServer.listen(0, "0.0.0.0");
      });
    } catch (error) {
      httpServer.close();
      this.logger.warn({ err: error }, "Failed to start LAN direct listener");
      return;
    }

    const boundAddress = httpServer.address();
    if (!boundAddress || typeof boundAddress === "string") {
      httpServer.close();
      return;
    }

    const wss = new WebSocketServer({ server: httpServer, path: "/ws" });
    wss.on("connection", (socket, request) => {
      void this.attachLanDirectSocket(socket, request);
    });
    this.directHttpServer = httpServer;
    this.directWss = wss;
    this.directCandidateBaseUrls = listLanIpv4Addresses().map(
      (host) => `ws://${host}:${boundAddress.port}/ws`,
    );
    this.logger.info(
      {
        port: boundAddress.port,
        candidateCount: this.directCandidateBaseUrls.length,
      },
      "LAN E2EE direct listener started",
    );
  }

  private async attachLanDirectSocket(socket: WebSocket, request: IncomingMessage): Promise<void> {
    const token = readDirectUpgradeToken(request);
    const grant = token ? this.consumeDirectUpgradeToken(token) : null;
    if (!grant || !this.daemonKeyPair) {
      socket.close(WS_CLOSE_DIRECT_UPGRADE_DENIED, "Direct upgrade denied");
      return;
    }

    await admitSecuredRelaySocket(
      socket,
      {
        daemonKeyPair: this.daemonKeyPair,
        logger: this.logger.child({ module: "lan-direct", clientId: grant.clientId }),
        requireProtectedMode: () =>
          this.daemonRuntimeConfig?.relay?.requireProtectedSecurity !== false,
      },
      async ({ socket: securedSocket, securityMode }) => {
        await this.attachSocket(securedSocket, request, {
          transport: "direct_e2ee",
          securityMode,
          directUpgradeClientId: grant.clientId,
        });
      },
    );
  }

  private consumeDirectUpgradeToken(
    token: string,
  ): { clientId: string; expiresAtMs: number } | null {
    const grant = this.directUpgradeTokens.get(token);
    this.directUpgradeTokens.delete(token);
    if (!grant || grant.expiresAtMs <= Date.now()) {
      return null;
    }
    return grant;
  }

  private sendDirectConnectionOffer(
    ws: WebSocketLike,
    identity: WebSocketConnectionIdentity,
    clientId: string,
  ): void {
    if (identity.transport !== "relay" || this.directCandidateBaseUrls.length === 0) {
      return;
    }
    const now = Date.now();
    for (const [token, grant] of this.directUpgradeTokens) {
      if (grant.expiresAtMs <= now || grant.clientId === clientId) {
        this.directUpgradeTokens.delete(token);
      }
    }
    const token = `${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
    const expiresAtMs = now + DIRECT_UPGRADE_TOKEN_TTL_MS;
    this.directUpgradeTokens.set(token, { clientId, expiresAtMs });
    this.sendToClient(ws, {
      type: "transport.direct_offer",
      candidates: this.directCandidateBaseUrls.map((baseUrl) => {
        const url = new URL(baseUrl);
        url.searchParams.set("directToken", token);
        return url.toString();
      }),
      expiresAt: new Date(expiresAtMs).toISOString(),
    });
  }

  private assignOptionalServices(params: {
    speech: SpeechService | null | undefined;
    terminalManager: TerminalManager | null | undefined;
    dictation: { finalTimeoutMs?: number } | undefined;
    onLifecycleIntent: ((intent: SessionLifecycleIntent) => void) | undefined;
    scriptRuntimeStore: WorkspaceScriptRuntimeStore | null | undefined;
    onBranchChanged:
      | ((workspaceId: string, oldBranch: string | null, newBranch: string | null) => void)
      | undefined;
    getDaemonTcpPort: (() => number | null) | undefined;
    getDaemonTcpHost: (() => string | null) | undefined;
    resolveScriptHealth:
      | ((workspaceId: string, scriptName: string) => ScriptHealthState | null)
      | undefined;
  }): void {
    this.speech = params.speech ?? null;
    this.terminalManager = params.terminalManager ?? null;
    if (this.terminalManager) {
      this.unsubscribeTerminalActivity = this.terminalManager.subscribeTerminalActivity((event) => {
        const reason = resolveTerminalAttentionReason({
          attentionReason: event.activity?.attentionReason,
          previousState: event.previous?.state ?? null,
          state: event.activity?.state ?? null,
        });
        if (!reason) {
          return;
        }
        void this.broadcastTerminalAttention({
          terminalId: event.terminalId,
          cwd: event.cwd,
          ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}),
          terminalName: event.name,
          reason,
        }).catch((err) => {
          this.logger.warn(
            { err, terminalId: event.terminalId },
            "Failed to broadcast terminal attention",
          );
        });
      });
    }
    this.dictation = params.dictation ?? null;
    this.onLifecycleIntent = params.onLifecycleIntent ?? null;
    this.scriptRuntimeStore = params.scriptRuntimeStore ?? null;
    this.onBranchChanged = params.onBranchChanged ?? null;
    this.getDaemonTcpPort = params.getDaemonTcpPort ?? null;
    this.getDaemonTcpHost = params.getDaemonTcpHost ?? null;
    this.resolveScriptHealth = params.resolveScriptHealth ?? null;
  }

  private createWebSocketServer(
    server: HTTPServer,
    wsConfig: WebSocketServerConfig,
    _auth: DaemonAuthConfig | undefined,
  ): WebSocketServer {
    const wss = new WebSocketServer({
      server,
      path: "/ws",
      handleProtocols: (protocols) =>
        selectWebSocketProtocol(protocols, this.passwordStore.getPasswordHash()),
      verifyClient: ({ req }, callback) => {
        this.verifyWsUpgrade(
          req,
          wsConfig.getAllowedOrigins?.() ?? wsConfig.allowedOrigins ?? new Set(),
          wsConfig.getHostnames?.() ?? wsConfig.hostnames,
          callback,
        );
      },
    });
    wss.on("connection", (ws, request) => {
      void this.attachAuthenticatedSocket(
        Object.assign(ws, { maxFrameBytes: 512 * 1024 }),
        request,
      );
    });
    return wss;
  }

  private startRuntimeMetricsInterval(): void {
    this.eventLoopDelayMonitor = monitorEventLoopDelay({ resolution: 10 });
    this.eventLoopDelayMonitor.enable();
    const runtimeMetricsInterval = setInterval(() => {
      this.flushRuntimeMetrics();
    }, WS_RUNTIME_METRICS_FLUSH_MS);
    this.runtimeMetricsInterval = runtimeMetricsInterval;
    (runtimeMetricsInterval as unknown as { unref?: () => void }).unref?.();
  }

  private startApplicationSocketLeaseInterval(): void {
    const interval = setInterval(() => {
      for (const ws of this.applicationSocketLease.listExpired()) {
        this.closePhysicalSocket({
          ws,
          logMessage: "Closing physical WebSocket with expired application lease",
        });
      }
    }, APPLICATION_SOCKET_LEASE_CHECK_INTERVAL_MS);
    this.applicationSocketLeaseInterval = interval;
    (interval as unknown as { unref?: () => void }).unref?.();
  }

  // Main-loop stall visibility: terminal frames and agent traffic share one event
  // loop, so delay percentiles here are the ground truth for "the daemon is busy".
  private snapshotEventLoopDelay(): {
    p50Ms: number;
    p99Ms: number;
    maxMs: number;
  } | null {
    const monitor = this.eventLoopDelayMonitor;
    if (!monitor) {
      return null;
    }
    const toMs = (nanoseconds: number): number => Math.round(nanoseconds / 1e5) / 10;
    const snapshot = {
      p50Ms: toMs(monitor.percentile(50)),
      p99Ms: toMs(monitor.percentile(99)),
      maxMs: toMs(monitor.max),
    };
    monitor.reset();
    return snapshot;
  }

  private verifyWsUpgrade(
    req: IncomingMessage,
    allowedOrigins: Set<string>,
    hostnames: HostnamesConfig | undefined,
    callback: (res: boolean, code?: number, message?: string) => void,
  ): void {
    if (this.connectionLifecycle !== "accepting") {
      callback(
        false,
        503,
        this.connectionLifecycle === "starting" ? "Server starting" : "Server shutting down",
      );
      return;
    }

    const requestMetadata = extractSocketRequestMetadata(req);
    const origin = requestMetadata.origin;
    const requestHost = requestMetadata.host ?? null;
    if (requestHost && !isHostnameAllowed(requestHost, hostnames)) {
      this.incrementRuntimeCounter("hostRejected");
      this.logger.warn(
        { ...requestMetadata, host: requestHost },
        "Rejected connection from disallowed host",
      );
      callback(false, 403, "Host not allowed");
      return;
    }
    if (!origin || isDaemonOriginAllowed(origin, requestHost, allowedOrigins)) {
      callback(true);
    } else {
      this.incrementRuntimeCounter("originRejected");
      this.logger.warn({ ...requestMetadata, origin }, "Rejected connection from origin");
      callback(false, 403, "Origin not allowed");
    }
  }

  private async attachAuthenticatedSocket(ws: WebSocket, request: IncomingMessage): Promise<void> {
    ws.pause();
    try {
      const protocol = extractWsBearerProtocol(request.headers["sec-websocket-protocol"]);
      const token =
        extractHttpBearerToken(request.headers.authorization) ?? extractWsBearerToken(protocol);
      let admission: SessionAdmission | null = null;
      if (this.passwordStore.getPasswordHash() && token !== null) {
        const version = this.passwordStore.getVersion();
        const result = await this.passwordStore.verify(token);
        if (!result.ok) {
          ws.close(
            result.throttled ? 1013 : WS_CLOSE_DAEMON_AUTH_FAILED,
            result.throttled ? "Too many password attempts" : "Incorrect password",
          );
          return;
        }
        if (this.passwordStore.getVersion() !== version && this.passwordStore.getPasswordHash()) {
          ws.close(WS_CLOSE_DAEMON_AUTH_FAILED, "Incorrect password");
          return;
        }
        admission = {
          principalId: "owner",
          permissions: OWNER_PERMISSIONS,
          authMethod: "header_bearer",
        };
      }
      await this.attachSocket(ws, request, undefined, admission);
    } finally {
      ws.resume();
    }
  }

  public broadcast(message: WSOutboundMessage): void {
    if (message.type === "session") {
      if (message.message.type === "workspace_setup_progress") {
        const {
          workspaceId,
          subscriptionId: _subscriptionId,
          ...snapshot
        } = message.message.payload;
        this.workspaceSetupObservation.publish(workspaceId, snapshot);
        return;
      }
      for (const connection of new Set(this.sessions.values())) {
        connection.session.publish(message.message);
      }
      return;
    }
    const trustedSockets = [...this.sessions]
      .filter(([, connection]) => connection.kind === "trusted")
      .map(([ws]) => ws);
    this.sendMessageToSockets(trustedSockets, message);
  }

  public listTrustedSessions(): Session[] {
    return Array.from(
      new Set(
        [...this.sessions.values(), ...this.externalSessionsByKey.values()]
          .filter(
            (connection): connection is TrustedSessionConnection => connection.kind === "trusted",
          )
          .map((connection) => connection.session),
      ),
    );
  }

  public listSessions(): Session[] {
    return [
      ...new Set(
        [...this.sessions.values(), ...this.externalSessionsByKey.values()].map(
          (connection) => connection.session,
        ),
      ),
    ];
  }

  public toolHosts() {
    return createToolHosts(this.connectedHosts);
  }

  public async publishWorkspaceUpdates(workspaceIds: Iterable<string>): Promise<void> {
    const ids = [...workspaceIds];
    await Promise.all(
      this.listSessions().map((session) =>
        session.emitWorkspaceUpdatesForExternalWorkspaceIds(ids),
      ),
    );
  }

  public publishScriptStatusUpdate(message: ScriptStatusUpdateMessage): void {
    for (const session of this.listSessions()) session.emitServerMessage(message);
  }

  public publishProjectUpdate(update: ProjectUpdate): void {
    for (const session of this.listTrustedSessions()) {
      void session
        .emitProjectUpdate(update)
        .catch((error) => this.logger.warn({ err: error }, "Failed to publish project update"));
    }
  }

  public publishSpeechReadiness(readiness: SpeechReadinessSnapshot | null): void {
    this.updateServerCapabilities(buildServerCapabilities({ readiness }));
  }

  public updateServerCapabilities(capabilities: ServerCapabilities | null | undefined): void {
    const next = capabilities ?? undefined;
    if (areServerCapabilitiesEqual(this.serverCapabilities, next)) {
      return;
    }
    this.serverCapabilities = next;
    this.broadcastCapabilitiesUpdate();
  }

  public async attachExternalSocket(
    ws: WebSocketLike,
    metadata?: ExternalSocketMetadata,
    admission: SessionAdmission | null = null,
  ): Promise<void> {
    if (metadata?.transport === "relay") {
      this.incrementRuntimeCounter("relayExternalSocketAttached");
    }
    await this.attachSocket(ws, undefined, metadata, admission);
  }

  public async attachPluginSocket(
    pluginId: string,
    ws: WebSocketLike,
  ): Promise<{ closed: Promise<void> }> {
    if (this.connectionLifecycle === "stopping") {
      throw new Error(`Cannot attach plugin session while shutting down: ${pluginId}`);
    }
    let resolveClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    this.pluginSocketIds.set(ws, pluginId);
    this.pluginSocketCleanup.set(ws, resolveClosed);
    try {
      await this.attachSocket(ws, undefined, undefined, {
        principalId: "owner",
        permissions: OWNER_PERMISSIONS,
        authMethod: "plugin",
      });
    } catch (error) {
      this.pluginSocketIds.delete(ws);
      this.finishPluginSocketCleanup(ws);
      throw error;
    }
    return { closed };
  }

  public async attachHubSocket(
    ws: WebSocketLike,
    options: {
      daemonId: string;
      principalId?: string;
      sessionProtocol?: "legacy" | "session-v1";
      scopes?: readonly string[];
      permissions?: readonly DaemonPermission[];
      agents: HubExecutionAgents;
    },
  ): Promise<void> {
    if (this.connectionLifecycle !== "accepting") {
      ws.close(
        WS_CLOSE_SERVER_SHUTDOWN,
        this.connectionLifecycle === "starting" ? "Server starting" : "Server shutting down",
      );
      return;
    }

    const principalId = options.principalId ?? `hub:${options.daemonId}`;
    const permissions = options.permissions ?? permissionsForLegacyHubScopes(options.scopes ?? []);
    if (options.sessionProtocol === "session-v1") {
      await this.attachSocket(ws, undefined, undefined, {
        principalId,
        permissions,
        scopes: options.scopes,
        authMethod: "hub",
        hubExecutionAgents: options.agents,
      });
      return;
    }

    const connectionLogger = this.logger.child({
      connectionKind: "hub",
      daemonId: options.daemonId,
    });
    const session = this.createSocketSession({
      clientId: `hub:${options.daemonId}`,
      appVersion: null,
      clientCapabilities: null,
      permissions,
      scopes: options.scopes,
      sourceId: principalId,
      connectionLogger,
      onMessage: (message) => this.sendToClient(ws, wrapSessionMessage(message)),
      onMessageToSource: (source, message) => {
        if (source === ws) this.sendToClient(ws, wrapSessionMessage(message));
      },
      onBinaryMessageToSource: async (source, frame) => {
        if (source !== ws) throw new Error("Hub source is no longer attached");
        await this.sendBinaryToClientAndWait(ws, frame);
      },
      hubExecutionAgents: options.agents,
      listConnectedClients: (listOptions) =>
        this.listConnectedClientsForSession(session, listOptions),
      observeConnectedClients: (listener) => this.connectedClientsNotifier.observe(listener),
    });
    const connection: HubConnection = {
      kind: "hub",
      session,
      daemonId: options.daemonId,
      principalId,
      connectionLogger,
      socket: ws,
      connectedAt: new Date().toISOString(),
    };
    this.sessions.set(ws, connection);
    session.updateClientCapabilities(null, ws);
    this.bindSocketHandlers(ws);
    this.sendToClient(ws, this.createServerInfoMessage(connection));
    this.connectedClientsNotifier.notify();
    connectionLogger.info("Hub session attached");
  }

  public updatePrincipalPermissions(
    principalId: string,
    permissions: readonly DaemonPermission[],
  ): void {
    if (!permissions.includes("workspace.write")) {
      this.networkTunnel.revokePrincipal(principalId);
    }
    for (const [socket, link] of this.hostLinks) {
      if (this.sessions.get(socket)?.principalId === principalId) {
        link.close("permission_denied");
        this.hostLinks.delete(socket);
      }
    }
    for (const pending of this.pendingConnections.values()) {
      if (pending.admission?.principalId === principalId) {
        pending.admission = { ...pending.admission, permissions };
      }
    }
    for (const pending of this.pendingClientAdmissions.values()) {
      if (pending.admission.principalId === principalId) {
        pending.admission = {
          ...pending.admission,
          permissions: pending.hello.sessionPermissions
            ? permissions.filter((permission) =>
                pending.hello.sessionPermissions!.includes(permission),
              )
            : permissions,
        };
      }
    }
    for (const connection of new Set([
      ...this.sessions.values(),
      ...this.externalSessionsByKey.values(),
    ])) {
      if (connection.principalId === principalId) {
        connection.session.setPermissions(
          connection.kind === "trusted" && connection.permissionCeiling
            ? permissions.filter((permission) => connection.permissionCeiling!.includes(permission))
            : permissions,
        );
      }
    }
    this.connectedClientsNotifier.notify();
  }

  public prepareForShutdown(): void {
    this.connectionLifecycle = "stopping";
  }

  public beginAcceptingConnections(): void {
    if (this.connectionLifecycle === "starting") {
      this.connectionLifecycle = "accepting";
    }
  }

  public async close(): Promise<void> {
    this.clientAccessStore.dispose();
    this.prepareForShutdown();
    this.networkTunnel.close();
    for (const link of this.hostLinks.values()) link.close();
    this.hostLinks.clear();
    this.connectedClientsNotifier.close();
    await this.connectedHosts.close();
    this.agentQueue.close();
    await this.agentMessages.close();
    this.unsubscribeSpeechReadiness?.();
    this.unsubscribeSpeechReadiness = null;
    this.unsubscribeDaemonConfigChange?.();
    this.unsubscribeDaemonConfigChange = null;
    this.unsubscribePasswordChange?.();
    this.unsubscribePasswordChange = null;
    this.unsubscribeTerminalActivity?.();
    this.unsubscribeTerminalActivity = null;
    if (this.runtimeMetricsInterval) {
      clearInterval(this.runtimeMetricsInterval);
      this.runtimeMetricsInterval = null;
    }
    if (this.applicationSocketLeaseInterval) {
      clearInterval(this.applicationSocketLeaseInterval);
      this.applicationSocketLeaseInterval = null;
    }
    this.applicationSocketLease.clear();
    this.flushRuntimeMetrics({ final: true });
    this.eventLoopDelayMonitor?.disable();
    this.eventLoopDelayMonitor = null;

    const uniqueConnections = new Set<SessionConnection>([
      ...this.sessions.values(),
      ...this.externalSessionsByKey.values(),
    ]);

    const pendingSockets = new Set<WebSocketLike>([
      ...this.pendingConnections.keys(),
      ...this.pendingClientAdmissions.keys(),
    ]);
    for (const pending of this.pendingConnections.values()) {
      if (pending.helloTimeout) {
        clearTimeout(pending.helloTimeout);
        pending.helloTimeout = null;
      }
    }

    const cleanupPromises: Promise<void>[] = [];
    for (const connection of uniqueConnections) {
      const sockets = connection.kind === "trusted" ? [...connection.sockets] : [connection.socket];
      cleanupPromises.push(this.cleanupConnection(connection, "Server shutting down"));
      for (const ws of sockets) {
        cleanupPromises.push(
          new Promise<void>((resolve) => {
            // WebSocket.CLOSED = 3
            if (ws.readyState === 3) {
              resolve();
              return;
            }
            ws.once("close", () => resolve());
            ws.close();
          }),
        );
      }
    }

    for (const ws of pendingSockets) {
      cleanupPromises.push(
        new Promise<void>((resolve) => {
          if (ws.readyState === 3) {
            resolve();
            return;
          }
          ws.once("close", () => resolve());
          ws.close();
        }),
      );
    }

    const errors: unknown[] = [];
    const settled = await Promise.allSettled([
      ...cleanupPromises,
      ...this.pendingConnectionCleanups,
    ]);
    for (const result of settled) {
      if (result.status === "rejected") errors.push(result.reason);
    }
    const cleanup = async (operation: () => void | Promise<void>) => {
      try {
        await operation();
      } catch (error) {
        errors.push(error);
      }
    };
    await this.clientAccessOperations;
    await Promise.all(
      Array.from(this.clientAccessHistoryIds.values(), (historyId) =>
        this.clientAccessStore.endConnection(historyId),
      ),
    );
    this.clientAccessHistoryIds.clear();
    await cleanup(() => this.clientAccessStore.close());
    await cleanup(() => this.providerSnapshotManager.destroy());
    await cleanup(() => this.checkoutDiffManager.dispose());
    await cleanup(() => this.workspaceGitService.dispose());
    this.pendingConnections.clear();
    this.pendingClientAdmissions.clear();
    this.sessions.clear();
    this.socketIdentities.clear();
    this.externalSessionsByKey.clear();
    this.directUpgradeTokens.clear();
    await cleanup(() => this.wss.close());
    const directWss = this.directWss;
    this.directWss = null;
    if (directWss) {
      await cleanup(() => new Promise<void>((resolve) => directWss.close(() => resolve())));
    }
    const directHttpServer = this.directHttpServer;
    this.directHttpServer = null;
    if (directHttpServer) {
      await cleanup(() => directHttpServer.closeAllConnections());
      await cleanup(() => new Promise<void>((resolve) => directHttpServer.close(() => resolve())));
    }
    this.directCandidateBaseUrls = [];
    if (errors.length) throw errors[0];
  }

  private sendToClient(ws: WebSocketLike, message: WSOutboundMessage): void {
    this.sendMessageToSockets([ws], message);
  }

  private sendMessageToSockets(sockets: Iterable<WebSocketLike>, message: WSOutboundMessage): void {
    const readiness =
      message.type === "session" &&
      message.message.type === "status" &&
      message.message.payload.status === "server_info";
    const writableSockets = [...sockets].filter(
      (ws) =>
        this.ensureOutboundCapacity(ws, 0) &&
        (message.type !== "session" ||
          ((!readiness || this.sessions.get(ws)?.session.isUsageSourceReady(ws) !== false) &&
            this.sessions.get(ws)?.session.delivery.permits(ws, message.message) !== false)),
    );
    if (writableSockets.length === 0) {
      return;
    }

    let payload: string;
    try {
      payload = JSON.stringify(message);
    } catch (err) {
      this.logger.warn({ err }, "ws_serialize_failed");
      return;
    }

    const payloadBytes = outboundFrameByteLength(payload);
    for (const ws of writableSockets) {
      this.sendFrameToClient(ws, payload, payloadBytes, () => {
        this.runtimeMetrics.recordOutboundMessage(message, ws.bufferedAmount);
      });
    }
  }

  private sendBinaryToClient(ws: WebSocketLike, frame: Uint8Array): void {
    if (!this.sessions.get(ws)?.session.delivery.permitsBinary(ws, frame)) return;
    this.sendFrameToClient(ws, frame, outboundFrameByteLength(frame), () => {
      this.runtimeMetrics.recordOutboundBinaryFrame(ws.bufferedAmount);
    });
  }

  private async sendBinaryToClientAndWait(ws: WebSocketLike, frame: Uint8Array): Promise<void> {
    if (!this.sessions.get(ws)?.session.delivery.permitsBinary(ws, frame)) {
      throw new Error("Source binary delivery denied");
    }
    try {
      await this.sendSocketFrame(ws, frame, frame.byteLength, true);
      this.runtimeMetrics.recordOutboundBinaryFrame(ws.bufferedAmount);
    } catch (err) {
      this.logger.warn({ err }, "ws_send_failed");
      throw err;
    }
  }

  private sendFrameToClient(
    ws: WebSocketLike,
    frame: string | Uint8Array,
    frameBytes: number,
    recordSent: () => void,
  ): void {
    try {
      void this.sendSocketFrame(ws, frame, frameBytes)
        .then(recordSent)
        .catch((err) => this.logger.warn({ err }, "ws_send_failed"));
    } catch (err) {
      this.logger.warn({ err }, "ws_send_failed");
    }
  }

  private frameSocket(ws: WebSocketLike): FrameTransport {
    let transport = this.frameSockets.get(ws);
    if (!transport) {
      transport = new FrameTransport({
        frameBytes: ws.maxFrameBytes ?? 32 * 1024 * 1024,
        supportsConcurrentWrites: ws.supportsConcurrentWrites,
        onFailure: (err) =>
          this.closePhysicalSocket({
            ws,
            logMessage: "Closing physical WebSocket after outbound framing failure",
            logFields: { err },
          }),
        onProtocolError: () => ws.close(1002, "Invalid frame transport"),
        send: (frame, waitForDrain) => {
          const params = {
            socket: ws,
            frame,
            onHighWater: () => this.closeAtOutboundHighWater(ws),
          };
          if (waitForDrain)
            return sendBoundedPhysicalFrameAndWait(params).then((sent) => {
              if (!sent) throw new Error("Source is closed");
              return undefined;
            });
          if (!sendBoundedPhysicalFrame(params)) throw new Error("Source is closed");
        },
        deliver: (frame) =>
          this.handleRawMessage(ws, typeof frame === "string" ? frame : Buffer.from(frame)),
      });
      this.frameSockets.set(ws, transport);
    }
    return transport;
  }

  private socketBufferedAmount(ws: WebSocketLike): number | null {
    const queued = this.frameSockets.get(ws)?.queuedByteLength ?? 0;
    return typeof ws.bufferedAmount === "number" ? ws.bufferedAmount + queued : queued || null;
  }

  private sendSocketFrame(
    ws: WebSocketLike,
    frame: string | Uint8Array,
    bytes: number,
    waitForDrain = false,
  ): Promise<void> {
    const transport = this.frameSocket(ws);
    const admittedBytes = transport.isWriting
      ? bytes
      : Math.min(bytes, ws.maxFrameBytes ?? 32 * 1024 * 1024);
    if (!this.ensureOutboundCapacity(ws, admittedBytes))
      return Promise.reject(new Error("Source is closed"));
    return transport.send(frame, { waitForDrain, byteLength: bytes });
  }

  private sendHelloResponse(
    ws: WebSocketLike,
    connection: SessionConnection,
    hello: WSHelloMessage,
  ): void {
    // server_info must precede codec negotiation so the peer can decode the handshake.
    this.sendToClient(ws, this.createServerInfoMessage(connection));
    const transport = this.frameSocket(ws);
    transport.enabled = hello.capabilities?.[CLIENT_CAPS.binaryChunkingV1] === true;
    // COMPAT(frameCodecs): added in v0.20.0; older clients omit frame_codecs and stay uncompressed.
    const codecs = hello.capabilities?.[CLIENT_CAPS.frameCodecs];
    transport.codec = Array.isArray(codecs)
      ? this.frameCodecs.find((codec) => codecs.includes(codec.id))
      : undefined;
  }

  private ensureOutboundCapacity(ws: WebSocketLike, frameBytes: number): boolean {
    if (ws.readyState !== 1) return false;
    if (physicalSocketHasCapacity(ws, frameBytes)) return true;

    this.closeAtOutboundHighWater(ws);
    return false;
  }

  private closeAtOutboundHighWater(ws: WebSocketLike): void {
    this.closePhysicalSocket({
      ws,
      logMessage: "Closing physical WebSocket at outbound high-water mark",
      logFields: {
        bufferedAmount: ws.bufferedAmount,
        maxBufferedBytes: MAX_PHYSICAL_SOCKET_BUFFERED_BYTES,
      },
    });
  }

  private closePhysicalSocket(params: ClosePhysicalSocketParams): void {
    const { ws, logMessage, logFields } = params;
    this.applicationSocketLease.release(ws);
    if (ws.readyState !== 1) {
      return;
    }
    const identity = this.socketIdentities.get(ws);
    this.logger.warn(
      {
        ...(identity ? toConnectionLogFields(identity) : {}),
        ...logFields,
      },
      logMessage,
    );
    try {
      // A close frame queues behind application data, so it cannot enforce a
      // hard memory cutoff. Production transports expose terminate().
      if (ws.terminate) {
        ws.terminate();
      } else {
        ws.close();
      }
    } catch (err) {
      this.logger.warn(
        { err, ...(identity ? toConnectionLogFields(identity) : {}) },
        "ws_close_failed",
      );
    }
  }

  private sendToConnection(connection: SessionConnection, message: WSOutboundMessage): void {
    const sockets = connection.kind === "trusted" ? connection.sockets : [connection.socket];
    this.sendMessageToSockets(sockets, message);
  }

  private sendBinaryToConnection(connection: SessionConnection, frame: Uint8Array): void {
    if (connection.kind !== "trusted") {
      return;
    }
    for (const ws of connection.sockets) {
      this.sendBinaryToClient(ws, frame);
    }
  }

  private async attachSocket(
    ws: WebSocketLike,
    request?: unknown,
    metadata?: ExternalSocketMetadata,
    admission: SessionAdmission | null = null,
  ): Promise<void> {
    const pluginCanAttachDuringStartup =
      this.connectionLifecycle === "starting" && this.pluginSocketIds.has(ws);
    if (this.connectionLifecycle !== "accepting" && !pluginCanAttachDuringStartup) {
      try {
        ws.close(
          WS_CLOSE_SERVER_SHUTDOWN,
          this.connectionLifecycle === "starting" ? "Server starting" : "Server shutting down",
        );
      } catch {
        // ignore close errors
      }
      return;
    }

    const requestMetadata = extractSocketRequestMetadata(request);
    const identity = createWebSocketConnectionIdentity(requestMetadata, metadata);
    if (requestMetadata.localEndpoint)
      this.socketLocalEndpoints.set(ws, requestMetadata.localEndpoint);
    this.socketIdentities.set(ws, identity);
    const connectionLogger = this.logger.child(toConnectionLogFields(identity));

    const pending: PendingConnection = {
      connectionLogger,
      helloTimeout: null,
      identity,
      admission,
      authenticating: false,
    };
    const timeout = setTimeout(() => {
      if (this.pendingConnections.get(ws) !== pending) {
        return;
      }
      pending.helloTimeout = null;
      this.pendingConnections.delete(ws);
      pending.connectionLogger.warn(
        { ...toConnectionLogFields(identity), timeoutMs: HELLO_TIMEOUT_MS },
        "Closing connection due to missing hello",
      );
      try {
        ws.close(WS_CLOSE_HELLO_TIMEOUT, "Hello timeout");
      } catch {
        // ignore close errors
      }
    }, HELLO_TIMEOUT_MS);
    pending.helloTimeout = timeout;
    (timeout as unknown as { unref?: () => void }).unref?.();

    this.pendingConnections.set(ws, pending);
    this.incrementRuntimeCounter("connectedAwaitingHello");
    this.bindSocketHandlers(ws);

    pending.connectionLogger.info(
      {
        ...toConnectionLogFields(identity),
        totalPendingConnections: this.pendingConnections.size,
      },
      "Client connected; awaiting hello",
    );
  }

  private createSessionConnection(params: {
    ws: WebSocketLike;
    clientId: string;
    appVersion: string | null;
    clientCapabilities: Record<string, unknown> | null;
    clientType: WSHelloMessage["clientType"];
    clientInfo: NonNullable<WSHelloMessage["clientInfo"]> | null;
    servesHostLink: boolean;
    connectionLogger: pino.Logger;
    admission: SessionAdmission;
    ephemeralPluginId?: string;
  }): TrustedSessionConnection {
    const { ws, clientId, appVersion, clientCapabilities, connectionLogger } = params;
    let connection: TrustedSessionConnection | null = null;

    const session = this.createSocketSession({
      clientId,
      appVersion,
      clientCapabilities,
      permissions: params.admission.permissions,
      scopes: params.admission.scopes,
      sourceId: params.admission.principalId,
      getPasswordStatus: () => this.passwordStore.getStatus(),
      setDaemonPassword: (input) => {
        if (!connection) throw new Error("Session connection is not initialized");
        return this.handleSessionSetDaemonPassword(connection, input);
      },
      createNetworkTunnelTicket: (permissions) => {
        if (!connection) throw new Error("Session connection is not initialized");
        if (this.daemonConfigStore.get().externalProxy.enabled) {
          throw new Error("Raw network tunnels are unavailable under Host outbound policy");
        }
        return this.networkTunnel.createTicket({
          principalId: connection.principalId,
          permissions,
          sessionId: connection.session.getSessionId(),
        });
      },
      hubExecutionAgents: params.admission.hubExecutionAgents,
      listConnectedClients: (options) =>
        this.listConnectedClientsForSession(connection?.session ?? null, options),
      observeConnectedClients: (listener) => this.connectedClientsNotifier.observe(listener),
      connectionLogger,
      onMessage: (msg) => {
        if (!connection) {
          return;
        }
        this.sendToConnection(connection, wrapSessionMessage(msg));
      },
      onMessageToSource: (source, msg) => {
        if (!connection || !connection.sockets.has(source as WebSocketLike)) {
          return;
        }
        this.sendToClient(source as WebSocketLike, wrapSessionMessage(msg));
      },
      onBinaryMessage: (frame) => {
        if (!connection) {
          return;
        }
        this.sendBinaryToConnection(connection, frame);
      },
      onBinaryMessageToSource: async (source, frame) => {
        if (!connection || !connection.sockets.has(source as WebSocketLike)) {
          throw new Error("File transfer source socket is no longer attached");
        }
        await this.sendBinaryToClientAndWait(source as WebSocketLike, frame);
      },
      getTransportBufferedAmount: (source) => {
        if (!connection) {
          return null;
        }
        if (source) return this.socketBufferedAmount(source as WebSocketLike);
        // Relay-attached sockets are a WebSocketLike that doesn't expose
        // bufferedAmount. Return null when no socket gives a signal so the
        // terminal fallback can't mistake "no signal" for "client keeping up";
        // a direct ws reports its real buffered bytes (0 when drained).
        let maxBuffered: number | null = null;
        for (const socket of connection.sockets) {
          const buffered = this.socketBufferedAmount(socket);
          if (buffered !== null) maxBuffered = Math.max(maxBuffered ?? 0, buffered);
        }
        return maxBuffered;
      },
      onLifecycleIntent: (intent) => {
        this.onLifecycleIntent?.(intent);
      },
      hubRelationships: this.hubRelationships ?? undefined,
    });

    connection = {
      kind: "trusted",
      session,
      clientId,
      appVersion,
      clientCapabilities,
      connectionLogger,
      sockets: new Set([ws]),
      externalDisconnectCleanupTimeout: null,
      ...(params.ephemeralPluginId ? { ephemeralPluginId: params.ephemeralPluginId } : {}),
      principalId: params.admission.principalId,
      authMethod: params.admission.authMethod ?? "unprotected",
      sessionKey: sessionConnectionKey(clientId, params.admission),
      clientType: params.clientType,
      clientInfo: params.clientInfo,
      connectedAt: new Date().toISOString(),
      servesHostLink: params.servesHostLink,
      lastIdentity: this.toConnectedClientIdentity(ws, this.socketIdentities.get(ws)),
      viaSessionId: this.socketViaSessionIds.get(ws) ?? null,
    };
    session.updateClientCapabilities(clientCapabilities, ws);
    return connection;
  }

  private createSocketSession(options: SocketSessionOptions): Session {
    return new Session({
      personaParity: this.personaParity,
      tunnelManager: this.tunnelManager ?? undefined,
      getSourceLocalEndpoint: (source) => this.socketLocalEndpoints.get(source),
      getConnectedHostBufferedAmount: () => {
        let total = 0;
        for (const socket of this.sessions.keys()) {
          if (socket instanceof VirtualHostSocket) continue;
          const buffered = this.socketBufferedAmount(socket);
          if (buffered === null) return null;
          total += buffered;
        }
        return total;
      },
      publishWorkspaceArchiveUpdates: (workspaceIds) => this.publishWorkspaceUpdates(workspaceIds),
      publishScriptStatusUpdate: (message) => this.publishScriptStatusUpdate(message),
      helperInstallService: this.helperInstallService,
      browserToolsBroker: this.browserToolsBroker,
      canUseProjectBrowserProxy: (source) =>
        this.socketIdentities.get(source as WebSocketLike)?.projectBrowserProxy === true,
      usageLedger: getUsageLedger(this),
      modelApi: getModelApiRuntime(this),
      executionProfile: getExecutionProfileRuntime(this),
      externalSession: getExternalSessionRuntime(this),
      clientId: options.clientId,
      appVersion: options.appVersion,
      clientCapabilities: options.clientCapabilities,
      permissions: options.permissions,
      scopes: options.scopes,
      sourceId: options.sourceId,
      getPasswordStatus: options.getPasswordStatus,
      setDaemonPassword: options.setDaemonPassword,
      createNetworkTunnelTicket: options.createNetworkTunnelTicket,
      connectedHosts: this.connectedHosts,
      listConnectedClients: options.listConnectedClients,
      observeConnectedClients: options.observeConnectedClients,
      onMessage: options.onMessage,
      onMessageToSource: options.onMessageToSource,
      onBinaryMessage: options.onBinaryMessage,
      onBinaryMessageToSource: options.onBinaryMessageToSource,
      getTransportBufferedAmount: options.getTransportBufferedAmount,
      onLifecycleIntent: options.onLifecycleIntent,
      logger: options.connectionLogger.child({ module: "session" }),
      onWorkspaceRecovered: async (workspace) => {
        await Promise.all(
          this.listTrustedSessions().map((activeSession) =>
            activeSession.refreshRecoveredWorkspaceForExternalMutation(workspace),
          ),
        );
      },
      downloadTokenStore: this.downloadTokenStore,
      pushNotifications: this.pushNotifications,
      paseoHome: this.paseoHome,
      userHome: this.userHome,
      worktreesRoot: this.worktreesRoot,
      agentManager: this.agentManager,
      agentStorage: this.agentStorage,
      messageReceipts: this.messageReceipts,
      agentMessages: this.agentMessages,
      agentQueue: this.agentQueue,
      creationService: this.creationService,
      projectRegistry: this.projectRegistry,
      workspaceRegistry: this.workspaceRegistry,
      workspaceLabelService: this.workspaceLabelService ?? undefined,
      directorySync: this.directorySync,
      scheduleService: this.scheduleService,
      workflowService: this.workflowService,
      loopService: this.loopService ?? undefined,
      checkoutDiffManager: this.checkoutDiffManager,
      github: this.github,
      workspaceGitService: this.workspaceGitService,
      workspaceRuntimeStore: this.workspaceRuntimeStore,
      workspaceAutoName: this.workspaceAutoName,
      daemonConfigStore: this.daemonConfigStore,
      pluginRuntime: this.pluginRuntime,
      orchestrationSkills: this.orchestrationSkills,
      mcpBaseUrl: this.mcpBaseUrl,
      stt: () => this.speech?.resolveStt() ?? null,
      sttLanguage: this.speech?.resolveSttLanguage() ?? "en",
      tts: () => this.speech?.resolveTts() ?? null,
      speechModels: this.speech,
      terminalManager: this.terminalManager,
      providerSnapshotManager: this.providerSnapshotManager,
      hubExecutionAgents: options.hubExecutionAgents,
      hubRelationships: options.hubRelationships,
      scriptRuntimeStore: this.scriptRuntimeStore ?? undefined,
      workspaceSetupObservation: this.workspaceSetupObservation,
      workspaceSetupRuntime: this.workspaceSetupRuntime,
      workspaceArchiveOperations: this.workspaceArchiveOperations,
      onBranchChanged: this.onBranchChanged ?? undefined,
      getDaemonTcpPort: this.getDaemonTcpPort ?? undefined,
      getDaemonTcpHost: this.getDaemonTcpHost ?? undefined,
      resolveScriptHealth: this.resolveScriptHealth ?? undefined,
      voice: {
        turnDetection: () => this.speech?.resolveTurnDetection() ?? null,
      },
      voiceBridge: {
        registerVoiceSpeakHandler: (agentId, handler) => {
          this.voiceSpeakHandlers.set(agentId, handler);
        },
        unregisterVoiceSpeakHandler: (agentId) => {
          this.voiceSpeakHandlers.delete(agentId);
        },
        registerVoiceCallerContext: (agentId, context) => {
          this.voiceCallerContexts.set(agentId, context);
        },
        unregisterVoiceCallerContext: (agentId) => {
          this.voiceCallerContexts.delete(agentId);
        },
      },
      dictation:
        this.dictation || this.speech
          ? {
              finalTimeoutMs: this.dictation?.finalTimeoutMs,
              stt: () => this.speech?.resolveDictationStt() ?? null,
              sttLanguage: this.speech?.resolveDictationSttLanguage() ?? "en",
              getSpeechReadiness: () => this.speech!.getReadiness(),
            }
          : undefined,
      serverId: this.serverId,
      daemonVersion: this.daemonVersion,
      daemonRuntimeConfig: this.daemonRuntimeConfig,
      getWebSocketRuntimeMetrics: () => this.lastRuntimeMetricsSnapshot,
      larkChannelService: this.larkChannelService,
      wecomChannelStore: this.wecomChannelStore,
      wecomChannelService: this.wecomChannelService,
      wecomChannelManagement: this.wecomChannelManagement,
      miniappContactStore: this.miniappContactStore,
      assistantStore: this.assistantStore,
      memoryService: this.memoryService,
      cloudDocumentCacheService: this.cloudDocumentCacheService,
      teamStore: this.teamStore,
      mcpStore: this.mcpStore,
      skillStore: this.skillStore,
      pluginService: this.pluginService,
      bytedcliLarkAuthService: this.bytedcliLarkAuthService,
    });
  }

  private clearPendingConnection(ws: WebSocketLike): PendingConnection | null {
    const pending = this.pendingConnections.get(ws);
    if (!pending) {
      return null;
    }
    if (pending.helloTimeout) {
      clearTimeout(pending.helloTimeout);
      pending.helloTimeout = null;
    }
    this.pendingConnections.delete(ws);
    return pending;
  }

  // oxlint-disable-next-line complexity
  private async handleHello(params: {
    ws: WebSocketLike;
    message: WSHelloMessage;
    pending: PendingConnection;
  }): Promise<void> {
    const { ws, message, pending } = params;
    if (pending.authenticating) return;
    pending.authenticating = true;

    if (message.protocolVersion < 1) {
      this.clearPendingConnection(ws);
      pending.connectionLogger.warn(
        {
          receivedProtocolVersion: message.protocolVersion,
          expectedProtocolVersion: WS_PROTOCOL_VERSION,
        },
        "Rejected hello due to protocol version mismatch",
      );
      await this.rejectHello(ws, message, { reason: "incompatible_protocol", accepts: [] });
      return;
    }

    const clientId = message.clientId.trim();
    if (clientId.length === 0) {
      this.clearPendingConnection(ws);
      pending.connectionLogger.warn("Rejected hello with empty clientId");
      try {
        ws.close(WS_CLOSE_INVALID_HELLO, "Invalid hello");
      } catch {
        // ignore close errors
      }
      return;
    }

    const pluginId = this.pluginSocketIds.get(ws);
    const expectedPluginClientId = pluginId ? `plugin:${pluginId}` : null;
    if (
      (expectedPluginClientId !== null && clientId !== expectedPluginClientId) ||
      (expectedPluginClientId === null && clientId.startsWith("plugin:"))
    ) {
      this.clearPendingConnection(ws);
      pending.connectionLogger.warn({ clientId }, "Rejected reserved plugin clientId");
      try {
        ws.close(WS_CLOSE_INVALID_HELLO, "Invalid plugin clientId");
      } catch {
        // ignore close errors
      }
      return;
    }

    if (message.clientType === "hub" && pending.admission?.authMethod !== "hub") {
      this.clearPendingConnection(ws);
      ws.close(WS_CLOSE_INVALID_HELLO, "Hub sessions require authenticated admission");
      return;
    }
    if (!pending.admission) {
      const version = this.passwordStore.getVersion();
      const resolved = await resolveSessionAdmission({
        credential: message.auth,
        passwordHash: this.passwordStore.getPasswordHash(),
        localCredential: this.credentialSource?.localCredential?.() ?? null,
        verifyPassword: (candidate) => this.passwordStore.verify(candidate),
      });
      if (this.pendingConnections.get(ws) !== pending) return;
      if ("rejection" in resolved) {
        this.clearPendingConnection(ws);
        if (resolved.rejection === "throttled") {
          ws.close(1013, "Too many password attempts");
        } else {
          await this.rejectHello(ws, message, {
            reason: resolved.rejection,
            accepts: ["password"],
          });
        }
        return;
      }
      if (
        resolved.admission.authMethod !== "local_credential" &&
        this.passwordStore.getVersion() !== version &&
        this.passwordStore.getPasswordHash()
      ) {
        this.clearPendingConnection(ws);
        await this.rejectHello(ws, message, {
          reason: message.auth ? "incorrect_password" : "password_required",
          accepts: ["password"],
        });
        return;
      }
      pending.admission = resolved.admission;
    }
    const baseAdmission = pending.admission;
    await this.runClientAccessOperation(() =>
      this.completeHelloAdmission(ws, pending, message, clientId, baseAdmission, pluginId),
    );
  }

  private async completeHelloAdmission(
    ws: WebSocketLike,
    pending: PendingConnection,
    message: WSHelloMessage,
    clientId: string,
    baseAdmission: SessionAdmission,
    pluginId?: string,
  ): Promise<void> {
    if (!this.isHelloSocketActive(ws, pending.identity)) return;
    const admission = message.sessionPermissions
      ? {
          ...baseAdmission,
          permissions: baseAdmission.permissions.filter((permission) =>
            message.sessionPermissions!.includes(permission),
          ),
        }
      : baseAdmission;
    const clientHello: ClientHelloMessage = {
      ...message,
      clientId,
      clientType: message.clientType,
    };
    pending.identity.clientId = clientId;
    if (message.appVersion) {
      pending.identity.appVersion = message.appVersion;
    }

    if (
      pending.identity.directUpgradeClientId &&
      pending.identity.directUpgradeClientId !== clientId
    ) {
      this.clearPendingConnection(ws);
      pending.connectionLogger.warn(
        {
          expectedClientId: pending.identity.directUpgradeClientId,
          receivedClientId: clientId,
        },
        "Rejected LAN direct upgrade for mismatched client",
      );
      try {
        ws.close(WS_CLOSE_DIRECT_UPGRADE_DENIED, "Direct upgrade client mismatch");
      } catch {
        // ignore
      }
      return;
    }

    const approvedClient = await this.clientAccessStore.get(clientId);
    if (!this.isHelloSocketActive(ws, pending.identity)) return;
    if (
      message.clientType !== "hub" &&
      this.requiresClientApproval(
        clientHello,
        pending.identity,
        admission,
        approvedClient,
        pluginId,
      )
    ) {
      this.clearPendingConnection(ws);
      this.pendingClientAdmissions.set(ws, {
        connectionLogger: pending.connectionLogger.child({ clientId }),
        identity: pending.identity,
        hello: { ...message, clientId, clientType: message.clientType },
        admission,
        requestedAt: new Date().toISOString(),
      });
      this.sendClientApprovalRequired(ws);
      pending.connectionLogger.info(
        { ...toConnectionLogFields(pending.identity) },
        "Client connection waiting for approval",
      );
      return;
    }

    await this.refreshApprovedClient(clientHello, pending.identity, approvedClient);
    await this.acceptApprovedHello({
      ws,
      message: clientHello,
      identity: pending.identity,
      connectionLogger: pending.connectionLogger,
      pluginId,
      admission,
    });
  }

  private requiresClientApproval(
    hello: ClientHelloMessage,
    identity: WebSocketConnectionIdentity,
    admission: SessionAdmission,
    approved: ApprovedClientAccessRecord | null,
    pluginId?: string,
  ): boolean {
    if (hello.clientType === "hub" || pluginId || admission.authMethod === "hub") return false;
    if (approved?.paused) return true;
    return (
      identity.peer === "external" &&
      this.daemonConfigStore.get().clientAccess.requireApproval &&
      approved?.paused !== false
    );
  }

  private async refreshApprovedClient(
    message: ClientHelloMessage,
    identity: WebSocketConnectionIdentity,
    approvedClient: ApprovedClientAccessRecord | null,
  ): Promise<void> {
    if (
      message.clientType !== "hub" &&
      identity.peer === "external" &&
      approvedClient &&
      !approvedClient.paused
    ) {
      await this.clientAccessStore.approve(
        {
          clientId: message.clientId,
          clientName: message.clientName ?? approvedClient.clientName,
          clientHostname:
            resolveClientHostname(message.clientHostname, identity.remoteAddress) ??
            approvedClient.clientHostname,
          clientType: message.clientType,
          appVersion: message.appVersion ?? null,
          remoteAddress: identity.remoteAddress ?? approvedClient.remoteAddress,
          remotePort: identity.remotePort ?? approvedClient.remotePort,
          transport: identity.transport,
          peer: identity.peer,
          requestedAt: approvedClient.requestedAt,
        },
        approvedClient.approvedAt,
      );
    }
  }

  private async rejectHello(
    ws: WebSocketLike,
    hello: WSHelloMessage,
    rejection: HelloRejectionSpec,
  ): Promise<void> {
    const frame = formatHelloRejectedFrame(hello, rejection);
    if (frame) {
      try {
        await ws.send(JSON.stringify(frame));
      } catch {
        // The close reason remains the compatibility signal.
      }
    }
    try {
      ws.close(
        rejection.reason === "incompatible_protocol"
          ? WS_CLOSE_INCOMPATIBLE_PROTOCOL
          : WS_CLOSE_DAEMON_AUTH_FAILED,
        closeReasonForHelloRejection(rejection.reason),
      );
    } catch {
      // The transport may already be closed.
    }
  }

  private runClientAccessOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.clientAccessOperations.then(operation);
    this.clientAccessOperations = result.catch(() => {});
    return result;
  }

  private isHelloSocketActive(ws: WebSocketLike, identity: WebSocketConnectionIdentity): boolean {
    return (
      this.connectionLifecycle !== "stopping" &&
      ws.readyState === 1 &&
      this.socketIdentities.get(ws) === identity
    );
  }

  private async recordClientAccessHello(params: {
    ws: WebSocketLike;
    message: ClientHelloMessage;
    identity: WebSocketConnectionIdentity;
    pluginId?: string;
  }): Promise<boolean> {
    const { ws, message, identity, pluginId } = params;
    if (!this.isHelloSocketActive(ws, identity)) return false;
    if (pluginId || message.clientType === "hub") return true;
    const clientId = message.clientId.trim();
    if (!this.clientAccessHistoryIds.has(ws)) {
      const historyId = await this.clientAccessStore.startConnection({
        clientId,
        clientName: message.clientName ?? null,
        clientHostname: resolveClientHostname(message.clientHostname, identity.remoteAddress),
        clientType: message.clientType,
        appVersion: message.appVersion ?? null,
        remoteAddress: identity.remoteAddress ?? null,
        remotePort: identity.remotePort ?? null,
        transport: identity.transport,
        peer: identity.peer,
      });
      if (!this.isHelloSocketActive(ws, identity)) {
        await this.clientAccessStore.endConnection(historyId);
        return false;
      }
      this.clientAccessHistoryIds.set(ws, historyId);
    }
    const approved = await this.clientAccessStore.get(clientId);
    if (!this.isHelloSocketActive(ws, identity)) return false;
    if (approved) {
      this.implicitlyAllowedClientAccess.delete(clientId);
      await this.clientAccessStore.markConnected(clientId);
    } else {
      this.recordImplicitlyAllowedClientAccess(message, identity);
    }
    return this.isHelloSocketActive(ws, identity);
  }

  // oxlint-disable-next-line complexity -- Resume and isolated plugin sessions share the audited handshake path.
  private async acceptApprovedHello(params: {
    ws: WebSocketLike;
    message: ClientHelloMessage;
    identity: WebSocketConnectionIdentity;
    connectionLogger: pino.Logger;
    pluginId?: string;
    admission: SessionAdmission;
  }): Promise<void> {
    const { ws, message, identity, connectionLogger: baseLogger, pluginId } = params;
    const clientId = message.clientId.trim();
    if (!(await this.recordClientAccessHello(params))) return;
    this.clearPendingConnection(ws);
    this.pendingClientAdmissions.delete(ws);
    if (
      !pluginId &&
      identity.transport === "direct" &&
      identity.peer !== "external" &&
      getBrowserHostCapability(message.capabilities ?? null)?.projectProxy === true
    ) {
      identity.projectBrowserProxy = true;
    }
    const sessionKey = sessionConnectionKey(clientId, params.admission);
    const existing = pluginId ? undefined : this.externalSessionsByKey.get(sessionKey);
    if (existing) {
      this.incrementRuntimeCounter("helloResumed");
      for (const socket of existing.sockets) {
        this.hostLinks.get(socket)?.close("permission_denied");
        this.hostLinks.delete(socket);
      }
      existing.permissionCeiling = message.sessionPermissions
        ? [...message.sessionPermissions]
        : undefined;
      existing.session.setPermissions(params.admission.permissions);
      existing.session.setScopes(params.admission.scopes ?? ["*"]);
      existing.session.setRouted(message.routed === true);
      this.assignHostSource(existing, message, params.admission.principalId, pluginId);
      if (existing.externalDisconnectCleanupTimeout) {
        clearTimeout(existing.externalDisconnectCleanupTimeout);
        existing.externalDisconnectCleanupTimeout = null;
      }
      const newAppVersion = message.appVersion ?? null;
      if (newAppVersion && newAppVersion !== existing.appVersion) {
        existing.appVersion = newAppVersion;
        existing.session.updateAppVersion(newAppVersion);
      }
      const newClientCapabilities = message.capabilities ?? null;
      // COMPAT(selectiveAgentTimeline): added in v0.1.106. Every capable resumed
      // hello resets membership before server_info so stale retained-session
      // state cannot leak. Remove after 2027-01-12.
      existing.session.updateClientCapabilities(newClientCapabilities, ws);
      if (
        JSON.stringify(existing.clientCapabilities ?? null) !==
        JSON.stringify(newClientCapabilities ?? null)
      ) {
        existing.clientCapabilities = newClientCapabilities;
      }
      existing.sockets.add(ws);
      existing.clientType = message.clientType;
      existing.clientInfo = message.clientInfo ?? null;
      existing.servesHostLink ||= message.hostLink === true;
      existing.lastIdentity = this.toConnectedClientIdentity(ws, identity);
      existing.viaSessionId = this.socketViaSessionIds.get(ws) ?? null;
      this.sessions.set(ws, existing);
      identity.sessionId = existing.session.getSessionId();
      this.connectedClientsNotifier.notify();
      this.activateUsageSourceAndSendReady(ws, existing, message, () =>
        this.sendDirectConnectionOffer(ws, identity, clientId),
      );
      baseLogger.info(
        {
          ...toConnectionLogFields(identity),
          resumed: true,
          totalSessions: this.sessions.size,
        },
        "Client connected via hello",
      );
      return;
    }

    const connectionLogger = baseLogger.child({ clientId });
    this.incrementRuntimeCounter("helloNew");
    const connection = this.createSessionConnection({
      ws,
      clientId,
      appVersion: message.appVersion ?? null,
      clientCapabilities: message.capabilities ?? null,
      clientType: message.clientType,
      clientInfo: message.clientInfo ?? null,
      servesHostLink: message.hostLink === true,
      connectionLogger,
      admission: params.admission,
      ...(pluginId ? { ephemeralPluginId: pluginId } : {}),
    });
    this.sessions.set(ws, connection);
    connection.permissionCeiling = message.sessionPermissions
      ? [...message.sessionPermissions]
      : undefined;
    connection.session.setRouted(message.routed === true);
    this.assignHostSource(connection, message, params.admission.principalId, pluginId);
    if (!pluginId) this.externalSessionsByKey.set(sessionKey, connection);
    identity.sessionId = connection.session.getSessionId();
    this.connectedClientsNotifier.notify();
    this.activateUsageSourceAndSendReady(ws, connection, message, () => {
      if (!pluginId) this.sendDirectConnectionOffer(ws, identity, clientId);
    });
    connection.connectionLogger.info(
      {
        ...toConnectionLogFields(identity),
        resumed: false,
        totalSessions: this.sessions.size,
      },
      "Client connected via hello",
    );
  }

  private activateUsageSourceAndSendReady(
    ws: WebSocketLike,
    connection: SessionConnection,
    hello: WSHelloMessage,
    onReady: () => void,
  ): void {
    void connection.session
      .activateUsageSource(ws)
      .then(() => {
        if (
          this.sessions.get(ws) === connection &&
          ws.readyState === 1 &&
          this.connectionLifecycle !== "stopping"
        ) {
          // 用量初始化完成后才发送首次明文确认，并在确认之后协商帧编码。
          this.sendHelloResponse(ws, connection, hello);
          onReady();
        }
        return undefined;
      })
      .catch((error: unknown) => {
        if (this.sessions.get(ws) !== connection || ws.readyState !== 1) return;
        connection.connectionLogger.warn({ error }, "Usage live boundary activation failed");
        try {
          ws.close(1011, "Usage live boundary unavailable");
        } catch {
          // A concurrently closed socket has no readiness to publish.
        }
      });
  }

  private sendClientApprovalRequired(ws: WebSocketLike): void {
    this.sendToClient(ws, {
      type: "connection.approval_required",
      message: CLIENT_ACCESS_DENIED_MESSAGE,
    });
  }

  private assignHostSource(
    connection: SessionConnection,
    hello: WSHelloMessage,
    principalId: string,
    pluginId?: string,
  ): void {
    if (pluginId) return;
    const producer = hello.producer;
    connection.session.setHostSource(
      hello.routed && producer
        ? `route:${[principalId, producer.serverId, producer.sourceId].map(encodeURIComponent).join(":")}`
        : principalId,
    );
  }

  // oxlint-disable-next-line complexity
  private buildServerInfoStatusPayload(connection?: SessionConnection): ServerInfoStatusPayload {
    return {
      status: "server_info",
      protocolVersion: WS_PROTOCOL_VERSION,
      serverId: this.serverId,
      hostname: getHostname(),
      version: this.daemonVersion,
      sourceId: connection?.session.getHostSourceId() ?? "owner",
      permissions: connection?.session.getPermissions() ?? [...OWNER_PERMISSIONS],
      passwordConfigured: this.passwordStore.getStatus().configured,
      passwordManagedByEnv: this.passwordStore.getStatus().managedByEnv,
      localCredentialAuth:
        connection?.kind === "trusted" && connection.authMethod === "local_credential",
      // COMPAT(desktopManaged): added in v0.1.X, remove optional parsing after 2027-01-16.
      desktopManaged: this.daemonRuntimeConfig?.desktopManaged === true,
      ...(this.daemonRuntimeConfig?.relayDeviceType
        ? { relayDeviceType: this.daemonRuntimeConfig.relayDeviceType }
        : {}),
      ...(this.serverCapabilities ? { capabilities: this.serverCapabilities } : {}),
      features: {
        ...(this.personaParity ? { personaParity: true } : {}),
        ownedSubscriptions: true,
        usageSources: true,
        usageSetting: true,
        daemonPasswordManagement: true,
        networkTunnel: !this.daemonConfigStore.get().externalProxy.enabled,
        relayProtectedSecurity: true,
        connectedHosts: true,
        hostMultiplexing: true,
        connectedClients: true,
        providerInstallation: true,
        modelSources: true,
        modelSourcePrune: true,
        providerOptionControls: true,
        entityMetadata: true,
        diffSubscription: true,
        binaryChunkingV1: true,
        ...(this.frameCodecs.length > 0
          ? { frameCodecs: this.frameCodecs.map((codec) => codec.id) }
          : {}),
        agentRequestReceipts: true,
        workspaceRequestReceipts: true,
        creationLifecycle: true,
        hubAgentRpc: true,
        backgroundWorkspaces: true,
        backgroundAgents: true,
        workspaceBaseBranch: true,
        checkoutWorktreeList: true,
        worktreeRefActions: true,
        terminalCollection: true,
        workspaceSetupRun: true,
        workspaceSetupObservation: true,
        workspaceSortTimes: true,
        ...this.buildOptionalServerFeatures(),
        speechSettings: true,
        pushNotificationPreferences: true,
        daemonToolsConfig: true,
        cliLoginBytedcli: true,
        cliLoginCustomAdapters: true,
        idleRuntimeCleanupSetting: true,
        resumeOnStartupSetting: true,
        metadataGenerationInstructions: true,
        "terminal-palette-ownership": true,
        "terminal-grapheme-widths": true,
        workspaceTerminals: true,
        timelineRewindOperations: true,
        providerSwitching: true,
        projectSuggestions: true,
        workspaceArchiveUndo: true,
        fileByteWrites: true,
        terminalsSurviveRestart: true,
        agentBackgroundWork: true,
        agentBackgroundWorkStop: true,
        projectedSubagentTimeline: true,
        wholeTurnTimeline: true,
        providerSubagentNesting: true,
        workspaceMarkUnread: true,
        hopliteProvider: this.providerSnapshotManager.supportsConfigRequiredProvider("hoplite"),
        fxProvider: this.providerSnapshotManager.supportsConfigRequiredProvider("fx"),
        gooseProvider: this.providerSnapshotManager.supportsConfigRequiredProvider("goose"),
        hermesProvider: this.providerSnapshotManager.supportsConfigRequiredProvider("hermes"),
        importSessionSearch: true,
        timelineFreshnessCheck: true,
        explicitEventSubscriptions: true,
        agentMessageProvenance: true,
        agentMessageBatching: true,
        agentActiveTurnBehaviors: true,
        nonAgentMessageQueue: true,
        agentMessageQueue: true,
        projectCustomIcon: true,
        fsEntryOps: true,
        fsEntryDuplicate: true,
        checkoutDiscardChanges: true,
        checkoutDiffAll: true,
        routedNetworkTunnel: !this.daemonConfigStore.get().externalProxy.enabled,
        providerShownModels: true,
        uploadedImageAttachments: true,
        cliToolCatalog: true,
        processManagement: true,
        systemProcesses: process.platform === "darwin" || process.platform === "linux",
        systemResources: process.platform === "darwin" || process.platform === "linux",
        customScriptTools: true,
        usageAnalytics: getUsageLedger(this) !== undefined,
        usageScopes: getUsageLedger(this) !== undefined,
        usageLiveAlerts: getUsageLedger(this) !== undefined,
        // Status RPCs are available even when the inference runtime is disabled.
        modelApi: true,
        executionProfile: getExecutionProfileRuntime(this) !== undefined,
        externalSession: getExternalSessionRuntime(this) !== undefined,
        runLiveness: true,
        confirmedRecovery: true,
        // COMPAT(daemonQueuedInput): added in v0.7. The daemon owns queued-input
        // delivery once advertised; the App relies on this flag rather than the
        // legacy local auto-drain.
        daemonQueuedInput: true,
        // COMPAT(directorySync): added in v0.3.x, remove gate after 2027-02-12.
        directorySync: true,
        // COMPAT(workspaceLabels): added in v0.5.0, remove after 2027-08-14.
        ...(this.workspaceLabelService ? { workspaceLabels: true } : {}),
        // COMPAT(providersSnapshot): keep optional until all clients rely on snapshot flow.
        providersSnapshot: true,
        // COMPAT(providersSnapshotCwd): added in v0.3.2, remove gate after 2027-02-10.
        providersSnapshotCwd: true,
        // COMPAT(checkoutForgeSetAutoMerge): added in v0.1.106, remove old
        // checkoutGithubSetAutoMerge fallback after 2026-12-28.
        checkoutForgeSetAutoMerge: true,
        // COMPAT(checkoutGithubSetAutoMerge): added in v0.1.75, remove gate after 2026-11-13.
        checkoutGithubSetAutoMerge: true,
        githubCheckDetails: true,
        // COMPAT(forgeCheckDetails): added in v0.1.106, remove githubCheckDetails fallback after 2026-12-28.
        forgeCheckDetails: true,
        // COMPAT(forgeSearch): added in v0.1.106, remove github_search fallback after 2026-12-28.
        forgeSearch: true,
        // COMPAT(daemonStatusRpc): added in v0.1.76, remove gate after 2026-11-18.
        ...(this.advertiseDaemonStatusRpc ? { daemonStatusRpc: true } : {}),
        // COMPAT(bytedcliLarkAuth): added in v0.7.0, remove gate after 2027-10-16.
        bytedcliLarkAuth: true,
        // COMPAT(daemonConfigReload): added in v0.4.0, remove gate after 2027-02-14.
        daemonConfigReload: true,
        // COMPAT(daemonResourceRefresh): added on 2026-12-22, remove gate after 2027-12-22.
        daemonResourceRefresh: true,
        // COMPAT(relayConfig): added in v0.2.6, remove gate after 2027-01-31.
        ...(this.advertiseRelayConfig ? { relayConfig: true } : {}),
        ...(this.advertiseProjectExternalProxy ? { projectExternalProxy: true } : {}),
        ...(this.advertiseProjectHttpsInspection
          ? { projectHttpsPathCapture: true, projectHttpsControlLevel: true }
          : {}),
        // COMPAT(linuxHelperInstall): added in v0.7.0; old Hosts offer manual installation.
        linuxHelperInstall: true,
        // COMPAT(macSeatbeltNetworkIsolation): added in v0.7.0, remove gate after 2027-10-25.
        ...(process.platform === "darwin" ? { macSeatbeltNetworkIsolation: true } : {}),
        // COMPAT(securityRequestHistory): added in v0.7.0, remove gate after 2027-10-16.
        securityRequestHistory: true,
        // COMPAT(securityRequestHistoryContextFilters): added on 2026-10-22.
        securityRequestHistoryContextFilters: true,
        // COMPAT(securityRequestHistoryContent): added on 2026-10-26.
        securityRequestHistoryContent: true,
        // COMPAT(toolCommandMatchModes): added in v0.7.0, remove gate after 2027-10-22.
        toolCommandMatchModes: true,
        // COMPAT(agentConversationSharing): added in v0.7.0, remove gate after 2027-10-17.
        agentConversationSharing: true,
        // COMPAT(configuredAgentHooks): added in v0.7.0, remove gate after 2027-10-17.
        configuredAgentHooks: true,
        // COMPAT(pushTokenRevocation): added in v0.3.2, remove gate after 2027-02-10.
        pushTokenRevocation: true,
        // COMPAT(terminalRestoreModes): added in v0.1.81, remove gate after 2026-11-23.
        "terminal-restore-modes": true,
        // COMPAT(terminalInputModeReplay): added in v0.2.6, remove gate after 2027-02-02.
        "terminal-input-mode-replay": true,
        // COMPAT(terminalSizeOwnership): added in v0.2.6, remove gate after 2027-02-02.
        "terminal-size-ownership": true,
        // COMPAT(rewind): added in v0.1.X, drop the gate when floor >= v0.1.X.
        rewind: true,
        // COMPAT(agentTimelinePromptIndex): added in v0.2.X, drop the gate when floor >= v0.2.X.
        agentTimelinePromptIndex: true,
        // COMPAT(agentHistorySearch): added in v0.3.0, remove gate after 2027-02-07.
        agentHistorySearch: true,
        // COMPAT(checkoutRefresh): added in v0.1.86, remove gate after 2026-11-29.
        checkoutRefresh: true,
        // COMPAT(workspaceMultiplicity): added in v0.1.97, drop the gate when floor >= v0.1.97
        workspaceMultiplicity: true,
        // COMPAT(projectRemove): added in v0.1.97, drop the gate when floor >= v0.1.97.
        projectRemove: true,
        // COMPAT(workspaceRemove): added in v0.3.1, remove gate after 2027-02-21.
        workspaceRemove: true,
        // COMPAT(projectAdd): added in v0.1.97, drop the gate when floor >= v0.1.97.
        projectAdd: true,
        // COMPAT(projectList): added in v0.2.4, drop the gate when floor >= v0.2.4.
        projectList: true,
        // COMPAT(worktreeRestore): keep through 2027-01-11 for clients older than v0.1.105.
        worktreeRestore: true,
        // COMPAT(workspaceRecovery): added in v0.1.105, remove after 2027-01-11 once daemon floor >= v0.1.105.
        workspaceRecovery: true,
        // COMPAT(workspaceFileEditing): added in v0.2.0, remove after 2027-01-18 once daemon floor >= v0.2.0.
        workspaceFileEditing: true,
        // COMPAT(workspaceScriptManagement): added in v0.1.105, remove gate after 2027-01-10.
        workspaceScriptManagement: true,
        // COMPAT(providerUsageList): added in v0.1.98, drop the gate when daemon floor >= v0.1.98.
        providerUsageList: true,
        // COMPAT(agentDetach): added in v0.1.98, remove gate after 2026-12-19 once daemon floor >= v0.1.98.
        agentDetach: true,
        leaderMode: true,
        // COMPAT(agentThinkingUpdate): added in v0.2.4, remove gate after 2027-01-28.
        agentThinkingUpdate: true,
        // COMPAT(daemonDiagnostics): added in v0.1.100, remove gate after 2026-12-25 once daemon floor >= v0.1.100.
        daemonDiagnostics: true,
        // COMPAT(daemonSelfUpdate): added in v0.1.93, remove gate after 2026-12-13.
        daemonSelfUpdate: this.daemonRuntimeConfig?.desktopManaged !== true,
        // COMPAT(agentForkContext): added in v0.1.102, remove gate after 2026-12-28.
        agentForkContext: true,
        // COMPAT(agentForkContextCursor): added in v0.1.108, remove gate after 2027-01-14.
        agentForkContextCursor: true,
        // COMPAT(providerSubagents): added in v0.1.107, remove gate after 2027-01-12.
        providerSubagents: true,
        // COMPAT(workspacePinning): added in v0.1.107, remove gate after 2027-01-12.
        workspacePinning: true,
        // COMPAT(hubRelationship): added in v0.1.X, drop the gate when floor >= v0.1.X.
        hubRelationship: true,
        // COMPAT(projectGithubClone): added in v0.1.108, remove gate after 2027-01-15.
        projectGithubClone: true,
        // COMPAT(workspaceGithubRepositorySearch): added in v0.1.108, remove gate after 2027-01-15.
        workspaceGithubRepositorySearch: true,
        // COMPAT(projectCreateDirectory): added in v0.1.108, remove gate after 2027-01-15.
        projectCreateDirectory: true,
        // COMPAT(projectCreateDirectoryless): added on 2026-08-19.
        projectCreateDirectoryless: true,
        // COMPAT(projectHierarchy): added on 2026-08-27.
        projectHierarchy: true,
        projectLifecycle: true,
        // COMPAT(projectConfigById): added in v0.3.1, remove gate after 2027-02-20.
        projectConfigById: true,
        // COMPAT(commitsList): added in v0.1.110, remove gate after 2027-01-16.
        commitsList: true,
        // COMPAT(commitBaseClassification): added in v0.2.0, remove gate after 2027-01-23.
        commitBaseClassification: true,
        // COMPAT(providerRemoval): added in v0.1.105, drop the gate when floor >= v0.1.105.
        providerRemoval: true,
        // COMPAT(modelProviderManagement): added after v0.19.2; keep optional while older hosts omit it.
        modelProviderManagement: true,
        modelScenarios: true,
        modelGateway: true,
        modelAggregator: true,
        modelGatewayRouting: true,
        modelGatewayInstallPaths: true,
        modelGatewayDiagnostics: true,
        modelAgentSettings: true,
        // COMPAT(importSessionWorkspaceTarget): added in v0.1.110, remove gate after 2027-01-16.
        importSessionWorkspaceTarget: true,
        // COMPAT(forgeProviders): added in v0.1.106, drop the gate when daemon floor >= v0.1.106.
        forgeProviders: true,
        // COMPAT(selectiveAgentTimeline): added in v0.1.106, remove after 2027-01-12.
        selectiveAgentTimeline: true,
        // COMPAT(canonicalSubmittedPrompts): added in v0.2.6, remove gate after 2027-01-30.
        canonicalSubmittedPrompts: true,
        // COMPAT(stableProjectIdentity): added in v0.1.109, remove gate after 2027-01-15.
        stableProjectIdentity: true,
        // COMPAT(agentProfiles): added in v0.3.2, remove gate after 2027-02-11.
        agentProfiles: true,
        agentWaitState: true,
        // COMPAT(workflowPython): added in v0.3.2, remove gate after 2027-02-12.
        workflowPython: true,
        // COMPAT(workflowNodeRun): added in v0.3.2, remove gate after 2027-02-12.
        workflowNodeRun: true,
        // COMPAT(workflowNodeInputMode): added in v0.3.2, remove gate after 2027-02-16.
        workflowNodeInputMode: true,
        // COMPAT(workflowInputConfiguration): added in v0.3.2, remove gate after 2027-02-12.
        workflowInputConfiguration: true,
        // COMPAT(workflowCommandResultFd3): added in v0.3.2, remove gate after 2027-02-12.
        workflowCommandResultFd3: true,
        workflowProtocolVersion: WORKFLOW_PROTOCOL_VERSION,
        // COMPAT(workflowProtocolRevision): added in v0.3.2, remove gate after 2027-02-16.
        workflowProtocolRevision: WORKFLOW_PROTOCOL_REVISION,
        // COMPAT(agentConfigApply): added in v0.3.2, remove gate after 2027-02-11.
        agentConfigApply: true,
        agentParentTransfer: true,
        // COMPAT(larkChannel): added in v0.1.108, remove gate after 2027-01-13.
        larkChannel: true,
        ...(this.larkChannelService?.supportsCommandTasks()
          ? {
              larkCommandTasks: true,
              larkUserCommandTasks: true,
              larkCommandConfigInheritance: true,
            }
          : {}),
        ...(this.larkChannelService ? { lark_relay_queue_actions: true } : {}),
        // COMPAT(wecomChannel): 企业微信（aibot）渠道配置 RPC。
        wecomChannel: true,
        wecomBotApplication: Boolean(this.wecomChannelService),
        wecomChannelManagement: Boolean(this.wecomChannelManagement),
        scheduleResultNotifications: true,
        // COMPAT(scheduleNotificationTargets): added in v0.19.2; gate multi-target notifications.
        scheduleNotificationTargets: true,
        // COMPAT(miniappContacts): added 2026-12-08; gate RPCs on older hosts.
        miniappContacts: this.miniappContactStore !== null,
        larkReminders: true,
        larkReminderIdentities: true,
        larkAnswerEvaluations: true,
        larkVoiceSummaries: this.larkChannelService?.supportsVoiceSummaries() === true,
        larkHandoffs: true,
        larkLanes: true,
        // COMPAT(larkSubstituteModes): added in v0.7.0, remove gate after 2027-09-04.
        larkSubstituteModes: true,
        larkUserIdentity: true,
        larkWorkbench: true,
        larkPersonalGroupDirectory: true,
        larkPersonalGroupSearch: true,
        larkPersonalContactSearch: true,
        larkPersonalP2PChat: true,
        larkPersonalChatMembers: true,
        larkUnifiedTasks: true,
        larkPersonalSubstituteScanJobs: true,
        larkPersonalSubstituteScanTargets: true,
        // COMPAT(larkTaskIdentities): added in v0.19.2; gate shared task identity editors.
        larkTaskIdentities: true,
        // COMPAT(larkMessageRuleInput): added in v0.7.0, remove gate after 2027-06-05.
        larkMessageRuleInput: true,
        larkRuleTrees: true,
        larkTaskAnswerEvaluations: true,
        larkVoiceMessageToggle: true,
        larkProgressMessages: true,
        larkReplyMentionSender: true,
        larkBotAnswerEvaluations: true,
        larkAnswerCardActions: true,
        larkTaskAnswerCardActions: true,
        larkReplyMode: true,
        larkBotRetention: true,
        larkPromptSettings: true,
        // COMPAT(larkSubstituteTasks): added in v0.7.0, remove gate after 2027-09-07.
        larkSubstituteTasks: true,
        // COMPAT(larkGroupMessageProcessors): added in v0.7.0, remove gate after 2027-10-13.
        larkGroupMessageProcessors: true,
        // COMPAT(larkGroupMessageProcessorTasks): added in v0.7.0, remove gate after 2027-10-13.
        larkGroupMessageProcessorTasks: true,
        // COMPAT(larkGroupMessageProcessorBash): added in v0.19.2, remove gate after 2027-12-09.
        larkGroupMessageProcessorBash: true,
        larkCommandBash: true,
        larkActiveTaskPromptSettings: true,
        projectAutoArchive: true,
        projectAutoDelete: true,
        larkGroupMessageProcessorBashAgent: true,
        // COMPAT(larkTaskListScope): added in v0.19.2, remove gate after 2027-12-09.
        larkTaskListScope: true,
        // COMPAT(larkDirectory): added in v0.3.2, remove gate after 2027-02-19.
        larkDirectory: true,
        // COMPAT(larkDirectoryOpenIdLookup): added in v0.7.0, remove gate after 2027-09-07.
        larkDirectoryOpenIdLookup: true,
        // COMPAT(larkDirectoryPrivateUserScan): added in v0.7.0, remove gate after 2027-09-07.
        larkDirectoryPrivateUserScan: true,
        larkDirectoryGroupUserScan: true,
        // COMPAT(larkDirectoryClearFirstMessages): added in v0.7.0, remove gate after 2027-09-07.
        larkDirectoryClearFirstMessages: true,
        // COMPAT(larkUserOAuth): added in v0.3.2, remove gate after 2027-02-28.
        larkUserOAuth: true,
        // COMPAT(assistants): added in v0.1.108, remove gate after 2027-01-13.
        assistants: true,
        // COMPAT(memory): added in v0.3.2, remove gate after 2027-02-18.
        memory: true,
        // COMPAT(memoryPolicies): added in v0.3.2, remove gate after 2027-02-18.
        memoryPolicies: true,
        // COMPAT(memoryScopePolicies): added in v0.3.2, remove gate after 2027-02-18.
        memoryScopePolicies: true,
        // COMPAT(memoryUsers): added in v0.3.2, remove gate after 2027-02-19.
        memoryUsers: true,
        // COMPAT(memorySync): added in v0.3.2, remove gate after 2027-02-20.
        memorySync: true,
        // COMPAT(localResourceSync): added on 2026-08-29.
        localResourceSync: true,
        // COMPAT(cloudKnowledgeCache): added on 2026-08-23.
        cloudKnowledgeCache: true,
        // COMPAT(reasoningTranslation): added in v0.3.2, remove gate after 2027-02-19.
        reasoningTranslation: true,
        // COMPAT(teams): added in v0.2.X, remove gate when the daemon floor includes it.
        teams: true,
        // COMPAT(mcpSkillManagement): added in v0.1.X, remove when daemon floor includes it.
        mcpServers: true,
        // COMPAT(mcpSkillManagement): added in v0.1.X, remove when daemon floor includes it.
        skills: true,
        // COMPAT(skillManagement): added in v0.4.0, remove gate after 2027-08-16.
        skillManagement: true,
        // COMPAT(skillSyncToAgents): added on 2026-12-21, remove gate after 2027-12-21.
        skillSyncToAgents: true,
        // COMPAT(plugins): added in v0.3.0, remove gate after 2027-08-07.
        plugins: true,
        // COMPAT(pluginManagement): added in v0.4.0, remove gate after 2027-08-14.
        pluginManagement: true,
        // COMPAT(pluginProjectScopedApps): added on 2026-08-20.
        pluginProjectScopedApps: true,
        // COMPAT(pluginProjectDefaultAgent): added on 2026-08-20.
        pluginProjectDefaultAgent: true,
        // COMPAT(pluginProjectManagement): added on 2026-08-20.
        pluginProjectManagement: true,
        // COMPAT(pluginProjectCopy): added on 2026-08-21.
        pluginProjectCopy: true,
        // COMPAT(pluginAppHtmlPreview): added on 2026-08-21.
        pluginAppHtmlPreview: true,
        // COMPAT(pluginAppJobList): added in v0.3.2, remove gate after 2027-02-19.
        pluginAppJobList: true,
        // COMPAT(pluginAppJobMutation): added in v0.3.2, remove gate after 2027-02-19.
        pluginAppJobMutation: true,
        // COMPAT(pluginAppJobDrafts): added on 2026-08-20.
        pluginAppJobDrafts: true,
        // COMPAT(alertTroubleshooterManualScan): added in v0.7.0, remove gate after 2027-09-09.
        alertTroubleshooterManualScan: true,
        alertTroubleshooterTaskInspection: true,
        // COMPAT(pluginHttpServiceSubmit): added in v0.3.2, remove gate after 2027-02-19.
        pluginHttpServiceSubmit: true,
        // COMPAT(pluginHttpServiceManagement): added on 2026-08-20.
        pluginHttpServiceManagement: true,
        // COMPAT(pluginHttpServiceLocalTesting): added on 2026-08-27.
        pluginHttpServiceLocalTesting: true,
      },
    };
  }

  private buildOptionalServerFeatures(): NonNullable<ServerInfoStatusPayload["features"]> {
    return {
      ...(this.advertiseDaemonStatusRpc && this.daemonRuntimeConfig?.setTailscaleEnabled
        ? { tailscale: true }
        : {}),
      ...(this.tunnelManager ? { tunnelProviders: true, workspaceScriptTunnels: true } : {}),
      ...(this.pluginRuntime
        ? {
            pluginGitManagement: true,
            pluginSourceInstallation: true,
            pluginSourceUpdates: true,
            pluginRegistry: true,
            pluginRegistryScorecards: true,
            pluginLogs: true,
            pluginThemes: true,
            pluginSettings: true,
            pluginTimelineItems: true,
            pluginSubscriptions: true,
            pluginNotifications: true,
            usageReportUpdates: true,
          }
        : {}),
    };
  }

  private createServerInfoMessage(
    connection?: SessionConnection,
  ): Extract<WSOutboundMessage, { type: "session" }> {
    return {
      type: "session",
      message: {
        type: "status",
        payload: this.buildServerInfoStatusPayload(connection),
      },
    };
  }

  private createDaemonConfigChangedMessage(config: MutableDaemonConfig): WSOutboundMessage {
    return wrapSessionMessage({
      type: "status",
      payload: {
        status: "daemon_config_changed",
        config,
      },
    });
  }

  private recordImplicitlyAllowedClientAccess(
    hello: ClientHelloMessage,
    identity: WebSocketConnectionIdentity,
    connectedAt = new Date().toISOString(),
  ): void {
    if (hello.clientType === "hub") return;
    const clientId = hello.clientId.trim();
    const existing = this.implicitlyAllowedClientAccess.get(clientId);
    this.implicitlyAllowedClientAccess.set(clientId, {
      clientId,
      clientName: hello.clientName ?? existing?.clientName ?? null,
      clientHostname:
        resolveClientHostname(hello.clientHostname, identity.remoteAddress) ??
        existing?.clientHostname ??
        null,
      clientType: hello.clientType,
      appVersion: hello.appVersion ?? existing?.appVersion ?? null,
      remoteAddress: identity.remoteAddress ?? existing?.remoteAddress ?? null,
      remotePort: identity.remotePort ?? existing?.remotePort ?? null,
      transport: identity.transport,
      peer: identity.peer,
      requestedAt: existing?.requestedAt ?? connectedAt,
      approvedAt: null,
      lastConnectedAt: connectedAt,
    });
  }

  private async listClientAccessEntries(): Promise<DaemonClientAccessEntry[]> {
    const entries = new Map<string, DaemonClientAccessEntry>();
    for (const approved of await this.clientAccessStore.listApproved()) {
      const connected = this.hasConnectedClient(approved.clientId);
      entries.set(approved.clientId, {
        ...approved,
        status: approved.paused ? "paused" : "approved",
        connected,
      });
    }
    for (const allowed of this.implicitlyAllowedClientAccess.values()) {
      if (entries.has(allowed.clientId)) continue;
      const connected = this.hasConnectedClient(allowed.clientId);
      entries.set(allowed.clientId, {
        ...allowed,
        status: "allowed",
        connected,
      });
    }
    for (const [socket, pending] of this.pendingClientAdmissions) {
      const clientId = pending.hello.clientId.trim();
      if (!clientId || entries.has(clientId)) continue;
      entries.set(clientId, {
        clientId,
        clientName: pending.hello.clientName ?? null,
        clientHostname: resolveClientHostname(
          pending.hello.clientHostname,
          pending.identity.remoteAddress,
        ),
        clientType: pending.hello.clientType,
        appVersion: pending.hello.appVersion ?? null,
        remoteAddress: pending.identity.remoteAddress ?? null,
        remotePort: pending.identity.remotePort ?? null,
        transport: pending.identity.transport,
        peer: pending.identity.peer,
        status: "pending",
        requestedAt: pending.requestedAt,
        approvedAt: null,
        lastConnectedAt: null,
        connected: socket.readyState === 1,
      });
    }
    return Array.from(entries.values()).sort((left, right) => {
      if (left.status !== right.status) return left.status === "pending" ? -1 : 1;
      return right.requestedAt.localeCompare(left.requestedAt);
    });
  }

  private approveClientAccess(clientIdInput: string): Promise<DaemonClientAccessEntry | null> {
    return this.runClientAccessOperation(async () => {
      const clientId = clientIdInput.trim();
      if (!clientId) return null;
      const admissions = Array.from(this.pendingClientAdmissions.entries()).filter(
        ([, pending]) => pending.hello.clientId.trim() === clientId,
      );
      const pending = admissions[0]?.[1];
      let approved: ApprovedClientAccessRecord | undefined =
        (await this.clientAccessStore.get(clientId)) ?? undefined;
      if (pending) {
        approved = await this.clientAccessStore.approve({
          clientId,
          clientName: pending.hello.clientName ?? null,
          clientHostname: resolveClientHostname(
            pending.hello.clientHostname,
            pending.identity.remoteAddress,
          ),
          clientType: pending.hello.clientType,
          appVersion: pending.hello.appVersion ?? null,
          remoteAddress: pending.identity.remoteAddress ?? null,
          remotePort: pending.identity.remotePort ?? null,
          transport: pending.identity.transport,
          peer: pending.identity.peer,
          requestedAt: pending.requestedAt,
        });
        this.implicitlyAllowedClientAccess.delete(clientId);
      }
      if (!approved) return null;

      for (const [socket, admission] of admissions) {
        await this.acceptApprovedHello({
          ws: socket,
          message: admission.hello,
          identity: admission.identity,
          connectionLogger: admission.connectionLogger,
          admission: admission.admission,
        });
      }
      return {
        ...approved,
        status: approved.paused ? "paused" : "approved",
        connected: this.hasConnectedClient(clientId),
      };
    });
  }

  private setClientAccessPaused(
    clientIdInput: string,
    paused: boolean,
  ): Promise<DaemonClientAccessEntry | null> {
    return this.runClientAccessOperation(async () => {
      const clientId = clientIdInput.trim();
      let updated = await this.clientAccessStore.setPaused(clientId, paused);
      if (!updated && paused) {
        const allowed = this.implicitlyAllowedClientAccess.get(clientId);
        if (allowed) {
          updated = await this.clientAccessStore.approve(
            {
              clientId: allowed.clientId,
              clientName: allowed.clientName,
              clientHostname: allowed.clientHostname,
              clientType: allowed.clientType,
              appVersion: allowed.appVersion,
              remoteAddress: allowed.remoteAddress,
              remotePort: allowed.remotePort,
              transport: allowed.transport,
              peer: allowed.peer,
              requestedAt: allowed.requestedAt,
              lastConnectedAt: allowed.lastConnectedAt,
            },
            undefined,
            true,
          );
          this.implicitlyAllowedClientAccess.delete(clientId);
        }
      }
      if (!updated) return null;
      if (paused) {
        await this.disconnectClientAccess(clientId);
      } else {
        await this.acceptPendingClientAdmissionsForClient(clientId);
      }
      return {
        ...updated,
        status: paused ? "paused" : "approved",
        connected: !paused && this.hasConnectedClient(clientId),
      };
    });
  }

  private deleteClientAccess(clientIdInput: string): Promise<boolean> {
    return this.runClientAccessOperation(async () => {
      const clientId = clientIdInput.trim();
      if (!clientId) return false;
      const hasPendingAdmission = Array.from(this.pendingClientAdmissions.values()).some(
        (pending) => pending.hello.clientId.trim() === clientId,
      );
      const deleted = await this.clientAccessStore.delete(clientId);
      const deletedImplicitlyAllowed = this.implicitlyAllowedClientAccess.delete(clientId);
      if (!deleted && !deletedImplicitlyAllowed && !hasPendingAdmission) return false;
      await this.disconnectClientAccess(clientId);
      return true;
    });
  }

  private async acceptPendingClientAdmissionsForClient(clientId: string): Promise<void> {
    for (const [socket, admission] of Array.from(this.pendingClientAdmissions.entries())) {
      if (admission.hello.clientId.trim() !== clientId) continue;
      await this.acceptApprovedHello({
        ws: socket,
        message: admission.hello,
        identity: admission.identity,
        connectionLogger: admission.connectionLogger,
        admission: admission.admission,
      });
    }
  }

  private async disconnectClientAccess(clientId: string): Promise<void> {
    for (const [socket, admission] of Array.from(this.pendingClientAdmissions.entries())) {
      if (admission.hello.clientId.trim() !== clientId) continue;
      this.pendingClientAdmissions.delete(socket);
      try {
        socket.close(WS_CLOSE_CLIENT_ACCESS_REVOKED, "Client access revoked");
      } catch {
        // ignore close failures
      }
    }

    for (const connection of this.externalSessionsByKey.values()) {
      if (connection.clientId !== clientId) continue;
      for (const socket of connection.sockets) {
        try {
          socket.close(WS_CLOSE_CLIENT_ACCESS_REVOKED, "Client access revoked");
        } catch {
          // ignore close failures
        }
      }
      await this.cleanupConnection(connection, "Client access revoked");
    }
  }

  private acceptPendingClientAdmissions(): Promise<void> {
    return this.runClientAccessOperation(async () => {
      for (const [socket, admission] of Array.from(this.pendingClientAdmissions.entries())) {
        if (await this.clientAccessStore.isPaused(admission.hello.clientId)) continue;
        await this.acceptApprovedHello({
          ws: socket,
          message: admission.hello,
          identity: admission.identity,
          connectionLogger: admission.connectionLogger,
          admission: admission.admission,
        });
      }
    });
  }

  private broadcastCapabilitiesUpdate(): void {
    for (const connection of new Set(this.sessions.values())) {
      connection.session.publish(this.createServerInfoMessage(connection).message);
    }
  }

  private hasConnectedClient(clientId: string): boolean {
    return [...this.externalSessionsByKey.values()].some(
      (connection) => connection.clientId === clientId && connection.sockets.size > 0,
    );
  }

  private async handleSessionSetDaemonPassword(
    connection: TrustedSessionConnection,
    input: Parameters<NonNullable<SessionOptions["setDaemonPassword"]>>[0],
  ): Promise<{ passwordConfigured: boolean; disconnectedSessionCount: number }> {
    const result = await this.passwordStore.setPassword({
      ...input,
      isLocalCredential: connection.authMethod === "local_credential",
    });
    const disconnectedSessionCount =
      result.changed && result.passwordConfigured
        ? await this.evictSessionsAfterPasswordChange(
            result.previousConfigured ? "Incorrect password" : "Password required",
            connection.session.getSessionId(),
          )
        : 0;
    this.broadcastCapabilitiesUpdate();
    return { passwordConfigured: result.passwordConfigured, disconnectedSessionCount };
  }

  private async evictSessionsAfterPasswordChange(
    reason: "Password required" | "Incorrect password",
    exceptSessionId?: string,
  ): Promise<number> {
    for (const [ws, pending] of this.pendingConnections) {
      if (
        pending.admission?.authMethod === "local_credential" ||
        pending.admission?.authMethod === "hub" ||
        this.pluginSocketIds.has(ws)
      )
        continue;
      this.clearPendingConnection(ws);
      ws.close(WS_CLOSE_DAEMON_AUTH_FAILED, reason);
    }
    for (const [ws, pending] of this.pendingClientAdmissions) {
      if (pending.admission.authMethod === "local_credential") continue;
      this.pendingClientAdmissions.delete(ws);
      ws.close(WS_CLOSE_DAEMON_AUTH_FAILED, reason);
    }
    let count = 0;
    for (const connection of this.externalSessionsByKey.values()) {
      if (
        connection.session.getSessionId() === exceptSessionId ||
        connection.authMethod === "local_credential" ||
        connection.authMethod === "hub" ||
        connection.ephemeralPluginId
      )
        continue;
      count += 1;
      this.networkTunnel.revokeSession(connection.session.getSessionId());
      for (const ws of connection.sockets) ws.close(WS_CLOSE_DAEMON_AUTH_FAILED, reason);
      await this.cleanupConnection(connection, "Daemon password changed");
    }
    this.broadcastCapabilitiesUpdate();
    return count;
  }

  private broadcastDaemonConfigChanged(config: MutableDaemonConfig): void {
    this.broadcast(this.createDaemonConfigChangedMessage(config));
  }

  private bindSocketHandlers(ws: WebSocketLike): void {
    ws.on("message", (...args: unknown[]) => {
      if (this.handedOffTunnelSockets.has(ws)) return;
      const data = args[0] as Buffer | ArrayBuffer | Buffer[] | string;
      try {
        this.frameSocket(ws).receive(typeof data === "string" ? data : bufferFromWsData(data));
      } catch (error) {
        if (!(error instanceof FrameTransportProtocolError)) throw error;
        ws.close(1002, "Invalid frame transport");
      }
    });

    ws.on("close", (...args: unknown[]) => {
      if (this.handedOffTunnelSockets.has(ws)) return;
      const code = args[0];
      const reason = args[1];
      void this.releaseSocket(ws, {
        code: typeof code === "number" ? code : undefined,
        reason,
      }).catch((error: unknown) => {
        this.logger.error({ err: error }, "Failed to clean up closed client socket");
      });
    });

    ws.on("error", (...args: unknown[]) => {
      const error = args[0];
      const err = error instanceof Error ? error : new Error(String(error));
      const active = this.sessions.get(ws);
      const pending = this.pendingConnections.get(ws);
      const admission = this.pendingClientAdmissions.get(ws);
      const log =
        active?.connectionLogger ??
        pending?.connectionLogger ??
        admission?.connectionLogger ??
        this.logger;
      log.error({ err }, "Client error");
      void this.releaseSocket(ws, { error: err }).catch((cleanupError: unknown) => {
        log.error({ err: cleanupError }, "Failed to clean up errored client socket");
      });
    });
  }

  /**
   * Socket teardown after error or close. Frames the peer sent before the socket failed still
   * apply, as they do uncompressed, so the session stays attached until they are delivered.
   * Responses to them stop at the closed socket.
   */
  private async releaseSocket(ws: WebSocketLike, details: SocketDetachDetails): Promise<void> {
    const transport = this.frameSockets.get(ws);
    await transport?.flushInbound();
    transport?.close();
    await this.detachSocket(ws, details);
  }

  public resolveVoiceSpeakHandler(callerAgentId: string): VoiceSpeakHandler | null {
    return this.voiceSpeakHandlers.get(callerAgentId) ?? null;
  }

  public resolveVoiceCallerContext(callerAgentId: string): VoiceCallerContext | null {
    return this.voiceCallerContexts.get(callerAgentId) ?? null;
  }

  private async detachSocket(ws: WebSocketLike, details: SocketDetachDetails): Promise<void> {
    this.hostLinks.get(ws)?.close();
    this.hostLinks.delete(ws);
    this.connectedClientsNotifier.notify();
    this.applicationSocketLease.release(ws);
    this.browserProxyLeases?.close(ws);
    const identity = this.socketIdentities.get(ws);
    const clientAccessHistoryId = this.clientAccessHistoryIds.get(ws);
    if (clientAccessHistoryId) {
      this.clientAccessHistoryIds.delete(ws);
      await this.clientAccessStore.endConnection(clientAccessHistoryId);
    }
    const identityFields = identity ? toConnectionLogFields(identity) : {};
    const pending = this.clearPendingConnection(ws);
    if (pending) {
      this.incrementRuntimeCounter("pendingDisconnected");
      pending.connectionLogger.info(
        {
          ...identityFields,
          code: details.code,
          reason: stringifyCloseReason(details.reason),
        },
        "Pending client disconnected",
      );
      this.socketIdentities.delete(ws);
      this.finishPluginSocketCleanup(ws);
      return;
    }

    const admission = this.pendingClientAdmissions.get(ws);
    if (admission) {
      this.pendingClientAdmissions.delete(ws);
      admission.connectionLogger.info(
        {
          ...identityFields,
          code: details.code,
          reason: stringifyCloseReason(details.reason),
        },
        "Client access request disconnected",
      );
      this.socketIdentities.delete(ws);
      this.finishPluginSocketCleanup(ws);
      return;
    }

    const connection = this.sessions.get(ws);
    if (!connection) {
      if (identity) {
        this.logger.info(
          {
            ...identityFields,
            code: details.code,
            reason: stringifyCloseReason(details.reason),
          },
          "Client socket closed without active session",
        );
        this.socketIdentities.delete(ws);
      }
      try {
        await this.socketConnectionCleanups.get(ws);
      } finally {
        this.finishPluginSocketCleanup(ws);
      }
      return;
    }

    this.sessions.delete(ws);
    connection.session.detachUsageSource(ws);
    if (connection.kind === "hub") {
      this.socketIdentities.delete(ws);
      connection.connectionLogger.info(
        { code: details.code, reason: stringifyCloseReason(details.reason) },
        "Hub session disconnected",
      );
      try {
        await this.cleanupConnection(connection, "Hub session disconnected");
      } finally {
        this.finishPluginSocketCleanup(ws);
      }
      return;
    }
    connection.sockets.delete(ws);
    connection.session.clearAgentTimelineSubscription(ws);
    connection.session.detachHelperInstallSource(ws);
    this.socketIdentities.delete(ws);

    if (connection.sockets.size === 0) {
      if (connection.ephemeralPluginId) {
        this.pluginSocketIds.delete(ws);
        try {
          await this.cleanupConnection(connection, "Plugin session disconnected");
        } finally {
          this.finishPluginSocketCleanup(ws);
        }
        return;
      }
      if (
        !canRetainDisconnectedSession({
          acceptingConnections: this.connectionLifecycle === "accepting",
          connection,
          currentConnection: this.externalSessionsByKey.get(connection.sessionKey),
        })
      ) {
        await this.cleanupConnection(
          connection,
          "Client disconnected during shutdown or replacement",
        );
        return;
      }
      this.incrementRuntimeCounter("sessionDisconnectedWaitingReconnect");
      if (connection.externalDisconnectCleanupTimeout) {
        clearTimeout(connection.externalDisconnectCleanupTimeout);
      }
      const timeout = setTimeout(() => {
        if (connection.externalDisconnectCleanupTimeout !== timeout) {
          return;
        }
        connection.externalDisconnectCleanupTimeout = null;
        void this.cleanupConnection(connection, "Client disconnected (grace timeout)");
      }, EXTERNAL_SESSION_DISCONNECT_GRACE_MS);
      connection.externalDisconnectCleanupTimeout = timeout;

      connection.connectionLogger.info(
        {
          ...identityFields,
          code: details.code,
          reason: stringifyCloseReason(details.reason),
          reconnectGraceMs: EXTERNAL_SESSION_DISCONNECT_GRACE_MS,
        },
        "Client disconnected; waiting for reconnect",
      );
      return;
    }

    if (connection.sockets.size > 0) {
      this.incrementRuntimeCounter("sessionSocketDisconnectedAttached");
      connection.connectionLogger.info(
        {
          ...identityFields,
          remainingSockets: connection.sockets.size,
          code: details.code,
          reason: stringifyCloseReason(details.reason),
        },
        "Client socket disconnected; session remains attached",
      );
      return;
    }

    await this.cleanupConnection(connection, "Client disconnected");
    this.finishPluginSocketCleanup(ws);
  }

  private finishPluginSocketCleanup(ws: WebSocketLike): void {
    const resolve = this.pluginSocketCleanup.get(ws);
    if (!resolve) return;
    this.pluginSocketCleanup.delete(ws);
    resolve();
  }

  private cleanupConnection(connection: SessionConnection, logMessage: string): Promise<void> {
    const existingCleanup = this.connectionCleanups.get(connection);
    if (existingCleanup) return existingCleanup;

    // Publish ownership before asynchronous cleanup or a socket-close callback can re-enter.
    const cleanup = Promise.resolve().then(async () => {
      await connection.session.cleanup();
      return this.connectedClientsNotifier.notify();
    });
    this.connectionCleanups.set(connection, cleanup);
    this.pendingConnectionCleanups.add(cleanup);
    const finish = () => this.pendingConnectionCleanups.delete(cleanup);
    void cleanup.then(finish, finish);
    this.incrementRuntimeCounter("sessionCleanup");

    const sockets = connection.kind === "trusted" ? connection.sockets : [connection.socket];
    for (const socket of sockets) {
      if (this.sessions.get(socket) !== connection) continue;
      this.hostLinks.get(socket)?.close("permission_denied");
      this.hostLinks.delete(socket);
      connection.session.detachUsageSource(socket);
      this.socketConnectionCleanups.set(socket, cleanup);
      this.sessions.delete(socket);
      this.socketIdentities.delete(socket);
    }
    if (connection.kind === "trusted") {
      if (connection.externalDisconnectCleanupTimeout) {
        clearTimeout(connection.externalDisconnectCleanupTimeout);
        connection.externalDisconnectCleanupTimeout = null;
      }
      connection.sockets.clear();
      if (this.externalSessionsByKey.get(connection.sessionKey) === connection) {
        this.externalSessionsByKey.delete(connection.sessionKey);
      }
    }

    connection.connectionLogger.trace(
      {
        ...(connection.kind === "trusted"
          ? { clientId: connection.clientId }
          : { daemonId: connection.daemonId }),
        totalSessions: this.sessions.size,
      },
      logMessage,
    );
    return cleanup;
  }

  private handleInvalidInboundMessage(args: {
    ws: WebSocketLike;
    parsed: unknown;
    parsedMessage: { success: false; error: { message: string } } & Record<string, unknown>;
    pendingConnection: PendingConnection | undefined;
    activeConnection: SessionConnection | undefined;
    log: pino.Logger;
  }): void {
    const { ws, parsed, parsedMessage, pendingConnection, activeConnection, log } = args;
    this.incrementRuntimeCounter("validationFailed");
    if (pendingConnection) {
      pendingConnection.connectionLogger.warn(
        { error: parsedMessage.error.message },
        "Rejected pending message before hello",
      );
      this.clearPendingConnection(ws);
      try {
        ws.close(WS_CLOSE_INVALID_HELLO, "Invalid hello");
      } catch {
        // ignore close errors
      }
      return;
    }

    const requestInfo = extractRequestInfoFromUnknownWsInbound(parsed);
    const isUnknownSchema =
      requestInfo?.requestId != null &&
      typeof parsed === "object" &&
      parsed != null &&
      "type" in parsed &&
      (parsed as { type?: unknown }).type === "session";

    log.warn(
      {
        clientId: activeConnection?.kind === "trusted" ? activeConnection.clientId : undefined,
        requestId: requestInfo?.requestId,
        requestType: requestInfo?.requestType,
        error: parsedMessage.error.message,
      },
      "WS inbound message validation failed",
    );

    if (requestInfo) {
      this.sendToClient(
        ws,
        wrapSessionMessage({
          type: "rpc_error",
          payload: {
            requestId: requestInfo.requestId,
            requestType: requestInfo.requestType,
            error: isUnknownSchema
              ? `Unknown request, try upgrading the daemon (currently v${this.daemonVersion})`
              : "Invalid message",
            code: isUnknownSchema ? "unknown_schema" : "invalid_message",
          },
        }),
      );
      return;
    }

    const errorMessage = `Invalid message: ${parsedMessage.error.message}`;
    this.sendToClient(
      ws,
      wrapSessionMessage({
        type: "status",
        payload: {
          status: "error",
          message: errorMessage,
        },
      }),
    );
  }

  private maybeHandleBinaryFrame(params: {
    ws: WebSocketLike;
    buffer: Buffer;
    activeConnection: SessionConnection | undefined;
    log: pino.Logger;
  }): boolean {
    const { ws, buffer, activeConnection, log } = params;
    const asBytes = asUint8Array(buffer);
    if (!asBytes) {
      return false;
    }
    const helperFrame = Object.values(HelperInstallOpcode).some((opcode) => opcode === asBytes[0]);
    if (helperFrame) {
      // A dedicated authorization channel never falls through to generic parsing or logging.
      const frame = decodeHelperInstallFrame(asBytes);
      if (frame && activeConnection?.kind === "trusted") {
        activeConnection.session.handleHelperInstallFrame(frame, ws);
      }
      return true;
    }
    const decodedFrame = decodeBinaryFrame(asBytes);
    if (decodedFrame?.kind === "host_route" && this.hostLinks.get(ws)?.binary(decodedFrame.frame)) {
      return true;
    }
    if (!decodedFrame) {
      return false;
    }
    if (!activeConnection && this.pendingClientAdmissions.has(ws)) {
      this.sendClientApprovalRequired(ws);
      return true;
    }
    if (!activeConnection) {
      this.incrementRuntimeCounter("binaryBeforeHelloRejected");
      log.warn("Rejected binary frame before hello");
      this.clearPendingConnection(ws);
      try {
        ws.close(WS_CLOSE_INVALID_HELLO, "Session message before hello");
      } catch {
        // ignore close errors
      }
      return true;
    }
    if (activeConnection.kind === "hub") {
      log.warn("Rejected binary frame on Hub session");
      ws.close(WS_CLOSE_INVALID_HELLO, "Binary frames are not supported on Hub sessions");
      return true;
    }
    void Promise.resolve(activeConnection.session.handleBinaryFrame(decodedFrame, ws)).catch(
      (error: unknown) => {
        this.handleRawMessageError({
          ws,
          data: buffer,
          error,
          log: activeConnection.connectionLogger,
        });
      },
    );
    return true;
  }

  private handlePendingConnectionMessage(params: {
    ws: WebSocketLike;
    message: WSInboundMessage;
    pendingConnection: PendingConnection;
  }): void {
    const { ws, message, pendingConnection } = params;
    if (message.type === "tunnel_hello") {
      this.handleTunnelHello({ ws, message, pending: pendingConnection });
      return;
    }
    if (message.type === "hello") {
      void this.handleHello({
        ws,
        message,
        pending: pendingConnection,
      }).catch((error: unknown) => {
        this.handleRawMessageError({
          ws,
          data: JSON.stringify(message),
          error,
          log: pendingConnection.connectionLogger,
        });
      });
      return;
    }

    pendingConnection.connectionLogger.warn(
      {
        messageType: message.type,
      },
      "Rejected pending message before hello",
    );
    this.incrementRuntimeCounter("pendingMessageRejectedBeforeHello");
    this.clearPendingConnection(ws);
    try {
      ws.close(WS_CLOSE_INVALID_HELLO, "Session message before hello");
    } catch {
      // ignore close errors
    }
  }

  private handleTunnelHello(params: {
    ws: WebSocketLike;
    message: WSTunnelHelloMessage;
    pending: PendingConnection;
  }): void {
    const { ws, message, pending } = params;
    this.clearPendingConnection(ws);
    this.socketIdentities.delete(ws);
    this.applicationSocketLease.release(ws);
    if (this.daemonConfigStore.get().externalProxy.enabled) {
      this.rejectTunnelHello(ws, {
        code: "policy_denied",
        message: "Raw network tunnels are unavailable under Host outbound policy",
      });
      return;
    }
    const ticket = this.networkTunnel.redeemTicket(message.ticket);
    const admittedPermissions = pending.admission?.permissions;
    if (
      !ticket ||
      !ticket.permissions.includes("workspace.write") ||
      (admittedPermissions && !admittedPermissions.includes("workspace.write"))
    ) {
      const error = ticket
        ? { code: "unauthorized", message: "Principal is not authorized to open network tunnels" }
        : { code: "invalid_ticket", message: "Tunnel ticket is invalid, expired, or already used" };
      this.rejectTunnelHello(ws, error);
      return;
    }
    // Mark handed off synchronously before attaching TunnelSession so subsequent
    // binary frames (including pipelined frames on EncryptedRelaySocket) bypass
    // WebSocketServer and FrameTransport completely.
    this.handedOffTunnelSockets.add(ws);
    this.frameSockets.delete(ws);
    this.networkTunnel.attachTunnelSocket(ws, {
      principalId: ticket.principalId,
      sessionId: ticket.sessionId,
      logger: pending.connectionLogger,
    });
  }

  private rejectTunnelHello(ws: WebSocketLike, error: { code: string; message: string }): void {
    const close = () => ws.close(WS_CLOSE_DAEMON_AUTH_FAILED, error.message);
    const sent = ws.send(JSON.stringify({ type: "tunnel_error", ...error }));
    if (sent) void sent.catch(() => undefined).finally(close);
    else close();
  }

  private handleRawMessage(
    ws: WebSocketLike,
    data: Buffer | ArrayBuffer | Buffer[] | string,
  ): void {
    if (this.handedOffTunnelSockets.has(ws) || !this.canHandleSocketMessage(ws)) {
      return;
    }

    this.applicationSocketLease.renew(ws);

    const activeConnection = this.sessions.get(ws);
    const pendingConnection = this.pendingConnections.get(ws);
    const pendingAdmission = this.pendingClientAdmissions.get(ws);
    const log =
      activeConnection?.connectionLogger ??
      pendingConnection?.connectionLogger ??
      pendingAdmission?.connectionLogger ??
      this.logger;

    try {
      const buffer = bufferFromWsData(data);
      const binaryHandled = this.maybeHandleBinaryFrame({
        ws,
        buffer,
        activeConnection,
        log,
      });
      if (binaryHandled) {
        return;
      }

      const parsed = JSON.parse(buffer.toString());
      const parsedMessage = WSInboundMessageSchema.safeParse(parsed);
      if (!parsedMessage.success) {
        this.handleInvalidInboundMessage({
          ws,
          parsed,
          parsedMessage,
          pendingConnection,
          activeConnection,
          log,
        });
        return;
      }

      const message = parsedMessage.data;
      this.recordInboundMessageType(message.type);

      if (pendingConnection) {
        this.handlePendingConnectionMessage({ ws, message, pendingConnection });
        return;
      }

      if (message.type === "ping") {
        this.applicationSocketLease.claim(ws);
        this.sendToClient(ws, { type: "pong" });
        return;
      }

      if (message.type === "recording_state") {
        return;
      }

      if (pendingAdmission) {
        this.sendClientApprovalRequired(ws);
        return;
      }

      if (!activeConnection) {
        this.incrementRuntimeCounter("missingConnectionForMessage");
        this.logger.error("No connection found for websocket");
        return;
      }

      if (message.type === "hello") {
        this.incrementRuntimeCounter("unexpectedHelloOnActiveConnection");
        activeConnection.connectionLogger.warn("Received hello on active connection");
        try {
          ws.close(WS_CLOSE_INVALID_HELLO, "Unexpected hello");
        } catch {
          // ignore close errors
        }
        return;
      }

      if (message.type === "session") {
        void this.dispatchSessionMessage(ws, activeConnection, message).catch((error: unknown) => {
          this.handleRawMessageError({
            ws,
            data,
            error,
            log: activeConnection.connectionLogger,
          });
        });
      }
    } catch (error) {
      this.handleRawMessageError({ ws, data, error, log });
    }
  }

  private canHandleSocketMessage(ws: WebSocketLike): boolean {
    if (this.connectionLifecycle === "stopping") {
      return false;
    }
    return this.connectionLifecycle !== "starting" || this.pluginSocketIds.has(ws);
  }

  private async dispatchClientAccessMessage(
    activeConnection: TrustedSessionConnection,
    message: SessionInboundMessage,
  ): Promise<boolean> {
    if (message.type === "daemon.client_access.list.request") {
      activeConnection.session.delivery.reply({
        type: "daemon.client_access.list.response",
        payload: {
          requestId: message.requestId,
          clients: await this.listClientAccessEntries(),
          history: await this.clientAccessStore.listHistory(),
          historyRetentionDays: CLIENT_ACCESS_HISTORY_RETENTION_DAYS,
        },
      });
      return true;
    }

    if (message.type === "daemon.client_access.approve.request") {
      const client = await this.approveClientAccess(message.clientId);
      activeConnection.session.delivery.reply({
        type: "daemon.client_access.approve.response",
        payload: {
          requestId: message.requestId,
          client,
          success: client !== null,
          error: client ? null : "连接申请不存在",
        },
      });
      return true;
    }

    if (message.type === "daemon.client_access.set_paused.request") {
      const clientId = message.clientId.trim();
      const isPausingCurrentClient = message.paused && activeConnection.clientId === clientId;
      const client = isPausingCurrentClient
        ? null
        : await this.setClientAccessPaused(clientId, message.paused);
      let error: string | null = null;
      if (isPausingCurrentClient) {
        error = "不能暂停当前客户端";
      } else if (!client) {
        error = "客户端不存在";
      }
      activeConnection.session.delivery.reply({
        type: "daemon.client_access.set_paused.response",
        payload: {
          requestId: message.requestId,
          client,
          success: client !== null,
          error,
        },
      });
      return true;
    }

    if (message.type === "daemon.client_access.delete.request") {
      const clientId = message.clientId.trim();
      const isCurrentClient = activeConnection.clientId === clientId;
      const success = isCurrentClient ? false : await this.deleteClientAccess(clientId);
      let error: string | null = null;
      if (isCurrentClient) {
        error = "不能删除当前客户端";
      } else if (!success) {
        error = "客户端不存在";
      }
      activeConnection.session.delivery.reply({
        type: "daemon.client_access.delete.response",
        payload: {
          requestId: message.requestId,
          clientId,
          success,
          error,
        },
      });
      return true;
    }

    if (message.type === "daemon.client_access.history.delete.request") {
      const historyId = message.historyId.trim();
      const success = await this.clientAccessStore.deleteHistory(historyId);
      activeConnection.session.delivery.reply({
        type: "daemon.client_access.history.delete.response",
        payload: {
          requestId: message.requestId,
          historyId,
          success,
          error: success ? null : "历史记录不存在",
        },
      });
      return true;
    }

    return false;
  }

  private dispatchUnavailableVoiceSummary(
    ws: WebSocketLike,
    message: SessionInboundMessage,
  ): boolean {
    if (this.larkChannelService?.supportsVoiceSummaries() === true) return false;
    switch (message.type) {
      case "channel.lark.voice_summary.list.request":
        this.sendToClient(
          ws,
          wrapSessionMessage({
            type: "channel.lark.voice_summary.list.response",
            payload: { requestId: message.requestId, jobs: [], error: "capability_unavailable" },
          }),
        );
        return true;
      case "channel.lark.voice_summary.get.request":
      case "channel.lark.voice_summary.cancel.request":
        this.sendToClient(
          ws,
          wrapSessionMessage({
            type:
              message.type === "channel.lark.voice_summary.get.request"
                ? "channel.lark.voice_summary.get.response"
                : "channel.lark.voice_summary.cancel.response",
            payload: { requestId: message.requestId, job: null, error: "capability_unavailable" },
          }),
        );
        return true;
      default:
        return false;
    }
  }

  private async dispatchSessionMessage(
    ws: WebSocketLike,
    activeConnection: SessionConnection,
    message: Extract<WSInboundMessage, { type: "session" }>,
  ): Promise<void> {
    const link =
      activeConnection.kind === "trusted" &&
      (message.message.type === "hosts.link.open.request" || this.hostLinks.has(ws))
        ? this.hostLink(ws, activeConnection)
        : null;
    if (link?.handles(message.message)) {
      await activeConnection.session.delivery.request(ws, message.message, () =>
        link.dispatch(message.message),
      );
      return;
    }
    if (
      activeConnection.kind === "trusted" &&
      this.dispatchUnavailableVoiceSummary(ws, message.message)
    ) {
      return;
    }
    if (message.message.type === "browser.proxy.lease.request") {
      const request = message.message;
      await activeConnection.session.delivery.request(ws, request, () =>
        this.handleBrowserProxyLease(ws, activeConnection, request),
      );
      return;
    }
    this.recordInboundSessionRequestType(message.message.type);
    const controlRpc = getControlRpcLogInfo(message.message);
    if (controlRpc) {
      const identity = this.socketIdentities.get(ws);
      let connectionFields: Record<string, unknown>;
      if (identity) {
        connectionFields = toConnectionLogFields(identity);
      } else if (activeConnection.kind === "trusted") {
        connectionFields = { clientId: activeConnection.clientId };
      } else {
        connectionFields = { daemonId: activeConnection.daemonId };
      }
      activeConnection.connectionLogger.warn(
        {
          ...connectionFields,
          ...controlRpc,
        },
        "ws_control_rpc_received",
      );
    }
    if (
      activeConnection.kind === "trusted" &&
      activeConnection.session.allowsInbound(message.message) &&
      message.message.type.startsWith("daemon.client_access.")
    ) {
      await activeConnection.session.delivery.request(ws, message.message, async () => {
        await this.dispatchClientAccessMessage(activeConnection, message.message);
      });
      return;
    }

    const startMs = performance.now();
    await activeConnection.session.handleMessage(message.message, ws);
    const durationMs = performance.now() - startMs;
    this.recordRequestLatency(message.message.type, durationMs);

    if (durationMs >= SLOW_REQUEST_THRESHOLD_MS && activeConnection.kind === "trusted") {
      activeConnection.connectionLogger.warn(
        {
          requestType: message.message.type,
          durationMs: Math.round(durationMs),
          inflightRequests: activeConnection.session.getRuntimeMetrics().inflightRequests,
        },
        "ws_slow_request",
      );
    }
  }

  private hostLink(ws: WebSocketLike, connection: TrustedSessionConnection): DaemonLinkEndpoint {
    let link = this.hostLinks.get(ws);
    if (!link) {
      link = new DaemonLinkEndpoint({
        identity: JSON.stringify([connection.principalId, connection.clientId]),
        permissions: () => connection.session.getPermissions(),
        routed: () => connection.session.isRouted(),
        bufferedAmount: () => this.socketBufferedAmount(ws),
        delivery: connection.session.delivery,
        admit: (socket, permissions) => {
          this.socketViaSessionIds.set(socket, connection.session.getSessionId());
          return this.attachSocket(socket, undefined, undefined, {
            principalId: connection.principalId,
            permissions,
            authMethod: connection.authMethod,
          });
        },
        onChannelsChanged: () => this.connectedClientsNotifier.notify(),
      });
      this.hostLinks.set(ws, link);
      connection.servesHostLink = true;
      this.connectedClientsNotifier.notify();
    }
    return link;
  }

  private toConnectedClientIdentity(
    socket: WebSocketLike,
    identity: WebSocketConnectionIdentity | undefined,
  ): ConnectedClientIdentity | null {
    if (!identity) return null;
    return {
      transport: identity.transport,
      peer: identity.peer,
      ...(identity.userAgent ? { userAgent: identity.userAgent } : {}),
      ...(identity.remoteAddress ? { remoteAddress: identity.remoteAddress } : {}),
      ...(this.socketLocalEndpoints.get(socket)
        ? { localEndpoint: this.socketLocalEndpoints.get(socket) }
        : {}),
    };
  }

  private listConnectedClientsForSession(
    caller: Session | null,
    options?: { includeInternal?: boolean },
  ) {
    const records: ConnectedClientRecord[] = [];
    for (const connection of new Set([
      ...this.sessions.values(),
      ...this.externalSessionsByKey.values(),
    ])) {
      const sockets = connection.kind === "trusted" ? [...connection.sockets] : [connection.socket];
      let identity = connection.kind === "trusted" ? connection.lastIdentity : null;
      let viaSessionId: string | null = null;
      for (const socket of sockets) {
        identity =
          this.toConnectedClientIdentity(socket, this.socketIdentities.get(socket)) ?? identity;
        viaSessionId ??= this.socketViaSessionIds.get(socket) ?? null;
      }
      if (sockets.length === 0 && connection.kind === "trusted")
        viaSessionId = connection.viaSessionId;
      const metadata =
        connection.kind === "trusted"
          ? {
              clientId: connection.clientId,
              authMethod: connection.authMethod,
              clientType: connection.clientType,
              clientInfo: connection.clientInfo,
              appVersion: connection.appVersion,
              connectedAt: connection.connectedAt,
              isEphemeralPlugin: !!connection.ephemeralPluginId,
              pluginId: connection.ephemeralPluginId ?? null,
              servesHostLink: connection.servesHostLink,
            }
          : {
              clientId: `hub:${connection.daemonId}`,
              authMethod: "hub",
              clientType: "hub" as const,
              clientInfo: null,
              appVersion: null,
              connectedAt: connection.connectedAt,
              isEphemeralPlugin: false,
              pluginId: null,
              servesHostLink: false,
            };
      records.push({
        ...metadata,
        sessionId: connection.session.getSessionId(),
        principalId: connection.principalId,
        permissions: connection.session.getPermissions(),
        socketCount: sockets.length,
        isCurrentSession: connection.session === caller,
        viaSessionId,
        identity: identity
          ? {
              ...identity,
              transport:
                connection.kind === "hub" || connection.authMethod === "hub"
                  ? "hub"
                  : identity.transport,
            }
          : null,
      });
    }
    return buildConnectedClientsSnapshot(records, {
      ...options,
      isTailscaleEndpoint: this.daemonRuntimeConfig?.isTailscaleEndpoint,
    });
  }

  private async handleBrowserProxyLease(
    socket: WebSocketLike,
    connection: SessionConnection,
    request: Extract<
      Extract<WSInboundMessage, { type: "session" }>["message"],
      { type: "browser.proxy.lease.request" }
    >,
  ): Promise<void> {
    const identity = this.socketIdentities.get(socket);
    const leases = this.browserProxyLeases;
    let lease = null;
    let error: string | null = null;
    if (
      !leases ||
      connection.kind !== "trusted" ||
      this.pluginSocketIds.has(socket) ||
      identity?.transport !== "direct" ||
      identity.peer === "external"
    ) {
      error = "A local desktop Host connection is required for the browser proxy.";
    } else {
      try {
        if (request.lease.action === "open") {
          lease = await leases.open(socket, request.lease.workspaceId, () => {
            socket.close(1008, "Workspace browser proxy lease revoked");
          });
        } else if (!leases.release(socket, request.lease.token)) {
          error = "Browser proxy lease is unavailable.";
        }
      } catch {
        error = "The workspace browser proxy is unavailable.";
      }
    }
    connection.session.delivery.reply({
      type: "browser.proxy.lease.response",
      payload: { requestId: request.requestId, lease, error },
    });
  }

  private handleRawMessageError(params: {
    ws: WebSocketLike;
    data: Buffer | ArrayBuffer | Buffer[] | string;
    error: unknown;
    log: pino.Logger;
  }): void {
    const { ws, data, error, log } = params;
    const err = error instanceof Error ? error : new Error(String(error));
    const { rawPayload, parsedPayload } = this.decodeRawMessagePayloadForError(data);

    const trimmedRawPayload =
      typeof rawPayload === "string" && rawPayload.length > 2000
        ? `${rawPayload.slice(0, 2000)}... (truncated)`
        : rawPayload;

    log.error(
      {
        err,
        rawPayload: trimmedRawPayload,
        parsedPayload,
      },
      "Failed to parse/handle message",
    );

    if (this.pendingConnections.has(ws)) {
      this.clearPendingConnection(ws);
      try {
        ws.close(WS_CLOSE_INVALID_HELLO, "Invalid hello");
      } catch {
        // ignore close errors
      }
      return;
    }

    const requestInfo = extractRequestInfoFromUnknownWsInbound(parsedPayload);
    if (requestInfo) {
      this.sendToClient(
        ws,
        wrapSessionMessage({
          type: "rpc_error",
          payload: {
            requestId: requestInfo.requestId,
            requestType: requestInfo.requestType,
            error: "Invalid message",
            code: "invalid_message",
          },
        }),
      );
      return;
    }

    this.sendToClient(
      ws,
      wrapSessionMessage({
        type: "status",
        payload: {
          status: "error",
          message: `Invalid message: ${err.message}`,
        },
      }),
    );
  }

  private decodeRawMessagePayloadForError(data: Buffer | ArrayBuffer | Buffer[] | string): {
    rawPayload: string | null;
    parsedPayload: unknown;
  } {
    let rawPayload: string | null = null;
    let parsedPayload: unknown = null;
    try {
      const buffer = bufferFromWsData(data);
      rawPayload = buffer.toString();
      parsedPayload = JSON.parse(rawPayload);
    } catch (payloadError) {
      rawPayload = rawPayload ?? "<unreadable>";
      parsedPayload = parsedPayload ?? rawPayload;
      const payloadErr =
        payloadError instanceof Error ? payloadError : new Error(String(payloadError));
      this.logger.error({ err: payloadErr }, "Failed to decode raw payload");
    }
    return { rawPayload, parsedPayload };
  }

  private incrementRuntimeCounter(counter: keyof WebSocketRuntimeCounters): void {
    this.runtimeMetrics.incrementCounter(counter);
  }

  private recordInboundMessageType(type: string): void {
    this.runtimeMetrics.recordInboundMessage(type);
  }

  private recordInboundSessionRequestType(type: string): void {
    this.runtimeMetrics.recordInboundSessionRequest(type);
  }

  private recordRequestLatency(type: string, durationMs: number): void {
    this.runtimeMetrics.recordRequestLatency(type, durationMs);
  }

  private collectSessionRuntimeMetrics(): WebSocketRuntimeMetrics {
    const uniqueConnections = new Set<TrustedSessionConnection>(
      this.externalSessionsByKey.values(),
    );
    let terminalDirectorySubscriptionCount = 0;
    let terminalSubscriptionCount = 0;
    let workspaceGitWatchedDirectoryCount = 0;
    let workspaceGitWorkspaceRecordCount = 0;
    let workspaceGitSubscriptionCount = 0;
    let inflightRequests = 0;
    let peakInflightRequests = 0;

    for (const connection of uniqueConnections) {
      const sessionMetrics = connection.session.getRuntimeMetrics();
      terminalDirectorySubscriptionCount += sessionMetrics.terminalDirectorySubscriptionCount;
      terminalSubscriptionCount += sessionMetrics.terminalSubscriptionCount;
      workspaceGitWatchedDirectoryCount += sessionMetrics.workspaceGitWatchedDirectoryCount;
      workspaceGitWorkspaceRecordCount += sessionMetrics.workspaceGitWorkspaceRecordCount;
      workspaceGitSubscriptionCount += sessionMetrics.workspaceGitSubscriptionCount;
      inflightRequests += sessionMetrics.inflightRequests;
      peakInflightRequests = Math.max(peakInflightRequests, sessionMetrics.peakInflightRequests);
      connection.session.resetPeakInflight();
    }

    return {
      ...this.checkoutDiffManager.getMetrics(),
      terminalDirectorySubscriptionCount,
      terminalSubscriptionCount,
      workspaceGitWatchedDirectoryCount,
      workspaceGitWorkspaceRecordCount,
      workspaceGitSubscriptionCount,
      inflightRequests,
      peakInflightRequests,
    };
  }

  private flushRuntimeMetrics(options?: { final?: boolean }): void {
    const runtimeMetrics = this.runtimeMetrics.snapshotAndReset();
    const activeConnections = new Set<SessionConnection>(this.sessions.values()).size;
    const activeSockets = this.sessions.size;
    const pendingConnections = this.pendingConnections.size;
    const reconnectGraceSessions = [...this.externalSessionsByKey.values()].filter(
      (connection) =>
        connection.sockets.size === 0 && connection.externalDisconnectCleanupTimeout !== null,
    ).length;
    const sessionMetrics = this.collectSessionRuntimeMetrics();
    const agentSnapshot = this.agentManager.getMetricsSnapshot();
    const gitCommandMetrics = snapshotGitCommandRuntimeMetrics();
    const loggedMetrics = {
      windowMs: runtimeMetrics.windowMs,
      final: Boolean(options?.final),
      sessions: {
        activeConnections,
        externalSessionKeys: this.externalSessionsByKey.size,
        reconnectGraceSessions,
      },
      sockets: {
        activeSockets,
        pendingConnections,
      },
      counters: runtimeMetrics.counters,
      inboundMessageTypesTop: runtimeMetrics.inboundMessageTypesTop,
      inboundSessionRequestTypesTop: runtimeMetrics.inboundSessionRequestTypesTop,
      outboundMessageTypesTop: runtimeMetrics.outboundMessageTypesTop,
      outboundSessionMessageTypesTop: runtimeMetrics.outboundSessionMessageTypesTop,
      outboundAgentStreamTypesTop: runtimeMetrics.outboundAgentStreamTypesTop,
      outboundAgentStreamAgentsTop: runtimeMetrics.outboundAgentStreamAgentsTop,
      outboundBinaryFrameTypesTop: runtimeMetrics.outboundBinaryFrameTypesTop,
      bufferedAmount: runtimeMetrics.bufferedAmount,
      eventLoopDelay: this.snapshotEventLoopDelay(),
      uptimeSeconds: getProcessUptimeSeconds(),
      memory: getProcessMemoryDiagnostics(),
      runtime: sessionMetrics,
      latency: runtimeMetrics.latency,
      agents: agentSnapshot,
      git: {
        commands: gitCommandMetrics,
        workspaceService: this.workspaceGitService.getMetrics(),
      },
    } satisfies WebSocketRuntimeMetricsLogPayload;

    this.lastRuntimeMetricsSnapshot = {
      collectedAt: new Date().toISOString(),
      ...loggedMetrics,
    };
    this.logger.info(loggedMetrics, "ws_runtime_metrics");
  }

  private getClientActivityState(session: Session, source: WebSocketLike): ClientPresenceState {
    const activity = session.getClientActivity(source);
    if (!activity) {
      return {
        appVisible: false,
        focusedAgentId: null,
        focusedTerminalId: null,
        lastActivityAtMs: null,
      };
    }

    return {
      appVisible: activity.appVisible,
      focusedAgentId: activity.focusedAgentId,
      focusedTerminalId: activity.focusedTerminalId,
      lastActivityAtMs: activity.lastActivityAt.getTime(),
    };
  }

  private async broadcastAgentAttention(params: {
    agentId: string;
    provider: AgentProvider;
    reason: "finished" | "error" | "permission";
    finishedTurnId?: string;
  }): Promise<void> {
    const clientEntries: Array<{
      ws: WebSocketLike;
      state: ClientPresenceState;
    }> = [];

    for (const [ws, connection] of this.sessions) {
      if (
        connection.kind !== "trusted" ||
        !connection.session.wantsSourceEvent(ws, "agent_attention_required")
      ) {
        continue;
      }
      clientEntries.push({
        ws,
        state: this.getClientActivityState(connection.session, ws),
      });
    }

    const allStates = clientEntries.map((e) => e.state);
    const nowMs = Date.now();
    const agent = this.agentManager.getAgent(params.agentId);
    if (!agent?.workspaceId) {
      return;
    }
    const assistantMessage = await this.agentManager.getLastAssistantMessage(
      params.agentId,
      params.finishedTurnId,
    );
    const notification = buildAgentAttentionNotificationPayload({
      reason: params.reason,
      serverId: this.serverId,
      workspaceId: agent.workspaceId,
      agentId: params.agentId,
      assistantMessage,
      permissionRequest: findLatestPermissionRequest(agent.pendingPermissions),
    });

    const plan = computeNotificationPlan({
      allStates,
      focusTarget: { kind: "agent", id: params.agentId },
      pushEligible: isPushEligibleAttentionReason(params.reason),
      nowMs,
    });

    if (plan.shouldPush) {
      void this.pushNotificationSender.send(notification).catch((err) => {
        this.logger.warn({ err, agentId: params.agentId }, "Failed to send push notification");
      });
    }

    for (const [clientIndex, { ws }] of clientEntries.entries()) {
      const shouldNotify = clientIndex === plan.inAppRecipientIndex;
      const timestamp = new Date().toISOString();
      const connection = this.sessions.get(ws);
      const attentionPayload = {
        agentId: params.agentId,
        reason: params.reason,
        timestamp,
        shouldNotify,
        notification,
      };
      if (
        connection &&
        (connection.session.delivery.isModern(ws) ||
          connection.session.supportsForSource(CLIENT_CAPS.selectiveAgentTimeline, ws))
      ) {
        connection.session.publishToSource(ws, {
          type: "agent_attention_required",
          payload: attentionPayload,
        });
        continue;
      }
      this.sendToClient(
        ws,
        wrapSessionMessage({
          type: "agent_stream",
          payload: {
            agentId: params.agentId,
            event: {
              type: "attention_required",
              provider: params.provider,
              reason: params.reason,
              timestamp,
              shouldNotify,
              notification,
            },
            timestamp,
          },
        }),
      );
    }
  }

  private async broadcastTerminalAttention(params: {
    terminalId: string;
    cwd: string;
    workspaceId?: string;
    terminalName: string;
    reason: TerminalAttentionReason;
  }): Promise<void> {
    const clientEntries: Array<{
      ws: WebSocketLike;
      state: ClientPresenceState;
    }> = [];

    for (const [ws, connection] of this.sessions) {
      if (
        connection.kind !== "trusted" ||
        !connection.session.wantsSourceEvent(ws, "terminal_attention_required")
      ) {
        continue;
      }
      clientEntries.push({
        ws,
        state: this.getClientActivityState(connection.session, ws),
      });
    }

    const allStates = clientEntries.map((e) => e.state);
    const nowMs = Date.now();
    const workspaceId = params.workspaceId;

    const plan = computeNotificationPlan({
      allStates,
      focusTarget: { kind: "terminal", id: params.terminalId },
      pushEligible: true,
      nowMs,
    });

    const title = terminalAttentionTitle(params.reason);
    const body = params.terminalName;

    if (plan.shouldPush) {
      void this.pushNotificationSender
        .send({
          title,
          body,
          data: {
            serverId: this.serverId,
            terminalId: params.terminalId,
            cwd: params.cwd,
            ...(workspaceId ? { workspaceId } : {}),
          },
        })
        .catch((err) => {
          this.logger.warn(
            { err, terminalId: params.terminalId },
            "Failed to send push notification",
          );
        });
    }

    for (const [clientIndex, { ws }] of clientEntries.entries()) {
      const shouldNotify = clientIndex === plan.inAppRecipientIndex;
      const message: SessionOutboundMessage = {
        type: "terminal_attention_required",
        payload: {
          serverId: this.serverId,
          terminalId: params.terminalId,
          cwd: params.cwd,
          ...(workspaceId ? { workspaceId } : {}),
          reason: params.reason,
          title,
          body,
          shouldNotify,
        },
      };
      this.sessions.get(ws)?.session.publishToSource(ws, message);
    }
  }
}

interface SocketRequestMetadata {
  localEndpoint?: string;
  host?: string;
  origin?: string;
  userAgent?: string;
  remoteAddress?: string;
  remotePort?: number;
}

// oxlint-disable-next-line complexity
function createWebSocketConnectionIdentity(
  requestMetadata: SocketRequestMetadata,
  metadata: ExternalSocketMetadata | undefined,
): WebSocketConnectionIdentity {
  return {
    connectionId: `conn_${randomUUID().replaceAll("-", "")}`,
    transport: metadata?.transport === "relay" ? "relay" : "direct",
    ...(metadata?.securityMode ? { securityMode: metadata.securityMode } : {}),
    peer: resolveConnectionPeer(requestMetadata, metadata),
    browserOrigin: requestMetadata.origin !== undefined,
    ...(requestMetadata.host ? { host: requestMetadata.host } : {}),
    ...(requestMetadata.origin ? { origin: requestMetadata.origin } : {}),
    ...((metadata?.userAgent ?? requestMetadata.userAgent)
      ? { userAgent: metadata?.userAgent ?? requestMetadata.userAgent }
      : {}),
    ...((metadata?.remoteAddress ?? requestMetadata.remoteAddress)
      ? {
          remoteAddress: normalizeRemoteAddress(
            (metadata?.remoteAddress ?? requestMetadata.remoteAddress)!,
          ),
        }
      : {}),
    ...((metadata?.remotePort ?? requestMetadata.remotePort)
      ? { remotePort: metadata?.remotePort ?? requestMetadata.remotePort }
      : {}),
    ...(metadata?.relayConnectionId ? { relayConnectionId: metadata.relayConnectionId } : {}),
    ...(metadata?.directUpgradeClientId
      ? { directUpgradeClientId: metadata.directUpgradeClientId }
      : {}),
  };
}

function toConnectionLogFields(identity: WebSocketConnectionIdentity): Record<string, string> {
  return {
    connectionId: identity.connectionId,
    transport: identity.transport,
    ...(identity.securityMode ? { securityMode: identity.securityMode } : {}),
    peer: identity.peer,
    ...(identity.host ? { host: identity.host } : {}),
    ...(identity.origin ? { origin: identity.origin } : {}),
    ...(identity.userAgent ? { userAgent: identity.userAgent } : {}),
    ...(identity.remoteAddress ? { remoteAddress: identity.remoteAddress } : {}),
    ...(identity.remotePort !== undefined ? { remotePort: String(identity.remotePort) } : {}),
    ...(identity.relayConnectionId ? { relayConnectionId: identity.relayConnectionId } : {}),
    ...(identity.clientId ? { clientId: identity.clientId } : {}),
    ...(identity.sessionId ? { sessionId: identity.sessionId } : {}),
    ...(identity.appVersion ? { appVersion: identity.appVersion } : {}),
  };
}

function resolveConnectionPeer(
  requestMetadata: SocketRequestMetadata,
  metadata: ExternalSocketMetadata | undefined,
): WebSocketConnectionIdentity["peer"] {
  if (metadata?.transport === "relay" || metadata?.transport === "direct_e2ee") return "external";
  if (!requestMetadata.remoteAddress) return "local_ipc";
  return isLoopbackAddress(requestMetadata.remoteAddress) ? "loopback" : "external";
}

function readDirectUpgradeToken(request: IncomingMessage): string | null {
  try {
    const url = new URL(request.url ?? "", "http://localhost");
    const token = url.searchParams.get("directToken")?.trim();
    return token || null;
  } catch {
    return null;
  }
}

function listLanIpv4Addresses(): string[] {
  const addresses = new Set<string>();
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") continue;
      addresses.add(entry.address);
    }
  }
  return [...addresses].sort();
}

function isLoopbackAddress(address: string): boolean {
  const normalized = normalizeRemoteAddress(address).toLowerCase();
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
  return normalized.startsWith("127.");
}

function resolveClientHostname(
  advertisedHostname: string | undefined,
  remoteAddress: string | undefined,
): string | null {
  const advertised = advertisedHostname?.trim();
  if (advertised) return advertised;
  if (!remoteAddress) return null;
  const normalizedRemoteAddress = normalizeRemoteAddress(remoteAddress).toLowerCase();
  if (isLoopbackAddress(normalizedRemoteAddress)) return getHostname();
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (normalizeRemoteAddress(entry.address).toLowerCase() === normalizedRemoteAddress) {
        return getHostname();
      }
    }
  }
  return null;
}

function normalizeRemoteAddress(address: string): string {
  const trimmed = address.trim();
  return trimmed.toLowerCase().startsWith("::ffff:") ? trimmed.slice("::ffff:".length) : trimmed;
}

// oxlint-disable-next-line complexity
function extractSocketRequestMetadata(request: unknown): SocketRequestMetadata {
  if (!request || typeof request !== "object") {
    return {};
  }

  const record = request as {
    headers?: {
      host?: unknown;
      origin?: unknown;
      "user-agent"?: unknown;
    };
    url?: unknown;
    socket?: {
      remoteAddress?: unknown;
      remotePort?: unknown;
      localAddress?: unknown;
      localPort?: unknown;
    };
  };

  const host = typeof record.headers?.host === "string" ? record.headers.host : undefined;
  const origin = typeof record.headers?.origin === "string" ? record.headers.origin : undefined;
  const userAgent =
    typeof record.headers?.["user-agent"] === "string" ? record.headers["user-agent"] : undefined;
  const remoteAddress =
    typeof record.socket?.remoteAddress === "string" ? record.socket.remoteAddress : undefined;
  const remotePort =
    typeof record.socket?.remotePort === "number" &&
    Number.isInteger(record.socket.remotePort) &&
    record.socket.remotePort >= 0 &&
    record.socket.remotePort <= 65535
      ? record.socket.remotePort
      : undefined;

  return {
    ...(typeof record.socket?.localAddress === "string" &&
    typeof record.socket.localPort === "number"
      ? { localEndpoint: `${record.socket.localAddress}:${record.socket.localPort}` }
      : {}),
    ...(host ? { host } : {}),
    ...(origin ? { origin } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(remoteAddress ? { remoteAddress } : {}),
    ...(remotePort !== undefined ? { remotePort } : {}),
  };
}

interface HostAuthority {
  hostname: string;
  port: string | null;
}

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

function parseHostAuthority(host: string): HostAuthority | null {
  const trimmed = host.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end === -1) {
      return null;
    }
    const hostname = stripIpv6Brackets(trimmed.slice(0, end + 1)).toLowerCase();
    const rest = trimmed.slice(end + 1);
    if (!rest) {
      return { hostname, port: null };
    }
    if (!rest.startsWith(":")) {
      return null;
    }
    const port = rest.slice(1);
    return port ? { hostname, port } : null;
  }

  const firstColon = trimmed.indexOf(":");
  if (firstColon === -1) {
    return { hostname: trimmed.toLowerCase(), port: null };
  }
  if (trimmed.indexOf(":", firstColon + 1) !== -1) {
    return { hostname: trimmed.toLowerCase(), port: null };
  }
  const hostname = trimmed.slice(0, firstColon).toLowerCase();
  const port = trimmed.slice(firstColon + 1);
  return hostname && port ? { hostname, port } : null;
}

function defaultPortForOriginProtocol(protocol: string): string | null {
  if (protocol === "http:") {
    return "80";
  }
  if (protocol === "https:") {
    return "443";
  }
  return null;
}

function isLoopbackAlias(hostname: string): boolean {
  const normalized = stripIpv6Brackets(hostname).toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "0:0:0:0:0:0:0:1"
  );
}

export function isDaemonOriginAllowed(
  origin: string,
  requestHost: string | null,
  allowedOrigins: Set<string>,
): boolean {
  return (
    allowedOrigins.has("*") ||
    allowedOrigins.has(origin) ||
    isWebSocketSameOrigin(origin, requestHost)
  );
}

export function isWebSocketSameOrigin(
  origin: string | undefined,
  requestHost: string | null,
): boolean {
  if (!origin || !requestHost) {
    return false;
  }

  if (origin === `http://${requestHost}` || origin === `https://${requestHost}`) {
    return true;
  }

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  const originPort = originUrl.port || defaultPortForOriginProtocol(originUrl.protocol);
  if (!originPort) {
    return false;
  }

  const requestAuthority = parseHostAuthority(requestHost);
  if (!requestAuthority) {
    return false;
  }
  const requestPort = requestAuthority.port || defaultPortForOriginProtocol(originUrl.protocol);
  if (originPort !== requestPort) {
    return false;
  }

  return isLoopbackAlias(originUrl.hostname) && isLoopbackAlias(requestAuthority.hostname);
}

function sessionConnectionKey(clientId: string, admission: SessionAdmission): string {
  const trustScope =
    admission.authMethod === "local_credential" || admission.authMethod === "hub"
      ? admission.authMethod
      : "remote";
  return JSON.stringify([admission.principalId, trustScope, clientId]);
}

function selectWebSocketProtocol(
  protocols: Set<string>,
  password: string | undefined,
): string | false {
  if (!password) {
    return protocols.values().next().value ?? false;
  }

  for (const protocol of protocols) {
    const token = extractWsBearerToken(protocol);
    if (token !== null) {
      return protocol;
    }
  }

  return false;
}

function stringifyCloseReason(reason: unknown): string | null {
  if (typeof reason === "string") {
    return reason.length > 0 ? reason : null;
  }
  if (Buffer.isBuffer(reason)) {
    const text = reason.toString();
    return text.length > 0 ? text : null;
  }
  if (reason == null) {
    return null;
  }
  const text = String(reason);
  return text.length > 0 ? text : null;
}

function getControlRpcLogInfo(
  message: Extract<WSInboundMessage, { type: "session" }>["message"],
): { requestType: string; requestId: string; reason?: string } | null {
  if (message.type === "shutdown_server_request") {
    return {
      requestType: message.type,
      requestId: message.requestId,
      reason: CLIENT_SHUTDOWN_RPC_REASON,
    };
  }
  if (message.type === "restart_server_request") {
    const reason = normalizeClientRestartRpcReason(message.reason);
    return {
      requestType: message.type,
      requestId: message.requestId,
      reason,
    };
  }
  if (message.type === "daemon.update.request") {
    return {
      requestType: message.type,
      requestId: message.requestId,
      reason: "daemon_update",
    };
  }
  return null;
}

function extractRequestInfoFromUnknownWsInbound(
  payload: unknown,
): { requestId: string; requestType?: string } | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const record = payload as {
    type?: unknown;
    requestId?: unknown;
    message?: unknown;
  };

  // Session-wrapped messages
  if (record.type === "session" && record.message && typeof record.message === "object") {
    const msg = record.message as { requestId?: unknown; type?: unknown };
    if (typeof msg.requestId === "string") {
      return {
        requestId: msg.requestId,
        ...(typeof msg.type === "string" ? { requestType: msg.type } : {}),
      };
    }
  }

  // Non-session messages (future-proof)
  if (typeof record.requestId === "string") {
    return {
      requestId: record.requestId,
      ...(typeof record.type === "string" ? { requestType: record.type } : {}),
    };
  }

  return null;
}
