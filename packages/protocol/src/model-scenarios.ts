import { z } from "zod";
import { ModelReviewConfigSchema, type ModelReviewConfig } from "./model-review.js";

const modelParameterShape = {
  thinkingOptionId: z.string().min(1).nullable().optional(),
  speed: z.string().trim().min(1).max(200).nullable().optional(),
  planMode: z.boolean().nullable().optional(),
};
export const ModelCandidateSchema = z
  .object({
    provider: z.string().trim().default(""),
    model: z.string().trim().default(""),
    // Lower numbers run first, matching the aggregator model list convention.
    priority: z.number().int().min(0).max(1000000).default(100),
    modelScenarioId: z.string().trim().min(1).max(200).nullable().optional(),
    ...modelParameterShape,
  })
  .superRefine((value, ctx) => {
    if (!value.modelScenarioId && (!value.provider || !value.model))
      ctx.addIssue({ code: "custom", message: "请选择模型场景或提供方和模型" });
  });
export type ModelCandidate = z.infer<typeof ModelCandidateSchema>;
export const ModelCandidatesSchema = z
  .array(ModelCandidateSchema)
  .min(1)
  .max(20)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const key = item.modelScenarioId
        ? JSON.stringify(["scenario", item.modelScenarioId])
        : JSON.stringify([item.provider, item.model]);
      if (seen.has(key))
        ctx.addIssue({ code: "custom", path: [index], message: "Provider 和模型组合重复" });
      seen.add(key);
    });
  });
export function orderedModelCandidates(target: {
  models?: readonly ModelCandidate[] | null;
  provider?: string | null;
  model?: string | null;
}): ModelCandidate[] {
  if (target.models?.length) return [...target.models].sort((a, b) => a.priority - b.priority);
  return target.provider && target.model
    ? [{ provider: target.provider, model: target.model, priority: 100 }]
    : [];
}

/**
 * Multi-model fallback is intentionally scoped to ONE provider. Switching
 * provider rebuilds the agent runtime/session and is far more expensive than
 * switching models inside the same provider, so cross-provider candidates are
 * not a supported failover path.
 *
 * This is the lenient read/runtime normalization: it keeps only candidates
 * sharing the primary (smallest priority number) candidate's provider and
 * converges legacy mixed-provider configurations to that provider. It must
 * never throw for persisted data so old configs still load.
 */
export function convergeCandidatesToPrimaryProvider(
  models: readonly ModelCandidate[] | null | undefined,
): ModelCandidate[] {
  const ordered = orderedModelCandidates({ models: models ?? undefined });
  const primaryProvider = ordered[0]?.provider;
  if (!primaryProvider) return ordered;
  return ordered.filter((candidate) => candidate.provider === primaryProvider);
}

export interface ModelScenarioProviderConflict {
  id: string;
  name: string;
  providers: string[];
}

/**
 * Expand every scenario reference and report scenarios whose resolved
 * candidates span more than one provider. Used by the strict write gate.
 * Missing/circular references are left to the schema/reference validators.
 */
export function findModelScenarioProviderConflicts(
  scenarios: readonly ModelScenario[],
): ModelScenarioProviderConflict[] {
  const conflicts: ModelScenarioProviderConflict[] = [];
  for (const scenario of scenarios) {
    let models: readonly ModelCandidate[] | null | undefined;
    try {
      // Use the pure (non-converging) resolver so mixed providers are visible.
      models = resolveScenarioTarget<ScenarioTarget>(
        { modelScenarioId: scenario.id },
        scenarios,
        [],
      ).models;
    } catch {
      continue;
    }
    const providers = [
      ...new Set(
        (models ?? [])
          .map((candidate) => candidate.provider)
          .filter((provider): provider is string => Boolean(provider)),
      ),
    ];
    if (providers.length > 1) {
      conflicts.push({ id: scenario.id, name: scenario.name || scenario.id, providers });
    }
  }
  return conflicts;
}

