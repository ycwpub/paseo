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
import type { HttpsInspectionFailure, ProjectCallAuditStore } from "./project-call-audit-store.js";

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
  auditStore?: Pick<ProjectCallAuditStore, "append"> &
    Partial<Pick<ProjectCallAuditStore, "appendHttpsInspectionFailure">>;
}

export interface AuthorizeProjectCallInput {
  workspaceId?: string;
  projectId?: string;
  agentId?: string;
  taskId?: string;
  source: string;
  request: ProjectCallRequest;
  httpRequestContent?: SecurityHttpRequestContent;
  skipAudit?: true;
  auditDeniedOriginOnly?: true;
  httpsTunnelSetup?: true;
  httpsDomainOnly?: true;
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
  httpsDomainOnly: boolean,
): PermissionLayerDecision {
  const decision = evaluateProjectCallPermission(policy, request, httpsDomainOnly);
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
    httpsDomainOnly: boolean,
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
      httpsDomainOnly,
    );
    const projectLayer = projectPolicy?.externalProxy
      ? evaluateHttpPermissionLayer(
          projectPolicy.externalProxy,
          request,
          "project_external_proxy",
          httpsDomainOnly,
        )
      : legacyHttpLayer(projectPolicy, request, httpsDomainOnly);
    const layered = combinePermissionLayers([globalLayer, projectLayer]);
    return {
      allowed: layered.allowed,
      reason: layered.reason,
      matchedRuleId: layered.matchedRuleId,
      enforcement: projectPolicy?.enforcement ?? "managed",
      deniedLayer: layered.deniedLayer,
    };
  }

  private async resolveProject(input: {
    workspaceId?: string;
    projectId?: string;
  }): Promise<ProjectCallProject> {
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
    return project;
  }

  public async recordHttpsInspectionFailure(
    input: HttpsInspectionFailure & {
      workspaceId?: string;
      projectId?: string;
    },
  ): Promise<void> {
    const project = await this.resolveProject(input);
    await this.dependencies.auditStore?.appendHttpsInspectionFailure?.({
      ...input,
      projectId: project.projectId,
      projectName: project.customName?.trim() || project.displayName?.trim() || project.projectId,
    });
  }

  public async authorize(input: AuthorizeProjectCallInput): Promise<ProjectCallPermissionDecision> {
    const startedAt = Date.now();
    const project = await this.resolveProject(input);
    const decision: ProjectCallPermissionDecision = input.httpsTunnelSetup
      ? {
          // No raw tunnel reaches the upstream; authorize each decoded request instead.
          allowed: true,
          reason: "default_allow",
          matchedRuleId: null,
          enforcement: "managed",
        }
      : this.resolveDecision(
          input.request,
          await this.readPolicy(input.request, project),
          input.httpsDomainOnly === true,
        );
    if (input.auditDeniedOriginOnly) {
      if (!decision.allowed && input.request.kind === "http") {
        await this.audit(
          {
            ...input,
            request: { kind: "http", url: new URL(input.request.url).origin, method: "CONNECT" },
            httpRequestContent: undefined,
          },
          project,
          { ...decision, matchedRuleId: null },
          startedAt,
          `https_request_denied:${decision.reason}`,
        );
      }
    } else if (!input.skipAudit) {
      await this.audit(
        input,
        project,
        decision,
        startedAt,
        input.httpsTunnelSetup ? "https_tunnel_setup_allowed" : undefined,
      );
    }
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

  public async recordProxyRejection(input: {
    workspaceId?: string;
    projectId?: string;
    source: string;
    destination: string;
    code: string;
  }): Promise<void> {
    const startedAt = Date.now();
    const project = await this.resolveProject(input);
    await this.audit(
      {
        ...input,
        request: { kind: "http", url: new URL(input.destination).origin, method: "CONNECT" },
      },
      project,
      { allowed: false, reason: "default_deny", matchedRuleId: null, enforcement: "managed" },
      startedAt,
      `proxy_request_rejected:${input.code}`,
    );
  }

  private async audit(
    input: AuthorizeProjectCallInput,
    project: ProjectCallProject,
    decision: ProjectCallPermissionDecision,
    startedAt: number,
    httpReason?: string,
  ): Promise<void> {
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
      ...(httpReason ? { httpReason } : {}),
      durationMs: Date.now() - startedAt,
    });
  }

  private async readPolicy(
    request: ProjectCallRequest,
    project: ProjectCallProject,
  ): Promise<Parameters<typeof evaluateProjectCallPermission>[0]> {
    if (request.kind === "http" && this.dependencies.isExternalProxyEnabled?.() === false) {
      return undefined;
    }
    const config = await readProjectConfigForProject({
      paseoHome: this.dependencies.paseoHome,
      project,
    });
    if (!config.ok) throw new Error(`无法读取 Project 权限配置：${config.error.code}`);
    return config.config?.project?.permissions;
  }
}
