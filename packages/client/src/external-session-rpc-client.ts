import { z } from "zod";
import {
  ExternalSessionAttachResponseSchema,
  ExternalSessionDetachResponseSchema,
  ExternalSessionDiscoverResponseSchema,
  ExternalSessionInboundSchema,
  ExternalSessionListResponseSchema,
  ExternalSessionSendResponseSchema,
  type ExternalSessionAttachInput,
  type ExternalSessionInboundMessage,
  type ExternalSessionOutboundMessage,
  type ExternalSessionSendInput,
} from "@getpaseo/protocol/external-session/external-session-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface ExternalSessionRequestOptions {
  requestId?: string;
  timeout?: number;
}

export class ExternalSessionRpcClient {
  constructor(
    private readonly sendRequest: FeatureRpcRequest,
    private readonly isSupported: () => boolean,
  ) {}

  private async request<T extends ExternalSessionOutboundMessage>(
    message: { type: ExternalSessionInboundMessage["type"] } & Record<string, unknown>,
    schema: z.ZodType<T>,
    options: ExternalSessionRequestOptions = {},
  ): Promise<T["payload"]> {
    if (!this.isSupported()) throw new Error("Daemon does not support externalSession");
    if (options.timeout !== undefined) z.number().finite().positive().parse(options.timeout);
    const requestId = options.requestId ?? crypto.randomUUID();
    const request = ExternalSessionInboundSchema.parse({ ...message, requestId });
    const responseType = request.type.replace(/\.request$/, ".response") as T["type"];
    const payload = await this.sendRequest({
      requestId,
      message: request,
      responseType,
      timeout: options.timeout,
    });
    const response = schema.parse({ type: responseType, payload });
    if (response.payload.requestId !== requestId)
      throw new Error("External session response requestId mismatch");
    return response.payload;
  }

  discover(options?: ExternalSessionRequestOptions) {
    return this.request(
      { type: "externalSession.discover.request" },
      ExternalSessionDiscoverResponseSchema,
      options,
    );
  }

  list(options?: ExternalSessionRequestOptions) {
    return this.request(
      { type: "externalSession.list.request" },
      ExternalSessionListResponseSchema,
      options,
    );
  }

  attach(input: ExternalSessionAttachInput, options?: ExternalSessionRequestOptions) {
    return this.request(
      { type: "externalSession.attach.request", ...input },
      ExternalSessionAttachResponseSchema,
      options,
    );
  }

  send(input: ExternalSessionSendInput, options?: ExternalSessionRequestOptions) {
    return this.request(
      { type: "externalSession.send.request", ...input },
      ExternalSessionSendResponseSchema,
      options,
    );
  }

  detach(bindingId: string, options?: ExternalSessionRequestOptions) {
    return this.request(
      { type: "externalSession.detach.request", bindingId },
      ExternalSessionDetachResponseSchema,
      options,
    );
  }
}
