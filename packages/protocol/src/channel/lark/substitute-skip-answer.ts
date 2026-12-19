export const LARK_SUBSTITUTE_SKIP_ANSWER = "<paseo-no-substitute-answer />";

export interface LarkSubstituteSkipAnswer {
  /** The model's specific reason for not answering, when it provided one. */
  reason: string | null;
}

const SELF_CLOSING_SKIP_ANSWER =
  /^<paseo-no-substitute-answer(?:\s+reason\s*=\s*(?:"([^"]*)"|'([^']*)'))?\s*\/>$/iu;
const PAIRED_SKIP_ANSWER =
  /^<paseo-no-substitute-answer(?:\s+reason\s*=\s*(?:"([^"]*)"|'([^']*)'))?\s*>([\s\S]*?)<\/paseo-no-substitute-answer>$/iu;

function normalizeSkipReason(value: string | undefined): string | null {
  const reason = value?.trim();
  return reason ? reason : null;
}

function readAttributeReason(quoted: string | undefined, singleQuoted: string | undefined) {
  return normalizeSkipReason(quoted ?? singleQuoted);
}

/**
 * Recognizes a whole-message substitute skip reply. Legacy tag-only replies stay valid, and the
 * model may attach a reason either inside the paired tag or in a `reason` attribute.
 */
export function parseLarkSubstituteSkipAnswer(
  message: string | null | undefined,
): LarkSubstituteSkipAnswer | null {
  if (!message) return null;
  const trimmed = message.trim();
  const paired = PAIRED_SKIP_ANSWER.exec(trimmed);
  if (paired) {
    const bodyReason = normalizeSkipReason(paired[3]);
    return { reason: bodyReason ?? readAttributeReason(paired[1], paired[2]) };
  }
  const selfClosing = SELF_CLOSING_SKIP_ANSWER.exec(trimmed);
  if (selfClosing) {
    return { reason: readAttributeReason(selfClosing[1], selfClosing[2]) };
  }
  return null;
}
