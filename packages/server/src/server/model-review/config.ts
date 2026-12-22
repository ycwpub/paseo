import {
  resolveModelReviewTarget,
  type ModelReviewConfig,
  type ModelReviewMainModel,
  type ResolvedModelReviewTarget,
} from "@getpaseo/protocol/model-review";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";

export type EffectiveModelReviewConfig = ResolvedModelReviewTarget;

/** Resolve the reviewer that applies to a run; null means review is disabled or unusable. */
export function resolveEffectiveReviewConfig(
  review: ModelReviewConfig | null | undefined,
  scenarios: readonly ModelScenario[],
  mainModel?: ModelReviewMainModel | null,
): EffectiveModelReviewConfig | null {
  return resolveModelReviewTarget(review, scenarios, mainModel);
}
