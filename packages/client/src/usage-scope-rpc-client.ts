import {
  UsageScopeQueryRequestSchema,
  UsageScopeQueryResponseSchema,
  type UsageScopeQuery,
} from "@getpaseo/protocol/usage/usage-scope-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";
import type { UsageRequestOptions } from "./usage-rpc-client.js";
import { z } from "zod";

export class UsageScopeRpcClient {
  constructor(
    private readonly sendRequest: FeatureRpcRequest,
    private readonly supported: () => boolean,
  ) {}
  async queryUsageScopes(query: UsageScopeQuery, options: UsageRequestOptions = {}) {
    if (!this.supported())
      throw new Error("当前主机不支持 Project、机器人、任务统计，请升级 daemon");
    if (options.timeout !== undefined) z.number().finite().positive().parse(options.timeout);
    const requestId = options.requestId ?? crypto.randomUUID();
    const message = UsageScopeQueryRequestSchema.parse({
      type: "usage.scopes.query.request",
      requestId,
      query,
    });
    const responseType = "usage.scopes.query.response" as const;
    const payload = await this.sendRequest({
      requestId,
      message,
      responseType,
      timeout: options.timeout,
    });
    const response = UsageScopeQueryResponseSchema.parse({ type: responseType, payload });
    if (response.payload.requestId !== requestId) throw new Error("用量响应 requestId 不匹配");
    return response.payload;
  }
}
