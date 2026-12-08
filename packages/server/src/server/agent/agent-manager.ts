import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { recoveryNativeAckTimeout } from "./recovery-native-ack.js";
import { freezeAgentAccountingSample } from "../usage/accounting-sample-freeze.js";
import { copyAgentStreamEvent } from "./stream-metadata.js";
import {
  persistFailedInvocation,
  settleStartedProviderTurn,
} from "../usage/provider-start-failure-cleanup.js";
import { syncAgentWaitState, updateAgentWaitEvent, clearCanceledAgentWait } from "./wait-state.js";
import {
  RunLivenessTracker,
  type RunLivenessOptions,
  type RunLivenessConfig,
  type RunLivenessReminder,
} from "./run-liveness.js";
import { resolve } from "node:path";
import { stat } from "node:fs/promises";
import { QueuedInputStore } from "./queued-input-store.js";
import { QueuedInputService } from "./queued-input-service.js";
import type { QueuedInputDelivery } from "./queued-input-service.js";
import type {
  QueuedInputActor,
  QueuedInputProjection,
  QueuedInputRecord,
  QueuedInputResources,
} from "./queued-input-store.js";
import {
  AGENT_LIFECYCLE_STATUSES,
  type AgentLifecycleStatus,
} from "@getpaseo/protocol/agent-lifecycle";
import {
  getParentAgentIdFromLabels,
  hasOpenAgentTab,
  isDelegatedAgent,
  isOpenAgentTabLabel,
  PARENT_AGENT_ID_LABEL,
} from "@getpaseo/protocol/agent-labels";
import type { Logger } from "pino";
import type { ProviderOptions, ToolPolicy } from "@getpaseo/protocol/agent-types";
import { z } from "zod";
import type { TerminalManager } from "../../terminal/terminal-manager.js";

import {
  getAgentStreamEventTurnId,
  type AgentCapabilityFlags,
  type AgentClient,
  type AgentCreateSessionOptions,
  type AgentResumeSessionOptions,
  type AgentFeature,
  type AgentLaunchContext,
  type AgentSlashCommand,
  type AgentMode,
  type AgentModelDefinition,
  type AgentPermissionRequest,
  type AgentPermissionResponse,
  type AgentPermissionResult,
  type AgentPersistenceHandle,
  type AgentProviderNotice,
  type AgentPromptInput,
  type AgentProvider,
  type AgentRunOptions,
  type AgentSteerOptions,
  type AgentRunResult,
  type AgentSession,
  type AgentSessionConfig,
  type SteerResult,
  type AgentStreamEvent,
  type AgentTurnStart,
  type AgentTimelineItem,
  type AgentUsage,
  type AgentRuntimeInfo,
  type ImportedTimelineEntry,
  type ImportableProviderSession,
  type ListImportableSessionsOptions,
} from "./agent-sdk-types.js";
import { buildArchivedAgentRecord, type ArchivedStoredAgentRecord } from "./agent-archive.js";
import type { StoredAgentRecord, AgentStorage } from "./agent-storage.js";
import {
  ConfirmedRecoveryController,
  type ConfirmedRecoveryOptions,
  type RecoveryNativeInput,
  type RecoveryAction,
  type RecoveryDispatch,
  type RecoveryCheckpoint,
  type RecoveryConfirmationContext,
  type RecoveryPolicySubject,
} from "./confirmed-recovery.js";
import { recoveryModels } from "./confirmed-recovery-models.js";
import { inferWritableProjectDirectoriesFromSystemPrompt } from "./project-directory-access.js";
import { inferReadOnlyProjectDirectoriesFromSystemPrompt } from "./project-reference-directory-access.js";
import {
  readProjectDirectoryAgentConfig,
  toProjectAwareAgentSessionConfig,
  type ProjectAwareAgentSessionConfig,
} from "./project-directory-agent-config.js";
import type { AgentOwner } from "./agent-owner.js";
import {
  InMemoryAgentTimelineStore,
  type SeedAgentTimelineOptions,
} from "./agent-timeline-store.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineStore,
} from "./agent-timeline-store-types.js";
import {
  AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
  AgentStreamCoalescer,
} from "./agent-stream-coalescer.js";
import { limitAgentTimelineItemContent } from "./agent-timeline-content.js";
import {
  AgentRunState,
  type ForegroundTurnWaiter,
  type PendingForegroundRun,
} from "./agent-run-state.js";
import { invokeRewindCapability, type RewindMode } from "./rewind/rewind.js";
import { isSystemInjectedEnvelope } from "./agent-prompt.js";
import { stripInternalPaseoMcpServer, withRuntimePaseoMcpServer } from "./runtime-mcp-config.js";
import {
  mergeSharedSkillCommands,
  parseSlashInvocation,
  resolveSharedSkillInvocation,
  withSharedMcpServers,
} from "./shared-agent-resources.js";
import { resolveCreateAgentTitles } from "./create-agent-title.js";
import type { PaseoToolCatalogFactory } from "./tools/types.js";
import { composeSystemPromptParts } from "./system-prompt.js";
import {
  ProviderSubagentStore,
  type ProviderSubagentDescriptor,
  type ProviderSubagentStoreEvent,
} from "./provider-subagents/store.js";
import { shouldPublishWhileForegroundRunIsPending } from "./pending-run-event-policy.js";
import type { McpStore } from "../mcp/mcp-store.js";
import type { SkillMaterializer } from "../skill/skill-materializer.js";
import type { SkillStore } from "../skill/skill-store.js";
import {
  defaultTurnGitChangeCapture,
  type TurnGitBaseline,
  type TurnGitChangeCapture,
} from "./turn-git-change-snapshot.js";

const RELOAD_SESSION_CLOSE_TIMEOUT_MS = 3_000;
const INTERRUPT_SESSION_TIMEOUT_MS = 2_000;
const QUEUED_INPUT_MAX_COUNT = 4096;
const QUEUED_INPUT_MAX_BYTES = 32 * 1024 * 1024;
const QUEUED_INPUT_TTL_MS = 24 * 60 * 60 * 1000;
const QUEUED_INPUT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const STORED_AGENT_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

type TimeoutResult = "completed" | "timed_out";

function submittedPromptText(prompt: AgentPromptInput): string {
  if (typeof prompt === "string") {
    return prompt;
  }
  return prompt
    .flatMap((block) => (block.type === "text" && !("mimeType" in block) ? [block.text] : []))
    .join("\n")
    .trim();
}

export class AgentManagerShuttingDownError extends Error {
  constructor() {
    super("Agent manager is shutting down");
    this.name = "AgentManagerShuttingDownError";
  }
}

class UnregisteredAgentRuntimeCloseError extends Error {
  constructor(provider: AgentProvider, cause: unknown) {
    super(`Could not close an unregistered ${provider} Agent runtime`, { cause });
  }
}

export class AgentRunCancellationError extends Error {
  constructor(agentId: string, action: "reload" | "replace" | "rewind" | "stop") {
    super(
      `Cannot ${action} agent ${agentId} because its active run cancellation was not acknowledged`,
    );
    this.name = "AgentRunCancellationError";
  }
}

export type AgentRunCancellationResult =
  | { status: "not_running" }
  | { status: "settled" }
  | { status: "refused" };

interface PreparedSessionConfig {
  storedConfig: AgentSessionConfig;
  launchConfig: AgentSessionConfig;
}

interface NormalizeConfigOptions {
  resolveDefaultModel?: boolean;
  env?: Record<string, string>;
}

interface TimeoutOptions {
  operation: Promise<void>;
  timeoutMs: number;
  onLateError?: (error: unknown) => void;
}

function formatProviderList(providers: readonly string[]): string {
  return providers.length > 0 ? providers.join(", ") : "none";
}

function buildStoredAgentConfig(record: StoredAgentRecord): ProjectAwareAgentSessionConfig {
  const config: ProjectAwareAgentSessionConfig = {
    provider: record.provider,
    cwd: record.cwd,
  };
  if (!record.config) {
    return config;
  }
  if (record.config.modeId != null) config.modeId = record.config.modeId;
  if (record.config.model != null) config.model = record.config.model;
  if (record.config.thinkingOptionId != null) {
    config.thinkingOptionId = record.config.thinkingOptionId;
  }
  if (record.config.featureValues != null) {
    config.featureValues = record.config.featureValues;
  }
  const writableProjectDirectories =
    record.config.writableProjectDirectories ??
    inferWritableProjectDirectoriesFromSystemPrompt(record.config.systemPrompt);
  if (writableProjectDirectories.length > 0) {
    config.writableProjectDirectories = writableProjectDirectories;
  }
  const readOnlyProjectDirectories =
    record.config.readOnlyProjectDirectories ??
    inferReadOnlyProjectDirectoriesFromSystemPrompt(record.config.systemPrompt);
  if (readOnlyProjectDirectories.length > 0) {
    config.readOnlyProjectDirectories = readOnlyProjectDirectories;
  }
  if (record.config.providerOptions != null) {
    config.providerOptions = record.config.providerOptions;
  }
  if (record.config.toolPolicy != null) config.toolPolicy = record.config.toolPolicy;
  if (record.config.systemPrompt != null) {
    config.systemPrompt = record.config.systemPrompt;
  }
  if (record.config.mcpServers != null) config.mcpServers = record.config.mcpServers;
  return toProjectAwareAgentSessionConfig(stripInternalPaseoMcpServer(config));
}

export { AGENT_LIFECYCLE_STATUSES, type AgentLifecycleStatus };
export type {
  AgentTimelineCursor,
  AgentTimelineFetchDirection,
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineWindow,
} from "./agent-timeline-store-types.js";

export type AgentManagerEvent =
  | { type: "run_liveness_reminder"; reminder: RunLivenessReminder }
  | { type: "agent_state"; agent: ManagedAgent }
  | { type: "provider_subagent"; event: ProviderSubagentStoreEvent }
  | { type: "timeline_replacement"; agentId: string; epoch: string }
  | {
      type: "agent_stream";
      agentId: string;
      event: AgentStreamEvent;
      seq?: number;
      epoch?: string;
      timestamp?: string;
    };

export type AgentSubscriber = (event: AgentManagerEvent) => void;

export interface SubscribeOptions {
  agentId?: string;
  replayState?: boolean;
}

interface HydrateTimelineOptions {
  force?: boolean;
  broadcast?: boolean | (() => boolean);
  broadcastTimeline?: boolean;
}

export type ImportablePersistedAgentQueryOptions = ListImportableSessionsOptions & {
  /**
   * When set, only providers in this set are scanned, in addition to the
   * built-in importable allowlist + enabled + non-derived rules.
   */
  providerFilter?: Set<string>;
};

export interface ManagedImportableProviderSession extends ImportableProviderSession {
  provider: AgentProvider;
}

export type AgentAttentionCallback = (params: {
  agentId: string;
  provider: AgentProvider;
  reason: "finished" | "error" | "permission";
}) => void;

export type AgentArchivedCallback = (agentId: string) => Promise<void> | void;

export interface ProviderAvailability {
  provider: AgentProvider;
  available: boolean;
  error: string | null;
}

interface AgentManagerRescueTimeouts {
  reloadSessionCloseMs?: number;
  interruptSessionMs?: number;
}

interface ProviderEnabledFlag {
  enabled: boolean;
  derivedFromProviderId?: string | null;
  validateOptions?: (options: ProviderOptions | undefined) => ProviderOptions | undefined;
  applyOptions?: (
    config: AgentSessionConfig,
    options: ProviderOptions | undefined,
  ) => AgentSessionConfig;
  applyToolPolicy?: (
    config: AgentSessionConfig,
    toolPolicy: ToolPolicy | undefined,
  ) => AgentSessionConfig;
}
type ProviderEnabledMap = Partial<Record<AgentProvider, ProviderEnabledFlag>>;
type ProviderClientMap = Partial<Record<AgentProvider, AgentClient>>;

export interface CreateAgentOptions {
  labels?: Record<string, string>;
  initialPrompt?: string;
  env?: Record<string, string>;
  // One-launch Host overlay; never retained with the caller environment.
  launchEnvOverlay?: Record<string, string>;
  selectedMcpServerIds?: readonly string[];
  selectedSkillIds?: readonly string[];
  persistSession?: boolean;
  initialTitle?: string | null;
  // undefined is an explicit decision: the agent never appears in the sidebar.
  workspaceId: string | undefined;
  owner?: AgentOwner;
}

export interface AgentManagerOptions {
  confirmedRecovery?: ConfirmedRecoveryOptions;
  runLiveness?: RunLivenessOptions;
  paseoHome?: string;
  invocationAccounting?: import("../usage/agent-invocation-accounting.js").InvocationAccounting;
  clients?: ProviderClientMap;
  providerDefinitions?: ProviderEnabledMap;
  idFactory?: () => string;
  registry?: AgentStorage;
  onAgentAttention?: AgentAttentionCallback;
  onWorkspaceStateMayHaveChanged?: (params: { cwd: string }) => void;
  durableTimelineStore?: AgentTimelineStore;
  terminalManager?: TerminalManager | null;
  mcpBaseUrl?: string;
  mcpAuthToken?: string;
  paseoToolsEnabled?: boolean;
  paseoToolCatalogFactory?: PaseoToolCatalogFactory;
  projectToolAuditLaunchContextFactory?: (input: {
    agentId: string;
    provider: string;
    providerId: string;
    workspaceId?: string;
    cwd: string;
    managedDelegatedEgress?: true;
  }) => Promise<Pick<
    AgentLaunchContext,
    "env" | "projectToolAuditor" | "projectToolAuditHook" | "configuredAgentHooks" | "managedModel"
  > | null>;
  mcpStore?: Pick<McpStore, "list"> | null;
  skillStore?: Pick<SkillStore, "list"> | null;
  skillMaterializer?: Pick<
    SkillMaterializer,
    "sync" | "syncForWorkspace" | "disabledSkillPaths"
  > | null;
  appendSystemPrompt?: string;
  daemonKnowledgePromptComposer?: () =>
    | Promise<string | null | undefined>
    | string
    | null
    | undefined;
  agentStreamCoalesceWindowMs?: number;
  rescueTimeouts?: AgentManagerRescueTimeouts;
  beforeSteerUnavailableFallback?: (input: {
    agentId: string;
    expectedTurnId: string;
  }) => Promise<void>;
  turnGitChangeCapture?: TurnGitChangeCapture;
  logger: Logger;
}

export interface FrameworkPermissionRequest {
  request: Omit<AgentPermissionRequest, "id" | "provider"> & { id?: string };
  onResponse: (response: AgentPermissionResponse) => Promise<void> | void;
}

export interface AgentPromptContextComposer {
  compose(
    agent: ManagedAgent,
    prompt: AgentPromptInput,
    context?: { runToken: string },
  ): Promise<AgentPromptInput>;
  bindTurn?(agentId: string, runToken: string, turnId: string): void;
  discardTurn?(agentId: string, runToken: string, outcome: "failed" | "canceled"): void;
}

export type AgentAppendSystemPromptComposer = (
  agentId: string,
  config: AgentSessionConfig,
) => string | null | undefined;

export type ActiveTurnSteerDispatchResult =
  | { status: "inactive" | "steered" }
  | { status: "replaced"; iterator: AsyncGenerator<AgentStreamEvent> };

function stripSteerOptions(options?: AgentSteerOptions): AgentRunOptions | undefined {
  if (!options) return undefined;
  const { clearPendingPermissions: _, ...runOptions } = options;
  return runOptions;
}

export interface WaitForAgentOptions {
  signal?: AbortSignal;
  waitForActive?: boolean;
}

export interface WaitForAgentResult {
  status: AgentLifecycleStatus;
  permission: AgentPermissionRequest | null;
  lastMessage: string | null;
}

export interface WaitForAgentStartOptions {
  signal?: AbortSignal;
}

type AttentionState =
  | { requiresAttention: false }
  | {
      requiresAttention: true;
      attentionReason: "finished" | "error" | "permission";
      attentionTimestamp: Date;
    };

function resolveInitialAttention(input: AttentionState | undefined): AttentionState {
  if (input == null || !input.requiresAttention) {
    return { requiresAttention: false };
  }
  return {
    requiresAttention: true,
    attentionReason: input.attentionReason,
    attentionTimestamp: new Date(input.attentionTimestamp),
  };
}

interface StreamEventFlags {
  shouldDispatchEvent: boolean;
  shouldNotifyWaiters: boolean;
}

type ActiveTurnTerminalDisposition = "closed_current" | "stale" | "untracked";

interface HandleStreamEventOptions {
  fromHistory?: boolean;
}

interface ManagedAgentBase {
  id: string;
  provider: AgentProvider;
  cwd: string;
  /**
   * Workspace this agent belongs to, stamped at creation. Independent of cwd:
   * cwd answers "where does it run", workspaceId answers "which workspace owns it".
   * Null/undefined for legacy agents created before ownership stamping.
   */
  workspaceId?: string;
  owner?: AgentOwner;
  capabilities: AgentCapabilityFlags;
  config: AgentSessionConfig;
  runtimeInfo?: AgentRuntimeInfo;
  createdAt: Date;
  updatedAt: Date;
  availableModes: AgentMode[];
  features?: AgentFeature[];
  currentModeId: string | null;
  pendingPermissions: Map<string, AgentPermissionRequest>;
  bufferedPermissionResolutions: Map<
    string,
    Extract<AgentStreamEvent, { type: "permission_resolved" }>
  >;
  inFlightPermissionResponses: Set<string>;
  pendingReplacement: boolean;
  persistence: AgentPersistenceHandle | null;
  historyPrimed: boolean;
  lastUserMessageAt: Date | null;
  activeTurnId: string | null;
  activeTurnStartedAt: Date | null;
  pendingForegroundTurn?: PendingForegroundRun;
  waitState?: import("@getpaseo/protocol/messages").AgentWaitState | null;
  providerWait?: {
    subtype: import("@getpaseo/protocol/agent-wait-state").ProviderWaitSubtype;
    code?: string;
  };
  runLiveness?: import("@getpaseo/protocol/agent-wait-state").AgentRunLiveness | null;
  lastUsage?: AgentUsage;
  lastError?: string;
  attention: AttentionState;
  foregroundTurnWaiters: Set<ForegroundTurnWaiter>;
  finalizedForegroundTurnIds: Set<string>;
  unsubscribeSession: (() => void) | null;
  /**
   * Internal agents are hidden from listings and don't trigger notifications.
   */
  internal?: boolean;
  /**
   * User-defined labels for categorizing agents (e.g., { surface: "workspace" }).
   */
  labels: Record<string, string>;
}

type ManagedAgentWithSession = ManagedAgentBase & {
  session: AgentSession;
};

type ManagedAgentInitializing = ManagedAgentWithSession & {
  lifecycle: "initializing";
  activeForegroundTurnId: null;
};

type ManagedAgentIdle = ManagedAgentWithSession & {
  lifecycle: "idle";
  activeForegroundTurnId: null;
};

type ManagedAgentRunning = ManagedAgentWithSession & {
  lifecycle: "running";
  activeForegroundTurnId: string | null;
};

type ManagedAgentError = ManagedAgentWithSession & {
  lifecycle: "error";
  activeForegroundTurnId: null;
  lastError: string;
};

type ManagedAgentClosed = ManagedAgentBase & {
  lifecycle: "closed";
  session: null;
  activeForegroundTurnId: null;
};

export type ManagedAgent =
  | ManagedAgentInitializing
  | ManagedAgentIdle
  | ManagedAgentRunning
  | ManagedAgentError
  | ManagedAgentClosed;

export interface AgentMetricsSnapshot {
  total: number;
  subscriptionCount: number;
  byLifecycle: Record<string, number>;
  withActiveForegroundTurn: number;
  timelineStats: {
    totalItems: number;
    maxItemsPerAgent: number;
  };
}

export interface IdleAgentCollectionEntry {
  agentId: string;
  provider: AgentProvider;
  sessionId?: string;
}

export interface IdleAgentCollectionFailure extends IdleAgentCollectionEntry {
  error: unknown;
}

export interface IdleAgentCollectionResult {
  collected: IdleAgentCollectionEntry[];
  failures: IdleAgentCollectionFailure[];
}

type ActiveManagedAgent =
  | ManagedAgentInitializing
  | ManagedAgentIdle
  | ManagedAgentRunning
  | ManagedAgentError;

type LiveManagedAgent = ActiveManagedAgent;
type AgentLabelPatch = Record<string, string | null>;

function attachManagedTurnIdentity(
  agent: ActiveManagedAgent,
  event: AgentStreamEvent,
  fromHistory: boolean,
): { event: AgentStreamEvent; turnId: string | undefined } {
  const existingTurnId = getAgentStreamEventTurnId(event);
  if (fromHistory || existingTurnId !== undefined) {
    return { event, turnId: existingTurnId };
  }
  switch (event.type) {
    case "turn_started": {
      const turnId =
        agent.activeForegroundTurnId ?? agent.activeTurnId ?? `autonomous-${randomUUID()}`;
      return { event: copyAgentStreamEvent(event, { turnId }), turnId };
    }
    case "turn_completed":
    case "turn_failed":
    case "turn_canceled": {
      const turnId = agent.activeForegroundTurnId ?? agent.activeTurnId ?? undefined;
      return turnId
        ? { event: copyAgentStreamEvent(event, { turnId }), turnId }
        : { event, turnId };
    }
    case "timeline": {
      // Live provider items belong to the foreground turn that owns their dispatch.
      // Provider history deliberately keeps absent IDs because it has no daemon turn identity.
      const turnId = agent.activeForegroundTurnId ?? agent.activeTurnId ?? undefined;
      return turnId
        ? { event: copyAgentStreamEvent(event, { turnId }), turnId }
        : { event, turnId };
    }
    default:
      return { event, turnId: undefined };
  }
}

function limitAgentStreamEventContent(event: AgentStreamEvent): AgentStreamEvent {
  return event.type === "timeline"
    ? copyAgentStreamEvent(event, { item: limitAgentTimelineItemContent(event.item) })
    : event;
}

interface WriteLabelsResult {
  record: StoredAgentRecord | null;
  live: boolean;
}

interface AgentMetadataPatch {
  title?: string;
  labels?: AgentLabelPatch;
}

const SYSTEM_ERROR_PREFIX = "[System Error]";

function attachPersistenceCwd(
  handle: AgentPersistenceHandle | null,
  cwd: string,
): AgentPersistenceHandle | null {
  if (!handle) {
    return null;
  }
  return {
    ...handle,
    metadata: {
      ...structuredClone(handle.metadata),
      cwd,
    },
  };
}

interface SubscriptionRecord {
  callback: AgentSubscriber;
  agentId: string | null;
}

interface SteerEventBarrier {
  events: AgentStreamEvent[];
}

const BUSY_STATUSES: Set<AgentLifecycleStatus> = new Set(["initializing", "running"]);
const AgentIdSchema = z.guid();

function isAgentBusy(status: AgentLifecycleStatus): boolean {
  return BUSY_STATUSES.has(status);
}

function normalizeSelectionIds(ids: readonly string[] | undefined): readonly string[] | undefined {
  if (!ids) return undefined;
  return Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean))).sort();
}

function sameSelection(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function isTurnTerminalEvent(event: AgentStreamEvent): boolean {
  return (
    event.type === "turn_completed" ||
    event.type === "turn_failed" ||
    event.type === "turn_canceled"
  );
}

function abortMessage(reason: unknown, fallbackMessage: string): string {
  if (typeof reason === "string") return reason;
  if (reason instanceof Error) return reason.message;
  return fallbackMessage;
}

function createAbortError(signal: AbortSignal | undefined, fallbackMessage: string): Error {
  const message = abortMessage(signal?.reason, fallbackMessage);
  return Object.assign(new Error(message), { name: "AbortError" });
}

function validateAgentId(agentId: string, source: string): string {
  const result = AgentIdSchema.safeParse(agentId);
  if (!result.success) {
    throw new Error(`${source}: agentId must be a UUID`);
  }
  return result.data;
}

function applyLabelPatch(
  labels: Record<string, string>,
  patch: AgentLabelPatch,
): Record<string, string> {
  const nextLabels = { ...labels };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete nextLabels[key];
    } else {
      nextLabels[key] = value;
    }
  }
  return nextLabels;
}

function buildExplicitTimelineSeedForRegister(
  now: Date,
  options:
    | {
        timeline?: AgentTimelineItem[];
        timelineRows?: AgentTimelineRow[];
        timelineNextSeq?: number;
        createdAt?: Date;
        updatedAt?: Date;
      }
    | undefined,
): SeedAgentTimelineOptions | null {
  const hasTimeline = Boolean(options?.timeline?.length);
  const hasTimelineRows = Boolean(options?.timelineRows?.length);
  const hasTimelineNextSeq = options?.timelineNextSeq !== undefined;
  if (!hasTimeline && !hasTimelineRows && !hasTimelineNextSeq) {
    return null;
  }
  return {
    items: options?.timeline,
    rows: options?.timelineRows,
    nextSeq: options?.timelineNextSeq,
    timestamp: (options?.updatedAt ?? options?.createdAt ?? now).toISOString(),
  };
}

function buildImportedTimelineRows(entries: readonly ImportedTimelineEntry[]): AgentTimelineRow[] {
  const rows: AgentTimelineRow[] = [];
  for (const entry of entries) {
    if (entry.item.type === "user_message" && isSystemInjectedEnvelope(entry.item.text)) {
      continue;
    }
    rows.push({
      seq: rows.length + 1,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      item: limitAgentTimelineItemContent(entry.item),
    });
  }
  return rows;
}

function resolveImportedAgentTitle(
  config: AgentSessionConfig,
  timelineRows: readonly AgentTimelineRow[],
): string | null {
  const initialPrompt = getFirstUserMessageTextFromRows(timelineRows);
  if (!initialPrompt) {
    return null;
  }
  const { explicitTitle, provisionalTitle } = resolveCreateAgentTitles({
    configTitle: config.title,
    initialPrompt,
  });
  return explicitTitle ?? provisionalTitle ?? null;
}

function getFirstUserMessageTextFromRows(rows: readonly AgentTimelineRow[]): string | null {
  for (const row of rows) {
    const item = row.item;
    if (item.type !== "user_message") {
      continue;
    }
    const text = item.text.trim();
    if (text) {
      return text;
    }
  }
  return null;
}

function shouldDetachFromArchivedParent(
  parent: StoredAgentRecord,
  child: StoredAgentRecord,
): boolean {
  const isCrossWorkspace =
    parent.workspaceId !== undefined &&
    child.workspaceId !== undefined &&
    parent.workspaceId !== child.workspaceId;
  return isCrossWorkspace || hasOpenAgentTab(child.labels);
}

function detachedAgentLabelPatch(labels: Record<string, string>): AgentLabelPatch {
  const patch: AgentLabelPatch = { [PARENT_AGENT_ID_LABEL]: null };
  for (const label of Object.keys(labels)) {
    if (isOpenAgentTabLabel(label)) {
      patch[label] = null;
    }
  }
  return patch;
}

