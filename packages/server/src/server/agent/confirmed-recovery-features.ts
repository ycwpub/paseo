import { isDeepStrictEqual } from "node:util";
import type { AgentFeature, AgentSession } from "./agent-sdk-types.js";

type EffectiveFeature = Pick<AgentFeature, "id" | "type" | "value">;

export function captureRecoveryFeatures(session: AgentSession): EffectiveFeature[] {
  if (!session.setFeature) return [];
  return (session.features ?? []).map(({ id, type, value }) => ({ id, type, value }));
}

export async function restoreRecoveryFeatures(
  session: AgentSession,
  features: EffectiveFeature[],
  check: () => Promise<boolean>,
): Promise<boolean> {
  for (const original of features) {
    if (!(await check())) return false;
    const current = session.features?.find(
      (feature) => feature.id === original.id && feature.type === original.type,
    );
    if (!current || isDeepStrictEqual(current.value, original.value)) continue;
    if (!session.setFeature) return false;
    await session.setFeature(original.id, original.value);
    if (!(await check())) return false;
  }
  return true;
}
