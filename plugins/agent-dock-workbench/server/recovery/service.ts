import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PaseoApi, PaseoAgent } from "@getpaseo/plugin/server";
import type { PluginHookEvents, PluginNativeBridge } from "@getpaseo/plugin/server";
import { DurableStore } from "../store.js";
import {
  DAEMON_SHUTDOWN_CANCEL_REASON,
  buildContinuationPrompt,
  classifyRecoveryOwner,
  latestRecoveryActivity,
  recoveryConfigSchema,
  recoveryRecordSchema,
  recoveryTurnSchema,
  type RecoveryConfig,
  type RecoveryRecord,
  type RecoverySnapshot,
} from "../../shared/recovery.js";

const stateSchema = z.object({
  config: recoveryConfigSchema,
  turns: z.array(recoveryTurnSchema),
  records: z.array(recoveryRecordSchema),
  auditError: z.string().nullable(),
  defaultsRevision: z.number().int().nonnegative().default(0),
});

const LARK_COMMAND_EXECUTION_LABEL = "lark.commandExecutionId";
const LARK_COMMAND_MANAGED_REASON = "lark_command_managed";

function isLarkCommandAgent(agent: PaseoAgent | undefined): boolean {
  return Boolean(agent?.labels[LARK_COMMAND_EXECUTION_LABEL]);
}

function recoveryConfigGuard(record: RecoveryRecord, config: RecoveryConfig): string | null {
  if (config.mode === "off") return "mode_off";
  if (record.attempt >= config.maxAttempts) return "max_attempts";
  if (Date.now() - record.interruptedAt > config.windowMinutes * 60000) return "stale";
  return null;
}

