import { randomUUID } from "node:crypto";
import type {
  AgentRunLiveness,
  NativeProviderWait,
  ProviderWaitSubtype,
} from "@getpaseo/protocol/agent-wait-state";
import { NativeProviderWaitSchema } from "@getpaseo/protocol/agent-wait-state";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import type { PendingForegroundRun } from "./agent-run-state.js";
import { RunProgress } from "./run-progress.js";

export interface RunLivenessConfig {
  enabled: boolean;
  inactivityMs: number;
  checkIntervalMs: number;
}
export const DEFAULT_RUN_LIVENESS_CONFIG: RunLivenessConfig = {
  enabled: false,
  inactivityMs: 120_000,
  checkIntervalMs: 1000,
};
export interface RunLivenessOptions extends Partial<RunLivenessConfig> {
  now?: () => number;
  timers?: {
    setInterval(callback: () => void, milliseconds: number): unknown;
    clearInterval(handle: unknown): void;
  };
}
export interface LivenessAgent {
  id: string;
  session?: object | null;
  activeTurnId: string | null;
  pendingForegroundTurn?: PendingForegroundRun;
  pendingPermissions: ReadonlyMap<string, unknown>;
  providerWait?: { subtype: ProviderWaitSubtype; code?: string };
  runLiveness?: AgentRunLiveness | null;
}
interface Run {
  agent: LivenessAgent;
  session: object;
  pending?: PendingForegroundRun;
  runId: string;
  generation: number;
  turnId?: string;
  lastProgress: number;
  expiresAt: number;
  stalled: boolean;
  notified: boolean;
  suspended: boolean;
  progress: RunProgress;
}
export interface RunLivenessReminder {
  id: string;
  agentId: string;
  liveness: AgentRunLiveness;
  wait?: { subtype: ProviderWaitSubtype; code?: string };
}
export const RUN_LIVENESS_LIMIT = 1024;
export const RUN_LIVENESS_TTL_MS = 24 * 60 * 60_000;

/** Ephemeral daemon ownership, never inferred from replica timestamps or silence. */
export class RunLivenessTracker {
  private readonly runs = new Map<string, Run>();
  private readonly generations = new WeakMap<object, number>();
  private readonly canceledPending = new WeakSet<PendingForegroundRun>();
  private nextGeneration = 0;
  private clock = 0;
  private timer: unknown;
  private stopped = false;
  private config: RunLivenessConfig;
  private readonly now: () => number;
  private readonly timers: NonNullable<RunLivenessOptions["timers"]>;

