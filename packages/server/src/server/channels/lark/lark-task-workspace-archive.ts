import type { Logger } from "pino";

export interface LarkTaskWorkspaceArchiveHost {
  getWorkspace(workspaceId: string): Promise<{
    archivedAt: string | null;
    pinnedAt: string | null;
    kind: string;
  } | null>;
  listLiveAgents(): Array<{ id: string; workspaceId?: string }>;
  listStoredAgents(workspaceId: string): Promise<Array<{ id: string }>>;
  hasResources(workspaceId: string): Promise<boolean>;
  archiveWorkspace(workspaceId: string, signal?: AbortSignal): Promise<unknown>;
  withArchiveGuard?(
    workspaceId: string,
    run: (signal?: AbortSignal) => Promise<void>,
  ): Promise<void>;
}

export async function archiveLarkTaskWorkspace(input: {
  agentId: string;
  createdWorkspaceId: string | null;
  host?: LarkTaskWorkspaceArchiveHost;
  logger: Logger;
  revalidate?: () => Promise<boolean>;
}): Promise<void> {
  const { createdWorkspaceId: workspaceId, host, agentId } = input;
  if (!workspaceId || !host) return;
  try {
    const run = async (signal?: AbortSignal) => {
      const workspace = await host.getWorkspace(workspaceId);
      // Group tasks create directory workspaces. Never extend this policy to worktree deletion.
      if (
        !workspace ||
        workspace.archivedAt ||
        workspace.pinnedAt ||
        workspace.kind !== "directory"
      )
        return;
      const records = await host.listStoredAgents(workspaceId);
      if (records.some((agent) => agent.id !== agentId)) return;
      if (
        host
          .listLiveAgents()
          .some((agent) => agent.workspaceId === workspaceId && agent.id !== agentId)
      )
        return;
      if (await host.hasResources(workspaceId)) return;
      // Check live membership again after resource enumeration, before starting teardown.
      if (
        host
          .listLiveAgents()
          .some((agent) => agent.workspaceId === workspaceId && agent.id !== agentId)
      )
        return;
      // Imports may publish a stored-only member without opening a live runtime.
      const currentRecords = await host.listStoredAgents(workspaceId);
      if (currentRecords.some((agent) => agent.id !== agentId)) return;
      const current = await host.getWorkspace(workspaceId);
      if (!current || current.archivedAt || current.pinnedAt || current.kind !== "directory")
        return;
      if (signal?.aborted) return;
      if (input.revalidate && !(await input.revalidate())) return;
      await host.archiveWorkspace(workspaceId, signal);
    };
    if (host.withArchiveGuard) await host.withArchiveGuard(workspaceId, run);
    else await run();
  } catch (error) {
    input.logger.warn(
      { err: error, workspaceId, agentId },
      "Failed to auto-archive Lark task workspace",
    );
  }
}
