import { randomUUID } from "node:crypto";
import type { CompanionCommand, CompanionState } from "../../shared/companion.js";
import type { CompanionService } from "./service.js";
import { closed, dispatchTask, dispatchChat, foldTasks, validCwd } from "./tasks.js";
import { runWatch } from "./outbox.js";
import { timelineMetrics } from "./metrics.js";
import { ownershipPlan, transferOwnership } from "./ownership.js";
import { reconstructTurns, auditRecovery, collectFileRefs } from "./recovery.js";
import { transferNativeChildren } from "./native-transfer.js";

function ageStage(score: number) {
  if (score >= 1) return "elder";
  if (score >= 0.7) return "senior";
  if (score >= 0.3) return "adult";
  return "young";
}

export async function metrics(service: CompanionService) {
  const state = await service.snapshot();
  if (!state.mainAgentId) return;
  const main = service.main(state);
  const native = await service.paseo.agents.ref(main.agentId).refresh();
  const timeline = await timelineMetrics(service, main.agentId);
  const usage = native?.agent.lastUsage;
  const value = {
    rounds: main.rounds,
    compactions: Math.max(main.compactions, timeline.compactions),
    events: timeline.events,
    contextPercent:
      usage?.contextWindowMaxTokens && usage.contextWindowUsedTokens !== undefined
        ? (usage.contextWindowUsedTokens / usage.contextWindowMaxTokens) * 100
        : undefined,
    openNotes: state.tasks.filter((task) => task.ownerAgentId === main.agentId && !closed(task))
      .length,
    closedNotes: state.tasks.filter(
      (task) => task.ownerAgentId === main.agentId && closed(task) && !task.archivedAt,
    ).length,
    archivedNotes: state.tasks.filter(
      (task) => task.ownerAgentId === main.agentId && task.archivedAt,
    ).length,
    uptimeDays: Math.max(0, service.now() - Date.parse(main.adoptedAt)) / 86400000,
    computedAt: service.stamp(),
  };
  let tidy = false;
  let handoff = false;
  let score = 0;
  for (const [key, threshold] of Object.entries(state.lifecycle.thresholds)) {
    const current = value[key as keyof typeof state.lifecycle.thresholds];
    if (current === undefined || !threshold) continue;
    if (threshold.tidy && current >= threshold.tidy) tidy = true;
    if (threshold.handoff) {
      handoff ||= current >= threshold.handoff;
      score = Math.max(score, current / threshold.handoff);
    }
  }
  await service.mutate((draft) => {
    draft.metrics = value;
    const companion = service.main(draft);
    companion.compactions = value.compactions;
    companion.peakAgeScore = Math.max(companion.peakAgeScore, score);
    companion.lifeStage = ageStage(companion.peakAgeScore);
  });
  return { tidy, handoff };
}

export async function maintenance(service: CompanionService, trigger: "auto" | "manual") {
  const state = await service.snapshot();
  const main = service.main(state);
  if (state.maintenance.some((item) => item.agentId === main.agentId && item.state === "running"))
    return;
  if (trigger === "auto") {
    if (
      state.maintenance.filter(
        (item) => item.trigger === "auto" && service.now() - Date.parse(item.createdAt) < 86400000,
      ).length >= state.lifecycle.maxAutoRunsPerDay
    )
      return;
    const native = await service.paseo.agents.ref(main.agentId).refresh();
    if (!native || native.agent.status !== "idle") return;
  }
  const id = randomUUID();
  await service.mutate((draft) => {
    draft.maintenance.push({
      id,
      agentId: main.agentId,
      trigger,
      state: "running",
      createdAt: service.stamp(),
    });
  });
  try {
    await foldTasks(
      service,
      state.tasks
        .filter(
          (task) =>
            task.ownerAgentId === main.agentId &&
            closed(task) &&
            task.closedAt &&
            service.now() - Date.parse(task.closedAt) >=
              state.lifecycle.foldClosedAfterHours * 3600000,
        )
        .map((task) => task.id),
      "maintenance",
    );
    await service.paseo.agents
      .ref(main.agentId)
      .send(
        `请整理工作上下文，汇总未完成任务、验收证据、用户停止与待确认事项。不要自动重开任务、外发消息或交接。\n${await service.coordinatorContext()}`,
        { messageId: id, activeTurnBehavior: "queue" },
      );
  } catch (error) {
    await service.mutate((draft) => {
      const item = draft.maintenance.find((candidate) => candidate.id === id)!;
      item.state = "failed";
      item.error = String(error);
      item.completedAt = service.stamp();
    });
    throw error;
  }
}

