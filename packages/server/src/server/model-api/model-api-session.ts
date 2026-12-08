import {
  MODEL_API_RESULT_ERROR_LIMIT,
  ModelApiInboundSchema,
  ModelApiOutboundSchema,
  type ModelApiInboundMessage,
  type ModelApiOutboundMessage,
} from "@getpaseo/protocol/model-api/model-api-messages";
import { runLocalModelApiStatus } from "./command.js";
import type { ModelInvocation } from "./service.js";
import type { ModelApiRuntime } from "./model-api-runtime.js";
import type { SessionInboundMessage } from "../messages.js";

/** 调用项脱敏：result/error 按长度上限截断，避免模型输出/错误原文无界塞进 RPC。 */
export function sanitizeModelInvocation(invocation: ModelInvocation) {
  return {
    id: invocation.id,
    model: invocation.model,
    status: invocation.status,
    createdAt: invocation.createdAt,
    deadlineAt: invocation.deadlineAt,
    result: invocation.result ? invocation.result.slice(0, MODEL_API_RESULT_ERROR_LIMIT) : null,
    error: invocation.error ? invocation.error.slice(0, MODEL_API_RESULT_ERROR_LIMIT) : null,
  };
}

/**
 * B17 loopback 模型 API —— 只读状态会话处理器。
 *
 * 仅处理 modelApi.* 两种只读请求；未启用（runtime 缺失）时返回 enabled=false / 空列表，
 * 不抛错、不产生任何写操作。
 */
export class ModelApiSession {
  private stopped = false;
  constructor(
    private readonly runtime: ModelApiRuntime | undefined,
    private readonly emit: (message: ModelApiOutboundMessage, source?: object) => void,
  ) {}

  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (!message.type.startsWith("modelApi.")) return undefined;
    const inbound = ModelApiInboundSchema.parse(message);
    let response: ModelApiOutboundMessage;
    switch (inbound.type) {
      case "modelApi.status.get.request":
        response = this.statusResponse(inbound);
        break;
      case "modelApi.invocations.list.request":
        response = this.invocationsResponse(inbound);
        break;
    }
    if (this.stopped) return Promise.resolve();
    this.emit(ModelApiOutboundSchema.parse(response), source);
    return Promise.resolve();
  }

  private statusResponse(
    message: Extract<ModelApiInboundMessage, { type: "modelApi.status.get.request" }>,
  ): Extract<ModelApiOutboundMessage, { type: "modelApi.status.get.response" }> {
    return {
      type: "modelApi.status.get.response",
      payload: {
        requestId: message.requestId,
        enabled: this.runtime !== undefined,
        view: this.runtime
          ? runLocalModelApiStatus(this.runtime.config, this.runtime.runtimeSettings)
          : null,
      },
    };
  }

  private invocationsResponse(
    message: Extract<ModelApiInboundMessage, { type: "modelApi.invocations.list.request" }>,
  ): Extract<ModelApiOutboundMessage, { type: "modelApi.invocations.list.response" }> {
    return {
      type: "modelApi.invocations.list.response",
      payload: {
        requestId: message.requestId,
        invocations: this.runtime ? this.runtime.service.list().map(sanitizeModelInvocation) : [],
      },
    };
  }

  stop(): void {
    this.stopped = true;
  }
}
