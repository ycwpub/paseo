import type pino from "pino";
import { drainTasks } from "../channels/async-storage.js";
import { z } from "zod";
import type {
  PaseoMemoryScope,
  PaseoMemorySourceRef,
  PaseoMemoryState,
  PaseoMemorySyncSelection,
  PaseoMemorySyncSnapshot,
  PaseoMemoryUpdateInput,
} from "@getpaseo/protocol/messages";
import type {
  AgentManager,
  AgentManagerEvent,
  AgentPromptContextComposer,
  ManagedAgent,
} from "../agent/agent-manager.js";
import type {
  AgentPromptInput,
  AgentStreamEvent,
  AgentTimelineItem,
} from "../agent/agent-sdk-types.js";
import {
  generateStructuredAgentResponseWithFallback,
  StructuredAgentFallbackError,
} from "../agent/agent-response-loop.js";
import type { ProviderSnapshotManager } from "../agent/provider-snapshot-manager.js";
import {
  resolveStructuredGenerationProviders,
  type StructuredGenerationDaemonConfig,
} from "../agent/structured-generation-providers.js";
import { isSystemInjectedEnvelope } from "../agent/agent-prompt.js";
import { stripMemoryFromPromptText } from "./memory-prompt.js";
import { retrieveRelevantMemoryMatches } from "./memory-retrieval.js";
import { evaluateMemoryExtractionCandidate } from "./memory-extraction-policy.js";
import { areMemoryScopesVisible, normalizeMemorySettings } from "./memory-model.js";
import { canStoreExtractedMemory, resolveMemoryContextPolicy } from "./memory-context-policy.js";
import { resolveMemoryScopePolicies } from "./memory-scope-policy.js";
import {
  describeMemoryScope,
  isExplicitMemoryRequest,
  parseMemoryCommand,
  resolveMemoryMode,
  type AgentMemoryMode,
} from "./memory-policy.js";
import { PaseoMemoryStore } from "./memory-store.js";
import { DEFAULT_MEMORY_USER_ID } from "./memory-users.js";
import { MemoryAgentIndex } from "./memory-agent-index.js";
import { MemoryDailyConsolidator } from "./memory-daily-consolidator.js";
import { projectMemoryScopes } from "./memory-scope-projection.js";
import { MemoryReadAudit, MemoryReadAuditStore } from "./memory-read-audit.js";

const MAX_PENDING_EXTRACTIONS = 50;
const CONSOLIDATE_EVERY_EXTRACTIONS = 10;
const MAX_PENDING_MEMORY_AGENTS = 500;
const MAX_PENDING_MEMORY_TURNS_PER_AGENT = 10;
const PENDING_MEMORY_TTL_MS = 24 * 60 * 60 * 1000;
const ExtractedMemorySchema = z.object({
  memories: z
    .array(
      z.object({
        id: z.string().min(1).optional(),
        title: z.string().min(1),
        category: z.enum(["preference", "fact", "procedure", "decision", "project", "other"]),
        content: z.string().min(1),
        keywords: z.array(z.string()).max(12),
        confidence: z.number().min(0).max(1),
        importance: z.number().min(0).max(1),
        scopeType: z.enum(["global", "project", "assistant"]).optional(),
        validUntil: z.string().nullable().optional(),
        sensitive: z.boolean().optional(),
      }),
    )
    .max(8),
});

interface TurnContent {
  prompt: string;
  answer: string;
  userMessageId?: string;
  assistantMessageId?: string;
}

interface AgentMemoryContext {
  mode: AgentMemoryMode;
  scopes: PaseoMemoryScope[];
  extractionInstructions: string[];
}

interface PendingMemoryTurn {
  runToken: string;
  context: AgentMemoryContext;
  audit: MemoryReadAudit;
  createdAt: number;
  turnId?: string;
}

