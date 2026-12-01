import {
  createDefaultExternalProxyRules,
  type ProjectCallPermissions,
  type ProjectHttpPermissionRule,
  type ProjectRpcPermissionRule,
  type ProjectToolAuditRule,
} from "@getpaseo/protocol/messages";
import { canonicalProjectHttpHost } from "@getpaseo/protocol/project-http-url-identity";

export interface ProjectRpcPermissionRuleDraft extends ProjectRpcPermissionRule {
  rowId: string;
}

export interface ProjectHttpPermissionRuleDraft extends ProjectHttpPermissionRule {
  rowId: string;
}

export interface ProjectToolAuditRuleDraft extends ProjectToolAuditRule {
  rowId: string;
  providersText: string;
  commandMatchMode?: "strict" | "loose";
}

export interface ProjectToolAuditDraft {
  configured: boolean;
  enabled: boolean;
  defaultAction: "allow" | "deny";
  hookCommand: string;
  hookArgs: string;
  hookEnv: Record<string, string>;
  hookTimeoutMs: string;
  rules: ProjectToolAuditRuleDraft[];
}

export interface ProjectExternalProxyDraft {
  configured: boolean;
  enabled: boolean;
  rules: ProjectHttpPermissionRuleDraft[];
}

export interface ProjectCallPermissionsDraft {
  configured: boolean;
  enabled: boolean;
  defaultAction: "allow" | "deny";
  enforcement: "managed" | "strict";
  rpcRules: ProjectRpcPermissionRuleDraft[];
  httpRules: ProjectHttpPermissionRuleDraft[];
  externalProxy: ProjectExternalProxyDraft;
  toolAudit: ProjectToolAuditDraft;
}

let permissionDraftCounter = 0;

function nextPermissionDraftId(prefix: string): string {
  permissionDraftCounter += 1;
  return `${prefix}-${permissionDraftCounter}`;
}

function commandMatchModeFromMatcher(
  matcher: ProjectToolAuditRule["parameters"],
): "strict" | "loose" | undefined {
  if (matcher?.type === "exact") return "strict";
  if (matcher?.type === "prefix") return "loose";
  return undefined;
}

function matcherTypeFromCommandMode(
  mode: "strict" | "loose" | undefined,
  fallback: ProjectToolAuditRule["parameters"],
): "exact" | "prefix" | "glob" | "regex" {
  if (mode === "strict") return "exact";
  if (mode === "loose") return "prefix";
  return fallback?.type ?? "exact";
}

export function projectToolAuditToDraft(
  toolAudit: ProjectCallPermissions["toolAudit"],
): ProjectToolAuditDraft {
  return {
    configured: toolAudit !== undefined,
    enabled: toolAudit?.enabled === true,
    defaultAction: toolAudit?.defaultAction ?? "deny",
    hookCommand: toolAudit?.hook?.command ?? "",
    hookArgs: toolAudit?.hook?.args?.join("\n") ?? "",
    hookEnv: { ...toolAudit?.hook?.env },
    hookTimeoutMs: String(toolAudit?.hook?.timeoutMs ?? 5_000),
    rules: (toolAudit?.rules ?? []).map((rule) =>
      Object.assign({}, rule, {
        enabled: rule.enabled !== false,
        providers: undefined,
        providersText: "",
        commandMatchMode: commandMatchModeFromMatcher(rule.parameters),
        rowId: nextPermissionDraftId("tool-audit-rule"),
      }),
    ),
  };
}

export function projectToolAuditDraftToConfig(draft: ProjectToolAuditDraft) {
  if (!draft.configured) return undefined;
  return {
    enabled: draft.enabled,
    defaultAction: draft.defaultAction,
    rules: draft.rules.map(
      ({ rowId: _rowId, providersText: _providersText, commandMatchMode, ...rule }) => ({
        ...rule,
        providers: undefined,
        ...(rule.parameters
          ? {
              parameters: {
                ...rule.parameters,
                type: matcherTypeFromCommandMode(commandMatchMode, rule.parameters),
              },
            }
          : {}),
        enabled: rule.enabled !== false,
      }),
    ),
    ...(draft.hookCommand.trim()
      ? {
          hook: {
            command: draft.hookCommand.trim(),
            ...(draft.hookArgs.trim()
              ? {
                  args: draft.hookArgs
                    .split("\n")
                    .map((argument) => argument.trim())
                    .filter(Boolean),
                }
              : {}),
            ...(Object.keys(draft.hookEnv).length ? { env: draft.hookEnv } : {}),
            timeoutMs: parseHookTimeout(draft.hookTimeoutMs),
          },
        }
      : {}),
  };
}

