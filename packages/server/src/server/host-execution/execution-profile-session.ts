import {
  ExecutionProfileInboundSchema,
  ExecutionProfileOutboundSchema,
  type ExecutionProfileInboundMessage,
  type ExecutionProfileOutboundMessage,
} from "@getpaseo/protocol/execution-profile/execution-profile-messages";
import {
  loadExecutionProfileConfig,
  saveExecutionProfileConfig,
} from "./execution-profile-persistence.js";
import type { ExecutionProfileRuntime } from "./execution-profile-runtime.js";
import type { SessionInboundMessage } from "../messages.js";

/**
 * B18 零额外注入 —— 执行配置保存/恢复会话处理器。
 *
 * 处理 executionProfile.get/set 两种请求：get 读取 daemon 自身 paseoHome 下的
 * execution-profile.json（文件不存在返回默认 {zeroInjection:false}），set 先保存再返回
 * 保存后的配置。写失败/校验失败的中文错误由 persistence 层抛出并向上传播。
 */
export class ExecutionProfileSession {
  private stopped = false;
  constructor(
    private readonly runtime: ExecutionProfileRuntime | undefined,
    private readonly emit: (message: ExecutionProfileOutboundMessage, source?: object) => void,
  ) {}

  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (!message.type.startsWith("executionProfile.")) return undefined;
    const inbound = ExecutionProfileInboundSchema.parse(message);
    let response: ExecutionProfileOutboundMessage;
    switch (inbound.type) {
      case "executionProfile.get.request":
        response = this.getResponse(inbound);
        break;
      case "executionProfile.set.request":
        response = this.setResponse(inbound);
        break;
    }
    if (this.stopped) return Promise.resolve();
    this.emit(ExecutionProfileOutboundSchema.parse(response), source);
    return Promise.resolve();
  }

  private requirePaseoHome(): string {
    if (!this.runtime) throw new Error("执行配置运行时未初始化");
    return this.runtime.paseoHome;
  }

  private getResponse(
    message: Extract<ExecutionProfileInboundMessage, { type: "executionProfile.get.request" }>,
  ): Extract<ExecutionProfileOutboundMessage, { type: "executionProfile.get.response" }> {
    const config = loadExecutionProfileConfig(this.requirePaseoHome());
    return {
      type: "executionProfile.get.response",
      payload: { requestId: message.requestId, zeroInjection: config.zeroInjection },
    };
  }

  private setResponse(
    message: Extract<ExecutionProfileInboundMessage, { type: "executionProfile.set.request" }>,
  ): Extract<ExecutionProfileOutboundMessage, { type: "executionProfile.set.response" }> {
    saveExecutionProfileConfig(this.requirePaseoHome(), {
      zeroInjection: message.zeroInjection,
    });
    return {
      type: "executionProfile.set.response",
      payload: { requestId: message.requestId, zeroInjection: message.zeroInjection },
    };
  }

  stop(): void {
    this.stopped = true;
  }
}
