import { randomUUID } from "node:crypto";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { PluginTurnOutcome } from "@getpaseo/plugin/server";
import type { PaseoAgentRefetchResult, PaseoAgent } from "@getpaseo/plugin/server";
import type { CompanionCommand, CompanionState, CompanionTask } from "../../shared/companion.js";
import type { CompanionService } from "./service.js";

export const closed = (task: CompanionTask) =>
  task.state === "accepted" || task.state === "cancelled";
export function taskById(state: CompanionState, id: string) {
  const task = state.tasks.find((item) => item.id === id);
  if (!task) throw new Error("任务不存在");
  return task;
}
export async function validCwd(raw: string) {
  let expanded = raw;
  if (raw === "~") expanded = homedir();
  else if (raw.startsWith("~/")) expanded = path.join(homedir(), raw.slice(2));
  if (!path.isAbsolute(expanded)) throw new Error("工作目录必须是绝对路径");
  if (!(await stat(expanded)).isDirectory()) throw new Error("工作目录不是文件夹");
  await access(expanded, constants.R_OK | constants.X_OK);
  return path.resolve(expanded);
}
export async function resolveRoute(
  service: CompanionService,
  input: { cwd?: string; inheritCwd?: boolean; profileId?: string; title: string },
) {
  const state = await service.snapshot();
  const main = service.main(state);
  const profiles = state.routing.profiles.filter((item) => item.enabled);
  const profile = input.profileId
    ? profiles.find((item) => item.id === input.profileId)
    : (profiles.find((item) => item.keywords.some((keyword) => input.title.includes(keyword))) ??
      profiles.find((item) => item.id === state.routing.defaultProfileId));
  if (input.profileId && !profile) throw new Error("路由档案不存在或已停用");
  const cwd = await validCwd(
    input.cwd ??
      (input.inheritCwd ? main.cwd : (profile?.cwd ?? state.routing.defaultSideCwd ?? homedir())),
  );
  const provider = profile?.provider ?? main.provider;
  if (!/^[^/]+\/.+/.test(provider)) throw new Error("路由 provider 必须使用 provider/model 格式");
  return { cwd, provider, profileId: profile?.id, thinkingOptionId: profile?.thinkingOptionId };
}
export async function providerSelection(service: CompanionService, agent: PaseoAgent) {
  const configured =
    agent.model ?? (typeof agent.options?.model === "string" ? agent.options.model : undefined);
  if (configured) return `${agent.provider}/${configured}`;
  const catalog = await service.paseo.providers.snapshot();
  const models = catalog.entries.find((item) => item.provider === agent.provider)?.models;
  const model =
    models?.find((item) => item.isDefault && item.isSelectable !== false) ??
    models?.find((item) => item.isSelectable !== false);
  if (!model) throw new Error("主 Agent 未提供模型且模型目录不可用，请先在原生会话选择模型");
  return `${agent.provider}/${model.id}`;
}
function finishRun(task: CompanionTask, service: CompanionService) {
  if (task.runStartedAt) {
    task.activeMs += Math.max(0, service.now() - Date.parse(task.runStartedAt));
    delete task.runStartedAt;
  }
  task.completedAt = service.stamp();
  task.updatedAt = service.stamp();
}
export async function pauseTask(service: CompanionService, id: string, reason: string) {
  await service.mutate((state) => {
    const task = taskById(state, id);
    if (closed(task)) return;
    finishRun(task, service);
    task.state = "needs_user";
    task.pausedAt = service.stamp();
    task.pauseText = reason;
    task.stopCount++;
    task.lastStopReason = "user_stopped";
    delete task.dispatch;
  });
}
export async function dispatchTask(service: CompanionService, id: string) {
  const task = taskById(await service.snapshot(), id);
  if (!task.dispatch || task.dispatch.state !== "prepared" || task.pausedAt || closed(task)) return;
  const route = await resolveRoute(service, task);
  const agent = task.dispatch.create
    ? await service.paseo.agents.create({
        agentId: task.agentId,
        idempotencyKey: `companion-task-${id}`,
        config: { provider: route.provider, thinkingOptionId: route.thinkingOptionId },
        cwd: route.cwd,
        parent: task.ownerAgentId,
        title: task.title,
        background: false,
        metadata: { "agent-dock-workbench.task": id },
      })
    : service.paseo.agents.ref(task.agentId!);
  await agent.send(task.dispatch.text, {
    messageId: task.dispatch.key,
    activeTurnBehavior: "queue",
  });
  await service.mutate((state) => {
    const current = taskById(state, id);
    if (current.dispatch?.key === task.dispatch!.key) {
      current.dispatch.state = "sent";
      const request = current.requests?.find((item) => item.messageId === task.dispatch!.key);
      if (request) request.acceptedAt = service.stamp();
    }
  });
}

