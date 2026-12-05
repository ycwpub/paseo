import { z } from "zod";
import { toolCommandMatches } from "./security/tool-command-match.js";
import {
  canonicalProjectHttpHost,
  projectHttpDenyHostAliases,
  projectHttpUnreservedPath,
} from "./project-http-url-identity.js";

export { extractToolCommandHierarchy, tokenizeToolCommand } from "./security/tool-command-match.js";

export const ProjectCallPermissionActionSchema = z.enum(["allow", "deny"]);
export const ProjectCallPermissionEnforcementSchema = z.enum(["managed", "strict"]);
export const ProjectCallPermissionMatcherTypeSchema = z.enum(["exact", "prefix", "glob", "regex"]);

export const ProjectCallPermissionStringMatcherSchema = z
  .object({
    type: ProjectCallPermissionMatcherTypeSchema,
    value: z.string().trim().min(1),
  })
  .passthrough()
  .superRefine((matcher, context) => {
    if (matcher.type !== "regex") return;
    try {
      RegExp(matcher.value, "u").test("");
    } catch {
      context.addIssue({
        code: "custom",
        message: "Invalid regular expression",
        path: ["value"],
      });
    }
  });

export const ProjectRpcPermissionRuleSchema = z
  .object({
    id: z.string().trim().min(1),
    action: ProjectCallPermissionActionSchema,
    target: ProjectCallPermissionStringMatcherSchema,
    enabled: z.boolean().optional(),
  })
  .passthrough();

