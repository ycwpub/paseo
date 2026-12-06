import type { WorkspaceRegistry } from "../../workspace-registry.js";
import type { WorkspaceArchiveOperations } from "../../workspace-archive-operations.js";
import type { WorkspaceActivityOperations } from "../../workspace-activity-operations.js";
import { resolveWorkspaceBackingPath } from "../../workspace-archive-service.js";
import type { LarkTaskWorkspaceArchiveHost } from "./lark-task-workspace-archive.js";

export function createLarkTaskWorkspaceArchiveHost(input: {
  workspaceRegistry: WorkspaceRegistry;
  workspaceArchiveOperations: WorkspaceArchiveOperations;
  workspaceActivityOperations: WorkspaceActivityOperations;
  paseoHome: string;
  paseoWorktreesBaseRoot?: string;
  listLiveAgents: LarkTaskWorkspaceArchiveHost["listLiveAgents"];
  listStoredAgents: LarkTaskWorkspaceArchiveHost["listStoredAgents"];
  hasResources: LarkTaskWorkspaceArchiveHost["hasResources"];
  /** Called with the shared checkout lock already held. */
  archiveWorkspace: LarkTaskWorkspaceArchiveHost["archiveWorkspace"];
}): LarkTaskWorkspaceArchiveHost {
  const { workspaceRegistry, workspaceArchiveOperations, workspaceActivityOperations } = input;
  return {
    getWorkspace: (workspaceId) => workspaceRegistry.get(workspaceId),
    listLiveAgents: input.listLiveAgents,
    listStoredAgents: input.listStoredAgents,
    hasResources: input.hasResources,
    archiveWorkspace: input.archiveWorkspace,
    withArchiveGuard: async (workspaceId, run) => {
      const workspace = await workspaceRegistry.get(workspaceId);
      if (!workspace || workspace.archivedAt || workspace.kind !== "directory") return;
      const checkoutPath = await resolveWorkspaceBackingPath(workspace, input);
      await workspaceArchiveOperations.withCheckout(checkoutPath, async () => {
        // A manual archive which ran ahead of us must never be undone by this policy.
        const before = await workspaceRegistry.get(workspaceId);
        if (!before || before.archivedAt || before.kind !== "directory") return;
        await workspaceActivityOperations.autoArchive(workspaceId, run, async () => {
          // Late activity waits for recovery and publication. Completed task Agents remain archived.
          await workspaceRegistry.update(workspaceId, (current) =>
            current.archivedAt
              ? { ...current, archivedAt: null, updatedAt: new Date().toISOString() }
              : current,
          );
        });
      });
    },
  };
}
