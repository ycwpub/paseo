import type { SessionOutboundMessage } from "../messages.js";

export class ProjectLifecycleProjection {
  private fallback = false;
  private readonly sources = new WeakMap<object, boolean>();

  update(capabilities: Record<string, unknown> | null | undefined, source?: object): void {
    const enabled = capabilities?.project_lifecycle === true;
    if (source) this.sources.set(source, enabled);
    else this.fallback = enabled;
  }

  project(message: SessionOutboundMessage, source?: object): SessionOutboundMessage {
    if (source ? (this.sources.get(source) ?? this.fallback) : this.fallback) return message;
    // COMPAT(projectLifecycle): added in v0.19.2; remove projection after client floor >= v0.19.2.
    if (
      message.type === "project.update" &&
      message.payload.kind === "upsert" &&
      message.payload.project.projectArchivedAt
    ) {
      const { project, ...metadata } = message.payload;
      return { ...message, payload: { ...metadata, kind: "remove", projectId: project.projectId } };
    }
    if (
      message.type === "workspace_update" &&
      message.payload.kind === "remove" &&
      message.payload.emptyProject?.projectArchivedAt
    ) {
      const { emptyProject, ...payload } = message.payload;
      return { ...message, payload: { ...payload, removedProjectId: emptyProject.projectId } };
    }
    if (message.type === "project.list.response") {
      return {
        ...message,
        payload: {
          ...message.payload,
          projects: message.payload.projects.filter((project) => !project.projectArchivedAt),
        },
      };
    }
    if (message.type === "fetch_workspaces_response") {
      return {
        ...message,
        payload: {
          ...message.payload,
          emptyProjects:
            message.payload.emptyProjects?.filter((project) => !project.projectArchivedAt) ?? [],
        },
      };
    }
    return message;
  }
}
