import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ModelGatewayModelSchema } from "@getpaseo/protocol/model-gateway";

const legacyConfigSchema = z.object({
  model_list: z.array(
    z.object({
      model_name: z.string().min(1),
      litellm_params: z.object({
        model: z.string().min(1),
        api_base: z.string().min(1),
        api_key: z.string().optional(),
      }),
      model_info: z
        .object({
          mode: z.string().optional(),
          supports_vision: z.boolean().optional(),
          supports_reasoning: z.boolean().optional(),
        })
        .optional(),
    }),
  ),
});
function legacyModel(entry: z.infer<typeof legacyConfigSchema>["model_list"][number]) {
  const params = entry.litellm_params;
  let wireApi: GatewayRoute["wireApi"] = "chat_completions";
  if (params.model.startsWith("anthropic/")) wireApi = "messages";
  else if (entry.model_info?.mode === "responses") wireApi = "responses";
  return ModelGatewayModelSchema.parse({
    alias: entry.model_name,
    model: params.model.replace(/^(anthropic|openai)\//, ""),
    baseUrl: params.api_base,
    wireApi,
  });
}

/** Provider adapters resolve credentials before passing a private, independent snapshot. */
export interface GatewayRoute {
  id: string;
  alias: string;
  model: string;
  baseUrl: string;
  wireApi: "responses" | "messages" | "chat_completions";
  apiKey: string;
  supportsVision?: boolean;
  supportsReasoning?: boolean;
}
async function readOptional(directory: string, name: string) {
  try {
    return JSON.parse(await readFile(path.join(directory, name), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
/** Read only public fields; status must not require or return credential snapshots. */
export async function readGatewayModels(directory: string) {
  const routes = await readOptional(directory, "routes.json");
  if (routes !== undefined) return z.array(ModelGatewayModelSchema).parse(routes);
  // COMPAT(modelGatewayModels): legacy installations only have a JSON config.yaml snapshot.
  const config = await readOptional(directory, "config.yaml");
  if (config === undefined) return undefined;
  return legacyConfigSchema.parse(config).model_list.map(legacyModel);
}
export async function readGatewayRoutes(directory: string): Promise<GatewayRoute[]> {
  const routes = await readOptional(directory, "routes.json");
  if (routes !== undefined) return routes;
  // COMPAT(modelGatewayRouting): import existing standalone snapshots without Paseo config.
  const config = await readOptional(directory, "config.yaml");
  if (config === undefined) return [];
  const entries = legacyConfigSchema.parse(config).model_list;
  if (!entries.length) return [];
  const secrets = await readOptional(directory, "credentials.json");
  return entries.map((entry) => {
    const keyName = entry.litellm_params.api_key?.replace(/^os\.environ\//, "");
    const apiKey = keyName && secrets?.env?.[keyName];
    if (!apiKey) throw new Error("原有模型代理凭据快照不完整，请检查独立目录。");
    return Object.assign(legacyModel(entry), {
      id: "legacy:" + entry.model_name,
      apiKey,
      ...(entry.model_info?.supports_vision !== undefined
        ? { supportsVision: entry.model_info.supports_vision }
        : {}),
      ...(entry.model_info?.supports_reasoning !== undefined
        ? { supportsReasoning: entry.model_info.supports_reasoning }
        : {}),
    });
  });
}
export function mergeGatewayRoutes(previous: GatewayRoute[], updates: GatewayRoute[]) {
  const routes = new Map(previous.map((route) => [route.id, route]));
  for (const route of updates) {
    // A selected model takes over its pre-migration route, leaving other snapshots intact.
    routes.delete("legacy:" + route.alias);
    routes.set(route.id, route);
  }
  const aliases = new Set<string>();
  for (const route of routes.values()) {
    if (aliases.has(route.alias)) throw new Error("模型路由名称冲突，请检查模型接入点。");
    aliases.add(route.alias);
  }
  return [...routes.values()];
}
