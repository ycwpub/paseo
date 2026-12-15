import type { ManagedAgent } from "../agent/agent-manager.js";
import type { TurnInvocationAttribution } from "./agent-invocation-accounting.js";
import type { InvocationAttribution } from "./invocation-ledger.js";

export type UsageScopeMetadata = Pick<
  InvocationAttribution,
  "projectId" | "projectName" | "botName"
>;
export type ResolveUsageScopeMetadata = (
  agent: ManagedAgent,
  context?: TurnInvocationAttribution,
) => Promise<UsageScopeMetadata>;

/** Freeze only formal identities; a Lark turn without a business record is unknown, not the Agent task. */
export function taskAttribution(agent: ManagedAgent, context?: TurnInvocationAttribution) {
  if (context?.taskId && context.taskType)
    return {
      taskId: context.taskId,
      taskType: context.taskType,
      ...(context.taskName ? { taskName: context.taskName.slice(0, 512) } : {}),
    };
  if (context?.source === "lark") return {};
  return {
    taskId: agent.id,
    taskType: "agent" as const,
    ...(agent.config?.title ? { taskName: agent.config.title.slice(0, 512) } : {}),
  };
}
