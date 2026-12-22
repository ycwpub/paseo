import type { BoundCreateAgentCommand } from "../../../agent/create-agent/create.js";
import type { AgentManager } from "../../../agent/agent-manager.js";
import type { LarkUserMode } from "@getpaseo/protocol/channel/lark/user-identity";
import type { PersonalAgentInput } from "./runtime.js";
import { LarkUserError } from "./errors.js";
import { larkSubstituteSessionTitle } from "../lark-substitute-session-title.js";
import {
  modelScenarioAgentMatches,
  modelScenarioProviderOptions,
  type ModelScenario,
  type ModelScenarioExecutionParameters,
} from "@getpaseo/protocol/model-scenarios";

interface Target extends ModelScenarioExecutionParameters {
  provider: string;
  cwd: string;
  workspaceId: string | null;
  projectId?: string | null;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  initialPrompt: string;
  labels: Record<string, string>;
}
function routesModels(target: LarkUserMode["target"]) {
  return Boolean(target.modelScenarioId || target.models?.length);
}
export function personalAgentRunner(options: {
  createAgent: BoundCreateAgentCommand;
  manager: AgentManager;
  resolve: (mode: LarkUserMode, prompt: string, labels: Record<string, string>) => Target | null;
  getModelScenarios?: () => readonly ModelScenario[];
}) {
  return async (input: PersonalAgentInput) => {
    const labels = {
      channel: "lark",
      "lark.identityType": "user",
      "lark.userAccountId": input.task.accountId,
      "lark.userModeId": input.mode.id,
      "lark.chatId": input.task.message.chatId,
    };
    const target = options.resolve(input.mode, input.prompt, labels);
    if (!target) throw new LarkUserError("Agent 或 Project 配置不可用，请检查替身配置。");
    let agentId = input.agentId;
    if (agentId && routesModels(input.mode.target)) {
      const agent = options.manager.getAgent(agentId);
      if (
        !agent ||
        !modelScenarioAgentMatches(input.mode.target, options.getModelScenarios?.() ?? [], agent)
      )
        agentId = null;
    }
    if (agentId) await options.manager.setLabels(agentId, target.labels);
    if (!agentId) {
      const title = input.classification
        ? `规则判定：${input.mode.name}`
        : larkSubstituteSessionTitle({
            messageText: input.task.message.content,
            chatName: input.task.message.chatName,
            senderName: input.task.message.senderName,
            modeName: input.mode.name,
            triggerPrefix: input.mode.triggerPrefix,
          });
      const { snapshot, initialPromptError } = await options.createAgent({
        kind: "mcp",
        provider: target.provider,
        title,
        workspaceTitle: title,
        cwd: target.cwd,
        workspaceId: target.workspaceId ?? undefined,
        projectId: target.projectId ?? undefined,
        config: {
          title,
          ...(target.model ? { model: target.model } : {}),
          ...(target.modeId ? { modeId: target.modeId } : {}),
          ...(target.thinkingOptionId ? { thinkingOptionId: target.thinkingOptionId } : {}),
          providerOptions: modelScenarioProviderOptions(target),
          systemPrompt: "你是个人身份替身，只生成回答草稿。不要调用消息工具发送回复。",
        },
        labels: target.labels,
        background: false,
        notifyOnFinish: false,
        promptFailure: "throw",
      });
      if (initialPromptError) throw new LarkUserError("Agent 启动失败，请检查配置后重试。");
      agentId = snapshot.id;
    }
    await input.onAgent?.(agentId);
    try {
      const result = await options.manager.runAgent(agentId, target.initialPrompt);
      if (result.canceled) throw new LarkUserError("Agent 已取消，可手动重试。");
      return { agentId, text: result.finalText };
    } finally {
      if (input.classification) await options.manager.archiveAgent(agentId).catch(() => undefined);
    }
  };
}
