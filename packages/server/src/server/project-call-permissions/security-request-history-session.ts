import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { SecurityRequestHistoryStore } from "./security-request-history-store.js";

type ListRequest = Extract<
  SessionInboundMessage,
  { type: "security.request_history.list.request" }
>;
type DeleteRequest = Extract<
  SessionInboundMessage,
  { type: "security.request_history.delete.request" }
>;

interface SecurityRequestHistoryProject {
  projectId: string;
  archivedAt?: string | null;
}

interface SecurityRequestHistorySessionDependencies {
  historyStore: SecurityRequestHistoryStore;
  projectRegistry: {
    get(projectId: string): Promise<SecurityRequestHistoryProject | null>;
  };
  emit(message: SessionOutboundMessage): void;
}

export class SecurityRequestHistorySession {
  public constructor(private readonly dependencies: SecurityRequestHistorySessionDependencies) {}

  public async handleList(request: ListRequest): Promise<void> {
    try {
      const projectId =
        request.scope === "global"
          ? request.projectId
          : await this.resolveProjectId(request.scope, request.projectId);
      const page = await this.dependencies.historyStore.list({
        scope: request.scope,
        ...(projectId ? { projectId } : {}),
        ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
        kind: request.kind,
        ...(request.view ? { view: request.view } : {}),
        ...(request.query ? { query: request.query } : {}),
        ...(request.fromTimestamp ? { fromTimestamp: request.fromTimestamp } : {}),
        ...(request.toTimestamp ? { toTimestamp: request.toTimestamp } : {}),
        ...(request.cursor ? { cursor: request.cursor } : {}),
        ...(request.limit ? { limit: request.limit } : {}),
      });
      this.dependencies.emit({
        type: "security.request_history.list.response",
        payload: {
          requestId: request.requestId,
          ...page,
          records: request.includeHttpRequestContent
            ? page.records
            : page.records.map(({ httpRequestContent: _content, ...record }) => record),
          error: null,
        },
      });
    } catch (error) {
      this.dependencies.emit({
        type: "security.request_history.list.response",
        payload: {
          requestId: request.requestId,
          records: [],
          summaries: [],
          nextCursor: null,
          retentionDays: 30,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  public async handleDelete(request: DeleteRequest): Promise<void> {
    try {
      const projectId = await this.resolveProjectId(request.scope, request.projectId);
      const result = await this.dependencies.historyStore.delete({
        scope: request.scope,
        ...(projectId ? { projectId } : {}),
        kind: request.kind,
        recordIds: [...new Set(request.recordIds)],
      });
      this.dependencies.emit({
        type: "security.request_history.delete.response",
        payload: {
          requestId: request.requestId,
          deletedCount: result.deletedCount,
          error: null,
        },
      });
    } catch (error) {
      this.dependencies.emit({
        type: "security.request_history.delete.response",
        payload: {
          requestId: request.requestId,
          deletedCount: 0,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private async resolveProjectId(
    scope: "global" | "project",
    projectId: string | undefined,
  ): Promise<string | undefined> {
    if (scope === "global") return undefined;
    if (!projectId) throw new Error("Project 作用域缺少 projectId");
    const project = await this.dependencies.projectRegistry.get(projectId);
    if (!project || project.archivedAt) throw new Error(`Project ${projectId} 不存在`);
    return projectId;
  }
}