async function adoptedRuntime(
  service: CompanionService,
  agentId: string,
  native: PaseoAgentRefetchResult,
) {
  const queued = (await service.paseo.agents.ref(agentId).queue.list()).items.length > 0;
  const busy = native.agent.status === "running" || !!native.agent.activeTurn || queued;
  const failed = native.agent.status === "error" || native.agent.attentionReason === "error";
  let state: CompanionTask["state"] = "review";
  if (busy) state = "running";
  else if (failed) state = "needs_user";
  return { state, busy, failed };
}

async function executePlanning(
  service: CompanionService,
  input: CompanionCommand,
  origin: "user" | "agent",
): Promise<boolean> {
  switch (input.type) {
    case "task.plan":
    case "task.adopt": {
      const state = await service.snapshot();
      const main = service.main(state);
      let native: PaseoAgentRefetchResult | null | undefined;
      if (input.type === "task.adopt") {
        if (
          input.agentId === main.agentId ||
          state.companions.some(
            (item) => item.agentId === input.agentId && item.state !== "aborted",
          ) ||
          state.tasks.some((item) => item.agentId === input.agentId) ||
          state.sideChats.some((item) => item.agentId === input.agentId)
        )
          throw new Error("Agent 已托管或是主 Agent");
        native = await service.paseo.agents.ref(input.agentId).refresh();
        if (!native || native.agent.archivedAt) throw new Error("Agent 不存在或已归档");
      }
      const route = native
        ? { cwd: native.agent.cwd, profileId: undefined }
        : await resolveRoute(service, input);
      const id = randomUUID();
      const runtime =
        native && input.type === "task.adopt"
          ? await adoptedRuntime(service, input.agentId, native)
          : undefined;
      if (input.type === "task.adopt")
        await service.paseo.agents
          .ref(input.agentId)
          .setMetadata({ "agent-dock-workbench.task": id });
      await service.mutate((draft) => {
        draft.tasks.push({
          id,
          ownerAgentId: main.agentId,
          title: input.title,
          notes: input.notes,
          doneWhen: input.doneWhen,
          state: runtime?.state ?? "planned",
          round: native ? 1 : 0,
          agentId: input.type === "task.adopt" ? input.agentId : undefined,
          cwd: route.cwd,
          inheritCwd: input.inheritCwd,
          profileId: route.profileId,
          adopted: input.type === "task.adopt",
          activeMs: 0,
          stopCount: 0,
          checks: [],
          createdAt: service.stamp(),
          updatedAt: service.stamp(),
          runStartedAt: runtime?.busy ? service.stamp() : undefined,
          observedTurnId: native?.agent.activeTurn?.turnId,
          lastStopReason: runtime?.failed ? "failed" : undefined,
        });
      });
      return true;
    }
    case "task.start": {
      await service.mutate((state) => {
        const task = taskById(state, input.taskId);
        if (task.ownerAgentId !== service.main(state).agentId)
          throw new Error("请先恢复任务所属的主 Agent");
        if (task.pausedAt && !(input.consent && origin === "user"))
          throw new Error("用户停止后必须明确同意恢复");
        if (!["planned", "needs_user"].includes(task.state))
          throw new Error("仅计划或等待用户任务可以开工");
        if (task.releasedAgentId) throw new Error("已释放任务请重新托管");
        const create = !task.agentId;
        task.agentId ??= randomUUID();
        task.round++;
        task.state = "running";
        task.startedAt ??= service.stamp();
        task.runStartedAt = service.stamp();
        task.updatedAt = service.stamp();
        if (task.pausedAt) {
          task.resumedAt = service.stamp();
          delete task.pausedAt;
          delete task.pauseText;
        }
        delete task.completedAt;
        task.checks = [];
        task.dispatch = {
          key: randomUUID(),
          state: "prepared",
          create,
          text: `任务：${task.title}\n${task.notes}\n验收条件：${task.doneWhen.join("；")}\n请完成后提交可核验的证据，不得自行验收。`,
        };
        (task.requests ??= []).push({
          round: task.round,
          messageId: task.dispatch.key,
          original: { title: task.title, notes: task.notes, doneWhen: [...task.doneWhen] },
          sentPrompt: task.dispatch.text,
        });
      });
      try {
        await dispatchTask(service, input.taskId);
      } catch (error) {
        await service.signal(
          "dispatch_failed",
          "任务派发失败，可恢复重试",
          String(error),
          input.taskId,
        );
        throw error;
      }
      return true;
    }
    default:
      return false;
  }
}
async function executeReview(
  service: CompanionService,
  input: CompanionCommand,
  origin: "user" | "agent",
) {
  switch (input.type) {
    case "task.review": {
      await service.mutate((state) => {
        const task = taskById(state, input.taskId);
        if (!["review", "needs_user", "planned"].includes(task.state))
          throw new Error("任务当前不可验收");
        if (input.verdict === "accepted") {
          if (task.state !== "review" || !task.agentId) throw new Error("尚未执行或未提交验收");
          if (
            task.doneWhen.some(
              (criterion) =>
                input.checks.filter(
                  (check) => check.criterion === criterion && check.met && check.evidence?.trim(),
                ).length !== 1,
            ) ||
            input.checks.some((check) => !task.doneWhen.includes(check.criterion))
          )
            throw new Error("每个验收条件必须有唯一的通过检查和证据");
        }
        if (task.pausedAt && input.verdict === "rework")
          throw new Error("用户停止后需要用户明确同意恢复");
        task.state = input.verdict === "rework" ? "planned" : input.verdict;
        if (input.verdict === "rework")
          task.notes = [task.notes, input.note].filter(Boolean).join("\n");
        task.checks = input.checks;
        task.updatedAt = service.stamp();
        if (closed(task)) task.closedAt = service.stamp();
        state.reviews.push({
          id: randomUUID(),
          taskId: task.id,
          verdict: task.state,
          checks: input.checks,
          note: input.note,
          createdAt: service.stamp(),
        });
      });
      return true;
    }
    case "task.reopen": {
      await service.mutate((state) => {
        const task = taskById(state, input.taskId);
        if (!closed(task)) throw new Error("只有已关闭任务可以重开");
        if (task.pausedAt && !(input.consent && origin === "user"))
          throw new Error("用户停止后必须明确同意恢复");
        if (task.releasedAgentId) throw new Error("已释放任务请重新托管");
        task.state = "planned";
        task.checks = [];
        delete task.closedAt;
        delete task.archivedAt;
        delete task.archiveBatchId;
        if (task.pausedAt) {
          task.resumedAt = service.stamp();
          delete task.pausedAt;
          delete task.pauseText;
        }
        task.updatedAt = service.stamp();
      });
      return true;
    }
    default:
      return false;
  }
}
export async function executeTasks(
  service: CompanionService,
  input: CompanionCommand,
  origin: "user" | "agent",
): Promise<boolean> {
  if (await executePlanning(service, input, origin)) return true;
  if (await executeReview(service, input, origin)) return true;
  switch (input.type) {
    case "task.stop": {
      if (origin !== "user") throw new Error("停止必须由用户发起");
      const task = taskById(await service.snapshot(), input.taskId);
      await pauseTask(service, task.id, input.reason);
      // The SDK has no cancel method. Reload is its documented native interruption operation.
      if (task.agentId) await service.paseo.agents.ref(task.agentId).reload();
      return true;
    }
    case "task.release": {
      const task = taskById(await service.snapshot(), input.taskId);
      if (task.agentId) {
        await service.paseo.agents
          .ref(task.agentId)
          .setMetadata({ "agent-dock-workbench.task": null });
        await service.paseo.agents.ref(task.agentId).detach();
      }
      await service.mutate((state) => {
        const current = taskById(state, task.id);
        finishRun(current, service);
        current.releasedAgentId = current.agentId;
        delete current.agentId;
        delete current.dispatch;
        current.state = "cancelled";
        current.closedAt = service.stamp();
      });
      return true;
    }
    case "task.archive":
      await foldTasks(service, [input.taskId], "manual");
      return true;
    case "task.restore":
      await service.mutate((state) => {
        const task = taskById(state, input.taskId);
        delete task.archivedAt;
        delete task.archiveBatchId;
        task.restoredAt = service.stamp();
      });
      return true;
    case "archive.undo":
      await service.mutate((state) => {
        const batch = state.archiveBatches.find((item) => item.id === input.batchId);
        if (!batch) throw new Error("归档批次不存在");
        for (const task of state.tasks)
          if (task.archiveBatchId === batch.id) {
            delete task.archivedAt;
            delete task.archiveBatchId;
            task.restoredAt = service.stamp();
          }
        batch.undoneAt = service.stamp();
      });
      return true;
    case "routing.set": {
      const ids = input.routing.profiles.map((item) => item.id);
      if (new Set(ids).size !== ids.length) throw new Error("路由档案 ID 重复");
      if (input.routing.defaultSideCwd) await validCwd(input.routing.defaultSideCwd);
      for (const profile of input.routing.profiles) if (profile.cwd) await validCwd(profile.cwd);
      await service.mutate((state) => {
        state.routing = input.routing;
      });
      return true;
    }
    case "chat.open": {
      const route = await resolveRoute(service, input);
      const main = service.main(await service.snapshot());
      const id = randomUUID();
      await service.mutate((state) => {
        state.sideChats.push({
          id,
          ownerAgentId: main.agentId,
          agentId: randomUUID(),
          title: input.title,
          cwd: route.cwd,
          provider: route.provider,
          thinkingOptionId: route.thinkingOptionId,
          profileId: route.profileId,
          createdAt: service.stamp(),
          dispatch: { key: id, text: input.text, create: true },
        });
      });
      await dispatchChat(service, id);
      return true;
    }
    case "chat.send": {
      const chat = (await service.snapshot()).sideChats.find((item) => item.id === input.chatId);
      if (!chat) throw new Error("侧聊不存在");
      if (chat.dispatch) throw new Error("侧聊上次发送尚未完成，请恢复后再发送");
      await service.mutate((state) => {
        state.sideChats.find((item) => item.id === chat.id)!.dispatch = {
          key: randomUUID(),
          text: input.text,
          create: false,
        };
      });
      await dispatchChat(service, chat.id);
      return true;
    }
    default:
      return false;
  }
}
export async function dispatchChat(service: CompanionService, id: string) {
  const chat = (await service.snapshot()).sideChats.find((item) => item.id === id);
  if (!chat?.dispatch) return;
  const agent = chat.dispatch.create
    ? await service.paseo.agents.create({
        agentId: chat.agentId,
        idempotencyKey: `companion-chat-${id}`,
        config: {
          provider: chat.provider ?? service.main(await service.snapshot()).provider,
          thinkingOptionId: chat.thinkingOptionId,
        },
        cwd: chat.cwd,
        parent: chat.ownerAgentId,
        title: chat.title,
        background: false,
        metadata: { "agent-dock-workbench.chat": id },
      })
    : service.paseo.agents.ref(chat.agentId);
  await agent.send(chat.dispatch.text, {
    messageId: chat.dispatch.key,
    activeTurnBehavior: "queue",
  });
  await service.mutate((state) => {
    const current = state.sideChats.find((item) => item.id === id)!;
    if (current.dispatch?.key === chat.dispatch!.key) delete current.dispatch;
  });
}
export async function foldTasks(
  service: CompanionService,
  ids: string[],
  source: "manual" | "maintenance" | "handoff" | "ttl",
) {
  await service.mutate((state) => {
    const tasks = ids.map((id) => taskById(state, id));
    if (tasks.some((task) => !closed(task))) throw new Error("只能归档已关闭任务");
    const eligible = tasks.filter(
      (task) => !task.archivedAt && (source === "manual" || !task.restoredAt),
    );
    if (!eligible.length) return;
    const id = randomUUID();
    state.archiveBatches.push({
      id,
      source,
      taskIds: eligible.map((task) => task.id),
      createdAt: service.stamp(),
    });
    for (const task of eligible) {
      task.archivedAt = service.stamp();
      task.archiveBatchId = id;
    }
  });
}
function recordSystemTurn(
  service: CompanionService,
  state: CompanionState,
  agentId: string,
  turnId: string | null,
  outcome: PluginTurnOutcome,
  messageId: string | null | undefined,
  summary: string | undefined,
) {
  const briefing = state.handoffs.find(
    (item) => item.toAgentId === agentId && item.briefing.messageId === messageId,
  );
  if (briefing) {
    briefing.briefing.state = outcome.kind === "completed" ? "completed" : "interrupted";
    briefing.briefing.completedAt = service.stamp();
    briefing.briefing.turnId = turnId ?? undefined;
    briefing.briefing.summary = summary;
    if (outcome.kind === "failed") briefing.briefing.error = outcome.error.message;
    if (outcome.kind === "canceled") briefing.briefing.error = outcome.reason;
  }
  const maintenance = state.maintenance.find(
    (item) =>
      item.agentId === agentId &&
      item.state === "running" &&
      (messageId === undefined || messageId === item.id),
  );
  if (maintenance) {
    maintenance.state = maintenanceOutcome(outcome);
    maintenance.completedAt = service.stamp();
    maintenance.summary = summary;
    if (outcome.kind === "failed") maintenance.error = outcome.error.message;
  }
  return !!briefing || !!maintenance;
}

