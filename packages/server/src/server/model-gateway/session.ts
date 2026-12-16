import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { getModelGatewayService } from "./service.js";
import { arkGatewayRoutes } from "../ark/ark-model-gateway.js";
import { writeGatewayProfile } from "./profile.js";
import os from "node:os";

async function manageGateway(
  message: Extract<SessionInboundMessage, { type: "model_gateway.manage.request" }>,
  home: string,
  providers: () => Record<string, ArkConnection>,
) {
  const service = getModelGatewayService(home);
  const action = message.action;
  // COMPAT(modelGatewayRouting): old client UI is adapted here, outside the generic service.
  if (action.type === "install" && action.providerIds?.length) {
    const routes = await Promise.all(
      [...new Set(action.providerIds)].map(async (id) => {
        const provider = providers()[id];
        if (!provider) throw new Error("所选提供方已删除，请刷新。");
        return arkGatewayRoutes(provider);
      }),
    );
    return service.manage(action, routes.flat());
  }
  if (action.type === "profile") {
    const provider = providers()[action.providerId];
    if (!provider) throw new Error("提供方已删除，请刷新。");
    const agents = [...new Set(action.agents ?? (action.agent ? [action.agent] : []))];
    if (!agents.length) throw new Error("请选择至少一个 Agent。");
    const profilePaths = [];
    for (const agent of agents)
      profilePaths.push(
        await writeGatewayProfile(
          provider,
          agent,
          service.directory,
          os.homedir(),
          action.makeDefault === true && agent === "claude",
        ),
      );
    return { ...(await service.status()), profilePath: profilePaths[0], profilePaths };
  }
  return service.manage(action);
}

export function dispatchModelGateway(
  message: SessionInboundMessage,
  home: string,
  providers: () => Record<string, ArkConnection>,
  emit: (message: SessionOutboundMessage) => void,
) {
  if (message.type !== "model_gateway.manage.request") return undefined;
  return manageGateway(message, home, providers).then(
    (result) =>
      emit({
        type: "model_gateway.manage.response",
        payload: { requestId: message.requestId, result, error: null },
      }),
    (error: unknown) =>
      emit({
        type: "model_gateway.manage.response",
        payload: {
          requestId: message.requestId,
          result: null,
          error: error instanceof Error ? error.message : "模型代理操作失败。",
        },
      }),
  );
}
