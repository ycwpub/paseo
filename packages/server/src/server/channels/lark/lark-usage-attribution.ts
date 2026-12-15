import type { LarkCommandExecution } from "@getpaseo/protocol/channel/lark/command-types";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import type { TurnInvocationAttribution } from "../../usage/agent-invocation-accounting.js";
import { commandIdentity } from "./lark-command-config.js";

function contextTask(context: LarkInvocationContext) {
  if (context.usageTask) return context.usageTask;
  if (context.personalTask)
    return {
      taskId: context.personalTask.taskId,
      taskType:
        context.personalTask.kind === "substitute"
          ? ("personal-agent" as const)
          : ("group-handler" as const),
    };
  if (context.personalCommandExecutionId)
    return { taskId: context.personalCommandExecutionId, taskType: "lark-command" as const };
  return undefined;
}
/** Shared by first dispatch, permissions and continuation; never derives a task from an Agent ID. */
export function larkUsageAttribution(context: LarkInvocationContext): TurnInvocationAttribution {
  return {
    source: "lark",
    invocationId: context.invocationId,
    ...(context.receivingBotId ? { botId: context.receivingBotId } : {}),
    userId: context.userId,
    chatId: context.chatId,
    threadId: context.threadId,
    messageId: context.messageId,
    ...contextTask(context),
  };
}
export function commandUsageAttribution(
  execution: LarkCommandExecution,
): TurnInvocationAttribution {
  const identity = commandIdentity(execution.configurationSnapshot);
  return {
    source: "lark",
    taskId: execution.id,
    taskType: "lark-command",
    taskName: execution.configurationSnapshot.name,
    ...(identity.type === "bot" ? { botId: identity.botId } : {}),
  };
}
export function optionalUsageTaskId(id: string | null | undefined) {
  return id ?? undefined;
}
export function personalUsageTask(
  taskId: string | undefined,
  store: {
    get(id: string): { configurationSnapshot?: { name?: string } | null } | null | undefined;
  },
) {
  if (!taskId) return {};
  return {
    usageTask: {
      taskId,
      taskType: "personal-agent" as const,
      taskName: store.get(taskId)?.configurationSnapshot?.name,
    },
  };
}
