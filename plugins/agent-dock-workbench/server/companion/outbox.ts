import { randomUUID } from "node:crypto";
import { execCommand } from "@getpaseo/plugin/server";
import type { CompanionCommand, CompanionDraft, CompanionWatch } from "../../shared/companion.js";
import type { CompanionService } from "./service.js";
import { taskById, validCwd } from "./tasks.js";

export interface WatchResult {
  exitCode: number | null;
  output: string;
}
export async function runCondition(
  watch: CompanionWatch,
  signal: AbortSignal,
): Promise<WatchResult> {
  try {
    const result = await execCommand("/bin/sh", ["-c", watch.command], {
      cwd: watch.cwd,
      timeout: watch.timeoutSeconds * 1000,
      maxBuffer: 256 * 1024,
      signal,
    });
    return { exitCode: 0, output: `${result.stdout}${result.stderr}`.slice(0, 8192) };
  } catch (error) {
    const result = error as { code?: unknown; stdout?: string; stderr?: string; message?: string };
    return {
      exitCode: typeof result.code === "number" ? result.code : null,
      output: `${result.stdout ?? ""}${result.stderr ?? result.message ?? String(error)}`.slice(
        0,
        8192,
      ),
    };
  }
}

export async function deliverDraft(service: CompanionService, draft: CompanionDraft) {
  if (draft.channel === "agent_message") {
    const agent = service.paseo.agents.ref(draft.target);
    const snapshot = await agent.refresh();
    if (!snapshot || snapshot.agent.archivedAt) throw new Error("目标 Agent 不存在或已归档");
    await agent.send(draft.body, { messageId: draft.idempotencyKey, activeTurnBehavior: "queue" });
    return;
  }
  if (draft.channel === "github_comment") {
    const match = /^github:([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)#([1-9][0-9]*)$/.exec(draft.target);
    if (!match) throw new Error("GitHub 目标应为 github:owner/repo#123");
    const [, owner, repo, number] = match;
    // GitHub has no idempotent comment-create key; failures remain uncertain, never auto-retry.
    await execCommand(
      "gh",
      [
        "api",
        `repos/${owner}/${repo}/issues/${number}/comments`,
        "--method",
        "POST",
        "--field",
        `body=${draft.body}`,
      ],
      { timeout: 30000, signal: service.abort.signal },
    );
    return;
  }
  if (!service.native) throw new Error("原生飞书草稿通道不可用");
  service.abort.signal.throwIfAborted();
  await service.native.sendLarkDraft({
    ownerAgentId: draft.ownerAgentId,
    ...draft.payload,
    chat: draft.payload?.chat ?? draft.target,
    text: draft.body,
    idempotencyKey: draft.idempotencyKey,
  });
}
export async function runWatch(service: CompanionService, id: string) {
  const state = await service.snapshot();
  const watch = state.watches.find((candidate) => candidate.id === id);
  if (!watch) throw new Error("条件观察不存在");
  if (watch.state !== "active" || service.runningWatches.has(id)) return;
  if (watch.expiresAt && Date.parse(watch.expiresAt) <= service.now()) {
    await service.mutate((draft) => {
      draft.watches.find((candidate) => candidate.id === id)!.state = "expired";
    });
    return;
  }
  if (watch.lastRunAt && service.now() - Date.parse(watch.lastRunAt) < watch.intervalSeconds * 1000)
    return;
  if (
    watch.lastFireAt &&
    service.now() - Date.parse(watch.lastFireAt) < watch.cooldownSeconds * 1000
  )
    return;
  service.runningWatches.add(id);
  try {
    const result = await service.runCondition(watch, service.abort.signal);
    await service.mutate((draft) => {
      const current = draft.watches.find((candidate) => candidate.id === id)!;
      current.lastRunAt = service.stamp();
      current.lastExitCode = result.exitCode;
      current.lastOutput = result.output.slice(0, 8192);
      if (current.state !== "active") return;
      if (result.exitCode === 0) {
        current.fireCount++;
        current.failCount = 0;
        current.lastFireAt = service.stamp();
        if (current.mode === "once") current.state = "fired";
        draft.signals.push({
          id: randomUUID(),
          kind: "watch_fired",
          title: current.name,
          detail: current.lastOutput,
          createdAt: service.stamp(),
        });
      } else if (result.exitCode === 1) current.failCount = 0;
      else {
        current.failCount++;
        if (current.failCount === 3)
          draft.signals.push({
            id: randomUUID(),
            kind: "watch_failed",
            title: current.name,
            detail: current.lastOutput,
            createdAt: service.stamp(),
          });
      }
    });
  } finally {
    service.runningWatches.delete(id);
  }
}
export async function executeOutbox(
  service: CompanionService,
  input: CompanionCommand,
  origin: "user" | "agent",
): Promise<boolean> {
  if (await executeDrafts(service, input, origin)) return true;
  switch (input.type) {
    case "watch.create": {
      if (!input.confirmed || origin !== "user") throw new Error("条件命令需要用户确认后才能执行");
      const cwd = await validCwd(input.cwd);
      const main = service.main(await service.snapshot());
      await service.mutate((state) => {
        state.watches.push({
          ...input,
          cwd,
          id: randomUUID(),
          ownerAgentId: main.agentId,
          state: "active",
          createdAt: service.stamp(),
          fireCount: 0,
          failCount: 0,
        });
      });
      return true;
    }
    case "watch.state":
      await service.mutate((state) => {
        const watch = state.watches.find((candidate) => candidate.id === input.watchId);
        if (!watch) throw new Error("条件观察不存在");
        watch.state = input.state;
      });
      return true;
    case "watch.run":
      await runWatch(service, input.watchId);
      return true;
    case "permission.respond": {
      if (!input.confirmed || origin !== "user") throw new Error("权限操作必须由用户确认");
      const state = await service.snapshot();
      if (
        state.mainAgentId !== input.agentId &&
        !state.tasks.some((item) => item.agentId === input.agentId) &&
        !state.sideChats.some((item) => item.agentId === input.agentId)
      )
        throw new Error("目标 Agent 不属于此 companion");
      await service.paseo.agents.ref(input.agentId).respondToPermission({
        requestId: input.requestId,
        response: { behavior: input.decision },
      });
      return true;
    }
    default:
      return false;
  }
}
async function executeDrafts(
  service: CompanionService,
  input: CompanionCommand,
  origin: "user" | "agent",
) {
  switch (input.type) {
    case "draft.create": {
      const state = await service.snapshot();
      const main = service.main(state);
      if (input.taskId) taskById(state, input.taskId);
      await service.mutate((draft) => {
        draft.drafts.push({
          ...input,
          id: randomUUID(),
          ownerAgentId: main.agentId,
          state: "pending",
          idempotencyKey: randomUUID(),
          attempts: 0,
          createdAt: service.stamp(),
        });
      });
      return true;
    }
    case "draft.discard":
      await service.mutate((state) => {
        const draft = state.drafts.find((candidate) => candidate.id === input.draftId);
        if (!draft) throw new Error("草稿不存在");
        if (draft.state === "sent" || draft.state === "sending")
          throw new Error("已发送或正在发送的草稿不能丢弃");
        draft.state = "discarded";
      });
      return true;
    case "draft.send": {
      if (!input.confirmed || origin !== "user") throw new Error("外发草稿必须经用户明确确认");
      const state = await service.snapshot();
      const draft = state.drafts.find((candidate) => candidate.id === input.draftId);
      if (!draft) throw new Error("草稿不存在");
      if (draft.state === "sent") return true;
      if (draft.state === "discarded" || draft.state === "sending")
        throw new Error("草稿当前不可发送");
      if (draft.state === "uncertain" && !input.retryUncertain)
        throw new Error("上次发送结果不确定，请核对目标后确认重试，可能重复发送");
      await service.mutate((current) => {
        const saved = current.drafts.find((candidate) => candidate.id === draft.id)!;
        saved.state = "sending";
        saved.attempts++;
        saved.confirmedAt = service.stamp();
        delete saved.lastError;
      });
      try {
        await service.deliverDraft(draft);
        await service.mutate((current) => {
          const saved = current.drafts.find((candidate) => candidate.id === draft.id)!;
          saved.state = "sent";
          saved.sentAt = service.stamp();
        });
      } catch (error) {
        await service.mutate((current) => {
          const saved = current.drafts.find((candidate) => candidate.id === draft.id)!;
          saved.state = draft.channel === "agent_message" ? "failed" : "uncertain";
          saved.lastError = String(error);
        });
        throw error;
      }
      return true;
    }
    default:
      return false;
  }
}
