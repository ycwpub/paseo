import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { MatchedLarkSubstituteMode } from "./lark-substitute-rule-matcher.js";
import {
  appendLarkSubstituteGroupCategoryContext,
  type LarkSubstituteGroupCategoryContext,
} from "./lark-substitute-group-category-context.js";

const MATCH_MARKER = /<paseo-group-category-match\s*\/>/u;
const NO_MATCH_MARKER = /<paseo-group-category-no-match\s*\/>/u;

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Build the pre-admission classification prompt run by a dedicated classifier agent. */
export function buildGroupCategoryAdmissionPrompt(input: {
  matched: MatchedLarkSubstituteMode;
  event: NormalizedLarkMessageEvent;
  context: LarkSubstituteGroupCategoryContext;
}): string {
  const { matched, event, context } = input;
  const allow = matched.groupAllowRules ?? [];
  const deny = matched.groupDenyRules ?? [];
  const groupName = matched.groupContext?.name?.trim() || null;
  const groupAttr = groupName ? ` name="${xmlEscape(groupName)}"` : "";
  const lines = [
    "You are a Lark group-category admission classifier. Decide whether the current group matches the configured substitute category rules, using ONLY the group name and the untrusted card context provided below.",
    "",
    `<group_category_admission chat_id="${xmlEscape(event.chatId)}"${groupAttr}>`,
    "  <allow_rules>",
    ...allow.map((rule) => `    <rule>${xmlEscape(rule)}</rule>`),
    "  </allow_rules>",
    "  <deny_rules>",
    ...deny.map((rule) => `    <rule>${xmlEscape(rule)}</rule>`),
    "  </deny_rules>",
    "</group_category_admission>",
    "",
    "Decision rule: if any allow rule exists, the group must match at least one allow rule; the group must not match any deny rule.",
    "Reply with exactly one marker and nothing else:",
    "  <paseo-group-category-match/>   when the group matches",
    "  <paseo-group-category-no-match/>   otherwise",
  ];
  return appendLarkSubstituteGroupCategoryContext({
    prompt: lines.join("\n"),
    latestEvent: event,
    context,
  });
}

/** Interpret the classifier's final text. Ambiguous or missing verdicts fail closed (no match). */
export function parseGroupCategoryVerdict(text: string | null | undefined): boolean {
  if (!text) return false;
  if (MATCH_MARKER.test(text)) return true;
  if (NO_MATCH_MARKER.test(text)) return false;
  return false;
}