function recoveryAgentGuard(
  record: RecoveryRecord,
  agent: PaseoAgent | undefined,
  native = false,
): string | null {
  if (
    !agent ||
    agent.archivedAt ||
    agent.providerUnavailable ||
    (!native && agent.status === "closed")
  )
    return "agent_unavailable";
  if (isLarkCommandAgent(agent)) return LARK_COMMAND_MANAGED_REASON;
  if ((agent.workspaceId ?? null) !== record.workspaceId) return "ownership_changed";
  if (
    classifyRecoveryOwner({
      background: Boolean(agent.background),
      parentAgentId: agent.labels["parentAgentId"] ?? null,
      metadata: agent.metadata ?? {},
    }) !== "normal"
  )
    return "internal_owner";
  if (
    agent.status === "running" ||
    agent.status === "initializing" ||
    agent.activeTurn ||
    agent.pendingPermissions.length
  )
    return "superseded";
  if (agent.status === "error") return "agent_failed";
  return null;
}
export class RecoveryEngine {
  private readonly store;
  private readonly live = new Set<string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inflight = new Set<Promise<unknown>>();
  private readonly dispatching = new Set<string>();
  private readonly listeners = new Set<(snapshot: RecoverySnapshot) => void>();
  private closed = false;
  private api: PaseoApi | undefined;
  constructor(
    file: string,
    private readonly native?: PluginNativeBridge,
  ) {
    this.store = new DurableStore(file, stateSchema, () => ({
      config: recoveryConfigSchema.parse({}),
      turns: [],
      records: [],
      auditError: null,
      defaultsRevision: 0,
    }));
  }
  subscribe(listener: (snapshot: RecoverySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  async snapshot(): Promise<RecoverySnapshot> {
    const state = await this.store.read();
    return {
      config: state.config,
      records: [...state.records].toReversed(),
      auditError: state.auditError,
      limitations: [
        this.api
          ? "已初始化原生 PaseoApi，账本审计与自动恢复计时可运行。"
          : "宿主尚未提供启动 PaseoApi；最早的 hook 或请求才会初始化审计与计时。",
        ...(this.native ? [] : ["当前宿主没有原生恢复桥接；仅覆盖插件观察到的轮次。"]),
        "send 仅确认请求已接收，不代表续跑完成；SDK 不提供原子闲置条件发送，竞态时使用 queue 避免打断人类任务。",
        "飞书恢复卡使用当前机器人和用户绑定校验；回调与面板共享幂等决策。",
        "崩溃发生在发送与回执之间时不盲目重发；需人工查看会话确认结果。",
      ],
    };
  }
  private async changed(): Promise<void> {
    let snapshot = await this.snapshot();
    if (this.native) {
      try {
        await this.native.syncRecoveryCards(snapshot.config.lark, snapshot.records);
      } catch {
        await this.store.update((state) => {
          state.auditError = "飞书恢复卡同步失败；恢复记录已保留，可在面板处理";
        });
        snapshot = await this.snapshot();
      }
    }
    for (const listener of this.listeners) listener(snapshot);
  }
  track<T>(operation: Promise<T>): Promise<T> {
    this.inflight.add(operation);
    operation.then(
      () => this.inflight.delete(operation),
      () => this.inflight.delete(operation),
    );
    return operation;
  }
  async configure(patch: Partial<RecoveryConfig>): Promise<void> {
    await this.store.update((state) => {
      state.config = recoveryConfigSchema.parse({ ...state.config, ...patch });
      state.defaultsRevision = Math.max(state.defaultsRevision, 1);
      for (const record of state.records) {
        if (record.status !== "scheduled" && record.status !== "pending_confirm") continue;
        if (state.config.mode === "off") {
          record.status = "skipped";
          record.reason = "mode_off";
        } else record.status = state.config.mode === "auto" ? "scheduled" : "pending_confirm";
      }
    });
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    if (this.api) await this.rehydrate(this.api);
    await this.changed();
  }
  async before(event: PluginHookEvents["agent.turn.before"], paseo: PaseoApi): Promise<void> {
    if (this.closed || !event.turnId) return;
    const key = `${event.agent.id}:${event.turnId}`;
    this.live.add(key);
    await this.store.update((state) => {
      if (state.turns.some((candidate) => candidate.key === key)) return;
      state.turns.push({
        key,
        agentId: event.agent.id,
        workspaceId: event.agent.workspaceId,
        turnId: event.turnId!,
        root: key,
        attempt: 0,
        startedAt: Date.now(),
        prompt: "",
        owner: classifyRecoveryOwner({
          background: event.agent.background,
          parentAgentId: event.agent.parentAgentId,
          metadata: event.agent.metadata,
        }),
        origin: String(event.agent.metadata.origin ?? "normal"),
        outcome: "open",
        source: "plugin",
      });
    });
    try {
      const page = await paseo.agents
        .ref(event.agent.id)
        .timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      const entry = page.entries.find(
        (candidate) => candidate.turnId === event.turnId && candidate.item.type === "user_message",
      );
      const prompt = entry?.item.type === "user_message" ? entry.item.text : "";
      await this.store.update((state) => {
        const turn = state.turns.find((candidate) => candidate.key === key);
        if (!turn) return;
        turn.acceptedPrompt = prompt;
        const recovery = state.records.find(
          (record) =>
            record.agentId === event.agent.id &&
            ["dispatching", "resumed"].includes(record.status) &&
            prompt.includes(`[恢复记录 ${record.id}]`),
        );
        if (recovery) {
          turn.root = recovery.root;
          turn.attempt = recovery.attempt + 1;
          turn.prompt = recovery.prompt;
          recovery.recoveryTurnId = event.turnId;
          recovery.status = "resumed";
        } else turn.prompt = prompt;
      });
    } catch {
      await this.store.update((state) => {
        state.auditError = "原始请求读取失败；不会自动续跑内容未知的任务";
      });
    }
  }
  async after(event: PluginHookEvents["agent.turn.after"]): Promise<void> {
    if (!event.turnId) return;
    const key = `${event.agent.id}:${event.turnId}`;
    this.live.delete(key);
    // A graceful daemon stop cancels running turns; keep them open so the next startup
    // audit treats the restart like an interrupted turn instead of a user stop.
    const shutdownCanceled =
      event.outcome.kind === "canceled" && event.outcome.reason === DAEMON_SHUTDOWN_CANCEL_REASON;
    await this.store.update((state) => {
      const turn = state.turns.find((candidate) => candidate.key === key);
      if (turn) {
        if (shutdownCanceled) turn.lastActivityAt = Date.now();
        else turn.outcome = event.outcome.kind;
      }
      if (shutdownCanceled) return;
      const record = state.records.find(
        (candidate) =>
          candidate.key === key && ["scheduled", "pending_confirm"].includes(candidate.status),
      );
      if (record) {
        record.status = "skipped";
        record.reason = "outcome_received";
      }
    });
    await this.changed();
  }
  async unavailable(agentId: string, reason: string): Promise<void> {
    await this.store.update((state) => {
      for (const turn of state.turns)
        if (turn.agentId === agentId && turn.outcome === "open") turn.outcome = "canceled";
      for (const record of state.records)
        if (
          record.agentId === agentId &&
          ["scheduled", "pending_confirm"].includes(record.status)
        ) {
          record.status = "skipped";
          record.reason = reason;
        }
    });
    await this.changed();
  }
  async audit(paseo: PaseoApi): Promise<void> {
    if (this.closed) return;
    this.api = paseo;
    await this.store.update((state) => {
      if (state.defaultsRevision >= 1) return;
      state.defaultsRevision = 1;
      if (state.config.maxAttempts === 1) state.config.maxAttempts = 2;
    });
    if (this.native) {
      const candidates = await this.native.recoveryCandidates();
      await this.store.update((state) => {
        for (const candidate of candidates) {
          const key = `${candidate.agentId}:${candidate.turnId}`;
          const existing = state.turns.find((turn) => turn.key === key);
          if (existing) {
            if (existing.outcome !== "open") continue;
            // Native history fills hook gaps; continuation chains retain their original request.
            existing.acceptedPrompt = candidate.prompt;
            if (!existing.attempt || !existing.prompt.trim()) existing.prompt = candidate.prompt;
            existing.startedAt = candidate.startedAt;
            if (candidate.lastActivityAt !== undefined)
              existing.lastActivityAt = Math.max(
                existing.lastActivityAt ?? 0,
                candidate.lastActivityAt,
              );
            existing.owner = candidate.owner;
            existing.origin = candidate.origin;
            existing.outcome = candidate.outcome;
            existing.source = "native";
          } else {
            state.turns.push({
              ...candidate,
              acceptedPrompt: candidate.prompt,
              key,
              root: key,
              attempt: 0,
              source: "native",
            });
          }
        }
      });
    }
    await this.refreshLastActivity(paseo);
    const larkCommandAgents = await this.larkCommandManagedAgents(paseo);
    await this.store.update((state) => {
      const now = Date.now();
      for (const turn of state.turns) {
        if (
          turn.outcome !== "open" ||
          this.live.has(turn.key) ||
          state.records.some((record) => record.key === turn.key)
        )
          continue;
        const lastActivityAt = turn.lastActivityAt ?? turn.startedAt;
        let reason: string | null = null;
        if (larkCommandAgents.has(turn.agentId)) reason = LARK_COMMAND_MANAGED_REASON;
        else if (turn.owner !== "normal") reason = "internal_owner";
        else if (
          now - lastActivityAt > state.config.windowMinutes * 60000 ||
          turn.startedAt > now + 60000
        )
          reason = "stale";
        else if (turn.attempt >= state.config.maxAttempts) reason = "max_attempts";
        else if (!turn.prompt.trim()) reason = "prompt_unavailable";
        else if (state.config.mode === "off") reason = "mode_off";
        let status: RecoveryRecord["status"] = "scheduled";
        if (reason) status = "skipped";
        else if (state.config.mode === "confirm") status = "pending_confirm";
        state.records.push({
          id: randomUUID(),
          key: turn.key,
          agentId: turn.agentId,
          workspaceId: turn.workspaceId,
          turnId: turn.turnId,
          root: turn.root,
          prompt: turn.prompt,
          acceptedPrompt: turn.acceptedPrompt,
          interruptedAt: lastActivityAt,
          detectedAt: now,
          attempt: turn.attempt,
          status,
          reason,
          decision: null,
          decidedAt: null,
          recoveryTurnId: null,
        });
        turn.outcome = "interrupted";
      }
      // A send without a durable acknowledgement is uncertain, never automatically replayed.
      for (const record of state.records)
        if (record.status === "dispatching" && !this.dispatching.has(record.id)) {
          record.status = "skipped";
          record.reason = "dispatch_uncertain";
        }
    });
    await this.rehydrate(paseo);
    await this.changed();
  }
  /** lark-channel-service 自行续跑带 lark.commandExecutionId 的会话，插件不再重复发送续跑指令。 */
  private async larkCommandManagedAgents(paseo: PaseoApi): Promise<Set<string>> {
    const state = await this.store.read();
    const agentIds = new Set<string>();
    for (const turn of state.turns)
      if (
        turn.outcome === "open" &&
        !this.live.has(turn.key) &&
        !state.records.some((record) => record.key === turn.key)
      )
        agentIds.add(turn.agentId);
    const managed = new Set<string>();
    await Promise.all(
      [...agentIds].map(async (agentId) => {
        try {
          const snapshot = await paseo.agents.ref(agentId).refresh();
          if (isLarkCommandAgent(snapshot?.agent)) managed.add(agentId);
        } catch {
          // 读取失败时按普通会话处理，避免阻断其它任务的恢复。
        }
      }),
    );
    return managed;
  }
  /** Cold-start audits have no live hook activity; recover missing activity time from the turn timeline. */
  private async refreshLastActivity(paseo: PaseoApi): Promise<void> {
    const state = await this.store.read();
    const missing = state.turns.filter(
      (turn) =>
        turn.outcome === "open" &&
        turn.source === "plugin" &&
        turn.lastActivityAt === undefined &&
        !this.live.has(turn.key) &&
        !state.records.some((record) => record.key === turn.key),
    );
    if (!missing.length) return;
    const keysByAgent = new Map<string, Map<string, string>>();
    for (const turn of missing) {
      const turns = keysByAgent.get(turn.agentId) ?? new Map<string, string>();
      turns.set(turn.turnId, turn.key);
      keysByAgent.set(turn.agentId, turns);
    }
    const latest = new Map<string, number>();
    await Promise.all(
      [...keysByAgent].map(async ([agentId, turns]) => {
        try {
          const page = await paseo.agents.ref(agentId).timeline.refetch({
            direction: "tail",
            limit: 1,
            wholeTurns: true,
          });
          if (page.error || page.gap || page.staleCursor) return;
          for (const [turnId, key] of turns) {
            const timestamp = latestRecoveryActivity(page.entries, turnId);
            if (timestamp !== undefined) latest.set(key, timestamp);
          }
        } catch {
          // Keep the conservative startedAt fallback when history is unavailable.
        }
      }),
    );
    if (!latest.size) return;
    await this.store.update((draft) => {
      for (const turn of draft.turns) {
        if (turn.outcome !== "open" || turn.lastActivityAt !== undefined) continue;
        const timestamp = latest.get(turn.key);
        if (timestamp !== undefined) turn.lastActivityAt = timestamp;
      }
    });
  }
  private async rehydrate(paseo: PaseoApi): Promise<void> {
    const state = await this.store.read();
    let position = 0;
    for (const record of state.records) {
      if (record.status !== "scheduled" || this.timers.has(record.id) || this.closed) continue;
      const delay = position++ * state.config.staggerMs;
      const timer = setTimeout(() => {
        this.timers.delete(record.id);
        this.track(
          this.resume(record.id, "auto", paseo).catch(async () => {
            await this.store.update((draft) => {
              draft.auditError = "恢复任务处理失败，请查看记录和会话";
            });
            await this.changed();
          }),
        ).catch(() => {});
      }, delay);
      this.timers.set(record.id, timer);
    }
  }
  async decide(id: string, action: "resume" | "dismiss", paseo: PaseoApi): Promise<void> {
    if (this.closed) throw new Error("恢复服务已停止");
    if (action === "dismiss") {
      await this.store.update((state) => {
        const record = state.records.find((candidate) => candidate.id === id);
        if (!record) throw new Error("恢复记录不存在");
        if (record.status !== "pending_confirm" && record.status !== "scheduled") return;
        record.status = "dismissed";
        record.decision = "human";
        record.decidedAt = Date.now();
      });
      const timer = this.timers.get(id);
      if (timer) clearTimeout(timer);
      this.timers.delete(id);
      await this.changed();
      return;
    }
    await this.track(this.resume(id, "human", paseo));
  }
  private async guard(
    record: RecoveryRecord,
    config: RecoveryConfig,
    paseo: PaseoApi,
  ): Promise<string | null> {
    const configReason = recoveryConfigGuard(record, config);
    if (configReason) return configReason;
    if (this.native) {
      const reason = await this.native.recoveryGuard({
        agentId: record.agentId,
        workspaceId: record.workspaceId,
        turnId: record.turnId,
        prompt: record.acceptedPrompt ?? record.prompt,
        startedAt: record.interruptedAt,
        owner: "normal",
        origin: "normal",
        outcome: "open",
      });
      if (reason) return reason;
    }
    const handle = paseo.agents.ref(record.agentId);
    const snapshot = await handle.refresh();
    const agentReason = recoveryAgentGuard(record, snapshot?.agent, Boolean(this.native));
    if (agentReason) return agentReason;
    const queue = await handle.queue.list();
    if (queue.items.length) return "superseded";
    const page = await handle.timeline.refetch({
      direction: "tail",
      limit: 1,
      wholeTurns: true,
    });
    if (page.error || page.gap || page.staleCursor) return "history_unavailable";
    if (!page.entries.length || !page.entries.some((entry) => entry.turnId === record.turnId))
      return "superseded";
    return null;
  }
  private async resume(id: string, decision: "auto" | "human", paseo: PaseoApi): Promise<void> {
    const snapshot = await this.store.read();
    const record = snapshot.records.find((candidate) => candidate.id === id);
    if (!record) throw new Error("恢复记录不存在");
    if (!["scheduled", "pending_confirm"].includes(record.status) || this.closed) return;
    let reason: string | null;
    try {
      reason = await this.guard(record, snapshot.config, paseo);
    } catch {
      reason = "prerequisite_unavailable";
    }
    const claimed = await this.store.update((state) => {
      const current = state.records.find((candidate) => candidate.id === id)!;
      if (!["scheduled", "pending_confirm"].includes(current.status) || this.closed) return false;
      if (decision === "auto" && state.config.mode === "confirm") {
        current.status = "pending_confirm";
        return false;
      }
      const turn = state.turns.find((candidate) => candidate.key === current.key);
      if (turn && turn.outcome !== "interrupted") reason = "outcome_received";
      if (state.config.mode === "off") reason = "mode_off";
      if (current.attempt >= state.config.maxAttempts) reason = "max_attempts";
      if (Date.now() - current.interruptedAt > state.config.windowMinutes * 60000) reason = "stale";
      current.decision = decision;
      current.decidedAt = Date.now();
      current.reason = reason;
      current.status = reason ? "skipped" : "dispatching";
      return !reason;
    });
    if (!claimed) {
      await this.changed();
      return;
    }
    if (this.closed) {
      await this.store.update((state) => {
        const current = state.records.find((candidate) => candidate.id === id)!;
        current.status = "pending_confirm";
        current.reason = "plugin_stopped";
      });
      return;
    }
    this.dispatching.add(id);
    try {
      const prompt = `[恢复记录 ${id}]\n${buildContinuationPrompt(
        { ...record, decision },
        snapshot.config.maxAttempts,
      )}`;
      await paseo.agents.ref(record.agentId).send(prompt, {
        messageId: `recovery-${id}`,
        activeTurnBehavior: "queue",
      });
      await this.store.update((state) => {
        const current = state.records.find((candidate) => candidate.id === id)!;
        current.status = "resumed";
      });
    } catch {
      await this.store.update((state) => {
        const current = state.records.find((candidate) => candidate.id === id)!;
        current.status = "skipped";
        current.reason = "dispatch_failed_or_uncertain";
      });
    } finally {
      this.dispatching.delete(id);
    }
    await this.changed();
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.listeners.clear();
    await Promise.allSettled(this.inflight);
  }
}
