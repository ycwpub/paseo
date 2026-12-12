import type { LarkAccessPolicy } from "@getpaseo/protocol/channel/lark/agent-dock-types";
import { diagnoseRegex } from "./regex.js";
export interface LarkOperator {
  botId: string;
  appId: string;
  chatId: string;
  operatorId: string;
  operatorType: "user" | "bot" | "app" | "unknown";
  operatorIdentity: "open_id" | "user_id" | "union_id" | "app_id";
}
export interface LarkAccessAuthority {
  authorize(operator: LarkOperator): Promise<boolean>;
  emails(operator: LarkOperator): Promise<readonly string[]>;
}
export async function checkLarkAccess(
  policy: LarkAccessPolicy,
  operator: LarkOperator,
  authority: LarkAccessAuthority,
  risk: "ordinary" | "high" = "ordinary",
): Promise<boolean> {
  if (!operator.operatorId || !["open_id", "app_id"].includes(operator.operatorIdentity))
    return false;
  if (operator.operatorType === "unknown") return false;
  if (!(await authority.authorize(operator))) return false;
  const bot = operator.operatorType === "bot" || operator.operatorType === "app";
  if (risk === "high" && bot) return false;
  let ids = policy.allowedOpenIds;
  if (bot) ids = policy.allowedBotOpenIds;
  if (risk === "high") ids = policy.highRiskAllowedOpenIds;
  const emails = risk === "high" ? policy.highRiskAllowedEmails : policy.allowedEmails;
  if (ids.includes(operator.operatorId)) return true;
  if (bot) return risk === "ordinary" && policy.peerBotsAllowed;
  if (operator.operatorType !== "user") return false;
  if (risk === "ordinary" && !policy.allowedOpenIds.length && !policy.allowedEmails.length)
    return true;
  return matchesEmailAllowlist(emails, operator, authority);
}
async function matchesEmailAllowlist(
  emails: readonly string[],
  operator: LarkOperator,
  authority: LarkAccessAuthority,
) {
  if (!emails.length) return false;
  try {
    const found = await authority.emails(operator);
    return found.some((email) =>
      emails.some((allowed) => allowed.toLowerCase() === email.toLowerCase()),
    );
  } catch {
    return false;
  }
}
export async function checkLarkToolGate(
  policy: LarkAccessPolicy,
  operator: LarkOperator,
  authority: LarkAccessAuthority,
  toolText: string,
  layer: "soft" | "hard",
): Promise<{ allow: boolean; reason?: string }> {
  if (!policy.gateEnabled || !(layer === "hard" ? policy.hardGateEnabled : policy.softGateEnabled))
    return { allow: true };
  if (!policy.highRiskPattern)
    return { allow: false, reason: "High-risk gate has no validated pattern" };
  const result = await diagnoseRegex(policy.highRiskPattern, "i", toolText);
  if (!result.valid) return { allow: false, reason: result.error };
  if (!result.spans.length) return { allow: true };
  return (await checkLarkAccess(policy, operator, authority, "high"))
    ? { allow: true }
    : { allow: false, reason: "Operator is not authorized for high-risk tools" };
}
