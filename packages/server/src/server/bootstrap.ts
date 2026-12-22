import {
  PersonaParityRuntime,
  personaParitySchemas,
  PersonaRpcError,
  type PersonaAuthority,
} from "./persona-parity/runtime.js";
import {
  createPersonaAgentExecution,
  controlPersonaAgent,
} from "./persona-parity/agent-execution.js";
import {
  daemonConnectorFactories,
  daemonMailSendConnection,
  daemonMailSendResolver,
  daemonExtensionPorts,
  taskLearningEvidence,
} from "./persona-parity/daemon-ports.js";
import { existingAssistantEffects } from "./persona-parity/assistant-effects.js";
import { existingAgentMesh } from "./persona-parity/mesh-effects.js";
import { existingMediaEffects } from "./persona-parity/media-effects.js";
import {
  daemonChannelBindings,
  DaemonChannelRoutesSchema,
} from "./persona-parity/daemon-channels.js";
import { originalChannelPermissions } from "./persona-parity/original-permissions.js";
import {
  configuredTranscription,
  connectorSubscriptions,
  SubscriptionToolsSchema,
} from "./persona-parity/configured-media.js";
import { existingWeeklyFacts } from "./persona-parity/weekly-effects.js";
import { nativeCalendarReviews } from "./persona-parity/calendar-effects.js";
import { existingExperienceShares } from "./persona-parity/experience-effects.js";
import { OriginalExperienceActions } from "./persona-parity/action-effects.js";
import { EnrolledMeshReceiver, enrolledMeshContinuation } from "./persona-parity/mesh-host.js";
import { NativeSessionCalls } from "./persona-parity/call-host.js";
import {
  existingProviderHistory,
  configuredNativeHistory,
  NativeHistoryBindingsSchema,
} from "./persona-parity/provider-history.js";
import { daemonPasswordPake } from "./persona-parity/password-pake-effects.js";
import {
  daemonMachineFactories,
  DaemonMachineRoutesSchema,
} from "./persona-parity/daemon-machines.js";
import {
  nodeAssistantShareHandler,
  nodeAssistantSharePageHandler,
} from "./persona-parity/share-http.js";
import { createExistingMemoryAdapter } from "./knowledge-archive/index.js";
import { createConnectorHttpRouter } from "./connector-runtime/browser-http.js";
import { createNodeReviewHandler, PersonalExperienceService } from "./personal-experience/index.js";
import {
  runProjectWorkspaceLaunch,
  withProjectTerminalAdmission,
} from "./project/project-lifecycle-admission.js";
import express from "express";
import { LarkModelRouting, inferModelScenarioRoute } from "./model-scenarios/lark-routing.js";
import { LarkPersonalToolAccess } from "./channels/lark/personal-tools/access.js";
import { createPersonalToolHost } from "./channels/lark/personal-tools/runtime.js";
import { removeProjectAgentRecordFiles } from "./project/project-lifecycle-resources.js";
import { createServer as createHTTPServer, type IncomingMessage, type ServerResponse } from "http";
import { constants, existsSync, unlinkSync } from "fs";
import { mkdir, open, rm, stat } from "fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { deleteLocalCredential, writeLocalCredential } from "./local-credential.js";
import {
  createStoredAgentTimeline,
  timelineSchema,
  type AgentTimeline,
} from "./agent/timeline/index.js";
import { openDaemonDatabase, type DaemonDatabase } from "./database/index.js";
import {
  agentMessageQueueSchema,
  createSqliteAgentMessageQueueStore,
  type AgentMessageDelivery,
  type AgentMessageQueueStore,
} from "./agent/agent-messages/index.js";
import type { AgentQueueBackend } from "./session/agent-queue-source.js";
import { createRestartRecovery } from "./agent/restart-recovery/index.js";
import { sendPromptToAgent } from "./agent/agent-prompt.js";
import { createChangeRequestWatches } from "./agent/change-request-watches/index.js";
import { createIdleRuntimeCleanup } from "./agent/idle-runtime-cleanup/index.js";
import {
  createFinishSubscriptions,
  createFinishObservation,
  createJsonFinishSubscriptionStore,
} from "./agent/finish-subscriptions/index.js";
import { withTimeout } from "../utils/promise-timeout.js";
import { createChangeRequestRouter } from "../services/change-request-router.js";
import { createForgeResolver } from "../services/forge-resolver.js";
import { createForgeService } from "../services/forge-registry.js";
import { createAgentProviderRuntime } from "./agent/provider-runtime.js";
import {
  createLoopbackAgentEndpoint,
  isLoopbackRemoteAddress,
  type LoopbackAgentEndpoint,
} from "./loopback-agent-endpoint.js";
import { hostname as getHostname } from "node:os";
import {
  getCachedHostMachineKind,
  primeHostMachineKind,
  type HostMachineKind,
} from "./host-machine-kind.js";
import { createRealpathAwarePathMatcher } from "../utils/path.js";
import { PROVIDER_BACKGROUND_REFRESH_INTERVAL_MS } from "./agent/provider-refresh-schedule.js";
import { isPaseoToolPolicyEnabled, resolvePaseoToolPolicy } from "./agent/paseo-tool-policy.js";
import path from "node:path";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { Logger } from "pino";
import { z } from "zod";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createSpeechSettingsOwner } from "./speech/speech-settings.js";
import {
  resolveDaemonToolsFromConfigOptions,
  resolveDaemonToolsFromMutableConfig,
  type ResolvedDaemonToolsConfig,
} from "./tools-config.js";
import { DaemonPasswordStore } from "./auth/daemon-password-store.js";
import { createDaemonListeners, getMainListenAddress, type TailscaleNetwork } from "./listeners.js";
import { createServiceProxySubsystem, type ServiceProxySubsystem } from "./service-proxy.js";
import { createBranchChangeRouteHandler } from "./script-route-branch-handler.js";
import { BuiltinPluginLoader } from "./plugins/builtin/index.js";
import {
  TunnelManager,
  closeWorkspaceServiceTunnels,
  parseServiceTunnelExposureId,
} from "./tunnels/index.js";
import {
  assertWorkspaceAutomationAllowedForWorkspace,
  isCheckoutUntrusted,
} from "./workspace-automation-gate.js";
import { WorkspaceArchiveOperations } from "./workspace-archive-operations.js";
import { unarchiveWorkspaceAgents } from "./workspace-archive-service.js";
import {
  WorkspaceActivityOperations,
  installWorkspaceTerminalActivity,
} from "./workspace-activity-operations.js";
import { unarchiveAgentState } from "./agent/agent-prompt.js";
import { ManagedPluginSources } from "./plugins/managed-source.js";
import type { PluginRegistries } from "@getpaseo/protocol/plugin-registry";
import { ProjectCallAuthorizer } from "./project-call-permissions/project-call-authorizer.js";
import { createProjectToolAuditLaunchContext } from "./project-call-permissions/project-tool-audit-bridge.js";
import { ProjectCallAuditStore } from "./project-call-permissions/project-call-audit-store.js";
import { ProjectNetworkEnforcer } from "./project-call-permissions/project-network-enforcer.js";
import { installProjectTerminalNetworkBoundary } from "./project-call-permissions/project-terminal-network-boundary.js";
import { prepareProjectAgentNetworkEnvironment } from "./project-call-permissions/project-agent-network-boundary.js";
import {
  createProjectNetworkIsolationAdapter,
  detectProjectExternalProxyCapability,
} from "./project-call-permissions/project-network-platform.js";
import { ProjectEgressProxyCredentials } from "./project-call-permissions/project-egress-proxy-credentials.js";
import { ProjectEgressProxyServer } from "./project-call-permissions/project-egress-proxy-server.js";
import { ManagedModelGateway } from "./project-call-permissions/managed-model-gateway.js";
import { ArkProjectGateway } from "./ark/ark-project-gateway.js";
import { PROJECT_NETWORK_ENV } from "../utils/project-network-process.js";
import { MANAGED_CLAUDE_API_KEY_ENV } from "./paseo-env.js";
import {
  installMitmCaToMacSystemKeychain,
  loadOrCreateMitmCa,
} from "./project-call-permissions/project-mitm-ca.js";
import { subscribeProjectHttpPolicyChanges } from "./project/project-config-storage.js";
import { ensureBackgroundTaskProject as ensureBackgroundTaskProjectRecord } from "./project/background-task-project.js";
import { subscribeProjectArchiveChanges } from "./project/project-config-storage.js";
import { ProjectAutoArchiveSettings } from "./project/project-auto-archive.js";
import { ProjectQuietCompletionResolver } from "./project/project-quiet-completion.js";
import { createProjectAutoArchive } from "./project/project-auto-archive-service.js";
import { ProjectProxyRecorder } from "./project-call-permissions/project-proxy-recorder.js";
import { AgentShareStore } from "./agent-share/agent-share-store.js";
import { mountAgentShareRoutes } from "./agent-share/agent-share-routes.js";
import { createConfiguredAgentHooksLaunchContext } from "./agent-hooks/configured-agent-hooks.js";
import { createAgentInvocationAccounting } from "./usage/agent-invocation-accounting.js";
import { registerUsageLedger } from "./usage/usage-runtime.js";
import type { ProviderRuntimeSettings } from "./agent/provider-launch-config.js";
import {
  AGENT_API_CHAT_COMPLETIONS_PATH,
  createModelApiRoute,
  createModelApiStatusRoute,
  MODEL_API_CHAT_COMPLETIONS_PATH,
  type NativeInfer,
} from "./model-api/route.js";
import { createModelInvocationService } from "./model-api/service.js";
import { ModelApiManager } from "./model-api/manager.js";
import { registerModelApiRuntime } from "./model-api/model-api-runtime.js";
import { createConfiguredNativeInfer } from "./model-api/native-infer.js";
import {
  MODEL_API_DEFAULT_DEADLINE_MS,
  MODEL_API_MAX_CONCURRENCY_LIMIT,
  MODEL_API_MAX_DEADLINE_MS_LIMIT,
} from "@getpaseo/protocol/model-api/model-api-messages";
import { createLarkVoicePreparation } from "./channels/lark/lark-voice-summary-preparation.js";
import { registerExecutionProfileRuntime } from "./host-execution/execution-profile-runtime.js";
import { loadExecutionProfileConfig } from "./host-execution/execution-profile-persistence.js";

export type ListenTarget =
  | { type: "tcp"; host: string; port: number }
  | { type: "socket"; path: string }
  | { type: "pipe"; path: string };

function resolveBoundListenTarget(
  listenTarget: ListenTarget,
  httpServer: ReturnType<typeof createHTTPServer>,
): ListenTarget {
  if (listenTarget.type !== "tcp") {
    return listenTarget;
  }

  const address = httpServer.address();
  if (!address || typeof address === "string") {
    throw new Error("HTTP server did not expose a TCP address after listening");
  }

  return {
    type: "tcp",
    host: listenTarget.host,
    port: address.port,
  };
}

// Matches a Windows drive-letter path like C:\ or D:\
const WINDOWS_DRIVE_RE = /^[A-Za-z]:\\/;

export function parseListenString(listen: string): ListenTarget {
  // 1. Windows named pipes: \\.\pipe\... or pipe://...
  if (listen.startsWith("\\\\.\\pipe\\") || listen.startsWith("pipe://")) {
    return {
      type: "pipe",
      path: listen.startsWith("pipe://") ? listen.slice("pipe://".length) : listen,
    };
  }
  // 2. Explicit unix:// prefix
  if (listen.startsWith("unix://")) {
    return { type: "socket", path: listen.slice(7) };
  }
  // 3. Reject Windows absolute drive paths — they are not Unix sockets
  if (WINDOWS_DRIVE_RE.test(listen)) {
    throw new Error(`Invalid listen string (Windows path is not a valid listen target): ${listen}`);
  }
  // 4. POSIX absolute path (/ or ~) — Unix socket
  if (listen.startsWith("/") || listen.startsWith("~")) {
    return { type: "socket", path: listen };
  }
  // 5. Pure numeric — TCP port on 127.0.0.1
  const trimmed = listen.trim();
  if (/^\d+$/.test(trimmed)) {
    const port = parseInt(trimmed, 10);
    return { type: "tcp", host: "127.0.0.1", port };
  }
  // 6. host:port — TCP
  if (listen.includes(":")) {
    const lastColonIdx = listen.lastIndexOf(":");
    const host = listen.slice(0, lastColonIdx);
    const portStr = listen.slice(lastColonIdx + 1);
    const parsedPort = parseInt(portStr, 10);
    if (!Number.isFinite(parsedPort)) {
      throw new Error(`Invalid port in listen string: ${listen}`);
    }
    const cleanHost = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    return { type: "tcp", host: cleanHost || "127.0.0.1", port: parsedPort };
  }
  throw new Error(`Invalid listen string: ${listen}`);
}

function formatListenTarget(listenTarget: ListenTarget | null): string | null {
  if (!listenTarget) {
    return null;
  }
  if (listenTarget.type === "tcp") {
    return `${listenTarget.host}:${listenTarget.port}`;
  }
  return listenTarget.path;
}

export async function fanOutReconciledWorkspaceUpdates(input: {
  sessions: Iterable<{
    syncWorkspaceGitObserversForExternalWorkspaceIds(workspaceIds: Iterable<string>): Promise<void>;
    emitWorkspaceUpdatesForExternalWorkspaceIds(workspaceIds: Iterable<string>): Promise<void>;
  }>;
  workspaceIds: readonly string[];
  logger: Pick<Logger, "warn">;
}): Promise<void> {
  await Promise.all(
    Array.from(input.sessions, async (session) => {
      try {
        await session.syncWorkspaceGitObserversForExternalWorkspaceIds(input.workspaceIds);
      } catch (error) {
        input.logger.warn(
          { err: error },
          "Failed to sync workspace Git observers after reconciliation",
        );
      }
      try {
        await session.emitWorkspaceUpdatesForExternalWorkspaceIds(input.workspaceIds);
      } catch (error) {
        input.logger.warn({ err: error }, "Failed to emit workspace updates after reconciliation");
      }
    }),
  );
}

import { VoiceAssistantWebSocketServer, isDaemonOriginAllowed } from "./websocket-server.js";
import { WorkspaceSetupRuntime } from "./workspace-setup-runtime.js";
import { createWorkspaceLabelService } from "./workspace-labels/index.js";
import { createGitHubService } from "../services/github-service.js";
import { createPaseoWorktree as createRegisteredPaseoWorktree } from "./paseo-worktree-service.js";
import { createWorkspaceProvisioningService } from "./session/workspace-provisioning/workspace-provisioning-service.js";
import { createPaseoWorktreeWorkflow } from "./worktree-session.js";
import { DownloadTokenStore } from "./file-download/token-store.js";
import { mountFilePreview } from "./file-preview/preview-route.js";
import type { OpenAiSpeechProviderConfig } from "./speech/providers/openai/config.js";
import type { LocalSpeechProviderConfig } from "./speech/providers/local/config.js";
import type { RequestedSpeechProviders } from "./speech/speech-types.js";
import { createSpeechService, type SpeechService } from "./speech/speech-runtime.js";
import { AgentManager } from "./agent/agent-manager.js";
import { AgentStorage } from "./agent/agent-storage.js";
import { attachAgentStoragePersistence } from "./persistence-hooks.js";
import { createAgentMcpServer } from "./agent/mcp-server.js";
import {
  createPaseoToolCatalog,
  createPaseoAgentToolManifest,
  type PaseoToolHostDependencies,
} from "./agent/tools/paseo-tools.js";
import type { PaseoToolRuntimeContext } from "./agent/tools/types.js";
import { resolveInitialMutableProviderConfig } from "./agent/initial-mutable-provider-config.js";
import { bootstrapProjectWorkspaceRegistries } from "./project/project-workspace-registry-bootstrap.js";
import { resolveEnabledRelayEndpoints } from "./daemon-relay-config-patch.js";
import { WorkspaceReconciliationService } from "./workspace-reconciliation-service.js";
import {
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
  type WorkspaceArchiveContext,
} from "./workspace-registry.js";
import { CheckoutDiffManager } from "./checkout-diff-manager.js";
import { LoopService } from "./loop-service.js";
import { ScheduleService } from "./schedule/service.js";
import { createScheduleNotificationSender } from "./schedule/result-notification-sender.js";
import { WorkflowService } from "./workflow/service.js";
import { resolveWorkflowProjectVariables } from "./workflow/workflow-project-variables.js";
import { DaemonConfigStore, type MutableDaemonConfig } from "./daemon-config-store.js";
import { createOrchestrationSkills } from "./orchestration-skills/index.js";
import { resolveConfigFromPersisted, type CliConfigOverrides } from "./config.js";
import { BrowserToolsBroker } from "./browser-tools/broker.js";
import { ProjectBrowserProxyLeases } from "./project-call-permissions/project-browser-proxy-leases.js";
import { DaemonConfigBrowserToolsPolicy } from "./browser-tools/policy.js";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";
import { resolveWorkspaceIdForPath } from "./resolve-workspace-id-for-path.js";
import { removeManagedWorkspaceStorage } from "./project/project-storage-paths.js";
import {
  archiveByScope,
  archivePersistedWorkspaceRecord,
  killTerminalsForWorkspace,
  type ActiveWorkspaceRef,
} from "./workspace-archive-service.js";
import { setupAutoArchiveOnMerge } from "./auto-archive-on-merge/index.js";
import { wrapSessionMessage, type SessionOutboundMessage } from "./messages.js";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import { startWorkerTerminalManager } from "../terminal/worker-terminal-manager.js";
import { withTerminalCreateHook } from "../terminal/terminal-create-hook.js";
import { resolvePaseoCliExecutablePath } from "../terminal/terminal.js";
import { applyTerminalAgentHookSetting } from "../terminal/agent-hooks/terminal-agent-hook-setting.js";
import { createExternalSessionManager } from "../terminal/external-session-manager.js";
import { createExternalSessionAdapter } from "../terminal/external-session-adapter.js";
import { createExternalSessionRoute } from "../terminal/external-session-route.js";
import { registerExternalSessionRuntime } from "../terminal/external-session-runtime.js";
import { loadOrCreateDaemonKeyPair } from "./daemon-keypair.js";
import { startRelayTransport, type RelayTransportController } from "./relay-transport.js";
import { startLocalRelayServer, type LocalRelayServerController } from "@getpaseo/relay";
import type { DaemonRuntimeConfig } from "./session/daemon/daemon-session.js";
import type { PushNotificationSender } from "./push/index.js";
import { getOrCreateServerId } from "./server-id.js";
import { resolveDaemonVersion } from "./daemon-version.js";
import type { AgentClient, AgentProvider } from "./agent/agent-sdk-types.js";
import {
  createDefaultExternalProxyRules,
  type AgentProfile,
  type FirstAgentContext,
  type PaseoHostKnowledge,
  type PaseoInstructionTemplate,
  type TerminalProfile,
} from "@getpaseo/protocol/messages";
import {
  ProviderOverrideSchema,
  type AgentProviderRuntimeSettingsMap,
  type ProviderOverride,
} from "./agent/provider-launch-config.js";
import type {
  RelayDeviceType,
  RelayEndpointConfig,
} from "@getpaseo/protocol/relay-endpoint-config";
import { loadPersistedConfig, type PersistedConfig } from "./persisted-config.js";
import { releaseWorkspaceServicePortPlan } from "./workspace-service-port-registry.js";
import { buildHostKnowledgePromptWithCloudCache } from "./knowledge/host-cloud-knowledge-context.js";
import { CloudDocumentCacheService } from "./knowledge/cloud-cache/service.js";
import { ScriptHealthMonitor } from "./script-health-monitor.js";
import { createScriptStatusEmitter } from "./script-status-projection.js";
import type { WorkspaceScriptRuntimeStore } from "./workspace-script-runtime-store.js";
import {
  createWorkspaceScriptRuntimeStore,
  createWorkspaceScriptsServiceWithActivity as createWorkspaceScriptsService,
} from "./workspace-script-activity.js";
import { spawnWorkspaceScript } from "./worktree-bootstrap.js";
import {
  createManagedProcessRegistry,
  createSystemManagedProcessTable,
  type ManagedProcessRegistry,
} from "./managed-processes/managed-processes.js";
import { terminateWithTreeKill } from "../utils/tree-kill.js";
import { isHostnameAllowed, type HostnamesConfig } from "./hostnames.js";
import {
  createRequireBearerMiddleware,
  isAgentMcpRequestAuthorized,
  resolveDaemonPasswordHash,
  type DaemonAuthConfig,
} from "./auth.js";
import { createWebUiMiddleware } from "./web-ui.js";
import { TaskLockService } from "./task-lock/service.js";
import { mountTaskLockRoutes } from "./task-lock/routes.js";
import { TaskLockCoordinator, isLoopbackTaskLockHost } from "./task-lock/coordinator.js";
import { isLocalTaskLockServer } from "@getpaseo/protocol/task-lock";
import { getModelAggregatorService } from "./model-aggregator/service.js";
import { checkAndUpgradeModelAggregatorOnRestart } from "./startup/daemon-restart-flow.js";
import { migrateModelGatewayHome } from "./model-gateway-home.js";
import { buildAggregatorRuntimeExtras } from "./model-coordination/integration.js";
import { ModelCoordinationClient } from "./model-coordination/client.js";
import {
  MODEL_LOCK_ATTEMPT_TIMEOUT_MS,
  MODEL_LOCK_WAIT_NOTICE_MS,
} from "./model-coordination/lock-policy.js";
import { resolveArkModelLimit } from "./model-coordination/ark-limits.js";
import { WorkspaceAutoName } from "./workspace-auto-name.js";
import { createGitMutationService } from "./session/git-mutation/git-mutation-service.js";
import { workspaceIdsOnCheckout } from "./workspace-directory.js";
import { configureGitProcessPolicy } from "../utils/run-git-command.js";
import { resolveGitProcessPolicy } from "../utils/git-process-scheduler.js";
import { resolveFirstAgentPromptTitle } from "./agent/create-agent-title.js";
import {
  createAgentCommand,
  type CreateAgentCommandDependencies,
} from "./agent/create-agent/create.js";
import { archiveAgentCommand, cancelAgentRunCommand } from "./agent/lifecycle-command.js";
import { CreateAgentLifecycleDispatch } from "./agent/create-agent-lifecycle-dispatch.js";
import {
  HubRelationshipController,
  type HubRelationshipClock,
  type HubRelationshipRetryPolicy,
} from "./hub/relationship-controller.js";
import {
  DirectHubRelationshipRemote,
  type HubRelationshipRemote,
} from "./hub/relationship-remote.js";
import { DaemonExecutions } from "./hub/daemon-executions.js";
import { LarkChannelStore } from "./channels/lark/lark-channel-store.js";
import { withLarkAgentBotSessions } from "./channels/lark/lark-agent-bot-binding.js";
import { WecomChannelStore } from "./channels/wecom/wecom-channel-store.js";
import { WecomChannelService } from "./channels/wecom/wecom-channel-service.js";
import { WecomChannelManagement } from "./channels/wecom/wecom-management.js";
import { createWecomPaseoExecution } from "./channels/wecom/wecom-paseo-execution.js";
import { ensureUnarchivedAgentLoaded } from "./agent/agent-loading.js";
import { MiniappContactStore } from "./channels/miniapp/miniapp-contact-store.js";
import { OfficialLarkChannelClientAdapter } from "./channels/lark/lark-client-adapter.js";
import { LarkChannelService } from "./channels/lark/lark-channel-service.js";
import { createLarkNativeHost } from "./channels/lark/agent-dock/native-host.js";
import { NativeWorkbenchRecovery } from "./channels/lark/agent-dock/native-recovery.js";
import { larkBotCredentialFingerprint } from "./channels/lark/lark-bot-permission-binding.js";
import { NativeWorkbenchLark } from "./channels/lark/agent-dock/native-notifications.js";
import { NativeWorkbenchDrafts } from "./channels/lark/agent-dock/native-drafts.js";
import { createNativeWorkbenchLarkClient } from "./channels/lark/agent-dock/native-lark-client.js";
import {
  createNativeWorkbenchHost,
  withNativeRecoveryCallbacks,
} from "./channels/lark/agent-dock/native-workbench.js";
import { createWorkbenchIngress } from "./plugins/builtin/workbench-ingress.js";
import { isWorkbenchCompanionProtected } from "./plugins/builtin/workbench-protection.js";
import { hasLarkTaskWorkspaceResources } from "./channels/lark/lark-task-workspace-resources.js";
import { createLarkTaskWorkspaceArchiveHost } from "./channels/lark/lark-task-workspace-archive-host.js";
import { LarkReminderService } from "./channels/lark/lark-reminder-service.js";
import { LarkDirectoryService } from "./channels/lark/lark-directory-service.js";
import { LarkDirectoryStore } from "./channels/lark/lark-directory-store.js";
import { LarkUserOAuthService } from "./channels/lark/lark-user-oauth-service.js";
import { LarkUserOAuthStore } from "./channels/lark/lark-user-oauth-store.js";
import {
  createLarkUserOAuthCallbackRoute,
  createLarkUserOAuthCallbackResultRoute,
  LARK_USER_OAUTH_CALLBACK_PATH,
  LARK_USER_OAUTH_CALLBACK_RESULT_PATH,
} from "./channels/lark/lark-user-oauth-callback-route.js";
import { AssistantStore } from "./assistants/assistant-store.js";
import { PaseoMemoryStore } from "./memory/memory-store.js";
import { PaseoMemoryService } from "./memory/memory-service.js";
import { createMemoryWorkspaceProjectIndex } from "./memory/memory-workspace-project-index.js";
import { LeaderService } from "./leader/leader-service.js";
import { TeamStore } from "./team/team-store.js";
import { McpStore } from "./mcp/mcp-store.js";
import { SkillMaterializer } from "./skill/skill-materializer.js";
import { SkillStore } from "./skill/skill-store.js";
import { UnifiedPluginService } from "./plugins/unified-plugin-service.js";
import { subscribeWorkspaceArchiveLifecycle } from "./workspace-archive-lifecycle.js";
import { PluginHttpServiceManager } from "./plugin/plugin-http-service-manager.js";
import { PluginAppService } from "./plugin/plugin-app-service.js";
import { BambooTroubleshooterManager } from "./plugin/bamboo-troubleshooter-manager.js";
import { ArgosTroubleshooterManager } from "./plugin/argos-troubleshooter-manager.js";
import { LarkAlertTroubleshooterRecordStore } from "./plugin/alert-troubleshooter-record-store.js";
import { originalAgentTaskBinding } from "./plugin/alert-task-original-binding.js";
import { BambooBotCredentialStore } from "./plugin/bamboo-bot-credential-store.js";
import { BambooBotCredentialResolver } from "./plugin/bamboo-bot-credential-resolver.js";
import { BambooBotCredentialService } from "./plugin/bamboo-bot-credential-service.js";
import { waitForAlertTroubleshooterAgent as waitForAlertTroubleshooterAgentWithTimeout } from "./plugin/alert-troubleshooter-agent-wait.js";
import { PluginWorkflowMemoryStoreWriter } from "./plugin/plugin-workflow-memory-writer.js";
import { createBambooAgentContinuation } from "./plugin/bamboo-agent-continuation.js";
import { importProviderResourcesOnStartup } from "./shared-resource-importer.js";
import { ProjectIndexService } from "./project/project-index-service.js";
import { ProjectLarkContextService } from "./project/project-lark-context-service.js";
import { resolveProjectSourceDirectory } from "./project/project-source-directory.js";

