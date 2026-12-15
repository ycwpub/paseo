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
      () =>
        emit({
          type: "model_gateway.manage.response",
          payload: {
            requestId: message.requestId,
            result: null,
            error: "模型代理操作失败，请检查安装状态、连接配置和端口。",
          },
        }),
    );
}
