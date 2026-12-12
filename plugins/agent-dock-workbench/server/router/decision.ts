import { routerDecision, type RouterDecision } from "../../shared/router.js";
export function parseRouterDecision(text: string): {
  decision?: RouterDecision;
  error?: string;
  repaired: boolean;
} {
  const direct = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = direct.indexOf("{");
  const end = direct.lastIndexOf("}");
  const candidates = [direct, ...(start >= 0 && end > start ? [direct.slice(start, end + 1)] : [])];
  for (const [index, candidate] of candidates.entries()) {
    try {
      const parsed = routerDecision.safeParse(JSON.parse(candidate));
      return parsed.success
        ? { decision: parsed.data, repaired: index > 0 }
        : { error: parsed.error.issues[0]?.message, repaired: index > 0 };
    } catch {
      if (index === candidates.length - 1)
        return { error: "决策不是合法 JSON", repaired: index > 0 };
    }
  }
  return { error: "决策不是合法 JSON", repaired: false };
}