export function formatModelScenarioProviderConflicts(
  conflicts: readonly ModelScenarioProviderConflict[],
): string {
  return [
    "同一模型场景的候选必须属于同一个 Provider，不能跨 Provider 降级（切换 Provider 成本过高），请改为同一 Provider 下的多个模型：",
    ...conflicts.map(
      (conflict) => `「${conflict.name}」包含多个 Provider：${conflict.providers.join("、")}`,
    ),
  ].join("");
}

/**
 * Strict write-time validation. New/edited scenarios must not span providers.
 * `allowIds` lets the server preserve pre-existing legacy conflicts for
 * unrelated edits instead of blocking the whole config patch.
 */
export function assertModelScenariosSingleProvider(
  scenarios: readonly ModelScenario[],
  options: { allowIds?: ReadonlySet<string> } = {},
): void {
  const conflicts = findModelScenarioProviderConflicts(scenarios).filter(
    (conflict) => !options.allowIds?.has(conflict.id),
  );
  if (conflicts.length > 0) throw new Error(formatModelScenarioProviderConflicts(conflicts));
}

/**
 * Same-provider check for a TASK-LEVEL inline candidate list (Lark commands,
 * schedules, substitute modes, processors, ...). Scenario references are
 * expanded through the lenient (non-converging) resolver so a list that mixes
 * concrete rows with references to other providers is still detected. Missing
 * or circular references fall back to the concrete providers and are left to
 * the reference/schema validators.
 */
export function findCandidateListProviderConflict(
  models: readonly ModelCandidate[] | null | undefined,
  scenarios: readonly ModelScenario[] = [],
): { providers: string[] } | null {
  if (!models?.length) return null;
  let expanded: readonly ModelCandidate[];
  try {
    expanded = resolveScenarioTarget<ScenarioTarget>({ models }, scenarios, []).models ?? models;
  } catch {
    expanded = models;
  }
  const providers = [
    ...new Set(
      expanded
        .map((candidate) => candidate.provider)
        .filter((provider): provider is string => Boolean(provider)),
    ),
  ];
  return providers.length > 1 ? { providers } : null;
}

export function formatCandidateListProviderConflict(providers: readonly string[]): string {
  return `同一任务的候选模型必须属于同一个 Provider，不能跨 Provider 降级（切换 Provider 成本过高），请改为同一 Provider 下的多个模型：当前包含 ${providers.join("、")}`;
}

export function assertCandidateListSingleProvider(
  models: readonly ModelCandidate[] | null | undefined,
  scenarios: readonly ModelScenario[] = [],
): void {
  const conflict = findCandidateListProviderConflict(models, scenarios);
  if (conflict) throw new Error(formatCandidateListProviderConflict(conflict.providers));
}

/**
 * Write policy for task-level inline candidate lists. New writes are strict;
 * when the previously stored list was already a legacy mixed-provider list,
 * keep accepting saves (unrelated edits and legacy re-saves) so old configs
 * are not locked out. Runtime reads converge the list to the primary provider.
 */
export function assertCandidateListSingleProviderForWrite(
  models: readonly ModelCandidate[] | null | undefined,
  legacyModels?: readonly ModelCandidate[] | null,
  scenarios: readonly ModelScenario[] = [],
): void {
  const conflict = findCandidateListProviderConflict(models, scenarios);
  if (!conflict) return;
  if (findCandidateListProviderConflict(legacyModels, scenarios)) return;
  throw new Error(formatCandidateListProviderConflict(conflict.providers));
}

export const ModelScenarioExecutionParametersSchema = z.object({
  models: ModelCandidatesSchema.nullable().optional(),
  speed: modelParameterShape.speed,
  planMode: modelParameterShape.planMode,
});
export type ModelScenarioExecutionParameters = z.infer<
  typeof ModelScenarioExecutionParametersSchema
>;