function recordTaskTurn(
  service: CompanionService,
  state: CompanionState,
  agentId: string,
  outcome: PluginTurnOutcome,
) {
  const task = state.tasks.find((item) => item.agentId === agentId && item.state === "running");
  if (!task || task.pausedAt) return;
  finishRun(task, service);
  delete task.dispatch;
  delete task.observedTurnId;
  task.state = outcome.kind === "completed" ? "review" : "needs_user";
  if (outcome.kind === "canceled") {
    task.pausedAt = service.stamp();
    task.pauseText = outcome.reason;
    task.stopCount++;
    task.lastStopReason = "user_stopped";
  }
  if (outcome.kind === "failed") task.lastStopReason = "failed";
  state.signals.push({
    id: randomUUID(),
    kind: task.state,
    title: task.title,
    detail: outcomeDetail(outcome),
    taskId: task.id,
    createdAt: service.stamp(),
  });
}

function nativeTurnKey(
  agentId: string,
  turnId: string | null,
  messageId: string | null | undefined,
) {
  if (turnId) return `${agentId}:${turnId}`;
  if (messageId) return `${agentId}:message:${messageId}`;
}

export async function onTurn(
  service: CompanionService,
  agentId: string,
  turnId: string | null,
  outcome: PluginTurnOutcome,
  messageId?: string | null,
  summary?: string,
  reconstruction?: { subjectId: string; key: string; epoch: string; seq: number },
) {
  const current = await service.snapshot();
  const pendingTask = current.tasks.find(
    (task) => task.agentId === agentId && task.state === "running",
  );
  if (
    pendingTask &&
    (pendingTask.pausedAt ||
      (pendingTask.dispatch && messageId !== undefined && messageId !== pendingTask.dispatch.key) ||
      (!pendingTask.dispatch &&
        pendingTask.observedTurnId &&
        turnId !== pendingTask.observedTurnId))
  )
    return;
  if (
    current.mainAgentId !== agentId &&
    !current.tasks.some((task) => task.agentId === agentId) &&
    !current.handoffs.some(
      (handoff) => handoff.toAgentId === agentId && handoff.briefing.messageId === messageId,
    ) &&
    !current.maintenance.some((run) => run.agentId === agentId && run.state === "running")
  )
    return;
  await service.mutate((state) => {
    const key = nativeTurnKey(agentId, turnId, messageId);
    if (key && state.processedTurns.includes(key)) return;
    if (key) state.processedTurns.push(key);
    if (reconstruction)
      state.recoveryAudit.push({
        id: randomUUID(),
        ...reconstruction,
        action: "reconstructed",
        at: service.stamp(),
        turnId: turnId ?? undefined,
        detail: `Dispatch-matched native history observed: ${outcome.kind}; evidence still requires user review`,
      });
    if (!recordSystemTurn(service, state, agentId, turnId, outcome, messageId, summary)) {
      const main = state.companions.find(
        (item) => item.agentId === agentId && item.state === "active",
      );
      if (main && outcome.kind === "completed") main.rounds++;
    }
    recordTaskTurn(service, state, agentId, outcome);
  });
}
function maintenanceOutcome(outcome: PluginTurnOutcome) {
  if (outcome.kind === "completed") return "completed";
  if (outcome.kind === "failed") return "failed";
  return "interrupted";
}
function outcomeDetail(outcome: PluginTurnOutcome) {
  if (outcome.kind === "failed") return outcome.error.message;
  if (outcome.kind === "canceled") return outcome.reason;
  return "任务已提交，请逐项验收证据";
}
