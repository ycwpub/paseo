import type { ModelCoordinationAction } from "@getpaseo/protocol/model-coordination";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { getModelCoordinationService } from "./service.js";

function triggersRuntimeRefresh(action: ModelCoordinationAction): boolean {
  return (
    action.type === "save" ||
    action.type === "install" ||
    action.type === "restart" ||
    action.type === "stop" ||
    action.type === "start" ||
    action.type === "uninstallService"
  );
}

async function manageModelCoordination(
  message: Extract<SessionInboundMessage, { type: "model_coordination.manage.request" }>,
  home: string,
  emit: (message: SessionOutboundMessage) => void,
  onConfigChanged?: () => Promise<void> | void,
): Promise<void> {
  const service = getModelCoordinationService(home);
  try {
    const result = await service.manage(message.action);
    if (triggersRuntimeRefresh(message.action)) {
      try {
        await onConfigChanged?.();
      } catch {
        /* runtime refresh is best-effort */
      }
    }
    emit({
      type: "model_coordination.manage.response",
      payload: { requestId: message.requestId, result, error: null },
    });
  } catch (error) {
    emit({
      type: "model_coordination.manage.response",
      payload: {
        requestId: message.requestId,
        result: null,
        error: error instanceof Error ? error.message : "协调服务操作失败。",
      },
    });
  }
}

export function dispatchModelCoordination(
  message: SessionInboundMessage,
  home: string,
  emit: (message: SessionOutboundMessage) => void,
  onConfigChanged?: () => Promise<void> | void,
): Promise<void> | undefined {
  if (message.type !== "model_coordination.manage.request") return undefined;
  return manageModelCoordination(message, home, emit, onConfigChanged);
}
