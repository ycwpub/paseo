import type { ProjectHttpPermissionRuleDraft } from "@/projects/permissions/project-call-permissions-model";
import type { SecurityHttpRequestType } from "@getpaseo/protocol/messages";
import { createHttpRuleFromHistory } from "./security-request-history-model";

export interface HttpRuleDialogFields {
  id: string;
  protocol: "http" | "https";
  host: string;
  port: string;
  method: string;
  path: string;
  scope: "exact" | "prefix" | "host";
}

export function createHttpTreeRuleDraft(
  requestType: SecurityHttpRequestType,
  action: "allow" | "deny",
  id: string,
  scope: HttpRuleDialogFields["scope"],
): ProjectHttpPermissionRuleDraft {
  const rule = createHttpRuleFromHistory(requestType, action, id);
  if (requestType.method.toUpperCase() === "CONNECT") return { ...rule, path: undefined };
  if (scope === "host") {
    return { ...rule, methods: undefined, path: undefined };
  }
  if (scope === "prefix") {
    return { ...rule, methods: undefined, path: pathTreeMatcher(requestType.path) };
  }
  return rule;
}

export function httpRuleDialogFields(rule: ProjectHttpPermissionRuleDraft): HttpRuleDialogFields {
  const treePath = pathTreeValue(rule.path);
  let scope: HttpRuleDialogFields["scope"] = "exact";
  if (rule.methods?.[0]?.toUpperCase() === "CONNECT" || !rule.path) scope = "host";
  else if (rule.path.type === "prefix" || treePath !== undefined) scope = "prefix";
  return {
    id: rule.id,
    protocol: rule.protocols?.[0] ?? "http",
    host: rule.hosts?.[0]?.value ?? "",
    port: String(rule.ports?.[0] ?? 80),
    method: rule.methods?.[0] ?? "",
    path: treePath ?? rule.path?.value ?? "/",
    scope,
  };
}

export function buildHttpRuleDraft(
  source: ProjectHttpPermissionRuleDraft,
  fields: HttpRuleDialogFields,
): ProjectHttpPermissionRuleDraft {
  const id = fields.id.trim();
  const host = fields.host.trim().toLowerCase();
  const method = fields.method.trim().toUpperCase();
  const path = fields.path.trim();
  const port = Number(fields.port);
  if (!id) throw new Error("规则 ID 不能为空");
  if (!host || /[/?#@\s]/u.test(host)) throw new Error("主机格式无效，请填写主机名或 IP");
  if (!fields.port.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("端口必须是 1 到 65535 的整数");
  }
  validateHttpHost(fields.protocol, host, port);
  if (fields.scope !== "host") {
    if (source.methods?.[0]?.toUpperCase() === "CONNECT" || method === "CONNECT") {
      throw new Error("CONNECT 仅支持整个主机范围");
    }
    if (method && !/^[!#$%&'*+.^_`|~0-9A-Z-]+$/u.test(method)) {
      throw new Error("HTTP 方法格式无效");
    }
    if (!path.startsWith("/") || /[?#]/u.test(path)) {
      throw new Error("路径必须以 / 开头，且不包含查询参数或片段");
    }
  }
  return {
    ...source,
    id,
    protocols: [fields.protocol],
    hosts: [{ type: "exact", value: host }],
    ports: [port],
    methods: fields.scope === "host" || !method ? undefined : [method],
    path: buildPathMatcher(fields.scope, path, source.path),
  };
}

function buildPathMatcher(
  scope: HttpRuleDialogFields["scope"],
  path: string,
  original: ProjectHttpPermissionRuleDraft["path"],
): ProjectHttpPermissionRuleDraft["path"] {
  if (scope === "host") return undefined;
  if (scope === "prefix" && original?.type !== "prefix") return pathTreeMatcher(path);
  return { type: scope, value: path };
}

function pathTreeMatcher(path: string) {
  const root = path || "/";
  const escaped = root.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
  return {
    type: "regex" as const,
    value: root.endsWith("/") ? `^${escaped}` : `^${escaped}(?:/|$)`,
  };
}

function pathTreeValue(matcher: ProjectHttpPermissionRuleDraft["path"]): string | undefined {
  if (matcher?.type !== "regex") return undefined;
  if (!matcher.value.startsWith("^/")) return undefined;
  let body: string | undefined;
  if (matcher.value.endsWith("(?:/|$)")) body = matcher.value.slice(1, -7);
  else if (matcher.value.endsWith("/")) body = matcher.value.slice(1);
  if (body === undefined) return undefined;
  const path = body.replace(/\\([\\^$.*+?()[\]{}|])/gu, "$1");
  return pathTreeMatcher(path).value === matcher.value ? path : undefined;
}

function validateHttpHost(protocol: "http" | "https", host: string, port: number) {
  try {
    const url = new URL(`${protocol}://${host}:${port}/`);
    if (url.hostname.toLowerCase() !== host) throw new Error("invalid host");
  } catch {
    throw new Error("主机格式无效，请填写主机名或 IP");
  }
}
