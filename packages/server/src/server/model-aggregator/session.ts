import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { getModelAggregatorService } from "./service.js";
import type { AggregatorRuntimeExtras } from "./store.js";

export function dispatchModelAggregator(
  message: SessionInboundMessage,
  home: string,
  emit: (message: SessionOutboundMessage) => void,
  extrasProvider?: () => Promise<AggregatorRuntimeExtras> | AggregatorRuntimeExtras,
): Promise<void> | undefined {
  if (message.type !== "model_aggregator.manage.request") return undefined;
  const service = getModelAggregatorService(home);
  if (extrasProvider) service.setRuntimeExtrasProvider(extrasProvider);
  return service.manage(message.action).then(
    (result) =>
      emit({
        type: "model_aggregator.manage.response",
        payload: { requestId: message.requestId, result, error: null },
      }),
    (error: unknown) =>
      emit({
        type: "model_aggregator.manage.response",
        payload: {
          requestId: message.requestId,
          result: null,
          error: error instanceof Error ? error.message : "聚合代理操作失败。",
        },
      }),
  );
}
