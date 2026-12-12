import { randomUUID } from "node:crypto";
import type { PaseoApi } from "@getpaseo/plugin/server";
import type { PluginTurnOutcome, PluginNativeBridge } from "@getpaseo/plugin/server";
import { executeTasks, onTurn, pauseTask, providerSelection } from "./tasks.js";
import { executeLifecycle, tick, recover } from "./lifecycle.js";
import { executeOutbox, runCondition, deliverDraft, type WatchResult } from "./outbox.js";
import { DurableStore } from "../store.js";
import { ownershipPlan, transferOwnership } from "./ownership.js";
import {
  companionCommandSchema,
  companionStateSchema,
  defaultLifecycleConfig,
  type CompanionCommand,
  type CompanionState,
  type CompanionWatch,
  type CompanionDraft,
} from "../../shared/companion.js";

export interface CompanionDependencies {
  file: string;
  paseo: PaseoApi;
  native?: Pick<PluginNativeBridge, "sendLarkDraft">;
  now?: () => number;
  runCondition?: (watch: CompanionWatch, signal: AbortSignal) => Promise<WatchResult>;
  deliverDraft?: (draft: CompanionDraft) => Promise<void>;
}

function assertAdoptable(state: CompanionState, agentId: string) {
  if (
    state.tasks.some((task) => task.agentId === agentId) ||
    state.sideChats.some((chat) => chat.agentId === agentId)
  )
    throw new Error("不能将受管侧边 Agent 认领为主 Agent");
  if (
    state.mainAgentId &&
    state.mainAgentId !== agentId &&
    [state.tasks, state.watches, state.drafts, state.sideChats].some((list) =>
      list.some((item) => item.ownerAgentId === state.mainAgentId),
    )
  )
    throw new Error("已有受管工作，请通过交接切换主 Agent");
}

export class CompanionService {
  readonly store: DurableStore<CompanionState>;
  readonly paseo: PaseoApi;
  readonly native?: Pick<PluginNativeBridge, "sendLarkDraft">;
  readonly now: () => number;
  private tail: Promise<void> = Promise.resolve();
  readonly abort = new AbortController();
  readonly runningWatches = new Set<string>();
  readonly runCondition: (watch: CompanionWatch, signal: AbortSignal) => Promise<WatchResult>;
  readonly deliverDraft: (draft: CompanionDraft) => Promise<void>;

  constructor(deps: CompanionDependencies) {
    this.paseo = deps.paseo;
    this.native = deps.native;
    this.now = deps.now ?? Date.now;
    this.runCondition = deps.runCondition ?? runCondition;
    this.deliverDraft = deps.deliverDraft ?? ((draft) => deliverDraft(this, draft));
    this.store = new DurableStore(deps.file, companionStateSchema, () => ({
      version: 1,
      revision: 0,
      companions: [],
      tasks: [],
      watches: [],
      drafts: [],
      reviews: [],
      sideChats: [],
      handoffs: [],
      takeovers: [],
      recoveryAudit: [],
      maintenance: [],
      archiveBatches: [],
      signals: [],
      processedTurns: [],
      permissions: [],
      routing: { profiles: [] },
      lifecycle: structuredClone(defaultLifecycleConfig),
    }));
  }