export class AgentManager {
  private readonly clients = new Map<AgentProvider, AgentClient>();
  private readonly providerEnabled = new Map<AgentProvider, boolean>();
  private readonly providerDefinitions = new Map<AgentProvider, ProviderEnabledFlag>();
  private readonly agents = new Map<string, LiveManagedAgent>();
  private readonly timelineStore = new InMemoryAgentTimelineStore();
  private readonly providerSubagents = new ProviderSubagentStore();
  private readonly agentsAwaitingInitialSnapshotPersist = new Set<string>();
  private readonly sessionEventTails = new Map<string, Promise<void>>();
  private readonly steerEventBarriers = new Map<string, SteerEventBarrier>();
  private readonly foregroundMutationTails = new Map<string, Promise<void>>();
  private readonly runs = new AgentRunState();
  private readonly subscribers = new Set<SubscriptionRecord>();
  private readonly idFactory: () => string;
  private readonly registry?: AgentStorage;
  private readonly durableTimelineStore?: AgentTimelineStore;
  private readonly previousStatuses = new Map<string, AgentLifecycleStatus>();
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly agentRegistrationTasks = new Set<Promise<void>>();
  private readonly inFlightAgentCloses = new Map<string, Promise<void>>();
  private readonly frameworkPermissionHandlers = new Map<
    string,
    Map<string, FrameworkPermissionRequest["onResponse"]>
  >();
  private readonly lifecycleMutationTails = new Map<string, Promise<void>>();
  private readonly sessionOwnership = new Map<string, AbortController>();
  private readonly reloadingSessions = new Map<
    string,
    { closed: ManagedAgentClosed; session: AgentSession; ownership: AbortController }
  >();
  private readonly turnGitBaselines = new Map<string, TurnGitBaseline>();
  private readonly agentStreamCoalescer: AgentStreamCoalescer;
  private readonly turnGitChangeCapture: TurnGitChangeCapture;
  private mcpBaseUrl: string | null;
  private readonly mcpAuthToken: string | null;
  private readonly mcpStore: Pick<McpStore, "list"> | null;
  private readonly skillStore: Pick<SkillStore, "list"> | null;
  private readonly skillMaterializer: Pick<
    SkillMaterializer,
    "sync" | "syncForWorkspace" | "disabledSkillPaths"
  > | null;
  private readonly selectedMcpServerIdsByAgent = new Map<string, readonly string[]>();
  private readonly selectedSkillIdsByAgent = new Map<string, readonly string[]>();
  // Caller secrets survive same-process reload only, not worker restart.
  private readonly callerEnvByAgent = new Map<string, Readonly<Record<string, string>>>();
  private paseoToolsEnabled = true;
  private delegatedEgressRestricted = false;
  private delegatedEgressEpoch = 0;
  private delegatedEgressRevocation: Promise<void> | null = null;
  private readonly runtimeCloseFailures = new Map<string, Error>();
  private unregisteredRuntimeCloseFailure: UnregisteredAgentRuntimeCloseError | null = null;
  private readonly launchEgressEpochs = new WeakMap<AgentLaunchContext, number>();
  private paseoToolCatalogFactory: PaseoToolCatalogFactory | null = null;
  private projectToolAuditLaunchContextFactory: NonNullable<
    AgentManagerOptions["projectToolAuditLaunchContextFactory"]
  > | null = null;
  private appendSystemPrompt: string;
  private readonly daemonKnowledgePromptComposer:
    | (() => Promise<string | null | undefined> | string | null | undefined)
    | null;
  private agentAppendSystemPromptComposer: AgentAppendSystemPromptComposer | null = null;
  private onAgentAttention?: AgentAttentionCallback;
  private onAgentArchived?: AgentArchivedCallback;
  private onWorkspaceStateMayHaveChanged?: (params: { cwd: string }) => void;
  private logger: Logger;
  private readonly rescueTimeouts: Required<AgentManagerRescueTimeouts>;
  private readonly beforeSteerUnavailableFallback?: AgentManagerOptions["beforeSteerUnavailableFallback"];
  private readonly invocationAccounting?: AgentManagerOptions["invocationAccounting"];
  private readonly paseoHome?: string;
  private queuedInputService: QueuedInputService | null = null;
  private queuedInputGeneration: string | null = null;
  private acceptingAgentRegistrations = true;
  private promptContextComposer: AgentPromptContextComposer | null = null;
  private readonly runLiveness: RunLivenessTracker;
  private readonly confirmedRecovery: ConfirmedRecoveryController;
  private readonly recoveryNativeAckTimeoutMs: number;

  constructor(options: AgentManagerOptions) {
    this.idFactory = options?.idFactory ?? (() => randomUUID());
    this.registry = options?.registry;
    this.durableTimelineStore = options?.durableTimelineStore;
    this.onAgentAttention = options?.onAgentAttention;
    this.onWorkspaceStateMayHaveChanged = options?.onWorkspaceStateMayHaveChanged;
    this.mcpBaseUrl = options?.mcpBaseUrl ?? null;
    this.mcpAuthToken = options?.mcpAuthToken ?? null;
    const sharedResources = this.configureSharedResources(options);
    this.mcpStore = sharedResources.mcpStore;
    this.skillStore = sharedResources.skillStore;
    this.skillMaterializer = sharedResources.skillMaterializer;
    this.configurePaseoTools(options);
    this.configureProjectToolAudit(options);
    this.appendSystemPrompt = options.appendSystemPrompt ?? "";
    this.daemonKnowledgePromptComposer = options.daemonKnowledgePromptComposer ?? null;
    this.logger = options.logger.child({ module: "agent", component: "agent-manager" });
    this.rescueTimeouts = {
      reloadSessionCloseMs:
        options.rescueTimeouts?.reloadSessionCloseMs ?? RELOAD_SESSION_CLOSE_TIMEOUT_MS,
      interruptSessionMs:
        options.rescueTimeouts?.interruptSessionMs ?? INTERRUPT_SESSION_TIMEOUT_MS,
    };
    this.beforeSteerUnavailableFallback = options.beforeSteerUnavailableFallback;
    this.invocationAccounting = options.invocationAccounting;
    this.paseoHome = options.paseoHome;
    this.recoveryNativeAckTimeoutMs = recoveryNativeAckTimeout(options.confirmedRecovery);
    this.confirmedRecovery = new ConfirmedRecoveryController(
      options.confirmedRecovery,
      (id) => this.agents.get(id),
      (id, owns) => this.fetchRecoveryModels(id, owns),
      options.paseoHome,
      (id, model, owns) => this.canRestoreRecoveryPolicy(id, model, owns),
      (agent) => this.persistSnapshot(agent),
    );
    this.runLiveness = new RunLivenessTracker(
      options.runLiveness,
      (id) => this.agents.get(id),
      (agent) => this.emitState(agent as ManagedAgent, { persist: false }),
      (reminder) => this.dispatch({ type: "run_liveness_reminder", reminder }),
    );
    this.turnGitChangeCapture = this.configureTurnGitChangeCapture(options);
    this.agentStreamCoalescer = new AgentStreamCoalescer({
      windowMs: options.agentStreamCoalesceWindowMs ?? AGENT_STREAM_COALESCE_DEFAULT_WINDOW_MS,
      timers: { setTimeout, clearTimeout },
      onFlush: ({ agentId, item, provider, turnId }) => {
        const event = this.recordAndDispatchTimelineItem(agentId, item, provider, turnId);
        this.notifyForegroundTurnWaiters(agentId, event);
      },
    });
    this.updateProviderRegistry({
      providerDefinitions: options.providerDefinitions ?? {},
      clients: options.clients ?? {},
    });
  }

  private configurePaseoTools(options: AgentManagerOptions): void {
    this.paseoToolsEnabled = options.paseoToolsEnabled ?? true;
    this.paseoToolCatalogFactory = options.paseoToolCatalogFactory ?? null;
  }

  private configureProjectToolAudit(options: AgentManagerOptions): void {
    this.projectToolAuditLaunchContextFactory =
      options.projectToolAuditLaunchContextFactory ?? null;
  }

  private configureTurnGitChangeCapture(options: AgentManagerOptions): TurnGitChangeCapture {
    return options.turnGitChangeCapture ?? defaultTurnGitChangeCapture;
  }

  private configureSharedResources(options: AgentManagerOptions): {
    mcpStore: Pick<McpStore, "list"> | null;
    skillStore: Pick<SkillStore, "list"> | null;
    skillMaterializer: Pick<
      SkillMaterializer,
      "sync" | "syncForWorkspace" | "disabledSkillPaths"
    > | null;
  } {
    return {
      mcpStore: options.mcpStore ?? null,
      skillStore: options.skillStore ?? null,
      skillMaterializer: options.skillMaterializer ?? null,
    };
  }

  registerClient(provider: AgentProvider, client: AgentClient): void {
    this.clients.set(provider, client);
  }

  updateProviderRegistry(input: {
    providerDefinitions: ProviderEnabledMap;
    clients: ProviderClientMap;
  }): void {
    this.providerEnabled.clear();
    this.providerDefinitions.clear();
    for (const [provider, definition] of Object.entries(input.providerDefinitions)) {
      if (definition) {
        this.providerEnabled.set(provider, definition.enabled);
        this.providerDefinitions.set(provider, definition);
      }
    }

    this.clients.clear();
    for (const [provider, client] of Object.entries(input.clients)) {
      if (client) {
        this.clients.set(provider, client);
      }
    }
  }

  getRegisteredProviderIds(): AgentProvider[] {
    return Array.from(this.clients.keys());
  }

  setAgentAttentionCallback(callback: AgentAttentionCallback): void {
    this.onAgentAttention = callback;
  }

  setAgentArchivedCallback(callback: AgentArchivedCallback): void {
    this.onAgentArchived = callback;
  }

  setMcpBaseUrl(url: string | null): void {
    this.mcpBaseUrl = url;
  }

  prepareForShutdown(): void {
    this.acceptingAgentRegistrations = false;
    this.runLiveness.stop();
    void this.queuedInputService?.stop();
  }

  private getQueuedInputService(): QueuedInputService | null {
    if (!this.paseoHome) return null;
    if (!this.queuedInputService) {
      const store = new QueuedInputStore(resolve(this.paseoHome, "runtime", "queued-inputs"), {
        maxCount: QUEUED_INPUT_MAX_COUNT,
        maxBytes: QUEUED_INPUT_MAX_BYTES,
        ttlMs: QUEUED_INPUT_TTL_MS,
        retentionMs: QUEUED_INPUT_RETENTION_MS,
      });
      this.queuedInputService = new QueuedInputService(store, {
        runtimeGeneration: () => this.queuedInputRuntimeGeneration(),
        deliver: (record) => this.deliverQueuedInput(record),
      });
    }
    return this.queuedInputService;
  }

  private queuedInputRuntimeGeneration(): string {
    // A daemon-scoped generation is stable across a worker restart; per-session
    // generations are rebound by the delivery adapter's current ownership checks.
    if (!this.queuedInputGeneration) this.queuedInputGeneration = randomUUID();
    return this.queuedInputGeneration;
  }

  /**
   * Durable acceptance of an input that is not yet delivered. Returns after the
   * private record is persisted, before any native startup or model wait.
   */
  async enqueueAgentInput(
    agentId: string,
    input: { inputId: string; prompt: string | unknown[]; resources: QueuedInputResources },
    context: { actor: QueuedInputActor; assertAuthorized: () => void },
  ): Promise<QueuedInputProjection | undefined> {
    const service = this.getQueuedInputService();
    if (!service) return undefined;
    context.assertAuthorized();
    const receipt = await service.enqueue(agentId, input, context.actor);
    const agent = this.getAgent(agentId);
    if (agent && !agent.activeForegroundTurnId && !this.runs.hasRun(agentId)) {
      this.trackBackgroundTask(this.drainQueuedInputs(agentId));
    }
    return receipt;
  }

  async drainQueuedInputs(agentId: string): Promise<void> {
    const service = this.getQueuedInputService();
    if (!service) return;
    await service.drain(agentId);
  }

  async listQueuedInputs(agentId: string): Promise<QueuedInputProjection[]> {
    const service = this.getQueuedInputService();
    if (!service) return [];
    return service.list(agentId);
  }

  async getQueuedInput(agentId: string, inputId: string): Promise<QueuedInputProjection | null> {
    const service = this.getQueuedInputService();
    if (!service) return null;
    return service.get(agentId, inputId);
  }

  async reconcileQueuedInput(
    agentId: string,
    inputId: string,
  ): Promise<QueuedInputProjection | null> {
    const service = this.getQueuedInputService();
    if (!service) return null;
    return service.reconcile(agentId, inputId);
  }

  async editQueuedInput(
    agentId: string,
    inputId: string,
    revision: number,
    changes: { prompt?: string | unknown[]; resources?: QueuedInputResources },
  ): Promise<QueuedInputProjection> {
    const service = this.getQueuedInputService();
    if (!service) throw new Error("Queued input store unavailable");
    return service.edit(agentId, inputId, revision, changes);
  }

  async reorderQueuedInputs(
    agentId: string,
    entries: Array<{ inputId: string; revision: number }>,
  ): Promise<void> {
    const service = this.getQueuedInputService();
    if (!service) return;
    await service.reorder(agentId, entries);
  }

  async removeQueuedInput(
    agentId: string,
    inputId: string,
    revision: number,
    reason: string,
  ): Promise<QueuedInputProjection> {
    const service = this.getQueuedInputService();
    if (!service) throw new Error("Queued input store unavailable");
    return service.remove(agentId, inputId, revision, reason);
  }

  async steerQueuedInput(
    agentId: string,
    expectedTurnId: string,
    prompt: string | unknown[],
  ): Promise<{ status: "accepted" | "unavailable" | "unknown" }> {
    const agent = this.getAgent(agentId);
    if (!agent) return { status: "unavailable" };
    const currentTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (!currentTurnId || currentTurnId !== expectedTurnId) return { status: "unavailable" };
    try {
      const result = await this.steerAgentRun(agentId, prompt as AgentPromptInput);
      return result.status === "accepted" ? { status: "accepted" } : { status: "unavailable" };
    } catch {
      return { status: "unknown" };
    }
  }

  private async deliverQueuedInput(record: QueuedInputRecord): Promise<QueuedInputDelivery> {
    const agent = this.getAgent(record.agentId);
    if (!agent) return { status: "unavailable" };
    if (agent.activeForegroundTurnId || this.runs.hasRun(record.agentId)) {
      return { status: "unavailable" };
    }
    await this.applySessionResourceSelection(record.agentId, record.resources);
    const options: AgentRunOptions = { ...(record.options as AgentRunOptions) };
    if (record.actor.attribution) options.invocationAttribution = record.actor.attribution;
    let accepted: IteratorResult<AgentStreamEvent>;
    try {
      const stream = this.streamOwnedAgent(
        record.agentId,
        record.prompt as AgentPromptInput,
        options,
      );
      accepted = await stream.next();
      this.trackBackgroundTask(this.drainRecoveryStream(stream));
    } catch {
      return { status: "unavailable" };
    }
    if (accepted.done || accepted.value.type !== "turn_started" || !accepted.value.turnId) {
      return { status: "unavailable" };
    }
    return { status: "accepted", nativeTurnId: accepted.value.turnId };
  }

  getRunLivenessConfig(): RunLivenessConfig {
    return this.runLiveness.getConfig();
  }

  configureRunLiveness(config: RunLivenessConfig): RunLivenessConfig {
    return this.runLiveness.configure(config);
  }

  setPaseoToolsEnabled(enabled: boolean): void {
    this.paseoToolsEnabled = enabled;
  }

  setDelegatedEgressRestricted(restricted: boolean): Promise<void> {
    if (restricted === this.delegatedEgressRestricted) {
      return this.delegatedEgressRevocation ?? Promise.resolve();
    }
    this.delegatedEgressRestricted = restricted;
    this.delegatedEgressEpoch++;

    const pendingRegistrations = [...this.agentRegistrationTasks];
    const priorRevocation = this.delegatedEgressRevocation;
    const closures = [...this.agents.values()]
      .filter((agent) => agent.session)
      .map((agent) => this.closeAgent(agent.id));
    const closed = Promise.allSettled([
      ...(priorRevocation ? [priorRevocation] : []),
      ...pendingRegistrations,
      ...closures,
    ]).then((results) => {
      const errors = [
        ...new Set([
          ...results
            .slice(priorRevocation ? 1 : 0)
            .filter((result) => result.status === "rejected")
            .map((failure) => failure.reason),
          ...this.runtimeCloseFailures.values(),
          ...(this.unregisteredRuntimeCloseFailure ? [this.unregisteredRuntimeCloseFailure] : []),
        ]),
      ];
      if (errors.length) {
        const agents = errors
          .filter((error): error is Error => error instanceof Error)
          .map((error) => error.message)
          .join("; ");
        throw new AggregateError(
          errors,
          `Host network policy could not revoke old Agent runtimes. Stop remaining provider processes before restarting the daemon${agents ? ` (${agents})` : ""}.`,
        );
      }
      return undefined;
    });
    this.delegatedEgressRevocation = closed;
    void closed.then(
      () => {
        if (this.delegatedEgressRevocation === closed) this.delegatedEgressRevocation = null;
        return undefined;
      },
      () => {},
    );
    return closed;
  }

  setPaseoToolCatalogFactory(factory: PaseoToolCatalogFactory | null): void {
    this.paseoToolCatalogFactory = factory;
  }

  setProjectToolAuditLaunchContextFactory(
    factory: AgentManagerOptions["projectToolAuditLaunchContextFactory"] | null,
  ): void {
    this.projectToolAuditLaunchContextFactory = factory ?? null;
  }

  /**
   * Capability token the daemon's own MCP clients must present to the Agent MCP
   * endpoint when a daemon password is configured. Read by the per-client
   * session to authenticate its own MCP connection. Stays in the daemon — never
   * sent to remote clients.
   */
  getMcpAuthToken(): string | null {
    return this.mcpAuthToken;
  }

  setAppendSystemPrompt(prompt: string | null | undefined): void {
    this.appendSystemPrompt = prompt ?? "";
  }

  setPromptContextComposer(composer: AgentPromptContextComposer | null): void {
    this.promptContextComposer = composer;
  }

  setAgentAppendSystemPromptComposer(composer: AgentAppendSystemPromptComposer | null): void {
    this.agentAppendSystemPromptComposer = composer;
  }

  public getMetricsSnapshot(): AgentMetricsSnapshot {
    const byLifecycle: Record<string, number> = {};
    let withActiveForegroundTurn = 0;
    let totalItems = 0;
    let maxItemsPerAgent = 0;

    for (const agent of this.agents.values()) {
      byLifecycle[agent.lifecycle] = (byLifecycle[agent.lifecycle] ?? 0) + 1;

      if (agent.activeForegroundTurnId !== null) {
        withActiveForegroundTurn++;
      }

      if (!this.timelineStore.has(agent.id)) {
        continue;
      }

      const len = this.timelineStore.getItems(agent.id).length;
      totalItems += len;
      if (len > maxItemsPerAgent) {
        maxItemsPerAgent = len;
      }
    }

    return {
      total: this.agents.size,
      subscriptionCount: this.subscribers.size,
      byLifecycle,
      withActiveForegroundTurn,
      timelineStats: {
        totalItems,
        maxItemsPerAgent,
      },
    };
  }

  private touchUpdatedAt(agent: ManagedAgent): Date {
    const nowMs = Date.now();
    const previousMs = agent.updatedAt.getTime();
    const nextMs = nowMs > previousMs ? nowMs : previousMs + 1;
    const next = new Date(nextMs);
    agent.updatedAt = next;
    return next;
  }

  private nextStoredUpdatedAt(record: StoredAgentRecord): string {
    const previousMs = Date.parse(record.updatedAt);
    const nowMs = Date.now();
    const nextMs = nowMs > previousMs ? nowMs : previousMs + 1;
    return new Date(nextMs).toISOString();
  }

  hasInFlightRun(agentId: string): boolean {
    const agent = this.agents.get(agentId);
    if (!agent) {
      return false;
    }

    return (
      agent.lifecycle === "running" ||
      Boolean(agent.activeForegroundTurnId) ||
      this.runs.hasRun(agentId)
    );
  }

  subscribe(callback: AgentSubscriber, options?: SubscribeOptions): () => void {
    const targetAgentId =
      options?.agentId == null ? null : validateAgentId(options.agentId, "subscribe");
    const record: SubscriptionRecord = {
      callback,
      agentId: targetAgentId,
    };
    this.subscribers.add(record);

    if (options?.replayState !== false) {
      if (record.agentId) {
        const agent = this.agents.get(record.agentId);
        if (agent) {
          callback({
            type: "agent_state",
            agent: { ...agent },
          });
        }
      } else {
        // For global subscribers, skip internal agents during replay
        for (const agent of this.agents.values()) {
          if (agent.internal) {
            continue;
          }
          callback({
            type: "agent_state",
            agent: { ...agent },
          });
        }
      }
    }

    return () => {
      this.subscribers.delete(record);
    };
  }

  subscriptionCount(): number {
    return this.subscribers.size;
  }

  listAgents(): ManagedAgent[] {
    return Array.from(this.agents.values())
      .filter((agent) => !agent.internal)
      .map((agent) => Object.assign({}, agent));
  }