export interface PaseoMemoryServiceOptions {
  store: PaseoMemoryStore;
  paseoHome: string;
  agentManager: AgentManager;
  providerSnapshotManager: Pick<ProviderSnapshotManager, "listProviders">;
  readDaemonConfig: () => StructuredGenerationDaemonConfig;
  resolveProjectId?: (workspaceId: string) => Promise<string | null>;
  logger: pino.Logger;
  onChanged?: (state: PaseoMemoryState) => void | Promise<void>;
}

export class PaseoMemoryService implements AgentPromptContextComposer {
  private readonly store: PaseoMemoryStore;
  private readonly agentIndex: MemoryAgentIndex;
  private readonly agentManager: AgentManager;
  private readonly providerSnapshotManager: Pick<ProviderSnapshotManager, "listProviders">;
  private readonly readDaemonConfig: () => StructuredGenerationDaemonConfig;
  private readonly resolveProjectId: (workspaceId: string) => Promise<string | null>;
  private readonly logger: pino.Logger;
  private readonly onChanged: (state: PaseoMemoryState) => void | Promise<void>;
  private readonly dailyConsolidator: MemoryDailyConsolidator;
  private readonly readAuditStore: MemoryReadAuditStore;
  private readonly queuedTurns = new Set<string>();
  private readonly pendingTurnsByAgent = new Map<string, PendingMemoryTurn[]>();
  private readonly sessionModes = new Map<string, AgentMemoryContext["mode"]>();
  private extractionQueue = Promise.resolve();
  private pendingExtractions = 0;
  private completedExtractionsSinceConsolidation = 0;
  private unsubscribe: (() => void) | null = null;
  private readonly eventTasks = new Set<Promise<void>>();

  constructor(options: PaseoMemoryServiceOptions) {
    this.store = options.store;
    this.agentIndex = new MemoryAgentIndex(options.paseoHome);
    this.readAuditStore = new MemoryReadAuditStore(options.paseoHome);
    this.agentManager = options.agentManager;
    this.providerSnapshotManager = options.providerSnapshotManager;
    this.readDaemonConfig = options.readDaemonConfig;
    this.resolveProjectId = options.resolveProjectId ?? (async () => null);
    this.logger = options.logger.child({ module: "memory-service" });
    this.onChanged = options.onChanged ?? (() => undefined);
    this.dailyConsolidator = new MemoryDailyConsolidator({
      paseoHome: options.paseoHome,
      store: this.store,
      logger: options.logger,
      onChanged: async () => await this.onChanged(await this.store.getState()),
    });
  }

  async start(): Promise<void> {
    if (this.unsubscribe) return;
    await this.store.getState();
    await this.dailyConsolidator.start();
    this.agentManager.setPromptContextComposer(this);
    this.agentManager.setAgentAppendSystemPromptComposer((agentId, config) =>
      config.internal ? undefined : this.agentIndex.systemPromptForAgent(agentId),
    );
    this.unsubscribe = this.agentManager.subscribe(
      (event) => {
        const task = this.handleAgentEvent(event).catch((error) => {
          this.logger.error({ err: error }, "Memory agent event handling failed");
        });
        this.eventTasks.add(task);
        void task.then(() => this.eventTasks.delete(task));
        return task;
      },
      {
        replayState: false,
      },
    );
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    const dailyStopped = this.dailyConsolidator.stop();
    this.agentManager.setPromptContextComposer(null);
    this.agentManager.setAgentAppendSystemPromptComposer(null);
    await drainTasks([...this.eventTasks, dailyStopped]);
    await this.extractionQueue;
    this.pendingTurnsByAgent.clear();
  }

  async getState(): Promise<PaseoMemoryState> {
    return await this.store.getState();
  }

  async getSyncSnapshot(selection?: PaseoMemorySyncSelection): Promise<PaseoMemorySyncSnapshot> {
    return await this.store.getSyncSnapshot(selection);
  }

  async mergeSyncSnapshot(snapshot: PaseoMemorySyncSnapshot): Promise<PaseoMemoryState> {
    const state = await this.store.mergeSyncSnapshot(snapshot);
    await this.onChanged(state);
    return state;
  }

