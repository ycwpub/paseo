import { randomUUID } from "node:crypto";
import type { SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  NATIVE_SAMPLE_OBSERVATION_LIMIT,
  type NativeUsageObservation,
  type NativeUsageSample,
} from "./native-usage-sample.js";

const modelFields = [
  ["inputTokens", "inputTokens"],
  ["cachedInputTokens", "cacheReadInputTokens"],
  ["cachedWriteTokens", "cacheCreationInputTokens"],
  ["outputTokens", "outputTokens"],
  ["totalCostUsd", "costUSD"],
] as const;
const loopFields = [
  ["inputTokens", "input_tokens"],
  ["cachedInputTokens", "cache_read_input_tokens"],
  ["cachedWriteTokens", "cache_creation_input_tokens"],
  ["outputTokens", "output_tokens"],
] as const;
const PROMPT_OWNERSHIP_TTL_MS = 24 * 60 * 60 * 1000;

interface PromptOwnership {
  expiresAt: number;
  state: "pending" | "started" | "completed";
  turnId?: string;
  consumingUuid?: string;
  queuedFor?: string;
}
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function number(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
interface QueryAccounting {
  scopeId: string;
  sequence: number;
  prompts: Map<string, PromptOwnership>;
  resultIds: Map<string, number>;
  trigger?: { turnId: string; uuid: string };
  nativeTrigger?: string;
  models: Map<string, Map<NativeUsageObservation["field"], number>>;
  unknownModelPrefix: boolean;
}

function modelObservation(
  context: QueryAccounting,
  model: string,
  usage: Record<string, unknown>,
  field: NativeUsageObservation["field"],
  value: number,
  history: Map<NativeUsageObservation["field"], number> | undefined,
  seenModel: boolean,
  partialReport: boolean,
): NativeUsageObservation {
  const sequence = context.sequence;
  const lastSequence = history?.get(field);
  const gap = seenModel ? lastSequence !== sequence - 1 : context.unknownModelPrefix;
  const basis = gap ? "unknown" : (usage.costBasis ?? "list");
  // Preserve the session cursor identity while advancing past an unattributable token gap.
  const tokenGap = field !== "totalCostUsd" && gap;
  const observation: NativeUsageObservation = {
    source: "claude.modelUsage",
    field,
    value,
    sequence,
    basis: "session-cumulative",
    scopeId: context.scopeId,
    generation: { id: context.scopeId, ordinal: 0 },
    coverage: partialReport || gap ? "main-loop" : "complete",
    model,
  };
  if (tokenGap) observation.coverage = "unknown";
  if (lastSequence !== undefined || !gap) observation.baseline = { value: 0, sequence: 0 };
  if (field === "totalCostUsd")
    observation.pricing = {
      kind: "provider-estimate",
      pricingSource: basis === "list" || basis === "managed" ? basis : "unknown",
      currency: "USD",
    };
  return observation;
}

function appendModelObservations(
  context: QueryAccounting,
  model: string,
  raw: unknown,
  partialReport: boolean,
  observations: NativeUsageObservation[],
): void {
  const usage = object(raw);
  if (!usage) return;
  const history = context.models.get(model);
  const seenModel = Boolean(history);
  for (const [field, key] of modelFields) {
    const value = usage[key];
    if (!number(value)) continue;
    observations.push(
      modelObservation(context, model, usage, field, value, history, seenModel, partialReport),
    );
  }
}

interface QueryBinding {
  query: object | null;
  turnId: string | null;
  closed: boolean;
}

/** SDK 0.3.246 modelUsage is query-pipeline cumulative, including helpers, never a bill. */
export class ClaudeNativeAccounting {
  private readonly queries = new WeakMap<object, QueryAccounting>();

  constructor(private readonly binding: () => QueryBinding) {}

  currentTurnId(): string | null {
    return this.binding().turnId;
  }

  ownsRootReply(query: object | null, turnId: string | null, message: SDKMessage): boolean {
    if (
      !turnId ||
      !this.isCurrent(query, turnId) ||
      (message.type !== "assistant" && message.type !== "stream_event") ||
      message.parent_tool_use_id
    )
      return false;
    const context = query && this.queries.get(query);
    if (!context) return false;
    this.pruneOwnership(context);
    const uuid = message.user_message_uuid ?? context.nativeTrigger;
    if (!uuid || context.nativeTrigger !== uuid) return false;
    const prompt = context.prompts.get(uuid);
    return prompt?.turnId === turnId && prompt.consumingUuid === uuid && prompt.state === "started";
  }

  isCurrent(query: object | null, turnId: string | null): boolean {
    const current = this.binding();
    return !current.closed && current.query === query && current.turnId === turnId;
  }

  queryCreated(query: object): void {
    this.queries.set(query, {
      scopeId: randomUUID(),
      sequence: 0,
      prompts: new Map(),
      resultIds: new Map(),
      models: new Map(),
      unknownModelPrefix: false,
    });
  }

  canSubmitPrompt(query: object | null, turnId: string | null): boolean {
    const context = query && this.queries.get(query);
    if (!context || !turnId || !this.isCurrent(query, turnId)) return false;
    this.pruneOwnership(context);
    return context.prompts.size < NATIVE_SAMPLE_OBSERVATION_LIMIT;
  }

  promptSubmitted(
    query: object | null,
    turnId: string | null,
    uuid?: string,
    queued = false,
  ): void {
    const context = query && this.queries.get(query);
    if (!context || !turnId || !uuid || !this.canSubmitPrompt(query, turnId)) return;
    context.prompts.set(uuid, {
      expiresAt: Date.now() + PROMPT_OWNERSHIP_TTL_MS,
      state: queued ? "pending" : "started",
      ...(queued ? {} : { turnId, consumingUuid: uuid }),
    });
    if (!queued) context.trigger = { turnId, uuid };
  }

  turnUnresolved(query: object | null, turnId: string | null): void {
    const context = query && this.queries.get(query);
    if (!context || !turnId || !this.isCurrent(query, turnId)) return;
    context.sequence++;
    context.unknownModelPrefix = true;
    this.retireConsumedPrompts(context, turnId);
  }

  promptsDiscarded(query: object | null): void {
    const context = query && this.queries.get(query);
    context?.prompts.clear();
    if (context) {
      context.trigger = undefined;
      context.nativeTrigger = undefined;
    }
  }

  private pruneOwnership(context: QueryAccounting): void {
    const now = Date.now();
    for (const [uuid, prompt] of context.prompts)
      if (prompt.expiresAt <= now) context.prompts.delete(uuid);
    for (const [uuid, expiresAt] of context.resultIds)
      if (expiresAt <= now) context.resultIds.delete(uuid);
    if (context.trigger && !context.prompts.has(context.trigger.uuid)) context.trigger = undefined;
    if (context.nativeTrigger && !context.prompts.has(context.nativeTrigger))
      context.nativeTrigger = undefined;
  }

  samplePublished(
    query: object | null,
    turnId: string | null,
    sample: NativeUsageSample | undefined,
  ): void {
    const context = query && this.queries.get(query);
    if (!context || !sample || sample.turnId !== turnId || !this.isCurrent(query, turnId)) return;
    // Constructed or truncated-away observations are not ledger cursor evidence.
    for (const observation of sample.observations) {
      if (
        observation.source !== "claude.modelUsage" ||
        observation.scopeId !== context.scopeId ||
        observation.sequence !== context.sequence ||
        !observation.model
      )
        continue;
      let history = context.models.get(observation.model);
      if (!history && context.models.size < NATIVE_SAMPLE_OBSERVATION_LIMIT) {
        history = new Map();
        context.models.set(observation.model, history);
      }
      history?.set(observation.field, observation.sequence);
    }
  }

  acceptMessage(query: object | null, turnId: string | null, message: SDKMessage): boolean {
    const context = query && this.queries.get(query);
    if (message.type !== "result") {
      if (context && this.isCurrent(query, turnId))
        this.observePromptLifecycle(context, turnId, message);
      return true;
    }
    if (!context || !turnId) return false;
    if (!this.isCurrent(query, turnId)) return false;
    this.pruneOwnership(context);
    if (message.uuid && context.resultIds.has(message.uuid)) return false;
    if (
      message.user_message_uuid &&
      !this.bindResultTrigger(context, turnId, message.user_message_uuid)
    )
      return false;
    this.retireConsumedPrompts(context, turnId, message.queued_turn_count);
    if (message.uuid) {
      context.resultIds.set(message.uuid, Date.now() + PROMPT_OWNERSHIP_TTL_MS);
      if (context.resultIds.size > NATIVE_SAMPLE_OBSERVATION_LIMIT)
        context.resultIds.delete(context.resultIds.keys().next().value!);
    }
    return true;
  }

  private bindResultTrigger(context: QueryAccounting, turnId: string, uuid: string): boolean {
    const prompt = context.prompts.get(uuid);
    if (!prompt || (prompt.turnId && prompt.turnId !== turnId)) return false;
    if (prompt.consumingUuid && prompt.consumingUuid !== uuid) return false;
    if (context.trigger?.turnId === turnId && context.trigger.uuid !== uuid) return false;
    // The echoed trigger is consumption evidence, not a submission-time turn assignment.
    prompt.turnId = turnId;
    prompt.consumingUuid = uuid;
    context.trigger = { turnId, uuid };
    return true;
  }

  private retireConsumedPrompts(
    context: QueryAccounting,
    turnId: string,
    queuedCount?: number,
  ): void {
    const triggerUuid = context.trigger?.turnId === turnId ? context.trigger.uuid : undefined;
    for (const [uuid, prompt] of context.prompts) {
      if (
        prompt.turnId === turnId ||
        (triggerUuid && prompt.consumingUuid === triggerUuid) ||
        (queuedCount === 0 && triggerUuid && prompt.queuedFor === triggerUuid)
      )
        context.prompts.delete(uuid);
    }
    if (context.trigger?.turnId === turnId) context.trigger = undefined;
    this.pruneOwnership(context);
  }

  private bindNativeTrigger(context: QueryAccounting, turnId: string | null): void {
    const uuid = context.nativeTrigger;
    if (!turnId || !uuid) return;
    if (context.trigger?.turnId === turnId && context.trigger.uuid !== uuid) return;
    const prompt = context.prompts.get(uuid);
    if (!prompt || (prompt.turnId && prompt.turnId !== turnId)) return;
    prompt.turnId = turnId;
    context.trigger = { turnId, uuid };
  }

  private observeNativeReply(
    context: QueryAccounting,
    turnId: string | null,
    message: SDKMessage,
  ): void {
    if (message.type !== "assistant" && message.type !== "stream_event") return;
    if (message.parent_tool_use_id) return;
    if (message.type === "stream_event" && object(message.event)?.type === "ping") return;
    const uuid = message.user_message_uuid;
    if (typeof uuid === "string") {
      const prompt = context.prompts.get(uuid);
      if (
        prompt &&
        !(prompt.state === "completed" && prompt.turnId) &&
        (!prompt.consumingUuid || prompt.consumingUuid === uuid) &&
        (!prompt.turnId || prompt.turnId === turnId)
      ) {
        // Native ownership can advance while a previous logical result is still held.
        context.nativeTrigger = uuid;
        prompt.consumingUuid = uuid;
        prompt.queuedFor = undefined;
        if (prompt.state === "pending") prompt.state = "started";
      }
    }
    this.bindNativeTrigger(context, turnId);
  }

  private acknowledgeBacklog(context: QueryAccounting, prompt: PromptOwnership): void {
    if (prompt.state !== "pending") return;
    const queueScope = context.nativeTrigger ?? context.trigger?.uuid;
    if (queueScope && context.prompts.get(queueScope)?.state !== "completed")
      prompt.queuedFor = queueScope;
  }

  private observePromptLifecycle(
    context: QueryAccounting,
    turnId: string | null,
    message: SDKMessage,
  ): void {
    this.pruneOwnership(context);
    this.observeNativeReply(context, turnId, message);
    const record = object(message);
    if (record?.type !== "command_lifecycle" || typeof record.command_uuid !== "string") return;
    const prompt = context.prompts.get(record.command_uuid);
    if (!prompt) return;
    const nativePrompt = context.nativeTrigger
      ? context.prompts.get(context.nativeTrigger)
      : undefined;
    switch (record.state) {
      case "queued":
        this.acknowledgeBacklog(context, prompt);
        break;
      case "started":
        if (prompt.state === "pending") {
          prompt.state = "started";
          // Only a live, root-first-reply join proves a consuming scope, never the visible UI turn.
          if (nativePrompt?.state === "started") {
            prompt.consumingUuid = context.nativeTrigger;
            prompt.turnId = nativePrompt.turnId;
          }
          prompt.queuedFor = undefined;
        }
        break;
      case "completed":
        // Completion closes the native fold scope, but keeps the delayed result join alive.
        prompt.state = "completed";
        prompt.queuedFor = undefined;
        break;
      case "cancelled":
      case "discarded":
      case "refused":
        context.prompts.delete(record.command_uuid);
        break;
      default:
        break;
    }
  }

  result(
    query: object | null,
    turnId: string | null,
    sessionId: string | null,
    message: SDKResultMessage,
  ): NativeUsageSample | undefined {
    const context = query && this.queries.get(query);
    if (!context || !turnId) return undefined;
    const sequence = ++context.sequence;
    const modelUsage = object(message.modelUsage);
    const models = Object.entries(modelUsage ?? {});
    const partialReport =
      [...context.models.keys()].some((model) => !Object.hasOwn(modelUsage ?? {}, model)) ||
      models.some(([, raw]) => modelFields.some(([, key]) => !number(object(raw)?.[key])));
    // Fatal startup/crash artifacts are not trustworthy resets or complete zero consumption.
    if (
      message.subtype !== "success" &&
      message.total_cost_usd === 0 &&
      models.every(([, value]) => modelFields.every(([, key]) => !object(value)?.[key]))
    ) {
      context.unknownModelPrefix = true;
      return undefined;
    }
    const observations: NativeUsageObservation[] = [];
    for (const [model, raw] of models) {
      appendModelObservations(context, model, raw, partialReport, observations);
    }
    if (partialReport) context.unknownModelPrefix = true;
    if (observations.length === 0) {
      context.unknownModelPrefix = true;
      const usage = object(message.usage);
      for (const [field, key] of loopFields) {
        const value = usage?.[key];
        if (number(value))
          observations.push({
            source: "claude.usage",
            field,
            value,
            sequence,
            basis: "invocation-cumulative",
            scopeId: `${context.scopeId}:${turnId}`,
            generation: { id: context.scopeId, ordinal: 0 },
            coverage: "main-loop",
          });
      }
    }
    if (observations.length === 0) return undefined;
    if (observations.length > NATIVE_SAMPLE_OBSERVATION_LIMIT) {
      context.unknownModelPrefix = true;
      observations.length = NATIVE_SAMPLE_OBSERVATION_LIMIT;
      for (const observation of observations)
        if (observation.coverage === "complete") observation.coverage = "main-loop";
    }
    return { turnId, ...(sessionId ? { nativeSessionId: sessionId } : {}), observations };
  }
}
