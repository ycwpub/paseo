import type {
  LarkWorkbenchAction,
  LarkWorkbenchResponse,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface LarkWorkbenchRequestOptions {
  requestId?: string;
  timeout?: number;
  signal?: AbortSignal;
}

export function manageLarkWorkbench(
  sendRequest: FeatureRpcRequest,
  action: LarkWorkbenchAction,
  options: LarkWorkbenchRequestOptions = {},
): Promise<LarkWorkbenchResponse> {
  return sendRequest({
    requestId: options.requestId,
    message: { type: "channel.lark.workbench.manage.request", action },
    responseType: "channel.lark.workbench.manage.response",
    timeout: options.timeout ?? 180000,
    signal: options.signal,
  }) as Promise<LarkWorkbenchResponse>;
}