  async update(input: PaseoMemoryUpdateInput): Promise<PaseoMemoryState> {
    const state = await this.store.update(input);
    for (const policy of input.policyUpdates ?? []) {
      if (policy.target.type === "conversation") {
        this.sessionModes.delete(policy.target.id);
      }
    }
    await this.onChanged(state);
    return state;
  }

  async clear(): Promise<PaseoMemoryState> {
    const state = await this.store.clear();
    await this.onChanged(state);
    return state;
  }

  async compose(
    agent: ManagedAgent,
    prompt: AgentPromptInput,
    run?: { runToken: string },
  ): Promise<AgentPromptInput> {
    if (agent.internal || (typeof prompt === "string" && isSystemInjectedEnvelope(prompt))) {
      return prompt;
    }
    const promptText = extractPromptText(prompt);
    const command = parseMemoryCommand(promptText);
    if (command?.type === "set-mode") {
      this.sessionModes.set(agent.id, command.mode);
      await this.refreshAgentIndex(agent);
      return `Paseo memory is now ${memoryModeDescription(command.mode)} for this Agent. Confirm this change briefly.`;
    }
    if (command?.type === "forget") {
      const context = await this.resolveAgentMemoryContext(agent, await this.store.getState());
      const state = await this.store.getState();
      const memoryIds = command.all
        ? state.details
            .filter((detail) => areMemoryScopesVisible(detail, context.scopes))
            .map((detail) => detail.id)
        : retrieveRelevantMemoryMatches(command.query, state.details, {
            limit: 12,
            maxCandidates: 50,
            scopes: context.scopes,
          }).map((match) => match.detail.id);
      if (memoryIds.length === 0) {
        return "No matching Paseo memory was found. Tell the user briefly.";
      }
      const nextState = await this.store.update({ deleteDetailIds: memoryIds });
      await this.onChanged(nextState);
      const nextContext = await this.resolveAgentMemoryContext(agent, nextState);
      await this.writeAgentIndex(agent.id, nextState, nextContext);
      return `Deleted ${memoryIds.length} matching Paseo ${
        memoryIds.length === 1 ? "memory" : "memories"
      }. Confirm this change briefly.`;
    }
    const state = await this.store.getState();
    const settings = normalizeMemorySettings(state.settings);
    const context = await this.resolveAgentMemoryContext(agent, state);
    await this.writeAgentIndex(agent.id, state, context);
    if (!run) return prompt;
    this.prunePendingTurns();
    const pendingTurns = this.pendingTurnsByAgent.get(agent.id) ?? [];
    pendingTurns.push({
      runToken: run.runToken,
      context,
      createdAt: Date.now(),
      audit: new MemoryReadAudit({
        agentId: agent.id,
        cwd: agent.cwd,
        enabled: settings.enabled && context.mode !== "off" && context.scopes.length > 0,
        state,
        scopes: context.scopes,
        totalDocumentPath: this.agentIndex.pathForAgent(agent.id),
      }),
    });
    if (pendingTurns.length > MAX_PENDING_MEMORY_TURNS_PER_AGENT) pendingTurns.shift();
    this.pendingTurnsByAgent.set(agent.id, pendingTurns);
    if (this.pendingTurnsByAgent.size > MAX_PENDING_MEMORY_AGENTS) {
      this.pendingTurnsByAgent.delete(this.pendingTurnsByAgent.keys().next().value!);
    }
    return prompt;
  }

  bindTurn(agentId: string, runToken: string, turnId: string): void {
    this.prunePendingTurns();
    const pending = this.pendingTurnsByAgent
      .get(agentId)
      ?.find((turn) => turn.runToken === runToken);
    if (pending && !pending.turnId && turnId) pending.turnId = turnId;
  }

