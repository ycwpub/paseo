import type { AgentStreamEvent } from "./agent-sdk-types.js";

export const ARK_OVERLOAD_AUTO_CONTINUE_PROMPT = "继续";
export const ARK_OVERLOAD_AUTO_CONTINUE_MESSAGE_PREFIX = "ark-overload-continue-";
export const ARK_OVERLOAD_AUTO_CONTINUE_MAX_ATTEMPTS = 5;

const OVERLOAD_PATTERNS = [
  /访问量过大/u,
  /\(\s*3004\s*\)/u,
  /(?:error|code)\s*[:=]?\s*3004\b/iu,
  /\b3004\b/u,
  /\b429\b/u,
  /too many requests/iu,
  /exceeded retry limit/iu,
  /rate[-_ ]?limit/iu,
];

export type ArkOverloadFailure = Pick<
  Extract<AgentStreamEvent, { type: "turn_failed" }>,
  "error" | "code" | "diagnostic"
>;

/** Text-level Ark capacity/overload match shared by auto-continue and model failover. */
export function isArkOverloadText(text: string): boolean {
  return OVERLOAD_PATTERNS.some((pattern) => pattern.test(text));
}

/** Matches Ark capacity/overload failures that are safe to retry after a delay. */
export function isArkOverloadError(failure: ArkOverloadFailure): boolean {
  if (failure.code?.trim() === "3004" || failure.code?.trim() === "429") return true;
  const text = [failure.error, failure.diagnostic].filter(Boolean).join("\n");
  return isArkOverloadText(text);
}

export function formatArkOverloadWaitDetail(delayMs: number, attempt: number, max: number) {
  const seconds = Math.max(1, Math.round(delayMs / 1000));
  return `模型访问量过大，${seconds} 秒后自动继续（${attempt}/${max}）`;
}
