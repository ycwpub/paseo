import { canonicalProjectHttpHost } from "@getpaseo/protocol/project-http-url-identity";
import type {
  SecurityHttpRequestType,
  SecurityRequestHistoryKind,
  SecurityRequestHistoryRecord,
  SecurityRequestType,
  SecurityToolRequestType,
} from "@getpaseo/protocol/messages";
import { parseHttpsInspectionFailureReason } from "@getpaseo/protocol/messages";
import type {
  ProjectHttpPermissionRuleDraft,
  ProjectToolAuditRuleDraft,
} from "@/projects/permissions/project-call-permissions-model";

export interface SecurityRequestHistoryPageQuery {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  workspaceId?: string;
  kind: SecurityRequestHistoryKind;
  view: "history" | "types";
  query?: string;
  fromTimestamp?: string;
  toTimestamp?: string;
  cursor?: string;
  limit: number;
  includeHttpRequestContent?: boolean;
}

export function securityRequestHistoryPageQueryKey(input: SecurityRequestHistoryPageQuery) {
  return [
    "security-request-history-page",
    input.serverId,
    input.scope,
    input.projectId ?? null,
    input.workspaceId ?? null,
    input.kind,
    input.view,
    input.query ?? null,
    input.fromTimestamp ?? null,
    input.toTimestamp ?? null,
    input.cursor ?? null,
    input.limit,
    ...(input.includeHttpRequestContent ? ["http-request-content"] : []),
  ] as const;
}

export function parseSecurityHistoryTimeRange(input: { from: string; to: string }): {
  fromTimestamp?: string;
  toTimestamp?: string;
} {
  const fromText = input.from.trim();
  const toText = input.to.trim();
  const fromTime = fromText ? Date.parse(fromText.replace(" ", "T")) : null;
  const toTime = toText ? Date.parse(toText.replace(" ", "T")) : null;
  if (fromText && !Number.isFinite(fromTime)) throw new Error("开始时间格式无效");
  if (toText && !Number.isFinite(toTime)) throw new Error("结束时间格式无效");
  if (fromTime !== null && toTime !== null && toTime <= fromTime) {
    throw new Error("结束时间必须晚于开始时间");
  }
  return {
    ...(fromTime === null ? {} : { fromTimestamp: new Date(fromTime).toISOString() }),
    ...(toTime === null ? {} : { toTimestamp: new Date(toTime).toISOString() }),
  };
}

export function securityRequestTypeLabel(requestType: SecurityRequestType): string {
  if (requestType.kind === "http") {
    return `${requestType.method} ${requestType.protocol}://${requestType.host}:${requestType.port}${requestType.path}`;
  }
  if (
    requestType.provider.toLowerCase() === "traecli" &&
    requestType.toolName.toLowerCase() === "bash" &&
    requestType.parameters?.trim()
  ) {
    return requestType.parameters;
  }
  return `${requestType.provider} / ${requestType.toolName}${
    requestType.parameters ? `\n参数：${requestType.parameters}` : ""
  }`;
}

export function securityRequestResult(record: SecurityRequestHistoryRecord) {
  const failure = parseHttpsInspectionFailureReason(record.reason);
  if (failure) {
    return {
      label: "解密失败",
      reason:
        failure.level === "weak"
          ? `HTTPS 解密失败 · 弱管控 · 重连可按域名检查 · ${failure.code}`
          : `HTTPS 解密失败 · 强管控 · 连接已中断 · ${failure.code}`,
    };
  }
  if (record.reason === "https_tunnel_setup_allowed") {
    return { label: "允许尝试建连", reason: "HTTPS 检查隧道获准建立，尚未判定实际请求" };
  }
  if (record.reason.startsWith("https_request_denied:")) {
    return { label: "请求被拦截", reason: "HTTPS 请求被规则拒绝，未采集 URL 路径及请求内容" };
  }
  return { label: record.allowed ? "已允许" : "已拦截", reason: record.reason };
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
    hosts: [
      { type: "exact", value: canonicalProjectHttpHost(requestType.host) ?? requestType.host },
    ],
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
    providersText: "",
    tool: { type: "exact", value: requestType.toolName },
    ...(requestType.parameters
      ? {
          parameters: { type: "exact" as const, value: requestType.parameters },
          commandMatchMode: "strict" as const,
        }
      : {}),
    enabled: true,
  };
}

export function hasEquivalentHttpHistoryRule(
  rules: readonly ProjectHttpPermissionRuleDraft[],
  requestType: SecurityHttpRequestType,
  action: "allow" | "deny",
): boolean {
  return hasEquivalentHttpRule(rules, createHttpRuleFromHistory(requestType, action, "candidate"));
}

export function hasEquivalentHttpRule(
  rules: readonly ProjectHttpPermissionRuleDraft[],
  candidate: ProjectHttpPermissionRuleDraft,
): boolean {
  const identity = (rule: ProjectHttpPermissionRuleDraft) =>
    JSON.stringify({
      action: rule.action,
      protocols: [...new Set(rule.protocols ?? [])].sort(),
      hosts: [
        ...new Set(
          (rule.hosts ?? []).map((host) =>
            JSON.stringify({
              type: host.type,
              value:
                host.type === "exact"
                  ? (canonicalProjectHttpHost(host.value) ?? host.value.toLowerCase())
                  : host.value,
            }),
          ),
        ),
      ].sort(),
      ports: [...new Set(rule.ports ?? [])].sort((a, b) => a - b),
      methods: [...new Set((rule.methods ?? []).map((method) => method.toUpperCase()))].sort(),
      path: rule.path ? { type: rule.path.type, value: rule.path.value } : null,
    });
  const candidateIdentity = identity(candidate);
  return rules.some((rule) => rule.enabled !== false && identity(rule) === candidateIdentity);
}

export function hasEquivalentToolHistoryRule(
  rules: readonly ProjectToolAuditRuleDraft[],
  requestType: SecurityToolRequestType,
  action: "allow" | "deny",
): boolean {
  const candidate = createToolRuleFromHistory(requestType, action, "candidate");
  return hasEquivalentToolRule(rules, candidate);
}

export function hasEquivalentToolRule(
  rules: readonly ProjectToolAuditRuleDraft[],
  candidate: ProjectToolAuditRuleDraft,
): boolean {
  return rules.some(
    (rule) =>
      rule.action === candidate.action &&
      rule.enabled !== false &&
      rule.tool.type === candidate.tool.type &&
      rule.tool.value === candidate.tool.value &&
      rule.commandMatchMode === candidate.commandMatchMode &&
      ((!candidate.parameters && !rule.parameters) ||
        (candidate.parameters &&
          rule.parameters?.type === candidate.parameters.type &&
          rule.parameters.value === candidate.parameters.value)),
  );
}

export function securityRequestProjectLabel(
  record: Pick<SecurityRequestHistoryRecord, "projectId" | "projectName">,
  currentProjectNames: ReadonlyMap<string, string>,
): string {
  if (!record.projectId) return "未关联 Project";
  return currentProjectNames.get(record.projectId) ?? record.projectName ?? record.projectId;
}
