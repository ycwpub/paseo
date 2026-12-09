import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import type { WorkspaceRegistry, ProjectRegistry } from "../workspace-registry.js";
import { archivePersistedWorkspaceRecord } from "../workspace-archive-service.js";
import { archiveProjectWorkspaceContents } from "./project-lifecycle-resources.js";
import { ProjectLifecycleService } from "./project-lifecycle-service.js";
import { removeProjectAgentRecordFiles } from "./project-lifecycle-resources.js";

interface ProjectLifecycleSessionOptions {
  paseoHome: string;
  projects: ProjectRegistry;
  workspaces: WorkspaceRegistry;
  agents: AgentStorage;
  manager: AgentManager;
  withWorkspace: <T>(id: string, run: () => Promise<T>) => Promise<T>;
  markArchiving: (ids: string[], stamp: string) => void;
  clearArchiving: (ids: string[]) => void;
  publish: (ids: string[], removedProjectId?: string) => Promise<void>;
  stopSetup: (id: string) => Promise<void>;
  killTerminals: (id: string) => Promise<void>;
  teardownWorkspace: (id: string) => Promise<void>;
  removeProjectIcon: (id: string) => Promise<void>;
  isDirectory: (cwd: string) => Promise<boolean>;
  emit: (message: SessionOutboundMessage) => void;
}

type LifecycleRequest = Extract<
  SessionInboundMessage,
  {
    type: "project.archive.request" | "project.restore.request" | "project.remove.request";
  }
>;

export class ProjectLifecycleSession {
  private readonly service: ProjectLifecycleService;

  constructor(private readonly options: ProjectLifecycleSessionOptions) {
    const { agents, manager, workspaces } = options;
    this.service = new ProjectLifecycleService({
      ...options,
      archiveWorkspace: async (id, archivedAt) => {
        await options.stopSetup(id);
        options.markArchiving([id], archivedAt);
        try {
          await options.publish([id]);
          await archiveProjectWorkspaceContents(
            {
              agentManager: manager,
              agentStorage: agents,
              killTerminalsForWorkspace: options.killTerminals,
            },
            id,
            archivedAt,
          );
          await archivePersistedWorkspaceRecord({
            workspaceId: id,
            archivedAt,
            workspaceRegistry: workspaces,
          });
          await options.teardownWorkspace(id);
        } finally {
          options.clearArchiving([id]);
          await options.publish([id]);
        }
      },
      restoreWorkspace: async (id, archivedAt) => {
        const workspace = await workspaces.get(id);
        if (!workspace) throw new Error(`Workspace 不存在: ${id}`);
        if (!(await options.isDirectory(workspace.worktreeRoot ?? workspace.cwd))) {
          throw new Error(`Workspace 目录不存在: ${workspace.cwd}`);
        }
        const next = { ...workspace, archivedAt: null, updatedAt: new Date().toISOString() };
        const token = Symbol("project-restore");
        // Failed Agent writes leave the workspace archived and acquire no publication hold.
        const records = await agents.listByWorkspace(id);
        for (const agent of records) {
          if (agent.archivedAt === archivedAt) await manager.unarchiveSnapshot(agent.id);
        }
        await workspaces.upsert(next, { publish: false, deferToken: token });
        await workspaces.publishUpsert?.(next, { deferToken: token });
        await options.publish([id]);
      },
      stopWorkspace: async (id) => {
        await options.stopSetup(id);
        const ids = manager
          .listAgents({ includeInternal: true })
          .filter((agent) => agent.workspaceId === id)
          .map((agent) => agent.id);
        await Promise.all([
          options.killTerminals(id),
          ...ids.map((agentId) => manager.closeAgent(agentId)),
        ]);
        await manager.flush();
        for (const agentId of ids) {
          if (!(await agents.get(agentId))) await manager.deleteAgentState(agentId);
        }
      },
      deleteAgent: async (id) => {
        const known = manager.getAgent(id) ?? (await agents.get(id));
        agents.beginDelete(id);
        try {
          await manager.closeAgent(id);
          await manager.flush();
          await manager.deleteAgentState(id);
          await removeProjectAgentRecordFiles(options.paseoHome, id);
          await agents.remove(id);
          if (known) manager.notifyAgentRemoved(known);
        } catch (error) {
          agents.abandonDelete(id);
          throw error;
        }
      },
    });
  }

  async handle(request: LifecycleRequest): Promise<void> {
    const { projectId, requestId } = request;
    try {
      let workspaceIds: string[];
      if (request.type === "project.archive.request")
        workspaceIds = await this.service.archive(projectId);
      else if (request.type === "project.restore.request")
        workspaceIds = await this.service.restore(projectId);
      else workspaceIds = await this.service.remove(projectId);
      if (request.type === "project.remove.request") {
        await this.options.publish(workspaceIds.length ? workspaceIds : [projectId], projectId);
        this.options.emit({
          type: "project.remove.response",
          payload: {
            projectId,
            requestId,
            accepted: true,
            removedWorkspaceIds: workspaceIds,
            error: null,
          },
        });
      } else {
        this.options.emit({
          type:
            request.type === "project.archive.request"
              ? "project.archive.response"
              : "project.restore.response",
          payload: {
            projectId,
            requestId,
            accepted: true,
            workspaceIds,
            error: null,
          },
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Project 生命周期操作失败";
      if (request.type === "project.remove.request") {
        this.options.emit({
          type: "project.remove.response",
          payload: {
            projectId,
            requestId,
            accepted: false,
            removedWorkspaceIds: [],
            error: message,
          },
        });
      } else {
        this.options.emit({
          type:
            request.type === "project.archive.request"
              ? "project.archive.response"
              : "project.restore.response",
          payload: {
            projectId,
            requestId,
            accepted: false,
            workspaceIds: [],
            error: message,
          },
        });
      }
    }
  }
}