export function projectCallPermissionsToDraft(
  permissions: ProjectCallPermissions | null | undefined,
): ProjectCallPermissionsDraft {
  return {
    configured: permissions !== null && permissions !== undefined,
    enabled: permissions?.enabled === true,
    defaultAction: permissions?.defaultAction ?? "deny",
    enforcement: permissions?.enforcement ?? "strict",
    rpcRules: (permissions?.rpcRules ?? []).map((rule) =>
      Object.assign({}, rule, {
        enabled: rule.enabled !== false,
        rowId: nextPermissionDraftId("rpc-rule"),
      }),
    ),
    httpRules: (permissions?.httpRules ?? []).map((rule) =>
      Object.assign({}, rule, {
        enabled: rule.enabled !== false,
        rowId: nextPermissionDraftId("http-rule"),
      }),
    ),
    externalProxy: projectExternalProxyToDraft(permissions?.externalProxy),
    toolAudit: projectToolAuditToDraft(permissions?.toolAudit),
  };
}

function projectExternalProxyToDraft(
  externalProxy: ProjectCallPermissions["externalProxy"],
): ProjectExternalProxyDraft {
  return {
    configured: externalProxy !== undefined,
    enabled: externalProxy?.enabled === true,
    rules: (externalProxy?.rules ?? createDefaultExternalProxyRules()).map((rule) =>
      Object.assign({}, rule, {
        enabled: rule.enabled !== false,
        rowId: nextPermissionDraftId("external-proxy-rule"),
      }),
    ),
  };
}

export function createEnabledProjectCallPermissionsDraft(): ProjectCallPermissionsDraft {
  return projectCallPermissionsToDraft({ enabled: true });
}

function httpRuleDraftToConfig({
  rowId: _rowId,
  ...rule
}: ProjectHttpPermissionRuleDraft): ProjectHttpPermissionRule {
  return {
    ...rule,
    ...(rule.hosts
      ? {
          hosts: rule.hosts.map((host) =>
            host.type === "exact"
              ? { ...host, value: canonicalProjectHttpHost(host.value) ?? host.value }
              : host,
          ),
        }
      : {}),
    enabled: rule.enabled !== false,
  };
}

export function projectCallPermissionsDraftToConfig(
  draft: ProjectCallPermissionsDraft,
): ProjectCallPermissions | undefined {
  if (!draft.configured) return undefined;
  const toolAudit = projectToolAuditDraftToConfig(draft.toolAudit);
  const externalProxy = draft.externalProxy.configured
    ? {
        enabled: draft.externalProxy.enabled,
        rules: draft.externalProxy.rules.map(httpRuleDraftToConfig),
      }
    : undefined;
  return {
    enabled: draft.enabled,
    defaultAction: draft.defaultAction,
    enforcement: draft.enforcement,
    rpcRules: draft.rpcRules.map(({ rowId: _rowId, ...rule }) => ({
      ...rule,
      enabled: rule.enabled !== false,
    })),
    httpRules: draft.httpRules.map(httpRuleDraftToConfig),
    ...(externalProxy ? { externalProxy } : {}),
    ...(toolAudit ? { toolAudit } : {}),
  };
}

function parseHookTimeout(value: string): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 100 && parsed <= 30_000 ? parsed : 5_000;
}

export function createProjectRpcPermissionRuleDraft(): ProjectRpcPermissionRuleDraft {
  const rowId = nextPermissionDraftId("rpc-rule");
  return {
    rowId,
    id: rowId,
    action: "allow",
    target: { type: "exact", value: "" },
    enabled: true,
  };
}

export function createProjectHttpPermissionRuleDraft(): ProjectHttpPermissionRuleDraft {
  const rowId = nextPermissionDraftId("http-rule");
  return {
    rowId,
    id: rowId,
    action: "allow",
    protocols: ["https"],
    hosts: [{ type: "exact", value: "" }],
    methods: ["GET"],
    path: { type: "prefix", value: "/" },
    enabled: true,
  };
}

export function createProjectToolAuditRuleDraft(): ProjectToolAuditRuleDraft {
  const rowId = nextPermissionDraftId("tool-audit-rule");
  return {
    rowId,
    id: rowId,
    action: "allow",
    providersText: "",
    tool: { type: "exact", value: "" },
    parameters: undefined,
    enabled: true,
  };
}