  async discardTurn(
    agentId: string,
    runToken: string,
    outcome: "failed" | "canceled",
  ): Promise<void> {
    this.prunePendingTurns();
    const pending = this.removePendingTurn(agentId, (turn) => turn.runToken === runToken);
    if (!pending) return;
    try {
      await this.readAuditStore.append(
        pending.audit.finish({
          outcome,
          ...(pending.turnId ? { turnId: pending.turnId } : {}),
        }),
      );
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Failed to persist memory read audit");
    }
  }

  private async handleAgentEvent(event: AgentManagerEvent): Promise<void> {
    if (event.type !== "agent_stream") return;
    this.prunePendingTurns();
    const stream = event.event;
    if (stream.type === "timeline") {
      const pending = this.findPendingTurn(event.agentId, stream.turnId);
      pending?.audit.observe(stream.item);
      return;
    }
    if (
      stream.type !== "turn_completed" &&
      stream.type !== "turn_failed" &&
      stream.type !== "turn_canceled"
    )
      return;
    await this.finalizeMemoryTurn(event.agentId, stream, event.timestamp);
  }

  private async finalizeMemoryTurn(
    agentId: string,
    stream: Extract<AgentStreamEvent, { type: "turn_completed" | "turn_failed" | "turn_canceled" }>,
    timestamp?: string,
  ): Promise<void> {
    const pendingTurn = this.takePendingTurn(agentId, stream.turnId);
    // Ignore replayed or stale terminal events; they must not consume a newer turn.
    if (!pendingTurn) return;
    const agent = this.agentManager.getAgent(agentId);
    if (!agent || agent.internal) return;
    const turn =
      stream.type === "turn_completed"
        ? latestTurnContent(await this.agentManager.getTimeline(agentId))
        : null;
    const audit = pendingTurn.audit.finish({
      outcome: (
        { turn_completed: "completed", turn_failed: "failed", turn_canceled: "canceled" } as const
      )[stream.type],
      turnId: stream.turnId,
      ...(turn?.assistantMessageId ? { assistantMessageId: turn.assistantMessageId } : {}),
    });
    try {
      await this.readAuditStore.append(audit);
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Failed to persist memory read audit");
    }
    if (stream.type !== "turn_completed") return;
    if (audit.memoryIds.length > 0) {
      try {
        await this.store.recordUsage({
          agentId,
          turnId: stream.turnId,
          assistantMessageId: turn?.assistantMessageId,
          memoryIds: audit.memoryIds,
        });
        await this.onChanged(await this.store.getState());
      } catch (error) {
        this.logger.warn({ err: error, agentId }, "Failed to record memory reads");
      }
    }
    const state = await this.store.getState();
    if (!turn || !this.shouldExtractCompletedTurn(agent, state, turn, pendingTurn.context)) return;
    await this.enqueueExtraction(agent, turn, stream.turnId, timestamp, pendingTurn.context);
  }

  private shouldExtractCompletedTurn(
    agent: ManagedAgent,
    state: PaseoMemoryState,
    turn: TurnContent,
    capturedContext?: AgentMemoryContext,
  ): boolean {
    const settings = normalizeMemorySettings(state.settings);
    const mode =
      capturedContext?.mode ??
      resolveMemoryContextPolicy({
        // COMPAT(memoryPolicies): added in v0.3.2, remove fallback after 2027-02-18.
        policies: state.policies ?? [],
        agentId: agent.id,
        projectId: null,
        configuredMode: resolveMemoryMode(agent.labels),
        sessionMode: this.sessionModes.get(agent.id),
      }).mode;
    if (!settings.enabled || !settings.autoExtract || mode !== "on") return false;
    if (parseMemoryCommand(turn.prompt)) return false;
    if (this.pendingExtractions < MAX_PENDING_EXTRACTIONS) return true;
    this.logger.warn({ agentId: agent.id }, "Memory extraction queue is full");
    return false;
  }

