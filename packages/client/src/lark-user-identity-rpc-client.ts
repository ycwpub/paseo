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
    let timeout = 60_000;
    if (action.op === "user_search" || action.op === "p2p_chat") timeout = 20_000;
    if (action.op === "chats") {
      if (action.query !== undefined) timeout = 20_000;
      else if (!action.background && !action.queryId && !action.cancel) timeout = 900_000;
    }
    return this.request({
      ...options,
      message: { type: "channel.lark.user_identity.manage.request", action },
      responseType: "channel.lark.user_identity.manage.response",
      // Background directory calls only start or poll a job; legacy callers await all pages.
      timeout,
    }) as Promise<LarkUserIdentityResponse>;
  }
}
