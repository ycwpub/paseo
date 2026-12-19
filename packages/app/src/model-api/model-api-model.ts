import type {
  ModelApiInvocationView,
  ModelApiStatusView,
} from "@getpaseo/protocol/model-api/model-api-messages";

/** getModelApiStatus RPC 返回的 payload。 */
export interface ModelApiStatusPayload {
  requestId: string;
  enabled: boolean;
  view: ModelApiStatusView | null;
}

/** listModelApiInvocations RPC 返回的 payload。 */
export interface ModelApiInvocationsPayload {
  requestId: string;
  invocations: ModelApiInvocationView[];
}

/** 只读状态屏的展示状态模型。 */
export type ModelApiView =
  | { kind: "unsupported" }
  | { kind: "offline" }
  | { kind: "loading" }
  | { kind: "disabled" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      status: ModelApiStatusView;
      invocations: ModelApiInvocationView[];
      isRefreshing: boolean;
    };

export const MODEL_API_STATUS_LABELS: Record<ModelApiInvocationView["status"], string> = {
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

export function modelApiStatusQueryKey(serverId: string) {
  return ["model-api", serverId, "status"] as const;
}

export function modelApiInvocationsQueryKey(serverId: string) {
  return ["model-api", serverId, "invocations"] as const;
}

export function modelApiConfigQueryKey(serverId: string) {
  return ["model-api", serverId, "config"] as const;
}

export const MODEL_API_PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude",
  "aiden-claude": "Claude (Aiden)",
  codex: "Codex",
  "aiden-codex": "Codex (Aiden)",
};

export function formatModelApiTimestamp(millis: number): string {
  return new Date(millis).toISOString();
}

export function formatModelApiBytes(value: number): string {
  if (value >= 1024 * 1024) return `${Math.round(value / (1024 * 1024))} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}
