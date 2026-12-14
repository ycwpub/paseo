import type { z } from "zod";
import type {
  LarkCommandConfigCreateInput,
  LarkCommandConfigUpdateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
import type { LarkTaskIdentity } from "@getpaseo/protocol/channel/lark/task-identity";
import {
  LarkCommandListResponseSchema,
  LarkCommandCreateResponseSchema,
  LarkCommandUpdateResponseSchema,
  LarkCommandDeleteResponseSchema,
  LarkCommandExecutionListResponseSchema,
  LarkCommandExecutionPauseResponseSchema,
  LarkCommandExecutionDeleteResponseSchema,
} from "@getpaseo/protocol/channel/lark/command-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface LarkCommandRequestOptions {
  requestId?: string;
  signal?: AbortSignal;
}
export interface ListLarkCommandsOptions extends LarkCommandRequestOptions {
  botId?: string;
  identity?: LarkTaskIdentity;
}
export interface LarkCommandExecutionRequestOptions extends LarkCommandRequestOptions {
  configId?: string;
}
export interface ListLarkCommandExecutionsOptions extends LarkCommandExecutionRequestOptions {
  botId?: string;
  identity?: LarkTaskIdentity;
}

export class LarkCommandRpcClient {
  constructor(private readonly sendRequest: FeatureRpcRequest) {}

  list(options: ListLarkCommandsOptions = {}) {
    return this.request(
      {
        requestId: options.requestId,
        signal: options.signal,
        message: {
          type: "channel.lark.command.list.request",
          ...(options.botId === undefined ? {} : { botId: options.botId }),
          ...(options.identity === undefined ? {} : { identity: options.identity }),
        },
        responseType: "channel.lark.command.list.response",
      },
      LarkCommandListResponseSchema.shape.payload,
    );
  }
  create(config: LarkCommandConfigCreateInput, options: LarkCommandRequestOptions = {}) {
    return this.request(
      {
        ...options,
        message: { type: "channel.lark.command.create.request", config },
        responseType: "channel.lark.command.create.response",
      },
      LarkCommandCreateResponseSchema.shape.payload,
    );
  }
  update(
    id: string,
    config: LarkCommandConfigUpdateInput,
    options: LarkCommandRequestOptions = {},
  ) {
    return this.request(
      {
        ...options,
        message: { type: "channel.lark.command.update.request", id, config },
        responseType: "channel.lark.command.update.response",
      },
      LarkCommandUpdateResponseSchema.shape.payload,
    );
  }
  delete(id: string, options: LarkCommandRequestOptions = {}) {
    return this.request(
      {
        ...options,
        message: { type: "channel.lark.command.delete.request", id },
        responseType: "channel.lark.command.delete.response",
      },
      LarkCommandDeleteResponseSchema.shape.payload,
    );
  }
  listExecutions(options: ListLarkCommandExecutionsOptions = {}) {
    return this.request(
      {
        requestId: options.requestId,
        signal: options.signal,
        message: {
          type: "channel.lark.command.execution.list.request",
          ...(options.configId === undefined ? {} : { configId: options.configId }),
          ...(options.botId === undefined ? {} : { botId: options.botId }),
          ...(options.identity === undefined ? {} : { identity: options.identity }),
        },
        responseType: "channel.lark.command.execution.list.response",
      },
      LarkCommandExecutionListResponseSchema.shape.payload,
    );
  }
  pauseExecutions(executionIds: string[], options: LarkCommandExecutionRequestOptions = {}) {
    return this.request(
      {
        requestId: options.requestId,
        signal: options.signal,
        message: {
          type: "channel.lark.command.execution.pause.request",
          executionIds,
          ...(options.configId === undefined ? {} : { configId: options.configId }),
        },
        responseType: "channel.lark.command.execution.pause.response",
      },
      LarkCommandExecutionPauseResponseSchema.shape.payload,
    );
  }
  deleteExecutions(executionIds: string[], options: LarkCommandExecutionRequestOptions = {}) {
    return this.request(
      {
        requestId: options.requestId,
        signal: options.signal,
        message: {
          type: "channel.lark.command.execution.delete.request",
          executionIds,
          ...(options.configId === undefined ? {} : { configId: options.configId }),
        },
        responseType: "channel.lark.command.execution.delete.response",
      },
      LarkCommandExecutionDeleteResponseSchema.shape.payload,
    );
  }

  private async request<T>(
    params: Parameters<FeatureRpcRequest>[0],
    payloadSchema: z.ZodType<T>,
  ): Promise<T> {
    return payloadSchema.parse(await this.sendRequest(params));
  }
}
