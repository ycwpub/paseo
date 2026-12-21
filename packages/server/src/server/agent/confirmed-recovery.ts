import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { NativeProviderWaitSchema } from "@getpaseo/protocol/agent-wait-state";
import type {
  RecoveryAction,
  RecoveryPolicy,
} from "@getpaseo/protocol/confirmed-recovery-messages";
export type {
  RecoveryAction,
  RecoveryPolicy,
} from "@getpaseo/protocol/confirmed-recovery-messages";
import type { ManagedAgent } from "./agent-manager.js";
import type {
  AgentModelDefinition,
  AgentStreamEvent,
  AgentPromptInput,
  AgentRunOptions,
} from "./agent-sdk-types.js";
import {
  ConfirmedRecoveryStore,
  RECOVERY_STORE_BYTES,
  type RecoveryFileIO,
} from "./confirmed-recovery-store.js";
import { captureRecoveryFeatures, restoreRecoveryFeatures } from "./confirmed-recovery-features.js";
import { RunProgress } from "./run-progress.js";
import { boundedRecoveryInput, recoveryError } from "./confirmed-recovery-bounds.js";
import { claudeProviderWait, codexProviderWait, openCodeProviderWait } from "./native-wait.js";
import type { ProviderOptionsPatch } from "./option-controls.js";

export interface ConfirmedRecoveryOptions {
  now?: () => number;
  /** Finite native-ack wait, independent of offer TTL; tests may inject a shorter deadline. */
  nativeAckTimeoutMs?: number;
  io?: RecoveryFileIO;
}
export interface RecoveryConfirmationContext {
  actor: { clientId: string; sessionId: string };
  assertAuthorized: () => void;
}
export interface RecoveryPolicySubject {
  id: string;
  config: { model?: string | null };
  labels?: Record<string, string>;
}
function assertConfirmationContext(context?: RecoveryConfirmationContext): void {
  context?.assertAuthorized();
}
export interface RecoveryNativeInput {
  prompt: AgentPromptInput;
  options?: AgentRunOptions;
}
export interface RecoveryDispatch {
  turnId: string;
  commitFixed?: () => void;
}
export type RecoveryCheckpoint = (() => Promise<void>) & {
  assertCurrent: () => void;
  signal: AbortSignal;
  accepted: (turnId: string) => void;
};
interface RecoveryRequest {
  agent: ManagedAgent;
  session: object;
  runtimeGeneration: string;
  turnId: string;
  requestVersion: string;
  policy: RecoveryPolicy;
  config: ManagedAgent["config"];
  pendingToken: string;
  expiresAt: number;
  actions?: RecoveryAction[];
  input: RecoveryNativeInput;
  features: { values: ReturnType<typeof captureRecoveryFeatures>; version: number };
  temporaryOptionKeys?: Set<string>;
  temporaryOptionPatch?: ProviderOptionsPatch;
  dispatched?: boolean;
  failed?: boolean;
  invalidated?: boolean;
  successorToken?: string;
  successorTurnId?: string;
  models?: AgentModelDefinition[];
  proofAbort?: AbortController;
  operationId?: string;
}
export const RECOVERY_TTL_MS = 10 * 60_000;
export const RECOVERY_LIMIT = 1024;

