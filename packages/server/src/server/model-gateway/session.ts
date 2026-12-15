import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { getModelGatewayService } from "./service.js";

export function dispatchModelGateway(
  message: SessionInboundMessage,
  home: string,
  providers: () => Record<string, ArkConnection>,
  emit: (message: SessionOutboundMessage) => void,
) {
  if (message.type !== "model_gateway.manage.request") return undefined;
  return getModelGatewayService(home, providers)
    .manage(message.action)
    .then(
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
