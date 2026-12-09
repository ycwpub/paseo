import type { ProjectRegistry, WorkspaceRegistry } from "../workspace-registry.js";
import type { DaemonTerminalManager } from "../../terminal/worker-terminal-manager.js";
import { runProjectActivity } from "./project-lifecycle-service.js";

export async function runProjectWorkspaceLaunch<T>(
  projects: ProjectRegistry,
  workspaces: WorkspaceRegistry,
  workspaceId: string,
  launch: () => Promise<T>,
): Promise<T> {
  const workspace = await workspaces.get(workspaceId);
  if (!workspace) throw new Error(`Workspace 不存在: ${workspaceId}`);
  return runProjectActivity(projects, workspace.projectId, async () => {
    const current = await workspaces.get(workspaceId);
    if (!current || current.archivedAt || current.projectId !== workspace.projectId) {
      throw new Error(`Workspace 不可启动: ${workspaceId}`);
    }
    return launch();
  });
}

export function withProjectTerminalAdmission(
  manager: DaemonTerminalManager,
  registries: () => { projects: ProjectRegistry; workspaces: WorkspaceRegistry },
): DaemonTerminalManager {
  return {
    ...manager,
    createTerminal: (options) => {
      const { projects, workspaces } = registries();
      return runProjectWorkspaceLaunch(projects, workspaces, options.workspaceId, () =>
        manager.createTerminal(options),
      );
    },
  };
}