  private async enqueueExtraction(
    agent: ManagedAgent,
    turn: TurnContent,
    turnId: string | undefined,
    eventTimestamp: string | undefined,
    capturedContext?: AgentMemoryContext,
  ): Promise<void> {
    const turnKey = `${agent.id}:${turnId ?? eventTimestamp ?? agent.updatedAt.toISOString()}`;
    if (this.queuedTurns.has(turnKey)) return;
    this.queuedTurns.add(turnKey);
    this.pendingExtractions += 1;
    this.store.setPendingExtractions(this.pendingExtractions);
    await this.onChanged(await this.store.getState());
    this.extractionQueue = this.extractionQueue
      .then(async () => this.extractTurn(agent, turn, turnId, eventTimestamp, capturedContext))
      .catch(async (error) => {
        const message = describeMemoryExtractionError(error);
        await this.store.recordExtractionError(message);
        this.logger.warn({ err: error, agentId: agent.id }, "Memory extraction failed");
      })
      .finally(async () => {
        this.queuedTurns.delete(turnKey);
        this.pendingExtractions -= 1;
        this.store.setPendingExtractions(this.pendingExtractions);
        await this.onChanged(await this.store.getState());
      });
  }

  private findPendingTurn(agentId: string, turnId?: string): PendingMemoryTurn | undefined {
    const turns = this.pendingTurnsByAgent.get(agentId);
    return turnId ? turns?.find((turn) => turn.turnId === turnId) : undefined;
  }

  private takePendingTurn(agentId: string, turnId?: string): PendingMemoryTurn | null {
    return turnId ? this.removePendingTurn(agentId, (turn) => turn.turnId === turnId) : null;
  }

  private removePendingTurn(
    agentId: string,
    matches: (turn: PendingMemoryTurn) => boolean,
  ): PendingMemoryTurn | null {
    const pendingTurns = this.pendingTurnsByAgent.get(agentId) ?? [];
    const index = pendingTurns.findIndex(matches);
    if (index < 0) return null;
    const pendingTurn = pendingTurns.splice(index, 1)[0] ?? null;
    if (pendingTurns.length === 0) {
      this.pendingTurnsByAgent.delete(agentId);
    } else {
      this.pendingTurnsByAgent.set(agentId, pendingTurns);
    }
    return pendingTurn;
  }

  private prunePendingTurns(): void {
    const cutoff = Date.now() - PENDING_MEMORY_TTL_MS;
    for (const [agentId, turns] of this.pendingTurnsByAgent) {
      const retained = turns.filter((turn) => turn.createdAt >= cutoff);
      if (retained.length === 0) this.pendingTurnsByAgent.delete(agentId);
      else if (retained.length !== turns.length) this.pendingTurnsByAgent.set(agentId, retained);
    }
  }

