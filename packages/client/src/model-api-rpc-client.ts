import { z } from "zod";
import {
  ModelApiInboundSchema,
  ModelApiConfigGetResponseSchema,
  ModelApiConfigSaveResponseSchema,
  ModelApiStatusGetResponseSchema,
  ModelApiInvocationsListResponseSchema,
  type ModelApiEditableConfig,
  type ModelApiInboundMessage,
  type ModelApiOutboundMessage,
} from "@getpaseo/protocol/model-api/model-api-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface ModelApiRequestOptions {
  requestId?: string;
  timeout?: number;
}

export class ModelApiRpcClient {
  constructor(
    private readonly sendRequest: FeatureRpcRequest,
    private readonly isSupported: () => boolean,
  ) {}

  private async request<T extends ModelApiOutboundMessage>(
    message: { type: ModelApiInboundMessage["type"] } & Record<string, unknown>,
    schema: z.ZodType<T>,
    options: ModelApiRequestOptions = {},
  ): Promise<T["payload"]> {
    if (!this.isSupported()) throw new Error("Daemon does not support modelApi");
    if (options.timeout !== undefined) z.number().finite().positive().parse(options.timeout);
    const requestId = options.requestId ?? crypto.randomUUID();
    const request = ModelApiInboundSchema.parse({ ...message, requestId });
    const responseType = request.type.replace(/\.request$/, ".response") as T["type"];
    const payload = await this.sendRequest({
      requestId,
      message: request,
      responseType,
      timeout: options.timeout,
    });
    const response = schema.parse({ type: responseType, payload });
    if (response.payload.requestId !== requestId)
      throw new Error("Model API response requestId mismatch");
    return response.payload;
  }

  getModelApiStatus(options?: ModelApiRequestOptions) {
    return this.request(
      { type: "modelApi.status.get.request" },
      ModelApiStatusGetResponseSchema,
      options,
    );
  }

  listModelApiInvocations(options?: ModelApiRequestOptions) {
    return this.request(
      { type: "modelApi.invocations.list.request" },
      ModelApiInvocationsListResponseSchema,
      options,
    );
  }

  getModelApiConfig(options?: ModelApiRequestOptions) {
    return this.request(
      { type: "modelApi.config.get.request" },
      ModelApiConfigGetResponseSchema,
      options,
    );
  }

  saveModelApiConfig(
    config: ModelApiEditableConfig,
    clientToken?: string,
    options?: ModelApiRequestOptions,
  ) {
    return this.request(
      {
        type: "modelApi.config.save.request",
        config,
        ...(clientToken?.trim() ? { clientToken: clientToken.trim() } : {}),
      },
      ModelApiConfigSaveResponseSchema,
      options,
    );
  }
}
