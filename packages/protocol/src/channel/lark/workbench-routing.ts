import type {
  LarkWorkbenchConfig,
  LarkWorkbenchConversationSettings,
  LarkWorkbenchMatterSettings,
} from "./workbench-types.js";

export interface LarkWorkbenchRouting {
  projectId?: string | null;
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
}

export interface ResolvedLarkWorkbenchRouting {
  projectId: string | null;
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
  projectSource: "matter" | "conversation" | "account" | null;
}

export type LarkWorkbenchRoutingTask = "summary" | "ai";

type RoutingSource = NonNullable<ResolvedLarkWorkbenchRouting["projectSource"]>;

interface RoutingLayer {
  route: LarkWorkbenchRouting;
  source: RoutingSource;
}

function nonEmpty(value: string | null | undefined): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function scopedRoutes(settings: LarkWorkbenchConversationSettings | LarkWorkbenchMatterSettings) {
  return {
    ai: {
      projectId: settings.projectId,
      provider: settings.provider,
      model: settings.model,
      modelScenarioId: settings.modelScenarioId,
    } satisfies LarkWorkbenchRouting,
    summary: {
      projectId: settings.summaryProjectId,
      provider: settings.summaryProvider,
      model: settings.summaryModel,
      modelScenarioId: settings.summaryModelScenarioId,
    } satisfies LarkWorkbenchRouting,
  };
}

function accountRoutes(config: LarkWorkbenchConfig) {
  return {
    ai: {
      projectId: config.defaultProjectId,
      provider: config.defaultProvider,
      model: config.defaultModel,
      modelScenarioId: config.defaultModelScenarioId,
    } satisfies LarkWorkbenchRouting,
    summary: {
      projectId: config.summaryProjectId,
      provider: config.summaryProvider,
      model: config.summaryModel,
      modelScenarioId: config.summaryModelScenarioId,
    } satisfies LarkWorkbenchRouting,
  };
}

/** Resolve the effective Project and model once, honoring matter > conversation > account precedence. */
export function effectiveWorkbenchRouting(input: {
  config: LarkWorkbenchConfig;
  conversation?: LarkWorkbenchConversationSettings;
  matter?: LarkWorkbenchMatterSettings;
  task: LarkWorkbenchRoutingTask;
}): ResolvedLarkWorkbenchRouting {
  const account = accountRoutes(input.config);
  const conversation = input.conversation ? scopedRoutes(input.conversation) : undefined;
  const matter = input.matter ? scopedRoutes(input.matter) : undefined;
  const layers: RoutingLayer[] = [];
  if (input.task === "summary") {
    if (matter) layers.push({ route: matter.summary, source: "matter" });
    if (conversation) {
      layers.push({ route: conversation.summary, source: "conversation" });
      // Existing conversation routing applied to summaries before split routing existed.
      layers.push({ route: conversation.ai, source: "conversation" });
    }
    layers.push({ route: account.summary, source: "account" });
    layers.push({ route: account.ai, source: "account" });
  } else {
    if (matter) layers.push({ route: matter.ai, source: "matter" });
    if (conversation) layers.push({ route: conversation.ai, source: "conversation" });
    layers.push({ route: account.ai, source: "account" });
  }
  let projectId: string | null = null;
  let projectSource: ResolvedLarkWorkbenchRouting["projectSource"] = null;
  let provider: string | undefined;
  let model: string | undefined;
  let modelScenarioId: string | undefined;
  let explicitModel = false;
  for (const layer of layers) {
    const layerProject = nonEmpty(layer.route.projectId);
    if (!projectId && layerProject) {
      projectId = layerProject;
      projectSource = layer.source;
    }
    const layerProvider = nonEmpty(layer.route.provider);
    const layerModel = nonEmpty(layer.route.model);
    if (!provider && layerProvider) provider = layerProvider;
    if (!model && layerModel) model = layerModel;
    if (!modelScenarioId && !explicitModel) {
      const layerScenario = nonEmpty(layer.route.modelScenarioId);
      if (layerScenario) modelScenarioId = layerScenario;
    }
    if (layerProvider || layerModel) explicitModel = true;
  }
  return { projectId, provider, model, modelScenarioId, projectSource };
}