  private async extractTurn(
    agent: ManagedAgent,
    turn: TurnContent,
    turnId: string | undefined,
    timestamp: string | undefined,
    capturedContext?: AgentMemoryContext,
  ): Promise<void> {
    const state = await this.store.getState();
    const settings = normalizeMemorySettings(state.settings);
    if (!settings.enabled || !settings.autoExtract) return;
    const context = capturedContext ?? (await this.resolveAgentMemoryContext(agent, state));
    if (context.mode !== "on" || context.scopes.length === 0) return;
    const related = retrieveRelevantMemoryMatches(
      `${turn.prompt}\n${turn.answer}`,
      await this.store.getDetailsForScopes(context.scopes),
      {
        limit: 6,
        maxCandidates: settings.maxCandidates,
        scopes: context.scopes,
      },
    ).map((match) => match.detail);
    const providers = await resolveStructuredGenerationProviders({
      cwd: agent.cwd,
      providerSnapshotManager: this.providerSnapshotManager,
      daemonConfig: this.readDaemonConfig(),
      currentSelection: {
        provider: agent.provider,
        model: agent.config.model,
        thinkingOptionId: agent.config.thinkingOptionId,
      },
    });
    if (providers.length === 0) throw new Error("No available provider can extract memory");
    const result = await generateStructuredAgentResponseWithFallback({
      manager: this.agentManager,
      cwd: agent.cwd,
      prompt: buildExtractionPrompt(turn, related, context.scopes, context.extractionInstructions),
      schema: ExtractedMemorySchema,
      schemaName: "PaseoMemoryExtractionV2",
      maxRetries: 1,
      providers,
      persistSession: false,
      logger: this.logger,
      agentConfigOverrides: {
        title: "Paseo memory extractor",
        internal: true,
      },
    });
    const explicit = isExplicitMemoryRequest(turn.prompt);
    const sourceRef: PaseoMemorySourceRef = {
      agentId: agent.id,
      ...(turnId ? { turnId } : {}),
      ...(turn.userMessageId ? { messageId: turn.userMessageId } : {}),
      timestamp: timestamp ?? nowIso(),
    };
    let stored = 0;
    for (const memory of result.memories) {
      if (
        !canStoreExtractedMemory({
          category: memory.category,
          requestedScope: memory.scopeType,
          scopes: context.scopes,
        })
      ) {
        continue;
      }
      const decision = evaluateMemoryExtractionCandidate({
        candidate: memory,
        explicit,
        settings,
      });
      if (!decision.accepted) continue;
      await this.store.upsertExtractedMemory({
        ...memory,
        content: decision.content,
        scopes: projectMemoryScopes({
          requestedScopeType: memory.scopeType,
          availableScopes: context.scopes,
          category: memory.category,
          title: memory.title,
          content: decision.content,
          keywords: memory.keywords,
        }),
        origin: explicit ? "explicit" : "automatic",
        sensitive: decision.sensitive,
        sourceAgentId: agent.id,
        sourceRef,
      });
      stored += 1;
    }
    if (stored > 0) {
      this.completedExtractionsSinceConsolidation += 1;
      if (
        settings.autoConsolidate &&
        this.completedExtractionsSinceConsolidation >= CONSOLIDATE_EVERY_EXTRACTIONS
      ) {
        await this.store.consolidate();
        this.completedExtractionsSinceConsolidation = 0;
      }
      await this.onChanged(await this.store.getState());
    }
  }

  private async resolveAgentMemoryContext(
    agent: ManagedAgent,
    state: PaseoMemoryState,
  ): Promise<AgentMemoryContext> {
    const availableScopes: PaseoMemoryScope[] = [
      { type: "global", id: state.activeUserId ?? state.users?.[0]?.id ?? DEFAULT_MEMORY_USER_ID },
    ];
    let projectId: string | null = null;
    if (agent.workspaceId) {
      projectId = await this.resolveProjectId(agent.workspaceId);
    }
    const assistantId = agent.labels.assistantId?.trim();
    if (assistantId) availableScopes.push({ type: "assistant", id: assistantId });
    if (projectId) availableScopes.push({ type: "project", id: projectId });
    const conversationContext = resolveMemoryContextPolicy({
      // COMPAT(memoryPolicies): added in v0.3.2, remove fallback after 2027-02-18.
      policies: state.policies ?? [],
      agentId: agent.id,
      projectId: null,
      configuredMode: resolveMemoryMode(agent.labels),
      sessionMode: this.sessionModes.get(agent.id),
    });
    const scopeContext = resolveMemoryScopePolicies({
      availableScopes,
      // COMPAT(memoryScopePolicies): added in v0.3.2, remove fallback after 2027-02-18.
      policies: state.scopePolicies ?? [],
      // COMPAT(memoryScopePolicies): remove legacy project fallback after 2027-02-18.
      legacyPolicies: state.policies ?? [],
    });
    return {
      mode: conversationContext.mode,
      scopes: scopeContext.scopes,
      extractionInstructions: [
        ...scopeContext.extractionInstructions,
        ...conversationContext.extractionInstructions,
      ],
    };
  }

  private async refreshAgentIndex(agent: ManagedAgent): Promise<void> {
    const state = await this.store.getState();
    const context = await this.resolveAgentMemoryContext(agent, state);
    await this.writeAgentIndex(agent.id, state, context);
  }