  stamp() {
    return new Date(this.now()).toISOString();
  }
  snapshot() {
    return this.store.read();
  }
  mutate<R>(fn: (state: CompanionState) => R) {
    return this.store.update((state) => {
      const result = fn(state);
      state.revision++;
      return result;
    });
  }
  main(state: CompanionState) {
    const main = state.companions.find(
      (item) => item.agentId === state.mainAgentId && item.state === "active",
    );
    if (!main) throw new Error("请先认领主 Agent");
    return main;
  }
  command(raw: CompanionCommand, origin: "user" | "agent" = "user"): Promise<CompanionState> {
    const input = companionCommandSchema.parse(raw);
    const operation = this.tail.then(async () => {
      await this.execute(input, origin);
      return this.snapshot();
    });
    this.tail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
  protected async execute(input: CompanionCommand, origin: "user" | "agent") {
    if (await executeTasks(this, input, origin)) return;
    if (await executeOutbox(this, input, origin)) return;
    if (await executeLifecycle(this, input, origin)) return;
    if (
      origin === "agent" &&
      ["main.adopt", "main.release", "main.takeover", "agent.archive"].includes(input.type)
    )
      throw new Error("此操作必须由用户确认");
    switch (input.type) {
      case "main.adopt": {
        const agent = this.paseo.agents.ref(input.agentId);
        const result = await agent.refresh();
        if (!result || result.agent.archivedAt) throw new Error("Agent 不存在或已归档");
        const before = await this.snapshot();
        assertAdoptable(before, input.agentId);
        const provider = await providerSelection(this, result.agent);
        await agent.setMetadata({ "agent-dock-workbench.companion": { protected: true } });
        await this.mutate((state) => {
          const existing = state.companions.find(
            (item) => item.agentId === input.agentId && item.state === "active",
          );
          if (existing) {
            existing.name = input.name;
            existing.provider = provider;
            state.mainAgentId = input.agentId;
            return;
          }
          for (const item of state.companions)
            if (item.state === "active") {
              item.state = "released";
              item.retiredAt = this.stamp();
            }
          const id = randomUUID();
          state.companions.push({
            id,
            familyId: id,
            generation: 1,
            agentId: input.agentId,
            name: input.name,
            provider,
            cwd: result.agent.cwd,
            state: "active",
            adoptedAt: this.stamp(),
            rounds: 0,
            compactions: 0,
            peakAgeScore: 0,
            lifeStage: "young",
          });
          state.mainAgentId = input.agentId;
        });
        if (before.mainAgentId && before.mainAgentId !== input.agentId) {
          try {
            await this.paseo.agents
              .ref(before.mainAgentId)
              .setMetadata({ "agent-dock-workbench.companion": null });
          } catch (error) {
            await this.signal("protection_cleanup", "旧主 Agent 保护标记清理失败", String(error));
          }
        }
        return;
      }
      case "main.rename":
        await this.mutate((state) => {
          this.main(state).name = input.name;
        });
        return;
      case "main.takeover": {
        if (!input.confirmed) throw new Error("接管必须由用户确认");
        await this.mutate((state) => {
          const main = this.main(state);
          if (input.fromAgentId === main.agentId) throw new Error("不能接管当前主 Agent");
          if (
            !state.companions.some(
              (item) => item.agentId === input.fromAgentId && item.state === "released",
            )
          )
            throw new Error("只能接管已休息伙伴的工作；活跃伙伴请使用交接");
          const items = ownershipPlan(state, input.fromAgentId, main.agentId);
          if (!items.length) return;
          transferOwnership(state, items, this.stamp());
          state.takeovers.push({
            id: randomUUID(),
            fromAgentId: input.fromAgentId,
            toAgentId: main.agentId,
            at: this.stamp(),
            items,
          });
        });
        return;
      }
      case "main.release": {
        if (!input.confirmed) throw new Error("请确认让主 Agent 休息");
        const state = await this.snapshot();
        const main = this.main(state);
        await this.paseo.agents
          .ref(main.agentId)
          .setMetadata({ "agent-dock-workbench.companion": null });
        await this.mutate((draft) => {
          const current = this.main(draft);
          current.state = "released";
          current.retiredAt = this.stamp();
          delete draft.mainAgentId;
        });
        return;
      }
      case "agent.archive": {
        if ((await this.snapshot()).mainAgentId === input.agentId)
          throw new Error("主 Agent 受保护，请先让它休息");
        await this.paseo.agents.ref(input.agentId).archive();
        return;
      }
      default:
        throw new Error(`尚不支持操作：${input.type}`);
    }
  }
  pauseTask(id: string, reason: string) {
    return pauseTask(this, id, reason);
  }
  onTurn(
    agentId: string,
    turnId: string | null,
    outcome: PluginTurnOutcome,
    messageId?: string | null,
    summary?: string,
  ) {
    return this.exclusive(() => onTurn(this, agentId, turnId, outcome, messageId, summary));
  }
  exclusive(operation: () => Promise<void>) {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  tick() {
    return this.exclusive(() => tick(this));
  }
  recover() {
    return this.exclusive(() => recover(this));
  }
  signal(kind: string, title: string, detail: string, taskId?: string) {
    return this.mutate((state) => {
      state.signals.push({
        id: randomUUID(),
        kind,
        title,
        detail,
        taskId,
        createdAt: this.stamp(),
      });
    });
  }
  async coordinatorContext() {
    const state = await this.snapshot();
    if (!state.mainAgentId) return "尚未认领主 Agent。";
    return `你是 ${this.main(state).name}，负责协调原生 Paseo Agent。用户停止后必须经用户明确同意才能恢复任务。验收必须逐项提供证据；外发草稿、交接、权限必须由用户确认。\n${JSON.stringify({ tasks: state.tasks, watches: state.watches, drafts: state.drafts })}`;
  }
}
