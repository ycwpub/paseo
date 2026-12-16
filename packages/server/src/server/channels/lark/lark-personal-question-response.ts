import type { RespondToAgentPermissionParams } from "../../agent/permission-response.js";
import { startAgentRun } from "../../agent/agent-prompt.js";

export async function respondToLarkPersonalQuestion(
  params: RespondToAgentPermissionParams,
): Promise<void> {
  const { agentManager, agentId, requestId, response, logger } = params;
  const result = await agentManager.respondToPermission(agentId, requestId, response);
  if (result?.followUpPrompt) {
    logger.debug({ agentId, requestId }, "飞书问题回答需要继续执行任务");
    // 回答问题时保留提问轮次，继续执行由原生运行控制器处理。
    await startAgentRun(agentManager, agentId, result.followUpPrompt, logger, {
      replaceRunning: false,
    });
  }
}
