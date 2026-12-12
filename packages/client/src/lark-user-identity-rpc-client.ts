import type {
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface LarkUserIdentityRequestOptions {
  requestId?: string;
  signal?: AbortSignal;
}
export class LarkUserIdentityRpcClient {
  constructor(private readonly request: FeatureRpcRequest) {}
  manage(action: LarkUserIdentityAction, options: LarkUserIdentityRequestOptions = {}) {
    return this.request({
      ...options,
      message: { type: "channel.lark.user_identity.manage.request", action },
      responseType: "channel.lark.user_identity.manage.response",
      // Background directory calls only start or poll a job; legacy callers await all pages.
      timeout:
        action.op === "chats" && !action.background && !action.queryId && !action.cancel
          ? 900_000
          : 60_000,
    }) as Promise<LarkUserIdentityResponse>;
  }
}