async function propose(
  service: CompanionService,
  input: Extract<CompanionCommand, { type: "handoff.propose" }>,
) {
  const state = await service.snapshot();
  const main = service.main(state);
  if (
    state.handoffs.some(
      (item) =>
        item.fromAgentId === main.agentId &&
        ["proposed", "preparing", "transferring"].includes(item.state),
    )
  )
    return;
  const cwd = await validCwd(input.cwd ?? main.cwd);
  if (input.provider && !/^[^/]+\/.+/.test(input.provider))
    throw new Error("接班 provider 必须使用 provider/model 格式");
  await service.mutate((draft) => {
    draft.handoffs.push({
      id: randomUUID(),
      fromCompanionId: main.id,
      fromAgentId: main.agentId,
      successorName: input.name ?? main.name,
      provider: input.provider ?? main.provider,
      cwd,
      state: "proposed",
      reason: input.reason,
      createdAt: service.stamp(),
      items: [],
      retirement: "pending",
      briefing: { state: "pending" },
      steps: [],
    });
  });
}

export async function transfer(service: CompanionService, id: string) {
  let state = await service.snapshot();
  let handoff = state.handoffs.find((candidate) => candidate.id === id);
  if (!handoff || !handoff.confirmedAt || handoff.state === "aborted")
    throw new Error("交接尚未经用户确认或已撤回");
  if (handoff.state === "completed") {
    await finishHandoff(service, id);
    return;
  }
  if (state.mainAgentId !== handoff.fromAgentId) throw new Error("原主 Agent 已变更，不能交接");
  const from = service.main(state);
  if (!handoff.package) {
    try {
      const owned = <T extends { ownerAgentId: string }>(items: T[]) =>
        items.filter((item) => item.ownerAgentId === from.agentId);
      const tasks = owned(state.tasks);
      const watches = owned(state.watches);
      const drafts = owned(state.drafts);
      const chats = owned(state.sideChats);
      const fileRefs = await collectFileRefs(service, from.agentId);
      await service.mutate((draft) => {
        const saved = draft.handoffs.find((candidate) => candidate.id === id)!;
        saved.toAgentId = randomUUID();
        saved.toCompanionId = randomUUID();
        saved.state = "preparing";
        saved.items = ownershipPlan(draft, from.agentId, saved.toAgentId!);
        saved.briefing = { state: "pending", messageId: id };
        saved.package = {
          summary: JSON.stringify({
            predecessor: from,
            tasks,
            watches,
            drafts,
            chats,
            reviews: state.reviews.filter((review) =>
              tasks.some((task) => task.id === review.taskId),
            ),
            routing: state.routing,
            fileRefs,
            instruction: "继承任务而非自动重做；用户停止需明确同意，草稿需确认，证据逐项验收",
          }),
          taskIds: tasks.map((item) => item.id),
          watchIds: watches.map((item) => item.id),
          draftIds: drafts.map((item) => item.id),
          chatIds: chats.map((item) => item.id),
          fileRefs,
        };
        saved.steps.push({ step: "package", at: service.stamp(), ok: true });
      });
    } catch (error) {
      await service.mutate((draft) => {
        const item = draft.handoffs.find((candidate) => candidate.id === id)!;
        item.state = "failed";
        item.error = String(error);
        item.steps.push({ step: "package", at: service.stamp(), ok: false, detail: String(error) });
      });
      await auditRecovery(service, id, "package", "failed", String(error));
      throw error;
    }
  }
  state = await service.snapshot();
  handoff = state.handoffs.find((candidate) => candidate.id === id)!;
  try {
    const predecessor = await service.paseo.agents.ref(handoff.fromAgentId).refresh();
    if (!predecessor || predecessor.agent.archivedAt)
      throw new Error("Cannot create successor for a missing or archived predecessor");
    const createOptions = {
      agentId: handoff.toAgentId,
      idempotencyKey: `companion-handoff-${id}`,
      config: { provider: handoff.provider },
      title: handoff.successorName,
      background: false,
      metadata: { "agent-dock-workbench.companion": { protected: true, handoffId: id } },
    };
    const agent =
      predecessor.agent.workspaceId && predecessor.agent.cwd === handoff.cwd
        ? await service.paseo.workspaces
            .ref(predecessor.agent.workspaceId)
            .agents.create(createOptions)
        : await service.paseo.agents.create({ ...createOptions, cwd: handoff.cwd });
    await service.mutate((draft) => {
      const item = draft.handoffs.find((candidate) => candidate.id === id)!;
      item.state = "transferring";
      item.steps.push({ step: "create", at: service.stamp(), ok: true });
    });
    await service.mutate((draft) => {
      const item = draft.handoffs.find((candidate) => candidate.id === id)!;
      if (draft.mainAgentId !== from.agentId) throw new Error("交接期间主 Agent 已变更");
      const previous = service.main(draft);
      previous.state = "retired";
      previous.retiredAt = service.stamp();
      previous.successorId = item.toCompanionId;
      draft.companions.push({
        id: item.toCompanionId!,
        familyId: from.familyId,
        generation: from.generation + 1,
        agentId: agent.id,
        name: item.successorName,
        provider: item.provider,
        cwd: item.cwd,
        state: "active",
        adoptedAt: service.stamp(),
        predecessorId: from.id,
        rounds: 0,
        compactions: 0,
        peakAgeScore: 0,
        lifeStage: "young",
      });
      // Old v1 prepared records had no ledger. Their persisted package still defines the plan.
      if (!item.items.length)
        item.items = ownershipPlan(draft, from.agentId, agent.id, item.package);
      transferOwnership(draft, item.items, service.stamp());
      draft.mainAgentId = agent.id;
      delete draft.metrics;
      item.state = "completed";
      item.completedAt = service.stamp();
      delete item.error;
      item.steps.push({ step: "transfer", at: service.stamp(), ok: true });
    });
    await finishHandoff(service, id);
  } catch (error) {
    await service.mutate((draft) => {
      const item = draft.handoffs.find((candidate) => candidate.id === id)!;
      if (item.state !== "completed") item.state = "failed";
      item.error = String(error);
      item.steps.push({ step: "transfer", at: service.stamp(), ok: false, detail: String(error) });
    });
    throw error;
  }
}

