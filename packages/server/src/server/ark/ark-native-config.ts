import path from "node:path";
import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";
import { resolveArkModel } from "./ark-model-resolver.js";
import { arkReasoningEfforts } from "./ark-thinking-options.js";

export const ARK_LOCAL_TOKEN_ENV = "PASEO_ARK_LOCAL_TOKEN";
export const ARK_AGENT_LABELS: Record<ArkAgent, string> = {
  codex: "Codex",
  claude: "Claude Code",
  traecli: "TRAE CLI",
  opencode: "OpenCode",
};
export function arkProviderId(id: string, agent: ArkAgent): string {
  return `${id}-${agent}`;
}
export function arkContextWindow(connection: ArkConnection): number {
  return connection.contextWindow ?? connection.metadata?.contextWindow ?? 128000;
}
export function buildArkCodexCatalog(connection: ArkConnection) {
  const window = arkContextWindow(connection);
  const efforts = arkReasoningEfforts(connection);
  return {
    models: [
      {
        slug: connection.endpoint,
        display_name:
          connection.name ?? `Ark · ${connection.metadata?.model ?? connection.endpoint}`,
        description: "Paseo managed Ark endpoint; local context budget",
        default_reasoning_level: efforts[0] ?? "none",
        supported_reasoning_levels: efforts.map((effort) => ({ effort, description: effort })),
        shell_type: "unified_exec",
        visibility: "list",
        supported_in_api: true,
        priority: 0,
        additional_speed_tiers: [],
        service_tiers: [],
        availability_nux: null,
        upgrade: null,
        model_messages: {
          instructions_template:
            "You are a coding agent. Follow the user's instructions and use the available tools to complete the task accurately.",
        },
        include_skills_usage_instructions: false,
        include_plugin_usage_instructions: false,
        include_apps_usage_instructions: false,
        default_reasoning_summary: "none",
        support_verbosity: false,
        default_verbosity: null,
        apply_patch_tool_type: null,
        web_search_tool_type: "text",
        truncation_policy: { mode: "tokens", limit: 10000 },
        supports_image_detail_original: false,
        context_window: window,
        max_context_window: window,
        effective_context_window_percent: 95,
        experimental_supported_tools: [],
        input_modalities: [
          "text",
          ...(connection.metadata?.inputModalities?.includes("image") ? ["image"] : []),
        ],
        supports_search_tool: false,
        supports_experimental_context: false,
        use_responses_lite: false,
        supports_reasoning_effort_updates: efforts.length > 0,
        node_repl_auto_review_required: false,
        node_repl_disabled: true,
      },
    ],
  };
}
export interface ArkNativeRuntime {
  baseUrl: string;
  token: string;
  home: string;
  binary: string;
  modelId?: string;
  endpoint?: string;
}
export interface ArkNativeLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  files: Record<string, string>;
}
export function buildArkNativeLaunch(
  connection: ArkConnection,
  agent: ArkAgent,
  runtime: ArkNativeRuntime,
): ArkNativeLaunch {
  const selection = resolveArkModel({
    connections: { [connection.id]: connection },
    connectionId: connection.id,
    agent,
    modelId: runtime.modelId,
  });
  connection = {
    ...selection.connection,
    endpoint: runtime.endpoint ?? selection.connection.endpoint,
  };
  const env: NodeJS.ProcessEnv = {
    [ARK_LOCAL_TOKEN_ENV]: runtime.token,
    NO_PROXY: "127.0.0.1,localhost,::1",
    no_proxy: "127.0.0.1,localhost,::1",
  };
  const files: Record<string, string> = {};
  const args: string[] = [];
  if (agent === "codex" || agent === "traecli") {
    const provider = {
      name: "Paseo Ark",
      base_url: runtime.baseUrl,
      env_key: ARK_LOCAL_TOKEN_ENV,
      wire_api: "responses",
      requires_openai_auth: false,
    };
    const overrides: Record<string, unknown> = {
      model_provider: "paseo_ark",
      model: connection.endpoint,
      "model_providers.paseo_ark": provider,
    };
    const catalogPath = path.join(runtime.home, "models.json");
    const catalog = buildArkCodexCatalog(connection);
    if (agent === "traecli") {
      // TRAE requires parallel-tool metadata and only publishes ACP thought-level
      // selection when the custom model's native catalog advertises its efforts.
      Object.assign(catalog.models[0]!, {
        supports_parallel_tool_calls: true,
        supports_reasoning_summaries: true,
      });
    }
    files[catalogPath] = JSON.stringify(catalog);
    overrides.model_catalog_json = catalogPath;
    if (agent === "codex") {
      overrides.model_context_window = arkContextWindow(connection);
      overrides.model_auto_compact_token_limit = Math.floor(arkContextWindow(connection) * 0.9);
      overrides.notify = [];
    } else {
      env.TRAE_HOME = runtime.home;
      files[path.join(runtime.home, "traecli.toml")] =
        `model_catalog_json = ${JSON.stringify(catalogPath)}\nmodel_provider = "paseo_ark"\nmodel = ${JSON.stringify(connection.endpoint)}\n[model_providers.paseo_ark]\nname = "Paseo Ark"\nbase_url = ${JSON.stringify(runtime.baseUrl)}\nenv_key = "${ARK_LOCAL_TOKEN_ENV}"\nwire_api = "responses"\nrequires_openai_auth = false\n`;
    }
    // Codex and TRAE CLI both accept `model_reasoning_effort`; the first listed level is the default.
    const effort = arkReasoningEfforts(connection)[0];
    if (effort) overrides.model_reasoning_effort = effort;
    for (const [key, value] of Object.entries(overrides)) {
      const toml =
        value !== null && typeof value === "object" && !Array.isArray(value)
          ? `{ ${Object.entries(value)
              .map(([name, entry]) => `${name} = ${JSON.stringify(entry)}`)
              .join(", ")} }`
          : JSON.stringify(value);
      args.push("-c", `${key}=${toml}`);
    }
  } else if (agent === "claude") {
    args.push("--model", connection.endpoint);
    Object.assign(env, {
      ANTHROPIC_BASE_URL: runtime.baseUrl.replace(/\/v1\/?$/, ""),
      ANTHROPIC_AUTH_TOKEN: runtime.token,
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_MODEL: connection.endpoint,
      ANTHROPIC_SMALL_FAST_MODEL: connection.endpoint,
      ANTHROPIC_DEFAULT_OPUS_MODEL: connection.endpoint,
      ANTHROPIC_DEFAULT_SONNET_MODEL: connection.endpoint,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: connection.endpoint,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_USE_BEDROCK: undefined,
      CLAUDE_CODE_USE_VERTEX: undefined,
      CLAUDE_CODE_USE_FOUNDRY: undefined,
    });
  } else {
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      model: `paseo-ark/${connection.endpoint}`,
      small_model: `paseo-ark/${connection.endpoint}`,
      provider: {
        "paseo-ark": {
          npm: "@ai-sdk/openai-compatible",
          name: "Paseo Ark",
          options: { baseURL: runtime.baseUrl, apiKey: runtime.token },
          models: Object.fromEntries(
            [
              ...new Set([
                connection.endpoint,
                selection.modelId,
                ...(connection.legacyAliases?.modelRefs ?? [])
                  .filter(
                    (ref) =>
                      ref.targetModelId === selection.modelId &&
                      (ref.agent === undefined || ref.agent === agent),
                  )
                  .map((ref) => ref.modelId.replace(/^paseo-ark\//, "")),
              ]),
            ].map((id) => [
              id,
              {
                id: connection.endpoint,
                name: connection.name ?? connection.endpoint,
                attachment: connection.metadata?.inputModalities?.includes("image") ?? false,
                modalities: {
                  input: [...new Set(["text", ...(connection.metadata?.inputModalities ?? [])])],
                  output: ["text"],
                },
                limit: {
                  context: arkContextWindow(connection),
                  output: Math.min(8192, arkContextWindow(connection)),
                },
              },
            ]),
          ),
        },
      },
    });
  }
  return { command: runtime.binary, args, env, files };
}
