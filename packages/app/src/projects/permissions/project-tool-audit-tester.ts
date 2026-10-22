import { evaluateToolPermissionLayer } from "@getpaseo/protocol/messages";
import {
  projectToolAuditDraftToConfig,
  type ProjectToolAuditDraft,
} from "./project-call-permissions-model";

export interface ProjectToolAuditTestInput {
  provider: string;
  toolName: string;
  command: string;
}

export interface ProjectToolAuditTestResult {
  outcome: "matched_allow" | "matched_deny" | "not_matched";
  allowed: boolean;
  matchedRuleId: string | null;
  message: string;
}

export function testProjectToolAuditRules(
  draft: ProjectToolAuditDraft,
  input: ProjectToolAuditTestInput,
): ProjectToolAuditTestResult {
  const config = projectToolAuditDraftToConfig({ ...draft, configured: true, enabled: true });
  const decision = evaluateToolPermissionLayer(
    config,
    {
      provider: input.provider.trim(),
      toolName: input.toolName.trim(),
      parameters: input.command.trim(),
    },
    "global_tool_audit",
  );
  const matchedRule = config?.rules?.find((rule) => rule.id === decision.matchedRuleId);
  if (matchedRule?.action === "deny") {
    return {
      outcome: "matched_deny",
      allowed: false,
      matchedRuleId: matchedRule.id,
      message: `命中黑名单规则 ${matchedRule.id}，拒绝调用`,
    };
  }
  if (matchedRule?.action === "allow") {
    return {
      outcome: "matched_allow",
      allowed: true,
      matchedRuleId: matchedRule.id,
      message: `命中白名单规则 ${matchedRule.id}，允许调用`,
    };
  }
  return {
    outcome: "not_matched",
    allowed: false,
    matchedRuleId: null,
    message: "没有命中白名单或黑名单规则",
  };
}