async function finishHandoff(service: CompanionService, id: string) {
  const handoff = (await service.snapshot()).handoffs.find((item) => item.id === id);
  if (!handoff || handoff.state !== "completed") throw new Error("交接不存在或尚未提交");
  if (handoff.retirement !== "archived") {
    try {
      await transferNativeChildren(service, handoff);
      const agent = service.paseo.agents.ref(handoff.fromAgentId);
      await agent.setMetadata({ "agent-dock-workbench.companion": null });
      const native = await agent.refresh();
      if (!native) throw new Error("Cannot verify predecessor; retirement deferred");
      if (!native.agent.archivedAt) await agent.archive({ requireNoChildren: true });
      await service.mutate((state) => {
        const item = state.handoffs.find((candidate) => candidate.id === id)!;
        item.retirement = "archived";
        item.steps.push({ step: "retire", ok: true, at: service.stamp() });
      });
    } catch (error) {
      await service.mutate((state) => {
        const item = state.handoffs.find((candidate) => candidate.id === id)!;
        item.retirement = "failed";
        item.steps.push({ step: "retire", ok: false, at: service.stamp(), detail: String(error) });
      });
      await auditRecovery(service, id, "retirement", "failed", String(error));
    }
  }
  await deliverBriefing(service, id);
}

async function deliverBriefing(service: CompanionService, id: string) {
  const item = (await service.snapshot()).handoffs.find((candidate) => candidate.id === id)!;
  if (!["pending", "failed"].includes(item.briefing.state)) return;
  if (!item.toAgentId || !item.package || item.state !== "completed")
    throw new Error("交接尚未提交");
  try {
    const agent = service.paseo.agents.ref(item.toAgentId);
    const native = await agent.refresh();
    if (!native || native.agent.archivedAt) throw new Error("接班 Agent 不存在或已归档");
    await agent.send(
      `你是接班协调员 ${item.successorName}。请先阅读交接包，等待用户指令，不自动恢复已停止任务。\n${item.package.summary}`,
      { messageId: item.briefing.messageId ?? id, activeTurnBehavior: "queue" },
    );
    await service.mutate((state) => {
      const handoff = state.handoffs.find((candidate) => candidate.id === id)!;
      handoff.briefing = {
        state: "enqueued",
        messageId: item.briefing.messageId ?? id,
        enqueuedAt: service.stamp(),
      };
      delete handoff.error;
      handoff.steps.push({ step: "briefing", ok: true, at: service.stamp() });
    });
  } catch (error) {
    await service.mutate((state) => {
      const handoff = state.handoffs.find((candidate) => candidate.id === id)!;
      handoff.briefing = {
        state: "failed",
        messageId: item.briefing.messageId ?? id,
        error: String(error),
      };
      handoff.steps.push({
        step: "briefing",
        ok: false,
        at: service.stamp(),
        detail: String(error),
      });
    });
    throw error;
  }
}

