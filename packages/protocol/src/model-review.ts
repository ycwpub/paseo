import { z } from "zod";
import { resolveModelScenarioTarget, type ModelScenario } from "./model-scenarios.js";

export const DEFAULT_MODEL_REVIEW_MAX_ROUNDS = 2;
export const MAX_MODEL_REVIEW_ROUNDS = 10;

export const ModelReviewModeSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type ModelReviewMode = z.infer<typeof ModelReviewModeSchema>;
export const DEFAULT_MODEL_REVIEW_MODE: ModelReviewMode = 2;

/**
 * Reviewer model configuration attached to a model scenario, session, schedule or Lark target.
 * `enabled: false` explicitly disables an inherited scenario-level reviewer; omitting the field
 * inherits from the owning model scenario when present.
 * `mode` selects where the reviewer runs: 0 separate session with the main model, 1 same session
 * with another model, 2 separate session with another model. Legacy configs without `mode` keep
 * the original separate-session reviewer behavior.
 */
export const ModelReviewConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    mode: ModelReviewModeSchema.optional(),
    modelScenarioId: z.string().trim().min(1).max(200).nullable().optional(),
    provider: z.string().trim().min(1).max(200).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    thinkingOptionId: z.string().min(1).nullable().optional(),
    speed: z.string().trim().min(1).max(200).nullable().optional(),
    planMode: z.boolean().nullable().optional(),
    maxRounds: z.number().int().min(1).max(MAX_MODEL_REVIEW_ROUNDS).optional(),
    prompt: z.string().trim().max(20000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.enabled === false) return;
    if ((value.mode ?? DEFAULT_MODEL_REVIEW_MODE) === 0) return;
    if (!value.modelScenarioId && (!value.provider || !value.model)) {
      ctx.addIssue({ code: "custom", message: "请配置审核模型场景或提供方和模型" });
    }
  });
export type ModelReviewConfig = z.infer<typeof ModelReviewConfigSchema>;

export interface ModelReviewMainModel {
  provider: string;
  model: string;
  thinkingOptionId?: string | null;
  speed?: string | null;
  planMode?: boolean | null;
}

export interface ResolvedModelReviewTarget {
  mode: ModelReviewMode;
  provider: string;
  model: string;
  thinkingOptionId: string | null;
  speed: string | null;
  planMode: boolean | null;
  maxRounds: number;
  prompt?: string;
}

interface ResolvedReviewModel {
  provider?: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  speed?: string | null;
  planMode?: boolean | null;
}

function resolveReviewModel(
  config: ModelReviewConfig,
  scenarios: readonly ModelScenario[],
  mode: ModelReviewMode,
  mainModel?: ModelReviewMainModel | null,
): ResolvedReviewModel | null {
  if (mode === 0) {
    if (!mainModel?.provider || !mainModel.model) return null;
    return {
      provider: mainModel.provider,
      model: mainModel.model,
      thinkingOptionId: mainModel.thinkingOptionId ?? null,
      speed: mainModel.speed ?? null,
      planMode: mainModel.planMode ?? null,
    };
  }
  if (!config.modelScenarioId) {
    return {
      provider: config.provider,
      model: config.model,
      thinkingOptionId: config.thinkingOptionId ?? null,
      speed: config.speed ?? null,
      planMode: config.planMode ?? null,
    };
  }
  return resolveModelScenarioTarget(
    {
      modelScenarioId: config.modelScenarioId,
      provider: config.provider,
      model: config.model,
      thinkingOptionId: config.thinkingOptionId ?? undefined,
      speed: config.speed ?? undefined,
      planMode: config.planMode ?? undefined,
    },
    scenarios,
  );
}

/**
 * Resolve the effective reviewer model. Returns null when review is disabled, incomplete or
 * references a missing scenario so callers can fail open and keep the original result.
 */
export function resolveModelReviewTarget(
  config: ModelReviewConfig | null | undefined,
  scenarios: readonly ModelScenario[],
  mainModel?: ModelReviewMainModel | null,
): ResolvedModelReviewTarget | null {
  if (!config || config.enabled === false) return null;
  const mode = config.mode ?? DEFAULT_MODEL_REVIEW_MODE;
  let resolved: ResolvedReviewModel | null;
  try {
    resolved = resolveReviewModel(config, scenarios, mode, mainModel);
  } catch {
    return null;
  }
  if (!resolved?.provider || !resolved.model) return null;
  const maxRounds = Math.min(
    MAX_MODEL_REVIEW_ROUNDS,
    Math.max(1, Math.floor(config.maxRounds ?? DEFAULT_MODEL_REVIEW_MAX_ROUNDS)),
  );
  const prompt = config.prompt?.trim();
  return {
    mode,
    provider: resolved.provider,
    model: resolved.model,
    thinkingOptionId: resolved.thinkingOptionId ?? null,
    speed: resolved.speed ?? null,
    planMode: resolved.planMode ?? null,
    maxRounds,
    ...(prompt ? { prompt } : {}),
  };
}
