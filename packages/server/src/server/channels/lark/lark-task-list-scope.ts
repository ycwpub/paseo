import type { LarkTaskListScope } from "@getpaseo/protocol/messages";
import type {
  LarkAudienceRuleEvaluation,
  LarkMessageRuleEvaluation,
} from "./lark-message-rule-matcher.js";

export function getLarkMessageRejectionReason(input: {
  triggered?: boolean;
  active: boolean;
  audiencePasses: boolean;
  audienceFailureReason?: string | null;
  messagePasses: boolean;
  messageFailureReason?: string | null;
}): string | null {
  if (input.triggered === false) return "未触发替身（群消息未提及授权用户）";
  if (!input.active) return "不在处理时间范围内";
  if (!input.audiencePasses) {
    return input.audienceFailureReason ?? "群或用户规则未通过（白名单未命中或黑名单命中）";
  }
  if (!input.messagePasses) {
    return input.messageFailureReason ?? "消息规则未通过（白名单未命中或黑名单命中）";
  }
  return null;
}

export function shouldRecordLarkWhitelistTask(
  scope: LarkTaskListScope | undefined,
  audience: LarkAudienceRuleEvaluation,
  message?: LarkMessageRuleEvaluation,
): boolean {
  // COMPAT(larkTaskListScope): added in v0.19.2, remove fallback after 2027-12-09.
  switch (scope ?? "processed") {
    case "processed":
      return false;
    case "group_whitelist":
      return audience.groupWhitelistMatched;
    case "group_user_whitelist":
      return audience.groupUserWhitelistMatched;
    case "group_user_message_whitelist":
      return (
        audience.groupUserWhitelistMatched &&
        Boolean(message && (!message.allowExists || message.staticAllow))
      );
  }
}
