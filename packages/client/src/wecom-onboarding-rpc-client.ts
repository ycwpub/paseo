import {
  WecomChannelApplyBotRequestSchema,
  WecomChannelApplyBotResponseSchema,
  WecomChannelGetBotApplicationRequestSchema,
  WecomChannelGetBotApplicationResponseSchema,
  WecomChannelCancelBotApplicationRequestSchema,
  WecomChannelCancelBotApplicationResponseSchema,
  WecomChannelRetryBotApplicationRequestSchema,
  WecomChannelRetryBotApplicationResponseSchema,
  WecomChannelGetStatusRequestSchema,
  WecomChannelGetStatusResponseSchema,
  type WecomApplicationOptions,
  type WecomBotApplication,
  type SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface WecomApplicationRequestOptions {
  applicationId: string;
  requestId?: string;
}
export interface WecomStatusRequestOptions {
  requestId?: string;
}

export class WecomOnboardingRpcClient {
  constructor(
    private readonly send: FeatureRpcRequest,
    private readonly supported: () => boolean,
    private readonly subscribe: (handler: (message: SessionOutboundMessage) => void) => () => void,
  ) {}

  private checkCapability() {
    if (!this.supported()) throw new Error("Host does not support wecomBotApplication");
  }

  async apply(
    options: WecomApplicationOptions = {},
    onLateApplication?: (application: WecomBotApplication) => void,
  ) {
    this.checkCapability();
    const requestId = crypto.randomUUID();
    const message = WecomChannelApplyBotRequestSchema.parse({
      ...options,
      requestId,
      type: "channel.wecom.apply_bot.request",
    });
    const started = Date.now();
    let timedOut = false;
    const stop = this.subscribe((response) => {
      if (
        !timedOut ||
        response.type !== "channel.wecom.apply_bot.response" ||
        response.payload.requestId !== requestId
      )
        return;
      const parsed = WecomChannelApplyBotResponseSchema.safeParse(response);
      if (!parsed.success) return;
      cleanup();
      if (parsed.data.payload.application && !parsed.data.payload.error)
        onLateApplication?.(parsed.data.payload.application);
    });
    // The native waiter is removed at 10s; observe a single correlated late reply for another minute.
    const timer = setTimeout(() => stop(), 70_000);
    const cleanup = () => {
      stop();
      clearTimeout(timer);
    };
    try {
      const payload = await this.send({
        requestId,
        message,
        responseType: "channel.wecom.apply_bot.response",
        timeout: 10_000,
      });
      cleanup();
      return WecomChannelApplyBotResponseSchema.parse({
        type: "channel.wecom.apply_bot.response",
        payload,
      }).payload;
    } catch (reason) {
      timedOut = Date.now() - started >= 10_000;
      if (!timedOut) cleanup();
      throw reason;
    }
  }

  async application(action: "get" | "cancel" | "retry", options: WecomApplicationRequestOptions) {
    this.checkCapability();
    const requestId = options.requestId ?? crypto.randomUUID();
    const schemas = {
      get: [
        WecomChannelGetBotApplicationRequestSchema,
        WecomChannelGetBotApplicationResponseSchema,
      ],
      cancel: [
        WecomChannelCancelBotApplicationRequestSchema,
        WecomChannelCancelBotApplicationResponseSchema,
      ],
      retry: [
        WecomChannelRetryBotApplicationRequestSchema,
        WecomChannelRetryBotApplicationResponseSchema,
      ],
    } as const;
    const [request, response] = schemas[action];
    const message = request.parse({ ...options, requestId, type: request.shape.type.value });
    const payload = await this.send({
      requestId,
      message,
      responseType: response.shape.type.value,
      timeout: 10_000,
    });
    return response.parse({ type: response.shape.type.value, payload }).payload;
  }

  async status(options: WecomStatusRequestOptions = {}) {
    this.checkCapability();
    const requestId = options.requestId ?? crypto.randomUUID();
    const message = WecomChannelGetStatusRequestSchema.parse({
      requestId,
      type: "channel.wecom.get_status.request",
    });
    const payload = await this.send({
      requestId,
      message,
      responseType: "channel.wecom.get_status.response",
      timeout: 10_000,
    });
    return WecomChannelGetStatusResponseSchema.parse({
      type: "channel.wecom.get_status.response",
      payload,
    }).payload;
  }
}