export const ModelScenarioSchema = z
  .object({
    ...ModelScenarioExecutionParametersSchema.shape,
    id: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(200),
    provider: z.string().trim().min(1).default(""),
    model: z.string().trim().min(1).default(""),
    thinkingOptionId: z.string().min(1).nullable(),
    // Lazy keeps the model-scenarios <-> model-review module cycle safe at evaluation time.
    review: z.lazy(() => ModelReviewConfigSchema).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.models?.length && (!value.provider || !value.model))
      ctx.addIssue({ code: "custom", message: "请配置模型候选或 Provider 和模型" });
  });
export type ModelScenario = z.infer<typeof ModelScenarioSchema>;
export const ModelScenariosSchema = z.array(ModelScenarioSchema).superRefine((items, ctx) => {
  const ids = new Set<string>();
  items.forEach((item, index) => {
    if (ids.has(item.id))
      ctx.addIssue({ code: "custom", path: [index, "id"], message: "模型场景 ID 重复" });
    ids.add(item.id);
    try {
      resolveModelScenarioTarget({ modelScenarioId: item.id }, items);
    } catch (error) {
      ctx.addIssue({ code: "custom", path: [index, "models"], message: String(error) });
    }
  });
});

interface ScenarioTarget extends Omit<ModelScenarioExecutionParameters, "models"> {
  models?: readonly ModelCandidate[] | null;
  modelScenarioId?: string | null;
  provider?: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
  review?: ModelReviewConfig | null;
}

export function resolveModelScenarioTarget<T extends ScenarioTarget>(
  target: T,
  scenarios: readonly ModelScenario[],
): T {
  const resolved = resolveScenarioTarget(target, scenarios, []);
  // Runtime/read normalization: only same-provider candidates survive. Legacy
  // mixed-provider configs converge to the highest-priority provider.
  if (!resolved.models?.length) return resolved;
  const models = convergeCandidatesToPrimaryProvider(resolved.models);
  const primary = models[0];
  if (!primary) return resolved;
  return { ...resolved, models, provider: primary.provider, model: primary.model };
}
function resolveScenarioTarget<T extends ScenarioTarget>(
  target: T,
  scenarios: readonly ModelScenario[],
  path: readonly string[],
): T {
  if (!target.modelScenarioId) {
    if (!target.models?.length) return target;
    const models = resolveCandidates(target.models, scenarios, path);
    const primary = orderedModelCandidates({ models })[0]!;
    return { ...target, models, provider: primary.provider, model: primary.model };
  }
  if (path.includes(target.modelScenarioId))
    throw new Error(`模型场景循环引用：${[...path, target.modelScenarioId].join(" → ")}`);
  const scenario = scenarios.find((item) => item.id === target.modelScenarioId);
  if (!scenario) throw new Error(`模型场景不存在：${target.modelScenarioId}`);
  const models = scenario.models?.length
    ? resolveCandidates(scenario.models, scenarios, [...path, scenario.id])
    : undefined;
  const primary = orderedModelCandidates({ ...scenario, models })[0]!;
  return {
    ...target,
    provider: primary.provider,
    model: primary.model,
    models,
    thinkingOptionId: target.thinkingOptionId ?? scenario.thinkingOptionId,
    speed: target.speed ?? scenario.speed ?? null,
    planMode: target.planMode ?? scenario.planMode ?? null,
    review: target.review ?? scenario.review,
  };
}

function resolveCandidates(
  models: readonly ModelCandidate[],
  scenarios: readonly ModelScenario[],
  path: readonly string[],
): ModelCandidate[] {
  if (!models.some((candidate) => candidate.modelScenarioId)) return [...models];
  return orderedModelCandidates({ models }).flatMap((candidate) => {
    if (!candidate.modelScenarioId) return [candidate];
    const scene = resolveScenarioTarget(
      { modelScenarioId: candidate.modelScenarioId },
      scenarios,
      path,
    ) as ScenarioTarget;
    return orderedModelCandidates(scene).map((inner) => {
      const parameters = modelCandidateTarget(scene, inner);
      return {
        provider: inner.provider,
        model: inner.model,
        priority: candidate.priority,
        thinkingOptionId: candidate.thinkingOptionId ?? parameters.thinkingOptionId ?? null,
        speed: candidate.speed ?? parameters.speed ?? null,
        planMode: candidate.planMode ?? parameters.planMode ?? null,
      };
    });
  });
}

