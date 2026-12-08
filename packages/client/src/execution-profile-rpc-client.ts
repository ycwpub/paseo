import { z } from "zod";
import {
  ExecutionProfileGetResponseSchema,
  ExecutionProfileInboundSchema,
  ExecutionProfileSetResponseSchema,
  type ExecutionProfileInboundMessage,
  type ExecutionProfileOutboundMessage,
} from "@getpaseo/protocol/execution-profile/execution-profile-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface ExecutionProfileRequestOptions {
  requestId?: string;
  timeout?: number;
}

export class ExecutionProfileRpcClient {
  constructor(
    private readonly sendRequest: FeatureRpcRequest,
    private readonly isSupported: () => boolean,
  ) {}

  private async request<T extends ExecutionProfileOutboundMessage>(
    message: { type: ExecutionProfileInboundMessage["type"] } & Record<string, unknown>,
    schema: z.ZodType<T>,
    options: ExecutionProfileRequestOptions = {},
  ): Promise<T["payload"]> {
    if (!this.isSupported()) throw new Error("Daemon does not support executionProfile");
    if (options.timeout !== undefined) z.number().finite().positive().parse(options.timeout);
    const requestId = options.requestId ?? crypto.randomUUID();
    const request = ExecutionProfileInboundSchema.parse({ ...message, requestId });
    const responseType = request.type.replace(/\.request$/, ".response") as T["type"];
    const payload = await this.sendRequest({
      requestId,
      message: request,
      responseType,
      timeout: options.timeout,
    });
    const response = schema.parse({ type: responseType, payload });
    if (response.payload.requestId !== requestId) throw new Error("执行配置响应 requestId 不匹配");
    return response.payload;
  }

  getExecutionProfile(options?: ExecutionProfileRequestOptions) {
    return this.request(
      { type: "executionProfile.get.request" },
      ExecutionProfileGetResponseSchema,
      options,
    );
  }

  setExecutionProfile(zeroInjection: boolean, options?: ExecutionProfileRequestOptions) {
    return this.request(
      { type: "executionProfile.set.request", zeroInjection },
      ExecutionProfileSetResponseSchema,
      options,
    );
  }
}