const MAX_MCP_DEBUG_BATCH_ITEMS = 10;
const REDACTED_LOG_VALUE = "[redacted]";
const IDLE_AGENT_RUNTIME_TTL_MS = 2 * 60 * 1000;
const IDLE_AGENT_RUNTIME_SWEEP_INTERVAL_MS = 15 * 1000;
const DOWNLOAD_OPEN_FLAGS =
  process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW;

const TerminalActivityReportSchema = z.object({
  terminalId: z.string().min(1),
  token: z.string().min(1),
  state: z.enum(["running", "idle", "needs-input"]),
});

const TERMINAL_ACTIVITY_STATE_MAP = {
  running: "working",
  idle: "idle",
  "needs-input": "attention",
} as const;

export function createTerminalActivityRouteHandler(
  terminalManager: TerminalManager,
): express.RequestHandler {
  return async (req, res) => {
    if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const parsed = TerminalActivityReportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid terminal activity report" });
      return;
    }

    const validation = terminalManager.validateTerminalActivityToken(
      parsed.data.terminalId,
      parsed.data.token,
    );
    if (validation !== "valid") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    try {
      const updated = await terminalManager.setTerminalActivity(
        parsed.data.terminalId,
        TERMINAL_ACTIVITY_STATE_MAP[parsed.data.state],
      );
      if (!updated) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      res.status(204).end();
    } catch {
      res.status(500).json({ error: "Failed to update terminal activity" });
    }
  };
}

function summarizeAgentMcpDebugMessage(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {
      type: body === null ? "null" : typeof body,
    };
  }

  const record = body as Record<string, unknown>;
  const method = typeof record.method === "string" ? record.method : undefined;
  return {
    type: "object",
    ...(typeof record.jsonrpc === "string" ? { jsonrpc: record.jsonrpc } : {}),
    ...(method ? { method } : {}),
    hasId: Object.prototype.hasOwnProperty.call(record, "id"),
    hasParams: Object.prototype.hasOwnProperty.call(record, "params"),
  };
}

function summarizeAgentMcpDebugBody(body: unknown): Record<string, unknown> {
  if (!Array.isArray(body)) {
    return summarizeAgentMcpDebugMessage(body);
  }

  const messages = body.slice(0, MAX_MCP_DEBUG_BATCH_ITEMS).map(summarizeAgentMcpDebugMessage);
  return {
    type: "batch",
    count: body.length,
    messages,
    ...(body.length > messages.length ? { omitted: body.length - messages.length } : {}),
  };
}

export type PaseoOpenAIConfig = OpenAiSpeechProviderConfig;
export type PaseoLocalSpeechConfig = LocalSpeechProviderConfig;

export interface PaseoSpeechSttLanguages {
  dictation: string;
  voice: string;
}

export interface PaseoSpeechConfig {
  providers: RequestedSpeechProviders;
  localModelsDir: string;
  sttLanguages?: PaseoSpeechSttLanguages;
  local?: PaseoLocalSpeechConfig;
}

export type DaemonLifecycleIntent =
  | {
      type: "shutdown";
      clientId: string;
      requestId: string;
      reason: string;
      keepTerminals: boolean;
    }
  | {
      type: "restart";
      clientId: string;
      requestId: string;
      reason: string;
      keepTerminals: boolean;
    };

export interface PaseoDaemonConfig {
  deprecatedConfigWarnings?: string[];
  listen: string;
  paseoHome: string;
  /** Real OS user home for agent profiles and standalone model gateway data. */
  userHome?: string;
  daemonVersion?: string;
  desktopManaged?: boolean;
  worktreesRoot?: string;
  corsAllowedOrigins: string[];
  allowedHosts?: HostnamesConfig;
  hostnames?: HostnamesConfig;
  trustedProxies?: true | string[];
  mcpEnabled?: boolean;
  tools?: ResolvedDaemonToolsConfig;
  usageEnabled?: boolean;
  mcpInjectIntoAgents?: boolean;
  browserToolsEnabled?: boolean;
  externalProxyEnabled?: boolean;
  externalProxy?: MutableDaemonConfig["externalProxy"];
  toolAudit?: MutableDaemonConfig["toolAudit"];
  agentHooks?: MutableDaemonConfig["agentHooks"];
  git?: {
    maxProcessesPerSecond: number;
    maxProcessConcurrency: number;
  };
  clientAccessRequireApproval?: boolean;
  projectIndexUpdateIntervalMinutes?: number;
  hostKnowledge?: PaseoHostKnowledge;
  instructionTemplates?: PaseoInstructionTemplate[];
  autoArchiveAfterMerge?: boolean;
  enableTerminalAgentHooks?: boolean;
  appendSystemPrompt?: string;
  terminalProfiles?: TerminalProfile[];
  modelScenarios?: MutableDaemonConfig["modelScenarios"];
  arkConnections?: MutableDaemonConfig["arkConnections"];
  agentProfiles?: AgentProfile[];
  staticDir: string;
  mcpDebug: boolean;
  isDev?: boolean;
  agentClients: Partial<Record<AgentProvider, AgentClient>>;
  agentStoragePath: string;
  relayEnabled?: boolean;
  relayEnabledMutable?: boolean;
  relayEndpoints?: RelayEndpointConfig[];
  relayPairingBaseUrls?: string[];
  relayEndpoint?: string;
  relayPublicEndpoint?: string;
  relayUseTls?: boolean;
  relayPublicUseTls?: boolean;
  lanRelay?: {
    enabled: boolean;
    listen: string;
    publicEndpoint?: string;
    pairingBaseUrl?: string;
    webApp?: {
      enabled: boolean;
      path: string;
    };
  };
  webUi?: {
    enabled: boolean;
    distDir: string | null;
  };
  serviceProxy?: {
    standaloneListen?: string | null;
    publicBaseUrl?: string | null;
  };
  appBaseUrl?: string;
  auth?: DaemonAuthConfig;
  openai?: PaseoOpenAIConfig;
  speech?: PaseoSpeechConfig;
  voiceLlmProvider?: AgentProvider | null;
  voiceLlmProviderExplicit?: boolean;
  voiceLlmModel?: string | null;
  dictationFinalTimeoutMs?: number;
  downloadTokenTtlMs?: number;
  agentProviderSettings?: AgentProviderRuntimeSettingsMap;
  providerCatalogRefreshTimeoutMs?: number;
  skillSelection?: NonNullable<MutableDaemonConfig["skills"]>["selection"];
  skillSyncToAgents?: boolean;
  pluginsEnabled?: boolean;
  plugins?: MutableDaemonConfig["plugins"];
  pluginRegistries?: PluginRegistries;
  pluginRegistryUrl?: string;
  idleRuntimeCleanup?: boolean;
  resumeOnStartup?: boolean;
  resumePrompt?: string;
  relayRequireProtectedSecurity?: boolean;
  metadataGeneration?: {
    providers?: Array<{
      provider: string;
      model?: string;
      thinkingOptionId?: string;
    }>;
    instructions?: string;
  };
  providerOverrides?: Record<string, ProviderOverride>;
  log?: PersistedConfig["log"];
  configReload?: {
    env: NodeJS.ProcessEnv;
    cli?: CliConfigOverrides;
    overrideControlledPaths: string[];
    relayEnabledFallback: boolean;
    startupPersisted: PersistedConfig;
  };
  onLifecycleIntent?: (intent: DaemonLifecycleIntent) => void;
  pushNotificationSender?: PushNotificationSender;
  pushNotifications?: import("./push/index.js").PushNotifications;
  managedProcesses?: ManagedProcessRegistry;
}

function resolveRelayServerDeviceType(desktopManaged: boolean | undefined): RelayDeviceType {
  if (!desktopManaged) return "cli";
  if (process.platform === "darwin") return "mac";
  if (process.platform === "win32") return "windows";
  return "linux";
}

export interface PaseoDaemon {
  config: PaseoDaemonConfig;
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  terminalManager: TerminalManager;
  tunnelManager: TunnelManager;
  serviceProxy: ServiceProxySubsystem;
  scriptRuntimeStore: WorkspaceScriptRuntimeStore;
  browserToolsBroker: BrowserToolsBroker;
  workflowService: WorkflowService;
  start(): Promise<void>;
  stop(options?: { keepTerminals?: boolean }): Promise<void>;
  getListenTarget(): ListenTarget | null;
  getServerId(): string;
}

export interface PaseoDaemonDependencies {
  builtinPlugins?: BuiltinPluginLoader;
  lazyTerminalWorker?: boolean;
  speechService?: SpeechService;
  getTailscaleNetwork?: () => TailscaleNetwork;
  hubRelationshipRemote?: HubRelationshipRemote;
  hubRelationshipClock?: HubRelationshipClock;
  hubRelationshipRetryPolicy?: HubRelationshipRetryPolicy;
  createHubDaemonId?: () => string;
  serverFeatureOverrides?: {
    daemonStatusRpc?: boolean;
    relayConfig?: boolean;
    projectExternalProxy?: boolean;
  };
}

function createBootstrapManagedProcessRegistry(
  config: Pick<PaseoDaemonConfig, "paseoHome" | "managedProcesses">,
  logger: Logger,
): ManagedProcessRegistry {
  if (config.managedProcesses) {
    return config.managedProcesses;
  }

  return createManagedProcessRegistry({
    paseoHome: config.paseoHome,
    processTable: createSystemManagedProcessTable(),
    terminateProcess: terminateWithTreeKill,
    logger,
  });
}

async function reconcileManagedProcessLedger(
  managedProcesses: ManagedProcessRegistry,
  logger: Logger,
): Promise<void> {
  const reapResult = await managedProcesses.reapStale();
  if (reapResult.checked > 0 || reapResult.errors.length > 0) {
    logger.info(reapResult, "Managed helper process ledger reconciled");
  }
}

function mountWebUi(app: express.Application, config: PaseoDaemonConfig, logger: Logger): void {
  app.use(
    createWebUiMiddleware({
      enabled: config.webUi?.enabled ?? false,
      distDir: config.webUi?.distDir ?? null,
      label: getHostname(),
      logger,
    }),
  );
}

function resolveExpressTrustProxySetting(config: PaseoDaemonConfig): true | string[] {
  return config.trustedProxies ?? ["loopback"];
}

function resolveInitialRelayEndpoints(
  config: PaseoDaemonConfig,
): MutableDaemonConfig["relay"]["endpoints"] {
  if (config.relayEndpoints !== undefined) {
    return config.relayEndpoints;
  }
  if (!config.relayEndpoint) {
    return [];
  }
  return [
    {
      endpoint: config.relayEndpoint,
      useTls: config.relayUseTls ?? false,
      ...(config.relayPublicEndpoint ? { publicEndpoint: config.relayPublicEndpoint } : {}),
      ...(config.relayPublicUseTls !== undefined ? { publicUseTls: config.relayPublicUseTls } : {}),
    },
  ];
}

// oxlint-disable-next-line complexity
function createInitialMutableDaemonConfig(config: PaseoDaemonConfig): MutableDaemonConfig {
  const tools = resolveDaemonToolsFromConfigOptions(config);
  const initialConfig: MutableDaemonConfig = {
    tools: { enabled: tools.enabled, groups: { ...tools.groups } },
    usage: { enabled: config.usageEnabled !== false },
    mcp: {
      enabled: config.mcpEnabled ?? true,
      injectIntoAgents: tools.enabled,
    },
    ...(config.hostnames !== undefined ? { hostnames: config.hostnames } : {}),
    cors: { allowedOrigins: config.corsAllowedOrigins },
    trustedProxies: config.trustedProxies ?? ["loopback"],
    git: config.git ?? resolveGitProcessPolicy({ env: process.env }),
    app: { baseUrl: config.appBaseUrl ?? "https://app.paseo.sh" },
    ...(config.providerCatalogRefreshTimeoutMs !== undefined
      ? { catalogRefreshTimeoutMs: config.providerCatalogRefreshTimeoutMs }
      : {}),
    browserTools: { enabled: tools.groups.browser },
    externalProxy: config.externalProxy ?? {
      enabled: config.externalProxyEnabled ?? false,
      rules: createDefaultExternalProxyRules(),
    },
    toolAudit: config.toolAudit ?? { enabled: false, rules: [] },
    agentHooks: config.agentHooks ?? { enabled: false, hooks: [] },
    clientAccess: {
      requireApproval: config.clientAccessRequireApproval ?? false,
    },
    projectIndexing: {
      updateIntervalMinutes: config.projectIndexUpdateIntervalMinutes ?? 1440,
    },
    ...(config.hostKnowledge !== undefined ? { knowledge: config.hostKnowledge } : {}),
    instructionTemplates: config.instructionTemplates,
    relay: {
      enabled: config.relayEnabled ?? true,
      requireProtectedSecurity: config.relayRequireProtectedSecurity ?? true,
      endpoints: resolveInitialRelayEndpoints(config),
      pairingBaseUrls: config.relayPairingBaseUrls ?? [],
      local: config.lanRelay ?? {
        enabled: false,
        listen: "0.0.0.0:6769",
        webApp: {
          enabled: false,
          path: "/app",
        },
      },
    },
    providers: resolveInitialMutableProviderConfig(config.providerOverrides),
    metadataGeneration: {
      providers: config.metadataGeneration?.providers ?? [],
      ...(config.metadataGeneration?.instructions?.trim()
        ? { instructions: config.metadataGeneration.instructions.trim() }
        : {}),
    },
    autoArchiveAfterMerge: config.autoArchiveAfterMerge ?? false,
    enableTerminalAgentHooks: config.enableTerminalAgentHooks ?? false,
    idleRuntimeCleanup: config.idleRuntimeCleanup !== false,
    resumeOnStartup: config.resumeOnStartup === true,
    resumePrompt: config.resumePrompt ?? "Resume working.",
    appendSystemPrompt: config.appendSystemPrompt ?? "",
    arkConnections: config.arkConnections ?? {},
    modelScenarios: config.modelScenarios ?? [],
    pluginsEnabled: config.pluginsEnabled ?? false,
    plugins: config.plugins ?? {},
    skills: {
      selection: config.skillSelection,
      ...(config.skillSyncToAgents !== undefined ? { syncToAgents: config.skillSyncToAgents } : {}),
    },
  };

  if (config.terminalProfiles !== undefined) {
    initialConfig.terminalProfiles = config.terminalProfiles;
  }

  if (config.agentProfiles !== undefined) {
    initialConfig.agentProfiles = config.agentProfiles;
  }

  return initialConfig;
}

function resolveMutableLocalRelayWebApp(local: MutableDaemonConfig["relay"]["local"]): {
  enabled: boolean;
  path: string;
} {
  return {
    enabled: local.webApp?.enabled ?? false,
    path: local.webApp?.path ?? "/app",
  };
}

function createLocalRelaySignature(local: MutableDaemonConfig["relay"]["local"]): string {
  if (!local.enabled) return "";
  const webApp = resolveMutableLocalRelayWebApp(local);
  return `${local.listen}\n${local.publicEndpoint ?? ""}\n${
    local.pairingBaseUrl ?? ""
  }\n${webApp.enabled ? "1" : "0"}\n${webApp.path}`;
}

// oxlint-disable-next-line complexity
export async function createPaseoDaemon(
  config: PaseoDaemonConfig,
  rootLogger: Logger,
  dependencies: PaseoDaemonDependencies = {},
): Promise<PaseoDaemon> {
  const hostMachineKindReady = primeHostMachineKind();
  const managedClaudeApiKey = process.env[MANAGED_CLAUDE_API_KEY_ENV]?.trim();
  // Host credentials belong to the daemon, including when enforcement is off.
  delete process.env[MANAGED_CLAUDE_API_KEY_ENV];
  configureGitProcessPolicy(config.git ?? resolveGitProcessPolicy({ env: process.env }));
  const logger = rootLogger.child({ module: "bootstrap" });
  const obsoleteTimelineDirectory = path.join(config.paseoHome, "agent-timelines");
  await rm(obsoleteTimelineDirectory, { recursive: true, force: true }).catch((error) => {
    logger.warn(
      { err: error, path: obsoleteTimelineDirectory },
      "Failed to remove obsolete agent timeline data",
    );
  });
  for (const warning of config.deprecatedConfigWarnings ?? []) {
    logger.warn(warning);
  }
  await mkdir(config.paseoHome, { recursive: true });
  const database = openDaemonDatabase({
    path: path.join(config.paseoHome, "paseo.db"),
    modules: [timelineSchema, agentMessageQueueSchema, ...personaParitySchemas],
    logger: rootLogger.child({ module: "database" }),
  });
  const timeline = createStoredAgentTimeline(database);
  const agentMessageQueueStore = createSqliteAgentMessageQueueStore(database);
  try {
    return await assemblePaseoDaemon({
      config,
      logger,
      dependencies,
      managedClaudeApiKey,
      hostMachineKindReady,
      database,
      timeline,
      agentMessageQueueStore,
    });
  } catch (error) {
    await timeline.close();
    database.close();
    throw error;
  }
}

interface PaseoDaemonAssembly {
  config: PaseoDaemonConfig;
  logger: Logger;
  dependencies: PaseoDaemonDependencies;
  managedClaudeApiKey: string | undefined;
  hostMachineKindReady: Promise<HostMachineKind | null>;
  database: DaemonDatabase;
  timeline: AgentTimeline;
  agentMessageQueueStore: AgentMessageQueueStore;
}

function resolveDaemonStartupOptions(config: PaseoDaemonConfig) {
  return {
    daemonVersion: config.daemonVersion ?? resolveDaemonVersion(import.meta.url),
    downloadTokenTtlMs: config.downloadTokenTtlMs ?? 60000,
    serviceProxyListenTarget: config.serviceProxy?.standaloneListen
      ? parseListenString(config.serviceProxy.standaloneListen)
      : null,
    serviceProxyPublicBaseUrl: config.serviceProxy?.publicBaseUrl ?? null,
    configuredHostnames: config.hostnames ?? config.allowedHosts,
    appBaseUrl: config.appBaseUrl ?? "https://app.paseo.sh",
    listenOverridden:
      config.configReload?.overrideControlledPaths.includes("daemon.listen") ?? false,
    mcpEnabled: config.mcpEnabled ?? true,
  };
}

async function createDaemonStartupServices({
  config,
  logger,
  dependencies,
}: Pick<PaseoDaemonAssembly, "config" | "logger" | "dependencies">) {
  const externalProxyCapability = await detectProjectExternalProxyCapability();
  const userHome = config.userHome ?? config.paseoHome;
  const mitm =
    process.platform === "darwin" || process.platform === "linux"
      ? await loadOrCreateMitmCa(config.paseoHome)
      : undefined;
  if (mitm && !(await installMitmCaToMacSystemKeychain(mitm.certPath))) {
    logger.warn(
      "HTTPS inspection CA could not be installed to the macOS system keychain; " +
        "Go-based agents will not trust the inspection CA. Run Paseo with admin " +
        "privileges or install the CA into the system keychain manually.",
    );
  }
  const initialMutableConfig = createInitialMutableDaemonConfig(config);
  const speechService =
    dependencies.speechService ??
    createSpeechService({
      logger,
      openaiConfig: config.openai,
      speechConfig: config.speech,
    });
  const daemonConfigStore = new DaemonConfigStore(config.paseoHome, initialMutableConfig, logger, {
    externalProxyAvailable: externalProxyCapability.available,
    httpsPathCaptureAvailable: mitm !== undefined,
    retainExternalProxyOnUnavailable: process.platform === "darwin" || process.platform === "linux",
    relayEnabledMutable: config.relayEnabledMutable ?? true,
    startupPersisted: config.configReload?.startupPersisted,
    speech: createSpeechSettingsOwner({
      paseoHome: config.paseoHome,
      env: config.configReload?.env ?? process.env,
      speechService,
    }),
    reloadSource: {
      resolve: (persisted) => {
        const reloaded = resolveConfigFromPersisted(config.paseoHome, persisted, {
          env: config.configReload?.env ?? process.env,
          cli: config.configReload?.cli,
          relayEnabledFallback: config.configReload?.relayEnabledFallback,
          userHome,
        });
        return {
          mutable: createInitialMutableDaemonConfig(reloaded),
          listen: reloaded.listen,
          overrideControlledPaths: reloaded.configReload?.overrideControlledPaths ?? [],
        };
      },
    },
  });
  return { externalProxyCapability, mitm, speechService, daemonConfigStore };
}

