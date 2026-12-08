import type { z } from "zod";
import type {
  LarkVoiceSummaryListResponseSchema,
  LarkVoiceSummaryGetResponseSchema,
  LarkVoiceSummaryCancelResponseSchema,
} from "@getpaseo/protocol/channel/lark/voice-summary-rpc-schemas";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface LarkVoiceSummaryRequestOptions {
  requestId?: string;
  signal?: AbortSignal;
}
export interface ListLarkVoiceSummariesOptions extends LarkVoiceSummaryRequestOptions {
  limit?: number;
}

export class LarkVoiceSummaryRpcClient {
  constructor(private readonly request: FeatureRpcRequest) {}

  list(options: ListLarkVoiceSummariesOptions = {}) {
    return this.request({
      requestId: options.requestId,
      signal: options.signal,
      message: {
        type: "channel.lark.voice_summary.list.request",
        ...(options.limit === undefined ? {} : { limit: options.limit }),
      },
      responseType: "channel.lark.voice_summary.list.response",
    }) as Promise<z.infer<typeof LarkVoiceSummaryListResponseSchema>["payload"]>;
  }

  get(actionId: string, options: LarkVoiceSummaryRequestOptions = {}) {
    return this.request({
      requestId: options.requestId,
      signal: options.signal,
      message: { type: "channel.lark.voice_summary.get.request", actionId },
      responseType: "channel.lark.voice_summary.get.response",
    }) as Promise<z.infer<typeof LarkVoiceSummaryGetResponseSchema>["payload"]>;
  }

  cancel(actionId: string, options: LarkVoiceSummaryRequestOptions = {}) {
    return this.request({
      requestId: options.requestId,
      signal: options.signal,
      message: { type: "channel.lark.voice_summary.cancel.request", actionId },
      responseType: "channel.lark.voice_summary.cancel.response",
    }) as Promise<z.infer<typeof LarkVoiceSummaryCancelResponseSchema>["payload"]>;
  }
}
