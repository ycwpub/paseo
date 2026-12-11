import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { WecomApplicationOptions } from "@getpaseo/protocol/messages";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { AgentPermissionRequest, AgentTimelineItem } from "../../agent/agent-sdk-types.js";
import type { CreateAgentFromMcpInput } from "../../agent/create-agent/create.js";
import type { ProviderSnapshotManager } from "../../agent/provider-snapshot-manager.js";
import type { ProjectRegistry } from "../../workspace-registry.js";
import { lastAssistantMessageText } from "../../agent/assistant-message.js";
import { expandUserPath } from "../../path-utils.js";
import { resolveManagedProjectStorageRoot } from "../../project/project-storage-paths.js";
import type { WecomExecutionPort } from "./wecom-execution-port.js";

interface ExecutionHost {
  paseoHome: string;
  manager: Pick<
    AgentManager,
    "getAgent" | "getPendingPermissions" | "streamAgent" | "cancelAgentRun" | "respondToPermission"
  >;
  validateAgentConfiguration: ProviderSnapshotManager["validateAgentConfiguration"];
  getProject: ProjectRegistry["get"];
  getStoredAgent: AgentStorage["get"];
  ensureLoaded: (agentId: string) => Promise<unknown>;
  createAgent: (input: CreateAgentFromMcpInput) => Promise<{ snapshot: { id: string } }>;
}

function permissionDescription(request: AgentPermissionRequest): string {
  return request.description || request.title || request.name;
}

/** 企业微信执行入口使用 Paseo 原生 Agent、Project 和审批；凭据不进入 Agent。 */
export function createWecomPaseoExecution(host: ExecutionHost): WecomExecutionPort {
  async function validate(input: WecomApplicationOptions): Promise<WecomApplicationOptions> {
    const provider = input.provider?.trim();
    if (!provider) throw new Error("wecom_provider_required");
    let cwd = input.cwd?.trim();
    if (input.projectId) {
      const project = await host.getProject(input.projectId);
      if (!project || project.archivedAt) throw new Error("wecom_project_not_found");
      const directory =
        project.rootPath ?? resolveManagedProjectStorageRoot(host.paseoHome, input.projectId);
      if (cwd && path.resolve(expandUserPath(cwd)) !== path.resolve(directory))
        throw new Error("wecom_project_directory_mismatch");
      cwd = directory;
    }
    if (!cwd) throw new Error("wecom_project_required");
    cwd = path.resolve(expandUserPath(cwd));
    if (!(await stat(cwd).catch(() => null))?.isDirectory())
      throw new Error("wecom_project_directory_missing");
    const issues = await host.validateAgentConfiguration({
      provider,
      cwd,
      ...(input.model ? { model: input.model } : {}),
      ...(input.modeId ? { modeId: input.modeId } : {}),
      ...(input.thinkingOptionId ? { thinkingOptionId: input.thinkingOptionId } : {}),
    });
    if (issues.length) throw new Error("wecom_execution_configuration_invalid");
    return { ...input, provider, cwd };
  }

  return {
    validate,
    async create(options, identity) {
      if (!options.provider || !options.cwd) throw new Error("Agent 执行配置尚未验证");
      const result = await host.createAgent({
        kind: "mcp",
        provider: options.provider,
        title: options.name || "企业微信会话",
        cwd: options.cwd,
        projectId: options.projectId,
        config: {
          ...(options.model ? { model: options.model } : {}),
          ...(options.modeId ? { modeId: options.modeId } : {}),
          ...(options.thinkingOptionId ? { thinkingOptionId: options.thinkingOptionId } : {}),
        },
        notifyOnFinish: false,
        background: false,
        labels: {
          "wecom.bot_id": identity.botId,
          "wecom.user_id": identity.userId,
          "wecom.conversation_id": identity.conversationId,
          "wecom.chat_type": identity.chatType,
        },
      });
      return result.snapshot.id;
    },
    async exists(agentId) {
      const stored = await host.getStoredAgent(agentId);
      return stored ? !stored.archivedAt : Boolean(host.manager.getAgent(agentId));
    },
    async run(agentId, text, onPermission, signal) {
      if (signal.aborted) throw new Error("企业微信任务已取消");
      await host.ensureLoaded(agentId);
      if (signal.aborted) throw new Error("企业微信任务已取消");
      const current = host.manager.getAgent(agentId);
      if (!current) throw new Error("Agent 不存在");
      if (
        current.activeForegroundTurnId ||
        current.lifecycle === "running" ||
        host.manager.getPendingPermissions(agentId).length
      )
        throw new Error("Agent 执行中，请等待当前任务完成");

      const rows: Array<{ item: AgentTimelineItem; turnId?: string }> = [];
      let ownedTurnId: string | undefined;
      let onAbort!: () => void;
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => {
          // Only a turn ID observed in this exact iterator belongs to this request.
          if (ownedTurnId)
            void host.manager
              .cancelAgentRun(agentId, { expectedTurnId: ownedTurnId })
              .catch(() => {});
          reject(new Error("企业微信任务已取消"));
        };
      });
      void aborted.catch(() => {});
      signal.addEventListener("abort", onAbort, { once: true });
      const iterator = host.manager.streamAgent(agentId, text, {
        startupSignal: signal,
        clientMessageId: `wecom-${randomUUID()}`,
      });
      try {
        if (signal.aborted) onAbort();
        while (true) {
          const next = await Promise.race([iterator.next(), aborted]);
          if (next.done) break;
          const event = next.value;
          if ("turnId" in event && event.turnId) ownedTurnId = event.turnId;
          if (event.type === "timeline") rows.push({ item: event.item, turnId: event.turnId });
          if (event.type === "permission_requested") {
            await Promise.race([
              onPermission({
                id: event.request.id,
                description: permissionDescription(event.request),
              }),
              aborted,
            ]);
          }
          if (event.type === "turn_failed") throw new Error("Agent 执行失败");
          if (event.type === "turn_canceled") throw new Error("Agent 任务已取消");
        }
        return lastAssistantMessageText(rows) ?? "Agent 已完成，本轮没有文字回答";
      } catch (error) {
        if (ownedTurnId)
          await host.manager
            .cancelAgentRun(agentId, { expectedTurnId: ownedTurnId })
            .catch(() => {});
        throw error;
      } finally {
        signal.removeEventListener("abort", onAbort);
        void iterator.return(undefined).catch(() => {});
      }
    },
    async respond(agentId, requestId, decision) {
      if (!host.manager.getPendingPermissions(agentId).some((request) => request.id === requestId))
        throw new Error("审批请求已完成或不存在");
      await host.manager.respondToPermission(agentId, requestId, {
        behavior: decision,
        ...(decision === "deny" ? { message: "企业微信用户拒绝了本次操作" } : {}),
      });
    },
  };
}
