export interface CodexCatalogModelInput {
  id: string;
  label?: string;
  description?: string;
  thinkingOptions?: readonly { id: string; label?: string; isDefault?: boolean }[];
  defaultThinkingOptionId?: string;
  contextWindowMaxTokens?: number;
  inputModalities?: readonly string[];
}

const DEFAULT_CONTEXT_WINDOW = 200_000;
const DEFAULT_EFFORTS = ["low", "medium", "high"] as const;
const DEFAULT_INSTRUCTIONS =
  "You are a coding agent. Follow the user's instructions and use the available tools to complete the task accurately.";

function contextWindowFor(model: CodexCatalogModelInput): number {
  const value = model.contextWindowMaxTokens;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : DEFAULT_CONTEXT_WINDOW;
}

function effortsFor(model: CodexCatalogModelInput): string[] {
  const efforts = (model.thinkingOptions ?? [])
    .map((option) => option.id.trim())
    .filter((effort) => effort.length > 0);
  return efforts.length > 0 ? [...new Set(efforts)] : [...DEFAULT_EFFORTS];
}

function defaultEffortFor(model: CodexCatalogModelInput, efforts: readonly string[]): string {
  if (model.defaultThinkingOptionId && efforts.includes(model.defaultThinkingOptionId)) {
    return model.defaultThinkingOptionId;
  }
  const marked = model.thinkingOptions?.find((option) => option.isDefault)?.id;
  if (marked && efforts.includes(marked)) return marked;
  if (efforts.includes("high")) return "high";
  return efforts[efforts.length - 1] ?? "medium";
}

/**
 * Build the JSON catalog Codex reads from `model_catalog_json`.
 * Custom and aggregator models are unknown to Codex's bundled catalog, so
 * Paseo supplies metadata for the models it exposes to the provider.
 */
export function buildCodexModelCatalog(models: readonly CodexCatalogModelInput[]) {
  const entries = [...new Map(models.map((model) => [model.id, model])).values()];
  return {
    models: entries.map((model, index) => {
      const contextWindow = contextWindowFor(model);
      const efforts = effortsFor(model);
      const defaultEffort = defaultEffortFor(model, efforts);
      const inputModalities = (model.inputModalities ?? ["text", "image"]).filter(
        (entry): entry is string => typeof entry === "string",
      );
      return {
        slug: model.id,
        display_name: model.label ?? model.id,
        description: model.description ?? "Aggregated model via Paseo transparent model aggregator",
        default_reasoning_level: defaultEffort,
        supported_reasoning_levels: efforts.map((effort) => ({ effort, description: effort })),
        shell_type: "unified_exec",
        visibility: "list",
        supported_in_api: true,
        // Codex sorts catalog entries by priority ascending; smaller values appear first.
        priority: index,
        additional_speed_tiers: [],
        service_tiers: [],
        availability_nux: null,
        upgrade: null,
        base_instructions: DEFAULT_INSTRUCTIONS,
        supports_reasoning_summaries: true,
        supports_parallel_tool_calls: true,
        model_messages: { instructions_template: DEFAULT_INSTRUCTIONS },
        include_skills_usage_instructions: false,
        include_plugin_usage_instructions: false,
        include_apps_usage_instructions: true,
        default_reasoning_summary: "auto",
        support_verbosity: false,
        default_verbosity: null,
        apply_patch_tool_type: null,
        web_search_tool_type: "text",
        truncation_policy: { mode: "tokens", limit: 10000 },
        supports_image_detail_original: false,
        context_window: contextWindow,
        max_context_window: contextWindow,
        effective_context_window_percent: 95,
        experimental_supported_tools: [],
        input_modalities: inputModalities.length ? inputModalities : ["text"],
        supports_search_tool: false,
        supports_experimental_context: false,
        use_responses_lite: false,
        supports_reasoning_effort_updates: efforts.length > 0,
        node_repl_auto_review_required: false,
        node_repl_disabled: true,
      };
    }),
  };
}