export class ConfirmedRecoveryController {
  private readonly requests = new Map<string, RecoveryRequest>();
  private readonly retiredActions = new Map<
    string,
    { action: RecoveryAction; expiresAt: number }
  >();
  private readonly generations = new WeakMap<object, string>();
  private readonly versions = new WeakMap<object, number>();
  private readonly featureVersions = new WeakMap<object, number>();
  private readonly now: () => number;
  private readonly inputs = new Map<
    string,
    {
      agent: ManagedAgent;
      token: string;
      turnId?: string;
      input: RecoveryNativeInput;
      features: RecoveryRequest["features"];
      progress: RunProgress;
      expiresAt: number;
    }
  >();
  private readonly inputErrors = new Map<
    string,
    { agent: ManagedAgent; error: string; expiresAt: number }
  >();
  private readonly store?: ConfirmedRecoveryStore;
  private readonly overrides = new Map<string, { request: RecoveryRequest; turnId: string }>();
  constructor(
    options: ConfirmedRecoveryOptions | undefined,
    private readonly current: (id: string) => ManagedAgent | undefined,
    private readonly models: (id: string, owns: () => boolean) => Promise<AgentModelDefinition[]>,
    home?: string,
    private readonly canRestore?: (
      id: string,
      modelId: string | null,
      owns: () => boolean,
    ) => Promise<boolean>,
    private readonly persist?: (agent: ManagedAgent) => Promise<void>,
  ) {
    this.now = options?.now ?? Date.now;
    if (home) this.store = new ConfirmedRecoveryStore(home, { now: this.now, io: options?.io });
  }
  capture(agent: ManagedAgent, token: string, input: RecoveryNativeInput): void {
    this.pruneStaleOwners();
    if (!this.inputs.has(agent.id) && this.inputs.size >= RECOVERY_LIMIT) {
      this.inputs.delete(this.inputs.keys().next().value!);
    }
    try {
      const captured = boundedRecoveryInput({
        prompt: input.prompt,
        ...(input.options === undefined ? {} : { options: input.options }),
      });
      const features = boundedRecoveryInput({
        values: agent.session ? captureRecoveryFeatures(agent.session) : [],
        version: this.featureVersion(agent),
      });
      if (
        this.capturedBytes(agent.id) + Buffer.byteLength(JSON.stringify({ captured, features })) >
        RECOVERY_STORE_BYTES
      )
        throw new Error("Recovery capture aggregate byte limit");
      this.inputErrors.delete(agent.id);
      this.inputs.set(agent.id, {
        agent,
        token,
        input: captured,
        features,
        progress: new RunProgress(),
        expiresAt: this.now() + RECOVERY_TTL_MS,
      });
      const request = this.requests.get(agent.id);
      if (request?.dispatched && !request.invalidated && request.agent === agent)
        request.successorToken = token;
    } catch (error) {
      this.inputs.delete(agent.id);
      this.captureFailure(agent, error);
    }
  }
  private captureFailure(agent: ManagedAgent, error: unknown): void {
    if (!this.inputErrors.has(agent.id) && this.inputErrors.size >= RECOVERY_LIMIT)
      this.inputErrors.delete(this.inputErrors.keys().next().value!);
    this.inputErrors.set(agent.id, {
      agent,
      error: recoveryError(error),
      expiresAt: this.now() + RECOVERY_TTL_MS,
    });
  }
  private pruneStaleOwners(): void {
    const now = this.now();
    // Store failures make recovery unavailable, not ordinary Provider admission.
    try {
      this.store?.prune();
    } catch {
      /* Recovery list/claim report the actual failure. */
    }
    for (const [id, request] of this.requests) {
      if (
        this.current(id) !== request.agent ||
        request.agent.session !== request.session ||
        (request.expiresAt <= now && !request.proofAbort && !this.overrides.has(id))
      ) {
        this.retireRequest(request, now);
        this.requests.delete(id);
      }
    }
    for (const [id, receipt] of this.retiredActions) {
      if (receipt.expiresAt <= now) this.retiredActions.delete(id);
    }
    for (const [id, input] of this.inputs) {
      if (this.current(id) !== input.agent || input.expiresAt <= now) this.inputs.delete(id);
    }
    for (const [id, rejection] of this.inputErrors) {
      if (this.current(id) !== rejection.agent || rejection.expiresAt <= now)
        this.inputErrors.delete(id);
    }
    for (const [id, override] of this.overrides) {
      if (
        this.current(id) !== override.request.agent ||
        override.request.agent.session !== override.request.session
      )
        this.overrides.delete(id);
    }
  }
  private retireRequest(request: RecoveryRequest, now: number): void {
    const expiresAt = request.expiresAt + RECOVERY_TTL_MS;
    if (request.expiresAt > now || expiresAt <= now) return;
    for (const action of request.actions ?? []) {
      if (this.retiredActions.size >= RECOVERY_LIMIT)
        this.retiredActions.delete(this.retiredActions.keys().next().value!);
      this.retiredActions.set(action.actionId, {
        action: { ...action, status: "expired" },
        expiresAt,
      });
    }
  }
  private capturedBytes(excluding?: string): number {
    let bytes = 0;
    for (const [id, input] of this.inputs) {
      if (id !== excluding)
        bytes += Buffer.byteLength(
          JSON.stringify({ input: input.input, features: input.features }),
        );
    }
    for (const request of this.requests.values()) {
      bytes += Buffer.byteLength(
        JSON.stringify({
          input: request.input,
          features: request.features,
          config: request.config,
          models: request.models,
          actions: request.actions,
        }),
      );
    }
    for (const rejection of this.inputErrors.values()) bytes += Buffer.byteLength(rejection.error);
    return bytes;
  }
  bind(agent: ManagedAgent, turnId: string): void {
    const input = this.inputs.get(agent.id);
    if (input?.agent === agent) input.turnId = turnId;
    const request = this.requests.get(agent.id);
    if (request && input && request.successorToken === input.token)
      request.successorTurnId = turnId;
  }
  version(agent: ManagedAgent): number {
    return this.versions.get(agent) ?? 0;
  }
  fence(agent: ManagedAgent): () => boolean {
    const session = agent.session;
    const version = this.version(agent);
    const config = structuredClone(agent.config);
    return () =>
      this.current(agent.id) === agent &&
      agent.session === session &&
      this.version(agent) === version &&
      isDeepStrictEqual(agent.config, config);
  }
  bindPending(agent: ManagedAgent, token: string): void {
    const request = this.requests.get(agent.id);
    if (request?.dispatched && !request.invalidated && request.agent === agent)
      request.successorToken = token;
  }
  assertNativeStart(agent: ManagedAgent, token: string, turnId: string): void {
    const request = this.requests.get(agent.id);
    if (
      !request ||
      request.invalidated ||
      !request.dispatched ||
      request.agent !== agent ||
      request.session !== agent.session ||
      request.successorToken !== token ||
      !turnId ||
      turnId.trim() !== turnId ||
      turnId === request.turnId
    )
      throw new Error("Provider returned an invalid recovery turn ID");
  }
  temporaryOptionPatch(agentId: string): ProviderOptionsPatch | undefined {
    const patch = this.overrides.get(agentId)?.request.temporaryOptionPatch;
    return patch ? { ...patch } : undefined;
  }
  recordTemporaryOptionChange(agentId: string, patch: ProviderOptionsPatch): boolean {
    const override = this.overrides.get(agentId);
    if (!override) return false;
    override.request.temporaryOptionKeys ??= new Set();
    for (const key of Object.keys(patch)) override.request.temporaryOptionKeys.add(key);
    override.request.temporaryOptionPatch = {
      ...override.request.temporaryOptionPatch,
      ...patch,
    };
    return true;
  }
  invalidate(agentId: string, explicitModel = false): (() => void) | undefined {
    const agent = this.current(agentId);
    if (agent) this.versions.set(agent, this.version(agent) + 1);
    const request = this.requests.get(agentId);
    if (request) {
      request.invalidated = true;
      request.proofAbort?.abort(new Error("Recovery ownership expired"));
    }
    if (explicitModel) this.overrides.delete(agentId);
    if (explicitModel && this.store) {
      try {
        const store = this.store;
        const actions = store.pendingRestorations(agentId);
        // Keep original identities for completion in the foreground lane after a result lock.
        const settleLost = () => {
          try {
            for (const action of actions)
              store.restoration(
                agentId,
                action.actionId,
                "lost",
                new Error("Later explicit model intent"),
              );
          } catch {
            // Actual IO ambiguity remains pending and must not veto the later choice.
          }
        };
        settleLost();
        return settleLost;
      } catch {
        // Retain the durable ambiguity marker; it must not veto a later explicit choice.
      }
    }
  }
  invalidatePolicy(agentId: string, explicitModel = false): (() => void) | undefined {
    const agent = this.current(agentId);
    if (agent) this.featureVersions.set(agent, this.featureVersion(agent) + 1);
    return this.invalidate(agentId, explicitModel);
  }
  private featureVersion(agent: ManagedAgent): number {
    return this.featureVersions.get(agent) ?? 0;
  }
  policy(agent: RecoveryPolicySubject): RecoveryPolicy {
    const override = this.overrides.get(agent.id);
    if (
      override?.request.agent === agent &&
      isDeepStrictEqual(agent.config, override.request.config)
    )
      return { ...override.request.policy };
    const provenance = agent.labels?.["paseo.recovery.model.source"];
    let source: RecoveryPolicy["source"] = "provider";
    if (agent.config.model) source = "config";
    if (provenance === "recovery-fixed") source = "recovery-fixed";
    return {
      modelId: agent.config.model ?? null,
      source,
      revision: Number(agent.labels?.["paseo.recovery.model.revision"] ?? 0),
    };
  }
  observe(agent: ManagedAgent, event: AgentStreamEvent, fromHistory: boolean): void {
    this.pruneStaleOwners();
    if (
      fromHistory ||
      this.current(agent.id) !== agent ||
      !agent.session ||
      event.provider !== agent.provider
    )
      return;
    if (event.type === "turn_failed" && agent.provider === "codex") this.observeWait(agent, event);
    if (this.observeTerminal(agent, event)) return;
    this.observeProgress(agent, event);
    this.observeWait(agent, event);
  }
  private observeTerminal(agent: ManagedAgent, event: AgentStreamEvent): boolean {
    if (
      !("turnId" in event) ||
      !event.turnId ||
      !["turn_completed", "turn_canceled", "turn_failed"].includes(event.type)
    )
      return false;
    const request = this.requests.get(agent.id);
    const currentInput = this.inputs.get(agent.id);
    if (currentInput?.agent === agent && currentInput.turnId === event.turnId) {
      this.inputs.delete(agent.id);
    }
    if (request?.turnId === event.turnId) {
      if (!request.dispatched) {
        if (event.type === "turn_failed") request.failed = true;
        else request.invalidated = true;
      } else if (
        request.actions?.some(
          (action) =>
            action.kind === "wait" &&
            this.store?.get(agent.id, action.actionId)?.status === "waiting",
        )
      ) {
        request.invalidated = true;
      }
    }
    if (request?.successorTurnId === event.turnId) {
      request.invalidated = true;
      request.proofAbort?.abort(new Error("Recovery successor terminated"));
    }
    return true;
  }
  private observeProgress(agent: ManagedAgent, event: AgentStreamEvent): void {
    const request = this.requests.get(agent.id);
    const currentInput = this.inputs.get(agent.id);
    if (
      event.type === "timeline" &&
      event.livenessEligible !== false &&
      !event.providerWait &&
      event.turnId &&
      event.turnId === agent.activeForegroundTurnId &&
      currentInput?.agent === agent &&
      currentInput.turnId === event.turnId &&
      currentInput.progress.observe(event) &&
      request &&
      request.turnId === event.turnId
    ) {
      request.invalidated = true;
    }
  }
  private observeWait(agent: ManagedAgent, event: AgentStreamEvent): void {
    if (
      (event.type !== "timeline" && event.type !== "turn_failed") ||
      !event.turnId ||
      event.turnId !== agent.activeForegroundTurnId
    )
      return;
    if (event.type === "timeline" && event.livenessEligible === false) return;
    const fact = NativeProviderWaitSchema.safeParse(
      event.type === "turn_failed" ? this.nativeWait(agent, event.code) : event.providerWait,
    );
    if (!fact.success || !["capacity", "limit"].includes(fact.data.subtype)) return;
    const known = this.nativeWait(agent, fact.data.code);
    if (!known || known.subtype !== fact.data.subtype) return;
    const previous = this.requests.get(agent.id);
    if (previous?.session === agent.session && previous.turnId === event.turnId) return;
    if (this.requests.size >= RECOVERY_LIMIT) return;
    const input = this.inputs.get(agent.id);
    if (!input || input.agent !== agent || input.turnId !== event.turnId) return;
    if (!this.validateRequestInput(agent, input.input, input.features, event.turnId)) return;
    this.requests.set(agent.id, {
      agent,
      session: agent.session,
      runtimeGeneration: this.generation(agent.session),
      turnId: event.turnId,
      requestVersion: randomUUID(),
      policy: this.policy(agent),
      config: structuredClone(agent.config),
      pendingToken: input.token,
      expiresAt: this.now() + RECOVERY_TTL_MS,
      input: structuredClone(input.input),
      features: input.features,
    });
  }
  private generation(session: object): string {
    let generation = this.generations.get(session);
    if (!generation) {
      generation = randomUUID();
      this.generations.set(session, generation);
    }
    return generation;
  }
  private validateRequestInput(
    agent: ManagedAgent,
    input: RecoveryNativeInput,
    features: RecoveryRequest["features"],
    turnId: string,
  ): boolean {
    try {
      if (this.store?.hasUnresolved(agent.id, turnId)) return false;
      boundedRecoveryInput({
        config: Object.fromEntries(
          Object.entries(agent.config).filter(([, value]) => value !== undefined),
        ),
        features,
      });
      if (
        this.capturedBytes() +
          Buffer.byteLength(
            JSON.stringify({
              input,
              features,
              config: agent.config,
            }),
          ) >
        RECOVERY_STORE_BYTES
      )
        throw new Error("Recovery capture aggregate byte limit");
      return true;
    } catch (error) {
      this.captureFailure(agent, error);
      return false;
    }
  }
  private nativeWait(agent: ManagedAgent, code: string | undefined) {
    if (agent.provider === "codex") return codexProviderWait(code);
    if (agent.provider === "claude") return claudeProviderWait(code);
    if (agent.provider === "opencode" && code === "http-429")
      return openCodeProviderWait({ name: "APIError", data: { statusCode: 429 } });
    return undefined;
  }
  private owns(request: RecoveryRequest): boolean {
    const agent = this.current(request.agent.id);
    return (
      !request.invalidated &&
      this.requests.get(request.agent.id) === request &&
      agent === request.agent &&
      agent.session === request.session &&
      (agent.activeForegroundTurnId === request.turnId ||
        (request.failed === true && !agent.activeTurnId)) &&
      this.now() < request.expiresAt &&
      this.policyMatches(request)
    );
  }
  private policyMatches(request: RecoveryRequest): boolean {
    return (
      isDeepStrictEqual(request.agent.config, request.config) &&
      isDeepStrictEqual(this.policy(request.agent), request.policy)
    );
  }
  async list(agentId: string): Promise<RecoveryAction[]> {
    this.pruneStaleOwners();
    const rejection = this.inputErrors.get(agentId);
    if (rejection && rejection.agent === this.current(agentId)) throw new Error(rejection.error);
    const request = this.requests.get(agentId);
    if (!this.store || !request || request.dispatched || !this.owns(request)) return [];
    if (!request.actions) {
      const models = await this.models(agentId, () => this.owns(request));
      if (request.dispatched || !this.owns(request)) return [];
      if (!request.actions) {
        const catalog = structuredClone(models.slice(0, 16));
        boundedRecoveryInput(JSON.parse(JSON.stringify(catalog)));
        const choices: Pick<RecoveryAction, "kind" | "modelId">[] = [];
        if (!request.failed) choices.push({ kind: "wait", modelId: null });
        for (const model of catalog.slice(0, 16)) {
          if (model.id === request.policy.modelId) continue;
          choices.push({ kind: "once", modelId: model.id }, { kind: "fixed", modelId: model.id });
        }
        const actions: RecoveryAction[] = choices.map((choice) => ({
          kind: choice.kind,
          modelId: choice.modelId,
          actionId: randomUUID(),
          agentId,
          runtimeGeneration: request.runtimeGeneration,
          turnId: request.turnId,
          requestVersion: request.requestVersion,
          pendingToken: request.pendingToken,
          policy: { ...request.policy },
          expiresAt: request.expiresAt,
          status: "offered",
        }));
        if (
          this.capturedBytes() +
            Buffer.byteLength(
              JSON.stringify({
                actions,
                models: catalog.slice(0, 16),
              }),
            ) >
          RECOVERY_STORE_BYTES
        )
          throw new Error("Recovery capture aggregate byte limit");
        this.store.offer(actions, this.now());
        // Publish the paired snapshot only after the synchronous durable offer succeeds.
        request.models = catalog.slice(0, 16);
        request.actions = actions;
      }
    }
    return structuredClone(
      request.actions.filter((action) => action.kind !== "wait" || this.canWait(request)),
    );
  }
  private canWait(request: RecoveryRequest): boolean {
    return (
      !request.failed &&
      this.owns(request) &&
      request.agent.activeForegroundTurnId === request.turnId
    );
  }
  get(agentId: string, actionId: string): RecoveryAction | null {
    this.pruneStaleOwners();
    const retired = this.retiredActions.get(actionId)?.action;
    const action =
      this.store?.get(agentId, actionId) ??
      (retired?.agentId === agentId ? structuredClone(retired) : null);
    if (!action || !["offered", "waiting"].includes(action.status)) return action;
    const request = this.requests.get(agentId);
    return {
      ...action,
      status:
        request &&
        this.owns(request) &&
        (!request.dispatched || action.status === "waiting") &&
        (action.kind !== "wait" || this.canWait(request)) &&
        action.requestVersion === request.requestVersion &&
        action.runtimeGeneration === request.runtimeGeneration &&
        action.pendingToken === request.pendingToken
          ? action.status
          : "expired",
    };
  }
  getRestoration(agentId: string, actionId: string) {
    return this.store?.getRestoration(agentId, actionId) ?? null;
  }
  private confirmationBinding(request: RecoveryRequest, context?: RecoveryConfirmationContext) {
    return {
      config: Object.fromEntries(
        Object.entries(request.config).filter(([, value]) => value !== undefined),
      ),
      features: request.features,
      ...(context ? { confirmedBy: context.actor, resource: { agentId: request.agent.id } } : {}),
    };
  }
  async confirm(
    agentId: string,
    actionId: string,
    dispatch: (
      action: RecoveryAction,
      input: RecoveryNativeInput,
      check: RecoveryCheckpoint,
    ) => Promise<RecoveryDispatch>,
    context?: RecoveryConfirmationContext,
  ): Promise<RecoveryAction | null> {
    assertConfirmationContext(context);
    const action = this.get(agentId, actionId);
    if (!action || action.status !== "offered" || !this.store) return action;
    const request = this.requests.get(agentId)!;
    if (request.dispatched || !this.owns(request)) return { ...action, status: "expired" };
    if (action.kind !== "wait") {
      const models = await this.models(agentId, () => this.owns(request));
      assertConfirmationContext(context);
      if (!this.owns(request) || !this.modelMatches(request, action, models))
        return { ...action, status: "expired" };
    }
    if (
      !this.store.claim(
        actionId,
        {
          prompt: request.input.prompt,
          ...(request.input.options ? { options: request.input.options } : {}),
        },
        this.confirmationBinding(request, context),
      )
    )
      return this.get(agentId, actionId);
    request.dispatched = true;
    request.operationId = actionId;
    if (action.kind === "wait") return this.store.result({ ...action, status: "waiting" });
    this.overrides.set(agentId, { request, turnId: request.turnId });
    return this.dispatchConfirmation(action, request, dispatch, context);
  }
  private async dispatchConfirmation(
    action: RecoveryAction,
    request: RecoveryRequest,
    dispatch: (
      action: RecoveryAction,
      input: RecoveryNativeInput,
      check: RecoveryCheckpoint,
    ) => Promise<RecoveryDispatch>,
    context?: RecoveryConfirmationContext,
  ): Promise<RecoveryAction> {
    const agentId = action.agentId;
    const valid = () =>
      !request.invalidated &&
      this.requests.get(agentId) === request &&
      this.current(agentId) === request.agent &&
      request.agent.session === request.session &&
      this.now() < request.expiresAt &&
      this.policyMatches(request) &&
      this.dispatchOwnsTurn(request);
    const assertCurrent = () => {
      assertConfirmationContext(context);
      if (!valid()) throw new Error("Recovery ownership expired");
    };
    const proofAbort = new AbortController();
    request.proofAbort = proofAbort;
    const dispatchVersion = this.version(request.agent);
    let accepted: RecoveryDispatch | undefined;
    let fixedCommitted = false;
    let successorOverride: { request: RecoveryRequest; turnId: string } | undefined;
    const ownsCleanup = () =>
      !!successorOverride &&
      this.overrides.get(agentId) === successorOverride &&
      this.requests.get(agentId) === request &&
      this.current(agentId) === request.agent &&
      request.agent.session === request.session &&
      this.version(request.agent) === dispatchVersion &&
      this.policyMatches(request) &&
      this.dispatchOwnsTurn(request);
    const handoff = (turnId: string) => {
      if (request.successorTurnId !== turnId || (accepted && accepted.turnId !== turnId))
        throw new Error("Recovery acceptance ownership expired");
      if (accepted) return;
      accepted = { turnId };
      // Canonical native truth precedes fallible dispatch work. Cleanup is owner-bound,
      // not authorized by a later checkpoint; explicit policy intent still retires it.
      if (
        this.requests.get(agentId) === request &&
        this.current(agentId) === request.agent &&
        request.agent.session === request.session &&
        this.version(request.agent) === dispatchVersion &&
        this.policyMatches(request) &&
        this.dispatchOwnsTurn(request)
      ) {
        successorOverride = { request, turnId };
        this.overrides.set(agentId, successorOverride);
      }
    };
    const check: RecoveryCheckpoint = Object.assign(
      async () => {
        assertCurrent();
        const models = await this.models(agentId, valid);
        assertCurrent();
        if (!this.modelMatches(request, action, models))
          throw new Error("Recovery model catalog expired");
      },
      { assertCurrent, signal: proofAbort.signal, accepted: handoff },
    );
    try {
      const result = await dispatch(action, structuredClone(request.input), check);
      if (request.successorTurnId !== result.turnId)
        throw new Error("Recovery acceptance ownership expired");
      handoff(result.turnId);
      accepted = result;
      assertCurrent();
      result.commitFixed?.();
      fixedCommitted = action.kind === "fixed";
      if (action.kind === "fixed") this.overrides.delete(agentId);
      const ownsFinal = this.fence(request.agent);
      assertConfirmationContext(context);
      if (
        !ownsFinal() ||
        this.requests.get(agentId) !== request ||
        request.agent.session !== request.session ||
        this.version(request.agent) !== dispatchVersion ||
        !this.dispatchOwnsTurn(request)
      )
        throw new Error("Recovery finalization ownership expired");
      return this.store!.result({ ...action, status: "accepted", nativeTurnId: result.turnId });
    } catch (error) {
      const uncommittedFixed = !!accepted && action.kind === "fixed" && !fixedCommitted;
      const failure = uncommittedFixed
        ? await this.discardFixedProjection(request, ownsCleanup, error)
        : error;
      const receipt: RecoveryAction = {
        ...action,
        status: accepted ? "accepted" : "unknown",
        ...(accepted ? { nativeTurnId: accepted.turnId } : {}),
        error: recoveryError(failure),
      };
      try {
        return this.store!.result(
          receipt,
          uncommittedFixed &&
            !!successorOverride &&
            this.overrides.get(agentId) === successorOverride,
        );
      } catch (persistenceError) {
        return { ...receipt, status: "unknown", error: recoveryError(persistenceError) };
      }
    } finally {
      proofAbort.abort(new Error("Recovery dispatch finished"));
      if (request.proofAbort === proofAbort) request.proofAbort = undefined;
    }
  }
  private async discardFixedProjection(
    request: RecoveryRequest,
    owns: () => boolean,
    error: unknown,
  ): Promise<unknown> {
    if (!owns() || !this.persist) return error;
    try {
      // Discard only this uncommitted disk projection. Native restoration stays successor-owned.
      await this.persist(request.agent);
      if (!owns())
        throw new Error("Recovery projection cleanup ownership expired", { cause: error });
      return error;
    } catch (cleanupError) {
      return new Error(
        `${recoveryError(error)}; fixed projection cleanup failed: ${recoveryError(cleanupError)}`,
        { cause: cleanupError },
      );
    }
  }
  private modelMatches(
    request: RecoveryRequest,
    action: RecoveryAction,
    models: AgentModelDefinition[],
  ): boolean {
    const offered = request.models?.find((model) => model.id === action.modelId);
    const current = models.find((model) => model.id === action.modelId);
    return !!offered && !!current && isDeepStrictEqual(offered, current);
  }
  private dispatchOwnsTurn(request: RecoveryRequest): boolean {
    const agent = request.agent;
    const active = agent.activeForegroundTurnId ?? agent.activeTurnId;
    if (active && active !== request.turnId && active !== request.successorTurnId) return false;
    const pending = agent.pendingForegroundTurn;
    if (
      pending &&
      !pending.settled &&
      pending.token !== request.successorToken &&
      pending.token !== request.pendingToken
    )
      return false;
    return true;
  }
  async restore(agent: ManagedAgent, event: AgentStreamEvent): Promise<void> {
    const override = this.overrides.get(agent.id);
    if (
      !override ||
      event.provider !== agent.provider ||
      !("turnId" in event) ||
      event.turnId !== override.turnId ||
      !["turn_completed", "turn_failed", "turn_canceled"].includes(event.type)
    )
      return;
    const version = this.version(agent);
    const ownsOverride = () =>
      this.overrides.get(agent.id) === override &&
      this.current(agent.id) === agent &&
      agent.session === override.request.session &&
      (!agent.activeForegroundTurnId || agent.activeForegroundTurnId === override.turnId) &&
      this.policyMatches(override.request);
    const valid = () => ownsOverride() && this.version(agent) === version;
    let restored = false;
    let failure: unknown;
    try {
      restored = await this.restorePolicy(agent, override.request, valid);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      let status: "restored" | "failed" | "lost" = "lost";
      if (restored) status = "restored";
      else if (ownsOverride()) status = "failed";
      this.recordRestoration(
        agent.id,
        override.request,
        status,
        restored
          ? undefined
          : (failure ?? new Error("Original recovery policy restoration incomplete")),
      );
      if ((restored || !ownsOverride()) && this.overrides.get(agent.id) === override)
        this.overrides.delete(agent.id);
    }
  }
  private recordRestoration(
    agentId: string,
    request: RecoveryRequest,
    status: "restored" | "failed" | "lost",
    error?: unknown,
  ): void {
    const actionId = request.operationId;
    const action = request.actions?.find((candidate) => candidate.actionId === actionId);
    if (actionId && (action?.kind === "once" || this.store?.getRestoration(agentId, actionId)))
      this.store?.restoration(agentId, actionId, status, error);
  }
  private async restorePolicy(
    agent: ManagedAgent,
    request: RecoveryRequest,
    valid: () => boolean,
  ): Promise<boolean> {
    if (!valid() || !agent.session?.setModel) return false;
    if (!(await this.restorationAllowed(agent.id, request.policy.modelId, valid)) || !valid())
      return false;
    await agent.session.setModel(request.policy.modelId);
    if (!valid()) return false;
    if (!(await this.restorationAllowed(agent.id, request.policy.modelId, valid)) || !valid())
      return false;
    if (!(await this.restoreFeatures(agent, request, valid))) return false;
    if (!valid()) return false;
    if (!(await this.restoreTemporaryOptions(agent, request, valid))) return false;
    if (!valid()) return false;
    if (agent.runtimeInfo)
      agent.runtimeInfo = { ...agent.runtimeInfo, model: request.policy.modelId };
    if (this.persist) {
      await this.persist(agent);
      if (!valid()) return false;
    }
    return true;
  }
  private async restoreTemporaryOptions(
    agent: ManagedAgent,
    request: RecoveryRequest,
    valid: () => boolean,
  ): Promise<boolean> {
    const keys = [...(request.temporaryOptionKeys ?? [])];
    request.temporaryOptionKeys?.clear();
    request.temporaryOptionPatch = undefined;
    if (keys.length === 0) return true;
    if (this.featureVersion(agent) !== request.features.version) return true;
    const applyOptions = agent.session?.applyOptions?.bind(agent.session);
    if (!applyOptions) return true;
    const original = request.config.providerOptions ?? {};
    const patch = Object.fromEntries(keys.map((key) => [key, original[key] ?? null]));
    await applyOptions(patch);
    return valid();
  }
  private async restoreFeatures(
    agent: ManagedAgent,
    request: RecoveryRequest,
    valid: () => boolean,
  ): Promise<boolean> {
    // Run invalidation permits matching cleanup; explicit policy choices retire old features.
    if (this.featureVersion(agent) !== request.features.version) return true;
    if (!agent.session) return false;
    const owns = () => valid() && this.featureVersion(agent) === request.features.version;
    return restoreRecoveryFeatures(
      agent.session,
      request.features.values,
      async () =>
        owns() && (await this.restorationAllowed(agent.id, request.policy.modelId, owns)) && owns(),
    );
  }
  private async restorationAllowed(id: string, modelId: string | null, owns: () => boolean) {
    if (this.canRestore) return this.canRestore(id, modelId, owns);
    return owns();
  }
  async beforeInput(agent: ManagedAgent): Promise<void> {
    const override = this.overrides.get(agent.id);
    if (override) {
      await this.restore(agent, {
        type: "turn_completed",
        provider: agent.provider,
        turnId: override.turnId,
      });
      if (this.overrides.get(agent.id) === override)
        throw new Error("Original recovery model policy could not be restored");
    } else if (
      this.store
        ?.pendingRestorations(agent.id)
        .some((action) => isDeepStrictEqual(action.policy, this.policy(agent)))
    ) {
      throw new Error("Persisted recovery restoration requires an explicit model choice");
    }
  }
}
