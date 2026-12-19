import {
  MODEL_API_RESULT_ERROR_LIMIT,
  ModelApiInboundSchema,
  ModelApiOutboundSchema,
  type ModelApiInboundMessage,
  type ModelApiOutboundMessage,
} from "@getpaseo/protocol/model-api/model-api-messages";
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
 * B17 loopback 模型 API —— 状态与配置会话处理器。
 *
 * 状态/配置视图均脱敏：不含 clientToken 明文；配置保存会持久化到宿主私有存储并按请求生效。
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
      case "modelApi.config.get.request":
        response = {
          type: "modelApi.config.get.response",
          payload: {
            requestId: inbound.requestId,
            config: this.runtime?.getConfigView() ?? null,
          },
        };
        break;
      case "modelApi.config.save.request":
        response = this.saveConfigResponse(inbound);
        break;
    }
    if (this.stopped) return Promise.resolve();
    this.emit(ModelApiOutboundSchema.parse(response), source);
    return Promise.resolve();
  }

  private statusResponse(
    message: Extract<ModelApiInboundMessage, { type: "modelApi.status.get.request" }>,
  ): Extract<ModelApiOutboundMessage, { type: "modelApi.status.get.response" }> {
    const config = this.runtime?.getConfig();
    return {
      type: "modelApi.status.get.response",
      payload: {
        requestId: message.requestId,
        enabled: this.runtime?.isEnabled() ?? false,
        view: config ? (this.runtime?.getStatusView() ?? null) : null,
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
        invocations: this.runtime
          ? this.runtime.getService().list().map(sanitizeModelInvocation)
          : [],
      },
    };
  }

  private saveConfigResponse(
    message: Extract<ModelApiInboundMessage, { type: "modelApi.config.save.request" }>,
  ): Extract<ModelApiOutboundMessage, { type: "modelApi.config.save.response" }> {
    if (!this.runtime) {
      return {
        type: "modelApi.config.save.response",
        payload: { requestId: message.requestId, config: null, error: "模型 API 不可用" },
      };
    }
    try {
      const config = this.runtime.saveConfig(message.config, message.clientToken);
      return {
        type: "modelApi.config.save.response",
        payload: { requestId: message.requestId, config, error: null },
      };
    } catch (error) {
      return {
        type: "modelApi.config.save.response",
        payload: {
          requestId: message.requestId,
          config: this.runtime.getConfigView(),
          error: error instanceof Error ? error.message : "模型 API 配置保存失败",
        },
      };
    }
  }

  stop(): void {
    this.stopped = true;
  }
}
