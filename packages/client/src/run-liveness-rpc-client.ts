import {
  RunLivenessInboundSchema,
  RunLivenessConfigGetResponseSchema,
  RunLivenessConfigSetResponseSchema,
  type RunLivenessConfig,
} from "@getpaseo/protocol/run-liveness-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface RunLivenessRequestOptions {
  requestId?: string;
  timeout?: number;
}
export class RunLivenessRpcClient {
  constructor(
    private readonly send: FeatureRpcRequest,
    private readonly supported: () => boolean,
  ) {}
  private async request(
    config: RunLivenessConfig | undefined,
    options: RunLivenessRequestOptions = {},
  ) {
    if (!this.supported()) throw new Error("Daemon does not support runLiveness");
    if (
      options.timeout !== undefined &&
      (!Number.isFinite(options.timeout) || options.timeout <= 0)
    )
      throw new Error("Run liveness timeout must be positive");
    const requestId = options.requestId ?? crypto.randomUUID();
    const message = RunLivenessInboundSchema.parse(
      config
        ? { type: "run_liveness.config.set.request", requestId, config }
        : { type: "run_liveness.config.get.request", requestId },
    );
    const responseType = config
      ? "run_liveness.config.set.response"
      : "run_liveness.config.get.response";
    const payload = await this.send({ requestId, message, responseType, timeout: options.timeout });
    const schema = config ? RunLivenessConfigSetResponseSchema : RunLivenessConfigGetResponseSchema;
    const response = schema.parse({ type: responseType, payload });
    if (response.payload.requestId !== requestId)
      throw new Error("Run liveness requestId mismatch");
    return response.payload;
  }
  getConfig(options?: RunLivenessRequestOptions) {
    return this.request(undefined, options);
  }
  configure(config: RunLivenessConfig, options?: RunLivenessRequestOptions) {
    return this.request(config, options);
  }
}