export function modelCandidateTarget<T extends ScenarioTarget>(
  target: T,
  candidate: ModelCandidate,
): T & ModelCandidate {
  const inheritedThinking =
    candidate.provider === target.provider ? (target.thinkingOptionId ?? null) : null;
  return {
    ...target,
    ...candidate,
    thinkingOptionId:
      candidate.thinkingOptionId !== undefined ? candidate.thinkingOptionId : inheritedThinking,
    speed: candidate.speed !== undefined ? candidate.speed : target.speed,
    planMode: candidate.planMode !== undefined ? candidate.planMode : target.planMode,
  };
}

export function modelScenarioProviderOptions(
  target: Pick<ModelScenarioExecutionParameters, "speed" | "planMode"> & {
    provider?: string | null;
  },
): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  if (target.speed != null) {
    if (target.provider === "codex") options.service_tier = target.speed;
    else options.fast_mode = target.speed !== "default";
  }
  if (target.planMode != null) options.plan_mode = target.planMode;
  return options;
}
export function modelScenarioOptionsMatch(
  expected: Record<string, unknown>,
  actual?: Record<string, unknown> | null,
  reported?: Record<string, unknown> | null,
): boolean {
  const normalize = (value: unknown) => (value === "priority" ? "fast" : value);
  return ["service_tier", "fast_mode", "plan_mode"].every(
    (key) =>
      normalize(expected[key]) === normalize(actual?.[key]) &&
      (expected[key] == null ||
        reported?.[key] == null ||
        normalize(expected[key]) === normalize(reported[key])),
  );
}

interface ScenarioAgent {
  provider: string;
  effectiveOptions?: Record<string, unknown> | null;
  config?: {
    model?: string | null;
    thinkingOptionId?: string | null;
    providerOptions?: Record<string, unknown> | null;
  } | null;
  runtimeInfo?: { provider?: string; model?: string | null; thinkingOptionId?: string | null };
}
function scenarioRuntimeMatches(effective: ScenarioTarget, runtime: ScenarioAgent["runtimeInfo"]) {
  return (
    (!runtime?.provider || runtime.provider === effective.provider) &&
    (!runtime?.model || runtime.model === effective.model) &&
    (!effective.thinkingOptionId ||
      !runtime?.thinkingOptionId ||
      runtime.thinkingOptionId === effective.thinkingOptionId)
  );
}
export function modelScenarioAgentMatches(
  target: ScenarioTarget,
  scenarios: readonly ModelScenario[],
  agent: ScenarioAgent,
): boolean {
  if (!target.modelScenarioId && !target.models?.length)
    return modelScenarioOptionsMatch(
      modelScenarioProviderOptions(target),
      agent.config?.providerOptions,
      agent.effectiveOptions,
    );
  const effective = resolveModelScenarioTarget(target, scenarios);
  const candidates = effective.models?.filter(
    (item) => item.provider === agent.provider && item.model === agent.config?.model,
  );
  if (effective.models?.length && !candidates?.length) return false;
  const selections = candidates?.length
    ? candidates.map((candidate) => modelCandidateTarget(effective, candidate))
    : [effective];
  return selections.some(
    (selected) =>
      agent.provider === selected.provider &&
      agent.config?.model === selected.model &&
      (agent.config?.thinkingOptionId ?? null) === (selected.thinkingOptionId ?? null) &&
      modelScenarioOptionsMatch(
        modelScenarioProviderOptions(selected),
        agent.config?.providerOptions,
        agent.effectiveOptions,
      ) &&
      scenarioRuntimeMatches(selected, agent.runtimeInfo),
  );
}