export async function executeLifecycle(
  service: CompanionService,
  input: CompanionCommand,
  origin: "user" | "agent",
) {
  switch (input.type) {
    case "lifecycle.configure":
      if (origin !== "user") throw new Error("生命周期配置必须由用户修改");
      await service.mutate((state) => {
        state.lifecycle = input.config;
      });
      return true;
    case "maintenance.run":
      await maintenance(service, "manual");
      return true;
    case "handoff.propose":
      await propose(service, input);
      return true;
    case "handoff.confirm": {
      if (!input.confirmed || origin !== "user") throw new Error("交接必须由用户确认");
      await service.mutate((state) => {
        const item = state.handoffs.find((candidate) => candidate.id === input.handoffId);
        if (!item || item.state === "aborted") throw new Error("交接不存在或已撤回");
        item.confirmedAt ??= service.stamp();
      });
      await transfer(service, input.handoffId);
      return true;
    }
    case "handoff.abort": {
      if (origin !== "user") throw new Error("交接撤回必须由用户确认");
      const existing = (await service.snapshot()).handoffs.find(
        (candidate) => candidate.id === input.handoffId,
      );
      if (!existing || existing.state === "completed") throw new Error("已完成交接不能撤回");
      if (existing.toAgentId)
        await service.paseo.agents
          .ref(existing.toAgentId)
          .setMetadata({ "agent-dock-workbench.companion": null });
      await service.mutate((state) => {
        const handoff = state.handoffs.find((entry) => entry.id === input.handoffId)!;
        handoff.state = "aborted";
        handoff.steps.push({ step: "abort", at: service.stamp(), ok: true });
      });
      return true;
    }
    case "handoff.briefing.retry":
      if (origin !== "user" || !input.confirmed) throw new Error("交接说明重发必须由用户确认");
      await finishHandoff(service, input.handoffId);
      return true;
    default:
      return false;
  }
}

export async function tick(service: CompanionService) {
  await reconstructTurns(service);
  const state = await service.snapshot();
  if (!state.mainAgentId) return;
  const main = service.main(state);
  for (const watch of state.watches)
    if (
      watch.ownerAgentId === main.agentId &&
      watch.state === "active" &&
      (!watch.lastRunAt ||
        service.now() - Date.parse(watch.lastRunAt) >= watch.intervalSeconds * 1000)
    )
      await runWatch(service, watch.id);
  if (state.lifecycle.autoFoldClosedNotes)
    await foldTasks(
      service,
      state.tasks
        .filter(
          (task) =>
            task.ownerAgentId === main.agentId &&
            closed(task) &&
            task.closedAt &&
            service.now() - Date.parse(task.closedAt) >=
              state.lifecycle.foldClosedAfterHours * 3600000,
        )
        .map((task) => task.id),
      "ttl",
    );
  await service.mutate((draft) => {
    for (const task of draft.tasks)
      if (
        draft.lifecycle.staleWaitingSignal &&
        task.ownerAgentId === main.agentId &&
        ["needs_user", "planned"].includes(task.state) &&
        service.now() - Date.parse(task.updatedAt) >=
          draft.lifecycle.staleWaitingAfterHours * 3600000 &&
        !draft.signals.some(
          (item) =>
            item.kind === "stale" && item.taskId === task.id && item.createdAt >= task.updatedAt,
        )
      )
        draft.signals.push({
          id: randomUUID(),
          kind: "stale",
          title: task.title,
          detail: "任务长期等待用户，未自动恢复",
          taskId: task.id,
          createdAt: service.stamp(),
        });
  });
  await deliverSignals(service);
  const thresholds = await metrics(service);
  if (thresholds?.handoff && state.lifecycle.autoProposeHandoff)
    await propose(service, {
      type: "handoff.propose",
      reason: "生命周期指标达到交接阈值，请用户确认",
    });
  else if (thresholds?.tidy && state.lifecycle.autoMaintenance) await maintenance(service, "auto");
}
async function deliverSignals(service: CompanionService) {
  const state = await service.snapshot();
  if (!state.mainAgentId) return;
  for (const signal of state.signals) {
    if (
      signal.deliveredAt ||
      !["review", "needs_user", "watch_fired", "stale"].includes(signal.kind)
    )
      continue;
    await service.paseo.agents
      .ref(state.mainAgentId)
      .send(
        `工作信号：${signal.title}\n${signal.detail}\n请查询 companion_status 再协调。用户停止的任务不得自动恢复；待确认草稿不得自动外发。`,
        { messageId: signal.id, activeTurnBehavior: "queue" },
      );
    await service.mutate((draft) => {
      draft.signals.find((item) => item.id === signal.id)!.deliveredAt = service.stamp();
    });
  }
}

