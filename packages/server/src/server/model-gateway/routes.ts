import { readFile } from "node:fs/promises";
import path from "node:path";

/** Provider adapters resolve credentials before passing a private, independent snapshot. */
export interface GatewayRoute {
  id: string;
  alias: string;
  model: string;
  baseUrl: string;
  wireApi: "responses" | "messages" | "chat_completions";
  apiKey: string;
}
async function readOptional(directory: string, name: string) {
  try {
    return JSON.parse(await readFile(path.join(directory, name), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
export async function readGatewayRoutes(directory: string): Promise<GatewayRoute[]> {
  const routes = await readOptional(directory, "routes.json");
  if (routes !== undefined) return routes;
  // COMPAT(modelGatewayRouting): import existing standalone snapshots without Paseo config.
  const config = await readOptional(directory, "config.yaml");
  if (!config?.model_list?.length) return [];
  const secrets = await readOptional(directory, "credentials.json");
  return config.model_list.map(
    (entry: {
      model_name: string;
      litellm_params: {
        model: string;
        api_base: string;
        api_key: string;
        use_chat_completions_api?: boolean;
      };
      model_info?: { mode?: string };
    }) => {
      const params = entry.litellm_params;
      const messages = params.model.startsWith("anthropic/");
      const apiKey = secrets?.env?.[params.api_key.replace(/^os\.environ\//, "")];
      if (!apiKey) throw new Error("原有模型代理凭据快照不完整，请检查独立目录。");
      let wireApi: GatewayRoute["wireApi"] = "chat_completions";
      if (messages) wireApi = "messages";
      else if (entry.model_info?.mode === "responses") wireApi = "responses";
      return {
        id: "legacy:" + entry.model_name,
        alias: entry.model_name,
        model: params.model.replace(/^(anthropic|openai)\//, ""),
        baseUrl: params.api_base,
        wireApi,
        apiKey,
      };
    },
  );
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