interface ScenarioConfiguration {
  id: string;
  name?: string | null;
  enabled: boolean;
  target: ScenarioTarget;
}
interface ScenarioCommand extends ScenarioConfiguration {
  targetMode?: "inherit" | "custom";
  botId?: string | null;
  identity?: { type: "bot"; botId: string } | { type: "user"; accountId: string };
}
export interface ModelScenarioReference {
  scenarioId: string;
  id: string;
  name: string;
  kind: "bot" | "command" | "processor" | "mode" | "scenario" | "schedule";
  enabled: boolean;
}
export interface ModelScenarioReferenceSources {
  bots: readonly ScenarioConfiguration[];
  commands: readonly ScenarioCommand[];
  processors: readonly ScenarioConfiguration[];
  modes: readonly ScenarioConfiguration[];
  scenarios?: readonly ModelScenario[];
  schedules?: readonly {
    id: string;
    name?: string | null;
    status: string;
    target: {
      type: string;
      config?: {
        modelScenarioId?: string | null;
        models?: readonly ModelCandidate[] | null;
      };
      agentId?: string;
    };
  }[];
}
export function collectModelScenarioReferences(
  sources: ModelScenarioReferenceSources,
): ModelScenarioReference[] {
  const references: ModelScenarioReference[] = [];
  function add(
    item: ScenarioConfiguration,
    kind: ModelScenarioReference["kind"],
    target = item.target,
  ) {
    const ids = target.modelScenarioId
      ? [target.modelScenarioId]
      : (target.models
          ?.map((candidate) => candidate.modelScenarioId)
          .filter((id): id is string => Boolean(id)) ?? []);
    for (const scenarioId of new Set(ids))
      references.push({
        scenarioId,
        id: item.id,
        name: item.name || item.id,
        kind,
        enabled: item.enabled,
      });
  }
  sources.bots.forEach((bot) => add(bot, "bot"));
  sources.commands.forEach((command) => {
    const botId = command.identity?.type === "bot" ? command.identity.botId : command.botId;
    const bot = sources.bots.find((item) => item.id === botId);
    const target =
      command.targetMode === "inherit" && command.identity?.type !== "user"
        ? bot?.target
        : command.target;
    if (target) add(command, "command", target);
  });
  sources.processors.forEach((processor) => add(processor, "processor"));
  sources.modes.forEach((mode) => add(mode, "mode"));
  sources.schedules?.forEach((schedule) => {
    const config = schedule.target.config;
    if (schedule.target.type === "new-agent" && (config?.modelScenarioId || config?.models?.length))
      add(
        {
          id: schedule.id,
          name: schedule.name,
          enabled: schedule.status === "active",
          target: {
            modelScenarioId: config.modelScenarioId ?? null,
            models: config.models ?? null,
          },
        },
        "schedule",
      );
  });
  sources.scenarios?.forEach((scene) =>
    add({ id: scene.id, name: scene.name, enabled: true, target: scene }, "scenario"),
  );
  return references;
}
export function assertModelScenarioRemoval(
  previous: readonly ModelScenario[],
  next: readonly ModelScenario[],
  references: readonly ModelScenarioReference[],
): void {
  const removed = new Set(
    previous
      .filter((item) => !next.some((candidate) => candidate.id === item.id))
      .map((item) => item.id),
  );
  const sceneReferences = next.flatMap(
    (scene) =>
      scene.models
        ?.filter((candidate) => candidate.modelScenarioId && removed.has(candidate.modelScenarioId))
        .map((candidate) => ({ scenarioId: candidate.modelScenarioId!, name: scene.name })) ?? [],
  );
  const associated = [...references, ...sceneReferences].filter((reference) =>
    removed.has(reference.scenarioId),
  );
  if (associated.length)
    throw new Error(
      `模型场景仍被 ${associated.length} 个配置引用：${associated.map((item) => item.name).join("、")}`,
    );
}
