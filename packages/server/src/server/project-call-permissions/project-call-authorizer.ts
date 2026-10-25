import {
  combinePermissionLayers,
  evaluateProjectCallPermission,
  evaluateHttpPermissionLayer,
  type ProjectCallPermissionDecision,
  type ProjectCallRequest,
  type ProjectExternalProxyPolicy,
  type PermissionLayerDecision,
  type SecurityHttpRequestContent,
} from "@getpaseo/protocol/messages";
import { readProjectConfigForProject } from "../project/project-config-storage.js";
import type { ProjectCallAuditStore } from "./project-call-audit-store.js";

interface ProjectCallWorkspace {
  projectId: string;
  archivedAt?: string | null;
}

interface ProjectCallProject {
  projectId: string;
  rootPath: string | null;
  displayName?: string;
  customName?: string | null;
}

export interface ProjectCallAuthorizerDependencies {
  paseoHome: string;
  workspaceRegistry: {
    get(workspaceId: string): Promise<ProjectCallWorkspace | null>;
  };
  projectRegistry: {
    get(projectId: string): Promise<ProjectCallProject | null>;
  };
  isExternalProxyEnabled?: () => boolean;
  getGlobalExternalProxyPolicy?: () => ProjectExternalProxyPolicy | null | undefined;
  auditStore?: Pick<ProjectCallAuditStore, "append">;
}

export interface AuthorizeProjectCallInput {
  workspaceId?: string;
  projectId?: string;
  agentId?: string;
  taskId?: string;
  source: string;
  request: ProjectCallRequest;
  httpRequestContent?: SecurityHttpRequestContent;
}

function projectCallTarget(request: ProjectCallRequest): string {
  return request.kind === "rpc" ? request.target : request.url;
}

export class ProjectPermissionDeniedError extends Error {
  public readonly name = "ProjectPermissionDeniedError";
  public readonly code = "PROJECT_PERMISSION_DENIED";

  public constructor(
    public readonly projectId: string,
    public readonly target: string,
    public readonly matchedRuleId: string | null,
    public readonly deniedLayer: string | null = null,
  ) {
    super(
      matchedRuleId
        ? `Project ${projectId} 无权调用 ${target}；命中规则：${matchedRuleId}`
        : `Project ${projectId} 无权调用 ${target}；未命中允许规则`,
    );
  }
}

function legacyHttpLayer(
  policy: Parameters<typeof evaluateProjectCallPermission>[0],
  request: Extract<ProjectCallRequest, { kind: "http" }>,
): PermissionLayerDecision {
  const decision = evaluateProjectCallPermission(policy, request);
  let status: PermissionLayerDecision["status"] = "denied";
  if (decision.reason === "policy_disabled") status = "neutral";
  else if (decision.allowed) status = "allowed";
  let reason: PermissionLayerDecision["reason"];
  if (decision.reason === "default_deny") reason = "allowlist_miss";
  else if (decision.reason === "default_allow") reason = "no_allow_rules";
  else if (decision.reason === "all_layers_allowed") reason = "matched_allow";
  else reason = decision.reason;
  return {
    layer: "project_external_proxy",
    status,
    reason,
    matchedRuleId: decision.matchedRuleId,
  };
}

export class ProjectCallAuthorizer {
  public constructor(private readonly dependencies: ProjectCallAuthorizerDependencies) {}

  private resolveDecision(
    request: ProjectCallRequest,
    projectPolicy: Parameters<typeof evaluateProjectCallPermission>[0],
  ): ProjectCallPermissionDecision {
    const httpPolicyEnabled =
      request.kind !== "http" || this.dependencies.isExternalProxyEnabled?.() !== false;
    if (request.kind !== "http" || !httpPolicyEnabled) {
      return evaluateProjectCallPermission(httpPolicyEnabled ? projectPolicy : undefined, request);
    }
    const globalLayer = evaluateHttpPermissionLayer(
      this.dependencies.getGlobalExternalProxyPolicy?.() ?? { enabled: false, rules: [] },
      request,
      "global_external_proxy",
    );
    const projectLayer = projectPolicy?.externalProxy
      ? evaluateHttpPermissionLayer(projectPolicy.externalProxy, request, "project_external_proxy")
      : legacyHttpLayer(projectPolicy, request);
    const layered = combinePermissionLayers([globalLayer, projectLayer]);
    return {
      allowed: layered.allowed,
      reason: layered.reason,
      matchedRuleId: layered.matchedRuleId,
      enforcement: projectPolicy?.enforcement ?? "managed",
      deniedLayer: layered.deniedLayer,
    };
  }

  public async authorize(input: AuthorizeProjectCallInput): Promise<ProjectCallPermissionDecision> {
    const startedAt = Date.now();
    if (Boolean(input.workspaceId) === Boolean(input.projectId)) {
      throw new Error("Project 调用必须且只能指定 workspaceId 或 projectId");
    }
    let projectId = input.projectId;
    if (input.workspaceId) {
      const workspace = await this.dependencies.workspaceRegistry.get(input.workspaceId);
      if (!workspace || workspace.archivedAt) {
        throw new Error(`Workspace ${input.workspaceId} 不存在或已归档`);
      }
      projectId = workspace.projectId;
    }
    const project = await this.dependencies.projectRegistry.get(projectId!);
    if (!project) {
      throw new Error(`Project ${projectId} 不存在`);
    }
    const projectPolicy = this.readPolicy(input.request, project);
    const decision = this.resolveDecision(input.request, projectPolicy);
    await this.dependencies.auditStore?.append({
      projectId: project.projectId,
      projectName: project.customName?.trim() || project.displayName?.trim() || project.projectId,
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      source: input.source,
      request: input.request,
      ...(input.request.kind === "http" && input.httpRequestContent
        ? { httpRequestContent: input.httpRequestContent }
        : {}),
      decision,
      durationMs: Date.now() - startedAt,
    });
    if (!decision.allowed) {
      throw new ProjectPermissionDeniedError(
        project.projectId,
        projectCallTarget(input.request),
        decision.matchedRuleId,
        decision.deniedLayer ?? null,
      );
    }
    return decision;
  }

  private readPolicy(
    request: ProjectCallRequest,
    project: ProjectCallProject,
  ): Parameters<typeof evaluateProjectCallPermission>[0] {
    if (request.kind === "http" && this.dependencies.isExternalProxyEnabled?.() === false) {
      return undefined;
    }
    const config = readProjectConfigForProject({
      paseoHome: this.dependencies.paseoHome,
      project,
    });
    if (!config.ok) throw new Error(`无法读取 Project 权限配置：${config.error.code}`);
    return config.config?.project?.permissions;
  }
}