// Host adapter gates remain explicit alongside the existing daemon lifecycle.
// oxlint-disable-next-line complexity
async function assemblePaseoDaemon({
  config,
  logger,
  dependencies,
  managedClaudeApiKey,
  hostMachineKindReady,
  database,
  timeline,
  agentMessageQueueStore,
}: PaseoDaemonAssembly): Promise<PaseoDaemon> {
  const bootstrapStart = performance.now();
  const elapsed = () => `${(performance.now() - bootstrapStart).toFixed(0)}ms`;
  const userHome = config.userHome ?? config.paseoHome;
  const migratedModelGatewayHome = await migrateModelGatewayHome(config.paseoHome, userHome);
  if (
    migratedModelGatewayHome.directories.length > 0 ||
    migratedModelGatewayHome.unitFiles.length > 0
  ) {
    logger.info(
      {
        directories: migratedModelGatewayHome.directories,
        unitFiles: migratedModelGatewayHome.unitFiles,
      },
      "Migrated model gateway data from Paseo home to user home",
    );
  }
  const startupOptions = resolveDaemonStartupOptions(config);
  const { daemonVersion, downloadTokenTtlMs, serviceProxyPublicBaseUrl } = startupOptions;
  const { externalProxyCapability, mitm, speechService, daemonConfigStore } =
    await createDaemonStartupServices({ config, logger, dependencies });
  const orchestrationSkills = createOrchestrationSkills(daemonConfigStore);
  void orchestrationSkills.autoUpdate().catch((error) => {
    logger.error({ err: error }, "Failed to maintain orchestration skills at startup");
  });
  const browserToolsPolicy = new DaemonConfigBrowserToolsPolicy(daemonConfigStore);
  const browserToolsBroker = new BrowserToolsBroker({
    isEnabled: () => browserToolsPolicy.isEnabled(),
    requireProjectBrowser: () => daemonConfigStore.get().externalProxy.enabled,
  });
  let browserEgressEnforced = daemonConfigStore.get().externalProxy.enabled;
  daemonConfigStore.onChange((next) => {
    if (!browserToolsPolicy.isEnabled() || (next.externalProxy.enabled && !browserEgressEnforced)) {
      browserToolsBroker.revokePendingRequests();
    }
    browserEgressEnforced = next.externalProxy.enabled;
  });

  const modelAggregatorService = getModelAggregatorService(userHome);
  modelAggregatorService.setRuntimeExtrasProvider(() =>
    buildAggregatorRuntimeExtras(userHome, daemonConfigStore.get().arkConnections),
  );
  daemonConfigStore.onChange(() => {
    void modelAggregatorService.refreshRuntime().catch((error) => {
      logger.warn({ err: error }, "Failed to refresh model aggregator runtime extras");
    });
  });
  const modelAggregatorRestart = checkAndUpgradeModelAggregatorOnRestart({
    aggregator: modelAggregatorService,
    logger,
  });
  const modelAggregatorReady = modelAggregatorRestart.then(() => undefined);

  const serverId = getOrCreateServerId(config.paseoHome, { logger });
  const daemonKeyPair = await loadOrCreateDaemonKeyPair(config.paseoHome, logger);
  const managedProcesses = createBootstrapManagedProcessRegistry(config, logger);
  // Reconcile the helper-process ledger in the background so it never blocks the
  // daemon from coming up; terminating a live leftover can take a few seconds.
  // Best-effort, so a failure is logged here rather than crashing startup.
  void reconcileManagedProcessLedger(managedProcesses, logger).catch((error) => {
    logger.warn({ err: error }, "Failed to reconcile managed helper process ledger");
  });
  const relayTransports = new Map<string, RelayTransportController>();
  const discoveredRelayPairingBaseUrls = new Map<string, string>();
  let localRelayServer: LocalRelayServerController | null = null;
  let appliedLocalRelaySignature = "";
  let relayReconcileGeneration = 0;
  let relayReconcileQueue = Promise.resolve();
  let relayReconcileStopped = false;
  let disposeRelayConfigListener: (() => void) | null = null;

  const staticDir = config.staticDir;

  const downloadTokenStore = new DownloadTokenStore({
    ttlMs: downloadTokenTtlMs,
  });

  // Capability token authenticating the daemon's own agents to the loopback
  // Agent MCP endpoint (/mcp/agents). Random per daemon run, injected only into
  // local agent configs and the daemon's own MCP client — never sent to remote
  // clients — so it cannot be replayed off-box. This lets the injected MCP
  // authenticate even when the daemon password is set via the app (hash only,
  // no plaintext available). Mirrors the /api/files/download capability-token
  // pattern.
  const agentMcpAuthToken = randomUUID();

  const listenTarget = parseListenString(getMainListenAddress(config.listen));
  const taskLockOwnPorts = new Set<number>();
  if (listenTarget.type === "tcp" && listenTarget.port !== 0) {
    taskLockOwnPorts.add(listenTarget.port);
  }
  let serviceProxyListenTarget = startupOptions.serviceProxyListenTarget;
  const serviceProxy = createServiceProxySubsystem({
    logger,
    publicBaseUrl: serviceProxyPublicBaseUrl,
  });

  const app = express();
  app.set("trust proxy", resolveExpressTrustProxySetting(config));
  daemonConfigStore.onFieldChange("trustedProxies", (value) => {
    app.set("trust proxy", value ?? ["loopback"]);
  });
  let boundListenTarget: ListenTarget | null = null;
  let loopbackAgentEndpoint: LoopbackAgentEndpoint | null = null;
  let workspaceRegistry: FileBackedWorkspaceRegistry | null = null;
  const terminalWorker = await startWorkerTerminalManager({
    paseoHome: config.paseoHome,
    paseoVersion: daemonVersion,
    logger,
    getTerminalActivityUrl: () => loopbackAgentEndpoint?.getTerminalActivityUrl() ?? null,
    eagerLaunch: !dependencies.lazyTerminalWorker,
  });
  const workspaceActivityOperations = new WorkspaceActivityOperations();
  const runWorkspaceActivity = workspaceActivityOperations.run.bind(workspaceActivityOperations);
  const terminalManager = withProjectTerminalAdmission(
    withTerminalCreateHook(terminalWorker, {
      before: (name, request) => pluginRuntime.before(name, request),
    }),
    () => ({ projects: projectRegistry, workspaces: workspaceRegistry! }),
  );
  applyTerminalAgentHookSetting({ store: daemonConfigStore, logger });

  const tunnelManager = new TunnelManager({ logger });
  const workspaceRuntimeStore = createWorkspaceRuntimeStore();
  const workspaceArchiveOperations = new WorkspaceArchiveOperations();
  const scriptRuntimeStore = createWorkspaceScriptRuntimeStore(runWorkspaceActivity);
  const workspaceSetupRuntime = new WorkspaceSetupRuntime();
  let configuredHostnames = startupOptions.configuredHostnames;
  let appBaseUrl = startupOptions.appBaseUrl;
  daemonConfigStore.onFieldChange("hostnames", (value) => {
    configuredHostnames = value as HostnamesConfig | undefined;
  });
  daemonConfigStore.onFieldChange("app.baseUrl", (value) => {
    appBaseUrl = typeof value === "string" ? value : "https://app.paseo.sh";
    daemonRuntimeConfig.appBaseUrl = appBaseUrl;
  });
  let wsServer: VoiceAssistantWebSocketServer | null = null;
  let unregisterUsageLedger: (() => void) | undefined;
  let unregisterModelApiRuntime: (() => void) | undefined;
  let unregisterExecutionProfileRuntime: (() => void) | undefined;
  let unregisterExternalSessionRuntime: (() => void) | undefined;
  let larkUserOAuthService: LarkUserOAuthService | null = null;
  const daemonRuntimeConfig: DaemonRuntimeConfig = {
    userHome,
    getListenStatus: (localEndpoint) => listeners.refreshStatus(localEndpoint),
    isTailscaleEndpoint: (endpoint) => listeners.isTailscaleEndpoint(endpoint),
    setTailscaleEnabled: (enabled, endpoint, confirmed) =>
      daemonConfigStore.setTailscaleEnabled(enabled, endpoint, confirmed),
    listen: config.listen,
    worktreesRoot: config.worktreesRoot,
    appBaseUrl,
    desktopManaged: config.desktopManaged === true,
    relayDeviceType: resolveRelayServerDeviceType(config.desktopManaged),
    getLocalRelayStatus: () => localRelayServer?.getStatus() ?? null,
    deleteLocalRelayHistory: (historyId) => localRelayServer?.deleteHistory(historyId) ?? false,
    getRelayConfig: () => daemonRuntimeConfig.relay ?? null,
    relay: null,
  };
  let larkChannelService: LarkChannelService;
  let projectAutoArchiveService: ReturnType<typeof createProjectAutoArchive> | undefined;
  let projectLarkContextService: ProjectLarkContextService;
  let bambooTroubleshooterManager: BambooTroubleshooterManager | null = null;
  let argosTroubleshooterManager: ArgosTroubleshooterManager | null = null;
  let assistantStore: AssistantStore;

  const relayKey = (relay: RelayEndpointConfig): string =>
    `${relay.useTls ? "wss" : "ws"}://${relay.endpoint}`;

  type EffectiveRelayEndpoint = RelayEndpointConfig;

  const dedupeEffectiveRelayEndpoints = (
    endpoints: EffectiveRelayEndpoint[],
  ): EffectiveRelayEndpoint[] => {
    const unique: EffectiveRelayEndpoint[] = [];
    const indexesByPublicEndpoint = new Map<string, number>();
    for (const relay of endpoints) {
      const publicEndpoint = relay.publicEndpoint ?? relay.endpoint;
      const existingIndex = indexesByPublicEndpoint.get(publicEndpoint);
      if (existingIndex === undefined) {
        indexesByPublicEndpoint.set(publicEndpoint, unique.length);
        unique.push(relay);
        continue;
      }
      const existing = unique[existingIndex];
      const existingUseTls = existing?.publicUseTls ?? existing?.useTls ?? false;
      const nextUseTls = relay.publicUseTls ?? relay.useTls;
      if (!existingUseTls && nextUseTls) {
        unique[existingIndex] = relay;
      } else if (existingUseTls === nextUseTls && existing) {
        // Keep the original position, but prefer the latest runtime metadata.
        // The local Relay is appended after configured Relay rows and supplies
        // the actual hosted web-app URL (for example http://host:6769/app).
        unique[existingIndex] = {
          ...existing,
          ...relay,
          pairingBaseUrl: relay.pairingBaseUrl ?? existing.pairingBaseUrl,
        };
      }
    }
    return unique;
  };

  const updateRuntimeRelayConfig = (
    relayConfig: MutableDaemonConfig["relay"],
    effectiveEndpoints: EffectiveRelayEndpoint[],
  ): void => {
    const publicEndpoints = effectiveEndpoints.map(
      ({ endpoint, useTls, publicEndpoint, publicUseTls, pairingBaseUrl }) => {
        const discoveredPairingBaseUrl = discoveredRelayPairingBaseUrls.get(
          `${useTls ? "wss" : "ws"}://${endpoint}`,
        );
        return {
          endpoint,
          useTls,
          ...(publicEndpoint ? { publicEndpoint } : {}),
          ...(publicUseTls !== undefined ? { publicUseTls } : {}),
          ...(discoveredPairingBaseUrl || pairingBaseUrl
            ? { pairingBaseUrl: discoveredPairingBaseUrl ?? pairingBaseUrl }
            : {}),
        };
      },
    );
    const first = publicEndpoints[0];
    // Keep this list limited to user-configured shared pairing frontends.
    // Endpoint-discovered and local Relay URLs remain on their endpoint.
    const pairingBaseUrls = relayConfig.pairingBaseUrls.filter(
      (value, index, values) => values.indexOf(value) === index,
    );
    daemonRuntimeConfig.relay = {
      enabled: publicEndpoints.length > 0,
      requireProtectedSecurity: relayConfig.requireProtectedSecurity,
      endpoints: publicEndpoints,
      pairingBaseUrls,
      local: {
        ...relayConfig.local,
        ...(localRelayServer
          ? {
              publicEndpoint: localRelayServer.publicEndpoint,
              pairingBaseUrl: localRelayServer.pairingBaseUrl,
            }
          : {}),
      },
      endpoint: first?.endpoint,
      publicEndpoint: first?.publicEndpoint ?? first?.endpoint,
      useTls: first?.useTls,
      publicUseTls: first?.publicUseTls ?? first?.useTls,
    };
  };

  const scheduleRelayReconcile = (relayConfig: MutableDaemonConfig["relay"]): void => {
    if (relayReconcileStopped) return;
    const enabledRelayEndpoints = resolveEnabledRelayEndpoints(relayConfig);

    // Make status and newly generated pairing offers reflect edited public Relay
    // addresses immediately. The transport swap itself runs on the serialized
    // queue below so rapid consecutive edits cannot leave stale sockets behind.
    const currentLocalSignature = createLocalRelaySignature(relayConfig.local);
    updateRuntimeRelayConfig(
      relayConfig,
      dedupeEffectiveRelayEndpoints([
        ...enabledRelayEndpoints,
        ...(localRelayServer && currentLocalSignature === appliedLocalRelaySignature
          ? [
              {
                endpoint: localRelayServer.connectEndpoint,
                useTls: localRelayServer.useTls,
                publicEndpoint: localRelayServer.publicEndpoint,
                publicUseTls: localRelayServer.useTls,
                pairingBaseUrl: localRelayServer.pairingBaseUrl,
              },
            ]
          : []),
      ]),
    );

    const generation = ++relayReconcileGeneration;
    relayReconcileQueue = relayReconcileQueue
      .then(async () => {
        if (relayReconcileStopped || generation !== relayReconcileGeneration) return undefined;

        const localSignature = createLocalRelaySignature(relayConfig.local);
        if (localSignature !== appliedLocalRelaySignature) {
          const previousLocalRelay = localRelayServer;
          localRelayServer = null;
          await previousLocalRelay?.stop();
          const webApp = resolveMutableLocalRelayWebApp(relayConfig.local);
          localRelayServer = relayConfig.local.enabled
            ? await startLocalRelayServer({
                listen: relayConfig.local.listen,
                publicEndpoint: relayConfig.local.publicEndpoint,
                pairingBaseUrl: relayConfig.local.pairingBaseUrl,
                shareBaseUrl:
                  boundListenTarget?.type === "tcp"
                    ? `http://127.0.0.1:${boundListenTarget.port}`
                    : undefined,
                webApp: {
                  ...webApp,
                  distDir: config.webUi?.distDir ?? null,
                },
                historyFilePath: path.join(config.paseoHome, "relay-connection-history.json"),
                logger,
              })
            : null;
          appliedLocalRelaySignature = localSignature;
        }

        if (relayReconcileStopped || generation !== relayReconcileGeneration) return undefined;

        const effectiveEndpoints = dedupeEffectiveRelayEndpoints([
          ...enabledRelayEndpoints,
          ...(localRelayServer
            ? [
                {
                  endpoint: localRelayServer.connectEndpoint,
                  useTls: localRelayServer.useTls,
                  publicEndpoint: localRelayServer.publicEndpoint,
                  publicUseTls: localRelayServer.useTls,
                  pairingBaseUrl: localRelayServer.pairingBaseUrl,
                },
              ]
            : []),
        ]);
        const desiredKeys = new Set(effectiveEndpoints.map(relayKey));

        for (const [key, controller] of relayTransports) {
          if (desiredKeys.has(key)) continue;
          relayTransports.delete(key);
          await controller.stop().catch(() => undefined);
        }

        for (const relay of effectiveEndpoints) {
          const key = relayKey(relay);
          if (relayTransports.has(key)) continue;
          if (!wsServer) throw new Error("WebSocket server not initialized");
          relayTransports.set(
            key,
            startRelayTransport({
              logger,
              attachSocket: (socket, metadata) => {
                if (!wsServer) throw new Error("WebSocket server not initialized");
                return wsServer.attachExternalSocket(socket, metadata);
              },
              relayEndpoint: relay.endpoint,
              relayUseTls: relay.useTls,
              serverId,
              serverHostname: getHostname(),
              serverDeviceType: resolveRelayServerDeviceType(config.desktopManaged),
              daemonKeyPair: daemonKeyPair.keyPair,
              requireProtectedMode: () =>
                daemonRuntimeConfig.relay?.requireProtectedSecurity !== false,
              namespaceConnectionIds: true,
              onPairingBaseUrl: (pairingBaseUrl) => {
                discoveredRelayPairingBaseUrls.set(key, pairingBaseUrl);
                const runtimeRelay = daemonRuntimeConfig.relay;
                if (!runtimeRelay) return;
                for (const endpoint of runtimeRelay.endpoints) {
                  if (relayKey(endpoint) === key) endpoint.pairingBaseUrl = pairingBaseUrl;
                }
              },
            }),
          );
        }

        updateRuntimeRelayConfig(relayConfig, effectiveEndpoints);
        logger.info(
          {
            relayCount: effectiveEndpoints.length,
            lanRelayEnabled: relayConfig.local.enabled,
          },
          "Relay configuration applied",
        );
        return undefined;
      })
      .catch((error) => {
        logger.error({ err: error }, "Failed to apply relay configuration");
      });
  };
  const emitScriptStatus = createScriptStatusEmitter({
    sessions: () =>
      wsServer?.listTrustedSessions().map((session) => ({
        emit: (message) => session.emitServerMessage(message),
      })) ?? [],
    tunnelManager,
    runtimeStore: scriptRuntimeStore,
    resolveWorkspaceDirectory: async (workspaceId) =>
      (await workspaceRegistry?.get(workspaceId))?.cwd ?? null,
    logger,
    resolveHealth: (workspaceId, scriptName) =>
      scriptHealthMonitor.getHealthForScript(workspaceId, scriptName),
  });
  const scriptHealthMonitor: ScriptHealthMonitor = new ScriptHealthMonitor({
    runtimeStore: scriptRuntimeStore,
    onChange: emitScriptStatus,
  });
  const unsubscribeServiceTunnelStatus = tunnelManager.subscribe((event) => {
    if (event.type !== "exposure.changed") return;
    const parsed = parseServiceTunnelExposureId(event.exposure.id);
    if (parsed) void emitScriptStatus(parsed.workspaceId);
  });
  const handleBranchChange = createBranchChangeRouteHandler({
    serviceProxy,
    onRoutesChanged: (workspaceId) => scriptHealthMonitor.invalidateWorkspace(workspaceId),
    logger,
  });
  app.use(serviceProxy.middleware());

  // Host allowlist / DNS rebinding protection (vite-like semantics).
  // Extra TCP listeners also enforce the allowlist when the main endpoint is a socket.
  app.use((req, res, next) => {
    if (req.socket.localPort === undefined) {
      next();
      return;
    }
    const hostHeader = typeof req.headers.host === "string" ? req.headers.host : undefined;
    if (!isHostnameAllowed(hostHeader, configuredHostnames)) {
      res.status(403).json({ error: "Invalid Host header" });
      return;
    }
    next();
  });

  // CORS - allow same-origin + configured origins
  const fixedAllowedOrigins = [
    // Packaged desktop renderers use the custom paseo:// protocol scheme.
    "paseo://app",
    // For TCP, add localhost variants
    ...(listenTarget.type === "tcp"
      ? [
          `http://${listenTarget.host}:${listenTarget.port}`,
          `http://localhost:${listenTarget.port}`,
          `http://127.0.0.1:${listenTarget.port}`,
        ]
      : []),
  ];
  const allowedOrigins = new Set([...config.corsAllowedOrigins, ...fixedAllowedOrigins]);
  daemonConfigStore.onFieldChange("cors.allowedOrigins", (value) => {
    allowedOrigins.clear();
    for (const origin of [...((value as string[] | undefined) ?? []), ...fixedAllowedOrigins]) {
      allowedOrigins.add(origin);
    }
  });

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isDaemonOriginAllowed(origin, req.headers.host ?? null, allowedOrigins)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  // Share ids are high-entropy capability tokens. These read-only routes remain
  // reachable without the daemon bearer password.
  mountAgentShareRoutes(
    app,
    new AgentShareStore({
      directory: path.join(config.paseoHome, "shares"),
    }),
  );

  // Local, harmless, and token-gated; deliberately skips daemon auth.
  app.post(
    "/api/terminal-activity",
    express.json(),
    createTerminalActivityRouteHandler(terminalManager),
  );

  // OAuth redirects originate in the external browser and therefore cannot
  // attach the daemon bearer token. The random, one-time state is the
  // capability used to authenticate this loopback-only callback.
  app.get(
    LARK_USER_OAUTH_CALLBACK_PATH,
    createLarkUserOAuthCallbackRoute({
      getService: () => larkUserOAuthService,
      logger,
    }),
  );
  app.get(
    LARK_USER_OAUTH_CALLBACK_RESULT_PATH,
    createLarkUserOAuthCallbackResultRoute({
      getService: () => larkUserOAuthService,
    }),
  );

  // B17 loopback 模型 API：自身 client token + Origin loopback 鉴权，不经过 daemon bearer
  // auth，因此挂载在 bearer 中间件之前。配置由页面持久化在宿主私有存储中，按请求动态生效；
  // 未开启时 route 仍挂载但拒绝新调用，状态/取消接口继续可查询历史调用。
  const modelApiService = createModelInvocationService({
    maxConcurrency: MODEL_API_MAX_CONCURRENCY_LIMIT,
    defaultDeadlineMs: MODEL_API_DEFAULT_DEADLINE_MS,
    maxDeadlineMs: MODEL_API_MAX_DEADLINE_MS_LIMIT,
  });
  const modelApiRuntimeSettings = (provider: string) =>
    (
      config.agentProviderSettings as
        | Record<string, ProviderRuntimeSettings | undefined>
        | undefined
    )?.[provider];
  const modelApiManager = new ModelApiManager({
    paseoHome: config.paseoHome,
    service: modelApiService,
    resolveRuntimeSettings: modelApiRuntimeSettings,
    createInfer: (provider, settings) =>
      createConfiguredNativeInfer(provider, settings, {
        executionProfile: loadExecutionProfileConfig(config.paseoHome),
        logger,
      }),
  });
  const modelApiNativeInfer: NativeInfer = (request, model, signal) =>
    modelApiManager.infer(request, model, signal);
  const agentApiRoute = createModelApiRoute({
    config: () => modelApiManager.getConfig(),
    service: modelApiService,
    nativeInfer: modelApiNativeInfer,
    logger,
  });
  app.post(AGENT_API_CHAT_COMPLETIONS_PATH, agentApiRoute);
  // Keep the legacy model route as an alias for existing Chat Completions clients.
  app.post(MODEL_API_CHAT_COMPLETIONS_PATH, agentApiRoute);
  const agentApiStatusRoute = createModelApiStatusRoute({ service: modelApiService });
  app.get("/api/agent/:id", agentApiStatusRoute);
  app.post("/api/agent/:id/cancel", agentApiStatusRoute);
  app.get("/api/model/:id", agentApiStatusRoute);
  app.post("/api/model/:id/cancel", agentApiStatusRoute);

  // Serve the bundled browser web UI when enabled. Mounted after service-proxy
  // classification and host/CORS handling, but before daemon bearer auth, so
  // static app files load without the daemon password while API/WebSocket calls
  // remain protected.
  mountWebUi(app, config, logger);

  let localCredential: string | null = null;
  const workbenchIngress = createWorkbenchIngress((pluginId, method, input) =>
    pluginService.invokePluginRpc(pluginId, method, input),
  );
  const handleWorkbenchIngress = async (
    request: express.Request,
    response: express.Response,
    next: express.NextFunction,
  ) => {
    try {
      if (!(await workbenchIngress(request, response))) next();
    } catch (error) {
      next(error);
    }
  };
  app.use((request, response, next) => {
    void handleWorkbenchIngress(request, response, next);
  });
  const passwordStore =
    config.auth?.passwordStore ??
    new DaemonPasswordStore({
      initialHash: config.auth?.password,
      managedByEnv: config.auth?.managedByEnv === true,
      persistHash: (hash) => daemonConfigStore.persistAuthPasswordHash(hash),
    });
  daemonConfigStore.attachPasswordOwner(passwordStore);
  const auth: DaemonAuthConfig = {
    ...config.auth,
    passwordStore,
    getPasswordHash: () => passwordStore.getPasswordHash(),
    verifyPassword: (token) => passwordStore.verify(token),
    localCredential: () => localCredential,
  };
  let personaReviewHandler: ReturnType<typeof createNodeReviewHandler> | undefined;
  let personaShareHandler: ReturnType<typeof nodeAssistantShareHandler> | undefined;
  let personaSharePageHandler: ReturnType<typeof nodeAssistantSharePageHandler> | undefined;
  let personaBrowserRouter: ReturnType<typeof createConnectorHttpRouter> | undefined;
  app.use("/persona-shares", (req, res, next) => {
    if (!personaShareHandler) {
      res.status(503).json({ error: "Share origin is not configured" });
      return;
    }
    const page = personaSharePageHandler;
    const handler = personaShareHandler;
    void (async () => {
      try {
        if (page && (await page(req, res))) return;
        if (!(await handler(req, res))) next();
      } catch (error) {
        next(error);
      }
    })();
  });
  app.use("/persona-review", (req, res, next) => {
    if (!personaReviewHandler) {
      res.status(503).json({ error: "Review origin is not configured" });
      return;
    }
    // Express mount removes the prefix; the review adapter checks its complete route.
    req.url = req.originalUrl;
    const handler = personaReviewHandler;
    void (async () => {
      try {
        if (!(await handler(req, res))) next();
      } catch (error) {
        next(error);
      }
    })();
  });
  // The paired-browser router owns authentication, CORS and its larger bounded JSON body.
  app.use((req, res, next) => {
    if (
      personaBrowserRouter &&
      (req.path === "/api/connector-runtime/browser" ||
        req.path.startsWith("/api/connector-runtime/browser/"))
    )
      personaBrowserRouter(req, res, next);
    else next();
  });
  app.use(
    createRequireBearerMiddleware(auth, (context) => {
      logger.warn(context, "Rejected HTTP request with invalid daemon password");
    }),
  );

  app.use(express.json());

  const taskLockService = new TaskLockService();
  mountTaskLockRoutes(app, taskLockService);
  const isLocalTaskLockServerTarget = (server: string): boolean => {
    if (isLocalTaskLockServer(server)) {
      return true;
    }
    try {
      const url = new URL(server);
      const defaultPort = url.protocol === "https:" ? 443 : 80;
      const port = url.port ? Number(url.port) : defaultPort;
      return isLoopbackTaskLockHost(url.hostname) && taskLockOwnPorts.has(port);
    } catch {
      return false;
    }
  };
  const taskLockCoordinator = new TaskLockCoordinator({
    localService: taskLockService,
    isLocalServer: isLocalTaskLockServerTarget,
    logger,
  });

  // B15 外部实时接管 —— daemon 侧 loopback route。attach/send/detach 是受控写操作（manager
  // 为 daemon 内存态、send 写 tty 需 daemon 的 adapter），故挂在 daemon bearer 中间件之后受其
  // 保护。list/discover 一并挂在此处（同为 loopback + bearer 双重保护，不新增独立 token）。
  const externalSessionManager = createExternalSessionManager({});
  const externalSessionAdapter = createExternalSessionAdapter({});
  const externalSessionRoute = createExternalSessionRoute({
    manager: externalSessionManager,
    adapter: externalSessionAdapter,
    logger,
  });
  app.post("/api/terminal/attach", externalSessionRoute.attach);
  app.post("/api/terminal/send", externalSessionRoute.send);
  app.post("/api/terminal/detach", externalSessionRoute.detach);
  app.get("/api/terminal/list", externalSessionRoute.list);
  app.get("/api/terminal/discover", externalSessionRoute.discover);

  // Serve static files from public directory
  app.use("/public", express.static(staticDir));

  // Health check endpoint
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  app.get("/api/status", (_req, res) => {
    const machineKind = getCachedHostMachineKind();
    const passwordStatus = passwordStore.getStatus();
    res.json({
      status: "server_info",
      serverId,
      hostname: getHostname(),
      version: daemonVersion,
      ...(machineKind ? { machineKind } : {}),
      listen: formatListenTarget(boundListenTarget ?? listenTarget),
      passwordConfigured: passwordStatus.configured,
      passwordManagedByEnv: passwordStatus.managedByEnv,
    });
  });

  const handleFileDownload = async (req: express.Request, res: express.Response): Promise<void> => {
    const token =
      typeof req.query.token === "string" && req.query.token.trim().length > 0
        ? req.query.token.trim()
        : null;

    if (!token) {
      res.status(400).json({ error: "Missing download token" });
      return;
    }

    const entry = downloadTokenStore.consumeToken(token);
    if (!entry) {
      res.status(403).json({ error: "Invalid or expired token" });
      return;
    }

    let fileHandle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      fileHandle = await open(entry.absolutePath, DOWNLOAD_OPEN_FLAGS);
      const fileStats = await fileHandle.stat();
      if (!fileStats.isFile()) {
        res.status(404).json({ error: "File not found" });
        return;
      }

      const safeFileName = entry.fileName.replace(/["\r\n]/g, "_");
      res.setHeader("Content-Type", entry.mimeType);
      res.setHeader("Content-Disposition", `attachment; filename="${safeFileName}"`);
      res.setHeader("Content-Length", fileStats.size.toString());

      const stream = fileHandle.createReadStream();
      fileHandle = null;
      stream.on("error", (err) => {
        logger.error({ err }, "Failed to stream download");
        if (!res.headersSent) {
          res.status(500).json({ error: "Failed to read file" });
        } else {
          res.end();
        }
      });
      stream.pipe(res);
    } catch (err) {
      logger.error({ err }, "Failed to download file");
      if (!res.headersSent) {
        res.status(404).json({ error: "File not found" });
      }
    } finally {
      await fileHandle?.close().catch(() => undefined);
    }
  };

  app.get("/api/files/download", (req, res) => {
    void handleFileDownload(req, res);
  });
  mountFilePreview(app, downloadTokenStore);

  const httpServer = createHTTPServer(app);
  httpServer.prependListener("upgrade", serviceProxy.upgradeHandler({ passthroughUnknown: true }));
  const listeners = createDaemonListeners({
    http: httpServer,
    listen: config.listen,
    overridden: startupOptions.listenOverridden,
    getMain: () => boundListenTarget,
    getTailscaleNetwork: dependencies.getTailscaleNetwork,
  });
  daemonConfigStore.attachListeners(listeners);

  const agentStorage = new AgentStorage(config.agentStoragePath, logger);
  const projectRegistry = new FileBackedProjectRegistry(
    path.join(config.paseoHome, "projects", "projects.json"),
    logger,
  );
  const projectArchiveSettings = new ProjectAutoArchiveSettings({
    paseoHome: config.paseoHome,
    projects: projectRegistry,
  });
  workspaceRegistry = new FileBackedWorkspaceRegistry(
    path.join(config.paseoHome, "projects", "workspaces.json"),
    logger,
    { runWorkspaceActivity },
  );
  const projectQuietCompletion = new ProjectQuietCompletionResolver({
    paseoHome: config.paseoHome,
    projects: projectRegistry,
    workspaces: workspaceRegistry,
    logger,
  });
  const workspaceLabelService = createWorkspaceLabelService({
    paseoHome: config.paseoHome,
    workspaceRegistry,
  });
  const github = createGitHubService();
  const forgeResolver = createForgeResolver({
    createService: (forge) => (forge === "github" ? github : createForgeService(forge)),
  });
  const workspaceGitService = new WorkspaceGitServiceImpl({
    logger,
    paseoHome: config.paseoHome,
    worktreesRoot: config.worktreesRoot,
    deps: {
      forgeResolver,
    },
  });
  const workspaceProvisioning = createWorkspaceProvisioningService({
    serverId,
    paseoHome: config.paseoHome,
    projectRegistry,
    workspaceRegistry,
    workspaceGitService,
    isDirectory: async (cwd) => (await stat(cwd).catch(() => null))?.isDirectory() ?? false,
    unarchiveWorkspaceAgents: (request) =>
      unarchiveWorkspaceAgents({
        ...request,
        agentStorage,
        unarchiveAgent: (id) => unarchiveAgentState(agentStorage, agentManager, id),
      }),
    logger,
  });
  const providerSnapshotLogger = logger.child({
    module: "provider-snapshot-manager",
  });
  const agentProviderRuntime = await createAgentProviderRuntime({
    paseoHome: config.paseoHome,
    logger: providerSnapshotLogger,
    snapshotManager: {
      refreshTimeoutMs: config.providerCatalogRefreshTimeoutMs,
      runtimeSettings: config.agentProviderSettings,
      providerOverrides: config.providerOverrides,
      workspaceGitService,
      managedProcesses,
      isDev: config.isDev === true,
      extraClients: config.agentClients,
      backgroundRefresh: {
        intervalMs: PROVIDER_BACKGROUND_REFRESH_INTERVAL_MS,
      },
    },
  });
  const providerSnapshotManager = agentProviderRuntime.snapshotManager;
  modelAggregatorService.setModelCatalogChangedHandler(() => {
    const modelSources = providerSnapshotManager.getModelSourceService();
    if (!modelSources) return;
    void modelSources.sync().catch((error) => {
      logger.warn({ err: error }, "Failed to resync model sources after aggregator change");
    });
  });
  daemonConfigStore.onFieldChange("catalogRefreshTimeoutMs", (value) => {
    providerSnapshotManager.setRefreshTimeoutMs(typeof value === "number" ? value : undefined);
  });
  daemonConfigStore.onFieldChange("git.maxProcessesPerSecond", () => {
    const git = daemonConfigStore.get().git;
    if (git) configureGitProcessPolicy(git);
  });
  daemonConfigStore.onFieldChange("git.maxProcessConcurrency", () => {
    const git = daemonConfigStore.get().git;
    if (git) configureGitProcessPolicy(git);
  });
  const initialAgentManagerState = providerSnapshotManager.getAgentManagerProviderState();
  const mcpStore = new McpStore({ paseoHome: config.paseoHome, logger });
  const skillMaterializer = new SkillMaterializer({
    paseoHome: config.paseoHome,
    logger,
    syncToAgents: () => daemonConfigStore.get().skills?.syncToAgents !== false,
  });
  const skillStore = new SkillStore({
    paseoHome: config.paseoHome,
    logger,
    onChanged: (skills) => skillMaterializer.sync(skills),
  });
  daemonConfigStore.onFieldChange("skills.syncToAgents", () => {
    void (async () => {
      try {
        await skillMaterializer.sync(await skillStore.list());
      } catch (error) {
        logger.warn({ err: error }, "Failed to resync skill links after sync setting changed");
      }
    })();
  });
  try {
    await importProviderResourcesOnStartup({
      paseoHome: config.paseoHome,
      mcpStore,
      skillStore,
      logger,
    });
  } catch (error) {
    logger.warn({ err: error }, "Failed to import provider MCP servers and skills during startup");
  }
  const pluginService: UnifiedPluginService = new UnifiedPluginService({
    paseoHome: config.paseoHome,
    logger,
    daemonConfigStore,
    daemonVersion,
    mcpStore,
    skillStore,
    runtimeOptions: {
      tunnelManager,
      builtinPlugins: dependencies.builtinPlugins ?? new BuiltinPluginLoader(),
      settingsDirectory: path.join(config.paseoHome, "plugin-settings"),
      managedSources: new ManagedPluginSources(config.paseoHome, {
        registries: config.pluginRegistries,
        defaultUrl: config.pluginRegistryUrl,
      }),
      usageAgents: {
        hasAgent: (id) => agentManager.getAgent(id) !== null,
        usageSession: (id) => agentManager.usageSession(id),
        providerEnvironments: () => providerSnapshotManager.listProviderEnvironments(),
        resolveLaunch: (provider) => providerSnapshotManager.resolveUsageLaunch(provider),
        isProviderActive: (provider, options) =>
          providerSnapshotManager.isProviderActiveForUsage(provider, options),
      },
    },
  });
  const pluginRuntime: ReturnType<UnifiedPluginService["getRuntime"]> = pluginService.getRuntime();
  const unsubscribeWorkspaceArchiveLifecycle = subscribeWorkspaceArchiveLifecycle(
    workspaceRegistry,
    pluginRuntime,
  );
  try {
    await pluginService.initialize();
  } catch (error) {
    logger.warn({ err: error }, "Failed to initialize plugins during daemon startup");
  }
  try {
    await skillMaterializer.sync(await skillStore.list());
  } catch (error) {
    logger.warn({ err: error }, "Failed to sync skill symlinks during daemon startup");
  }
  const cloudDocumentCacheService = new CloudDocumentCacheService({
    paseoHome: config.paseoHome,
    logger,
  });
  const hasActiveVoiceTools = (agentId: string): boolean =>
    wsServer?.resolveVoiceCallerContext(agentId)?.enableVoiceTools === true;
  const larkChannelStore = new LarkChannelStore({
    paseoHome: config.paseoHome,
    logger,
  });
  await larkChannelStore.initialize();
  const invocationUsage = createAgentInvocationAccounting(
    config.paseoHome,
    logger,
    async (agent, context) => {
      const workspace = agent.workspaceId ? await workspaceRegistry?.get(agent.workspaceId) : null;
      const project = workspace ? await projectRegistry.get(workspace.projectId) : null;
      const bot = context?.botId ? larkChannelStore.getBot(context.botId) : null;
      return {
        ...(workspace ? { projectId: workspace.projectId } : {}),
        ...(project
          ? { projectName: (project.customName || project.displayName).slice(0, 512) }
          : {}),
        ...(bot?.name ? { botName: bot.name.slice(0, 512) } : {}),
      };
    },
  );
  const modelCoordinationClient = new ModelCoordinationClient({
    home: userHome,
    logger,
  });
  const resolveModelLockMaxWaitMs = async () =>
    (await modelCoordinationClient.settings()).lockWaitMs;
  await projectQuietCompletion.initialize();
  const agentManager: AgentManager = new AgentManager({
    runWorkspaceActivity,
    runWorkspaceLaunch: (id, run) =>
      runProjectWorkspaceLaunch(projectRegistry, workspaceRegistry!, id, run),
    pluginLifecycle: pluginRuntime,
    pluginSessions: withLarkAgentBotSessions(
      pluginRuntime,
      (botId) => larkChannelStore.getBot(botId),
      (err) => logger.warn({ err }, "Failed to clean up Lark task CLI credentials"),
    ),
    paseoHome: config.paseoHome,
    invocationAccounting: invocationUsage.accounting,
    clients: initialAgentManagerState.clients,
    providerDefinitions: initialAgentManagerState.providerDefinitions,
    registry: agentStorage,
    timeline,
    appendSystemPrompt: config.appendSystemPrompt,
    daemonKnowledgePromptComposer: () =>
      buildHostKnowledgePromptWithCloudCache({
        paseoHome: config.paseoHome,
        knowledge: daemonConfigStore.get().knowledge,
        service: cloudDocumentCacheService,
        logger,
      }),
    isAttentionSuppressed: (input) => projectQuietCompletion.isSuppressed(input),
    onWorkspaceStateMayHaveChanged: ({ cwd }) => {
      workspaceGitService.onWorkspaceStateMayHaveChanged(cwd);
    },
    mcpAuthToken: agentMcpAuthToken,
    hasActiveVoiceTools,
    resolvePaseoToolPolicy: (provider) =>
      resolvePaseoToolPolicy(provider, daemonConfigStore.get().providers),
    resolveArkOverloadAutoContinueMs: ({ connectionId }) => {
      if (!connectionId) return undefined;
      const seconds =
        daemonConfigStore.get().arkConnections?.[connectionId]?.overloadAutoContinueSeconds;
      return seconds === undefined ? undefined : seconds * 1000;
    },
    acquireModelConcurrencyLease: async ({
      agentId,
      provider,
      model,
      signal,
      waitTimeoutMs,
      singleAttempt,
      priority,
      onWaitStart,
      onWaitEnd,
    }) => {
      let concurrency: { key: string; limit: number } | null = null;
      const arkLimit = resolveArkModelLimit(daemonConfigStore.get().arkConnections, {
        provider,
        model,
      });
      if (arkLimit?.maxConcurrency) {
        concurrency = { key: arkLimit.key, limit: arkLimit.maxConcurrency };
      } else if (model) {
        const grants = await modelCoordinationClient.listModelConcurrency();
        const candidates = new Set([model, model.replace(/^[^/]+\//u, ""), `${provider}/${model}`]);
        const grant = grants.find((entry) => entry.models.some((alias) => candidates.has(alias)));
        if (grant) concurrency = { key: grant.key, limit: grant.limit };
      }
      if (!concurrency) return null;
      const { key, limit } = concurrency;
      const startedAt = Date.now();
      let waiting = false;
      const reportWait = () => {
        if (waiting) return;
        waiting = true;
        logger.info(
          {
            agentId,
            provider,
            model,
            key,
            limit,
            priority: priority ?? 0,
            ...(waitTimeoutMs !== undefined ? { waitTimeoutMs } : {}),
            ...(singleAttempt ? { singleAttempt: true } : {}),
          },
          "Waiting for model concurrency lock",
        );
        onWaitStart?.({ key, limit });
      };
      const waitTimer = setTimeout(reportWait, MODEL_LOCK_WAIT_NOTICE_MS);
      waitTimer.unref?.();
      try {
        const lease = singleAttempt
          ? await modelCoordinationClient.acquireLock({
              key,
              limit,
              signal,
              ...(waitTimeoutMs !== undefined ? { waitTimeoutMs } : {}),
              ...(priority !== undefined ? { priority } : {}),
            })
          : await modelCoordinationClient.acquireLockWithRetry({
              key,
              limit,
              signal,
              attemptTimeoutMs: waitTimeoutMs ?? MODEL_LOCK_ATTEMPT_TIMEOUT_MS,
              ...(priority !== undefined ? { priority } : {}),
            });
        if (waiting) {
          logger.info(
            { agentId, provider, model, key, limit, waitedMs: Date.now() - startedAt },
            "Acquired model concurrency lock after waiting",
          );
        }
        return lease;
      } catch (error) {
        if (waiting) {
          logger.warn(
            {
              err: error,
              agentId,
              provider,
              model,
              key,
              limit,
              waitedMs: Date.now() - startedAt,
            },
            "Model concurrency lock wait failed",
          );
        }
        throw error;
      } finally {
        clearTimeout(waitTimer);
        if (waiting) onWaitEnd?.();
      }
    },
    resolveWorkspaceProjectResourceApproval: async (workspaceId, cwd) => {
      const workspace = await workspaceRegistry.get(workspaceId);
      return (
        workspace !== null &&
        workspace.archivedAt === null &&
        workspace.untrustedSource === undefined &&
        createRealpathAwarePathMatcher(workspace.cwd)(cwd)
      );
    },
    mcpStore,
    skillStore,
    skillMaterializer,
    logger,
  });

  invocationUsage.attach(agentManager);
  const syncPluginProviders = () =>
    agentManager.updateProviderRegistry(
      providerSnapshotManager.replacePluginProviders(pluginRuntime.getProviderRegistrations()),
    );
  const unsubscribePluginProviders =
    pluginRuntime.subscribeProviderRegistrations(syncPluginProviders);
  const unsubscribeObservedUsage = agentManager.onUsageObserved((agentId, observation) =>
    pluginRuntime.observeUsage(agentId, observation),
  );
  const detachAgentStoragePersistence = attachAgentStoragePersistence(
    logger,
    agentManager,
    agentStorage,
  );
  await agentManager.setDelegatedEgressRestricted(daemonConfigStore.get().externalProxy.enabled);
  daemonConfigStore.setExternalProxyTransitionHandler((enabled) =>
    agentManager.setDelegatedEgressRestricted(enabled),
  );
  await agentStorage.initialize();
  const workbenchOwnsRestartRecovery = () =>
    daemonConfigStore.get().pluginsEnabled === true &&
    (dependencies.builtinPlugins?.ids.has("agent-dock-workbench") ?? true) &&
    daemonConfigStore.get().plugins?.["agent-dock-workbench"]?.enabled !== false;
  const nativeWorkbenchRecovery = new NativeWorkbenchRecovery(
    path.join(config.paseoHome, "native-workbench-recovery.json"),
    agentStorage,
    agentManager,
    async (record) =>
      !record.workspaceId || !(await workspaceRegistry?.get(record.workspaceId))?.archivedAt,
  );
  await nativeWorkbenchRecovery.capture(workbenchOwnsRestartRecovery());
  const restartRecovery = createRestartRecovery({
    storage: agentStorage,
    settings: () => ({
      enabled: daemonConfigStore.get().resumeOnStartup === true && !workbenchOwnsRestartRecovery(),
      prompt: daemonConfigStore.get().resumePrompt ?? "Resume working.",
    }),
    eligible: async (record) =>
      !record.workspaceId || !(await workspaceRegistry?.get(record.workspaceId))?.archivedAt,
    dispatch: (agentId, prompt) => {
      if (!wsServer) throw new Error("Daemon is not accepting agent messages");
      return sendPromptToAgent({
        agentMessages: wsServer.agentMessages,
        agentId,
        prompt,
        agentManager,
        agentStorage,
        logger,
        unarchive: false,
        resumesTurn: true,
      });
    },
    report: (agentId, err) => logger.error({ agentId, err }, "Agent restart recovery failed"),
  });
  await restartRecovery.prepareStartup();
  logger.info({ elapsed: elapsed() }, "Agent storage initialized");
  await bootstrapProjectWorkspaceRegistries({
    serverId,
    paseoHome: config.paseoHome,
    agentStorage,
    projectRegistry,
    workspaceRegistry,
    workspaceGitService,
    logger,
  });
  await nativeWorkbenchRecovery.reconcileStartupOwnership();
  await workspaceLabelService.initialize();
  logger.info({ elapsed: elapsed() }, "Workspace registries bootstrapped");
  const teardownArchivedWorkspaceRuntime = (workspaceId: string): void => {
    void closeWorkspaceServiceTunnels(tunnelManager, workspaceId);
    scriptRuntimeStore.removeForWorkspace(workspaceId);
    releaseWorkspaceServicePortPlan(workspaceId);
  };
  const projectIndexService = new ProjectIndexService({
    projectRegistry,
    daemonConfigStore,
    paseoHome: config.paseoHome,
    logger,
  });
  await projectIndexService.start();
  const workspaceReconciliation = new WorkspaceReconciliationService({
    serverId,
    projectRegistry,
    workspaceRegistry,
    logger,
    workspaceGitService,
    onProjectUpdate: (update) => wsServer?.publishProjectUpdate(update),
    onWorkspaceArchived: async (workspaceId) => {
      teardownArchivedWorkspaceRuntime(workspaceId);
      const workspace = await workspaceRegistry.get(workspaceId);
      if (!workspace) return;
      await removeManagedWorkspaceStorage(config.paseoHome, workspace.projectId, workspaceId).catch(
        (error) => {
          logger.warn(
            { err: error, workspaceId },
            "Failed to clean up reconciled Workspace storage",
          );
        },
      );
    },
    onWorkspacesChanged: async (workspaceIds) => {
      await fanOutReconciledWorkspaceUpdates({
        sessions: wsServer?.listTrustedSessions() ?? [],
        workspaceIds,
        logger,
      });
    },
  });
  await workspaceReconciliation.start();
  void workspaceReconciliation.reconcileNow().catch((error) => {
    logger.warn({ err: error }, "Initial workspace reconciliation failed");
  });
  const checkoutDiffManager = new CheckoutDiffManager({
    logger,
    paseoHome: config.paseoHome,
    workspaceGitService,
    workspaceRuntimeStore,
  });
  const archiveWorkspaceRecordExternal = async (
    workspaceId: string,
    context?: WorkspaceArchiveContext,
    archivedAt?: string,
  ) => {
    const existingWorkspace = await archivePersistedWorkspaceRecord({
      workspaceId,
      workspaceRegistry,
      archivedAt,
      context,
    });
    if (!existingWorkspace) return;
    await removeManagedWorkspaceStorage(
      config.paseoHome,
      existingWorkspace.projectId,
      workspaceId,
    ).catch((error) => {
      logger.warn({ err: error, workspaceId }, "Failed to clean up archived Workspace storage");
    });
    if (existingWorkspace.archivedAt) return;
    teardownArchivedWorkspaceRuntime(workspaceId);
  };
  // external path→workspace adapter, not ownership: archive-by-path requests that
  // arrive with a worktree path and no workspaceId (old clients / CLI).
  const findWorkspaceIdForCwdExternal = async (cwd: string): Promise<string | null> => {
    return resolveWorkspaceIdForPath(cwd, await workspaceRegistry.listActive());
  };
  const ensureWorkspaceForCreateExternal = async (
    cwd: string,
    firstAgentContext?: FirstAgentContext,
    context?: {
      projectId?: string;
      background?: boolean;
      callerWorkspaceId?: string;
    },
  ): Promise<string> => {
    const workspace = await workspaceProvisioning.createWorkspaceForDirectory(
      cwd,
      resolveFirstAgentPromptTitle(firstAgentContext),
      context?.projectId,
      context,
    );
    if (firstAgentContext) {
      workspaceAutoName.scheduleForDirectory({
        workspaceId: workspace.workspaceId,
        cwd: workspace.cwd,
        firstAgentContext,
      });
    }
    return workspace.workspaceId;
  };
  const listActiveWorkspacesExternal = async (): Promise<ActiveWorkspaceRef[]> => {
    const workspaces = await workspaceRegistry.listActive();
    return workspaces
      .filter((workspace) => !workspace.archivedAt)
      .map((workspace) => ({
        workspaceId: workspace.workspaceId,
        cwd: workspace.cwd,
        kind: workspace.kind,
        worktreeRoot: workspace.worktreeRoot,
        isPaseoOwnedWorktree: workspace.isPaseoOwnedWorktree,
        mainRepoRoot: workspace.mainRepoRoot,
      }));
  };
  const markWorkspaceArchivingExternal = (workspaceIds: Iterable<string>, archivingAt: string) => {
    workspaceArchiveOperations.markArchiving(workspaceIds, archivingAt);
  };
  const clearWorkspaceArchivingExternal = (workspaceIds: Iterable<string>) => {
    workspaceArchiveOperations.clearArchiving(workspaceIds);
  };
  const emitWorkspaceUpdatesExternal = async (workspaceIds: Iterable<string>) => {
    const workspaceIdList = Array.from(workspaceIds);
    await Promise.all(
      (wsServer?.listTrustedSessions() ?? []).map((session) =>
        session.emitWorkspaceUpdatesForExternalWorkspaceIds(workspaceIdList),
      ),
    );
  };
  const ensureWorkspaceForCreateAndBroadcastExternal = async (
    cwd: string,
    firstAgentContext?: FirstAgentContext,
    context?: {
      projectId?: string;
      background?: boolean;
      callerWorkspaceId?: string;
    },
  ): Promise<string> => {
    const workspaceId = await ensureWorkspaceForCreateExternal(cwd, firstAgentContext, context);
    await emitWorkspaceUpdatesExternal([workspaceId]);
    return workspaceId;
  };
  const emitWorkspaceUpdateForCwdExternal = async (cwd: string) => {
    const workspaceIds = workspaceIdsOnCheckout(await workspaceRegistry.listActive(), cwd);
    await emitWorkspaceUpdatesExternal(workspaceIds);
  };
  const emitExternalSessionMessage = (message: SessionOutboundMessage) => {
    wsServer?.broadcast(wrapSessionMessage(message));
  };
  const workspaceAutoName = new WorkspaceAutoName({
    agentManager,
    workspaceRegistry,
    workspaceGitService,
    providerSnapshotManager,
    readDaemonConfig: () => ({
      metadataGeneration: daemonConfigStore.get().metadataGeneration,
    }),
    gitMutation: createGitMutationService({
      workspaceGitService,
      logger,
    }),
    emitWorkspaceUpdateForCwd: emitWorkspaceUpdateForCwdExternal,
    emitWorkspaceUpdateForWorkspaceId: async (workspaceId) => {
      await emitWorkspaceUpdatesExternal([workspaceId]);
    },
    logger,
  });

  setupAutoArchiveOnMerge({
    lifecycle: pluginRuntime,
    worktreeManagers: pluginRuntime,
    workspaceArchiveOperations,
    getWorkspace: (workspaceId) => workspaceRegistry.get(workspaceId),
    assertWorkspaceAutomationAllowed: (workspaceId) =>
      assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId),
    isCheckoutUntrusted: (cwd) => isCheckoutUntrusted(workspaceRegistry, cwd),
    paseoHome: config.paseoHome,
    paseoWorktreesBaseRoot: config.worktreesRoot,
    daemonConfigStore,
    workspaceGitService,
    github,
    agentManager,
    agentStorage,
    terminalManager,
    logger,
    findWorkspaceIdForCwd: findWorkspaceIdForCwdExternal,
    listActiveWorkspaces: listActiveWorkspacesExternal,
    getAutoArchivedChangeRequestUrl: async (workspaceId) =>
      (await workspaceRegistry.get(workspaceId))?.autoArchivedChangeRequestUrl ?? null,
    archiveWorkspaceRecord: archiveWorkspaceRecordExternal,
    markWorkspaceArchiving: markWorkspaceArchivingExternal,
    clearWorkspaceArchiving: clearWorkspaceArchivingExternal,
    emitWorkspaceUpdatesForWorkspaceIds: emitWorkspaceUpdatesExternal,
  });

  const createPaseoWorktreeForTools = async (
    input: Parameters<typeof createPaseoWorktreeWorkflow>[1],
    serviceOptions?: Parameters<typeof createPaseoWorktreeWorkflow>[2],
  ) => {
    return createPaseoWorktreeWorkflow(
      {
        paseoHome: config.paseoHome,
        worktreesRoot: config.worktreesRoot,
        createPaseoWorktree: async (workflowInput, workflowOptions) => {
          return createRegisteredPaseoWorktree(workflowInput, {
            github,
            ...(workflowOptions?.resolveDefaultBranch
              ? {
                  resolveDefaultBranch: workflowOptions.resolveDefaultBranch,
                }
              : {}),
            workspaceGitService,
            workspaceProvisioning,
          });
        },
        warmWorkspaceGitData: async (workspace) => {
          await Promise.all(
            wsServer
              ?.listTrustedSessions()
              .map((session) => session.warmWorkspaceGitDataForWorkspace(workspace)) ?? [],
          );
        },
        autoNameWorkspaceBranchForFirstAgent: (autoNameInput) =>
          workspaceAutoName.scheduleForWorktree(autoNameInput),
        emitWorkspaceUpdateForWorkspaceId: async (workspaceId) => {
          await emitWorkspaceUpdatesExternal([workspaceId]);
        },
        cacheWorkspaceSetupSnapshot: () => {},
        startWorkspaceSetup: (workspaceId, operation) =>
          workspaceSetupRuntime.start(workspaceId, operation),
        emit: emitExternalSessionMessage,
        sessionLogger: logger,
        terminalManager,
        lifecycle: pluginRuntime,
        assertWorkspaceAutomationAllowed: (workspaceIdToCheck) =>
          assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceIdToCheck),
        scriptRuntimeStore,
        getDaemonTcpPort: () => (boundListenTarget?.type === "tcp" ? boundListenTarget.port : null),
        getDaemonTcpHost: () => (boundListenTarget?.type === "tcp" ? boundListenTarget.host : null),
        onScriptsChanged: null,
      },
      input,
      serviceOptions,
    );
  };

  const projectCallAuditStore = new ProjectCallAuditStore({
    directory: path.join(config.paseoHome, "audit"),
  });
  const projectCallAuthorizer = new ProjectCallAuthorizer({
    paseoHome: config.paseoHome,
    workspaceRegistry,
    projectRegistry,
    isExternalProxyEnabled: () => daemonConfigStore.get().externalProxy.enabled,
    getGlobalExternalProxyPolicy: () => daemonConfigStore.get().externalProxy,
    auditStore: projectCallAuditStore,
  });
  const managedModelGateway = new ManagedModelGateway({
    enabled: () => daemonConfigStore.get().externalProxy.enabled,
  });
  const arkGateway = new ArkProjectGateway({
    enabled: () => daemonConfigStore.get().externalProxy.enabled,
    authorize: projectCallAuthorizer.authorize.bind(projectCallAuthorizer),
  });
  const prepareManagedClaudeModel = async (
    provider: string,
    workspaceId: string | undefined,
    networkEnv: Record<string, string>,
  ) => {
    if (
      provider !== "claude" ||
      !workspaceId ||
      !managedClaudeApiKey ||
      networkEnv[PROJECT_NETWORK_ENV.enabled] !== "1"
    ) {
      return undefined;
    }
    const port = Number(networkEnv[PROJECT_NETWORK_ENV.proxyPort]);
    const stateDir = path.join(
      config.paseoHome,
      "managed-provider-state",
      "claude",
      createHash("sha256").update(workspaceId).digest("hex"),
    );
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    return {
      stateDir,
      acquire: (options?: { allowPaseoBrowser?: true }) =>
        managedModelGateway.issueClaude({
          workspaceId,
          port,
          apiKey: managedClaudeApiKey,
          allowPaseoBrowser: options?.allowPaseoBrowser,
        }),
    };
  };
  agentManager.setProjectToolAuditLaunchContextFactory(
    async ({
      agentId,
      provider,
      providerId,
      modelId,
      workspaceId,
      cwd,
      managedDelegatedEgress,
    }) => {
      const workspace = workspaceId ? await workspaceRegistry.get(workspaceId) : null;
      const project =
        workspace && !workspace.archivedAt ? await projectRegistry.get(workspace.projectId) : null;
      const auditContext = createProjectToolAuditLaunchContext({
        paseoHome: config.paseoHome,
        projectId: project && !project.archivedAt ? project.projectId : null,
        projectName:
          project && !project.archivedAt
            ? project.customName?.trim() || project.displayName.trim() || project.projectId
            : null,
        provider,
        rootPath: project && !project.archivedAt ? project.rootPath : null,
        ...(workspaceId ? { workspaceId } : {}),
        agentId,
        cwd,
        hookCliPath: resolvePaseoCliExecutablePath() ?? "paseo",
      });
      const configuredAgentHooks = managedDelegatedEgress
        ? undefined
        : createConfiguredAgentHooksLaunchContext({
            config: daemonConfigStore.get().agentHooks,
            paseoHome: config.paseoHome,
            provider: providerId,
            agentId,
            cwd,
          });
      const networkEnv = await prepareProjectAgentNetworkEnvironment({
        enforcer: projectNetworkEnforcer,
        workspaceId,
      });
      const managedModel = managedDelegatedEgress
        ? await prepareManagedClaudeModel(provider, workspaceId, networkEnv)
        : undefined;
      const arkPreparation = {
        home: config.paseoHome,
        config: daemonConfigStore.get(),
        providerId: provider,
        modelId,
        workspaceId,
        agentId,
        networkEnv,
      };
      let arkTransportEnv = await arkGateway.prepareProvider(arkPreparation);
      const env = {
        ...auditContext.env,
        ...configuredAgentHooks?.env,
        ...networkEnv,
        ...arkTransportEnv,
      };
      return {
        ...auditContext,
        env,
        ...(arkTransportEnv
          ? {
              prepareModel: async (selectedModelId?: string) => {
                const importedModelId = selectedModelId?.startsWith("paseo-ark/")
                  ? selectedModelId.slice("paseo-ark/".length)
                  : selectedModelId;
                const next = await arkGateway.prepareProvider({
                  ...arkPreparation,
                  modelId: importedModelId,
                });
                arkGateway.releasePreparedProvider(arkTransportEnv);
                arkTransportEnv = next;
                Object.assign(env, next);
              },
            }
          : {}),
        ...(configuredAgentHooks ? { configuredAgentHooks } : {}),
        managedModel,
      };
    },
  );
  const projectEgressProxyCredentials = new ProjectEgressProxyCredentials();
  const isHttpsPathCaptureEnabled = () =>
    daemonConfigStore.get().externalProxy.captureHttpsPaths === true;
  const projectEgressProxyServer = new ProjectEgressProxyServer({
    authorizer: projectCallAuthorizer,
    credentials: projectEgressProxyCredentials,
    managedModelGateway,
    arkGateway,
    // The Linux helper relay and local browser both connect over Host loopback.
    host: "127.0.0.1",
    isEnforcementEnabled: () => daemonConfigStore.get().externalProxy.enabled,
    isHttpsPathCaptureEnabled,
    getHttpsControlLevel: () => daemonConfigStore.get().externalProxy.httpsControlLevel,
    getHttpsDomainOnlyTargets: () => daemonConfigStore.get().externalProxy.httpsDomainOnlyTargets,
    resolveWorkspaceProjectId: async (workspaceId) =>
      (await workspaceRegistry.get(workspaceId))?.projectId,
    onHttpsHandshakeFailure: (failure) => {
      logger.warn(
        { event: "project_https_handshake_failed", ...failure },
        "HTTPS inspection handshake failed before URL was received. Check client and Host CA trust.",
      );
      void projectCallAuthorizer.recordHttpsInspectionFailure(failure).catch((err) => {
        logger.warn({ err }, "Could not write HTTPS decryption failure to security history");
      });
    },
    ...(mitm ? { mitmCa: mitm.ca } : {}),
  });
  const browserProxyLeases = new ProjectBrowserProxyLeases({
    runWorkspaceActivity,
    credentials: projectEgressProxyCredentials,
    proxy: projectEgressProxyServer,
    getWorkspace: async (workspaceId) => {
      const workspace = await workspaceRegistry.get(workspaceId);
      if (!workspace || workspace.archivedAt) return null;
      const project = await projectRegistry.get(workspace.projectId);
      return project && !project.archivedAt ? workspace : null;
    },
    publicCaPem: mitm?.ca.certPem,
  });
  workspaceRegistry.subscribeToMutations(({ workspaceId, workspace }) => {
    if (!workspace || workspace.archivedAt) {
      managedModelGateway.revokeWorkspace(workspaceId);
      arkGateway.revokeWorkspace(workspaceId);
      browserProxyLeases.revokeWorkspace(workspaceId);
    }
  });
  projectRegistry.subscribeToMutations(async ({ projectId, project }) => {
    if (project && !project.archivedAt) return;
    projectEgressProxyServer.revokeOpaqueTunnels(projectId);
    for (const workspace of await workspaceRegistry.listAll()) {
      if (workspace.projectId === projectId) {
        managedModelGateway.revokeWorkspace(workspace.workspaceId);
        arkGateway.revokeWorkspace(workspace.workspaceId);
        browserProxyLeases.revokeWorkspace(workspace.workspaceId);
      }
    }
  });
  let previousExternalProxy = daemonConfigStore.get().externalProxy;
  const detachProjectHttpPolicyListener = subscribeProjectHttpPolicyChanges(
    config.paseoHome,
    (projectId) => projectEgressProxyServer.revokeOpaqueTunnels(projectId),
  );
  daemonConfigStore.onChange(({ externalProxy }) => {
    if (!externalProxy.enabled && previousExternalProxy.enabled) managedModelGateway.close();
    if (!externalProxy.enabled && previousExternalProxy.enabled) arkGateway.close();
    if (
      externalProxy.enabled !== previousExternalProxy.enabled ||
      externalProxy.captureHttpsPaths !== previousExternalProxy.captureHttpsPaths ||
      externalProxy.httpsControlLevel !== previousExternalProxy.httpsControlLevel ||
      JSON.stringify(externalProxy.httpsDomainOnlyTargets) !==
        JSON.stringify(previousExternalProxy.httpsDomainOnlyTargets)
    ) {
      projectEgressProxyServer.resetHttpsFallbacks();
    }
    if (JSON.stringify(externalProxy) !== JSON.stringify(previousExternalProxy)) {
      projectEgressProxyServer.revokeOpaqueTunnels();
      projectEgressProxyServer.closeBrowserConnections();
    }
    previousExternalProxy = externalProxy;
  });
  const projectNetworkEnforcer = new ProjectNetworkEnforcer({
    paseoHome: config.paseoHome,
    workspaceRegistry,
    projectRegistry,
    isExternalProxyEnabled: () => daemonConfigStore.get().externalProxy.enabled,
    recorder: new ProjectProxyRecorder({
      proxyServer: projectEgressProxyServer,
      credentials: projectEgressProxyCredentials,
      getHttpsInspectionTrust: () => (isHttpsPathCaptureEnabled() ? mitm : undefined),
    }),
    adapter: createProjectNetworkIsolationAdapter({
      externalProxyAvailable: externalProxyCapability.available,
      helperPath: process.env.PASEO_LINUX_NETWORK_HELPER_PATH,
      proxyServer: projectEgressProxyServer,
      credentials: projectEgressProxyCredentials,
      ...(mitm ? { httpsInspectionTrust: mitm } : {}),
    }),
  });
  installProjectTerminalNetworkBoundary({
    manager: terminalManager,
    enforcer: projectNetworkEnforcer,
    prepareManagedTransport: (input) =>
      arkGateway.prepareTerminal({
        ...input,
        home: config.paseoHome,
        config: daemonConfigStore.get(),
      }),
  });
  installWorkspaceTerminalActivity(terminalManager, runWorkspaceActivity);
  const createAgentCommandDependencies: CreateAgentCommandDependencies = {
    agentManager,
    agentStorage,
    logger,
    paseoHome: config.paseoHome,
    worktreesRoot: config.worktreesRoot,
    terminalManager,
    providerSnapshotManager,
    projectRegistry,
    workspaceRegistry,
    cloudDocumentCacheService,
    readGlobalKnowledge: () => daemonConfigStore.get().knowledge,
    readPluginProjectContext: (projectId) => pluginService.buildProjectAgentContext(projectId),
    readSubstituteProjectContext: (projectId) =>
      larkChannelService?.buildSubstituteProjectAgentContext(projectId) ?? null,
    projectNetworkEnforcer,
    providerSkipsCollectionEgressProxy: (provider) =>
      daemonConfigStore.get().externalProxy.enabled !== true &&
      agentManager.skipsCollectionEgressProxyForProvider(provider),
    readAssistant: (assistantId) => assistantStore.get(assistantId),
    createPaseoWorktree: createPaseoWorktreeForTools,
    ensureWorkspaceForCreate: ensureWorkspaceForCreateAndBroadcastExternal,
  };
  const createAgent = (input: Parameters<typeof createAgentCommand>[1]) =>
    createAgentCommand(createAgentCommandDependencies, input);
  const archiveWorkspaceByIdExternal = (
    targetWorkspaceId: string,
    requestId: string,
    options?: { signal: AbortSignal | undefined; checkoutLocked: true },
  ) =>
    archiveByScope(
      {
        lifecycle: pluginRuntime,
        worktreeManagers: pluginRuntime,
        workspaceArchiveOperations: options?.checkoutLocked
          ? undefined
          : workspaceArchiveOperations,
        assertWorkspaceAutomationAllowed: (workspaceId) =>
          assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId),
        isCheckoutUntrusted: (cwd) => isCheckoutUntrusted(workspaceRegistry, cwd),
        paseoHome: config.paseoHome,
        paseoWorktreesBaseRoot: config.worktreesRoot,
        github,
        workspaceGitService,
        agentManager,
        agentStorage,
        findWorkspaceIdForCwd: findWorkspaceIdForCwdExternal,
        listActiveWorkspaces: listActiveWorkspacesExternal,
        getWorkspace: (workspaceIdToGet) => workspaceRegistry.get(workspaceIdToGet),
        archiveWorkspaceRecord: (workspaceIdToArchive, archivedAt) =>
          archiveWorkspaceRecordExternal(workspaceIdToArchive, undefined, archivedAt),
        emitWorkspaceUpdatesForWorkspaceIds: emitWorkspaceUpdatesExternal,
        markWorkspaceArchiving: markWorkspaceArchivingExternal,
        clearWorkspaceArchiving: clearWorkspaceArchivingExternal,
        killTerminalsForWorkspace: (workspaceIdToKill) =>
          killTerminalsForWorkspace({ terminalManager, sessionLogger: logger }, workspaceIdToKill),
        stopWorkspaceSetup: (workspaceIdToStop) => workspaceSetupRuntime.stop(workspaceIdToStop),
        sessionLogger: logger,
      },
      {
        scope: { kind: "workspace", workspaceId: targetWorkspaceId },
        requestId,
        signal: options?.signal,
      },
    );
  const hubAgentLifecycle = new CreateAgentLifecycleDispatch({
    lifecycle: pluginRuntime,
    worktreeManagers: pluginRuntime,
    workspaceArchiveOperations,
    getWorkspace: (workspaceId) => workspaceRegistry.get(workspaceId),
    assertWorkspaceAutomationAllowed: (workspaceId) =>
      assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId),
    isCheckoutUntrusted: (cwd) => isCheckoutUntrusted(workspaceRegistry, cwd),
    paseoHome: config.paseoHome,
    worktreesRoot: config.worktreesRoot,
    agentManager,
    agentStorage,
    github,
    workspaceGitService,
    createPaseoWorktreeWorkflow: createPaseoWorktreeForTools,
    archiveAgentForClose: (agentId) =>
      archiveAgentCommand({ agentManager, agentStorage, logger }, agentId),
    findWorkspaceIdForCwd: findWorkspaceIdForCwdExternal,
    listActiveWorkspaces: listActiveWorkspacesExternal,
    archiveWorkspaceRecord: (workspaceId) => archiveWorkspaceRecordExternal(workspaceId),
    emit: emitExternalSessionMessage,
    emitAgentRemove: async () => undefined,
    emitWorkspaceUpdatesForWorkspaceIds: emitWorkspaceUpdatesExternal,
    markWorkspaceArchiving: markWorkspaceArchivingExternal,
    clearWorkspaceArchiving: clearWorkspaceArchivingExternal,
    killTerminalsForWorkspace: (workspaceId) =>
      killTerminalsForWorkspace({ terminalManager, sessionLogger: logger }, workspaceId),
    logger,
  });
  const hubRelationships = new HubRelationshipController({
    paseoHome: config.paseoHome,
    hostname: getHostname(),
    serverId,
    daemonPublicKey: daemonKeyPair.publicKeyB64,
    logger,
    remote: dependencies.hubRelationshipRemote ?? new DirectHubRelationshipRemote(),
    clock: dependencies.hubRelationshipClock,
    retryPolicy: dependencies.hubRelationshipRetryPolicy,
    createDaemonId: dependencies.createHubDaemonId,
    attachSocket: async (socket, options) => {
      if (!wsServer) throw new Error("WebSocket server is not running");
      await wsServer.attachHubSocket(socket, options);
    },
    updateAttachedPermissions: (principalId, permissions) => {
      wsServer?.updatePrincipalPermissions(principalId, permissions);
    },
    createExecutionAgents: (daemonId) =>
      new DaemonExecutions({
        daemonId,
        agentManager,
        agentStorage,
        createAgent,
        interruptAgent: (agentId) => cancelAgentRunCommand({ agentManager, logger }, agentId),
        archiveWorkspace: archiveWorkspaceByIdExternal,
        cleanupFailedCreate: (input) =>
          hubAgentLifecycle.cleanupCreatedWorktreeAfterFailedAgentCreate(input),
      }),
  });

  const wecomChannelStore = new WecomChannelStore({
    paseoHome: config.paseoHome,
    logger,
  });
  const wecomExecution = createWecomPaseoExecution({
    paseoHome: config.paseoHome,
    manager: agentManager,
    createAgent,
    getProject: (projectId) => projectRegistry.get(projectId),
    getStoredAgent: (agentId) => agentStorage.get(agentId),
    ensureLoaded: (agentId) =>
      ensureUnarchivedAgentLoaded(agentId, {
        agentManager,
        agentStorage,
        logger,
      }),
    validateAgentConfiguration: (input) =>
      providerSnapshotManager.validateAgentConfiguration(input),
  });
  const wecomChannelService = new WecomChannelService({
    store: wecomChannelStore,
    paseoHome: config.paseoHome,
    logger,
    execution: wecomExecution,
  });
  const wecomChannelManagement = new WecomChannelManagement({
    paseoHome: config.paseoHome,
    logger,
    execution: wecomExecution,
    legacyStore: wecomChannelStore,
    legacyService: wecomChannelService,
  });
  const miniappContactStore = await MiniappContactStore.open({
    paseoHome: config.paseoHome,
    logger,
  });
  miniappContactStore.onChanged((directory) => {
    wsServer?.broadcast(
      wrapSessionMessage({
        type: "channel.miniapp.directory.changed",
        payload: { directory },
      }),
    );
  });
  const bambooBotCredentialStore = new BambooBotCredentialStore(config.paseoHome);
  const bambooBotCredentialResolver = new BambooBotCredentialResolver(
    larkChannelStore,
    bambooBotCredentialStore,
  );
  const officialLarkChannelAdapter = new OfficialLarkChannelClientAdapter({ logger });
  const nativeWorkbenchLark = new NativeWorkbenchLark(
    path.join(config.paseoHome, "native-workbench-lark.json"),
    {
      ...createNativeWorkbenchLarkClient(larkChannelStore, officialLarkChannelAdapter),
      bots: () =>
        larkChannelStore.getBots().flatMap((bot) =>
          bot.config.appId
            ? [
                {
                  id: bot.id,
                  appId: bot.config.appId,
                  fingerprint: larkBotCredentialFingerprint(bot.config),
                  enabled: bot.config.enabled,
                  owners: [],
                  operators: bot.authorizedUsers.flatMap((user) =>
                    user.openId ? [user.openId] : [],
                  ),
                },
              ]
            : [],
        ),
      binding: (agentId) => larkChannelService.resolveAgentDockTurnBinding(agentId),
      source: async (agentId) => {
        const record = await agentStorage.get(agentId);
        const chatId =
          record?.labels["lark.sourceChatId"] ??
          record?.labels["lark.chatId"] ??
          larkChannelStore
            .getBots()
            .flatMap((bot) => bot.conversations)
            .find((conversation) => conversation.agentId === agentId)?.chatId ??
          null;
        return {
          source: chatId ? "lark" : String(record?.metadata.origin ?? "web"),
          originalChatId: chatId,
        };
      },
      invoke: (pluginId, method, input) => pluginService.invokePluginRpc(pluginId, method, input),
    },
  );
  const nativeWorkbenchDrafts = new NativeWorkbenchDrafts({
    bots: () =>
      larkChannelStore.getBots().map((bot) => ({
        id: bot.id,
        config: bot.config,
        authorizedOpenIds: bot.authorizedUsers.flatMap((user) =>
          user.openId ? [user.openId] : [],
        ),
      })),
    ownerExists: async (agentId) => {
      const agent = await agentStorage.get(agentId);
      return Boolean(agent && !agent.archivedAt);
    },
    binding: (agentId) => larkChannelService.resolveAgentDockTurnBinding(agentId),
    chats: (appId, query) => larkChannelService.resolveDirectoryChats(appId, query),
    users: (appId, queries) => larkChannelService.resolveDirectoryUsers(appId, queries),
    message: (botConfig, messageId) => officialLarkChannelAdapter.getMessage(botConfig, messageId),
    send: (botConfig, input) => officialLarkChannelAdapter.sendMessage(botConfig, input),
  });
  pluginRuntime.bindNativeHost(
    createNativeWorkbenchHost(nativeWorkbenchRecovery, nativeWorkbenchLark, nativeWorkbenchDrafts),
  );
  const larkChannelAdapter = withNativeRecoveryCallbacks(
    officialLarkChannelAdapter,
    larkChannelStore,
    nativeWorkbenchLark,
  );
  const larkDirectoryStore = new LarkDirectoryStore({
    paseoHome: config.paseoHome,
    logger,
  });
  await larkDirectoryStore.initialize();
  const larkUserOAuthStore = new LarkUserOAuthStore({
    paseoHome: config.paseoHome,
  });
  await larkUserOAuthStore.initialize();
  larkUserOAuthService = new LarkUserOAuthService(larkChannelStore, larkUserOAuthStore);
  const larkDirectoryService = new LarkDirectoryService(
    larkChannelStore,
    larkDirectoryStore,
    larkChannelAdapter,
    larkUserOAuthService,
  );
  const larkReminderService = new LarkReminderService({
    paseoHome: config.paseoHome,
    channelStore: larkChannelStore,
    adapter: larkChannelAdapter,
    logger,
    emitChanged: (reminders) => {
      wsServer?.broadcast(
        wrapSessionMessage({
          type: "channel.lark.reminder.changed",
          payload: { reminders },
        }),
      );
    },
  });
  await larkReminderService.initialize();
  assistantStore = await AssistantStore.open({
    paseoHome: config.paseoHome,
    logger,
  });
  const memoryWorkspaceProjectIndex = await createMemoryWorkspaceProjectIndex(workspaceRegistry);
  const memoryStore = await PaseoMemoryStore.open({
    paseoHome: config.paseoHome,
    logger,
    serverId,
    resolveWorkspaceProjectId: memoryWorkspaceProjectIndex.resolve,
  });
  const memoryService = new PaseoMemoryService({
    store: memoryStore,
    paseoHome: config.paseoHome,
    agentManager,
    providerSnapshotManager,
    readDaemonConfig: () => daemonConfigStore.get(),
    resolveProjectId: async (workspaceId) =>
      (await workspaceRegistry.get(workspaceId))?.projectId ?? null,
    logger,
  });
  await memoryService.start();
  const leaderService = new LeaderService({
    agentManager,
    agentStorage,
    logger,
  });
  await leaderService.start();
  let personaParity!: PersonaParityRuntime;
  const personaChannelPermissions = originalChannelPermissions(agentManager);
  const personaChannels = daemonChannelBindings({
    routes: DaemonChannelRoutesSchema.parse(
      JSON.parse(process.env.PASEO_PERSONA_CHANNEL_ROUTES_JSON ?? "[]"),
    ),
    allows: (permission) => personaParity?.hostAllows(permission) ?? false,
    resolvePermission: personaChannelPermissions.resolve,
    lark: () => larkChannelService,
    wecom: () => wecomChannelService,
  });
  const personaSubscriptionTools = SubscriptionToolsSchema.parse(
    JSON.parse(process.env.PASEO_PERSONA_SUBSCRIPTION_TOOLS_JSON ?? "[]"),
  );
  const personaMedia = existingMediaEffects({
    root: path.join(config.paseoHome, "persona"),
    database,
    get tasks() {
      return personaParity.tasks;
    },
    assertAuthorized: (ownerId) => personaParity.assertHostEffectAuthority(ownerId),
    resolveTts:
      process.env.PASEO_PERSONA_VOICE_ARTIFACTS === "1"
        ? () => speechService.resolveTts()
        : undefined,
    resolveSummary:
      config.voiceLlmProvider &&
      config.voiceLlmModel &&
      providerSnapshotManager.hasProvider(config.voiceLlmProvider)
        ? async () => {
            const provider = config.voiceLlmProvider!;
            const mutable = ProviderOverrideSchema.strip().parse(
              daemonConfigStore.get().providers[provider] ?? {},
            );
            if (mutable.enabled === false)
              throw new PersonaRpcError("UNAVAILABLE", "Existing summary provider is disabled");
            const base = config.agentProviderSettings?.[provider];
            return {
              model: config.voiceLlmModel!,
              infer: await createConfiguredNativeInfer(
                provider,
                {
                  ...base,
                  command: mutable.command
                    ? { mode: "replace", argv: mutable.command }
                    : base?.command,
                  env: { ...base?.env, ...mutable.env },
                },
                { logger },
              ),
            };
          }
        : undefined,
  });
  const personaAgentOptions = () => ({
    manager: agentManager,
    storage: agentStorage,
    assistants: assistantStore!,
    tasks: personaParity.tasks,
    root: config.paseoHome,
    serverId,
    // Assistant selection is trusted server-side; a client-supplied Todo assistantId is never honored.
    resolveAssistant: (authority: PersonaAuthority) => {
      if (authority.principalId !== "owner") return null;
      const selected = process.env.PASEO_PERSONA_ASSISTANT_ID?.trim();
      return selected ? assistantStore.get(selected) : (assistantStore.list()[0] ?? null);
    },
    archiveContext: async () => {
      const projection = await personaParity.archiveContext.resolve({
        ownerId: "owner",
        projectIds: [],
        assistantIds: [],
      });
      if (!projection.topics.length && !projection.records.length) return null;
      return personaParity.archiveContext.renderMarkdown(projection);
    },
    onError: (error: unknown) =>
      logger.warn({ err: error }, "Persona original Agent result could not be recorded"),
  });
  const personaAssistantPorts = {
    manager: agentManager,
    storage: agentStorage,
    assistants: assistantStore,
    resolveResources: async (assistantId: string) => {
      const assistant = assistantStore.get(assistantId);
      if (!assistant)
        throw new PersonaRpcError("UNAVAILABLE", "Selected original Assistant no longer exists");
      if (assistant.resourceSelection.mode === "custom")
        return {
          selectedMcpServerIds: [...assistant.resourceSelection.selectedMcpServerIds],
          selectedSkillIds: [...assistant.resourceSelection.selectedSkillIds],
        };
      return {
        selectedMcpServerIds: (await mcpStore.list())
          .filter((server) => server.enabled)
          .map((server) => server.id),
        selectedSkillIds: (await skillStore.list())
          .filter((skill) => skill.enabled && Boolean(skill.content?.trim()))
          .map((skill) => skill.id),
      };
    },
  };
  const personaCalls = new NativeSessionCalls({
    database,
    admission: () => personaParity.nativeAdmission,
    calls: () => personaParity.media.options.calls,
    assertOwner: (ownerId) => personaParity.assertHostEffectAuthority(ownerId),
    assertConversation: (ownerId, conversationId) => {
      personaParity.assertHostEffectAuthority(ownerId);
      const agent = agentManager.getAgent(conversationId);
      if (
        !agent ||
        agent.owner ||
        ("archivedAt" in agent && agent.archivedAt) ||
        agent.labels.personaRunId ||
        !agent.labels.assistantId ||
        !assistantStore.get(agent.labels.assistantId)
      )
        throw new PersonaRpcError(
          "FORBIDDEN",
          "Call target must be an original active Assistant conversation",
        );
    },
  });
  const originalNativePermission = (input: {
    ownerId: string;
    agentId: string;
    permissionId: string;
    tool: string;
  }) => {
    const agent = agentManager.getAgent(input.agentId);
    if (
      input.ownerId !== "owner" ||
      !agent ||
      agent.owner ||
      ("archivedAt" in agent && agent.archivedAt)
    )
      return false;
    // Use the original pending tool request, never a client-supplied permission boolean.
    return agentManager
      .getPendingPermissions(input.agentId)
      .some((p) => p.id === input.permissionId && p.kind === "tool" && p.name === input.tool);
  };
  const personaActions = new OriginalExperienceActions({
    database,
    experience: new PersonalExperienceService(database, { mode: "live" }),
    manager: agentManager,
    assistants: assistantStore,
    allows: (permission) => personaParity?.hostAllows(permission) ?? false,
    onError: (error) => logger.warn({ err: error }, "Original action card could not be produced"),
  });
  const personaLearningEvidence = taskLearningEvidence(database);
  personaParity = new PersonaParityRuntime({
    database,
    root: path.join(config.paseoHome, "persona"),
    execution: (authority) => createPersonaAgentExecution(personaAgentOptions(), authority),
    controlAgent: (authority, agentId) =>
      controlPersonaAgent(personaAgentOptions(), authority, agentId),
    learning: {
      memory: createExistingMemoryAdapter(async (ownerId) => {
        if (ownerId !== "owner")
          throw new PersonaRpcError("FORBIDDEN", "Existing memory is bound to the daemon owner");
        return memoryService;
      }),
      evidence: personaLearningEvidence,
    },
    archiveAcceptanceResolver: async (reviewId) => {
      const evidence = await personaLearningEvidence.getReview(
        { ownerId: "owner", projectIds: [], assistantIds: [] },
        reviewId,
      );
      if (!evidence) return null;
      return { ...evidence, verdict: "accepted" as const };
    },
    connectorFactories: {
      ...daemonConnectorFactories(process.env),
      ...personaChannels.factories,
      ...daemonMachineFactories({
        routes: DaemonMachineRoutesSchema.parse(
          JSON.parse(process.env.PASEO_PERSONA_IMESSAGE_ROUTES_JSON ?? "[]"),
        ),
        allows: () => personaParity.hostAllows("daemon.read"),
      }),
    },
    inboxDelivery: Object.keys(personaChannels.factories).length
      ? personaChannels.delivery
      : undefined,
    mailSend: daemonMailSendConnection(process.env),
    resolveMailSend: daemonMailSendResolver(process.env),
    assistant: existingAssistantEffects(personaAssistantPorts),
    experienceActions: personaActions,
    assistantShares: existingExperienceShares({
      manager: agentManager,
      assistants: assistantStore,
      allows: (permission) => personaParity.hostAllows(permission),
    }),
    native: {
      resolve: (principal) => (principal === "owner" ? { ownerId: "owner" } : null),
      allowsScope: ({ principal, scope }) =>
        principal === "owner" && ["device-tools:request", "device-tools:manage"].includes(scope),
      allowsAgent: (input) => originalNativePermission(input),
    },
    nativeAgent: (input) => originalNativePermission(input),
    ...personaMedia,
    calls: personaCalls,
    callHost: personaCalls,
    meshContinuation: (authority, input) =>
      enrolledMeshContinuation({
        authority,
        input,
        hosts: () => {
          if (!wsServer)
            throw new PersonaRpcError("UNAVAILABLE", "Enrolled host registry is not ready");
          return wsServer.toolHosts();
        },
        mesh: personaParity.mesh,
      }),
    reviews: {
      ...personaMedia.reviews,
      ...existingWeeklyFacts({
        runtime: () => personaParity,
        manager: agentManager,
        assertAuthorized: (ownerId) => personaParity.assertHostEffectAuthority(ownerId),
      }),
      ...(process.env.PASEO_PERSONA_CALENDAR_AGENT_ID
        ? nativeCalendarReviews({
            runtime: () => personaParity,
            manager: agentManager,
            agentId: process.env.PASEO_PERSONA_CALENDAR_AGENT_ID,
            assertAuthorized: (ownerId) => personaParity.assertHostEffectAuthority(ownerId),
          })
        : {}),
    },
    transcription: configuredTranscription({
      logger,
      resolve: () => speechService.resolveDictationStt(),
      language: () => speechService.resolveDictationSttLanguage(),
      assertAuthorized: (ownerId) => personaParity.assertHostEffectAuthority(ownerId),
    }),
    subscriptions: connectorSubscriptions({
      runtime: () => personaParity,
      tools: personaSubscriptionTools,
      workflow: () => workflowService,
      assertAuthorized: (ownerId) => personaParity.assertHostEffectAuthority(ownerId),
    }),
    reviewOrigin: process.env.PASEO_PERSONA_REVIEW_ORIGIN?.trim() || undefined,
    avatarPacks: {
      roots: [
        path.join(config.paseoHome, "avatars"),
        ...(process.env.PASEO_PERSONA_AVATAR_ROOTS ?? "")
          .split(path.delimiter)
          .filter((root) => path.isAbsolute(root)),
      ],
    },
    extension: daemonExtensionPorts(process.env),
    passwordPake: await daemonPasswordPake(process.env),
    nativeHistory: (authority) => ({
      paseo: existingProviderHistory(agentManager, authority),
      ...configuredNativeHistory(
        NativeHistoryBindingsSchema.parse(
          JSON.parse(process.env.PASEO_PERSONA_NATIVE_HISTORY_JSON ?? "[]"),
        ),
        authority,
      ),
    }),
    meshRuntime: process.env.PASEO_PERSONA_LOCAL_MESH_NODE
      ? (authority) => ({
          adapters: {
            paseo: existingAgentMesh(personaAssistantPorts, authority),
          },
          nodes: { paseo: process.env.PASEO_PERSONA_LOCAL_MESH_NODE! },
        })
      : undefined,
    health: (authority) =>
      process.env.PASEO_PERSONA_HEALTH_GRANT_ID && authority.principalId === "owner"
        ? {
            grantId: process.env.PASEO_PERSONA_HEALTH_GRANT_ID,
            manage: process.env.PASEO_PERSONA_HEALTH_MANAGE === "1",
          }
        : null,
    onError: (error) =>
      logger.warn({ err: error }, "Persona connector restore failed; explicit sync can retry"),
  });
  personaParity.options.meshHost = new EnrolledMeshReceiver({
    database,
    mesh: personaParity.mesh,
    identity: async () => serverId,
    adapter: (authority) => existingAgentMesh(personaAssistantPorts, authority),
  });
  await personaParity.start();
  personaActions.start();
  const reviewOrigin = process.env.PASEO_PERSONA_REVIEW_ORIGIN?.trim();
  if (reviewOrigin) {
    personaReviewHandler = createNodeReviewHandler(personaParity.experience, {
      origin: reviewOrigin,
    });
    personaShareHandler = nodeAssistantShareHandler(personaParity, { origin: reviewOrigin });
    if (personaParity.assistantShares)
      personaSharePageHandler = nodeAssistantSharePageHandler(personaParity.assistantShares, {
        origin: reviewOrigin,
      });
  }
  const browserOrigins = (process.env.PASEO_PERSONA_BROWSER_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (browserOrigins.length)
    personaBrowserRouter = createConnectorHttpRouter({
      captures: personaParity.captures,
      allowedOrigins: browserOrigins,
      authenticate: async (req) => {
        const token = req.header("authorization")?.match(/^Bearer (.+)$/)?.[1];
        if (!token || !passwordStore.getPasswordHash()) return null;
        return (await passwordStore.verify(token)).ok
          ? { ownerId: "owner", scopeId: "personal:owner" }
          : null;
      },
      isAuthorized: (_req, identity) =>
        identity.ownerId === "owner" && identity.scopeId === "personal:owner",
    });
  const personaPollMs = Number(process.env.PASEO_PERSONA_CONNECTOR_POLL_MS ?? 0);
  const personaPolling = new Set<string>();
  const personaPoll =
    Number.isSafeInteger(personaPollMs) && personaPollMs >= 10000
      ? setInterval(() => {
          for (const source of personaParity.sources.list({
            ownerId: "owner",
            scopeId: "personal:owner",
          })) {
            if (source.enabled && !personaPolling.has(source.connectorId)) {
              personaPolling.add(source.connectorId);
              void personaParity.sources
                .sync(source)
                .catch((error) =>
                  logger.warn(
                    { err: error, connectorId: source.connectorId },
                    "Persona source poll failed",
                  ),
                )
                .finally(() => personaPolling.delete(source.connectorId));
            }
          }
        }, personaPollMs)
      : undefined;
  personaPoll?.unref();
  const teamStore = await TeamStore.open({
    paseoHome: config.paseoHome,
    logger,
    assistantStore,
  });
  projectLarkContextService = new ProjectLarkContextService({
    paseoHome: config.paseoHome,
    projectRegistry,
    channelStore: larkChannelStore,
    adapter: larkChannelAdapter,
    userOAuthService: larkUserOAuthService,
    logger,
  });
  let voiceProviderConfigReplaced = false;
  daemonConfigStore.onFieldChange("providers", () => {
    const previous = voiceProviderConfigReplaced;
    voiceProviderConfigReplaced = true;
    return () => {
      voiceProviderConfigReplaced = previous;
    };
  });
  for (const project of await projectRegistry.list()) {
    await projectArchiveSettings
      .read(project.projectId)
      .catch((err) =>
        logger.warn({ err, projectId: project.projectId }, "Could not load Project archive policy"),
      );
  }
  larkChannelService = new LarkChannelService({
    getModelScenarios: () => daemonConfigStore.get().modelScenarios ?? [],
    resolveModelLockMaxWaitMs,
    taskLockCoordinator,
    projectArchiveSettings,
    requestProjectArchiveSweep: () => projectAutoArchiveService?.requestSweep(),
    paseoHome: config.paseoHome,
    store: larkChannelStore,
    adapter: larkChannelAdapter,
    agentManager,
    agentStorage,
    agentMessages: {
      sendDirect: (...args) => {
        if (!wsServer) throw new Error("Agent message delivery is not running");
        return wsServer.agentMessages.sendDirect(...args);
      },
    },
    createAgent,
    assistantStore,
    teamStore,
    logger,
    reminderService: larkReminderService,
    directoryService: larkDirectoryService,
    userOAuthService: larkUserOAuthService,
    taskWorkspaceArchiveHost: createLarkTaskWorkspaceArchiveHost({
      workspaceRegistry,
      workspaceArchiveOperations,
      workspaceActivityOperations,
      paseoHome: config.paseoHome,
      paseoWorktreesBaseRoot: config.worktreesRoot,
      listLiveAgents: () => agentManager.listAgents({ includeInternal: true }),
      listStoredAgents: (workspaceId) => agentStorage.listByWorkspace(workspaceId),
      hasResources: (workspaceId) =>
        hasLarkTaskWorkspaceResources(
          { terminalManager, scriptRuntimeStore, browserProxyLeases },
          workspaceId,
        ),
      archiveWorkspace: (workspaceId, signal) =>
        archiveWorkspaceByIdExternal(workspaceId, `lark-task-archive:${workspaceId}`, {
          signal,
          checkoutLocked: true,
        }),
    }),
    dispatchesPath: path.join(config.paseoHome, "channels", "lark-dispatches.json"),
    dispatchSecretPath: path.join(config.paseoHome, "channels", "lark-dispatch-secret"),
    voiceSummariesPath: path.join(config.paseoHome, "channels", "lark-voice-summaries.json"),
    lanesPath: path.join(config.paseoHome, "channels", "lark-lanes.json"),
    answersPath: path.join(config.paseoHome, "channels", "lark-answer-evaluations.json"),
    personalQuestionsPath: path.join(config.paseoHome, "channels", "lark-personal-questions.json"),
    resolveTts: () => speechService.resolveTts(),
    resolveVoicePreparation: (agentId) => {
      const agent = agentManager.getAgent(agentId);
      const provider = config.voiceLlmProvider ?? agent?.provider;
      if (!provider || !providerSnapshotManager.hasProvider(provider))
        return createLarkVoicePreparation(null);
      const parsed = ProviderOverrideSchema.strip().safeParse(
        daemonConfigStore.get().providers[provider] ?? {},
      );
      if (!parsed.success) return createLarkVoicePreparation(null);
      const mutable = parsed.data;
      if (mutable?.enabled === false) return createLarkVoicePreparation(null);
      const base = voiceProviderConfigReplaced
        ? undefined
        : config.agentProviderSettings?.[provider];
      return createLarkVoicePreparation(
        {
          provider,
          model: config.voiceLlmModel ?? agent?.config.model,
          runtimeSettings: {
            ...base,
            command: mutable?.command ? { mode: "replace", argv: mutable.command } : base?.command,
            env: voiceProviderConfigReplaced ? mutable?.env : { ...base?.env, ...mutable?.env },
          },
        },
        { nativeOptions: { logger } },
      );
    },
    incomingMessageObserver: async (botId, event) => {
      await Promise.all([
        projectLarkContextService.observeIncomingMessage(botId, event),
        bambooTroubleshooterManager?.observeIncomingMessage(botId, event),
        argosTroubleshooterManager?.observeIncomingMessage(botId, event),
      ]);
    },
    host: {
      ...createLarkNativeHost({
        manager: agentManager,
        binding: (agentId) => larkChannelService.resolveAgentDockTurnBinding(agentId),
        plugins: {
          invoke: (pluginId, method, input) =>
            pluginRuntime.invokePluginRpc(pluginId, method, input),
        },
      }),
      agentDockSupportsMcp: (provider) =>
        providerSnapshotManager.getAgentManagerProviderState().clients[provider]?.capabilities
          .supportsMcpServers === true,
      getCommandProject: (projectId) => projectRegistry.get(projectId),
      ensureBackgroundTaskProject: async (input) => {
        try {
          return await ensureBackgroundTaskProjectRecord({
            paseoHome: config.paseoHome,
            projectId: input.projectId,
            displayName: input.displayName,
            projectRegistry,
            logger,
          });
        } catch (error) {
          logger.warn(
            { err: error, projectId: input.projectId },
            "Failed to recreate deleted Project for background task",
          );
          return null;
        }
      },
      getCommandWorkspace: (workspaceId) => workspaceRegistry.get(workspaceId),
      setCommandWorkspaceTitle: async (workspaceId, title) => {
        await workspaceRegistry.update(workspaceId, (current) => ({
          ...current,
          title,
          updatedAt: new Date().toISOString(),
        }));
      },
      validateCommandAgent: (input) => providerSnapshotManager.validateAgentConfiguration(input),
      getCommandProvider: (input) => providerSnapshotManager.getProvider(input),
      emitCommandConfigsChanged: (configs) => {
        wsServer?.broadcast(
          wrapSessionMessage({ type: "channel.lark.command.changed", payload: { configs } }),
        );
      },
      emitVoiceSummaryChanged: (job) => {
        wsServer?.broadcast(
          wrapSessionMessage({
            type: "channel.lark.voice_summary.changed",
            payload: { job },
          }),
        );
      },
      emitStatusChanged: (status) => {
        wsServer?.broadcast(
          wrapSessionMessage({
            type: "channel.lark.status_changed",
            payload: { status },
          }),
        );
      },
      emitSubstituteModesChanged: (modes) => {
        wsServer?.broadcast(
          wrapSessionMessage({
            type: "channel.lark.substitute.changed",
            payload: { modes },
          }),
        );
      },
      emitGroupMessageProcessorsChanged: (processors) => {
        wsServer?.broadcast(
          wrapSessionMessage({
            type: "channel.lark.group_processor.changed",
            payload: { processors },
          }),
        );
      },
    },
  });
  await larkChannelService.initialize();

  const larkPersonalAccess = new LarkPersonalToolAccess(
    config.paseoHome,
    createPersonalToolHost(larkChannelService.userIdentity),
    {
      enabled: () =>
        getCurrentToolsConfig().enabled &&
        getCurrentToolsConfig().groups.orchestration &&
        !daemonConfigStore.get().externalProxy.enabled,
      agentExists: (agentId) => {
        const agent = agentManager.getAgent(agentId);
        return Boolean(agent);
      },
      catalog: (agentId) => createAgentToolCatalog({ callerAgentId: agentId }),
    },
  );
  await larkPersonalAccess.initialize();

  const loopService = new LoopService({
    paseoHome: config.paseoHome,
    logger,
    agentManager,
    createAgent,
    ensureWorkspaceForCreate: ensureWorkspaceForCreateAndBroadcastExternal,
  });
  await loopService.initialize();
  logger.info({ elapsed: elapsed() }, "Loop service initialized");
  const createScheduleLocalWorkspaceExternal = async (input: {
    cwd: string;
    firstAgentContext: FirstAgentContext;
  }) => {
    const workspace = await workspaceProvisioning.createWorkspaceForDirectory(
      input.cwd,
      resolveFirstAgentPromptTitle(input.firstAgentContext),
    );
    workspaceAutoName.scheduleForDirectory({
      workspaceId: workspace.workspaceId,
      cwd: workspace.cwd,
      firstAgentContext: input.firstAgentContext,
    });
    await emitWorkspaceUpdatesExternal([workspace.workspaceId]);
    return workspace;
  };
  const createSchedulePaseoWorktreeExternal = async (input: {
    cwd: string;
    firstAgentContext: FirstAgentContext;
  }) => {
    const result = await createPaseoWorktreeForTools({
      cwd: input.cwd,
      firstAgentContext: input.firstAgentContext,
    });
    await emitWorkspaceUpdatesExternal([result.workspace.workspaceId]);
    return result;
  };
  const archiveScheduleWorkspaceExternal = async (workspaceId: string) => {
    await archiveByScope(
      {
        lifecycle: pluginRuntime,
        worktreeManagers: pluginRuntime,
        workspaceArchiveOperations,
        assertWorkspaceAutomationAllowed: (workspaceIdToCheck) =>
          assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceIdToCheck),
        isCheckoutUntrusted: (cwd) => isCheckoutUntrusted(workspaceRegistry, cwd),
        paseoHome: config.paseoHome,
        paseoWorktreesBaseRoot: config.worktreesRoot,
        github,
        workspaceGitService,
        agentManager,
        agentStorage,
        findWorkspaceIdForCwd: findWorkspaceIdForCwdExternal,
        listActiveWorkspaces: listActiveWorkspacesExternal,
        getWorkspace: (workspaceIdToGet) => workspaceRegistry.get(workspaceIdToGet),
        archiveWorkspaceRecord: (workspaceIdToArchive, archivedAt) =>
          archiveWorkspaceRecordExternal(workspaceIdToArchive, undefined, archivedAt),
        emitWorkspaceUpdatesForWorkspaceIds: emitWorkspaceUpdatesExternal,
        markWorkspaceArchiving: markWorkspaceArchivingExternal,
        clearWorkspaceArchiving: clearWorkspaceArchivingExternal,
        killTerminalsForWorkspace: (workspaceIdToKill) =>
          killTerminalsForWorkspace(
            {
              terminalManager,
              sessionLogger: logger,
            },
            workspaceIdToKill,
          ),
        stopWorkspaceSetup: (workspaceIdToStop) => workspaceSetupRuntime.stop(workspaceIdToStop),
        sessionLogger: logger,
      },
      {
        scope: { kind: "workspace", workspaceId },
        requestId: "schedule-run-finish",
      },
    );
  };
  const workflowService = new WorkflowService({
    paseoHome: config.paseoHome,
    logger,
    agentManager,
    createAgent,
    createDirectoryWorkspace: createScheduleLocalWorkspaceExternal,
    createPaseoWorktreeWorkspace: createSchedulePaseoWorktreeExternal,
    archiveWorkspace: archiveScheduleWorkspaceExternal,
    resolveAgentProjectVariables: (cwd) =>
      resolveWorkflowProjectVariables({
        cwd,
        projectRegistry,
        paseoHome: config.paseoHome,
        logger,
      }),
    assistantStore,
    teamStore,
    projectNetworkEnforcer,
  });
  await workflowService.start();
  const pluginHttpServiceManager = new PluginHttpServiceManager({
    paseoHome: config.paseoHome,
    logger,
    workflowService,
    memoryWriter: new PluginWorkflowMemoryStoreWriter(memoryStore),
  });
  const pluginAppService = new PluginAppService({
    paseoHome: config.paseoHome,
    logger,
    agentManager,
    providerSnapshotManager,
    readDaemonConfig: () => daemonConfigStore.get(),
    httpRuntime: pluginHttpServiceManager,
    resolveApp: (pluginId, appId) => pluginService.resolveAppContext(pluginId, appId),
    listHttpTargets: () => pluginService.listEnabledHttpTargets(),
  });
  await pluginService.attachAppRuntime(pluginAppService);
  pluginService.attachAppCredentialRuntime(
    new BambooBotCredentialService(bambooBotCredentialStore),
  );
  const alertTroubleshooterRecordStore = new LarkAlertTroubleshooterRecordStore(
    bambooBotCredentialResolver,
  );
  const waitForAlertTroubleshooterAgent = async (agentId: string) => {
    const result = await waitForAlertTroubleshooterAgentWithTimeout({
      agentId,
      wait: () => agentManager.waitForAgentEvent(agentId, { waitForActive: true }),
      cancel: async () => {
        await cancelAgentRunCommand({ agentManager, logger }, agentId);
      },
    });
    if (result.status === "error") {
      throw new Error(result.lastMessage ?? `排查 Agent ${agentId} 执行失败`);
    }
    return { lastMessage: result.lastMessage };
  };
  bambooTroubleshooterManager = new BambooTroubleshooterManager({
    paseoHome: config.paseoHome,
    pluginService,
    projectRegistry,
    assistantStore,
    teamStore,
    recordStore: alertTroubleshooterRecordStore,
    createAgent,
    waitForAgentCompletion: waitForAlertTroubleshooterAgent,
    continueAgent: createBambooAgentContinuation({
      agentManager,
      agentStorage,
      logger,
    }),
    cancelAgent: async (agentId) => {
      await cancelAgentRunCommand({ agentManager, logger }, agentId);
    },
    archiveAgent: async (agentId) => {
      await archiveAgentCommand({ agentManager, agentStorage, logger }, agentId);
    },
    createProjectWorkspace: async (project, title) => {
      const source = resolveProjectSourceDirectory({
        paseoHome: config.paseoHome,
        project,
      });
      const workspace = await workspaceProvisioning.createWorkspaceForDirectory(
        source.path,
        title,
        project.projectId,
      );
      await emitWorkspaceUpdatesExternal([workspace.workspaceId]);
      return workspace;
    },
    listChatMessages: async (bot, chatId, window) =>
      typeof bot === "string"
        ? larkChannelService.listChatMessages(bot, chatId, window)
        : larkChannelService.listChatMessagesWithConfig(
            (await bambooBotCredentialResolver.resolve(bot)).config,
            chatId,
            window,
          ),
    resolveCommandEnvironment: (alertConfig) =>
      bambooBotCredentialResolver.commandEnvironment(alertConfig),
    resolveTaskAuthBinding: (alertConfig) =>
      bambooBotCredentialResolver.taskAuthBinding(alertConfig),
    resolveTaskAuthProof: (alertConfig) => bambooBotCredentialResolver.taskAuthProof(alertConfig),
    originalTaskAuthBinding: async (task) =>
      originalAgentTaskBinding(task, task.agentId ? await agentStorage.get(task.agentId) : null),
    taskDiagnostics: {
      resolver: bambooBotCredentialResolver,
      network: projectNetworkEnforcer,
    },
    projectNetworkEnforcer,
    credentialResolver: bambooBotCredentialResolver,
    startBotEvents: (botConfig, handler) => larkChannelAdapter.startEvents(botConfig, handler),
    logger,
  });
  argosTroubleshooterManager = new ArgosTroubleshooterManager({
    paseoHome: config.paseoHome,
    pluginService,
    projectRegistry,
    assistantStore,
    teamStore,
    recordStore: alertTroubleshooterRecordStore,
    createAgent,
    waitForAgentCompletion: waitForAlertTroubleshooterAgent,
    continueAgent: createBambooAgentContinuation({
      agentManager,
      agentStorage,
      logger,
    }),
    cancelAgent: async (agentId) => {
      await cancelAgentRunCommand({ agentManager, logger }, agentId);
    },
    archiveAgent: async (agentId) => {
      await archiveAgentCommand({ agentManager, agentStorage, logger }, agentId);
    },
    createProjectWorkspace: async (project, title) => {
      const source = resolveProjectSourceDirectory({
        paseoHome: config.paseoHome,
        project,
      });
      const workspace = await workspaceProvisioning.createWorkspaceForDirectory(
        source.path,
        title,
        project.projectId,
      );
      await emitWorkspaceUpdatesExternal([workspace.workspaceId]);
      return workspace;
    },
    listChatMessages: async (bot, chatId, window) =>
      typeof bot === "string"
        ? larkChannelService.listChatMessages(bot, chatId, window)
        : larkChannelService.listChatMessagesWithConfig(
            (await bambooBotCredentialResolver.resolve(bot)).config,
            chatId,
            window,
          ),
    resolveCommandEnvironment: (alertConfig) =>
      bambooBotCredentialResolver.commandEnvironment(alertConfig),
    resolveTaskAuthBinding: (alertConfig) =>
      bambooBotCredentialResolver.taskAuthBinding(alertConfig),
    resolveTaskAuthProof: (alertConfig) => bambooBotCredentialResolver.taskAuthProof(alertConfig),
    originalTaskAuthBinding: async (task) =>
      originalAgentTaskBinding(task, task.agentId ? await agentStorage.get(task.agentId) : null),
    taskDiagnostics: {
      resolver: bambooBotCredentialResolver,
      network: projectNetworkEnforcer,
    },
    projectNetworkEnforcer,
    logger,
  });
  pluginService.attachAlertTroubleshooterRuntime({
    inspectTask: ({ pluginId, appId, projectId, taskId, validateResource }) => {
      if (
        pluginId === "bamboo-reconciliation-troubleshooter" &&
        appId === "bamboo-troubleshooter-console"
      )
        return bambooTroubleshooterManager!.inspectTask(projectId, taskId, validateResource);
      if (pluginId === "argos-alert-troubleshooter" && appId === "argos-troubleshooter-console")
        return argosTroubleshooterManager!.inspectTask(projectId, taskId, validateResource);
      throw new Error("不支持的任务授权诊断插件");
    },
    enqueueRecord: ({ pluginId, appId, projectId, uniqueId, resultId }) => {
      if (
        pluginId === "bamboo-reconciliation-troubleshooter" &&
        appId === "bamboo-troubleshooter-console"
      ) {
        return resultId
          ? bambooTroubleshooterManager!.enqueueResultId(projectId, resultId)
          : bambooTroubleshooterManager!.enqueueRecord(projectId, uniqueId ?? "");
      }
      if (pluginId === "argos-alert-troubleshooter" && appId === "argos-troubleshooter-console") {
        if (resultId) throw new Error("Argos 自动排查不支持按 Bamboo result_id 调试");
        return argosTroubleshooterManager!.enqueueRecord(projectId, uniqueId ?? "");
      }
      throw new Error(`不支持的自动排查插件：${pluginId}/${appId}`);
    },
    scanNow: ({ pluginId, appId, projectId, lookbackMinutes, excludeRecentMinutes }) => {
      const range = { lookbackMinutes, excludeRecentMinutes };
      if (
        pluginId === "bamboo-reconciliation-troubleshooter" &&
        appId === "bamboo-troubleshooter-console"
      ) {
        return bambooTroubleshooterManager!.scanNow(projectId, range);
      }
      if (pluginId === "argos-alert-troubleshooter" && appId === "argos-troubleshooter-console") {
        return argosTroubleshooterManager!.scanNow(projectId, range);
      }
      throw new Error(`不支持的自动排查插件：${pluginId}/${appId}`);
    },
    listTasks: ({ pluginId, appId, projectId }) => {
      if (
        pluginId === "bamboo-reconciliation-troubleshooter" &&
        appId === "bamboo-troubleshooter-console"
      ) {
        return bambooTroubleshooterManager!.listTasks(projectId);
      }
      if (pluginId === "argos-alert-troubleshooter" && appId === "argos-troubleshooter-console") {
        return argosTroubleshooterManager!.listTasks(projectId);
      }
      throw new Error(`不支持的自动排查插件：${pluginId}/${appId}`);
    },
    pauseTasks: ({ pluginId, appId, projectId, taskIds }) => {
      if (
        pluginId === "bamboo-reconciliation-troubleshooter" &&
        appId === "bamboo-troubleshooter-console"
      ) {
        return bambooTroubleshooterManager!.pauseTasks(projectId, taskIds);
      }
      if (pluginId === "argos-alert-troubleshooter" && appId === "argos-troubleshooter-console") {
        return argosTroubleshooterManager!.pauseTasks(projectId, taskIds);
      }
      throw new Error(`不支持的自动排查插件：${pluginId}/${appId}`);
    },
    deleteTasks: ({ pluginId, appId, projectId, taskIds }) => {
      if (
        pluginId === "bamboo-reconciliation-troubleshooter" &&
        appId === "bamboo-troubleshooter-console"
      ) {
        return bambooTroubleshooterManager!.deleteTasks(projectId, taskIds);
      }
      if (pluginId === "argos-alert-troubleshooter" && appId === "argos-troubleshooter-console") {
        return argosTroubleshooterManager!.deleteTasks(projectId, taskIds);
      }
      throw new Error(`不支持的自动排查插件：${pluginId}/${appId}`);
    },
  });
  const scheduleService = new ScheduleService({
    modelRouting: new LarkModelRouting(
      agentManager,
      () => daemonConfigStore.get().modelScenarios ?? [],
      { resolveModelLockMaxWaitMs },
    ),
    paseoHome: config.paseoHome,
    logger,
    agentManager,
    agentStorage,
    createAgent,
    createDirectoryWorkspace: createScheduleLocalWorkspaceExternal,
    createPaseoWorktreeWorkspace: createSchedulePaseoWorktreeExternal,
    archiveWorkspace: archiveScheduleWorkspaceExternal,
    ensureBackgroundTaskProject: async (input) => {
      try {
        await ensureBackgroundTaskProjectRecord({
          paseoHome: config.paseoHome,
          projectId: input.projectId,
          displayName: input.displayName,
          projectRegistry,
          logger,
        });
      } catch (error) {
        logger.warn(
          { err: error, projectId: input.projectId },
          "Failed to recreate deleted Project for scheduled background task",
        );
      }
    },
    assistantStore,
    workflowService,
    taskLockCoordinator,
    notificationSender: createScheduleNotificationSender(
      larkChannelService,
      wecomChannelManagement,
    ),
    waitForReady: () => modelAggregatorReady,
  });
  await scheduleService.start();
  const changeRequestWatches = createChangeRequestWatches({
    router: createChangeRequestRouter({ forgeResolver }),
    backgroundWork: agentManager,
    paseoHome: config.paseoHome,
    logger,
    isActive: async (agentId) => {
      const record = await agentStorage.get(agentId);
      return record ? !record.archivedAt : Boolean(agentManager.getAgent(agentId));
    },
    messages: () => {
      if (!wsServer) throw new Error("Daemon is not accepting agent messages");
      return wsServer.agentMessages;
    },
  });
  let idleAgentCollectionStopped = false;
  let inFlightIdleAgentCollection: Promise<void> | null = null;
  const collectIdleAgentRuntimes = async () => {
    const protectedAgentIds = await scheduleService.listActiveAgentTargetIds();
    for (const agent of agentManager.listAgents({ includeInternal: true })) {
      if (isWorkbenchCompanionProtected(agent)) protectedAgentIds.add(agent.id);
    }
    if (idleAgentCollectionStopped) return;
    const cutoff = new Date(Date.now() - IDLE_AGENT_RUNTIME_TTL_MS);
    const result = await agentManager.collectIdleAgents({
      cutoff,
      protectedAgentIds,
    });
    for (const collected of result.collected) {
      logger.info(collected, "Collected idle agent runtime");
    }
    for (const failure of result.failures) {
      const { error, ...context } = failure;
      logger.warn({ ...context, err: error }, "Failed to collect idle agent runtime");
    }
  };
  const runIdleAgentCollection = () => {
    if (idleAgentCollectionStopped || inFlightIdleAgentCollection) {
      return;
    }
    const collection = collectIdleAgentRuntimes()
      .catch((error) => {
        logger.warn({ err: error }, "Idle agent runtime sweep failed");
      })
      .finally(() => {
        if (inFlightIdleAgentCollection === collection) {
          inFlightIdleAgentCollection = null;
        }
      });
    inFlightIdleAgentCollection = collection;
  };
  const idleAgentCollectionTimer = setInterval(
    runIdleAgentCollection,
    IDLE_AGENT_RUNTIME_SWEEP_INTERVAL_MS,
  );
  idleAgentCollectionTimer.unref();
  agentManager.setAgentArchivedCallback(async (agentId) => {
    await wsServer?.agentMessages
      .clearRecipient(agentId)
      .catch((err) => logger.warn({ err, agentId }, "Could not clear archived agent's queue"));
    wsServer?.agentQueue.evict({ agentId });
    await changeRequestWatches
      .archive(agentId)
      .catch((err) =>
        logger.warn({ err, agentId }, "Could not remove archived agent's change request watches"),
      );
    try {
      await scheduleService.completeForAgent(agentId);
    } catch (error) {
      logger.warn({ err: error, agentId }, "Failed to complete schedules for archived agent");
    }
  });
  logger.info({ elapsed: elapsed() }, "Schedule service initialized");
  logger.info({ elapsed: elapsed() }, "Loading persisted agent registry");
  const persistedRecords = await agentStorage.listAll();
  logger.info(
    { elapsed: elapsed() },
    `Agent registry loaded (${persistedRecords.length} record${
      persistedRecords.length === 1 ? "" : "s"
    }); agents will initialize on demand`,
  );
  logger.info(
    "Voice mode configured for agent-scoped resume flow (no dedicated voice assistant provider)",
  );
  logger.info({ elapsed: elapsed() }, "Preparing voice and MCP runtime");

  const finishSubscriptions = createFinishSubscriptions({
    store: createJsonFinishSubscriptionStore(config.paseoHome),
    serverId,
    logger,
    messages: () => {
      if (!wsServer) throw new Error("Daemon is not accepting agent messages");
      return wsServer.agentMessages;
    },
    callerIsActive: async (agentId) => {
      const record = await agentStorage.get(agentId);
      return record ? !record.archivedAt : Boolean(agentManager.getAgent(agentId));
    },
    ...createFinishObservation({
      agentManager,
      agentStorage,
      waitForResume: restartRecovery.waitForResume,
      serverId,
      logger,
      messages: () => {
        if (!wsServer) throw new Error("Daemon is not accepting agent messages");
        return wsServer.agentMessages;
      },
      hosts: () => {
        if (!wsServer) throw new Error("Daemon is not accepting host operations");
        return wsServer.toolHosts();
      },
    }),
  });
  function connectAgentMessageLifecycle(
    agentMessages: AgentMessageDelivery,
    agentQueue: AgentQueueBackend,
  ): void {
    agentManager.subscribe(
      (event) => {
        if (event.type !== "agent_removed") return;
        void agentMessages
          .clearRecipient(event.agentId)
          .catch((err) =>
            logger.warn({ err, agentId: event.agentId }, "Could not clear deleted agent's queue"),
          );
        agentQueue.evict({ agentId: event.agentId });
      },
      { replayState: false, includeInternal: true },
    );
    agentMessages.onWithdrawn(({ id }) => finishSubscriptions.withdraw(id));
  }
  const idleRuntimeCleanup = createIdleRuntimeCleanup({
    enabled: daemonConfigStore.get().idleRuntimeCleanup !== false,
    runtimes: () => agentManager.getRuntimeCleanupCandidates(),
    isProtected: (agentId) =>
      isWorkbenchCompanionProtected(agentManager.getAgent(agentId)) ||
      finishSubscriptions.hasPendingForCaller(agentId) ||
      (wsServer?.agentMessages.hasPending(agentId) ?? false),
    logger,
  });
  const protectedFromProjectArchive = (agentId: string) =>
    isWorkbenchCompanionProtected(agentManager.getAgent(agentId)) ||
    finishSubscriptions.hasPendingForCaller(agentId) ||
    (wsServer?.agentMessages.hasPending(agentId) ?? false) ||
    larkChannelService.isProjectAutoArchiveProtected(agentId);
  projectAutoArchiveService = createProjectAutoArchive({
    records: async () => {
      await agentStorage.flush();
      return agentStorage.listActive();
    },
    projectFor: async (record) => {
      if (!record.workspaceId) return null;
      const workspace = await workspaceRegistry.get(record.workspaceId);
      if (!workspace || workspace.archivedAt) return null;
      const project = await projectRegistry.get(workspace.projectId);
      return project && !project.archivedAt ? project.projectId : null;
    },
    readPolicy: async (projectId, record) => {
      const current = await agentStorage.get(record.id);
      if (!current) return { enabled: false, days: 1 };
      if (isWorkbenchCompanionProtected(current)) return { enabled: false, days: 1 };
      if (current.background && !larkChannelService.isTaskBackgroundEligible(current))
        return { enabled: false, days: 1 };
      const taskPolicy = larkChannelService.resolveTaskRetentionPolicy(current, projectId);
      if (taskPolicy) return taskPolicy;
      const policy = await projectArchiveSettings.read(projectId);
      return {
        ...policy,
        enabled: policy.enabled && !projectArchiveSettings.isSaving(projectId),
        source: `project:${projectId}`,
      };
    },
    isProtected: protectedFromProjectArchive,
    isTaskBackgroundEligible: (record) => larkChannelService.isTaskBackgroundEligible(record),
    archive: (record, revalidate) =>
      agentManager.archiveAgentIfUnchanged(
        record,
        revalidate,
        larkChannelService.isTaskBackgroundEligible(record),
      ),
    remove: (record, revalidate) =>
      agentManager.deleteAgentIfUnchanged(
        record,
        revalidate,
        () => removeProjectAgentRecordFiles(config.paseoHome, record.id),
        larkChannelService.isTaskBackgroundEligible(record),
      ),
    afterArchive: (record, revalidate) =>
      larkChannelService.archiveProjectTaskWorkspace(record, revalidate),
    logger,
  });
  const unsubscribeProjectArchiveAgents = agentManager.subscribe(
    (event) => {
      if (
        event.type === "agent_state" &&
        event.agent.lifecycle === "idle" &&
        event.agent.lastTurnOutcome === "completed"
      )
        projectAutoArchiveService?.requestSweep();
    },
    { replayState: false, includeInternal: false },
  );
  const unsubscribeProjectArchiveConfig = subscribeProjectArchiveChanges(
    config.paseoHome,
    (projectId) => {
      void projectArchiveSettings
        .read(projectId)
        .then(() => {
          larkChannelService.emitProjectArchiveSettingsChanged();
          projectAutoArchiveService?.requestSweep();
          return undefined;
        })
        .catch((err) =>
          logger.warn({ err, projectId }, "Could not refresh Project archive policy"),
        );
    },
  );
  const unsubscribeIdleRuntimeCleanup = connectIdleRuntimeCleanupConfig(
    daemonConfigStore,
    idleRuntimeCleanup,
  );
  const createAgentToolHostDependencies = (
    runtime: PaseoToolRuntimeContext,
  ): PaseoToolHostDependencies => ({
    changeRequestWatches,
    finishSubscriptions: () => finishSubscriptions,
    agentMessages: () => {
      if (!wsServer) throw new Error("Daemon is not accepting agent messages");
      return wsServer.agentMessages;
    },
    serverId,
    hosts: () => {
      if (!wsServer) throw new Error("Daemon is not accepting host operations");
      return wsServer.toolHosts();
    },
    agentManager,
    agentStorage,
    terminalManager,
    getDaemonTcpPort: () => (boundListenTarget?.type === "tcp" ? boundListenTarget.port : null),
    scheduleService,
    workflowService,
    providerSnapshotManager,
    daemonConfigStore,
    github,
    workspaceGitService,
    findWorkspaceIdForCwd: findWorkspaceIdForCwdExternal,
    listActiveWorkspaces: listActiveWorkspacesExternal,
    archiveWorkspaceRecord: (workspaceId, archivedAt) =>
      archiveWorkspaceRecordExternal(workspaceId, undefined, archivedAt),
    emitWorkspaceUpdatesForWorkspaceIds: emitWorkspaceUpdatesExternal,
    workspaceRegistry,
    projectRegistry,
    createDirectoryWorkspace: async (cwd, title, projectId) => {
      const workspace = await workspaceProvisioning.createWorkspaceForDirectory(
        cwd,
        title,
        projectId,
      );
      await emitWorkspaceUpdatesExternal([workspace.workspaceId]);
      return workspace;
    },
    workspaceScripts: createWorkspaceScriptsService({
      scriptRuntimeStore,
      terminalManager,
      tunnelManager,
      workspaceRegistry,
      workspaceRuntimeStore,
      getDaemonTcpHost: () => (boundListenTarget?.type === "tcp" ? boundListenTarget.host : null),
      resolveScriptHealth: (workspaceId, scriptName) =>
        scriptHealthMonitor.getHealthForScript(workspaceId, scriptName),
      assertAutomationAllowed: (workspaceId) =>
        assertWorkspaceAutomationAllowedForWorkspace(workspaceRegistry, workspaceId),
      logger,
      // MCP operations do not belong to one WebSocket session, so lifecycle
      // status updates fan out to every connected client.
      emit: (message) => wsServer?.broadcast(wrapSessionMessage(message)),
      publishStatusUpdate: (message) => wsServer?.broadcast(wrapSessionMessage(message)),
      spawnWorkspaceScript,
      getGlobalServicePorts: async () =>
        loadPersistedConfig(config.paseoHome).worktrees?.servicePorts,
    }),
    markWorkspaceArchiving: markWorkspaceArchivingExternal,
    clearWorkspaceArchiving: clearWorkspaceArchivingExternal,
    ensureWorkspaceForCreate: createAgentCommandDependencies.ensureWorkspaceForCreate,
    createPaseoWorktree: createAgentCommandDependencies.createPaseoWorktree,
    browserToolsEnabled: browserToolsPolicy.isEnabled(),
    toolsConfig: getCurrentToolsConfig(),
    paseoToolPolicy:
      runtime.paseoToolPolicy ??
      (runtime.callerAgentId ? agentManager.getPaseoToolPolicy(runtime.callerAgentId) : undefined),
    isManagedEgressEnabled: () => daemonConfigStore.get().externalProxy.enabled,
    browserToolsBroker,
    assistantStore,
    teamStore,
    leaderService,
    pluginProjectService: pluginService,
    projectCallAuthorizer,
    larkPersonalTools: larkPersonalAccess.tools,
    paseoHome: config.paseoHome,
    worktreesRoot: config.worktreesRoot,
    callerAgentId: runtime.callerAgentId,
    enableVoiceTools: runtime.enableVoiceTools,
    voiceOnly: runtime.voiceOnly,
    resolveSpeakHandler: (agentId) => wsServer?.resolveVoiceSpeakHandler(agentId) ?? null,
    resolveCallerContext: (agentId) => wsServer?.resolveVoiceCallerContext(agentId) ?? null,
    logger,
  });
  const createAgentToolCatalog = (runtime: PaseoToolRuntimeContext) =>
    createPaseoToolCatalog(createAgentToolHostDependencies(runtime));
  const getCurrentToolsConfig = () => resolveDaemonToolsFromMutableConfig(daemonConfigStore.get());
  let mcpEnabled = startupOptions.mcpEnabled;
  const setAgentProviderToolsEnabled = (enabled: boolean) => {
    agentProviderRuntime.setPaseoToolCatalogFactory(
      enabled ? () => createPaseoAgentToolManifest(createAgentToolHostDependencies({})) : null,
    );
  };
  agentManager.setPaseoToolCatalogFactory(createAgentToolCatalog);
  const initialInject = mcpEnabled && getCurrentToolsConfig().enabled;
  agentManager.setPaseoToolsEnabled(initialInject);
  setAgentProviderToolsEnabled(initialInject);

  {
    const agentMcpRoute = "/mcp/agents";

    const createAgentMcpSession = async (callerAgentId?: string, voiceOnly?: boolean) => {
      if (callerAgentId && !voiceOnly) {
        await agentManager.refreshPluginTools(callerAgentId);
      }
      const agentMcpServer = await createAgentMcpServer(
        createAgentToolHostDependencies({ callerAgentId, voiceOnly }),
      );

      // Stateless mode: each HTTP request builds a fresh server + transport that is
      // torn down when the response closes, so no per-session state is retained between
      // requests. The agent control plane only lists and calls tools, neither of which
      // needs cross-request state, so sessions would only pin memory for the life of the
      // daemon (agents that exit without a clean DELETE never get reaped).
      const handler = createMcpHandler(() => agentMcpServer, {
        legacy: "stateless",
        onerror: (err: Error) => {
          logger.error({ err }, "Agent MCP transport error");
        },
      });
      return { handler };
    };

    const runAgentMcpRequest = async (
      req: express.Request,
      res: express.Response,
    ): Promise<void> => {
      const callerAgentIdRaw = req.query.callerAgentId;
      let callerAgentId: string | undefined;
      if (typeof callerAgentIdRaw === "string") {
        callerAgentId = callerAgentIdRaw;
      } else if (Array.isArray(callerAgentIdRaw) && typeof callerAgentIdRaw[0] === "string") {
        callerAgentId = callerAgentIdRaw[0];
      }
      const voiceActive = Boolean(callerAgentId && hasActiveVoiceTools(callerAgentId));
      if (!mcpEnabled && !(voiceActive && isLoopbackRemoteAddress(req.socket.remoteAddress))) {
        res.status(404).json({ error: "Agent MCP endpoint disabled" });
        return;
      }
      // This route is exempt from the global daemon-password middleware, so it
      // authenticates here using the injected capability token (or a valid
      // daemon password). Without this, a password-protected daemon would be
      // wide open on its agent control plane.
      if (
        !(await isAgentMcpRequestAuthorized({
          password: resolveDaemonPasswordHash(auth),
          verifyPassword: auth.verifyPassword,
          capabilityToken: agentMcpAuthToken,
          authorizationHeader: req.header("authorization"),
        }))
      ) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      if (config.mcpDebug) {
        logger.debug(
          {
            method: req.method,
            url: req.originalUrl,
            sessionId: req.header("mcp-session-id"),
            authorization: req.header("authorization") ? REDACTED_LOG_VALUE : undefined,
            body: summarizeAgentMcpDebugBody(req.body),
          },
          "Agent MCP request",
        );
      }
      try {
        // Stateless: GET (standalone SSE) and DELETE (session termination) have no
        // meaning without sessions. The MCP client tolerates 405 on the GET stream
        // and never issues a DELETE because it is never handed a session id.
        if (req.method !== "POST") {
          res.status(405).json({
            jsonrpc: "2.0",
            error: {
              code: -32000,
              message: "Method not allowed",
            },
            id: null,
          });
          return;
        }
        const policy = callerAgentId ? agentManager.getPaseoToolPolicy(callerAgentId) : undefined;
        const generalPaseoToolsEnabled =
          mcpEnabled && agentManager.isPaseoToolsEnabled() && isPaseoToolPolicyEnabled(policy);
        const { handler } = await createAgentMcpSession(
          callerAgentId,
          voiceActive && !generalPaseoToolsEnabled,
        );
        try {
          await toNodeHandler(handler)(
            req as unknown as IncomingMessage,
            res as unknown as ServerResponse,
            req.body,
          );
        } finally {
          await handler.close();
        }
      } catch (err) {
        logger.error({ err }, "Failed to handle Agent MCP request");
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: "2.0",
            error: {
              code: -32603,
              message: "Internal MCP server error",
            },
            id: null,
          });
        }
      }
    };

    const handleAgentMcpRequest: express.RequestHandler = (req, res) => {
      void runAgentMcpRequest(req, res);
    };

    app.post(agentMcpRoute, handleAgentMcpRequest);
    app.get(agentMcpRoute, handleAgentMcpRequest);
    app.delete(agentMcpRoute, handleAgentMcpRequest);
    logger.info({ route: agentMcpRoute }, "Agent MCP server mounted on main app");
    loopbackAgentEndpoint = createLoopbackAgentEndpoint({
      handleAgentMcpRequest,
      handleTerminalActivityRequest: createTerminalActivityRouteHandler(terminalManager),
    });
  }

  logger.info({ elapsed: elapsed() }, "Speech service created");

  logger.info({ elapsed: elapsed() }, "Bootstrap complete, ready to start listening");

  const start = async () => {
    let mainStarted = false;
    try {
      let machineKindTimeout: ReturnType<typeof setTimeout> | null = null;
      const [nextLocalCredential] = await Promise.all([
        writeLocalCredential(config.paseoHome),
        Promise.race([
          hostMachineKindReady,
          new Promise<void>((resolve) => {
            machineKindTimeout = setTimeout(resolve, 150);
            machineKindTimeout.unref();
          }),
        ]).finally(() => {
          if (machineKindTimeout) clearTimeout(machineKindTimeout);
        }),
      ]);
      localCredential = nextLocalCredential;
      if (serviceProxyListenTarget) {
        const boundServiceProxyTarget = await serviceProxy.startStandalone({
          listenTarget: serviceProxyListenTarget,
        });
        serviceProxyListenTarget = boundServiceProxyTarget;
        logger.info(
          {
            listen: formatListenTarget(serviceProxyListenTarget),
            publicBaseUrl: serviceProxyPublicBaseUrl,
            elapsed: elapsed(),
          },
          "Service proxy listening",
        );
      }

      // Start main HTTP server
      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          httpServer.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          httpServer.off("error", onError);
          mainStarted = true;
          const logAndResolve = async () => {
            boundListenTarget = resolveBoundListenTarget(listenTarget, httpServer);
            if (boundListenTarget.type === "tcp") {
              taskLockOwnPorts.add(boundListenTarget.port);
            }
            if (!loopbackAgentEndpoint)
              throw new Error("Loopback agent endpoint was not initialized");
            await loopbackAgentEndpoint.start(boundListenTarget);
            const mcpBaseUrl = loopbackAgentEndpoint.getMcpBaseUrl();
            agentManager.setMcpBaseUrl(mcpBaseUrl);
            const syncAgentToolsState = () => {
              const inject = mcpEnabled && getCurrentToolsConfig().enabled;
              agentManager.setPaseoToolsEnabled(inject);
              setAgentProviderToolsEnabled(inject);
            };
            syncAgentToolsState();
            daemonConfigStore.onFieldChange("mcp.enabled", (value) => {
              mcpEnabled = value !== false;
              syncAgentToolsState();
            });
            daemonConfigStore.onFieldChange("tools", syncAgentToolsState);
            daemonConfigStore.onFieldChange("mcp.injectIntoAgents", syncAgentToolsState);
            daemonConfigStore.onFieldChange("browserTools.enabled", syncAgentToolsState);
            daemonConfigStore.onFieldChange("appendSystemPrompt", (value) => {
              agentManager.setAppendSystemPrompt(typeof value === "string" ? value : "");
            });
            await pluginService.attachHttpRuntime(pluginHttpServiceManager);

            if (boundListenTarget.type === "tcp") {
              logger.info(
                {
                  host: boundListenTarget.host,
                  port: boundListenTarget.port,
                  authRequired: !!config.auth?.password,
                  elapsed: elapsed(),
                },
                `Server listening on http://${boundListenTarget.host}:${boundListenTarget.port}`,
              );
            } else {
              logger.info(
                {
                  path: boundListenTarget.path,
                  authRequired: !!config.auth?.password,
                  elapsed: elapsed(),
                },
                `Server listening on ${boundListenTarget.path}`,
              );
            }
            if (config.auth?.password) {
              logger.info("Daemon password authentication enabled");
            }

            const sessionModelRouting = new LarkModelRouting(
              agentManager,
              () => daemonConfigStore.get().modelScenarios ?? [],
              {
                inferRoute: (agent) =>
                  inferModelScenarioRoute(agent, daemonConfigStore.get().modelScenarios ?? []),
                resolveModelLockMaxWaitMs,
              },
            );
            wsServer = new VoiceAssistantWebSocketServer(
              httpServer,
              logger,
              serverId,
              sessionModelRouting.manager,
              agentStorage,
              downloadTokenStore,
              config.paseoHome,
              daemonConfigStore,
              mcpBaseUrl,
              {
                getAllowedOrigins: () => allowedOrigins,
                getHostnames: () => configuredHostnames,
                daemonStatusRpc: dependencies.serverFeatureOverrides?.daemonStatusRpc,
                relayConfig: dependencies.serverFeatureOverrides?.relayConfig,
                projectExternalProxy:
                  dependencies.serverFeatureOverrides?.projectExternalProxy ??
                  externalProxyCapability.available,
                projectHttpsInspection: mitm !== undefined,
                browserProxyLeases,
                startPaused: true,
              },
              workspaceAutoName,
              workspaceRuntimeStore,
              auth,
              speechService,
              terminalManager,
              {
                finalTimeoutMs: config.dictationFinalTimeoutMs,
              },
              daemonVersion,
              (intent) => {
                try {
                  config.onLifecycleIntent?.(intent);
                } catch (error) {
                  logger.error({ err: error, intent }, "Failed to handle daemon lifecycle intent");
                }
              },
              projectRegistry,
              workspaceRegistry,
              scheduleService,
              checkoutDiffManager,
              scriptRuntimeStore,
              handleBranchChange,
              () => (boundListenTarget?.type === "tcp" ? boundListenTarget.port : null),
              () => (boundListenTarget?.type === "tcp" ? boundListenTarget.host : null),
              (workspaceId, scriptName) =>
                scriptHealthMonitor.getHealthForScript(workspaceId, scriptName),
              workspaceGitService,
              github,
              config.pushNotificationSender,
              providerSnapshotManager,
              daemonRuntimeConfig,
              browserToolsBroker,
              hubRelationships,
              larkChannelService,
              wecomChannelStore,
              assistantStore,
              teamStore,
              mcpStore,
              skillStore,
              pluginService,
              daemonKeyPair.keyPair,
              workflowService,
              loopService,
              memoryService,
              workspaceSetupRuntime,
              cloudDocumentCacheService,
              orchestrationSkills,
              workspaceLabelService,
              pluginRuntime,
              workspaceArchiveOperations,
              config.pushNotifications,
              tunnelManager,
              agentMessageQueueStore,
              miniappContactStore,
              wecomChannelService,
              wecomChannelManagement,
              personaParity,
            );
            unregisterUsageLedger = registerUsageLedger(wsServer, invocationUsage.ledger);
            unregisterModelApiRuntime = registerModelApiRuntime(wsServer, modelApiManager);
            unregisterExecutionProfileRuntime = registerExecutionProfileRuntime(wsServer, {
              paseoHome: config.paseoHome,
            });
            unregisterExternalSessionRuntime = registerExternalSessionRuntime(wsServer, {
              manager: externalSessionManager,
              adapter: externalSessionAdapter,
            });
            pluginService.bindPaseoSessionHost(wsServer);
            connectAgentMessageLifecycle(wsServer.agentMessages, wsServer.agentQueue);
            await wsServer.agentMessages.start({
              waitForResume: async (agentId) => {
                await modelAggregatorReady;
                await restartRecovery.waitForResume(agentId, new AbortController().signal);
              },
            });
            void modelAggregatorReady.then(() => {
              restartRecovery.resumePending();
              return undefined;
            });
            await finishSubscriptions.start();
            await changeRequestWatches.start();
            await listeners.apply(config.listen);
            await pluginService.start();
            providerSnapshotManager.settlePluginProviders();
            wsServer.beginAcceptingConnections();
            await wsServer.startLanDirectListener();
            await hubRelationships.start();

            daemonRuntimeConfig.listen = formatListenTarget(boundListenTarget ?? listenTarget);
            daemonRuntimeConfig.appBaseUrl = appBaseUrl;
            disposeRelayConfigListener = daemonConfigStore.onFieldChange("relay", (value) => {
              scheduleRelayReconcile(value as MutableDaemonConfig["relay"]);
            });
            scheduleRelayReconcile(daemonConfigStore.get().relay);
          };

          logAndResolve().then(resolve, reject);
        };
        httpServer.once("error", onError);
        httpServer.once("listening", onListening);

        if (listenTarget.type === "tcp") {
          httpServer.listen(listenTarget.port, listenTarget.host);
        } else {
          if (listenTarget.type === "socket" && existsSync(listenTarget.path)) {
            unlinkSync(listenTarget.path);
          }
          httpServer.listen(listenTarget.path);
        }
      });

      // Start speech service after listening so synchronous Sherpa native
      // model loading doesn't block the server from accepting connections.
      speechService.start();
      scriptHealthMonitor.start();
      await larkChannelService.start({ aggregatorUpgrade: await modelAggregatorRestart });
      await larkPersonalAccess.start();
      await wecomChannelManagement.initialize();
      projectAutoArchiveService.start();
      await projectLarkContextService.start();
      bambooTroubleshooterManager.start();
      argosTroubleshooterManager.start();
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      const cleanup = async (label: string, run: () => unknown) => {
        try {
          await run();
        } catch (cleanupError) {
          cleanupErrors.push(new Error(label, { cause: cleanupError }));
        }
      };
      // A failed start owns the assembled resources too; one release must not block the rest.
      localCredential = null;
      await cleanup("freeze websocket ingress", () => wsServer?.prepareForShutdown());
      await cleanup("freeze agent registration", () => agentManager.prepareForShutdown());
      unsubscribeProjectArchiveAgents();
      unsubscribeProjectArchiveConfig();
      await cleanup("close Project auto archive", () => projectAutoArchiveService?.close());
      clearInterval(idleAgentCollectionTimer);
      await cleanup("finish idle agent collection", () => inFlightIdleAgentCollection);
      await cleanup("unsubscribe idle runtime config", unsubscribeIdleRuntimeCleanup);
      await cleanup("close idle runtime cleanup", () => idleRuntimeCleanup.close());
      await cleanup("close change request watches", () => changeRequestWatches.close());
      await cleanup("close finish subscriptions", () => finishSubscriptions.close());
      await cleanup("close agent message dispatches", () =>
        withTimeout({
          promise: wsServer?.agentMessages.close() ?? Promise.resolve(),
          timeoutMs: 5_000,
          label: "finish failed-start agent message dispatches",
        }),
      );
      await cleanup("delete local credential", () => deleteLocalCredential(config.paseoHome));
      await cleanup("unsubscribe plugin providers", unsubscribePluginProviders);
      await cleanup("unsubscribe observed usage", unsubscribeObservedUsage);
      await cleanup("unsubscribe service tunnel status", unsubscribeServiceTunnelStatus);
      await cleanup("stop listeners", () => listeners.stop());
      await cleanup("dispose memory workspace index", () => memoryWorkspaceProjectIndex.dispose());
      await cleanup("stop leader service", () => leaderService.stop());
      await cleanup("stop memory service", () => memoryService.stop());
      clearInterval(personaPoll);
      personaChannelPermissions.close();
      personaActions.close();
      await cleanup("stop persona runtime", () => personaParity.close());
      await cleanup("stop hub relationships", () => hubRelationships.stop());
      await cleanup("stop project index", () => projectIndexService.stop());
      await cleanup("dispose workspace reconciliation", () => workspaceReconciliation.dispose());
      await cleanup(
        "unsubscribe workspace archive lifecycle",
        unsubscribeWorkspaceArchiveLifecycle,
      );
      await cleanup("stop Argos manager", () => argosTroubleshooterManager?.stop());
      await cleanup("stop Bamboo manager", () => bambooTroubleshooterManager?.stop());
      await cleanup("stop project Lark context", () => projectLarkContextService.stop());
      await cleanup("stop personal Lark agent tools", () => larkPersonalAccess.close());
      await cleanup("stop Lark channel", () => larkChannelService.stop());
      await cleanup("stop WeCom channel", () => wecomChannelManagement.stop());
      await cleanup("stop script health monitor", () => scriptHealthMonitor.stop());
      await cleanup("close agents", () => closeAllAgents(logger, agentManager));
      await cleanup("stop invocation usage", () => invocationUsage.stop());
      await cleanup("detach agent storage persistence", detachAgentStoragePersistence);
      await cleanup("flush agent storage", () => agentStorage.flush());
      await cleanup("shutdown agent providers", () => agentProviderRuntime.shutdown());
      await cleanup("close service tunnels", () => tunnelManager.closeAll());
      await cleanup("detach terminal worker", () =>
        terminalWorker.detach({ afterPendingRequests: true }),
      );
      await cleanup("stop speech service", () => speechService.stop());
      await cleanup("stop plugins", () => pluginService.stopAllPlugins());
      await cleanup("stop plugin HTTP services", () => pluginHttpServiceManager.stop());
      await cleanup("detach project HTTP policy", detachProjectHttpPolicyListener);
      await cleanup("stop project egress proxy", () => projectEgressProxyServer.stop());
      await cleanup("stop workflows", () => workflowService.stop());
      await cleanup("stop schedules", () => scheduleService.stop());
      relayReconcileStopped = true;
      await cleanup("unsubscribe relay config", () => disposeRelayConfigListener?.());
      disposeRelayConfigListener = null;
      relayReconcileGeneration += 1;
      await cleanup("finish relay reconciliation", () => relayReconcileQueue);
      for (const controller of relayTransports.values()) {
        await cleanup("stop relay transport", () => controller.stop());
      }
      relayTransports.clear();
      await cleanup("stop local relay", () => localRelayServer?.stop());
      localRelayServer = null;
      await cleanup("close websocket server", () => wsServer?.close());
      await cleanup("dispose forge resolver", () => forgeResolver.dispose());
      await cleanup("stop loopback agent endpoint", () => loopbackAgentEndpoint?.stop());
      await cleanup("stop standalone service proxy", () => serviceProxy.stopStandalone());
      if (mainStarted) {
        await cleanup("close HTTP server", async () => {
          httpServer.closeAllConnections();
          await new Promise<void>((resolve) => httpServer.close(() => resolve()));
          if (listenTarget.type === "socket" && existsSync(listenTarget.path)) {
            unlinkSync(listenTarget.path);
          }
        });
      }
      await cleanup("close timeline", () => timeline.close());
      await cleanup("close database", () => database.close());
      if (cleanupErrors.length > 0) {
        logger.warn(
          {
            err: new AggregateError(cleanupErrors, "Failed-start cleanup errors"),
          },
          "Failed-start cleanup encountered errors",
        );
      }
      throw error;
    }
  };

  let stopPromise: Promise<void> | null = null;
  const stop = (options?: { keepTerminals?: boolean }): Promise<void> => {
    if (stopPromise) return stopPromise;
    idleAgentCollectionStopped = true;
    stopPromise = stopCore(options);
    return stopPromise;
  };

  // oxlint-disable-next-line complexity
  const stopCore = async (options?: { keepTerminals?: boolean }): Promise<void> => {
    try {
      let terminalShutdownError: unknown = null;
      localCredential = null;
      await deleteLocalCredential(config.paseoHome);
      wsServer?.prepareForShutdown();
      agentManager.prepareForShutdown();
      unsubscribeProjectArchiveAgents();
      unsubscribeProjectArchiveConfig();
      await projectAutoArchiveService?.close();
      unsubscribePluginProviders();
      unsubscribeObservedUsage();
      clearInterval(idleAgentCollectionTimer);
      await inFlightIdleAgentCollection;
      unsubscribeIdleRuntimeCleanup();
      await idleRuntimeCleanup.close();
      await changeRequestWatches.close();
      await finishSubscriptions.close();
      await withTimeout({
        promise: wsServer?.agentMessages.close() ?? Promise.resolve(),
        timeoutMs: 5_000,
        label: "finish agent message dispatches",
      }).catch((error) =>
        logger.warn({ err: error }, "Agent message dispatches did not finish before shutdown"),
      );
      unsubscribeServiceTunnelStatus();
      await listeners.stop();
      memoryWorkspaceProjectIndex.dispose();
      void leaderService.stop();
      memoryService.stop();
      clearInterval(personaPoll);
      personaChannelPermissions.close();
      personaActions.close();
      await personaParity.close();
      await hubRelationships.stop();
      projectIndexService.stop();
      workspaceReconciliation.dispose();
      unsubscribeWorkspaceArchiveLifecycle();
      await argosTroubleshooterManager?.stop().catch(() => undefined);
      await bambooTroubleshooterManager?.stop().catch(() => undefined);
      await projectLarkContextService.stop().catch(() => undefined);
      await larkPersonalAccess.close().catch(() => undefined);
      await larkChannelService.stop().catch(() => undefined);
      await wecomChannelManagement.stop().catch(() => undefined);
      scriptHealthMonitor.stop();
      // Freeze both ingress and registration before taking the agent closure snapshot.
      wsServer?.prepareForShutdown();
      agentManager.prepareForShutdown();
      await restartRecovery.captureRunningAgents();
      await nativeWorkbenchRecovery
        .capture(workbenchOwnsRestartRecovery())
        .catch((error) => logger.warn({ err: error }, "Native workbench recovery capture failed"));
      await closeAllAgents(logger, agentManager);
      let shutdownFlushTimedOut = false;
      await withTimeout({
        promise: pluginRuntime.drainEvents(),
        timeoutMs: 5_000,
        label: "drain plugin lifecycle events",
      }).catch((error) => logger.warn({ err: error }, "Plugin lifecycle events did not finish"));
      await withTimeout({
        promise: agentManager.flushForShutdown(),
        timeoutMs: 5_000,
        label: "flush agent shutdown tasks",
      }).catch((error) => {
        shutdownFlushTimedOut = true;
        logger.warn({ err: error }, "Agent shutdown tasks did not finish before provider shutdown");
      });
      unregisterUsageLedger?.();
      unregisterModelApiRuntime?.();
      unregisterExecutionProfileRuntime?.();
      unregisterExternalSessionRuntime?.();
      await invocationUsage.stop();
      detachAgentStoragePersistence();
      await agentStorage.flush().catch(() => undefined);
      await agentProviderRuntime.shutdown();
      if (shutdownFlushTimedOut) {
        await withTimeout({
          promise: agentManager.flushForShutdown(),
          timeoutMs: 5_000,
          label: "flush agent shutdown tasks after provider shutdown",
        }).catch((error) =>
          logger.warn(
            { err: error },
            "Agent shutdown tasks did not finish after provider shutdown",
          ),
        );
        await agentStorage.flush().catch(() => undefined);
      }
      await withTimeout({
        promise: tunnelManager.closeAll(),
        timeoutMs: 5_000,
        label: "close active tunnels",
      }).catch((error) => logger.warn({ err: error }, "Failed to close active tunnels"));
      try {
        if (!options?.keepTerminals) await terminalWorker.closeTerminals();
        await terminalWorker.detach({ afterPendingRequests: true });
      } catch (error) {
        terminalShutdownError = error;
        logger.error({ err: error }, "Terminal shutdown failed");
      }
      // B15：daemon stop 时解除全部外部会话绑定，不 kill 原进程（外部进程非 Paseo 受管）。
      externalSessionManager.stop();
      await speechService.stop();
      await pluginService.stopAllPlugins().catch(() => undefined);
      await pluginHttpServiceManager.stop().catch(() => undefined);
      detachProjectHttpPolicyListener();
      await projectEgressProxyServer.stop().catch(() => undefined);
      await workflowService.stop().catch(() => undefined);
      await scheduleService.stop().catch(() => undefined);
      relayReconcileStopped = true;
      disposeRelayConfigListener?.();
      disposeRelayConfigListener = null;
      relayReconcileGeneration += 1;
      await relayReconcileQueue.catch(() => undefined);
      await Promise.all(
        [...relayTransports.values()].map((controller) => controller.stop().catch(() => undefined)),
      );
      relayTransports.clear();
      await localRelayServer?.stop().catch(() => undefined);
      localRelayServer = null;
      if (wsServer) {
        await wsServer.close();
      }
      forgeResolver.dispose();
      await loopbackAgentEndpoint?.stop();
      await serviceProxy.stopStandalone();
      // Force-drop remaining sockets so httpServer.close() resolves promptly.
      // We've already closed wsServer (which sent ws-layer close frames) and
      // stopped every other service, so anything still attached is a TCP
      // socket whose higher-level shutdown hasn't fully released it (e.g.
      // upgraded WS sockets in the closing handshake, or HTTP keep-alive
      // sockets in CLOSE_WAIT). closeIdleConnections() does not catch
      // upgraded sockets, so we use closeAllConnections() here.
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
      // Clean up socket files
      if (listenTarget.type === "socket" && existsSync(listenTarget.path)) {
        unlinkSync(listenTarget.path);
      }
      if (terminalShutdownError) throw terminalShutdownError;
    } finally {
      await timeline.close();
      database.close();
    }
  };

  return {
    config,
    agentManager,
    agentStorage,
    terminalManager,
    tunnelManager,
    serviceProxy,
    scriptRuntimeStore,
    browserToolsBroker,
    workflowService,
    start,
    stop,
    getListenTarget: () => boundListenTarget,
    getServerId: () => serverId,
  };
}

async function closeAllAgents(logger: Logger, agentManager: AgentManager): Promise<void> {
  const agents = agentManager.listAgents({ includeInternal: true });
  await Promise.all(
    agents.map(async (agent) => {
      try {
        await withTimeout({
          promise: agentManager.closeAgent(agent.id),
          timeoutMs: 5_000,
          label: `close agent ${agent.id}`,
        });
      } catch (err) {
        logger.error({ err, agentId: agent.id }, "Failed to close agent");
      }
    }),
  );
}

export function connectIdleRuntimeCleanupConfig(
  store: DaemonConfigStore,
  cleanup: Pick<ReturnType<typeof createIdleRuntimeCleanup>, "setEnabled">,
): () => void {
  cleanup.setEnabled(store.get().idleRuntimeCleanup !== false);
  return store.onFieldChange("idleRuntimeCleanup", (value) => cleanup.setEnabled(value !== false));
}