  constructor(
    options: RunLivenessOptions = {},
    private readonly current: (agentId: string) => LivenessAgent | undefined,
    private readonly publish: (agent: LivenessAgent) => void,
    private readonly remind: (reminder: RunLivenessReminder) => void,
  ) {
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? {
      setInterval: (callback, milliseconds) => {
        const handle = setInterval(callback, milliseconds);
        handle.unref();
        return handle;
      },
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    };
    this.config = this.validate({ ...DEFAULT_RUN_LIVENESS_CONFIG, ...options });
    this.schedule();
  }
  getConfig(): RunLivenessConfig {
    return { ...this.config };
  }
  configure(config: RunLivenessConfig): RunLivenessConfig {
    if (this.stopped) throw new Error("Run liveness stopped");
    this.config = this.validate(config);
    this.clearTimer();
    if (!config.enabled) {
      for (const run of this.runs.values()) {
        this.clear(run);
        if (this.current(run.agent.id) === run.agent) this.publish(run.agent);
      }
      this.runs.clear();
    }
    this.schedule();
    return this.getConfig();
  }
  private validate(config: RunLivenessConfig): RunLivenessConfig {
    for (const value of [config.inactivityMs, config.checkIntervalMs])
      if (!Number.isSafeInteger(value) || value <= 0 || value > RUN_LIVENESS_TTL_MS)
        throw new Error(
          "Run liveness intervals must be positive integer milliseconds, at most 24h",
        );
    return {
      enabled: config.enabled === true,
      inactivityMs: config.inactivityMs,
      checkIntervalMs: config.checkIntervalMs,
    };
  }
  private schedule(): void {
    if (this.config.enabled && !this.stopped)
      this.timer = this.timers.setInterval(() => this.tick(), this.config.checkIntervalMs);
  }
  private time(): number {
    const value = this.now();
    if (Number.isFinite(value) && value >= 0 && value <= 8_640_000_000_000_000)
      this.clock = Math.max(this.clock, value);
    return this.clock;
  }
  getTime(): number {
    return this.time();
  }
  isPendingCanceled(pending: PendingForegroundRun): boolean {
    return this.canceledPending.has(pending);
  }
  cancel(agent: LivenessAgent): void {
    if (agent.pendingForegroundTurn) this.canceledPending.add(agent.pendingForegroundTurn);
    this.retire(agent);
  }
  private owner(run: Run): boolean {
    return (
      !this.stopped &&
      this.current(run.agent.id) === run.agent &&
      run.agent.session === run.session &&
      (!run.pending ||
        (!run.pending.settled &&
          !this.isPendingCanceled(run.pending) &&
          run.agent.pendingForegroundTurn === run.pending))
    );
  }
  begin(agent: LivenessAgent, pending?: PendingForegroundRun): void {
    if (!this.config.enabled || this.stopped || !agent.session) return;
    const previous = this.runs.get(agent.id);
    if (previous) this.clear(previous);
    if (!previous && this.runs.size >= RUN_LIVENESS_LIMIT) return;
    let generation = this.generations.get(agent.session);
    if (!generation) {
      generation = ++this.nextGeneration;
      this.generations.set(agent.session, generation);
    }
    const now = this.time();
    const run: Run = {
      agent,
      session: agent.session,
      pending,
      runId: pending?.token ?? randomUUID(),
      generation,
      lastProgress: now,
      expiresAt: now + RUN_LIVENESS_TTL_MS,
      stalled: false,
      notified: false,
      suspended: false,
      progress: new RunProgress(),
    };
    this.runs.set(agent.id, run);
    agent.providerWait = pending ? { subtype: "preparation" } : undefined;
    this.project(run);
  }
  phase(agent: LivenessAgent, pending: PendingForegroundRun, subtype: ProviderWaitSubtype): void {
    const run = this.runs.get(agent.id);
    if (!run || run.pending !== pending || !this.owner(run)) return;
    if (agent.providerWait?.subtype === subtype) return;
    agent.providerWait = { subtype };
    this.advance(run);
    this.project(run);
    this.publish(agent);
  }
  bind(agent: LivenessAgent, turnId: string): void {
    if (!turnId || turnId.length > 160) return;
    let run = this.runs.get(agent.id);
    if (!run && this.config.enabled) {
      this.begin(agent);
      run = this.runs.get(agent.id);
    }
    if (!run || !this.owner(run) || (run.turnId && run.turnId !== turnId)) return;
    if (run.turnId === turnId) return;
    run.turnId = turnId;
    agent.providerWait = undefined;
    this.advance(run);
    this.project(run);
  }
  observe(agent: LivenessAgent, event: AgentStreamEvent, fromHistory = false): void {
    const run = this.runs.get(agent.id);
    if (
      !run ||
      !this.owner(run) ||
      fromHistory ||
      (event.type === "timeline" && event.livenessEligible === false)
    )
      return;
    // Read explicit identity before the manager's legacy active-turn fallback.
    if (!("turnId" in event) || !event.turnId || event.turnId !== run.turnId) return;
    if (event.type === "timeline" && event.providerWait) {
      const fact = NativeProviderWaitSchema.safeParse(event.providerWait);
      if (fact.success) this.nativeWait(run, fact.data);
      return;
    }
    if (!run.progress.observe(event)) return;
    agent.providerWait = undefined;
    this.advance(run);
    this.project(run);
    this.publish(agent);
  }
  private nativeWait(run: Run, fact: NativeProviderWait): void {
    const previous = run.agent.providerWait;
    if (previous?.subtype === fact.subtype && previous.code === fact.code) return;
    run.agent.providerWait = { subtype: fact.subtype, code: fact.code };
    this.project(run);
    this.publish(run.agent);
  }
  sync(agent: LivenessAgent): void {
    const run = this.runs.get(agent.id);
    if (!run) return;
    if (!this.owner(run)) {
      this.retire(agent);
      return;
    }
    const suspended = agent.pendingPermissions.size > 0;
    if (run.suspended && !suspended) run.lastProgress = this.time();
    run.suspended = suspended;
    this.project(run);
  }
  private advance(run: Run): void {
    run.lastProgress = this.time();
    run.stalled = false;
  }
  private project(run: Run): void {
    run.agent.runLiveness = {
      runId: run.runId,
      runtimeGeneration: run.generation,
      ...(run.turnId ? { turnId: run.turnId } : {}),
      lastProgressAt: new Date(run.lastProgress).toISOString(),
      stalled: run.stalled,
    };
  }
  private tick(): void {
    const now = this.time();
    for (const run of this.runs.values()) {
      if (!this.owner(run) || now >= run.expiresAt) {
        this.retire(run.agent);
        continue;
      }
      this.sync(run.agent);
      if (run.suspended || now - run.lastProgress < this.config.inactivityMs) continue;
      if (!run.stalled) {
        run.stalled = true;
        this.project(run);
        this.publish(run.agent);
      }
      if (run.notified) continue;
      run.notified = true;
      this.remind({
        id: `run-stalled:${run.generation}:${run.runId}`,
        agentId: run.agent.id,
        liveness: { ...run.agent.runLiveness! },
        ...(run.agent.providerWait ? { wait: { ...run.agent.providerWait } } : {}),
      });
    }
  }
  retire(agent: LivenessAgent, turnId?: string): void {
    const run = this.runs.get(agent.id);
    if (!run || run.agent !== agent || (turnId && run.turnId !== turnId)) return;
    this.runs.delete(agent.id);
    this.clear(run);
  }
  private clear(run: Run): void {
    run.agent.runLiveness = null;
    run.agent.providerWait = undefined;
  }
  private clearTimer(): void {
    if (this.timer !== undefined) this.timers.clearInterval(this.timer);
    this.timer = undefined;
  }
  stop(): void {
    this.stopped = true;
    this.clearTimer();
    for (const run of this.runs.values()) this.clear(run);
    this.runs.clear();
  }
}
