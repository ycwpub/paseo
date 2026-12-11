import type { BoundCreateAgentCommand } from "../../../agent/create-agent/create.js";
import type { AgentManager } from "../../../agent/agent-manager.js";
import type { LarkUserMode } from "@getpaseo/protocol/channel/lark/user-identity";
import type { PersonalAgentInput } from "./runtime.js";
import { LarkUserError } from "./errors.js";

interface Target {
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
export function personalAgentRunner(options: {
  createAgent: BoundCreateAgentCommand;
  manager: AgentManager;
  resolve: (mode: LarkUserMode, prompt: string, labels: Record<string, string>) => Target | null;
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
    if (!agentId) {
      const title = `${input.classification ? "规则判定" : "个人替身"}：${input.mode.name}`;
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
