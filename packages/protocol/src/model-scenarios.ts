import { z } from "zod";

export const ModelCandidateSchema = z.object({
  provider: z.string().trim().min(1),
  model: z.string().trim().min(1),
  priority: z.number().int().min(0).max(1000000).default(100),
});
export type ModelCandidate = z.infer<typeof ModelCandidateSchema>;
export const ModelCandidatesSchema = z
  .array(ModelCandidateSchema)
  .min(1)
  .max(20)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const key = JSON.stringify([item.provider, item.model]);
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
  if (target.models?.length) return [...target.models].sort((a, b) => b.priority - a.priority);
  return target.provider && target.model
    ? [{ provider: target.provider, model: target.model, priority: 100 }]
    : [];
}

export const ModelScenarioExecutionParametersSchema = z.object({
  models: ModelCandidatesSchema.nullable().optional(),
  speed: z.string().trim().min(1).max(200).nullable().optional(),
  planMode: z.boolean().nullable().optional(),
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
  });
});

interface ScenarioTarget extends ModelScenarioExecutionParameters {
  modelScenarioId?: string | null;
  provider?: string | null;
  model?: string | null;
  thinkingOptionId?: string | null;
}

export function resolveModelScenarioTarget<T extends ScenarioTarget>(
  target: T,
  scenarios: readonly ModelScenario[],
): T {
  if (!target.modelScenarioId) {
    const primary = target.models?.length ? orderedModelCandidates(target)[0] : null;
    return primary ? { ...target, provider: primary.provider, model: primary.model } : target;
  }
  const scenario = scenarios.find((item) => item.id === target.modelScenarioId);
  if (!scenario) throw new Error(`模型场景不存在：${target.modelScenarioId}`);
  const primary = orderedModelCandidates(scenario)[0]!;
  return {
    ...target,
    provider: primary.provider,
    model: primary.model,
    models: scenario.models ?? undefined,
    thinkingOptionId: target.thinkingOptionId ?? scenario.thinkingOptionId,
    speed: target.speed ?? scenario.speed ?? null,
    planMode: target.planMode ?? scenario.planMode ?? null,
  };
}

export function modelScenarioProviderOptions(
  target: ModelScenarioExecutionParameters & { provider?: string | null },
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
  const candidate = effective.models?.find(
    (item) => item.provider === agent.provider && item.model === agent.config?.model,
  );
  if (effective.models?.length && !candidate) return false;
  const selected = candidate
    ? {
        ...effective,
        ...candidate,
        thinkingOptionId:
          candidate.provider === effective.provider ? effective.thinkingOptionId : null,
      }
    : effective;
  return (
    agent.provider === selected.provider &&
    agent.config?.model === selected.model &&
    (agent.config?.thinkingOptionId ?? null) === (selected.thinkingOptionId ?? null) &&
    modelScenarioOptionsMatch(
      modelScenarioProviderOptions(selected),
      agent.config?.providerOptions,
      agent.effectiveOptions,
    ) &&
    scenarioRuntimeMatches(selected, agent.runtimeInfo)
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
  kind: "bot" | "command" | "processor" | "mode";
  enabled: boolean;
}
export interface ModelScenarioReferenceSources {
  bots: readonly ScenarioConfiguration[];
  commands: readonly ScenarioCommand[];
  processors: readonly ScenarioConfiguration[];
  modes: readonly ScenarioConfiguration[];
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
    if (target.modelScenarioId)
      references.push({
        scenarioId: target.modelScenarioId,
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
  const associated = references.filter((reference) => removed.has(reference.scenarioId));
  if (associated.length)
    throw new Error(
      `模型场景仍被 ${associated.length} 个配置引用：${associated.map((item) => item.name).join("、")}`,
    );
}