export const ProjectHttpPermissionRuleSchema = z
  .object({
    id: z.string().trim().min(1),
    action: ProjectCallPermissionActionSchema,
    protocols: z.array(z.enum(["http", "https"])).optional(),
    hosts: z.array(ProjectCallPermissionStringMatcherSchema).optional(),
    ports: z.array(z.number().int().min(1).max(65_535)).optional(),
    methods: z.array(z.string().trim().min(1)).optional(),
    path: ProjectCallPermissionStringMatcherSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .passthrough();

export const ProjectToolAuditHookSchema = z
  .object({
    command: z.string().trim().min(1),
    args: z.array(z.string()).max(64).optional(),
    env: z.record(z.string(), z.string()).optional(),
    timeoutMs: z.number().int().min(100).max(30_000).optional(),
  })
  .passthrough();

export const ProjectToolAuditRuleSchema = z
  .object({
    id: z.string().trim().min(1),
    action: ProjectCallPermissionActionSchema,
    providers: z.array(z.string().trim().min(1)).max(32).optional(),
    tool: ProjectCallPermissionStringMatcherSchema,
    parameters: ProjectCallPermissionStringMatcherSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .passthrough();

export const ProjectToolAuditPolicySchema = z
  .object({
    enabled: z.boolean().optional(),
    defaultAction: ProjectCallPermissionActionSchema.optional(),
    rules: z.array(ProjectToolAuditRuleSchema).optional(),
    hook: ProjectToolAuditHookSchema.optional(),
  })
  .passthrough();

export const ProjectExternalProxyPolicySchema = z
  .object({
    enabled: z.boolean().optional(),
    rules: z.array(ProjectHttpPermissionRuleSchema).optional(),
  })
  .passthrough();

export const ProjectCallPermissionsSchema = z
  .object({
    enabled: z.boolean().optional(),
    defaultAction: ProjectCallPermissionActionSchema.optional(),
    enforcement: ProjectCallPermissionEnforcementSchema.optional(),
    rpcRules: z.array(ProjectRpcPermissionRuleSchema).optional(),
    httpRules: z.array(ProjectHttpPermissionRuleSchema).optional(),
    externalProxy: ProjectExternalProxyPolicySchema.optional(),
    toolAudit: ProjectToolAuditPolicySchema.optional(),
  })
  .passthrough();

export type ProjectCallPermissions = z.infer<typeof ProjectCallPermissionsSchema>;
export type ProjectRpcPermissionRule = z.infer<typeof ProjectRpcPermissionRuleSchema>;
export type ProjectHttpPermissionRule = z.infer<typeof ProjectHttpPermissionRuleSchema>;
export type ProjectToolAuditHook = z.infer<typeof ProjectToolAuditHookSchema>;
export type ProjectToolAuditPolicy = z.infer<typeof ProjectToolAuditPolicySchema>;
export type ProjectToolAuditRule = z.infer<typeof ProjectToolAuditRuleSchema>;
export type ProjectExternalProxyPolicy = z.infer<typeof ProjectExternalProxyPolicySchema>;
export type ProjectCallPermissionStringMatcher = z.infer<
  typeof ProjectCallPermissionStringMatcherSchema
>;

export function createDefaultExternalProxyRules(): ProjectHttpPermissionRule[] {
  return [{ id: "default-allow-all", action: "allow", hosts: [{ type: "glob", value: "*" }] }];
}

const defaultExternalProxyRules = createDefaultExternalProxyRules();

export type ProjectCallRequest =
  | {
      kind: "rpc";
      target: string;
    }
  | {
      kind: "http";
      url: string;
      method: string;
    };

export type ProjectCallPermissionDecisionReason =
  | "policy_disabled"
  | "matched_deny"
  | "matched_allow"
  | "allowlist_miss"
  | "all_layers_allowed"
  | "no_allow_rules"
  | "default_deny"
  | "default_allow";

export interface ProjectCallPermissionDecision {
  allowed: boolean;
  reason: ProjectCallPermissionDecisionReason;
  matchedRuleId: string | null;
  enforcement: "managed" | "strict";
  deniedLayer?: PermissionLayerId | null;
}

export interface ProjectToolAuditRequest {
  provider: string;
  toolName: string;
  parameters?: string;
}

export type ProjectToolAuditDecisionReason =
  | "policy_disabled"
  | "matched_deny"
  | "matched_allow"
  | "default_deny"
  | "default_allow";

export interface ProjectToolAuditDecision {
  allowed: boolean;
  reason: ProjectToolAuditDecisionReason;
  matchedRuleId: string | null;
}

export const PERMISSION_LAYER_IDS = [
  "global_external_proxy",
  "project_external_proxy",
  "global_tool_audit",
  "project_tool_audit",
] as const;
export type PermissionLayerId = (typeof PERMISSION_LAYER_IDS)[number];

export interface PermissionLayerDecision {
  layer: PermissionLayerId;
  status: "neutral" | "allowed" | "denied";
  reason:
    | "policy_disabled"
    | "matched_deny"
    | "matched_allow"
    | "allowlist_miss"
    | "no_allow_rules";
  matchedRuleId: string | null;
}

export interface LayeredPermissionDecision {
  allowed: boolean;
  reason: PermissionLayerDecision["reason"] | "all_layers_allowed";
  deniedLayer: PermissionLayerId | null;
  matchedRuleId: string | null;
  layers: PermissionLayerDecision[];
}

function globPattern(value: string): RegExp {
  const source = value
    .split("*")
    .map((part) => part.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "u");
}

export function projectPermissionStringMatches(
  matcher: ProjectCallPermissionStringMatcher,
  value: string,
): boolean {
  if (matcher.value === "*") return true;
  switch (matcher.type) {
    case "exact":
      return value === matcher.value;
    case "prefix":
      return value.startsWith(matcher.value);
    case "glob":
      return globPattern(matcher.value).test(value);
    case "regex":
      return new RegExp(matcher.value, "u").test(value);
  }
}

function rpcRuleMatches(rule: ProjectRpcPermissionRule, target: string): boolean {
  return rule.enabled !== false && projectPermissionStringMatches(rule.target, target);
}

function normalizedUrlPort(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

export const ProjectHttpsControlLevelSchema = z.enum(["weak", "strong"]);
export type ProjectHttpsControlLevel = z.infer<typeof ProjectHttpsControlLevelSchema>;
export const ProjectHttpsDomainOnlyTargetsSchema = z
  .array(
    z
      .object({
        host: z
          .string()
          .max(253)
          .regex(
            /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/iu,
          ),
        port: z.number().int().min(1).max(65_535),
      })
      .passthrough(),
  )
  .max(128);
export type ProjectHttpsDomainOnlyTargets = z.infer<typeof ProjectHttpsDomainOnlyTargetsSchema>;

function httpRuleHostMatches(rule: ProjectHttpPermissionRule, hostname: string): boolean {
  const host = canonicalProjectHttpHost(hostname);
  if (!host) return false;
  const hosts = rule.action === "deny" ? projectHttpDenyHostAliases(host) : [host];
  return (
    !rule.hosts?.length ||
    rule.hosts.some((matcher) => {
      if (matcher.type === "exact" && matcher.value !== "*") {
        const exact = canonicalProjectHttpHost(matcher.value);
        return exact !== null && hosts.includes(exact);
      }
      return hosts.some((candidate) => projectPermissionStringMatches(matcher, candidate));
    })
  );
}

function httpRulePathMatches(rule: ProjectHttpPermissionRule, pathname: string): boolean {
  if (!rule.path || projectPermissionStringMatches(rule.path, pathname)) return true;
  return (
    rule.action === "deny" &&
    projectPermissionStringMatches(rule.path, projectHttpUnreservedPath(pathname))
  );
}

function httpRuleMatches(
  rule: ProjectHttpPermissionRule,
  request: Extract<ProjectCallRequest, { kind: "http" }>,
  httpsDomainOnly = false,
): boolean {
  if (rule.enabled === false) return false;
  if (httpsDomainOnly && rule.path) return false;
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  const protocol = url.protocol.replace(/:$/u, "");
  if (rule.protocols?.length && !rule.protocols.includes(protocol as "http" | "https")) {
    return false;
  }
  if (!httpRuleHostMatches(rule, url.hostname)) return false;
  if (rule.ports?.length && !rule.ports.includes(normalizedUrlPort(url))) {
    return false;
  }
  if (
    rule.methods?.length &&
    !rule.methods.some((method) => method.toUpperCase() === request.method.toUpperCase())
  ) {
    return false;
  }
  return httpRulePathMatches(rule, url.pathname);
}

function layeredDecision(
  layer: PermissionLayerId,
  enabled: boolean,
  matchingRules: ReadonlyArray<{ id: string; action: "allow" | "deny" }>,
  allRules: ReadonlyArray<{ id: string; action: "allow" | "deny"; enabled?: boolean }>,
): PermissionLayerDecision {
  if (!enabled) {
    return { layer, status: "neutral", reason: "policy_disabled", matchedRuleId: null };
  }
  const denied = matchingRules.find((rule) => rule.action === "deny");
  if (denied) {
    return { layer, status: "denied", reason: "matched_deny", matchedRuleId: denied.id };
  }
  const allowRules = allRules.filter((rule) => rule.enabled !== false && rule.action === "allow");
  if (allowRules.length === 0) {
    return { layer, status: "denied", reason: "allowlist_miss", matchedRuleId: null };
  }
  const allowed = matchingRules.find((rule) => rule.action === "allow");
  return allowed
    ? { layer, status: "allowed", reason: "matched_allow", matchedRuleId: allowed.id }
    : { layer, status: "denied", reason: "allowlist_miss", matchedRuleId: null };
}

export function evaluateHttpPermissionLayer(
  policy: ProjectExternalProxyPolicy | null | undefined,
  request: { url: string; method: string },
  layer: Extract<PermissionLayerId, "global_external_proxy" | "project_external_proxy">,
  httpsDomainOnly = false,
): PermissionLayerDecision {
  if (policy?.enabled !== true) {
    return { layer, status: "neutral", reason: "policy_disabled", matchedRuleId: null };
  }
  const rules = policy.rules ?? defaultExternalProxyRules;
  const matching = rules.filter((rule) =>
    httpRuleMatches(rule, { kind: "http", ...request }, httpsDomainOnly),
  );
  return layeredDecision(layer, true, matching, rules);
}

export function evaluateToolPermissionLayer(
  policy: ProjectToolAuditPolicy | null | undefined,
  request: ProjectToolAuditRequest,
  layer: Extract<PermissionLayerId, "global_tool_audit" | "project_tool_audit">,
): PermissionLayerDecision {
  const rules = policy?.rules ?? [];
  const matching = rules.filter((rule) => toolAuditRuleMatches(rule, request));
  return layeredDecision(layer, policy?.enabled === true, matching, rules);
}

export function combinePermissionLayers(
  layers: readonly PermissionLayerDecision[],
): LayeredPermissionDecision {
  const denied =
    layers.find((layer) => layer.status === "denied" && layer.reason === "matched_deny") ??
    layers.find((layer) => layer.status === "denied");
  return denied
    ? {
        allowed: false,
        reason: denied.reason,
        deniedLayer: denied.layer,
        matchedRuleId: denied.matchedRuleId,
        layers: [...layers],
      }
    : {
        allowed: true,
        reason: "all_layers_allowed",
        deniedLayer: null,
        matchedRuleId:
          layers.toReversed().find((layer) => layer.matchedRuleId)?.matchedRuleId ?? null,
        layers: [...layers],
      };
}

export function evaluateProjectCallPermission(
  policy: ProjectCallPermissions | null | undefined,
  request: ProjectCallRequest,
  httpsDomainOnly = false,
): ProjectCallPermissionDecision {
  const enforcement = policy?.enforcement ?? "managed";
  if (policy?.enabled !== true) {
    return {
      allowed: true,
      reason: "policy_disabled",
      matchedRuleId: null,
      enforcement,
    };
  }

  const matchingRules =
    request.kind === "rpc"
      ? (policy.rpcRules ?? []).filter((rule) => rpcRuleMatches(rule, request.target))
      : (policy.httpRules ?? []).filter((rule) => httpRuleMatches(rule, request, httpsDomainOnly));
  const denied = matchingRules.find((rule) => rule.action === "deny");
  if (denied) {
    return {
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: denied.id,
      enforcement,
    };
  }
  const allowed = matchingRules.find((rule) => rule.action === "allow");
  if (allowed) {
    return {
      allowed: true,
      reason: "matched_allow",
      matchedRuleId: allowed.id,
      enforcement,
    };
  }
  const defaultAction = policy.defaultAction ?? "deny";
  return {
    allowed: defaultAction === "allow",
    reason: defaultAction === "allow" ? "default_allow" : "default_deny",
    matchedRuleId: null,
    enforcement,
  };
}

function toolAuditRuleMatches(
  rule: ProjectToolAuditRule,
  request: ProjectToolAuditRequest,
): boolean {
  if (rule.enabled === false) return false;
  if (!projectPermissionStringMatches(rule.tool, request.toolName)) return false;
  if (!rule.parameters) return true;
  if (rule.parameters.type === "exact" || rule.parameters.type === "prefix") {
    return toolCommandMatches(
      rule.parameters.value,
      request.parameters ?? "",
      rule.parameters.type === "exact" ? "strict" : "loose",
    );
  }
  return projectPermissionStringMatches(rule.parameters, request.parameters ?? "");
}

export function evaluateProjectToolAuditPermission(
  policy: ProjectToolAuditPolicy | null | undefined,
  request: ProjectToolAuditRequest,
): ProjectToolAuditDecision {
  if (policy?.enabled !== true) {
    return {
      allowed: true,
      reason: "policy_disabled",
      matchedRuleId: null,
    };
  }

  const matchingRules = (policy.rules ?? []).filter((rule) => toolAuditRuleMatches(rule, request));
  const denied = matchingRules.find((rule) => rule.action === "deny");
  if (denied) {
    return {
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: denied.id,
    };
  }
  const allowed = matchingRules.find((rule) => rule.action === "allow");
  if (allowed) {
    return {
      allowed: true,
      reason: "matched_allow",
      matchedRuleId: allowed.id,
    };
  }
  return {
    allowed: false,
    reason: "default_deny",
    matchedRuleId: null,
  };
}