  async listImportableSessions(
    options?: ImportablePersistedAgentQueryOptions,
  ): Promise<ManagedImportableProviderSession[]> {
    const providerEntries = Array.from(this.clients.entries()).filter(
      ([provider, client]) =>
        client.capabilities.supportsSessionListing &&
        !!client.listImportableSessions &&
        this.isProviderImportable(provider, options?.providerFilter),
    );
    const sessionLists = await Promise.all(
      providerEntries.map(async ([provider, client]) => {
        try {
          return (
            await client.listImportableSessions!({
              limit: options?.limit,
              cwd: options?.cwd,
            })
          ).map((session) => Object.assign(session, { provider }));
        } catch (error) {
          this.logger.warn(
            { err: error, provider },
            "Failed to list importable sessions for provider",
          );
          return [];
        }
      }),
    );
    const sessions: ManagedImportableProviderSession[] = sessionLists.flat();

    const limit = options?.limit ?? 20;
    return sessions
      .sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime())
      .slice(0, limit);
  }

  private isProviderImportable(
    provider: AgentProvider,
    providerFilter: Set<string> | undefined,
  ): boolean {
    if (this.providerEnabled.get(provider) === false) {
      return false;
    }
    if (providerFilter && !providerFilter.has(provider)) {
      return false;
    }
    return true;
  }

  async listProviderAvailability(): Promise<ProviderAvailability[]> {
    return Promise.all(
      Array.from(this.clients.keys()).map((provider) => this.getProviderAvailability(provider)),
    );
  }

  async getProviderAvailability(provider: AgentProvider): Promise<ProviderAvailability> {
    const client = this.clients.get(provider);
    if (!client) {
      return {
        provider,
        available: false,
        error: `No client registered for provider '${provider}'`,
      };
    }

    try {
      const available = await client.isAvailable();
      return {
        provider,
        available,
        error: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn({ err: error, provider }, "Failed to check provider availability");
      return {
        provider,
        available: false,
        error: message,
      };
    }
  }

  listDraftCommands(config: AgentSessionConfig): Promise<AgentSlashCommand[]> {
    return this.trackAgentRegistrationOperation(this.listDraftCommandsInternal(config));
  }

  private async listDraftCommandsInternal(
    config: AgentSessionConfig,
  ): Promise<AgentSlashCommand[]> {
    if (this.delegatedEgressRestricted) return this.mergeSharedSkillCommands([]);
    const epoch = this.delegatedEgressEpoch;
    const normalizedConfig = await this.normalizeConfig(config, { resolveDefaultModel: false });
    this.syncSharedSkills({ ensureNativeDirs: true });
    const client = this.requireClient(normalizedConfig.provider);
    if (!normalizedConfig.model) {
      return this.mergeSharedSkillCommands([]);
    }
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${normalizedConfig.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }

    if (epoch !== this.delegatedEgressEpoch) return this.mergeSharedSkillCommands([]);
    if (client.listCommands) {
      return this.mergeSharedSkillCommands(await client.listCommands(normalizedConfig));
    }

    const session = await client.createSession(normalizedConfig);
    try {
      if (!session.listCommands) {
        throw new Error(
          `Provider '${normalizedConfig.provider}' does not support listing commands`,
        );
      }
      return this.mergeSharedSkillCommands(await session.listCommands());
    } finally {
      await this.closeUnregisteredSession(session);
    }
  }

  async listCommandsForAgent(agentId: string): Promise<AgentSlashCommand[]> {
    const agent = this.requireSessionAgent(agentId);
    this.syncSharedSkills({ ensureNativeDirs: true });
    if (!agent.session.listCommands) {
      return this.mergeSharedSkillCommands([], this.selectedSkillIdsByAgent.get(agentId));
    }
    return this.mergeSharedSkillCommands(
      await agent.session.listCommands(),
      this.selectedSkillIdsByAgent.get(agentId),
    );
  }

  applySessionResourceSelection(
    agentId: string,
    selection: { selectedMcpServerIds?: readonly string[]; selectedSkillIds?: readonly string[] },
  ): Promise<void> {
    const snapshot = {
      selectedMcpServerIds: normalizeSelectionIds(selection.selectedMcpServerIds),
      selectedSkillIds: normalizeSelectionIds(selection.selectedSkillIds),
    };
    return this.trackAgentRegistrationOperation(
      this.runLifecycleMutation(
        agentId,
        () => this.applySessionResourceSelectionInternal(agentId, snapshot),
        this.getSessionOwnership(agentId),
      ),
    );
  }

  private async applySessionResourceSelectionInternal(
    agentId: string,
    selection: { selectedMcpServerIds?: readonly string[]; selectedSkillIds?: readonly string[] },
  ): Promise<void> {
    let reloadRequired = false;
    let agent = this.requireSessionAgent(agentId);
    const ownership = this.getSessionOwnership(agentId);
    const previousMcp = this.selectedMcpServerIdsByAgent.get(agentId);
    const previousSkills = this.selectedSkillIdsByAgent.get(agentId);
    let skillsTouched = false;

    const { selectedMcpServerIds, selectedSkillIds } = selection;
    if (selectedMcpServerIds !== undefined && !sameSelection(previousMcp, selectedMcpServerIds)) {
      reloadRequired = !(
        previousMcp === undefined &&
        sameSelection(this.defaultEnabledMcpServerIds(), selectedMcpServerIds)
      );
    }
    if (selectedSkillIds !== undefined && !sameSelection(previousSkills, selectedSkillIds)) {
      reloadRequired ||= !(
        previousSkills === undefined &&
        sameSelection(this.defaultEnabledSkillIds(), selectedSkillIds)
      );
    }

    try {
      // Cancellation may resume the same native thread to recover its foreground lock.
      // Complete that recovery under the old selection before installing new resources.
      if (reloadRequired && this.hasInFlightRun(agentId)) {
        await this.awaitSessionOwnership(
          agentId,
          ownership,
          this.cancelAgentRunBefore(agentId, "reload"),
        );
        this.assertSessionOwnership(agentId, ownership);
        agent = this.requireSessionAgent(agentId);
      }
      if (selectedMcpServerIds !== undefined) {
        this.selectedMcpServerIdsByAgent.set(agentId, selectedMcpServerIds);
      }
      if (selectedSkillIds !== undefined) {
        this.selectedSkillIdsByAgent.set(agentId, selectedSkillIds);
        skillsTouched = true;
      }
      if (reloadRequired) {
        skillsTouched ||= previousSkills !== undefined;
        await this.reloadAgentSessionInternal(agentId, undefined, { skipRunCancellation: true });
      } else if (selectedSkillIds !== undefined) {
        this.syncSelectedSkillsForAgent(agent, selectedSkillIds);
      }
    } catch (error) {
      if (!this.isSessionOwner(agentId, ownership)) throw error;
      if (previousMcp === undefined) this.selectedMcpServerIdsByAgent.delete(agentId);
      else this.selectedMcpServerIdsByAgent.set(agentId, previousMcp);
      if (previousSkills === undefined) this.selectedSkillIdsByAgent.delete(agentId);
      else this.selectedSkillIdsByAgent.set(agentId, previousSkills);
      if (skillsTouched) {
        this.rollbackSelectedSkills(agent, previousSkills, error);
      }
      throw error;
    }
  }

  private rollbackSelectedSkills(
    agent: ActiveManagedAgent,
    previousSkills: readonly string[] | undefined,
    error: unknown,
  ): void {
    try {
      this.syncSelectedSkillsForAgent(agent, previousSkills);
    } catch (rollbackError) {
      const failure = new AggregateError(
        [error, rollbackError],
        `Resource selection failed for Agent ${agent.id}; skill materialization rollback failed`,
        { cause: rollbackError },
      );
      throw failure;
    }
  }

  listDraftFeatures(config: AgentSessionConfig): Promise<AgentFeature[]> {
    return this.trackAgentRegistrationOperation(this.listDraftFeaturesInternal(config));
  }

  private async listDraftFeaturesInternal(config: AgentSessionConfig): Promise<AgentFeature[]> {
    if (this.delegatedEgressRestricted) return [];
    const epoch = this.delegatedEgressEpoch;
    const normalizedConfig = await this.normalizeConfig(config, { resolveDefaultModel: false });
    const client = this.requireClient(normalizedConfig.provider);
    if (!normalizedConfig.model && !client.listFeatures) {
      return [];
    }
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${normalizedConfig.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }

    if (epoch !== this.delegatedEgressEpoch) return [];
    if (client.listFeatures) {
      return await client.listFeatures(normalizedConfig);
    }

    const session = await client.createSession(normalizedConfig);
    try {
      return session.features ?? [];
    } finally {
      await this.closeUnregisteredSession(session);
    }
  }

  getAgent(id: string): ManagedAgent | null {
    const agent = this.agents.get(id);
    return agent ? { ...agent } : null;
  }

  async waitForAgentClose(agentId: string): Promise<void> {
    await this.inFlightAgentCloses?.get(agentId)?.catch(() => undefined);
  }

  getTimeline(id: string): AgentTimelineItem[] {
    this.requireAgent(id);
    return this.timelineStore.getItems(id);
  }

  async getTimelineRows(id: string): Promise<AgentTimelineRow[]> {
    this.requireAgent(id);
    if (this.durableTimelineStore) {
      return await this.durableTimelineStore.getCommittedRows(id);
    }
    return this.timelineStore.getRows(id);
  }

  /**
   * Reads committed conversation history for immutable shares without requiring
   * the live Agent session to still be registered.
   */
  async getTimelineRowsForShare(id: string): Promise<AgentTimelineRow[]> {
    const normalizedId = validateAgentId(id, "getTimelineRowsForShare");
    if (this.durableTimelineStore) {
      const durableRows = await this.durableTimelineStore.getCommittedRows(normalizedId);
      if (durableRows.length > 0) {
        return durableRows;
      }
    }
    const agent = this.agents.get(normalizedId);
    return agent ? this.timelineStore.getRows(normalizedId) : [];
  }

  fetchTimeline(id: string, options?: AgentTimelineFetchOptions): AgentTimelineFetchResult {
    this.requireAgent(id);
    return this.timelineStore.fetch(id, options);
  }

  listProviderSubagents(parentAgentId: string): ProviderSubagentDescriptor[] {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.list(parentAgentId);
  }

  listProviderSubagentActivity(): ProviderSubagentDescriptor[] {
    const publicParentIds = new Set(
      Array.from(this.agents.values())
        .filter((agent) => !agent.internal)
        .map((agent) => agent.id),
    );
    return this.providerSubagents
      .listAll()
      .filter((subagent) => publicParentIds.has(subagent.parentAgentId));
  }

  getProviderSubagent(
    parentAgentId: string,
    subagentId: string,
  ): ProviderSubagentDescriptor | null {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.get(parentAgentId, subagentId);
  }

  fetchProviderSubagentTimeline(
    parentAgentId: string,
    subagentId: string,
    options?: AgentTimelineFetchOptions,
  ): AgentTimelineFetchResult {
    this.requirePublicAgent(parentAgentId);
    return this.providerSubagents.fetchTimeline(parentAgentId, subagentId, options);
  }

  createAgent(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
  ): Promise<ManagedAgent> {
    const snapshot: CreateAgentOptions = {
      ...options,
      env: options.env ? Object.freeze({ ...options.env }) : undefined,
      launchEnvOverlay: options.launchEnvOverlay ? { ...options.launchEnvOverlay } : undefined,
      selectedMcpServerIds: normalizeSelectionIds(options.selectedMcpServerIds),
      selectedSkillIds: normalizeSelectionIds(options.selectedSkillIds),
    };
    return this.trackAgentRegistrationOperation(
      this.createAgentInternal(config, agentId, snapshot),
    );
  }

  private async createAgentInternal(
    config: AgentSessionConfig,
    agentId: string | undefined,
    options: CreateAgentOptions,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const resolvedAgentId = validateAgentId(agentId ?? this.idFactory(), "createAgent");
    await this.waitForAgentClose(resolvedAgentId);
    if (this.agents.has(resolvedAgentId)) {
      throw new Error(`Agent with id ${resolvedAgentId} already exists`);
    }
    this.invalidateSessionOwnership(resolvedAgentId);
    const ownership = this.getSessionOwnership(resolvedAgentId);
    await this.deleteAgentState(resolvedAgentId);
    this.assertSessionOwnership(resolvedAgentId, ownership);
    if (options.env) this.callerEnvByAgent.set(resolvedAgentId, options.env);
    if (options.selectedMcpServerIds !== undefined) {
      this.selectedMcpServerIdsByAgent.set(resolvedAgentId, options.selectedMcpServerIds);
    }
    if (options.selectedSkillIds !== undefined) {
      this.selectedSkillIdsByAgent.set(resolvedAgentId, options.selectedSkillIds);
    }
    let session: AgentSession | undefined;
    let handedToRegistration = false;
    try {
      const env = { ...options.env, ...options.launchEnvOverlay };
      const { storedConfig, launchConfig } = await this.prepareSessionConfig(
        config,
        resolvedAgentId,
        env,
        options.labels,
        ownership,
      );
      this.assertSessionOwnership(resolvedAgentId, ownership);
      this.requireEnabledProvider(storedConfig.provider);
      const client = await this.requireAvailableClient({ provider: storedConfig.provider });
      this.assertSessionOwnership(resolvedAgentId, ownership);
      const launchContext = await this.buildLaunchContext(
        resolvedAgentId,
        client,
        storedConfig.provider,
        storedConfig.cwd,
        env,
        options.workspaceId,
      );
      this.assertSessionOwnership(resolvedAgentId, ownership);
      const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
      const createdSession = await this.awaitSessionOwnership(
        resolvedAgentId,
        ownership,
        client.createSession(
          providerLaunchConfig,
          launchContext,
          this.buildCreateSessionOptions(options),
        ),
        true,
      );
      await this.requireExternalMcpSupport(createdSession, storedConfig, launchContext);
      session = createdSession;
      this.assertSessionOwnership(resolvedAgentId, ownership);
      handedToRegistration = true;
      return await this.registerSession(session, storedConfig, resolvedAgentId, {
        labels: options.labels,
        initialTitle: options.initialTitle,
        workspaceId: options.workspaceId,
        owner: options.owner,
        historyPrimed: true,
        ownership,
      });
    } catch (error) {
      try {
        if (session && this.agents.get(resolvedAgentId)?.session === session) {
          await this.closeAgent(resolvedAgentId);
        } else if (session && !handedToRegistration) {
          await this.closeUnregisteredSession(session);
        }
      } catch (cleanupError) {
        const failure = new AggregateError(
          [error, cleanupError],
          "Agent create failed; runtime cleanup failed",
          { cause: cleanupError },
        );
        throw failure;
      } finally {
        if (
          this.isSessionOwner(resolvedAgentId, ownership) ||
          (!this.sessionOwnership.has(resolvedAgentId) && !this.agents.has(resolvedAgentId))
        ) {
          this.discardRetainedAgentState(resolvedAgentId);
          if (this.isSessionOwner(resolvedAgentId, ownership)) {
            this.invalidateSessionOwnership(resolvedAgentId);
          }
        }
      }
      throw error;
    }
  }

  private buildCreateSessionOptions(options?: {
    persistSession?: boolean;
  }): AgentCreateSessionOptions | undefined {
    return options?.persistSession === undefined
      ? undefined
      : { persistSession: options.persistSession };
  }

  // Reconstruct an agent from provider persistence. Callers should explicitly
  // hydrate timeline history after resume.
  resumeAgentFromPersistence(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    agentId?: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      workspaceId?: string;
      owner?: AgentOwner;
    },
    resumeOptions?: AgentResumeSessionOptions,
  ): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(
      this.resumeAgentFromPersistenceInternal(handle, overrides, agentId, options, resumeOptions),
    );
  }

  private async resumeAgentFromPersistenceInternal(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    agentId?: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      workspaceId?: string;
      owner?: AgentOwner;
    },
    resumeOptions?: AgentResumeSessionOptions,
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const resolvedAgentId = validateAgentId(
      agentId ?? this.idFactory(),
      "resumeAgentFromPersistence",
    );
    const metadata = (handle.metadata ?? {}) as Partial<AgentSessionConfig>;
    const mergedConfig = {
      ...metadata,
      ...overrides,
      provider: handle.provider,
    } as AgentSessionConfig;
    const { storedConfig, launchConfig } = await this.prepareSessionConfig(
      mergedConfig,
      resolvedAgentId,
      undefined,
      options?.labels,
    );

    const client = this.requireClient(handle.provider);
    const available = await client.isAvailable();
    if (!available) {
      throw new Error(
        `Provider '${handle.provider}' is not available. Please ensure the CLI is installed.`,
      );
    }
    const launchContext = await this.buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.provider,
      storedConfig.cwd,
      undefined,
      options?.workspaceId,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    const session = await client.resumeSession(
      handle,
      providerLaunchConfig,
      launchContext,
      resumeOptions,
    );
    await this.requireExternalMcpSupport(session, storedConfig, launchContext);
    return this.registerSession(session, storedConfig, resolvedAgentId, {
      ...options,
      persistence: handle,
    });
  }

  importProviderSession(input: {
    provider: AgentProvider;
    providerHandleId: string;
    cwd: string;
    workspaceId: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(this.importProviderSessionInternal(input));
  }

  private async importProviderSessionInternal(input: {
    provider: AgentProvider;
    providerHandleId: string;
    cwd: string;
    workspaceId: string;
    labels?: Record<string, string>;
  }): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    const resolvedAgentId = validateAgentId(this.idFactory(), "importProviderSession");
    this.requireEnabledProvider(input.provider);

    const client = await this.requireAvailableClient({ provider: input.provider });
    if (!client.importSession) {
      throw new Error(`Provider '${input.provider}' does not support importing sessions`);
    }

    const { storedConfig, launchConfig } = await this.prepareSessionConfig(
      {
        provider: input.provider,
        cwd: input.cwd,
      },
      resolvedAgentId,
    );
    const launchContext = await this.buildLaunchContext(
      resolvedAgentId,
      client,
      storedConfig.provider,
      storedConfig.cwd,
      undefined,
      input.workspaceId,
    );
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);
    const imported = await client.importSession(
      {
        providerHandleId: input.providerHandleId,
        cwd: input.cwd,
      },
      { config: providerLaunchConfig, storedConfig, launchContext },
    );
    let handedToRegistration = false;
    try {
      this.assertLaunchEgressEpoch(launchContext);
      const importedConfig = await this.normalizeConfig(
        stripInternalPaseoMcpServer(imported.config),
      );
      const timelineRows = buildImportedTimelineRows(imported.timeline);
      const initialTitle = resolveImportedAgentTitle(importedConfig, timelineRows);

      this.assertLaunchEgressEpoch(launchContext);
      handedToRegistration = true;
      const agent = await this.registerSession(imported.session, importedConfig, resolvedAgentId, {
        labels: input.labels,
        workspaceId: input.workspaceId,
        timelineRows,
        timelineNextSeq: timelineRows.length + 1,
        persistence: imported.persistence,
        historyPrimed: true,
        initialTitle,
        publishWhenReady: true,
      });
      for (const event of imported.providerSubagentEvents ?? []) {
        const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
        this.dispatch({ type: "provider_subagent", event: update });
      }
      return agent;
    } finally {
      if (!handedToRegistration) {
        await this.closeUnregisteredSession(imported.session);
      }
    }
  }

  // Hot-reload an active agent session with config overrides. By default the
  // in-memory timeline is preserved (used for voice-mode toggles and similar
  // config swaps). When `rehydrateFromDisk` is set, the timeline is wiped so a
  // new epoch is minted and provider history is re-streamed — this is what the
  // user-facing "Reload agent" action wants when the on-disk session was
  // mutated outside Paseo.
  reloadAgentSession(
    agentId: string,
    overrides?: Partial<AgentSessionConfig>,
    options?: { rehydrateFromDisk?: boolean },
  ): Promise<ManagedAgent> {
    return this.trackAgentRegistrationOperation(
      this.runLifecycleMutation(
        agentId,
        () => this.reloadAgentSessionInternal(agentId, overrides, options),
        this.getSessionOwnership(agentId),
      ),
    );
  }

  private async reloadAgentSessionInternal(
    agentId: string,
    overrides?: Partial<AgentSessionConfig>,
    options?: { rehydrateFromDisk?: boolean; skipRunCancellation?: boolean },
  ): Promise<ManagedAgent> {
    this.assertAcceptingAgentRegistrations();
    let existing = this.requireSessionAgent(agentId);
    const ownership = this.getSessionOwnership(agentId);
    if (!options?.skipRunCancellation && this.hasInFlightRun(agentId)) {
      await this.awaitSessionOwnership(
        agentId,
        ownership,
        this.cancelAgentRunBefore(agentId, "reload"),
      );
      this.assertSessionOwnership(agentId, ownership);
      existing = this.requireSessionAgent(agentId);
    }
    const rehydrateFromDisk = options?.rehydrateFromDisk ?? false;
    const preservedHistoryPrimed = existing.historyPrimed;
    const preservedLastUsage = existing.lastUsage;
    const preservedLastError = existing.lastError;
    const preservedAttention = existing.attention;
    const handle = existing.persistence;
    const provider = handle?.provider ?? existing.provider;
    const client = this.requireClient(provider);
    const callerEnv = this.callerEnvByAgent.get(agentId);
    const refreshConfig = {
      ...existing.config,
      ...overrides,
      provider,
    } as AgentSessionConfig;
    const { storedConfig, launchConfig } = await this.prepareSessionConfig(
      refreshConfig,
      agentId,
      callerEnv,
      existing.labels,
      ownership,
    );
    this.assertSessionOwnership(agentId, ownership);
    if (this.agents.get(agentId) !== existing)
      throw new Error(`Agent ${agentId} session changed during reload`);
    const launchContext = await this.buildLaunchContext(
      agentId,
      client,
      storedConfig.provider,
      storedConfig.cwd,
      callerEnv,
      existing.workspaceId,
    );
    this.assertSessionOwnership(agentId, ownership);
    if (this.agents.get(agentId) !== existing)
      throw new Error(`Agent ${agentId} session changed during reload`);
    const providerLaunchConfig = this.resolveProviderLaunchConfig(launchConfig, launchContext);

    const session = await this.awaitSessionOwnership(
      agentId,
      ownership,
      handle
        ? client.resumeSession(handle, providerLaunchConfig, launchContext)
        : client.createSession(providerLaunchConfig, launchContext),
      true,
    );

    let handedToRegistration = false;
    let externalMcpAccepted = false;
    try {
      await this.requireExternalMcpSupport(session, storedConfig, launchContext);
      externalMcpAccepted = true;
      this.assertSessionOwnership(agentId, ownership);
      if (this.agents.get(agentId) !== existing)
        throw new Error(`Agent ${agentId} session changed during reload`);
      this.assertAcceptingAgentRegistrations();

      this.cancelRunningProviderSubagents(agentId);
      const closedExisting = this.prepareAgentForClosure(existing, "agent reloaded");
      const transfer = { closed: closedExisting, session, ownership };
      this.reloadingSessions.set(agentId, transfer);
      try {
        await this.awaitSessionOwnership(
          agentId,
          ownership,
          this.persistSnapshot(closedExisting, undefined, ownership),
        );
      } finally {
        await this.closeReloadedSession(existing.session, agentId);
      }
      this.assertSessionOwnership(agentId, ownership);

      if (rehydrateFromDisk) {
        // Wipe the in-memory timeline so registerSession mints a new epoch and
        // hydrateTimelineFromProvider re-streams the freshly read provider history.
        this.timelineStore.delete(agentId);
        for (const event of this.providerSubagents.deleteParent(agentId)) {
          this.dispatch({ type: "provider_subagent", event });
        }
      }

      // Preserve existing labels and timeline during reload.
      this.assertLaunchEgressEpoch(launchContext);
      handedToRegistration = true;
      return await this.registerSession(session, storedConfig, agentId, {
        labels: existing.labels,
        workspaceId: existing.workspaceId,
        owner: existing.owner,
        createdAt: existing.createdAt,
        updatedAt: existing.updatedAt,
        lastUserMessageAt: existing.lastUserMessageAt,
        historyPrimed: rehydrateFromDisk ? false : preservedHistoryPrimed,
        lastUsage: preservedLastUsage,
        lastError: preservedLastError,
        attention: preservedAttention,
        ownership,
      });
    } finally {
      if (this.reloadingSessions.get(agentId)?.ownership === ownership) {
        this.reloadingSessions.delete(agentId);
      }
      if (!handedToRegistration && externalMcpAccepted) {
        await this.closeUnregisteredSession(session);
      }
    }
  }

  private async closeReloadedSession(session: AgentSession, agentId: string): Promise<void> {
    try {
      const result = await this.waitWithTimeout({
        operation: session.close(),
        timeoutMs: this.rescueTimeouts.reloadSessionCloseMs,
        onLateError: (error) => {
          this.logger.warn(
            { err: error, agentId },
            "Previous session close failed after refresh timeout",
          );
        },
      });

      if (result === "timed_out") {
        this.logger.warn(
          { agentId, timeoutMs: this.rescueTimeouts.reloadSessionCloseMs },
          "Timed out closing previous session during refresh",
        );
      }
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Failed to close previous session during refresh");
    }
  }

  private async waitWithTimeout(options: TimeoutOptions): Promise<TimeoutResult> {
    let didTimeOut = false;
    let timer: NodeJS.Timeout | null = null;
    const operation = options.operation
      .then((): TimeoutResult => "completed")
      .catch((error) => {
        if (didTimeOut) {
          options.onLateError?.(error);
          return "timed_out" as const;
        }
        throw error;
      });

    try {
      return await Promise.race([
        operation,
        new Promise<TimeoutResult>((resolvePromise) => {
          timer = setTimeout(() => {
            didTimeOut = true;
            resolvePromise("timed_out");
          }, options.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  closeAgent(agentId: string): Promise<void> {
    this.confirmedRecovery.invalidate(agentId);
    const existing = this.inFlightAgentCloses.get(agentId);
    if (existing) {
      return existing;
    }
    this.invalidateSessionOwnership(agentId);
    const close = this.closeAgentRuntime(agentId, this.getSessionOwnership(agentId));
    this.inFlightAgentCloses.set(agentId, close);
    const clearClose = () => {
      if (this.inFlightAgentCloses.get(agentId) === close) {
        this.inFlightAgentCloses.delete(agentId);
      }
    };
    void close.then(clearClose, clearClose);
    return close;
  }

  private async closeAgentRuntime(agentId: string, ownership: AbortController): Promise<void> {
    const transfer = this.reloadingSessions.get(agentId);
    const live = this.agents.get(agentId);
    const agent = live ?? transfer?.closed;
    if (!agent) throw new Error(`Unknown agent '${agentId}'`);
    this.logger.trace(
      {
        agentId,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: agent.activeForegroundTurnId ?? undefined,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        pendingPermissions: agent.pendingPermissions.size,
      },
      "agent.manager.close.start",
    );
    if (live) await this.drainSessionEvents(agentId);
    this.assertSessionOwnership(agentId, ownership);
    this.cancelRunningProviderSubagents(agentId);
    const closedAgent = live ? this.prepareAgentForClosure(live, "agent closed") : transfer!.closed;
    this.callerEnvByAgent.delete(agentId);
    this.selectedMcpServerIdsByAgent.delete(agentId);
    this.selectedSkillIdsByAgent.delete(agentId);
    let closeError: unknown;
    try {
      if (live) await live.session.close();
      else await this.closeReloadedSession(transfer!.session, agentId);
    } catch (error) {
      const failure = new Error(`Could not close Agent ${agentId}`, { cause: error });
      closeError = failure;
      this.runtimeCloseFailures.set(agentId, failure);
    }

    let persistError: unknown;
    try {
      await this.persistSnapshot(closedAgent, undefined, ownership);
    } catch (error) {
      persistError = error;
    }
    this.emitClosedAgent(closedAgent, { persist: false });
    if (this.isSessionOwner(agentId, ownership)) this.invalidateSessionOwnership(agentId);
    this.logger.trace(
      {
        agentId,
        provider: closedAgent.provider,
        sessionId: closedAgent.persistence?.sessionId ?? undefined,
      },
      "agent.manager.close.complete",
    );

    if (closeError !== undefined) {
      throw closeError;
    }
    if (persistError !== undefined) {
      throw persistError;
    }
  }

  async collectIdleAgents(options: {
    cutoff: Date;
    protectedAgentIds: ReadonlySet<string>;
  }): Promise<IdleAgentCollectionResult> {
    const result: IdleAgentCollectionResult = { collected: [], failures: [] };

    for (const agent of Array.from(this.agents.values())) {
      const current = this.agents.get(agent.id);
      if (!current || !this.isIdleAgentCollectable(current, options)) {
        continue;
      }

      const entry: IdleAgentCollectionEntry = {
        agentId: current.id,
        provider: current.provider,
        ...(current.persistence?.sessionId ? { sessionId: current.persistence.sessionId } : {}),
      };
      try {
        await this.closeAgent(current.id);
        result.collected.push(entry);
      } catch (error) {
        result.failures.push({ ...entry, error });
      }
    }

    return result;
  }

  private isIdleAgentCollectable(
    agent: LiveManagedAgent,
    options: { cutoff: Date; protectedAgentIds: ReadonlySet<string> },
  ): agent is ManagedAgentIdle {
    return (
      agent.lifecycle === "idle" &&
      agent.updatedAt.getTime() <= options.cutoff.getTime() &&
      !agent.internal &&
      !options.protectedAgentIds.has(agent.id) &&
      agent.activeForegroundTurnId === null &&
      !this.runs.hasRun(agent.id) &&
      !agent.pendingReplacement &&
      agent.pendingPermissions.size === 0 &&
      agent.inFlightPermissionResponses.size === 0
    );
  }

  private cancelRunningProviderSubagents(parentAgentId: string): void {
    for (const subagent of this.providerSubagents.list(parentAgentId)) {
      if (subagent.status !== "running") {
        continue;
      }
      const event = this.providerSubagents.apply(parentAgentId, subagent.provider, {
        type: "upsert",
        id: subagent.id,
        status: "canceled",
      });
      this.dispatch({ type: "provider_subagent", event });
    }
  }

  async archiveAgent(agentId: string): Promise<{ archivedAt: string }> {
    return this.runLifecycleMutation(agentId, () => this.archiveAgentUnlocked(agentId));
  }

  private async archiveAgentUnlocked(agentId: string): Promise<{ archivedAt: string }> {
    const agent = this.requireAgent(agentId);
    if (!this.registry) {
      throw new Error("Agent storage is not configured");
    }

    await this.registry.applySnapshot(agent, {
      internal: agent.internal,
    });
    const stored = await this.registry.get(agentId);
    if (!stored) {
      throw new Error(`Agent ${agentId} not found in storage after snapshot`);
    }

    const { archivedAt } = await this.markRecordArchived(stored);
    agent.updatedAt = new Date(archivedAt);
    await this.closeAgent(agentId);
    this.discardRetainedAgentState(agentId);

    await this.cascadeArchiveChildren(agentId);

    return { archivedAt };
  }

  // Children created via the MCP `create_agent` tool carry the parent-agent-id
  // label pointing back at the caller. Archiving the parent cascades to those
  // children so subagent fleets don't outlive their orchestrator. Detached
  // handoff agents omit this label, so they stand outside the cascade.
  private async cascadeArchiveChildren(parentAgentId: string): Promise<void> {
    const registry = this.registry;
    if (!registry) {
      return;
    }
    const records = await registry.list();
    const parent = records.find((record) => record.id === parentAgentId);
    if (!parent) {
      throw new Error(`Archived parent ${parentAgentId} not found in storage`);
    }
    for (const record of records) {
      if (record.archivedAt) {
        continue;
      }
      if (record.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId) {
        continue;
      }
      const child = await registry.get(record.id);
      if (!child || child.archivedAt || child.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId) {
        continue;
      }
      await this.runLifecycleMutation(child.id, async () => {
        const currentChild = await registry.get(child.id);
        if (
          !currentChild ||
          currentChild.archivedAt ||
          currentChild.labels?.[PARENT_AGENT_ID_LABEL] !== parentAgentId
        ) {
          return;
        }
        if (shouldDetachFromArchivedParent(parent, currentChild)) {
          await this.detachAgentUnlocked(currentChild.id);
        } else if (this.agents.has(currentChild.id)) {
          await this.archiveAgentUnlocked(currentChild.id);
        } else {
          await this.archiveSnapshot(currentChild.id, new Date().toISOString());
        }
      });
    }
  }

  private async markRecordArchived(record: StoredAgentRecord): Promise<ArchivedStoredAgentRecord> {
    const registry = this.requireRegistry();
    const archivedAt = new Date().toISOString();
    const archivedRecord = buildArchivedAgentRecord(record, { archivedAt, updatedAt: archivedAt });

    await registry.upsert(archivedRecord);

    await this.syncNativeArchiveState(record.provider, record.persistence, "archive");

    if (this.agents.has(record.id)) {
      this.notifyAgentState(record.id);
    } else if (!archivedRecord.internal) {
      this.dispatchArchivedStoredAgent(archivedRecord);
    }

    await this.fireAgentArchived(record.id);

    return archivedRecord;
  }

  private async fireAgentArchived(agentId: string): Promise<void> {
    const callback = this.onAgentArchived;
    if (!callback) {
      return;
    }
    try {
      await callback(agentId);
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "onAgentArchived callback failed");
    }
  }

  private dispatchArchivedStoredAgent(record: StoredAgentRecord): void {
    const updatedAt = new Date(record.updatedAt);
    this.dispatch({
      type: "agent_state",
      agent: {
        id: record.id,
        provider: record.provider,
        cwd: record.cwd,
        workspaceId: record.workspaceId,
        owner: record.owner,
        session: null,
        capabilities: STORED_AGENT_CAPABILITIES,
        config: buildStoredAgentConfig(record),
        runtimeInfo: undefined,
        lifecycle: "closed",
        createdAt: new Date(record.createdAt),
        updatedAt,
        availableModes: [],
        features: record.features,
        currentModeId: record.lastModeId ?? null,
        pendingPermissions: new Map(),
        bufferedPermissionResolutions: new Map(),
        inFlightPermissionResponses: new Set(),
        pendingReplacement: false,
        activeForegroundTurnId: null,
        activeTurnId: null,
        activeTurnStartedAt: null,
        foregroundTurnWaiters: new Set(),
        finalizedForegroundTurnIds: new Set(),
        unsubscribeSession: null,
        persistence: record.persistence ?? null,
        historyPrimed: true,
        lastUserMessageAt: record.lastUserMessageAt ? new Date(record.lastUserMessageAt) : null,
        lastUsage: undefined,
        lastError: record.lastError ?? undefined,
        attention: { requiresAttention: false },
        internal: record.internal,
        labels: record.labels,
      },
    });
  }

  async setAgentMode(agentId: string, modeId: string): Promise<AgentProviderNotice | null> {
    this.confirmedRecovery.invalidatePolicy(agentId);
    return this.runForegroundMutation(agentId, () => this.setAgentModeNow(agentId, modeId));
  }

  private async setAgentModeNow(
    agentId: string,
    modeId: string,
  ): Promise<AgentProviderNotice | null> {
    const agent = this.requireSessionAgent(agentId);
    const check = this.configMutationCheck(agent);
    await this.confirmedRecovery.beforeInput(agent);
    check();
    const notice = (await agent.session.setMode(modeId)) ?? null;
    check();
    await this.drainSessionEvents(agentId);
    check();
    const currentMode = (await agent.session.getCurrentMode()) ?? modeId;
    check();
    agent.config.modeId = currentMode ?? undefined;
    agent.currentModeId = currentMode;
    // Update runtimeInfo to reflect the new mode
    if (agent.runtimeInfo) {
      agent.runtimeInfo = { ...agent.runtimeInfo, modeId: currentMode };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
    return notice;
  }

  private configMutationCheck(agent: ActiveManagedAgent): () => void {
    const owns = this.confirmedRecovery.fence(agent);
    return () => {
      if (!owns()) throw new Error("Agent config mutation ownership expired");
    };
  }

  async setAgentModel(agentId: string, modelId: string | null): Promise<void> {
    const settleLost = this.confirmedRecovery.invalidatePolicy(agentId, true);
    return this.runForegroundMutation(agentId, () => {
      settleLost?.();
      return this.setAgentModelNow(agentId, modelId);
    });
  }

  private async setAgentModelNow(agentId: string, modelId: string | null): Promise<void> {
    const agent = this.requireSessionAgent(agentId);
    const session = agent.session;
    const check = () => {
      if (this.agents.get(agentId) !== agent || agent.session !== session)
        throw new Error("Agent model mutation ownership expired");
    };
    const normalizedModelId =
      typeof modelId === "string" && modelId.trim().length > 0 ? modelId : null;

    if (agent.session.setModel) {
      await agent.session.setModel(normalizedModelId);
      check();
    }
    await this.drainSessionEvents(agentId);
    check();

    agent.config.model = normalizedModelId ?? undefined;
    agent.labels = {
      ...agent.labels,
      "paseo.recovery.model.source": "config",
      "paseo.recovery.model.revision": String(this.confirmedRecovery.policy(agent).revision + 1),
    };
    if (agent.runtimeInfo) {
      agent.runtimeInfo = { ...agent.runtimeInfo, model: normalizedModelId };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async getAgentRecoveryModels(agentId: string) {
    return this.fetchRecoveryModels(agentId);
  }

  private async fetchRecoveryModels(agentId: string, owner?: () => boolean) {
    const agent = this.requireSessionAgent(agentId);
    const ownsConfig = this.confirmedRecovery.fence(agent);
    const client = this.clients.get(agent.provider);
    const owns = () =>
      ownsConfig() &&
      (owner?.() ?? true) &&
      this.clients.get(agent.provider) === client &&
      typeof agent.session.startRecoveryTurn === "function";
    if (!owns()) return [];
    const catalog = await this.fetchRecoveryCatalog(agentId, owns);
    return owns() ? (catalog ?? []) : [];
  }

  private async canRestoreRecoveryPolicy(
    agentId: string,
    model: string | null,
    owns: () => boolean,
  ): Promise<boolean> {
    const catalog = await this.fetchRecoveryCatalog(agentId, owns);
    return catalog !== null && (model === null || catalog.some((entry) => entry.id === model));
  }

  private async fetchRecoveryCatalog(
    agentId: string,
    owner: () => boolean = () => true,
  ): Promise<AgentModelDefinition[] | null> {
    const agent = this.requireSessionAgent(agentId);
    const ownsConfig = this.confirmedRecovery.fence(agent);
    const client = this.clients.get(agent.provider);
    const owns = () => ownsConfig() && owner() && this.clients.get(agent.provider) === client;
    if (!agent.session.setModel || !owns()) return null;
    if (!client || !(await client.isAvailable())) return null;
    if (!owns()) return null;
    const catalog = await client.fetchCatalog({ scope: "workspace", cwd: agent.cwd, force: false });
    if (!owns()) return null;
    if (!(await client.isAvailable()) || !owns() || !agent.session.setModel) return null;
    return recoveryModels(catalog.models, agent.provider, agent.config.thinkingOptionId);
  }

  async listAgentRecoveryActions(agentId: string) {
    await this.drainSessionEvents(agentId);
    return this.confirmedRecovery.list(agentId);
  }

  getAgentRecoveryAction(agentId: string, actionId: string) {
    return this.confirmedRecovery.get(agentId, actionId);
  }
  getAgentRecoveryRestoration(agentId: string, actionId: string) {
    return this.confirmedRecovery.getRestoration(agentId, actionId);
  }

  getAgentRecoveryPolicy(agentId: string, stored?: RecoveryPolicySubject) {
    const agent =
      this.getAgent(agentId) ?? (stored?.id === agentId ? stored : this.requireAgent(agentId));
    return this.confirmedRecovery.policy(agent);
  }

  async confirmAgentRecoveryAction(
    agentId: string,
    actionId: string,
    context?: RecoveryConfirmationContext,
  ) {
    return this.runForegroundMutation(agentId, async () => {
      context?.assertAuthorized();
      await this.drainSessionEvents(agentId);
      context?.assertAuthorized();
      return this.confirmedRecovery.confirm(
        agentId,
        actionId,
        (action, input, check) => this.dispatchConfirmedRecovery(agentId, action, input, check),
        context,
      );
    });
  }

  private async dispatchConfirmedRecovery(
    agentId: string,
    action: RecoveryAction,
    input: RecoveryNativeInput,
    check: RecoveryCheckpoint,
  ): Promise<RecoveryDispatch> {
    const agent = this.requireSessionAgent(agentId);
    await check();
    check.assertCurrent();
    if (!agent.session.startRecoveryTurn)
      throw new Error("Provider cannot prove recovery native acceptance");
    if (agent.activeForegroundTurnId) {
      await this.cancelAgentRunNow(agentId, { expectedTurnId: action.turnId });
      await check();
      check.assertCurrent();
      await this.drainSessionEvents(agentId);
      await check();
      check.assertCurrent();
      if (agent.activeForegroundTurnId) throw new Error("Original run still active");
    }
    if (!agent.session.setModel) throw new Error("Provider cannot switch model");
    await agent.session.setModel(action.modelId);
    await check();
    check.assertCurrent();
    const stream = this.streamOwnedAgent(agentId, input.prompt, input.options, input, check);
    let accepted: Awaited<ReturnType<typeof stream.next>>;
    try {
      accepted = await stream.next();
    } catch (error) {
      // Roll back the temporary model switch when the recovery turn never started.
      await agent.session.setModel(action.policy.modelId);
      throw error;
    }
    this.trackBackgroundTask(this.drainRecoveryStream(stream));
    if (
      accepted.done ||
      accepted.value.type !== "turn_started" ||
      !accepted.value.turnId ||
      accepted.value.turnId === action.turnId ||
      agent.activeForegroundTurnId !== accepted.value.turnId
    ) {
      await agent.session.setModel(action.policy.modelId);
      throw new Error("Provider did not accept recovery");
    }
    await check();
    check.assertCurrent();
    let commitFixed: (() => void) | undefined;
    if (action.kind === "fixed") {
      const config = { ...agent.config, model: action.modelId ?? undefined };
      const labels = {
        ...agent.labels,
        "paseo.recovery.model.source": "recovery-fixed",
        "paseo.recovery.model.revision": String(action.policy.revision + 1),
      };
      await this.persistSnapshot({ ...agent, config, labels });
      await check();
      check.assertCurrent();
      commitFixed = () => {
        agent.config = config;
        agent.labels = labels;
        this.touchUpdatedAt(agent);
        this.emitState(agent, { persist: false });
      };
    }
    return { turnId: accepted.value.turnId, commitFixed };
  }

  private async drainRecoveryStream(stream: AsyncGenerator<AgentStreamEvent>): Promise<void> {
    for await (const _ of stream) {
      /* Drain owned stream. */
    }
  }

  async setAgentThinkingOption(
    agentId: string,
    thinkingOptionId: string | null,
  ): Promise<AgentProviderNotice | null> {
    this.confirmedRecovery.invalidatePolicy(agentId);
    return this.runForegroundMutation(agentId, () =>
      this.setAgentThinkingOptionNow(agentId, thinkingOptionId),
    );
  }
  private async setAgentThinkingOptionNow(
    agentId: string,
    thinkingOptionId: string | null,
  ): Promise<AgentProviderNotice | null> {
    const agent = this.requireSessionAgent(agentId);
    const check = this.configMutationCheck(agent);
    await this.confirmedRecovery.beforeInput(agent);
    check();
    const normalizedThinkingOptionId =
      typeof thinkingOptionId === "string" && thinkingOptionId.trim().length > 0
        ? thinkingOptionId
        : null;

    let notice: AgentProviderNotice | null = null;
    if (agent.session.setThinkingOption) {
      notice = (await agent.session.setThinkingOption(normalizedThinkingOptionId)) ?? null;
      check();
    }
    await this.drainSessionEvents(agentId);
    check();

    agent.config.thinkingOptionId = normalizedThinkingOptionId ?? undefined;
    if (agent.runtimeInfo) {
      agent.runtimeInfo = {
        ...agent.runtimeInfo,
        thinkingOptionId: normalizedThinkingOptionId,
      };
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
    return notice;
  }

  async setAgentFeature(agentId: string, featureId: string, value: unknown): Promise<void> {
    this.confirmedRecovery.invalidatePolicy(agentId);
    return this.runForegroundMutation(agentId, () =>
      this.setAgentFeatureNow(agentId, featureId, value),
    );
  }
  private async setAgentFeatureNow(
    agentId: string,
    featureId: string,
    value: unknown,
  ): Promise<void> {
    const agent = this.requireSessionAgent(agentId);
    const check = this.configMutationCheck(agent);
    await this.confirmedRecovery.beforeInput(agent);
    check();

    if (!agent.session.setFeature) {
      throw new Error("Agent session does not support setting features");
    }

    await agent.session.setFeature(featureId, value);
    check();
    await this.drainSessionEvents(agentId);
    check();
    agent.config.featureValues = { ...agent.config.featureValues, [featureId]: value };
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async setTitle(agentId: string, title: string): Promise<void> {
    const agent = this.requireAgent(agentId);
    const normalizedTitle = title.trim();
    if (!normalizedTitle) {
      return;
    }
    if (
      this.agentsAwaitingInitialSnapshotPersist.has(agent.id) &&
      this.registry &&
      (await this.registry.get(agent.id)) === null
    ) {
      return;
    }
    this.touchUpdatedAt(agent);
    await this.persistSnapshot(agent, { title: normalizedTitle });
    this.emitState(agent, { persist: false });
  }

  async setLabels(agentId: string, labels: Record<string, string>): Promise<void> {
    await this.runLifecycleMutation(agentId, async () => {
      const agent = this.requireAgent(agentId);
      await this.writeLabels(agent.id, labels);
    });
  }

  private async writeLabels(agentId: string, patch: AgentLabelPatch): Promise<WriteLabelsResult> {
    const liveAgent = this.agents.get(agentId);
    if (liveAgent) {
      liveAgent.labels = applyLabelPatch(liveAgent.labels, patch);
      this.touchUpdatedAt(liveAgent);
      await this.persistSnapshot(liveAgent);
      this.emitState(liveAgent, { persist: false });
      const record = this.registry ? await this.registry.get(agentId) : null;
      return { record, live: true };
    }

    const nextRecord = await this.writeStoredMetadata(agentId, { labels: patch });
    return { record: nextRecord, live: false };
  }

  private async writeStoredMetadata(
    agentId: string,
    patch: AgentMetadataPatch,
  ): Promise<StoredAgentRecord> {
    const registry = this.requireRegistry();
    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    const nextRecord = {
      ...record,
      ...(patch.title ? { title: patch.title } : {}),
      ...(patch.labels ? { labels: applyLabelPatch(record.labels, patch.labels) } : {}),
      updatedAt: this.nextStoredUpdatedAt(record),
    };
    await registry.upsert(nextRecord);
    return nextRecord;
  }

  async detachAgent(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }> {
    return this.runLifecycleMutation(agentId, () => this.detachAgentUnlocked(agentId));
  }

  private async detachAgentUnlocked(agentId: string): Promise<{
    record: StoredAgentRecord;
    live: boolean;
    previousParentAgentId: string | null;
  }> {
    const registry = this.requireRegistry();
    const liveAgent = this.agents.get(agentId);
    if (liveAgent) {
      const previousParentAgentId = getParentAgentIdFromLabels(liveAgent.labels);
      if (!previousParentAgentId) {
        await this.persistSnapshot(liveAgent);
        const record = await registry.get(agentId);
        if (!record) {
          throw new Error(`Agent not found in storage after detach: ${agentId}`);
        }
        return { record, live: true, previousParentAgentId: null };
      }

      const { record } = await this.writeLabels(agentId, detachedAgentLabelPatch(liveAgent.labels));
      if (!record) {
        throw new Error(`Agent not found in storage after detach: ${agentId}`);
      }
      return { record, live: true, previousParentAgentId };
    }

    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    const previousParentAgentId = getParentAgentIdFromLabels(record.labels);
    if (!previousParentAgentId) {
      return { record, live: false, previousParentAgentId: null };
    }

    const result = await this.writeLabels(agentId, detachedAgentLabelPatch(record.labels));
    if (!result.record) {
      throw new Error(`Agent not found in storage after detach: ${agentId}`);
    }
    return { record: result.record, live: false, previousParentAgentId };
  }

  notifyAgentState(agentId: string): void {
    const agent = this.agents.get(agentId);
    if (!agent || agent.internal) {
      return;
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  async clearAgentAttention(agentId: string): Promise<void> {
    const agent = this.requireAgent(agentId);
    if (agent.attention.requiresAttention) {
      agent.attention = { requiresAttention: false };
      await this.persistSnapshot(agent);
      this.emitState(agent, { persist: false });
    }
  }

  async archiveSnapshot(agentId: string, archivedAt: string): Promise<StoredAgentRecord> {
    const registry = this.requireRegistry();
    const liveAgent = this.getAgent(agentId);
    if (liveAgent) {
      await this.persistSnapshot(liveAgent, {
        internal: liveAgent.internal,
      });
    }

    const record = await registry.get(agentId);
    if (!record) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    const nextRecord = buildArchivedAgentRecord(record, { archivedAt });
    await registry.upsert(nextRecord);

    await this.syncNativeArchiveState(record.provider, record.persistence, "archive");

    if (this.agents.has(agentId)) {
      this.notifyAgentState(agentId);
    } else {
      this.discardRetainedAgentState(agentId);
      if (!nextRecord.internal) {
        this.dispatchArchivedStoredAgent(nextRecord);
      }
    }

    await this.fireAgentArchived(agentId);
    await this.cascadeArchiveChildren(agentId);

    return nextRecord;
  }

  async unarchiveSnapshot(
    agentId: string,
    updates?: { workspaceId?: string; labels?: AgentLabelPatch },
  ): Promise<boolean> {
    const registry = this.requireRegistry();
    const record = await registry.get(agentId);
    if (!record || !record.archivedAt) {
      return false;
    }

    await this.syncNativeArchiveState(record.provider, record.persistence, "restore");

    await registry.upsert({
      ...record,
      ...(updates?.workspaceId ? { workspaceId: updates.workspaceId } : {}),
      ...(updates?.labels ? { labels: applyLabelPatch(record.labels, updates.labels) } : {}),
      archivedAt: null,
      updatedAt: new Date().toISOString(),
    });

    if (this.getAgent(agentId)) {
      this.notifyAgentState(agentId);
    }
    return true;
  }

  async unarchiveSnapshotByHandle(handle: AgentPersistenceHandle): Promise<void> {
    const registry = this.requireRegistry();
    const records = await registry.list();
    const matched = records.find(
      (record) =>
        record.persistence?.provider === handle.provider &&
        record.persistence?.sessionId === handle.sessionId,
    );
    if (!matched) {
      return;
    }

    await this.unarchiveSnapshot(matched.id);
  }

  async updateAgentMetadata(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void> {
    await this.runLifecycleMutation(agentId, () =>
      this.updateAgentMetadataUnlocked(agentId, updates),
    );
  }

  private async updateAgentMetadataUnlocked(
    agentId: string,
    updates: {
      title?: string;
      labels?: Record<string, string>;
    },
  ): Promise<void> {
    const liveAgent = this.getAgent(agentId);
    if (liveAgent) {
      if (updates.title) {
        await this.setTitle(agentId, updates.title);
      }
      if (updates.labels) {
        await this.writeLabels(agentId, updates.labels);
      }
      return;
    }

    await this.writeStoredMetadata(agentId, updates);
  }

  private async runLifecycleMutation<T>(
    agentId: string,
    mutation: () => Promise<T>,
    ownership?: AbortController,
  ): Promise<T> {
    // Parent cascade classifies a child inside the same lane used by open-tab
    // label writes, so a received ownership update cannot be overtaken.
    const previous = this.lifecycleMutationTails.get(agentId) ?? Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(() => {
        if (ownership) this.assertSessionOwnership(agentId, ownership);
        return mutation();
      });
    const result = ownership
      ? this.awaitSessionOwnership(agentId, ownership, operation)
      : operation;
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.lifecycleMutationTails.set(agentId, tail);
    void tail.finally(() => {
      if (this.lifecycleMutationTails.get(agentId) === tail) {
        this.lifecycleMutationTails.delete(agentId);
      }
    });
    return result;
  }

  private getSessionOwnership(agentId: string): AbortController {
    let ownership = this.sessionOwnership.get(agentId);
    if (!ownership) {
      ownership = new AbortController();
      this.sessionOwnership.set(agentId, ownership);
    }
    return ownership;
  }

  private isSessionOwner(agentId: string, ownership: AbortController): boolean {
    return !ownership.signal.aborted && this.sessionOwnership.get(agentId) === ownership;
  }

  private assertSessionOwnership(agentId: string, ownership: AbortController): void {
    if (!this.isSessionOwner(agentId, ownership)) {
      throw new Error(`Agent ${agentId} session ownership expired`);
    }
  }

  private invalidateSessionOwnership(agentId: string): void {
    this.sessionOwnership.get(agentId)?.abort();
    this.sessionOwnership.delete(agentId);
    this.lifecycleMutationTails.delete(agentId);
  }

  private async awaitSessionOwnership<T>(
    agentId: string,
    ownership: AbortController,
    operation: Promise<T>,
    nativeSession = false,
  ): Promise<T> {
    let abort!: () => void;
    const expired = new Promise<never>((_, reject) => {
      abort = () => reject(new Error(`Agent ${agentId} session ownership expired`));
      ownership.signal.addEventListener("abort", abort, { once: true });
      if (!this.isSessionOwner(agentId, ownership)) abort();
    });
    const owned = operation.then(async (value) => {
      if (!this.isSessionOwner(agentId, ownership)) {
        if (nativeSession) await this.closeReloadedSession(value as AgentSession, agentId);
        this.assertSessionOwnership(agentId, ownership);
      }
      return value;
    });
    try {
      return await Promise.race([owned, expired]);
    } finally {
      ownership.signal.removeEventListener("abort", abort);
    }
  }

  async runAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AgentRunResult> {
    const events = this.streamAgent(agentId, prompt, options);
    const timeline: AgentTimelineItem[] = [];
    let finalText = "";
    let usage: AgentUsage | undefined;
    let canceled = false;

    for await (const event of events) {
      if (event.type === "timeline") {
        timeline.push(event.item);
      } else if (event.type === "turn_completed") {
        usage = event.usage;
      } else if (event.type === "turn_failed") {
        throw new Error(this.formatTurnFailedMessage(event));
      } else if (event.type === "turn_canceled") {
        canceled = true;
      }
    }

    finalText = this.getLastAssistantMessageFromTimeline(timeline) ?? "";

    const agent = this.requireAgent(agentId);
    const sessionId = agent.persistence?.sessionId;
    if (!sessionId) {
      throw new Error(`Agent ${agentId} has no persistence.sessionId after run completed`);
    }
    return {
      sessionId,
      finalText,
      usage,
      timeline,
      canceled,
    };
  }

  /**
   * Try to run a prompt out-of-band — i.e. without allocating a foreground turn
   * and without canceling any active turn. Returns true when the session
   * accepted the prompt as a side-effect command (e.g. /goal pause). Events
   * emitted by the handler flow through dispatchStream so they persist and
   * broadcast like normal timeline events.
   */
  tryRunOutOfBand(agentId: string, prompt: AgentPromptInput, options?: AgentRunOptions): boolean {
    const agent = this.requireSessionAgent(agentId);
    const handler = agent.session.tryHandleOutOfBand?.(prompt);
    if (!handler) {
      return false;
    }
    if (options?.clientMessageId) {
      this.recordSubmittedPrompt(agent, prompt, options.clientMessageId);
      this.emitState(agent);
    }
    const dispatch = (event: AgentStreamEvent): void => {
      // Persist timeline items so they show up in fetchAgentTimeline; broadcast
      // for live subscribers. Other event types are broadcast only.
      if (event.type === "timeline") {
        this.touchUpdatedAt(agent);
        const row = this.recordTimeline(agent.id, event.item);
        this.dispatchStream(agent.id, event, {
          seq: row.seq,
          epoch: this.timelineStore.getEpoch(agent.id),
          timestamp: row.timestamp,
        });
        return;
      }
      this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
    };
    void (async () => {
      try {
        await handler.run({ emit: dispatch });
      } catch (error) {
        const text = error instanceof Error ? error.message : "Out-of-band command failed";
        dispatch({
          type: "timeline",
          provider: agent.provider,
          item: { type: "assistant_message", text: `[Error] ${text}` },
        });
      }
    })();
    return true;
  }

  async appendTimelineItem(agentId: string, item: AgentTimelineItem): Promise<void> {
    const agent = this.requireAgent(agentId);
    item = limitAgentTimelineItemContent(item);
    this.touchUpdatedAt(agent);
    const row = this.recordTimeline(agentId, item);
    this.dispatchStream(
      agentId,
      {
        type: "timeline",
        item,
        provider: agent.provider,
      },
      {
        seq: row.seq,
        epoch: this.timelineStore.getEpoch(agentId),
        timestamp: row.timestamp,
      },
    );
    await this.persistSnapshot(agent);
  }

  async emitLiveTimelineItem(agentId: string, item: AgentTimelineItem): Promise<void> {
    const agent = this.requireAgent(agentId);
    this.touchUpdatedAt(agent);
    this.dispatchStream(agentId, {
      type: "timeline",
      item,
      provider: agent.provider,
    });
  }

  private async startPendingForegroundTurn(params: {
    agent: ActiveManagedAgent;
    session: AgentSession;
    agentId: string;
    pendingRun: PendingForegroundRun;
    composer: AgentPromptContextComposer | null;
    prompt: AgentPromptInput;
    options?: AgentRunOptions;
    nativeInput?: RecoveryNativeInput;
    recoveryCheck?: RecoveryCheckpoint;
  }): Promise<string> {
    const { agent, session, agentId, pendingRun, composer, prompt, options } = params;
    let invokedProvider = false;
    let startedTurnId: string | undefined;
    try {
      const turnGitBaseline = await this.captureTurnGitBaselineForAgent(agent);
      await this.checkPendingRecovery(agent, pendingRun, session, params.recoveryCheck);
      this.assertPendingRecoveryOwner(agent, pendingRun, session, params.recoveryCheck);
      if (!params.nativeInput) {
        await this.runForegroundMutation(agentId, () => this.confirmedRecovery.beforeInput(agent));
        this.assertPendingRunOwner(agent, pendingRun, session);
      }
      let contextualPrompt = prompt;
      if (params.nativeInput) contextualPrompt = params.nativeInput.prompt;
      else if (composer)
        contextualPrompt = await composer.compose(agent, prompt, { runToken: pendingRun.token });
      await this.checkPendingRecovery(agent, pendingRun, session, params.recoveryCheck);
      this.assertPendingRecoveryOwner(agent, pendingRun, session, params.recoveryCheck);
      const effectivePrompt =
        !params.nativeInput &&
        this.skillStore &&
        typeof contextualPrompt === "string" &&
        parseSlashInvocation(contextualPrompt)
          ? await this.resolveSharedSkillPrompt(agent, contextualPrompt)
          : contextualPrompt;
      await this.checkPendingRecovery(agent, pendingRun, session, params.recoveryCheck);
      this.assertPendingRecoveryOwner(agent, pendingRun, session, params.recoveryCheck);
      if (this.delegatedEgressRevocation || this.agents.get(agentId) !== agent) {
        throw new Error("Agent runtime was revoked by Host network policy");
      }
      this.runLiveness.phase(agent, pendingRun, "admission");
      await this.invocationAccounting?.beforeStart(agent, pendingRun.token, options);
      await this.checkPendingRecovery(agent, pendingRun, session, params.recoveryCheck);
      this.assertPendingRecoveryOwner(agent, pendingRun, session, params.recoveryCheck);
      invokedProvider = true;
      this.runLiveness.phase(agent, pendingRun, "startup");
      this.confirmedRecovery.capture(agent, pendingRun.token, {
        prompt: effectivePrompt,
        ...(options ? { options } : {}),
      });
      const result = params.nativeInput
        ? await this.startRecoveryProviderTurn({
            agent,
            session,
            pendingRun,
            prompt: effectivePrompt,
            options,
            check: params.recoveryCheck,
            submitted: (turnId) => {
              startedTurnId = turnId;
            },
          })
        : await session.startTurn(effectivePrompt, options);
      startedTurnId = result.turnId;
      const invocationMetadata = result.invocationMetadata
        ? { ...result.invocationMetadata }
        : undefined;
      if (params.nativeInput)
        this.confirmedRecovery.assertNativeStart(agent, pendingRun.token, result.turnId);
      await this.checkPendingRecovery(agent, pendingRun, session, params.recoveryCheck);
      this.assertPendingRecoveryOwner(agent, pendingRun, session, params.recoveryCheck);
      await this.invocationAccounting?.afterStart(
        agent,
        pendingRun.token,
        result.turnId,
        invocationMetadata,
      );
      await this.checkPendingRecovery(agent, pendingRun, session, params.recoveryCheck);
      this.assertPendingRecoveryOwner(agent, pendingRun, session, params.recoveryCheck);
      if (turnGitBaseline)
        this.turnGitBaselines.set(
          this.turnGitBaselineKey(agent.id, result.turnId),
          turnGitBaseline,
        );
      return result.turnId;
    } catch (error) {
      return this.settleForegroundTurnStartupFailure({
        agent,
        session,
        agentId,
        pendingRun,
        composer,
        invokedProvider,
        startedTurnId,
        error,
      });
    }
  }

  private async startRecoveryProviderTurn(params: {
    agent: ActiveManagedAgent;
    session: AgentSession;
    pendingRun: PendingForegroundRun;
    prompt: AgentPromptInput;
    options?: AgentRunOptions;
    check?: RecoveryCheckpoint;
    submitted: (turnId: string) => void;
  }): Promise<AgentTurnStart> {
    const { agent, session, pendingRun, prompt, options, check } = params;
    if (!session.startRecoveryTurn || !check)
      throw new Error("Provider cannot prove recovery native acceptance");
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, check.signal]);
    const deadline = setTimeout(
      () => abort.abort(new Error("Recovery native acknowledgement timed out")),
      this.recoveryNativeAckTimeoutMs,
    );
    let submittedTurnId: string | undefined;
    try {
      const proof = await session.startRecoveryTurn(prompt, options, {
        signal,
        assertCurrent: () => {
          signal.throwIfAborted();
          this.assertPendingRecoveryOwner(agent, pendingRun, session, check);
        },
        submitted: (turnId) => {
          signal.throwIfAborted();
          this.assertPendingRecoveryOwner(agent, pendingRun, session, check);
          submittedTurnId = turnId;
          params.submitted(turnId);
          this.confirmedRecovery.bind(agent, turnId);
        },
      });
      signal.throwIfAborted();
      this.assertPendingRecoveryOwner(agent, pendingRun, session, check);
      if (
        !submittedTurnId ||
        proof.turnId !== submittedTurnId ||
        !proof.nativeReplyId ||
        proof.nativeReplyId.length > 512 ||
        proof.nativeReplyId.trim() !== proof.nativeReplyId
      )
        throw new Error("Provider returned invalid recovery native reply proof");
      return proof;
    } finally {
      clearTimeout(deadline);
      abort.abort(new Error("Recovery native acknowledgement wait finished"));
    }
  }

  private async checkPendingRecovery(
    agent: ActiveManagedAgent,
    pending: PendingForegroundRun,
    session: AgentSession,
    check?: RecoveryCheckpoint,
  ): Promise<void> {
    this.assertPendingRecoveryOwner(agent, pending, session, check);
    await check?.();
    this.assertPendingRecoveryOwner(agent, pending, session, check);
  }

  private assertPendingRecoveryOwner(
    agent: ActiveManagedAgent,
    pending: PendingForegroundRun,
    session: AgentSession,
    check?: RecoveryCheckpoint,
  ): void {
    this.assertPendingRunOwner(agent, pending, session);
    check?.assertCurrent();
  }

  private assertPendingRunOwner(
    agent: ActiveManagedAgent,
    pending: PendingForegroundRun,
    session: AgentSession,
  ): void {
    if (
      pending.settled ||
      this.runLiveness.isPendingCanceled(pending) ||
      this.agents.get(agent.id) !== agent ||
      agent.session !== session ||
      agent.pendingForegroundTurn !== pending ||
      !this.acceptingAgentRegistrations
    )
      throw new Error(`Agent ${agent.id} run was canceled before its turn started`);
  }

  private async settleForegroundTurnStartupFailure(params: {
    agent: ActiveManagedAgent;
    session: AgentSession;
    agentId: string;
    pendingRun: PendingForegroundRun;
    composer: AgentPromptContextComposer | null;
    invokedProvider: boolean;
    startedTurnId: string | undefined;
    error: unknown;
  }): Promise<never> {
    const { agent, session, agentId, pendingRun, composer, invokedProvider, startedTurnId, error } =
      params;
    composer?.discardTurn?.(agentId, pendingRun.token, pendingRun.settled ? "canceled" : "failed");
    const reloadSession = await settleStartedProviderTurn({
      session,
      turnId: startedTurnId,
      pendingRun,
      interrupt: () => this.interruptSession(session, agentId),
      wait: (terminal) =>
        this.waitWithTimeout({
          operation: terminal,
          timeoutMs: this.rescueTimeouts.interruptSessionMs,
        }),
      logger: this.logger,
      agentId,
    });
    await persistFailedInvocation({
      accounting: this.invocationAccounting,
      invocationId: pendingRun.token,
      invokedProvider,
      startedTurnId,
      stagedEvents: pendingRun.stagedEvents,
      logger: this.logger,
      agentId,
    });
    if (
      pendingRun.settled ||
      this.runLiveness.isPendingCanceled(pendingRun) ||
      this.agents.get(agentId) !== agent ||
      agent.session !== session ||
      agent.pendingForegroundTurn !== pendingRun ||
      !this.acceptingAgentRegistrations
    ) {
      this.runs.settleForegroundRun(agentId, pendingRun.token);
      throw error;
    }
    if (agent.pendingForegroundTurn === pendingRun) agent.pendingForegroundTurn = undefined;
    agent.pendingReplacement = false;
    const errorMsg = error instanceof Error ? error.message : "Failed to start turn";
    agent.lastError = errorMsg;
    try {
      await this.handleStreamEvent(agent, {
        type: "turn_failed",
        provider: agent.provider,
        error: errorMsg,
      });
    } catch (err) {
      this.logger.error({ err, agentId }, "Failed to handle turn startup failure");
    } finally {
      try {
        if (reloadSession) {
          await this.reloadAgentSessionInternal(agentId, undefined, {
            skipRunCancellation: true,
          }).catch((err) => {
            this.logger.error({ err, agentId }, "Failed to reload provider after startup failure");
          });
        }
        const latest = this.requireSessionAgent(agentId);
        this.finalizeForegroundTurn(
          latest,
          latest.session === agent.session ? startedTurnId : undefined,
        );
      } catch (err) {
        this.logger.error({ err, agentId }, "Failed to finalize turn startup failure");
      } finally {
        this.runs.settleForegroundRun(agentId, pendingRun.token);
      }
    }
    throw error;
  }

  streamAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): AsyncGenerator<AgentStreamEvent> {
    this.confirmedRecovery.invalidate(agentId);
    return this.streamOwnedAgent(agentId, prompt, options);
  }

  private streamOwnedAgent(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
    nativeInput?: RecoveryNativeInput,
    recoveryCheck?: RecoveryCheckpoint,
  ): AsyncGenerator<AgentStreamEvent> {
    try {
      const input = structuredClone({ prompt, options });
      prompt = input.prompt;
      options = input.options;
    } catch {
      // Legacy non-serializable inputs remain runnable but cannot be recovered.
    }
    const existingAgent = this.requireSessionAgent(agentId);
    this.logger.trace(
      {
        agentId,
        provider: existingAgent.provider,
        sessionId: existingAgent.persistence?.sessionId ?? undefined,
        turnId: existingAgent.activeForegroundTurnId ?? undefined,
        lifecycle: existingAgent.lifecycle,
        activeForegroundTurnId: existingAgent.activeForegroundTurnId,
        hasTrackedRun: this.runs.hasRun(agentId),
        promptType: typeof prompt === "string" ? "string" : "structured",
        hasRunOptions: Boolean(options),
      },
      "agent.manager.stream.request",
    );
    if (existingAgent.activeForegroundTurnId || this.runs.hasRun(agentId)) {
      this.logger.trace(
        {
          agentId,
          provider: existingAgent.provider,
          sessionId: existingAgent.persistence?.sessionId ?? undefined,
          turnId: existingAgent.activeForegroundTurnId ?? undefined,
          lifecycle: existingAgent.lifecycle,
          hasTrackedRun: this.runs.hasRun(agentId),
        },
        "agent.manager.stream.reject",
      );
      throw new Error(`Agent ${agentId} already has an active run`);
    }

    const agent = existingAgent;
    const session = agent.session;
    const isReplacement = agent.pendingReplacement;
    agent.lastError = undefined;

    const pendingRun = this.runs.createPendingRun(agentId);
    const composer = this.promptContextComposer;
    void pendingRun.settledPromise
      .then(() => composer?.discardTurn?.(agentId, pendingRun.token, "canceled"))
      .catch((error) => {
        this.logger.warn({ err: error, agentId }, "Failed to discard prompt context");
      });
    void pendingRun.settledPromise.then(() => {
      this.trackBackgroundTask(this.drainQueuedInputs(agentId));
      return undefined;
    });
    agent.pendingForegroundTurn = pendingRun;
    if (nativeInput) this.confirmedRecovery.bindPending(agent, pendingRun.token);
    this.runLiveness.begin(agent, pendingRun);
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    const streamForwarder = async function* streamForwarder(this: AgentManager) {
      let turnId: string;
      let turnStream: ReturnType<AgentRunState["createTurnStream"]> | null = null;
      turnId = await this.startPendingForegroundTurn({
        agent,
        session,
        agentId,
        pendingRun,
        composer,
        prompt,
        options,
        nativeInput,
        recoveryCheck,
      });
      try {
        this.assertPendingRecoveryOwner(agent, pendingRun, session, recoveryCheck);
      } catch (error) {
        await this.settleForegroundTurnStartupFailure({
          agent,
          session,
          agentId,
          pendingRun,
          composer,
          invokedProvider: true,
          startedTurnId: turnId,
          error,
        });
        throw error;
      }

      if (isReplacement) {
        agent.pendingReplacement = false;
      }
      const turnStartedAt = new Date();
      pendingRun.started = true;
      pendingRun.turnId = turnId;
      composer?.bindTurn?.(agentId, pendingRun.token, turnId);
      agent.activeForegroundTurnId = turnId;
      this.openActiveTurn(agent, turnId, turnStartedAt, recoveryCheck);
      agent.lifecycle = "running";
      this.touchUpdatedAt(agent);
      // AgentManager owns the accepted-turn boundary. Publish liveness before the canonical
      // prompt so clients can retire optimistic activity without painting an idle frame.
      // The provider's duplicate start for this turn is suppressed at the ingestion boundary.
      this.dispatchStream(
        agent.id,
        { type: "turn_started", provider: agent.provider, turnId },
        { timestamp: turnStartedAt.toISOString() },
      );
      const stagedSubmittedPromptEcho = options?.clientMessageId
        ? pendingRun.stagedEvents.find(
            (event): event is Extract<AgentStreamEvent, { type: "timeline" }> =>
              event.type === "timeline" &&
              event.item.type === "user_message" &&
              event.item.clientMessageId === options.clientMessageId,
          )
        : undefined;
      if (options?.clientMessageId) {
        this.recordSubmittedPrompt(agent, prompt, options.clientMessageId, {
          messageId: options.clientMessageId,
          turnId,
          providerMessageId:
            stagedSubmittedPromptEcho?.item.type === "user_message"
              ? stagedSubmittedPromptEcho.item.messageId
              : undefined,
        });
      }
      for (const stagedEvent of pendingRun.stagedEvents.splice(0)) {
        const isAcceptedTurnStart =
          stagedEvent.type === "turn_started" && getAgentStreamEventTurnId(stagedEvent) === turnId;
        if (isAcceptedTurnStart || stagedEvent === stagedSubmittedPromptEcho) {
          continue;
        }
        this.enqueueSessionEvent(agent.id, stagedEvent);
      }
      this.emitState(agent);
      this.logger.trace(
        {
          agentId,
          provider: agent.provider,
          sessionId: agent.persistence?.sessionId ?? undefined,
          turnId,
          lifecycle: agent.lifecycle,
          activeForegroundTurnId: agent.activeForegroundTurnId,
        },
        "agent.manager.stream.start",
      );

      turnStream = this.runs.createTurnStream(turnId);
      this.runs.addWaiter(agent, turnStream.waiter);

      try {
        const acceptedTurnStartedEvent: AgentStreamEvent = {
          type: "turn_started",
          provider: agent.provider,
          turnId,
        };
        yield acceptedTurnStartedEvent;
        for await (const event of turnStream.events(isTurnTerminalEvent)) {
          yield event;
        }
      } finally {
        if (turnStream) {
          this.runs.deleteWaiter(agent, turnStream.waiter);
        }
        this.runs.settleForegroundRun(agentId, pendingRun.token);
        if (!agent.activeForegroundTurnId) {
          await this.refreshRuntimeInfo(agent);
        }
      }
    }.call(this);

    return streamForwarder;
  }

  private finalizeForegroundTurn(agent: ActiveManagedAgent, turnId?: string): void {
    this.runLiveness.retire(agent, turnId);
    const mutableAgent = agent;
    if (turnId) {
      this.runs.rememberFinalizedTurn(mutableAgent, turnId);
    }
    mutableAgent.activeForegroundTurnId = null;
    this.applyActiveTurnTerminal(mutableAgent, turnId);
    const terminalError = mutableAgent.lastError;
    const shouldHoldBusyForReplacement = mutableAgent.pendingReplacement && !terminalError;
    let nextLifecycle: "running" | "error" | "idle";
    if (shouldHoldBusyForReplacement) {
      nextLifecycle = "running";
    } else if (terminalError) {
      nextLifecycle = "error";
    } else {
      nextLifecycle = "idle";
    }
    mutableAgent.lifecycle = nextLifecycle;
    const persistenceHandle =
      mutableAgent.session.describePersistence() ??
      (mutableAgent.runtimeInfo?.sessionId
        ? { provider: mutableAgent.provider, sessionId: mutableAgent.runtimeInfo.sessionId }
        : null);
    if (persistenceHandle) {
      mutableAgent.persistence = attachPersistenceCwd(persistenceHandle, mutableAgent.cwd);
    }
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: mutableAgent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: mutableAgent.lifecycle,
        terminalError,
        pendingReplacement: mutableAgent.pendingReplacement,
      },
      "agent.manager.finalize",
    );
    if (!shouldHoldBusyForReplacement) {
      this.touchUpdatedAt(mutableAgent);
      this.emitState(mutableAgent);
    }
  }

  private openActiveTurn(
    agent: ActiveManagedAgent,
    turnId: string,
    startedAt: Date,
    recoveryCheck?: RecoveryCheckpoint,
  ): void {
    this.confirmedRecovery.bind(agent, turnId);
    this.runLiveness.bind(agent, turnId);
    agent.activeTurnId = turnId;
    agent.activeTurnStartedAt = startedAt;
    recoveryCheck?.accepted(turnId);
  }

  private applyActiveTurnTerminal(
    agent: ActiveManagedAgent,
    turnId?: string,
    fromHistory = false,
  ): ActiveTurnTerminalDisposition {
    if (fromHistory) return "stale";
    if (!agent.activeTurnId) return "untracked";
    if (turnId && agent.activeTurnId !== turnId) return "stale";
    this.runLiveness.retire(agent, turnId);
    agent.activeTurnId = null;
    agent.activeTurnStartedAt = null;
    return "closed_current";
  }

  async replaceAgentRun(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    this.confirmedRecovery.invalidate(agentId);
    const snapshot = this.requireAgent(agentId);
    if (
      snapshot.lifecycle !== "running" &&
      !snapshot.activeForegroundTurnId &&
      !this.runs.hasRun(agentId)
    ) {
      return this.streamAgent(agentId, prompt, options);
    }

    const agent = this.requireSessionAgent(agentId);
    agent.pendingReplacement = true;
    agent.lifecycle = "running";
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    try {
      await this.cancelAgentRunBefore(agentId, "replace");
      return this.streamAgent(agentId, prompt, options);
    } catch (error) {
      const latest = this.agents.get(agentId);
      if (latest) {
        latest.pendingReplacement = false;
      }
      throw error;
    }
  }

  async steerAgentRun(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentSteerOptions,
  ): Promise<SteerResult> {
    this.confirmedRecovery.invalidate(agentId);
    const agent = this.requireSessionAgent(agentId);
    const expectedTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (!expectedTurnId || !agent.session.steerActiveTurn) {
      return { status: "unavailable" };
    }
    const result = await this.runSteerAdmission(agent, expectedTurnId, async () => {
      const admission = await agent.session.steerActiveTurn!(prompt, {
        ...options,
        expectedTurnId,
      });
      if (admission.status === "accepted") {
        await this.recordAcceptedSteer(agent, prompt, options?.clientMessageId, expectedTurnId);
      }
      return admission;
    });
    // An unavailable answer is only safe to fall back from while this admission
    // still owns the active turn. Never let an A admission replace a later B.
    if (result.status === "unavailable" && agent.activeTurnId !== expectedTurnId) {
      throw new Error("Active turn changed before steering could be delivered");
    }
    return result;
  }

  async steerOrReplaceActiveTurn(
    agentId: string,
    prompt: AgentPromptInput,
    options?: AgentSteerOptions,
  ): Promise<ActiveTurnSteerDispatchResult> {
    this.confirmedRecovery.invalidate(agentId);
    const agent = this.requireSessionAgent(agentId);
    const expectedTurnId = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (!expectedTurnId) {
      return { status: "inactive" };
    }

    const result = agent.session.steerActiveTurn
      ? await this.runSteerAdmission(agent, expectedTurnId, async () => {
          const admission = await agent.session.steerActiveTurn!(prompt, {
            ...options,
            expectedTurnId,
          });
          if (admission.status === "accepted") {
            await this.recordAcceptedSteer(agent, prompt, options?.clientMessageId, expectedTurnId);
          }
          return admission;
        })
      : { status: "unavailable" as const };
    if (result.status === "accepted") {
      return { status: "steered" };
    }

    // Providers without autonomous steering keep their existing dispatch behavior. The shared
    // admission may recognize the turn, but only an accepted steer can own it without replacement.
    if (agent.activeForegroundTurnId === null && agent.activeTurnId === expectedTurnId) {
      return { status: "inactive" };
    }

    await this.beforeSteerUnavailableFallback?.({ agentId, expectedTurnId });
    this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
    return {
      status: "replaced",
      iterator: await this.replaceAdmittedForegroundTurn(
        agent,
        expectedTurnId,
        prompt,
        stripSteerOptions(options),
      ),
    };
  }

  private assertSteerAdmissionOwnsTurn(agent: ActiveManagedAgent, expectedTurnId: string): void {
    if (agent.activeTurnId !== expectedTurnId) {
      throw new Error("Active turn changed before steering could be delivered");
    }
  }

  private async runSteerAdmission<T>(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    return this.runForegroundMutation(agent.id, async () => {
      await this.drainSessionEvents(agent.id);
      this.agentStreamCoalescer.flushFor(agent.id);
      this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
      const barrier: SteerEventBarrier = { events: [] };
      this.steerEventBarriers.set(agent.id, barrier);
      try {
        return await operation();
      } finally {
        if (this.steerEventBarriers.get(agent.id) === barrier) {
          this.steerEventBarriers.delete(agent.id);
        }
        for (const event of barrier.events) {
          this.enqueueSessionEvent(agent.id, event);
        }
        await this.drainSessionEvents(agent.id);
      }
    });
  }

  private async runForegroundMutation<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.foregroundMutationTails.get(agentId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(operation);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.foregroundMutationTails.set(agentId, tail);
    try {
      return await run;
    } finally {
      if (this.foregroundMutationTails.get(agentId) === tail) {
        this.foregroundMutationTails.delete(agentId);
      }
    }
  }

  private async replaceAdmittedForegroundTurn(
    agent: ActiveManagedAgent,
    expectedTurnId: string,
    prompt: AgentPromptInput,
    options?: AgentRunOptions,
  ): Promise<AsyncGenerator<AgentStreamEvent>> {
    this.assertSteerAdmissionOwnsTurn(agent, expectedTurnId);
    agent.pendingReplacement = true;
    agent.lifecycle = "running";
    this.touchUpdatedAt(agent);
    this.emitState(agent);

    try {
      await this.cancelAgentRunBefore(agent.id, "replace");
      return this.streamAgent(agent.id, prompt, options);
    } catch (error) {
      const latest = this.agents.get(agent.id);
      if (latest) {
        latest.pendingReplacement = false;
      }
      throw error;
    }
  }

  private async recordAcceptedSteer(
    agent: ActiveManagedAgent,
    prompt: AgentPromptInput,
    clientMessageId: string | undefined,
    expectedTurnId: string,
  ): Promise<void> {
    if (!clientMessageId) {
      return;
    }
    this.recordSubmittedPrompt(agent, prompt, clientMessageId, {
      messageId: clientMessageId,
      turnId: expectedTurnId,
    });
    this.emitState(agent);
  }

  async waitForAgentRunStart(agentId: string, options?: WaitForAgentStartOptions): Promise<void> {
    const snapshot = this.getAgent(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const pendingRun = this.runs.getPendingRun(agentId);
    if ((snapshot.lifecycle === "running" || pendingRun?.started) && !snapshot.pendingReplacement) {
      return;
    }

    if (!snapshot.activeForegroundTurnId && !pendingRun && !snapshot.pendingReplacement) {
      throw new Error(`Agent ${agentId} has no pending run`);
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal, "wait_for_agent_start aborted");
    }

    await new Promise<void>((resolvePromise, reject) => {
      if (options?.signal?.aborted) {
        reject(createAbortError(options.signal, "wait_for_agent_start aborted"));
        return;
      }

      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;

      const cleanup = () => {
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch {
            // ignore cleanup errors
          }
          unsubscribe = null;
        }
        if (abortHandler && options?.signal) {
          try {
            options.signal.removeEventListener("abort", abortHandler);
          } catch {
            // ignore cleanup errors
          }
          abortHandler = null;
        }
      };

      const finishOk = () => {
        cleanup();
        resolvePromise();
      };

      const finishErr = (error: unknown) => {
        cleanup();
        reject(error);
      };

      if (options?.signal) {
        abortHandler = () =>
          finishErr(createAbortError(options.signal, "wait_for_agent_start aborted"));
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      const checkCurrentState = () => {
        const current = this.getAgent(agentId);
        if (!current) {
          finishErr(new Error(`Agent ${agentId} not found`));
          return true;
        }

        const currentPendingRun = this.runs.getPendingRun(agentId);
        if (
          (current.lifecycle === "running" || currentPendingRun?.started) &&
          !current.pendingReplacement
        ) {
          finishOk();
          return true;
        }

        if (current.lifecycle === "error" && !currentPendingRun?.started) {
          finishErr(new Error(current.lastError ?? `Agent ${agentId} failed to start`));
          return true;
        }

        if (!currentPendingRun && !current.activeForegroundTurnId && !current.pendingReplacement) {
          finishErr(new Error(`Agent ${agentId} run finished before starting`));
          return true;
        }

        return false;
      };

      unsubscribe = this.subscribe(
        (event) => {
          if (event.type !== "agent_state" || event.agent.id !== agentId) {
            return;
          }
          checkCurrentState();
        },
        { agentId, replayState: false },
      );

      checkCurrentState();
    });
  }

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    const agent = this.requireAgent(agentId);
    const frameworkHandler = this.frameworkPermissionHandlers.get(agentId)?.get(requestId);
    if (frameworkHandler) {
      this.frameworkPermissionHandlers.get(agentId)?.delete(requestId);
      agent.pendingPermissions.delete(requestId);
      this.touchUpdatedAt(agent);
      await this.persistSnapshot(agent);
      this.emitState(agent);
      this.dispatchStream(
        agent.id,
        {
          type: "permission_resolved",
          provider: agent.provider,
          requestId,
          resolution: response,
        },
        { timestamp: new Date().toISOString() },
      );
      const task = Promise.resolve()
        .then(() => frameworkHandler(response))
        .catch((error) => {
          this.logger.warn(
            { err: error, agentId, requestId },
            "Framework permission response handler failed",
          );
        });
      this.trackBackgroundTask(task);
      return;
    }
    agent.inFlightPermissionResponses.add(requestId);

    try {
      const result = await agent.session.respondToPermission(requestId, response);
      agent.pendingPermissions.delete(requestId);

      try {
        await this.refreshSessionState(agent);
      } catch {
        // Ignore refresh errors - state sync after permission approval is best effort.
      }

      this.touchUpdatedAt(agent);
      await this.persistSnapshot(agent);
      this.emitState(agent);

      const bufferedResolution = agent.bufferedPermissionResolutions.get(requestId);
      if (bufferedResolution) {
        agent.bufferedPermissionResolutions.delete(requestId);
        this.dispatchStream(agent.id, bufferedResolution, { timestamp: new Date().toISOString() });
      }

      return result;
    } finally {
      agent.inFlightPermissionResponses.delete(requestId);
      agent.bufferedPermissionResolutions.delete(requestId);
    }
  }

  async requestFrameworkPermission(
    agentId: string,
    input: FrameworkPermissionRequest,
  ): Promise<string> {
    const agent = this.requireSessionAgent(agentId);
    const requestId = input.request.id ?? `framework-${randomUUID()}`;
    const request: AgentPermissionRequest = {
      ...input.request,
      id: requestId,
      provider: agent.provider,
    };
    let handlers = this.frameworkPermissionHandlers.get(agentId);
    if (!handlers) {
      handlers = new Map();
      this.frameworkPermissionHandlers.set(agentId, handlers);
    }
    handlers.set(requestId, input.onResponse);
    const event: Extract<AgentStreamEvent, { type: "permission_requested" }> = {
      type: "permission_requested",
      provider: agent.provider,
      request,
    };
    this.onStreamPermissionRequested(agent, event);
    this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
    this.touchUpdatedAt(agent);
    await this.persistSnapshot(agent);
    return requestId;
  }

  async cancelAgentRun(
    agentId: string,
    options?: { expectedTurnId: string },
  ): Promise<AgentRunCancellationResult> {
    if (!options || this.agents.get(agentId)?.activeForegroundTurnId === options.expectedTurnId)
      this.confirmedRecovery.invalidate(agentId);
    return this.runForegroundMutation(agentId, () => this.cancelAgentRunNow(agentId, options));
  }

  private isCancellationOwner(
    agent: ActiveManagedAgent,
    session: AgentSession,
    run: NonNullable<ReturnType<AgentRunState["getRun"]>>,
  ): boolean {
    return (
      this.agents.get(agent.id) === agent &&
      agent.session === session &&
      this.runs.getRun(agent.id) === run &&
      !run.settled
    );
  }

  private async cancelAgentRunNow(
    agentId: string,
    options?: { expectedTurnId: string },
  ): Promise<AgentRunCancellationResult> {
    const agent = this.requireSessionAgent(agentId);
    const ownership = this.getSessionOwnership(agentId);
    if (options && agent.activeForegroundTurnId !== options.expectedTurnId) {
      return { status: "not_running" };
    }
    const run =
      this.runs.getRun(agentId) ??
      (agent.lifecycle === "running" ? this.runs.trackAutonomousRun(agentId, null) : null);
    if (!run) {
      return { status: "not_running" };
    }

    const session = agent.session;
    const interruptAcknowledged = await this.interruptSession(session, agentId);
    if (!this.isSessionOwner(agentId, ownership) || !this.isCancellationOwner(agent, session, run))
      return { status: "settled" };
    if (interruptAcknowledged) {
      clearCanceledAgentWait(agent);
      this.runLiveness.cancel(agent);
      this.emitState(agent);
    }
    const settlement = await this.waitWithTimeout({
      operation: run.settledPromise,
      timeoutMs: interruptAcknowledged
        ? INTERRUPT_SESSION_TIMEOUT_MS
        : this.rescueTimeouts.interruptSessionMs,
    });
    if (!this.isSessionOwner(agentId, ownership) || !this.isCancellationOwner(agent, session, run))
      return { status: "settled" };

    if (!interruptAcknowledged) {
      return { status: settlement === "completed" ? "settled" : "refused" };
    }

    if (settlement === "timed_out") {
      if (!(await this.settleAcknowledgedCancellationTimeout(agent, run, ownership))) {
        return { status: "settled" };
      }
    }

    if (agent.pendingPermissions.size > 0) {
      this.resolvePendingPermissionsForAgent(agent, agent.provider, undefined, "Interrupted");
      this.touchUpdatedAt(agent);
      this.emitState(agent);
    }
    return { status: "settled" };
  }

  private async settleAcknowledgedCancellationTimeout(
    agent: ActiveManagedAgent,
    run: NonNullable<ReturnType<AgentRunState["getRun"]>>,
    ownership: ReturnType<AgentManager["getSessionOwnership"]>,
  ): Promise<boolean> {
    const agentId = agent.id;
    if (run.turnId) {
      this.logger.warn(
        { agentId, turnId: run.turnId, kind: run.kind },
        "cancelAgentRun: acknowledged turn still active after timeout, force-canceling and reloading session",
      );
      await this.dispatchSessionEvent(agent, {
        type: "turn_canceled",
        provider: agent.provider,
        reason: "interrupted",
        turnId: run.turnId,
      });
      if (!this.isSessionOwner(agentId, ownership)) return false;
      await run.settledPromise;
      if (!this.isSessionOwner(agentId, ownership)) return false;
      // The provider may acknowledge cancellation without settling its prompt request. The
      // manager-owned run is settled above, but reusing that provider session can leave its local
      // foreground lock active and reject the replacement turn.
      await this.reloadAgentSessionInternal(agentId, undefined, {
        skipRunCancellation: true,
      });
    } else if (run.kind === "foreground") {
      this.logger.warn(
        { agentId, kind: run.kind },
        "cancelAgentRun: acknowledged pending turn still active after timeout, clearing it",
      );
      this.runs.settleForegroundRun(agentId, run.token);
      if (!agent.pendingReplacement) {
        agent.lifecycle = "idle";
        this.touchUpdatedAt(agent);
        this.emitState(agent);
      }
    } else if (run.kind === "autonomous") {
      this.logger.warn(
        { agentId, kind: run.kind },
        "cancelAgentRun: acknowledged turn still active after timeout, force-canceling",
      );
      await this.dispatchSessionEvent(agent, {
        type: "turn_canceled",
        provider: agent.provider,
        reason: "interrupted",
      });
    }
    return true;
  }

  private async cancelAgentRunBefore(
    agentId: string,
    action: "reload" | "replace" | "rewind",
  ): Promise<void> {
    const result = await this.cancelAgentRun(agentId);
    if (result.status === "refused") {
      throw new AgentRunCancellationError(agentId, action);
    }
  }

  private async interruptSession(session: AgentSession, agentId: string): Promise<boolean> {
    try {
      const result = await this.waitWithTimeout({
        operation: session.interrupt(),
        timeoutMs: this.rescueTimeouts.interruptSessionMs,
        onLateError: (error) => {
          this.logger.warn(
            { err: error, agentId },
            "Session interrupt failed after timeout during cancel",
          );
        },
      });

      if (result === "timed_out") {
        this.logger.warn(
          { agentId, timeoutMs: this.rescueTimeouts.interruptSessionMs },
          "Timed out interrupting session during cancel",
        );
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error({ err: error, agentId }, "Failed to interrupt session");
      return false;
    }
  }

  getPendingPermissions(agentId: string): AgentPermissionRequest[] {
    const agent = this.requireSessionAgent(agentId);
    return Array.from(agent.pendingPermissions.values());
  }

  private peekPendingPermission(agent: ManagedAgent): AgentPermissionRequest | null {
    const iterator = agent.pendingPermissions.values().next();
    return iterator.done ? null : iterator.value;
  }

  /**
   * Hydrates the runtime timeline from provider history. No-ops if already hydrated.
   */
  async hydrateTimelineFromProvider(
    agentId: string,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    const agent = this.requireSessionAgent(agentId);
    await this.hydrateTimelineFromLegacyProviderHistory(agent, options);
  }

  async rewind(agentId: string, messageId: string, mode: RewindMode): Promise<void> {
    const agent = this.requireSessionAgent(agentId);
    const submittedRow = this.timelineStore
      .getRows(agentId)
      .find(
        (row) =>
          row.item.type === "user_message" &&
          row.item.messageId === messageId &&
          row.item.clientMessageId === messageId,
      );
    if (submittedRow && !submittedRow.providerMessageId) {
      throw new Error("Cannot rewind before the provider acknowledges the submitted prompt");
    }
    const providerMessageId = submittedRow?.providerMessageId ?? messageId;

    if (this.hasInFlightRun(agentId)) {
      await this.cancelAgentRunBefore(agentId, "rewind");
    }

    const lock = this.runs.createPendingRun(agentId);
    try {
      this.logger.info(
        { agentId, provider: agent.provider, messageId, mode },
        "agent.rewind.start",
      );
      await invokeRewindCapability(agent.session, { messageId: providerMessageId, mode });
      if (mode !== "files") {
        await this.hydrateTimelineFromProvider(agentId, {
          force: true,
          broadcast: true,
          broadcastTimeline: false,
        });
        this.dispatch({
          type: "timeline_replacement",
          agentId,
          epoch: this.timelineStore.getEpoch(agentId),
        });
      }
      await this.refreshRuntimeInfo(agent);
      await this.persistSnapshot(agent);
      this.logger.info(
        { agentId, provider: agent.provider, messageId, mode },
        "agent.rewind.complete",
      );
    } catch (error) {
      this.logger.warn(
        { err: error, agentId, provider: agent.provider, messageId, mode },
        "agent.rewind.failed",
      );
      throw error;
    } finally {
      this.runs.settleForegroundRun(agentId, lock.token);
    }
  }

  async deleteAgentState(agentId: string): Promise<void> {
    this.discardRetainedAgentState(agentId);
    await this.deleteCommittedTimeline(agentId);
  }

  async deleteCommittedTimeline(agentId: string): Promise<void> {
    await this.durableTimelineStore?.deleteAgent(agentId);
  }

  async getLastAssistantMessage(agentId: string): Promise<string | null> {
    const agent = this.agents.get(agentId);
    if (!agent) {
      return null;
    }

    return await this.getLastAssistantMessageFromStores(agentId);
  }

  private getLastAssistantMessageFromTimeline(
    timeline: readonly AgentTimelineItem[],
  ): string | null {
    return this.getLastAssistantMessageSegmentFromTimeline(timeline)?.text ?? null;
  }

  private getLastAssistantMessageSegmentFromTimeline(
    timeline: readonly AgentTimelineItem[],
  ): { text: string; startsAtBeginning: boolean } | null {
    // Collect the last contiguous assistant messages (Claude streams chunks)
    const chunks: string[] = [];
    let startsAtBeginning = false;
    for (let i = timeline.length - 1; i >= 0; i--) {
      const item = timeline[i];
      if (item.type !== "assistant_message") {
        if (chunks.length) {
          break;
        }
        continue;
      }
      chunks.push(item.text);
      startsAtBeginning = i === 0;
    }

    if (!chunks.length) {
      return null;
    }

    return {
      text: chunks.toReversed().join(""),
      startsAtBeginning,
    };
  }

  private async getLastAssistantMessageFromStores(agentId: string): Promise<string | null> {
    const liveTimeline = this.timelineStore.getItems(agentId);
    const liveSegment = this.getLastAssistantMessageSegmentFromTimeline(liveTimeline);
    if (!this.durableTimelineStore) {
      return liveSegment?.text ?? null;
    }
    if (!liveSegment) {
      return await this.durableTimelineStore.getLastAssistantMessage(agentId);
    }
    if (!liveSegment.startsAtBeginning) {
      return liveSegment.text;
    }
    const lastDurableItem = await this.durableTimelineStore.getLastItem(agentId);
    if (lastDurableItem?.type !== "assistant_message") {
      return liveSegment.text;
    }
    const durableMessage = await this.durableTimelineStore.getLastAssistantMessage(agentId);
    return durableMessage ? `${durableMessage}${liveSegment.text}` : liveSegment.text;
  }

  private async getLastItemFromStores(agentId: string): Promise<AgentTimelineItem | null> {
    const lastLiveItem = this.timelineStore.getLastItem(agentId);
    return lastLiveItem ?? (await this.durableTimelineStore?.getLastItem(agentId)) ?? null;
  }

  async waitForAgentEvent(
    agentId: string,
    options?: WaitForAgentOptions,
  ): Promise<WaitForAgentResult> {
    const snapshot = this.getAgent(agentId);
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const pendingForegroundRun = this.runs.getPendingRun(agentId);
    const hasForegroundTurn =
      Boolean(snapshot.activeForegroundTurnId) || Boolean(pendingForegroundRun);

    const immediatePermission = this.peekPendingPermission(snapshot);
    if (immediatePermission) {
      return {
        status: snapshot.lifecycle,
        permission: immediatePermission,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }

    const initialStatus = snapshot.lifecycle;
    const initialBusy = isAgentBusy(initialStatus) || hasForegroundTurn;
    const waitForActive = options?.waitForActive ?? false;
    if (!waitForActive && !initialBusy) {
      return {
        status: initialStatus,
        permission: null,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }
    if (waitForActive && !initialBusy && !hasForegroundTurn) {
      return {
        status: initialStatus,
        permission: null,
        lastMessage: await this.getLastAssistantMessage(agentId),
      };
    }

    if (options?.signal?.aborted) {
      throw createAbortError(options.signal, "wait_for_agent aborted");
    }

    return await new Promise<WaitForAgentResult>((resolvePromise, reject) => {
      // Bug #1 Fix: Check abort signal AGAIN inside Promise constructor
      // to avoid race condition between pre-Promise check and abort listener registration
      if (options?.signal?.aborted) {
        reject(createAbortError(options.signal, "wait_for_agent aborted"));
        return;
      }

      let currentStatus: AgentLifecycleStatus = initialStatus;
      let hasStarted =
        isAgentBusy(initialStatus) ||
        Boolean(snapshot.activeForegroundTurnId) ||
        Boolean(pendingForegroundRun?.started);
      let terminalStatusOverride: AgentLifecycleStatus | null = null;
      let finished = false;

      // Bug #3 Fix: Declare unsubscribe and abortHandler upfront so cleanup can reference them
      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;

      const cleanup = () => {
        // Clean up subscription
        if (unsubscribe) {
          try {
            unsubscribe();
          } catch {
            // ignore cleanup errors
          }
          unsubscribe = null;
        }

        // Clean up abort listener
        if (abortHandler && options?.signal) {
          try {
            options.signal.removeEventListener("abort", abortHandler);
          } catch {
            // ignore cleanup errors
          }
          abortHandler = null;
        }
      };

      const finish = (permission: AgentPermissionRequest | null) => {
        if (finished) {
          return;
        }
        finished = true;
        cleanup();
        void this.getLastAssistantMessage(agentId)
          .then((lastMessage) => {
            resolvePromise({
              status: currentStatus,
              permission,
              lastMessage,
            });
            return;
          })
          .catch(reject);
      };

      // Bug #3 Fix: Set up abort handler BEFORE subscription
      // to ensure cleanup handlers exist before callback can fire
      if (options?.signal) {
        abortHandler = () => {
          cleanup();
          reject(createAbortError(options.signal, "wait_for_agent aborted"));
        };
        options.signal.addEventListener("abort", abortHandler, { once: true });
      }

      // Bug #3 Fix: Now subscribe with cleanup handlers already in place
      // This prevents race condition if callback fires synchronously with replayState: true
      unsubscribe = this.subscribe(
        (event) => {
          if (event.type === "agent_state") {
            currentStatus = event.agent.lifecycle;
            const pending = this.peekPendingPermission(event.agent);
            if (pending) {
              finish(pending);
              return;
            }
            if (isAgentBusy(event.agent.lifecycle)) {
              hasStarted = true;
              return;
            }
            if (
              event.agent.lifecycle === "idle" &&
              (event.agent.activeForegroundTurnId || this.runs.hasPendingRun(agentId))
            ) {
              return;
            }
            if (!waitForActive || hasStarted) {
              if (terminalStatusOverride) {
                currentStatus = terminalStatusOverride;
              }
              finish(null);
            }
            return;
          }

          if (event.type === "agent_stream") {
            if (event.event.type === "permission_requested") {
              finish(event.event.request);
              return;
            }
            if (event.event.type === "turn_failed") {
              hasStarted = true;
              terminalStatusOverride = "error";
              return;
            }
            if (event.event.type === "turn_completed") {
              hasStarted = true;
            }
            if (event.event.type === "turn_canceled") {
              hasStarted = true;
            }
          }
        },
        { agentId, replayState: true },
      );
    });
  }

  private async registerSession(
    session: AgentSession,
    config: AgentSessionConfig,
    agentId: string,
    options?: {
      createdAt?: Date;
      updatedAt?: Date;
      lastUserMessageAt?: Date | null;
      labels?: Record<string, string>;
      timeline?: AgentTimelineItem[];
      timelineRows?: AgentTimelineRow[];
      timelineNextSeq?: number;
      persistence?: AgentPersistenceHandle;
      historyPrimed?: boolean;
      lastUsage?: AgentUsage;
      lastError?: string;
      attention?: AttentionState;
      initialTitle?: string | null;
      publishWhenReady?: boolean;
      workspaceId?: string;
      owner?: AgentOwner;
      ownership?: AbortController;
    },
  ): Promise<ManagedAgent> {
    let registered = false;
    try {
      this.assertAcceptingAgentRegistrations();
      const resolvedAgentId = validateAgentId(agentId, "registerSession");
      if (this.agents.has(resolvedAgentId)) {
        throw new Error(`Agent with id ${resolvedAgentId} already exists`);
      }
      const initialPersistedTitle = await this.resolveInitialPersistedTitle(
        resolvedAgentId,
        config,
        options?.initialTitle ?? null,
      );
      if (options?.ownership) this.assertSessionOwnership(agentId, options.ownership);

      const now = new Date();
      const { durableTimelineHasRows } = await this.initializeAgentTimelineForRegister({
        agentId: resolvedAgentId,
        now,
        options,
      });
      if (options?.ownership) this.assertSessionOwnership(agentId, options.ownership);

      const managed = this.buildManagedAgentForRegister({
        resolvedAgentId,
        session,
        config,
        now,
        durableTimelineHasRows,
        options,
      });

      this.assertAcceptingAgentRegistrations();
      this.agents.set(resolvedAgentId, managed);
      registered = true;
      // Initialize previousStatus to track transitions
      this.previousStatuses.set(resolvedAgentId, managed.lifecycle);
      await this.refreshRuntimeInfo(managed, { emit: false });
      this.assertAgentRegistrationActive(managed, options?.ownership);
      await this.persistSnapshot(
        managed,
        {
          title: initialPersistedTitle,
        },
        options?.ownership,
      );
      this.assertAgentRegistrationActive(managed, options?.ownership);
      if (!options?.publishWhenReady) {
        this.emitState(managed, { persist: false });
      }

      await this.refreshSessionState(managed, { emit: false });
      this.assertAgentRegistrationActive(managed, options?.ownership);
      managed.lifecycle = "idle";
      this.trackBackgroundTask(this.drainQueuedInputs(resolvedAgentId));
      this.touchUpdatedAt(managed);
      await this.persistSnapshot(managed, undefined, options?.ownership);
      this.assertAgentRegistrationActive(managed, options?.ownership);
      this.emitState(managed, { persist: false });
      this.subscribeToSession(managed);
      return { ...managed };
    } catch (error) {
      if (!registered) {
        await this.closeUnregisteredSession(session);
      }
      throw error;
    }
  }

  private assertAcceptingAgentRegistrations(): void {
    if (!this.acceptingAgentRegistrations) {
      throw new AgentManagerShuttingDownError();
    }
    if (this.delegatedEgressRevocation) {
      throw new Error("Agent sessions are being revoked by Host network policy");
    }
  }

  private assertAgentRegistrationActive(
    agent: ActiveManagedAgent,
    ownership?: AbortController,
  ): void {
    if (ownership) this.assertSessionOwnership(agent.id, ownership);
    if (!this.acceptingAgentRegistrations || this.agents.get(agent.id) !== agent) {
      throw new AgentManagerShuttingDownError();
    }
  }

  private async closeUnregisteredSession(session: AgentSession): Promise<void> {
    try {
      await session.close();
    } catch (error) {
      const failure = new UnregisteredAgentRuntimeCloseError(session.provider, error);
      this.unregisteredRuntimeCloseFailure ??= failure;
      this.logger.warn({ err: failure }, "Failed to close unregistered agent session");
      throw failure;
    }
  }

  private async requireExternalMcpSupport(
    session: AgentSession,
    storedConfig: AgentSessionConfig,
    launchContext: AgentLaunchContext,
  ): Promise<void> {
    try {
      this.assertLaunchEgressEpoch(launchContext);
    } catch (error) {
      await this.closeUnregisteredSession(session);
      throw error;
    }
    if (
      launchContext.managedDelegatedEgress ||
      Object.keys(storedConfig.mcpServers ?? {}).length === 0 ||
      session.capabilities.supportsMcpServers === true
    ) {
      return;
    }
    await this.closeUnregisteredSession(session);
    throw new Error(`Provider '${storedConfig.provider}' does not support MCP servers`);
  }

  private async initializeAgentTimelineForRegister(params: {
    agentId: string;
    now: Date;
    options:
      | {
          timeline?: AgentTimelineItem[];
          timelineRows?: AgentTimelineRow[];
          timelineNextSeq?: number;
          persistence?: AgentPersistenceHandle;
          createdAt?: Date;
          updatedAt?: Date;
        }
      | undefined;
  }): Promise<{ durableTimelineHasRows: boolean }> {
    const { agentId, now, options } = params;
    const timelineAlreadyPrimed = this.timelineStore.has(agentId);
    const explicitTimelineSeed = buildExplicitTimelineSeedForRegister(now, options);
    const shouldSeedFromDurable =
      !explicitTimelineSeed && !this.timelineStore.has(agentId) && this.durableTimelineStore;
    const durableTimelineSeed = shouldSeedFromDurable
      ? await this.loadCommittedTimelineSeed(agentId, now)
      : null;
    const durableTimelineHasRows =
      timelineAlreadyPrimed ||
      (durableTimelineSeed != null && (durableTimelineSeed.nextSeq ?? 1) > 1);
    const timelineSeed = explicitTimelineSeed ?? durableTimelineSeed;
    if (timelineSeed || !this.timelineStore.has(agentId)) {
      this.timelineStore.initialize(agentId, timelineSeed ?? { timestamp: now.toISOString() });
    }
    if (options?.timelineRows?.length) {
      this.enqueueDurableTimelineBulkInsert(agentId, options.timelineRows);
    }
    return { durableTimelineHasRows };
  }

  private buildManagedAgentForRegister(params: {
    resolvedAgentId: string;
    session: AgentSession;
    config: AgentSessionConfig;
    now: Date;
    durableTimelineHasRows: boolean;
    options:
      | {
          createdAt?: Date;
          updatedAt?: Date;
          lastUserMessageAt?: Date | null;
          labels?: Record<string, string>;
          historyPrimed?: boolean;
          lastUsage?: AgentUsage;
          lastError?: string;
          attention?: AttentionState;
          persistence?: AgentPersistenceHandle;
          workspaceId?: string;
          owner?: AgentOwner;
        }
      | undefined;
  }): ActiveManagedAgent {
    const { resolvedAgentId, session, config, now, durableTimelineHasRows, options } = params;
    return {
      id: resolvedAgentId,
      provider: config.provider,
      cwd: config.cwd,
      workspaceId: options?.workspaceId,
      owner: options?.owner,
      session,
      capabilities: session.capabilities,
      config,
      runtimeInfo: undefined,
      lifecycle: "initializing",
      createdAt: options?.createdAt ?? now,
      updatedAt: options?.updatedAt ?? now,
      availableModes: [],
      currentModeId: null,
      pendingPermissions: new Map<string, AgentPermissionRequest>(),
      bufferedPermissionResolutions: new Map(),
      inFlightPermissionResponses: new Set(),
      pendingReplacement: false,
      activeForegroundTurnId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      foregroundTurnWaiters: new Set<ForegroundTurnWaiter>(),
      finalizedForegroundTurnIds: new Set<string>(),
      unsubscribeSession: null,
      persistence: attachPersistenceCwd(
        options?.persistence ?? session.describePersistence(),
        config.cwd,
      ),
      historyPrimed: options?.historyPrimed ?? durableTimelineHasRows,
      lastUserMessageAt: options?.lastUserMessageAt ?? null,
      lastUsage: options?.lastUsage,
      lastError: options?.lastError,
      attention: resolveInitialAttention(options?.attention),
      internal: config.internal ?? false,
      labels: options?.labels ?? {},
    } as ActiveManagedAgent;
  }

  private async loadCommittedTimelineSeed(
    agentId: string,
    now: Date,
  ): Promise<SeedAgentTimelineOptions> {
    if (!this.durableTimelineStore) {
      return { timestamp: now.toISOString() };
    }
    return {
      nextSeq: (await this.durableTimelineStore.getLatestCommittedSeq(agentId)) + 1,
      timestamp: now.toISOString(),
    };
  }

  private prepareAgentForClosure(
    agent: LiveManagedAgent,
    cancelReason: string,
  ): ManagedAgentClosed {
    if (this.agents.get(agent.id) !== agent) {
      throw new Error(`Agent ${agent.id} session changed before closure`);
    }
    this.agentStreamCoalescer.flushAndDiscard(agent.id);
    this.frameworkPermissionHandlers.delete(agent.id);
    this.runLiveness.retire(agent);
    this.agents.delete(agent.id);
    this.previousStatuses.delete(agent.id);
    if (agent.unsubscribeSession) {
      agent.unsubscribeSession();
      agent.unsubscribeSession = null;
    }
    this.runs.cancelWaiters(agent, (turnId) => ({
      type: "turn_canceled",
      provider: agent.provider,
      reason: cancelReason,
      turnId,
    }));
    this.runs.clearAgentRun(agent.id);
    return {
      ...agent,
      lifecycle: "closed",
      session: null,
      activeForegroundTurnId: null,
      activeTurnId: null,
      activeTurnStartedAt: null,
      pendingPermissions: new Map(),
      bufferedPermissionResolutions: new Map(),
      inFlightPermissionResponses: new Set(),
      pendingReplacement: false,
      foregroundTurnWaiters: new Set(),
      finalizedForegroundTurnIds: new Set(),
      unsubscribeSession: null,
    };
  }

  private discardRetainedAgentState(agentId: string): void {
    this.callerEnvByAgent.delete(agentId);
    this.selectedMcpServerIdsByAgent.delete(agentId);
    this.selectedSkillIdsByAgent.delete(agentId);
    this.frameworkPermissionHandlers.delete(agentId);
    this.timelineStore.delete(agentId);
    for (const event of this.providerSubagents.deleteParent(agentId)) {
      this.dispatch({ type: "provider_subagent", event });
    }
  }

  private emitClosedAgent(agent: ManagedAgentClosed, options?: { persist?: boolean }): void {
    this.emitState(agent, options);
  }
  private subscribeToSession(agent: ActiveManagedAgent): void {
    if (agent.unsubscribeSession) {
      return;
    }
    const agentId = agent.id;
    const session = agent.session;
    const unsubscribe = session.subscribe((event: AgentStreamEvent) => {
      if (this.agents.get(agentId) !== agent || agent.session !== session) return;
      this.enqueueSessionEvent(agentId, event);
    });
    agent.unsubscribeSession = unsubscribe;
  }

  private enqueueSessionEvent(agentId: string, event: AgentStreamEvent): void {
    const owner = this.agents.get(agentId);
    const session = owner?.session;
    event = freezeAgentAccountingSample(event);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: this.agents.get(agentId)?.persistence?.sessionId ?? undefined,
        turnId: getAgentStreamEventTurnId(event),
        event,
      },
      "agent.manager.enqueue",
    );
    const steerBarrier = this.steerEventBarriers.get(agentId);
    if (steerBarrier) {
      steerBarrier.events.push(event);
      return;
    }
    const pendingRun = this.runs.getPendingRun(agentId);
    if (pendingRun && !pendingRun.started && !shouldPublishWhileForegroundRunIsPending(event)) {
      pendingRun.stagedEvents.push(event);
      return;
    }
    const previous = this.sessionEventTails.get(agentId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const current = this.agents.get(agentId);
        if (!current || current !== owner || current.session !== session) {
          return;
        }
        if (current.session == null) {
          return;
        }
        this.logger.trace(
          {
            agentId,
            provider: event.provider,
            sessionId: current.persistence?.sessionId ?? undefined,
            turnId: getAgentStreamEventTurnId(event),
            event,
          },
          "agent.manager.dequeue",
        );
        await this.dispatchSessionEvent(current, event);
        return;
      })
      .catch((err) => {
        this.logger.error(
          { err, agentId, eventType: event.type },
          "Failed to process session event",
        );
      });

    this.sessionEventTails.set(agentId, next);
    this.trackBackgroundTask(next);
    void next.finally(() => {
      if (this.sessionEventTails.get(agentId) === next) {
        this.sessionEventTails.delete(agentId);
      }
    });
  }

  /**
   * Provider mutations may synchronously emit config events that are processed through the
   * asynchronous session queue. Apply those events before committing the mutation's explicit
   * manager state so call order remains authoritative.
   */
  private async drainSessionEvents(agentId: string): Promise<void> {
    while (true) {
      const tail = this.sessionEventTails.get(agentId);
      if (!tail) {
        return;
      }
      await tail;
      if (this.sessionEventTails.get(agentId) === tail) {
        return;
      }
    }
  }

  private async dispatchSessionEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
  ): Promise<void> {
    if (this.agents.get(agent.id) !== agent) return;
    if (event.type === "provider_subagent") {
      const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
      this.dispatch({ type: "provider_subagent", event: update });
      return;
    }
    const turnId = getAgentStreamEventTurnId(event);
    const matchingWaiters = this.runs.getMatchingWaiters(agent, turnId);
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        matchingWaiterCount: matchingWaiters.length,
        event,
      },
      "agent.manager.dispatch_session_event",
    );

    const shouldNotifyWaiters = await this.handleStreamEvent(agent, event);

    if (!shouldNotifyWaiters) {
      return;
    }

    this.runs.notifyWaiters(matchingWaiters, event, {
      terminal: isTurnTerminalEvent(event),
    });
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        notifiedWaiterCount: matchingWaiters.length,
        terminal: isTurnTerminalEvent(event),
        event,
      },
      "agent.manager.notify_waiters",
    );
  }

  private async resolveInitialPersistedTitle(
    agentId: string,
    config: AgentSessionConfig,
    fallbackTitle: string | null,
  ): Promise<string | null> {
    const existing = await this.registry?.get(agentId);
    if (existing) {
      return existing.title ?? null;
    }
    const explicitTitle =
      typeof config.title === "string" && config.title.trim().length > 0
        ? config.title.trim()
        : null;
    return explicitTitle ?? fallbackTitle;
  }

  private async persistSnapshot(
    agent: ManagedAgent,
    options?: { title?: string | null; internal?: boolean },
    ownership?: AbortController,
  ): Promise<void> {
    if (!this.registry) {
      return;
    }
    // Don't persist internal agents - they're ephemeral system tasks
    if (agent.internal) {
      return;
    }
    await this.registry.applySnapshot(
      agent,
      ownership
        ? {
            ...options,
            isCurrent: () => this.isSessionOwner(agent.id, ownership),
          }
        : options,
    );
  }

  private requireRegistry(): AgentStorage {
    if (!this.registry) {
      throw new Error("Agent storage unavailable");
    }
    return this.registry;
  }

  private async refreshSessionState(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    try {
      const modes = await agent.session.getAvailableModes();
      agent.availableModes = modes;
    } catch {
      agent.availableModes = [];
    }

    try {
      agent.currentModeId = await agent.session.getCurrentMode();
    } catch {
      agent.currentModeId = null;
    }

    try {
      const pending = agent.session.getPendingPermissions();
      const frameworkRequestIds = this.frameworkPermissionHandlers.get(agent.id);
      const frameworkRequests = frameworkRequestIds
        ? Array.from(frameworkRequestIds.keys()).flatMap((requestId) => {
            const request = agent.pendingPermissions.get(requestId);
            return request ? [[requestId, request] as const] : [];
          })
        : [];
      agent.pendingPermissions = new Map([
        ...pending.map((request) => [request.id, request] as const),
        ...frameworkRequests,
      ]);
    } catch {
      agent.pendingPermissions.clear();
    }

    this.syncFeaturesFromSession(agent);
    await this.refreshRuntimeInfo(agent, options);
  }

  private async refreshRuntimeInfo(
    agent: ActiveManagedAgent,
    options?: { emit?: boolean },
  ): Promise<void> {
    try {
      const newInfo = await agent.session.getRuntimeInfo();
      const runtimeChanged =
        newInfo.model !== agent.runtimeInfo?.model ||
        newInfo.thinkingOptionId !== agent.runtimeInfo?.thinkingOptionId ||
        newInfo.sessionId !== agent.runtimeInfo?.sessionId ||
        newInfo.modeId !== agent.runtimeInfo?.modeId;
      agent.runtimeInfo = newInfo;
      const persistenceChanged = this.refreshPersistence(agent);
      if ((runtimeChanged || persistenceChanged) && options?.emit !== false) {
        this.emitState(agent);
      }
    } catch {
      // Keep existing runtimeInfo if refresh fails.
    }
  }

  private refreshPersistence(agent: ActiveManagedAgent): boolean {
    const handle =
      agent.session.describePersistence() ??
      agent.persistence ??
      (agent.runtimeInfo?.sessionId
        ? { provider: agent.provider, sessionId: agent.runtimeInfo.sessionId }
        : null);
    const persistence = attachPersistenceCwd(handle, agent.cwd);
    if (isDeepStrictEqual(agent.persistence, persistence)) return false;
    agent.persistence = persistence;
    return true;
  }

  private async hydrateTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    options?: HydrateTimelineOptions,
  ): Promise<void> {
    if (agent.historyPrimed && !options?.force) {
      return;
    }

    const broadcast = options?.broadcast ?? false;
    const broadcastTimeline = options?.broadcastTimeline ?? broadcast;

    if (options?.force) {
      await this.forceHydrateTimelineFromLegacyProviderHistory(
        agent,
        typeof broadcast === "function" ? broadcast() : broadcast,
        typeof broadcastTimeline === "function" ? broadcastTimeline() : broadcastTimeline,
      );
      return;
    }

    await this.primeTimelineFromLegacyProviderHistory(agent, broadcast);
  }

  private async forceHydrateTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean,
    broadcastTimeline: boolean,
  ): Promise<void> {
    const historyEvents: Extract<AgentStreamEvent, { type: "timeline" }>[] = [];
    const providerSubagentEvents: Extract<AgentStreamEvent, { type: "provider_subagent" }>[] = [];
    for await (const rawEvent of agent.session.streamHistory()) {
      const event = limitAgentStreamEventContent(rawEvent);
      if (event.type === "timeline") {
        if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
          continue;
        }
        historyEvents.push(event);
      } else if (event.type === "provider_subagent") {
        providerSubagentEvents.push(event);
      }
    }

    this.agentStreamCoalescer.flushAndDiscard(agent.id);
    await this.deleteCommittedTimeline(agent.id);
    this.timelineStore.delete(agent.id);
    this.timelineStore.initialize(agent.id, { timestamp: new Date().toISOString() });
    agent.historyPrimed = true;

    for (const event of this.providerSubagents.deleteParent(agent.id)) {
      if (broadcast) {
        this.dispatch({ type: "provider_subagent", event });
      }
    }
    for (const event of providerSubagentEvents) {
      const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
      if (broadcast) {
        this.dispatch({ type: "provider_subagent", event: update });
      }
    }
    for (const event of historyEvents) {
      const row = this.recordTimeline(
        agent.id,
        event.item,
        event.timestamp ? { timestamp: event.timestamp } : undefined,
      );
      if (broadcastTimeline) {
        this.dispatchStream(agent.id, event, {
          seq: row.seq,
          epoch: this.timelineStore.getEpoch(agent.id),
          timestamp: row.timestamp,
        });
      }
    }
    this.touchUpdatedAt(agent);
    this.emitState(agent);
  }

  private async primeTimelineFromLegacyProviderHistory(
    agent: ActiveManagedAgent,
    broadcast: boolean | (() => boolean),
  ): Promise<void> {
    const deferredBroadcast = typeof broadcast === "function";
    const timelineEvents: Array<{
      event: Extract<AgentStreamEvent, { type: "timeline" }>;
      row: AgentTimelineRow;
    }> = [];
    const providerSubagentEvents: AgentManagerEvent[] = [];
    agent.historyPrimed = false;
    try {
      for await (const rawEvent of agent.session.streamHistory()) {
        const event = limitAgentStreamEventContent(rawEvent);
        if (event.type === "provider_subagent") {
          const update = this.providerSubagents.apply(agent.id, event.provider, event.event);
          const managerEvent: AgentManagerEvent = { type: "provider_subagent", event: update };
          if (deferredBroadcast) {
            providerSubagentEvents.push(managerEvent);
          } else if (broadcast) {
            this.dispatch(managerEvent);
          }
          continue;
        }
        if (event.type !== "timeline") {
          continue;
        }
        if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
          continue;
        }
        const row = this.recordTimeline(
          agent.id,
          event.item,
          event.timestamp ? { timestamp: event.timestamp } : undefined,
        );
        if (deferredBroadcast) {
          timelineEvents.push({ event, row });
        } else if (broadcast) {
          this.dispatchStream(agent.id, event, {
            seq: row.seq,
            epoch: this.timelineStore.getEpoch(agent.id),
            timestamp: row.timestamp,
          });
        }
      }
    } catch (error) {
      this.logger.warn({ err: error, agentId: agent.id }, "Failed to hydrate provider history");
      throw error;
    }
    agent.historyPrimed = true;

    if (typeof broadcast !== "function" || !broadcast()) {
      return;
    }
    for (const event of providerSubagentEvents) {
      this.dispatch(event);
    }
    for (const { event, row } of timelineEvents) {
      this.dispatchStream(agent.id, event, {
        seq: row.seq,
        epoch: this.timelineStore.getEpoch(agent.id),
        timestamp: row.timestamp,
      });
    }
  }

  private notifyForegroundTurnWaiters(agentId: string, event: AgentStreamEvent): void {
    const turnId = getAgentStreamEventTurnId(event);
    if (turnId == null) {
      return;
    }

    const agent = this.agents.get(agentId);
    if (!agent) {
      return;
    }

    this.runs.notifyAgentWaiters(agent, event);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        event,
      },
      "agent.manager.notify_waiters.coalesced",
    );
  }

  private retireOwnedTerminalLiveness(agent: ActiveManagedAgent, event: AgentStreamEvent): void {
    if (!isTurnTerminalEvent(event)) return;
    const turnId = getAgentStreamEventTurnId(event);
    if (
      !turnId ||
      this.agents.get(agent.id) !== agent ||
      agent.activeTurnId !== turnId ||
      agent.runLiveness?.turnId !== turnId
    )
      return;
    // Owned termination ends reminder eligibility before unrelated Git enrichment.
    this.runLiveness.retire(agent, turnId);
    this.emitState(agent, { persist: false });
  }

  private async handleStreamEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    options?: HandleStreamEventOptions,
  ): Promise<boolean> {
    const fromHistory = options?.fromHistory === true;
    this.runLiveness.observe(agent, event, fromHistory);
    this.confirmedRecovery.observe(agent, event, fromHistory);
    const sourceEvent = event;
    event = limitAgentStreamEventContent(event);
    const identified = attachManagedTurnIdentity(agent, event, fromHistory);
    event = identified.event;
    const eventTurnId = identified.turnId;
    const isForegroundEvent = agent.activeForegroundTurnId === eventTurnId;
    this.traceHandleStreamEventStart(agent, event, eventTurnId, isForegroundEvent);
    if (
      eventTurnId &&
      isTurnTerminalEvent(event) &&
      this.runs.hasFinalizedTurn(agent, eventTurnId)
    ) {
      return false;
    }

    // Only update timestamp for live events, not history replay
    if (!fromHistory) {
      this.retireOwnedTerminalLiveness(agent, sourceEvent);
      this.touchUpdatedAt(agent);
      if (
        updateAgentWaitEvent(
          agent,
          event,
          false,
          this.runLiveness.getConfig().enabled ? this.runLiveness.getTime() : undefined,
        )
      )
        this.emitState(agent, { persist: false });
      if (this.agentStreamCoalescer.handle(agent.id, event)) {
        this.traceCoalescerBuffered(agent, event, eventTurnId);
        return false;
      }
      this.agentStreamCoalescer.flushFor(agent.id);
    }

    event = await this.prepareTurnGitTerminalEvent(agent, event, eventTurnId, fromHistory);

    let terminalDisposition: ActiveTurnTerminalDisposition = "untracked";
    if (isTurnTerminalEvent(event)) {
      terminalDisposition = this.applyActiveTurnTerminal(agent, eventTurnId, fromHistory);
    }

    const flags: StreamEventFlags = { shouldDispatchEvent: true, shouldNotifyWaiters: true };

    const dispatchPromise = this.dispatchStreamEventByType({
      agent,
      event,
      options,
      isForegroundEvent,
      eventTurnId,
      terminalDisposition,
      flags,
    });
    if (dispatchPromise) {
      await dispatchPromise;
    }

    if (!fromHistory) {
      if (isTurnTerminalEvent(event)) {
        this.runs.settleTerminalRun(agent.id, eventTurnId);
        if (isForegroundEvent) {
          this.finalizeForegroundTurn(agent, eventTurnId);
        }
      }

      if (flags.shouldDispatchEvent) {
        this.dispatchStream(agent.id, event, { timestamp: new Date().toISOString() });
      }
    }

    this.traceHandleStreamEventEnd(agent, event, eventTurnId, flags);
    if (!fromHistory && isTurnTerminalEvent(sourceEvent)) {
      this.trackBackgroundTask(
        this.runForegroundMutation(agent.id, async () => {
          await this.confirmedRecovery.restore(agent, sourceEvent);
        }),
      );
    }

    return flags.shouldNotifyWaiters;
  }

  private traceHandleStreamEventStart(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    isForegroundEvent: boolean,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        isForegroundEvent,
        event,
      },
      "agent.manager.handle_stream_event.start",
    );
  }

  private traceCoalescerBuffered(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        event,
      },
      "agent.manager.coalescer.buffer",
    );
  }

  private traceHandleStreamEventEnd(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    flags: StreamEventFlags,
  ): void {
    this.logger.trace(
      {
        agentId: agent.id,
        provider: event.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        shouldDispatchEvent: flags.shouldDispatchEvent,
        shouldNotifyWaiters: flags.shouldNotifyWaiters,
        event,
      },
      "agent.manager.handle_stream_event.end",
    );
  }

  private dispatchStreamEventByType(params: {
    agent: ActiveManagedAgent;
    event: AgentStreamEvent;
    options: HandleStreamEventOptions | undefined;
    isForegroundEvent: boolean;
    eventTurnId: string | undefined;
    terminalDisposition: ActiveTurnTerminalDisposition;
    flags: StreamEventFlags;
  }): Promise<void> | undefined {
    const { agent, event, options, isForegroundEvent, eventTurnId, terminalDisposition, flags } =
      params;
    switch (event.type) {
      case "thread_started":
        this.onStreamThreadStarted(agent);
        return undefined;
      case "usage_updated":
        agent.lastUsage = event.usage;
        this.emitState(agent);
        return undefined;
      case "mode_changed":
        agent.currentModeId = event.currentModeId;
        agent.availableModes = event.availableModes;
        if (agent.runtimeInfo) {
          agent.runtimeInfo = { ...agent.runtimeInfo, modeId: event.currentModeId };
        }
        flags.shouldDispatchEvent = false;
        this.emitState(agent);
        return undefined;
      case "model_changed":
        agent.runtimeInfo = event.runtimeInfo;
        this.refreshPersistence(agent);
        agent.currentModeId = event.runtimeInfo.modeId ?? agent.currentModeId;
        flags.shouldDispatchEvent = false;
        this.emitState(agent);
        return undefined;
      case "thinking_option_changed":
        agent.config.thinkingOptionId = event.thinkingOptionId ?? undefined;
        if (agent.runtimeInfo) {
          agent.runtimeInfo = {
            ...agent.runtimeInfo,
            thinkingOptionId: event.thinkingOptionId,
          };
        }
        flags.shouldDispatchEvent = false;
        this.emitState(agent);
        return undefined;
      case "timeline":
        return this.onStreamTimelineEvent({ agent, event, options, flags });
      case "turn_completed":
        this.onStreamTurnCompleted({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
        });
        return undefined;
      case "turn_failed":
        return this.onStreamTurnFailed({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
      case "turn_canceled":
        this.onStreamTurnCanceled({
          agent,
          event,
          eventTurnId,
          isForegroundEvent,
          terminalDisposition,
          options,
        });
        return undefined;
      case "turn_started":
        this.onStreamTurnStarted({ agent, eventTurnId, isForegroundEvent, flags });
        return undefined;
      case "permission_requested":
        this.onStreamPermissionRequested(agent, event);
        return undefined;
      case "permission_resolved":
        this.onStreamPermissionResolved({ agent, event, options, flags });
        return undefined;
      default:
        return undefined;
    }
  }

  private onStreamThreadStarted(agent: ActiveManagedAgent): void {
    if (this.refreshPersistence(agent)) this.emitState(agent);
    void this.refreshRuntimeInfo(agent);
  }

  private async onStreamTimelineEvent(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "timeline" }>;
    options: { fromHistory?: boolean } | undefined;
    flags: StreamEventFlags;
  }): Promise<void> {
    const { agent, event, options, flags } = params;

    if (event.item.type === "user_message" && isSystemInjectedEnvelope(event.item.text)) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    if (
      event.item.type === "user_message" &&
      event.item.clientMessageId &&
      this.reconcileSubmittedPromptEcho(agent, event.item, event.turnId)
    ) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    if (options?.fromHistory) {
      this.recordTimeline(
        agent.id,
        event.item,
        event.timestamp ? { timestamp: event.timestamp } : undefined,
      );
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }

    this.recordAndDispatchTimelineItem(agent.id, event.item, event.provider, event.turnId);
    if (event.item.type === "user_message") {
      agent.lastUserMessageAt = new Date();
      this.emitState(agent);
    }
    flags.shouldDispatchEvent = false;
    flags.shouldNotifyWaiters = true;
  }

  private onStreamTurnCompleted(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_completed" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
  }): void {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
      },
      "agent.manager.turn.completed",
    );
    if (terminalDisposition === "stale") return;
    if (event.usage) {
      agent.lastUsage = { ...agent.lastUsage, ...event.usage };
    }
    // If no usage on turn_completed, keep lastUsage as-is so context window
    // data accumulated during streaming isn't lost when the provider omits
    // it from the completion event.
    agent.lastError = undefined;
    if (
      !isForegroundEvent &&
      !agent.activeForegroundTurnId &&
      agent.lifecycle !== "idle" &&
      !agent.pendingReplacement
    ) {
      (agent as ActiveManagedAgent).lifecycle = "idle";
      this.emitState(agent);
    }
    void this.refreshRuntimeInfo(agent);
  }

  private turnGitBaselineKey(agentId: string, turnId: string): string {
    return `${agentId}:${turnId}`;
  }

  private async prepareTurnGitTerminalEvent(
    agent: ActiveManagedAgent,
    event: AgentStreamEvent,
    turnId: string | undefined,
    fromHistory: boolean,
  ): Promise<AgentStreamEvent> {
    if (fromHistory || !turnId) {
      return event;
    }
    if (event.type === "turn_completed") {
      return await this.attachTurnGitChanges(agent, event, turnId);
    }
    if (isTurnTerminalEvent(event)) {
      this.turnGitBaselines.delete(this.turnGitBaselineKey(agent.id, turnId));
    }
    return event;
  }

  private async captureTurnGitBaselineForAgent(
    agent: ActiveManagedAgent,
  ): Promise<TurnGitBaseline | null> {
    try {
      const { writableProjectDirectories } = readProjectDirectoryAgentConfig(agent.config);
      return await this.turnGitChangeCapture.captureBaseline({
        cwd: agent.cwd,
        writableProjectDirectories,
      });
    } catch (error) {
      this.logger.warn(
        { err: error, agentId: agent.id },
        "Failed to capture Git baseline for Agent turn",
      );
      return null;
    }
  }

  private async attachTurnGitChanges(
    agent: ActiveManagedAgent,
    event: Extract<AgentStreamEvent, { type: "turn_completed" }>,
    turnId: string,
  ): Promise<Extract<AgentStreamEvent, { type: "turn_completed" }>> {
    const key = this.turnGitBaselineKey(agent.id, turnId);
    const baseline = this.turnGitBaselines.get(key);
    this.turnGitBaselines.delete(key);
    if (!baseline) {
      return event;
    }
    try {
      const turnChanges = await this.turnGitChangeCapture.captureChanges(baseline);
      if (turnChanges.repositories.length === 0) {
        return event;
      }
      const updatedRow = this.timelineStore.attachTurnChangesToLastAssistant(
        agent.id,
        turnId,
        turnChanges,
      );
      if (updatedRow) {
        this.enqueueDurableTimelineUpdate(agent.id, updatedRow);
      }
      return copyAgentStreamEvent(event, { turnChanges });
    } catch (error) {
      this.logger.warn(
        { err: error, agentId: agent.id, turnId },
        "Failed to capture Git changes for Agent turn",
      );
      return event;
    }
  }

  private async onStreamTurnFailed(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options: { fromHistory?: boolean } | undefined;
  }): Promise<void> {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition, options } = params;
    this.logger.warn(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        eventTurnId,
        error: event.error,
        code: event.code,
        diagnostic: event.diagnostic,
      },
      "handleStreamEvent: turn_failed",
    );
    if (terminalDisposition === "stale") return;
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      agent.lifecycle = "error";
    }
    agent.lastError = event.error;
    await this.appendSystemErrorTimelineMessage(
      agent,
      event.provider,
      this.formatTurnFailedMessage(event),
      options,
    );
    this.resolvePendingPermissionsForAgent(agent, event.provider, options, "Turn failed");
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      this.emitState(agent);
    }
  }

  private onStreamTurnCanceled(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "turn_canceled" }>;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    terminalDisposition: ActiveTurnTerminalDisposition;
    options:
      | {
          fromHistory?: boolean;
        }
      | undefined;
  }): void {
    const { agent, event, eventTurnId, isForegroundEvent, terminalDisposition, options } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        eventTurnId,
      },
      "agent.manager.turn.canceled",
    );
    if (terminalDisposition === "stale") return;
    if (!isForegroundEvent && !agent.activeForegroundTurnId && !agent.pendingReplacement) {
      agent.lifecycle = "idle";
    }
    agent.lastError = undefined;
    this.resolvePendingPermissionsForAgent(agent, event.provider, options, "Interrupted");
    if (!isForegroundEvent && !agent.activeForegroundTurnId) {
      this.emitState(agent);
    }
  }

  private onStreamTurnStarted(params: {
    agent: ActiveManagedAgent;
    eventTurnId: string | undefined;
    isForegroundEvent: boolean;
    flags: StreamEventFlags;
  }): void {
    const { agent, eventTurnId, isForegroundEvent, flags } = params;
    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: eventTurnId,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
      },
      "agent.manager.turn.started",
    );
    if (isForegroundEvent) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }
    if (agent.activeForegroundTurnId) {
      flags.shouldDispatchEvent = false;
      flags.shouldNotifyWaiters = false;
      return;
    }
    this.runs.trackAutonomousRun(agent.id, eventTurnId ?? null);
    if (eventTurnId) {
      this.openActiveTurn(agent, eventTurnId, new Date());
    }
    agent.lifecycle = "running";
    this.emitState(agent);
  }

  private onStreamPermissionRequested(
    agent: ActiveManagedAgent,
    event: Extract<AgentStreamEvent, { type: "permission_requested" }>,
  ): void {
    const hadPendingPermissions = agent.pendingPermissions.size > 0;
    agent.pendingPermissions.set(event.request.id, event.request);
    if (!hadPendingPermissions && !agent.internal) {
      this.broadcastAgentAttention(agent, "permission");
    }
    this.emitState(agent);
  }

  private onStreamPermissionResolved(params: {
    agent: ActiveManagedAgent;
    event: Extract<AgentStreamEvent, { type: "permission_resolved" }>;
    options: { fromHistory?: boolean } | undefined;
    flags: StreamEventFlags;
  }): void {
    const { agent, event, options, flags } = params;
    agent.pendingPermissions.delete(event.requestId);
    if (!options?.fromHistory && agent.inFlightPermissionResponses.has(event.requestId)) {
      agent.bufferedPermissionResolutions.set(event.requestId, event);
      flags.shouldDispatchEvent = false;
      return;
    }
    this.emitState(agent);
  }

  private resolvePendingPermissionsForAgent(
    agent: ActiveManagedAgent,
    provider: AgentProvider,
    options: { fromHistory?: boolean } | undefined,
    message: string,
  ): void {
    for (const [requestId] of agent.pendingPermissions) {
      agent.pendingPermissions.delete(requestId);
      this.frameworkPermissionHandlers.get(agent.id)?.delete(requestId);
      if (!options?.fromHistory) {
        this.dispatchStream(agent.id, {
          type: "permission_resolved",
          provider,
          requestId,
          resolution: { behavior: "deny", message },
        });
      }
    }
  }

  private recordAndDispatchTimelineItem(
    agentId: string,
    item: AgentTimelineItem,
    provider: AgentProvider,
    turnId?: string,
    options?: { providerMessageId?: string },
  ): AgentStreamEvent {
    const row = this.recordTimeline(agentId, item, { ...options, turnId });
    const event: AgentStreamEvent = {
      type: "timeline",
      item,
      provider,
      ...(turnId !== undefined ? { turnId } : {}),
    };
    this.dispatchStream(agentId, event, {
      seq: row.seq,
      epoch: this.timelineStore.getEpoch(agentId),
      timestamp: row.timestamp,
    });

    if (
      item.type === "tool_call" &&
      item.status === "completed" &&
      item.detail?.type === "shell" &&
      commandMayHaveChangedExternalState(item.detail.command)
    ) {
      const agent = this.agents.get(agentId);
      if (agent) {
        this.onWorkspaceStateMayHaveChanged?.({ cwd: agent.cwd });
      }
    }

    return event;
  }

  private recordSubmittedPrompt(
    agent: ActiveManagedAgent,
    prompt: AgentPromptInput,
    clientMessageId: string,
    options?: { messageId?: string; providerMessageId?: string; turnId?: string },
  ): void {
    if (this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId)) {
      return;
    }
    this.touchUpdatedAt(agent);
    agent.lastUserMessageAt = new Date();
    const item: AgentTimelineItem = {
      type: "user_message",
      text: submittedPromptText(prompt),
      clientMessageId,
      ...(options?.messageId ? { messageId: options.messageId } : {}),
    };
    this.recordAndDispatchTimelineItem(agent.id, item, agent.provider, options?.turnId, options);
  }

  private reconcileSubmittedPromptEcho(
    agent: ActiveManagedAgent,
    item: Extract<AgentTimelineItem, { type: "user_message" }>,
    turnId?: string,
  ): AgentTimelineRow | null {
    const { clientMessageId, messageId } = item;
    if (!clientMessageId) return null;
    let existing = this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId);
    if (!existing) {
      this.recordSubmittedPrompt(agent, item.text, clientMessageId, {
        messageId: clientMessageId,
        ...(messageId ? { providerMessageId: messageId } : {}),
        ...(turnId ? { turnId } : {}),
      });
      existing = this.timelineStore.getSubmittedUserMessage(agent.id, clientMessageId);
    }
    if (!existing || existing.item.type !== "user_message") return null;
    if (messageId) {
      const enriched = this.timelineStore.enrichSubmittedUserMessage(
        agent.id,
        clientMessageId,
        messageId,
      );
      if (enriched) this.enqueueDurableTimelineUpdate(agent.id, enriched);
    }
    return existing;
  }

  private async appendSystemErrorTimelineMessage(
    agent: ActiveManagedAgent,
    provider: AgentProvider,
    message: string,
    options?: { fromHistory?: boolean },
  ): Promise<void> {
    if (options?.fromHistory) {
      return;
    }

    const normalized = message.trim();
    if (!normalized) {
      return;
    }

    const text = `${SYSTEM_ERROR_PREFIX} ${normalized}`;
    const lastItem = await this.getLastItemFromStores(agent.id);
    if (lastItem?.type === "assistant_message" && lastItem.text === text) {
      return;
    }

    const item: AgentTimelineItem = { type: "assistant_message", text };
    const row = this.recordTimeline(agent.id, item);
    this.dispatchStream(
      agent.id,
      {
        type: "timeline",
        item,
        provider,
      },
      {
        seq: row.seq,
        epoch: this.timelineStore.getEpoch(agent.id),
        timestamp: row.timestamp,
      },
    );
  }

  private formatTurnFailedMessage(
    event: Extract<AgentStreamEvent, { type: "turn_failed" }>,
  ): string {
    const base = event.error.trim();
    const parts = [base.length > 0 ? base : "Provider run failed"];
    const code = event.code?.trim();
    if (code) {
      parts.push(`code: ${code}`);
    }
    const diagnostic = event.diagnostic?.trim();
    if (diagnostic && diagnostic !== base) {
      parts.push(diagnostic);
    }
    return parts.join("\n\n");
  }

  private recordTimeline(
    agentId: string,
    item: AgentTimelineItem,
    options?: {
      timestamp?: string;
      providerMessageId?: string;
      turnId?: string;
    },
  ): AgentTimelineRow {
    item = limitAgentTimelineItemContent(item);
    const row = this.timelineStore.append(agentId, item, options);
    this.enqueueDurableTimelineAppend(agentId, row);
    return row;
  }

  private emitState(agent: ManagedAgent, options?: { persist?: boolean }): void {
    this.runLiveness.sync(agent);
    syncAgentWaitState(
      agent,
      this.runLiveness.getConfig().enabled ? this.runLiveness.getTime() : undefined,
    );
    // Keep attention as an edge-triggered unread signal, not a level signal.
    this.checkAndSetAttention(agent);
    if (options?.persist !== false) {
      this.enqueueBackgroundPersist(agent);
    }

    this.syncFeaturesFromSession(agent);

    this.logger.trace(
      {
        agentId: agent.id,
        provider: agent.provider,
        sessionId: agent.persistence?.sessionId ?? undefined,
        turnId: agent.activeForegroundTurnId ?? undefined,
        lifecycle: agent.lifecycle,
        activeForegroundTurnId: agent.activeForegroundTurnId,
        pendingPermissions: agent.pendingPermissions.size,
        persist: options?.persist !== false,
      },
      "agent.manager.emit_state",
    );

    this.dispatch({
      type: "agent_state",
      agent: { ...agent },
    });
  }

  private syncFeaturesFromSession(agent: ManagedAgent): void {
    if ("session" in agent && agent.session?.features) {
      agent.features = agent.session.features;
    }
  }

  private checkAndSetAttention(agent: ManagedAgent): void {
    const previousStatus = this.previousStatuses.get(agent.id);
    const currentStatus = agent.lifecycle;

    // Track the new status
    this.previousStatuses.set(agent.id, currentStatus);

    // Skip attention tracking for internal agents
    if (agent.internal) {
      return;
    }

    // Check if agent transitioned from running to idle (finished)
    if (previousStatus === "running" && currentStatus === "idle") {
      agent.attention = {
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: new Date(),
      };
      this.broadcastAgentAttention(agent, "finished");
      return;
    }

    // Check if agent entered error state
    if (previousStatus !== "error" && currentStatus === "error") {
      agent.attention = {
        requiresAttention: true,
        attentionReason: "error",
        attentionTimestamp: new Date(),
      };
      this.broadcastAgentAttention(agent, "error");
      return;
    }
  }

  private enqueueBackgroundPersist(agent: ManagedAgent): void {
    const ownership = this.sessionOwnership.get(agent.id);
    const task = this.persistSnapshot(agent, undefined, ownership).catch((err) => {
      this.logger.error({ err, agentId: agent.id }, "Failed to persist agent snapshot");
    });
    this.trackBackgroundTask(task);
  }

  private enqueueDurableTimelineAppend(agentId: string, row: AgentTimelineRow): void {
    if (!this.durableTimelineStore) {
      return;
    }
    const task = this.durableTimelineStore.bulkInsert(agentId, [row]).catch((err) => {
      this.logger.error(
        { err, agentId, seq: row.seq, itemType: row.item.type },
        "Failed to append timeline row to durable store",
      );
    });
    this.trackBackgroundTask(task);
  }

  private enqueueDurableTimelineBulkInsert(
    agentId: string,
    rows: readonly AgentTimelineRow[],
  ): void {
    if (!this.durableTimelineStore || rows.length === 0) {
      return;
    }
    const task = this.durableTimelineStore.bulkInsert(agentId, rows).catch((err) => {
      this.logger.error(
        { err, agentId, rowCount: rows.length },
        "Failed to seed durable timeline store",
      );
    });
    this.trackBackgroundTask(task);
  }

  private enqueueDurableTimelineUpdate(agentId: string, row: AgentTimelineRow): void {
    if (!this.durableTimelineStore) return;
    const task = this.durableTimelineStore.updateCommittedRow(agentId, row).catch((err) => {
      this.logger.error(
        { err, agentId, seq: row.seq, itemType: row.item.type },
        "Failed to enrich durable timeline row",
      );
    });
    this.trackBackgroundTask(task);
  }

  private trackBackgroundTask(task: Promise<void>): void {
    this.backgroundTasks.add(task);
    const cleanup = () => void this.backgroundTasks.delete(task);
    void task.then(cleanup, cleanup);
  }

  private trackAgentRegistrationOperation<T>(result: Promise<T>): Promise<T> {
    const settled = result.then(
      () => undefined,
      (error: unknown) => {
        if (error instanceof UnregisteredAgentRuntimeCloseError) throw error;
      },
    );
    this.agentRegistrationTasks.add(settled);
    const cleanup = () => void this.agentRegistrationTasks.delete(settled);
    void settled.then(cleanup, cleanup);
    return result;
  }

  /**
   * Flush any background persistence work (best-effort).
   */
  async flush(): Promise<void> {
    await this.flushTasks({ includeAgentRegistrations: false });
  }

  /**
   * Flush persistence and agent registrations that crossed the synchronous
   * shutdown barrier. Those registrations own provider sessions until they
   * either install them or close them.
   */
  async flushForShutdown(): Promise<void> {
    await this.flushTasks({ includeAgentRegistrations: true });
  }

  private async flushTasks(options: { includeAgentRegistrations: boolean }): Promise<void> {
    this.agentStreamCoalescer.flushAll();
    // Drain tasks, including tasks spawned while awaiting.
    while (
      this.backgroundTasks.size > 0 ||
      (options.includeAgentRegistrations && this.agentRegistrationTasks.size > 0)
    ) {
      const pending = options.includeAgentRegistrations
        ? [...this.backgroundTasks, ...this.agentRegistrationTasks]
        : [...this.backgroundTasks];
      await Promise.allSettled(pending);
    }
  }

  private broadcastAgentAttention(
    agent: ManagedAgent,
    reason: "finished" | "error" | "permission",
  ): void {
    if (isDelegatedAgent(agent)) {
      return;
    }

    this.onAgentAttention?.({
      agentId: agent.id,
      provider: agent.provider,
      reason,
    });
  }

  private dispatchStream(
    agentId: string,
    event: AgentStreamEvent,
    metadata?: {
      seq?: number;
      epoch?: string;
      timestamp?: string;
    },
  ): void {
    if (event.type === "timeline") {
      event = copyAgentStreamEvent(event, {
        item: limitAgentTimelineItemContent(event.item),
      });
    }
    const agent = this.agents.get(agentId);
    this.logger.trace(
      {
        agentId,
        provider: event.provider,
        sessionId: agent?.persistence?.sessionId ?? undefined,
        turnId: getAgentStreamEventTurnId(event),
        metadata,
        event,
      },
      "agent.manager.dispatch_stream",
    );
    this.dispatch({ type: "agent_stream", agentId, event, ...metadata });
  }

  private dispatch(event: AgentManagerEvent): void {
    for (const subscriber of this.subscribers) {
      if (
        subscriber.agentId &&
        event.type === "run_liveness_reminder" &&
        subscriber.agentId !== event.reminder.agentId
      )
        continue;
      if (
        subscriber.agentId &&
        event.type === "agent_stream" &&
        subscriber.agentId !== event.agentId
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "agent_state" &&
        subscriber.agentId !== event.agent.id
      ) {
        continue;
      }
      if (
        subscriber.agentId &&
        event.type === "provider_subagent" &&
        subscriber.agentId !==
          (event.event.type === "upsert"
            ? event.event.subagent.parentAgentId
            : event.event.parentAgentId)
      ) {
        continue;
      }
      // Skip internal agents for global subscribers (those without a specific agentId)
      if (!subscriber.agentId && this.eventBelongsToInternalAgent(event)) {
        continue;
      }
      subscriber.callback(event);
    }
  }

  private eventBelongsToInternalAgent(event: AgentManagerEvent): boolean {
    if (event.type === "run_liveness_reminder")
      return this.agents.get(event.reminder.agentId)?.internal === true;
    if (event.type === "agent_state") return event.agent.internal === true;
    if (event.type === "agent_stream") return this.agents.get(event.agentId)?.internal === true;
    if (event.type !== "provider_subagent") return false;
    const parentAgentId =
      event.event.type === "upsert"
        ? event.event.subagent.parentAgentId
        : event.event.parentAgentId;
    return this.agents.get(parentAgentId)?.internal === true;
  }

  private async normalizeConfig(
    config: AgentSessionConfig,
    options: NormalizeConfigOptions = {},
  ): Promise<AgentSessionConfig> {
    const normalized: AgentSessionConfig = { ...config };

    // Always resolve cwd to absolute path for consistent history file lookup
    if (normalized.cwd) {
      normalized.cwd = resolve(normalized.cwd);
      try {
        const cwdStats = await stat(normalized.cwd);
        if (!cwdStats.isDirectory()) {
          throw new Error(`Working directory is not a directory: ${normalized.cwd}`);
        }
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          throw new Error(`Working directory does not exist: ${normalized.cwd}`, { cause: error });
        }
        if (error instanceof Error) {
          throw error;
        }
        throw new Error(`Failed to access working directory: ${normalized.cwd}`, { cause: error });
      }
    }

    if (typeof normalized.model === "string") {
      const trimmed = normalized.model.trim();
      normalized.model = trimmed.length > 0 && trimmed !== "default" ? trimmed : undefined;
    }

    const shouldResolveDefaultModel = options.resolveDefaultModel ?? true;
    if (shouldResolveDefaultModel && !normalized.model) {
      const defaultModelId = await this.resolveDefaultModelId(normalized);
      if (defaultModelId) {
        normalized.model = defaultModelId;
      }
    }

    return this.applyProviderConfiguration(normalized);
  }

  private applyProviderConfiguration(config: AgentSessionConfig): AgentSessionConfig {
    const definition = this.providerDefinitions.get(config.provider);
    if (config.providerOptions !== undefined && !definition?.validateOptions) {
      throw new Error(`Provider '${config.provider}' does not accept providerOptions`);
    }
    const validatedOptions = definition?.validateOptions?.(config.providerOptions);
    const withOptions = definition?.applyOptions
      ? definition.applyOptions(config, validatedOptions)
      : config;
    this.validateToolPolicyServers(withOptions);
    if (withOptions.toolPolicy && !definition?.applyToolPolicy) {
      throw new Error(
        `Provider '${config.provider}' cannot preapprove exact MCP tools for unattended execution`,
      );
    }
    return definition?.applyToolPolicy
      ? definition.applyToolPolicy(withOptions, withOptions.toolPolicy)
      : withOptions;
  }

  private validateToolPolicyServers(config: AgentSessionConfig): void {
    if (!config.toolPolicy) return;
    const serverNames = new Set(Object.keys(config.mcpServers ?? {}));
    for (const grant of config.toolPolicy.preapproved) {
      if (!serverNames.has(grant.server)) {
        throw new Error(
          `toolPolicy preapproval '${grant.server}.${grant.tool}' requires MCP server '${grant.server}' in the same agent request`,
        );
      }
    }
  }

  private async resolveDefaultModelId(config: AgentSessionConfig): Promise<string | undefined> {
    // Managed launches let the confined provider choose its default rather than
    // start an ordinary provider process just to discover a model.
    if (this.delegatedEgressRestricted || this.delegatedEgressRevocation) return undefined;
    const client = this.clients.get(config.provider);
    if (!client) {
      return undefined;
    }
    try {
      const catalog = await client.fetchCatalog({
        scope: "workspace",
        cwd: config.cwd,
        force: false,
      });
      return (catalog.models.find((model) => model.isDefault) ?? catalog.models[0])?.id;
    } catch {
      // Provider may not support model listing — leave model undefined.
      return undefined;
    }
  }

  private async prepareSessionConfig(
    config: AgentSessionConfig,
    agentId: string,
    env?: Record<string, string>,
    labels?: Record<string, string>,
    ownership?: AbortController,
  ): Promise<PreparedSessionConfig> {
    const explicitDefault =
      !config.model &&
      labels?.["paseo.recovery.model.source"] === "config" &&
      Number(labels["paseo.recovery.model.revision"]) > 0;
    const storedConfig = await this.normalizeConfig(stripInternalPaseoMcpServer(config), {
      env,
      resolveDefaultModel: !explicitDefault,
    });
    if (ownership) this.assertSessionOwnership(agentId, ownership);
    this.syncSharedSkills({ ensureNativeDirs: true });
    const selectedSkillIds = this.selectedSkillIdsByAgent.get(agentId);
    if (selectedSkillIds !== undefined) {
      this.syncSelectedSkillsForAgent({ id: agentId, config: storedConfig }, selectedSkillIds);
    }
    const rejectsPaseoMcpInjection =
      this.clients.get(config.provider)?.rejectsPaseoMcpInjection === true;
    const sharedMcpConfig = rejectsPaseoMcpInjection
      ? storedConfig
      : this.withSharedMcpServers(storedConfig, agentId);
    const launchConfig = await this.applyDaemonAppendSystemPrompt(
      withRuntimePaseoMcpServer({
        config: sharedMcpConfig,
        agentId,
        mcpBaseUrl: rejectsPaseoMcpInjection ? null : this.mcpBaseUrl,
        mcpAuthToken: this.mcpAuthToken,
      }),
      agentId,
    );
    return { storedConfig, launchConfig };
  }

  private withSharedMcpServers(config: AgentSessionConfig, agentId?: string): AgentSessionConfig {
    if (!this.mcpStore) return config;
    try {
      return withSharedMcpServers(
        config,
        this.mcpStore.list(),
        agentId ? this.selectedMcpServerIdsByAgent.get(agentId) : undefined,
      );
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to load shared MCP servers for agent launch");
      return config;
    }
  }

  private mergeSharedSkillCommands(
    commands: readonly AgentSlashCommand[],
    selectedSkillIds?: readonly string[],
  ): AgentSlashCommand[] {
    if (!this.skillStore) return [...commands].sort((a, b) => a.name.localeCompare(b.name));
    try {
      return mergeSharedSkillCommands(commands, this.skillStore.list(), selectedSkillIds);
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to load shared skills for command listing");
      return [...commands].sort((a, b) => a.name.localeCompare(b.name));
    }
  }

  private syncSharedSkills(options?: { ensureNativeDirs?: boolean }): void {
    if (!this.skillStore || !this.skillMaterializer) return;
    try {
      this.skillMaterializer.sync(this.skillStore.list(), options);
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to sync shared skill symlinks");
    }
  }

  private syncSelectedSkillsForAgent(
    agent: Pick<LiveManagedAgent, "id" | "config">,
    selectedSkillIds: readonly string[] | undefined,
  ): void {
    if (!this.skillStore || !this.skillMaterializer) return;
    const skills = this.skillStore.list();
    this.skillMaterializer.syncForWorkspace(
      agent.config.cwd,
      skills,
      selectedSkillIds ??
        skills
          .filter((skill) => skill.enabled && Boolean(skill.content?.trim()))
          .map((skill) => skill.id),
      { ensureNativeDirs: true },
    );
  }

  private defaultEnabledMcpServerIds(): readonly string[] | undefined {
    if (!this.mcpStore) return undefined;
    try {
      return normalizeSelectionIds(
        this.mcpStore
          .list()
          .filter((server) => server.enabled)
          .map((server) => server.id),
      );
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to load shared MCP defaults");
      return undefined;
    }
  }

  private defaultEnabledSkillIds(): readonly string[] | undefined {
    if (!this.skillStore) return undefined;
    try {
      return normalizeSelectionIds(
        this.skillStore
          .list()
          .filter((skill) => skill.enabled && Boolean(skill.content?.trim()))
          .map((skill) => skill.id),
      );
    } catch (error) {
      this.logger.warn({ err: error }, "Failed to load shared skill defaults");
      return undefined;
    }
  }

  private async resolveSharedSkillPrompt(
    agent: LiveManagedAgent,
    prompt: AgentPromptInput,
  ): Promise<AgentPromptInput> {
    if (!this.skillStore || typeof prompt !== "string") return prompt;
    if (!parseSlashInvocation(prompt)) return prompt;
    this.syncSharedSkills({ ensureNativeDirs: true });

    let providerCommands: AgentSlashCommand[] = [];
    if (agent.session.listCommands) {
      try {
        providerCommands = await agent.session.listCommands();
      } catch (error) {
        this.logger.debug(
          { err: error, agentId: agent.id },
          "Failed to load provider commands before shared skill resolution",
        );
      }
    }

    try {
      return resolveSharedSkillInvocation(
        prompt,
        this.skillStore.list(),
        providerCommands,
        this.selectedSkillIdsByAgent.get(agent.id),
      );
    } catch (error) {
      this.logger.warn({ err: error, agentId: agent.id }, "Failed to resolve shared skill prompt");
      return prompt;
    }
  }

  private async applyDaemonAppendSystemPrompt(
    config: AgentSessionConfig,
    agentId: string,
  ): Promise<AgentSessionConfig> {
    const daemonAppendSystemPrompt = composeSystemPromptParts(
      this.appendSystemPrompt,
      await this.daemonKnowledgePromptComposer?.(),
      this.agentAppendSystemPromptComposer?.(agentId, config),
    );
    const next = { ...config };
    delete next.daemonAppendSystemPrompt;

    return daemonAppendSystemPrompt
      ? {
          ...next,
          daemonAppendSystemPrompt,
        }
      : next;
  }

  private async buildLaunchContext(
    agentId: string,
    client: AgentClient,
    providerId: string,
    cwd: string,
    env?: Record<string, string>,
    workspaceId?: string,
  ): Promise<AgentLaunchContext> {
    const epoch = this.delegatedEgressEpoch;
    if (this.delegatedEgressRestricted && !client.supportsManagedDelegatedEgress) {
      throw new Error(
        `Provider '${providerId}' cannot disable delegated network tools in managed mode`,
      );
    }
    const context: AgentLaunchContext = {
      agentId,
      ...(this.delegatedEgressRestricted ? { managedDelegatedEgress: true } : {}),
      env: {
        ...env,
        PASEO_AGENT_ID: agentId,
        PASEO_AGENT_CWD: cwd,
      },
    };
    const selectedSkillIds = this.selectedSkillIdsByAgent.get(agentId);
    if (selectedSkillIds !== undefined && this.skillStore && this.skillMaterializer) {
      context.disabledSkillPaths = this.skillMaterializer.disabledSkillPaths(
        this.skillStore.list(),
        selectedSkillIds,
      );
    }
    this.launchEgressEpochs.set(context, epoch);
    const projectToolAuditContext = await this.projectToolAuditLaunchContextFactory?.({
      agentId,
      provider: client.provider,
      providerId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(context.managedDelegatedEgress ? { managedDelegatedEgress: true } : {}),
      cwd,
    });
    if (projectToolAuditContext) {
      context.env = {
        ...context.env,
        ...projectToolAuditContext.env,
      };
      context.projectToolAuditor = projectToolAuditContext.projectToolAuditor;
      context.projectToolAuditHook = projectToolAuditContext.projectToolAuditHook;
      context.configuredAgentHooks = projectToolAuditContext.configuredAgentHooks;
      if (context.managedDelegatedEgress) {
        context.managedModel = projectToolAuditContext.managedModel;
      }
    }
    if (
      this.paseoToolsEnabled &&
      (client.capabilities.supportsNativePaseoTools || context.managedDelegatedEgress) &&
      this.paseoToolCatalogFactory
    ) {
      context.paseoTools = await this.paseoToolCatalogFactory({ callerAgentId: agentId });
    }
    if (context.env) {
      delete context.env.PASEO_AGENT_IDENTITY;
      context.env.PASEO_AGENT_ID = agentId;
      if (this.paseoHome) {
        const { issueAgentLocalIdentityCredential } = await import("./agent-local-identity.js");
        context.env.PASEO_AGENT_IDENTITY = issueAgentLocalIdentityCredential(
          this.paseoHome,
          agentId,
        );
      }
    }
    this.assertLaunchEgressEpoch(context);
    return context;
  }

  private assertLaunchEgressEpoch(context: AgentLaunchContext): void {
    this.assertAcceptingAgentRegistrations();
    if (this.launchEgressEpochs.get(context) !== this.delegatedEgressEpoch) {
      throw new Error("Host network policy changed during Agent launch");
    }
  }

  private resolveProviderLaunchConfig(
    launchConfig: AgentSessionConfig,
    launchContext: AgentLaunchContext,
  ): AgentSessionConfig {
    this.assertLaunchEgressEpoch(launchContext);
    if (launchContext.managedDelegatedEgress && launchContext.agentId) {
      const managedConfig = { ...launchConfig };
      delete managedConfig.mcpServers;
      delete managedConfig.toolPolicy;
      return withRuntimePaseoMcpServer({
        config: managedConfig,
        agentId: launchContext.agentId,
        mcpBaseUrl: launchContext.paseoTools ? null : this.mcpBaseUrl,
        mcpAuthToken: this.mcpAuthToken,
      });
    }
    return launchContext.paseoTools ? stripInternalPaseoMcpServer(launchConfig) : launchConfig;
  }

  private async requireAvailableClient(options: { provider: AgentProvider }): Promise<AgentClient> {
    const client = this.clients.get(options.provider);
    if (!client) {
      const configuredProviders = this.getConfiguredProviderIds();
      throw new Error(
        `Unknown provider '${options.provider}'. Configured providers: ${formatProviderList(
          configuredProviders,
        )}.`,
      );
    }

    let unavailableReason: string | null = null;
    try {
      const available = await client.isAvailable();
      if (available) {
        return client;
      }
    } catch (error) {
      unavailableReason = error instanceof Error ? error.message : String(error);
    }

    const availableProviders = (await this.listProviderAvailability())
      .filter((entry) => entry.available)
      .map((entry) => entry.provider);
    const providerList = formatProviderList(availableProviders);
    const reason = unavailableReason ? ` Reason: ${unavailableReason}.` : "";
    throw new Error(
      `Provider '${options.provider}' is not available.${reason} Available providers: ${providerList}. Use one of those providers, or install/configure '${options.provider}'.`,
    );
  }

  private requireEnabledProvider(provider: AgentProvider): void {
    if (this.providerEnabled.get(provider) === false) {
      throw new Error(`Provider '${provider}' is disabled`);
    }
  }

  private getConfiguredProviderIds(): AgentProvider[] {
    return Array.from(new Set([...this.providerEnabled.keys(), ...this.clients.keys()]));
  }

  private requireClient(provider: AgentProvider): AgentClient {
    const client = this.clients.get(provider);
    if (!client) {
      throw new Error(`No client registered for provider '${provider}'`);
    }
    return client;
  }

  private async syncNativeArchiveState(
    provider: AgentProvider,
    persistence: AgentPersistenceHandle | null | undefined,
    state: "archive" | "restore",
  ): Promise<void> {
    if (!persistence) return;
    const client = this.clients.get(provider);
    const sync =
      state === "archive" ? client?.archiveNativeSession : client?.unarchiveNativeSession;
    if (!sync) return;
    if (state === "restore") {
      await sync.call(client, persistence);
      return;
    }
    try {
      await sync.call(client, persistence);
    } catch (error) {
      this.logger.warn(
        { error, provider, sessionId: persistence.sessionId },
        "Failed to archive native session (best-effort)",
      );
    }
  }

  private requireAgent(id: string): LiveManagedAgent {
    const normalizedId = validateAgentId(id, "requireAgent");
    const agent = this.agents.get(normalizedId);
    if (!agent) {
      throw new Error(`Unknown agent '${normalizedId}'`);
    }
    return agent;
  }

  private requireSessionAgent(id: string): ActiveManagedAgent {
    if (this.delegatedEgressRevocation) {
      throw new Error("Agent sessions are being revoked by Host network policy");
    }
    const agent = this.requireAgent(id);
    if (agent.session === null) {
      throw new Error(`Agent '${agent.id}' has no managed session`);
    }
    return agent;
  }

  private requirePublicAgent(id: string): LiveManagedAgent {
    const agent = this.requireAgent(id);
    if (agent.internal) {
      throw new Error(`Unknown agent '${agent.id}'`);
    }
    return agent;
  }
}

export function commandMayHaveChangedExternalState(command: string): boolean {
  const normalized = command.toLowerCase();
  // Commands that operate on remote state and do NOT trigger local file
  // watchers. Local git mutations (commit, checkout, merge, rebase, reset,
  // pull) are already caught by watchers on .git/HEAD and refs/heads/.
  return (
    // GitHub PR operations (merge, close, create, edit, comment, review)
    /\bgh\s+pr\s+(merge|close|create|edit|comment|review)\b/.test(normalized) ||
    // Pushes to remote — local refs unchanged, but remote state (PR checks,
    // mergeable status) may shift immediately after.
    /\bgit\s+push\b/.test(normalized) ||
    // Fetches update refs/remotes/ which our watchers do not watch, so
    // ahead/behind counts can drift stale until the next refresh.
    /\bgit\s+fetch\b/.test(normalized)
  );
}
