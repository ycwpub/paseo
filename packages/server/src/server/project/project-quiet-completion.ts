import path from "node:path";
import type { Logger } from "pino";
import {
  readProjectConfigForProject,
  subscribeProjectQuietCompletionChanges,
} from "./project-config-storage.js";
import type { ProjectRegistry, WorkspaceRegistry } from "../workspace-registry.js";

/**
 * Resolves Project-level quietCompletion without blocking Agent attention paths.
 * The cache is kept in sync with workspace/project registries and Project config writes.
 */
export class ProjectQuietCompletionResolver {
  private readonly workspaceProjects = new Map<string, string>();
  private readonly workspaceCwds = new Map<string, string>();
  private readonly workspacesByCwd = new Map<string, string>();
  private readonly quietProjects = new Set<string>();
  private initialized = false;

  constructor(
    private readonly input: {
      paseoHome: string;
      projects: Pick<ProjectRegistry, "get" | "list"> & {
        subscribeToMutations?: ProjectRegistry["subscribeToMutations"];
      };
      workspaces: Pick<WorkspaceRegistry, "get" | "listAll"> & {
        subscribeToMutations?: WorkspaceRegistry["subscribeToMutations"];
      };
      logger?: Logger;
    },
  ) {}

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const [workspaces, projects] = await Promise.all([
      this.input.workspaces.listAll(),
      this.input.projects.list(),
    ]);
    for (const workspace of workspaces) {
      this.trackWorkspace(workspace.workspaceId, workspace.cwd, workspace.projectId);
    }
    await Promise.all(projects.map((project) => this.refreshProject(project.projectId)));
    this.input.workspaces.subscribeToMutations?.(({ workspaceId, workspace }) => {
      if (workspace && !workspace.archivedAt)
        this.trackWorkspace(workspaceId, workspace.cwd, workspace.projectId);
      else this.untrackWorkspace(workspaceId);
    });
    this.input.projects.subscribeToMutations?.(async ({ projectId, project }) => {
      if (!project || project.archivedAt) {
        this.quietProjects.delete(projectId);
        return;
      }
      await this.refreshProject(projectId);
    });
    subscribeProjectQuietCompletionChanges(this.input.paseoHome, (projectId) => {
      void this.refreshProject(projectId);
    });
  }

  private trackWorkspace(workspaceId: string, cwd: string, projectId: string): void {
    const previousCwd = this.workspaceCwds.get(workspaceId);
    if (previousCwd && previousCwd !== path.resolve(cwd)) this.workspacesByCwd.delete(previousCwd);
    const normalized = path.resolve(cwd);
    this.workspaceProjects.set(workspaceId, projectId);
    this.workspaceCwds.set(workspaceId, normalized);
    this.workspacesByCwd.set(normalized, projectId);
    if (!this.quietProjects.has(projectId)) void this.refreshProject(projectId);
  }

  private untrackWorkspace(workspaceId: string): void {
    this.workspaceProjects.delete(workspaceId);
    const cwd = this.workspaceCwds.get(workspaceId);
    if (cwd) this.workspacesByCwd.delete(cwd);
    this.workspaceCwds.delete(workspaceId);
  }

  private async refreshProject(projectId: string): Promise<void> {
    try {
      const project = await this.input.projects.get(projectId);
      if (!project || project.archivedAt) {
        this.quietProjects.delete(projectId);
        return;
      }
      const result = await readProjectConfigForProject({
        paseoHome: this.input.paseoHome,
        project: { projectId: project.projectId, rootPath: project.rootPath },
      });
      if (!result.ok) return;
      if (result.config?.project?.quietCompletion === true) this.quietProjects.add(projectId);
      else this.quietProjects.delete(projectId);
    } catch (error) {
      this.input.logger?.debug(
        { err: error, projectId },
        "Failed to refresh Project quiet completion",
      );
    }
  }

  isSuppressed(input: { workspaceId?: string; cwd?: string }): boolean {
    let projectId = input.workspaceId ? this.workspaceProjects.get(input.workspaceId) : undefined;
    if (!projectId && input.cwd) {
      const cwd = path.resolve(input.cwd);
      projectId = this.workspacesByCwd.get(cwd);
      if (!projectId) {
        for (const [workspaceCwd, mappedProjectId] of this.workspacesByCwd) {
          if (cwd === workspaceCwd || cwd.startsWith(`${workspaceCwd}${path.sep}`)) {
            projectId = mappedProjectId;
            break;
          }
        }
      }
    }
    return projectId ? this.quietProjects.has(projectId) : false;
  }
}
