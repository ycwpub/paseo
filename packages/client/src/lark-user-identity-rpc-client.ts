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
      // Large directories need multiple feed/detail pages and private-name lookups.
      timeout: action.op === "chats" ? 900_000 : 60_000,
    }) as Promise<LarkUserIdentityResponse>;
  }
}
