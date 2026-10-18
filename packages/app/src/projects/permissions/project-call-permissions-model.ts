import type {
  ProjectCallPermissions,
  ProjectHttpPermissionRule,
  ProjectRpcPermissionRule,
  ProjectToolAuditRule,
} from "@getpaseo/protocol/messages";

export interface ProjectRpcPermissionRuleDraft extends ProjectRpcPermissionRule {
  rowId: string;
}

export interface ProjectHttpPermissionRuleDraft extends ProjectHttpPermissionRule {
  rowId: string;
}

export interface ProjectToolAuditRuleDraft extends ProjectToolAuditRule {
  rowId: string;
  providersText: string;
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
        providersText: rule.providers?.join(", ") ?? "",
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
    rules: draft.rules.map(({ rowId: _rowId, providersText, ...rule }) => ({
      ...rule,
      ...(providersText.trim()
        ? {
            providers: providersText
              .split(",")
              .map((provider) => provider.trim())
              .filter(Boolean),
          }
        : { providers: undefined }),
      enabled: rule.enabled !== false,
    })),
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
    externalProxy: {
      configured: permissions?.externalProxy !== undefined,
      enabled: permissions?.externalProxy?.enabled === true,
      rules: (permissions?.externalProxy?.rules ?? []).map((rule) =>
        Object.assign({}, rule, {
          enabled: rule.enabled !== false,
          rowId: nextPermissionDraftId("external-proxy-rule"),
        }),
      ),
    },
    toolAudit: projectToolAuditToDraft(permissions?.toolAudit),
  };
}

export function createEnabledProjectCallPermissionsDraft(): ProjectCallPermissionsDraft {
  return {
    configured: true,
    enabled: true,
    defaultAction: "deny",
    enforcement: "strict",
    rpcRules: [],
    httpRules: [],
    externalProxy: {
      configured: false,
      enabled: false,
      rules: [],
    },
    toolAudit: {
      configured: false,
      enabled: false,
      defaultAction: "deny",
      hookCommand: "",
      hookArgs: "",
      hookEnv: {},
      hookTimeoutMs: "5000",
      rules: [],
    },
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
        rules: draft.externalProxy.rules.map(({ rowId: _rowId, ...rule }) => ({
          ...rule,
          enabled: rule.enabled !== false,
        })),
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
    httpRules: draft.httpRules.map(({ rowId: _rowId, ...rule }) => ({
      ...rule,
      enabled: rule.enabled !== false,
    })),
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