async function recoverHandoffs(service: CompanionService, state: CompanionState) {
  for (const handoff of state.handoffs)
    if (
      handoff.confirmedAt &&
      (["preparing", "transferring", "failed"].includes(handoff.state) ||
        (handoff.state === "completed" &&
          (handoff.retirement !== "archived" ||
            ["pending", "failed"].includes(handoff.briefing.state))))
    ) {
      try {
        await transfer(service, handoff.id);
      } catch (error) {
        await auditRecovery(service, handoff.id, "handoff", "failed", String(error));
      }
    }
}

async function recoverDispatches(service: CompanionService, state: CompanionState) {
  for (const task of state.tasks)
    if (
      task.ownerAgentId === state.mainAgentId &&
      task.dispatch?.state === "prepared" &&
      !task.pausedAt
    ) {
      try {
        await dispatchTask(service, task.id);
        await auditRecovery(
          service,
          task.id,
          task.dispatch.key,
          "replayed",
          "Prepared native dispatch replayed with stable message ID",
        );
      } catch (error) {
        await service.signal("dispatch_recovery", "派发恢复失败", String(error), task.id);
      }
    }
  for (const chat of state.sideChats)
    if (chat.dispatch && chat.ownerAgentId === state.mainAgentId) {
      try {
        await dispatchChat(service, chat.id);
      } catch (error) {
        await service.signal("chat_recovery", "侧聊恢复失败", String(error));
      }
    }
}

async function recoverDrafts(service: CompanionService, state: CompanionState) {
  for (const draft of state.drafts)
    if (draft.state === "sending" && draft.ownerAgentId === state.mainAgentId) {
      if (draft.channel === "agent_message" && draft.confirmedAt) {
        try {
          await service.deliverDraft(draft);
          await service.mutate((current) => {
            const item = current.drafts.find((candidate) => candidate.id === draft.id)!;
            item.state = "sent";
            item.sentAt = service.stamp();
          });
        } catch (error) {
          await service.mutate((current) => {
            const item = current.drafts.find((candidate) => candidate.id === draft.id)!;
            item.state = "failed";
            item.lastError = String(error);
          });
        }
      } else
        await service.mutate((current) => {
          current.drafts.find((candidate) => candidate.id === draft.id)!.state = "uncertain";
        });
    }
}

async function recoverMaintenance(service: CompanionService) {
  for (const item of (await service.snapshot()).maintenance) {
    if (item.state !== "running") continue;
    const agent = service.paseo.agents.ref(item.agentId);
    try {
      const native = await agent.refresh();
      const queue = await agent.queue.list();
      if (native?.agent.activeTurn || native?.agent.status === "running" || queue.items.length)
        continue;
      await service.mutate((draft) => {
        const current = draft.maintenance.find((run) => run.id === item.id)!;
        if (current.state !== "running") return;
        current.state = "interrupted";
        current.completedAt = service.stamp();
        current.error = "插件重启，未自动重发维护指令";
      });
      await auditRecovery(
        service,
        item.id,
        item.id,
        "deferred",
        "Maintenance stopped without matched terminal evidence; not resent",
      );
    } catch (error) {
      await auditRecovery(service, item.id, item.id, "failed", String(error));
    }
  }
}

export async function recover(service: CompanionService) {
  await reconstructTurns(service);
  await recoverHandoffs(service, await service.snapshot());
  await recoverDispatches(service, await service.snapshot());
  await recoverDrafts(service, await service.snapshot());
  await recoverMaintenance(service);
  await reconstructTurns(service);
}
