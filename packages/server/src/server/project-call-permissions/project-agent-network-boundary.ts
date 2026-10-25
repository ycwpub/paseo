import type { ProjectNetworkEnforcer } from "./project-network-enforcer.js";

// The launch-context factory runs for create, resume, import and reload alike.
export async function prepareProjectAgentNetworkEnvironment(input: {
  platform?: NodeJS.Platform;
  workspaceId?: string;
  enforcer: Pick<ProjectNetworkEnforcer, "prepareScopedExecutionEnvironment">;
}): Promise<Record<string, string>> {
  if ((input.platform ?? process.platform) !== "darwin") return {};
  const env = await input.enforcer.prepareScopedExecutionEnvironment({
    workspaceId: input.workspaceId,
    source: "agent_process",
  });
  return { ...env, ...(input.workspaceId ? { PASEO_WORKSPACE_ID: input.workspaceId } : {}) };
}
