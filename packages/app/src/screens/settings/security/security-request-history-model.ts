import type {
  SecurityHttpRequestType,
  SecurityRequestHistoryRecord,
  SecurityRequestType,
  SecurityToolRequestType,
} from "@getpaseo/protocol/messages";
import type {
  ProjectHttpPermissionRuleDraft,
  ProjectToolAuditRuleDraft,
} from "@/projects/permissions/project-call-permissions-model";

export function securityRequestTypeLabel(requestType: SecurityRequestType): string {
  return requestType.kind === "http"
    ? `${requestType.method} ${requestType.protocol}://${requestType.host}:${requestType.port}${requestType.path}`
    : `${requestType.provider} / ${requestType.toolName}${
        requestType.parameters ? `\n参数：${requestType.parameters}` : ""
      }`;
}

export function createHttpRuleFromHistory(
  requestType: SecurityHttpRequestType,
  action: "allow" | "deny",
  id: string,
): ProjectHttpPermissionRuleDraft {
  return {
    rowId: id,
    id,
    action,
    protocols: [requestType.protocol],
    hosts: [{ type: "exact", value: requestType.host }],
    ports: [requestType.port],
    methods: [requestType.method],
    path: { type: "exact", value: requestType.path },
    enabled: true,
  };
}

export function createToolRuleFromHistory(
  requestType: SecurityToolRequestType,
  action: "allow" | "deny",
  id: string,
): ProjectToolAuditRuleDraft {
  return {
    rowId: id,
    id,
    action,
    providers: [requestType.provider],
    providersText: requestType.provider,
    tool: { type: "exact", value: requestType.toolName },
    ...(requestType.parameters
      ? { parameters: { type: "exact" as const, value: requestType.parameters } }
      : {}),
    enabled: true,
  };
}

export function hasEquivalentHttpHistoryRule(
  rules: readonly ProjectHttpPermissionRuleDraft[],
  requestType: SecurityHttpRequestType,
  action: "allow" | "deny",
): boolean {
  return rules.some(
    (rule) =>
      rule.action === action &&
      rule.enabled !== false &&
      rule.protocols?.length === 1 &&
      rule.protocols[0] === requestType.protocol &&
      rule.hosts?.length === 1 &&
      rule.hosts[0]?.type === "exact" &&
      rule.hosts[0].value.toLowerCase() === requestType.host.toLowerCase() &&
      rule.ports?.length === 1 &&
      rule.ports[0] === requestType.port &&
      rule.methods?.length === 1 &&
      rule.methods[0]?.toUpperCase() === requestType.method.toUpperCase() &&
      rule.path?.type === "exact" &&
      rule.path.value === requestType.path,
  );
}

export function hasEquivalentToolHistoryRule(
  rules: readonly ProjectToolAuditRuleDraft[],
  requestType: SecurityToolRequestType,
  action: "allow" | "deny",
): boolean {
  return rules.some(
    (rule) =>
      rule.action === action &&
      rule.enabled !== false &&
      rule.providers?.length === 1 &&
      rule.providers[0] === requestType.provider &&
      rule.tool.type === "exact" &&
      rule.tool.value === requestType.toolName &&
      ((!requestType.parameters && !rule.parameters) ||
        (requestType.parameters &&
          rule.parameters?.type === "exact" &&
          rule.parameters.value === requestType.parameters)),
  );
}

export function securityRequestProjectLabel(
  record: Pick<SecurityRequestHistoryRecord, "projectId" | "projectName">,
  currentProjectNames: ReadonlyMap<string, string>,
): string {
  if (!record.projectId) return "未关联 Project";
  return currentProjectNames.get(record.projectId) ?? record.projectName ?? record.projectId;
}
