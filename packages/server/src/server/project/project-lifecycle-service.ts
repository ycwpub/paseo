import type { AgentStorage } from "../agent/agent-storage.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type { ProjectRegistry, WorkspaceRegistry } from "../workspace-registry.js";
import {
  removeManagedProjectStorage,
  removeManagedWorkspaceStorage,
} from "./project-storage-paths.js";

const lanes = new WeakMap<ProjectRegistry, Map<string, Promise<unknown>>>();
const activities = new WeakMap<ProjectRegistry, Map<string, Set<Promise<unknown>>>>();
const activityContext = new AsyncLocalStorage<{
  projects: ProjectRegistry;
  projectId: string;
  active: boolean;
}>();

export function assertProjectLifecycleAvailable(
  projects: ProjectRegistry,
  projectId: string,
): void {
  if (lanes.get(projects)?.has(projectId)) {
    throw new Error("Project 正在归档、恢复或删除，请稍后重试");
  }
}

export async function runProjectActivity<T>(
  projects: ProjectRegistry,
  projectId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const context = activityContext.getStore();
  if (context?.active && context.projects === projects && context.projectId === projectId)
    return operation();
  assertProjectLifecycleAvailable(projects, projectId);
  let pending = activities.get(projects);
  if (!pending) activities.set(projects, (pending = new Map()));
  let projectPending = pending.get(projectId);
  if (!projectPending) pending.set(projectId, (projectPending = new Set()));
  // Register synchronously, before the first registry read can race with teardown.
  const reservation = { projects, projectId, active: true };
  const result = activityContext.run(reservation, async () => {
    const project = await projects.get(projectId);
    if (!project) throw new Error(`Project 不存在: ${projectId}`);
    if (project.archivedAt || project.lifecycleArchive) throw new Error("Project 已归档或正在恢复");
    return operation();
  });
  projectPending.add(result);
  try {
    return await result;
  } finally {
    reservation.active = false;
    projectPending.delete(result);
    if (!projectPending.size) pending.delete(projectId);
  }
}

export interface ProjectLifecycleDependencies {
  paseoHome: string;
  projects: ProjectRegistry;
  workspaces: WorkspaceRegistry;
  agents: Pick<AgentStorage, "listByWorkspace">;
  withWorkspace: <T>(id: string, run: () => Promise<T>) => Promise<T>;
  archiveWorkspace: (id: string, archivedAt: string) => Promise<void>;
  restoreWorkspace: (id: string, archivedAt: string) => Promise<void>;
  stopWorkspace: (id: string) => Promise<void>;
  deleteAgent: (id: string) => Promise<void>;
  teardownWorkspace: (id: string) => Promise<void>;
  removeProjectIcon: (id: string) => Promise<void>;
}

export class ProjectLifecycleService {
  constructor(readonly dependencies: ProjectLifecycleDependencies) {}

  archive(projectId: string): Promise<string[]> {
    return this.run(projectId, async () => {
      const { projects, workspaces } = this.dependencies;
      const project = await projects.get(projectId);
      if (!project) throw new Error(`Project 不存在: ${projectId}`);
      if (project.archivedAt) return [];
      if (
        (await projects.list()).some(
          (child) => child.parentProjectId === projectId && !child.archivedAt,
        )
      ) {
        throw new Error("请先归档活动的子 Project");
      }
      const active = (await workspaces.listActive()).filter(
        (workspace) => workspace.projectId === projectId,
      );
      const manifest = project.lifecycleArchive ?? {
        archivedAt: new Date().toISOString(),
        workspaceIds: active.map((workspace) => workspace.workspaceId),
      };
      // Persist ownership before teardown so interrupted archives can be retried after restart.
      await projects.update(projectId, (current) => ({ ...current, lifecycleArchive: manifest }));
      const archived: string[] = [];
      for (const workspaceId of manifest.workspaceIds) {
        await this.dependencies.withWorkspace(workspaceId, async () => {
          const current = await workspaces.get(workspaceId);
          if (!current || current.projectId !== projectId || current.archivedAt) return;
          await this.dependencies.archiveWorkspace(workspaceId, manifest.archivedAt);
          archived.push(workspaceId);
        });
      }
      await projects.archive(projectId, manifest.archivedAt);
      return archived;
    });
  }

  restore(projectId: string): Promise<string[]> {
    return this.run(projectId, async () => {
      const { projects, workspaces } = this.dependencies;
      const project = await projects.get(projectId);
      if (!project) throw new Error(`Project 不存在: ${projectId}`);
      if (project.parentProjectId) {
        assertProjectLifecycleAvailable(projects, project.parentProjectId);
        const parent = await projects.get(project.parentProjectId);
        if (!parent || parent.archivedAt || parent.lifecycleArchive)
          throw new Error("请先恢复父 Project");
      }
      const restore = async () => {
        const restored: string[] = [];
        const manifest = project.lifecycleArchive;
        if (manifest) {
          for (const workspaceId of manifest.workspaceIds) {
            await this.dependencies.withWorkspace(workspaceId, async () => {
              const workspace = await workspaces.get(workspaceId);
              if (
                !workspace ||
                workspace.projectId !== projectId ||
                (workspace.archivedAt && workspace.archivedAt !== manifest.archivedAt)
              )
                return;
              await this.dependencies.restoreWorkspace(workspaceId, manifest.archivedAt);
              restored.push(workspaceId);
            });
          }
        }
        await projects.update(projectId, (current) => {
          const { lifecycleArchive: _manifest, ...record } = current;
          return { ...record, archivedAt: null, updatedAt: new Date().toISOString() };
        });
        return restored;
      };
      return project.parentProjectId
        ? runProjectActivity(projects, project.parentProjectId, restore)
        : restore();
    });
  }

  remove(projectId: string): Promise<string[]> {
    return this.run(projectId, async () => {
      const { projects, workspaces, agents, paseoHome } = this.dependencies;
      if ((await projects.list()).some((child) => child.parentProjectId === projectId)) {
        throw new Error("请先删除子 Project");
      }
      const owned = (await workspaces.listAll()).filter(
        (workspace) => workspace.projectId === projectId,
      );
      // Stop every resource before removing any durable record.
      for (const workspace of owned) {
        await this.dependencies.withWorkspace(workspace.workspaceId, () =>
          this.dependencies.stopWorkspace(workspace.workspaceId),
        );
      }
      for (const workspace of owned) {
        for (const agent of await agents.listByWorkspace(workspace.workspaceId)) {
          await this.dependencies.deleteAgent(agent.id);
        }
        await removeManagedWorkspaceStorage(paseoHome, projectId, workspace.workspaceId);
        await this.dependencies.teardownWorkspace(workspace.workspaceId);
        await workspaces.remove(workspace.workspaceId);
      }
      await removeManagedProjectStorage(paseoHome, projectId);
      await this.dependencies.removeProjectIcon(projectId);
      await projects.remove(projectId);
      return owned.map((workspace) => workspace.workspaceId);
    });
  }

  private run<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    const { projects } = this.dependencies;
    let projectLanes = lanes.get(projects);
    if (!projectLanes) {
      projectLanes = new Map();
      lanes.set(projects, projectLanes);
    }
    const previous = projectLanes.get(projectId) ?? Promise.resolve();
    const result = previous
      .catch(() => undefined)
      .then(async () => {
        await Promise.allSettled(activities.get(projects)?.get(projectId) ?? []);
        return operation();
      });
    projectLanes.set(projectId, result);
    const cleanup = () => {
      if (projectLanes.get(projectId) === result) projectLanes.delete(projectId);
    };
    void result.then(cleanup, cleanup);
    return result;
  }
}
