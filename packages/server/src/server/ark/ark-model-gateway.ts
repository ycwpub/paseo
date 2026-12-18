import type { ArkAgent, ArkConnection } from "@getpaseo/protocol/ark-models";
import { resolveArkWireBaseUrl } from "@getpaseo/protocol/ark-endpoint";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { projectArkAgentSettings } from "@getpaseo/protocol/ark-agent-settings";
import { resolveArkCredential } from "./ark-credentials.js";
import { gatewayAlias } from "../model-gateway/paths.js";
import type { GatewayRoute } from "../model-gateway/routes.js";
import type { ModelGatewayService } from "../model-gateway/service.js";
import { writeGatewayProfile } from "../model-gateway/profile.js";
import { connectionRoute } from "../model-gateway/transport.js";
import { arkReasoningEfforts } from "./ark-thinking-options.js";

export function selectedArkGatewayConnection(
  connection: ArkConnection,
  modelId: string,
  agent: ArkAgent,
) {
  const normalized = normalizeArkConnection(connection);
  const model = normalized.models[modelId];
  if (!model) throw new Error("模型已删除，请刷新。");
  if (!model.agents.includes(agent)) throw new Error("此模型未绑定所选 Agent。");
  return projectArkAgentSettings(
    {
      ...normalized,
      endpoint: model.endpoint,
      name: model.name,
      contextWindow: model.contextWindow,
      metadata: model.metadata,
    },
    model,
    agent,
  );
}
export async function arkGatewayRoutes(
  connection: ArkConnection,
  modelIds = Object.keys(normalizeArkConnection(connection).models),
  credential = resolveArkCredential,
): Promise<GatewayRoute[]> {
  const normalized = normalizeArkConnection(connection);
  const models = modelIds.map((id) => {
    const model = normalized.models[id];
    if (!model) throw new Error("模型已删除，请刷新。");
    return { id, model };
  });
  if (!models.length) throw new Error("请先添加模型。");
  const key = await credential(connection.api_key);
  if (!key.value) throw new Error(`找不到提供方 API Key 环境变量：${connection.api_key}`);
  return models.map(({ id, model }) => {
    const route: GatewayRoute = {
      id: `ark:${connection.id}:${id}`,
      alias: gatewayAlias(connection.id, model.endpoint),
      model: model.endpoint,
      baseUrl: resolveArkWireBaseUrl(connection.base_url, connection.wire_api),
      wireApi: connection.wire_api,
      apiKey: key.value!,
    };
    if (model.metadata?.inputModalities !== undefined)
      route.supportsVision = model.metadata.inputModalities.includes("image");
    if (arkReasoningEfforts(model).length) route.supportsReasoning = true;
    else if (model.metadata?.reasoningEfforts !== undefined) route.supportsReasoning = false;
    return route;
  });
}
export async function prepareArkGateway(
  connection: ArkConnection,
  modelId: string,
  agent: ArkAgent,
  service: ModelGatewayService,
  credential = resolveArkCredential,
) {
  const selected = selectedArkGatewayConnection(connection, modelId, agent);
  connectionRoute(selected, agent);
  if (selected.proxy?.mode === "local")
    await service.registerRoutes(await arkGatewayRoutes(connection, [modelId], credential));
  return selected;
}
export async function generateArkGatewayProfile(
  connection: ArkConnection,
  modelId: string,
  agent: ArkAgent,
  makeDefault: boolean,
  service: ModelGatewayService,
  userHome: string,
) {
  if (makeDefault && agent !== "claude") throw new Error("默认连接同步仅支持 Claude。");
  await prepareArkGateway(connection, modelId, agent, service);
  return writeGatewayProfile(connection, agent, service.directory, userHome, makeDefault, modelId);
}