  private async writeAgentIndex(
    agentId: string,
    state: PaseoMemoryState,
    context: AgentMemoryContext,
  ): Promise<void> {
    try {
      await this.agentIndex.write({
        agentId,
        state,
        enabled:
          normalizeMemorySettings(state.settings).enabled &&
          context.mode !== "off" &&
          context.scopes.length > 0,
        scopes: context.scopes,
      });
    } catch (error) {
      this.logger.warn({ err: error, agentId }, "Failed to refresh Agent memory index");
    }
  }
}

function extractPromptText(prompt: AgentPromptInput): string {
  return typeof prompt === "string"
    ? prompt
    : prompt
        .filter(
          (block): block is Extract<(typeof prompt)[number], { type: "text" }> =>
            block.type === "text",
        )
        .map((block) => block.text)
        .join("\n");
}

function latestTurnContent(timeline: readonly AgentTimelineItem[]): TurnContent | null {
  const answerChunks: string[] = [];
  let assistantMessageId: string | undefined;
  let prompt: string | null = null;
  let userMessageId: string | undefined;
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index];
    if (item.type === "assistant_message" && prompt === null) {
      answerChunks.unshift(item.text);
      assistantMessageId ??= item.messageId;
      continue;
    }
    if (item.type === "user_message") {
      if (isSystemInjectedEnvelope(item.text)) return null;
      prompt = stripMemoryFromPromptText(item.text).trim();
      userMessageId = item.messageId;
      break;
    }
  }
  const answer = answerChunks.join("").trim();
  if (!prompt || !answer) return null;
  return { prompt, answer, userMessageId, assistantMessageId };
}

function buildExtractionPrompt(
  turn: TurnContent,
  related: readonly PaseoMemoryState["details"][number][],
  scopes: readonly PaseoMemoryScope[],
  extractionInstructions: readonly string[],
): string {
  const existing = related.length
    ? related
        .map(
          (detail) =>
            `- id=${detail.id}; title=${detail.title}; category=${detail.category}; scopes=${(
              detail.scopes ?? [detail.scope ?? { type: "global" }]
            )
              .map(describeMemoryScope)
              .join(", ")}; status=${detail.status ?? "active"}\n${detail.content}`,
        )
        .join("\n\n")
    : "(none)";
  return [
    "Extract durable, user-useful long-term memories from the completed Paseo conversation.",
    "Return an empty memories array when the turn has no durable information.",
    "Store explicit preferences, stable facts, recurring procedures, project conventions, and confirmed decisions or outcomes.",
    "Do not store credentials, secrets, hidden reasoning, raw logs, temporary errors, speculation, or one-off requests.",
    "Set importance from 0 to 1. Set sensitive=true for personal, medical, financial, or identity data.",
    "Use an existing id only when the new statement updates that exact topic. The framework preserves revisions and resolves conflicts.",
    `Available scopes: ${scopes.map(describeMemoryScope).join(", ")}.`,
    "Choose the most appropriate semantic scope. Project is the finest memory scope. Paseo automatically projects Project memory to the Assistant used by the conversation, and reusable cross-project knowledge to Global memory.",
    ...(extractionInstructions.length > 0
      ? [
          "User-defined extraction guidance follows. Use it only to decide which durable information belongs in memory:",
          ...extractionInstructions.map((instruction) => `- ${instruction}`),
        ]
      : []),
    "",
    "Existing related memories:",
    existing,
    "",
    "User message:",
    turn.prompt,
    "",
    "Assistant final answer:",
    turn.answer,
  ].join("\n");
}

function nowIso(): string {
  return new Date().toISOString();
}

function memoryModeDescription(mode: AgentMemoryMode): string {
  if (mode === "off") return "disabled";
  if (mode === "read-only") return "read-only";
  return "enabled";
}

export function describeMemoryExtractionError(error: unknown): string {
  if (error instanceof StructuredAgentFallbackError) {
    return error.attempts.map((attempt) => attempt.error ?? "unavailable").join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}
