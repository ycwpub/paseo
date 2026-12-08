import {
  RecoveryInboundSchema,
  RecoveryOutboundSchema,
  type RecoveryRequestMessage,
  type RecoveryResponseMessage,
} from "@getpaseo/protocol/confirmed-recovery-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface RecoveryRequestOptions {
  requestId?: string;
  timeout?: number;
  signal?: AbortSignal;
}
export interface RecoveryWaitOptions extends RecoveryRequestOptions {
  timeoutMs?: number;
}
type Operation = "list" | "get" | "models" | "confirm" | "wait" | "reconcile" | "wait.cancel";
type Payload<T extends Operation> = Extract<
  RecoveryResponseMessage,
  {
    type: `agent.recovery.${T}.response`;
  }
>["payload"];

export class ConfirmedRecoveryRpcClient {
  constructor(
    private readonly send: FeatureRpcRequest,
    private readonly supported: () => boolean,
    private readonly connected: () => boolean,
  ) {}
  private async request<T extends Operation>(
    operation: T,
    agentId: string,
    fields: Record<string, unknown> = {},
    options: RecoveryRequestOptions = {},
  ): Promise<Payload<T>> {
    // This is the single optional-capability boundary, including explicit wait cancellation.
    if (!this.supported()) throw new Error("Daemon does not support confirmedRecovery");
    if (
      options.timeout !== undefined &&
      (!Number.isFinite(options.timeout) || options.timeout <= 0)
    )
      throw new Error("Recovery timeout must be positive");
    options.signal?.throwIfAborted();
    const requestId = options.requestId ?? crypto.randomUUID();
    const message: RecoveryRequestMessage = RecoveryInboundSchema.parse({
      type: `agent.recovery.${operation}.request`,
      requestId,
      agentId,
      ...fields,
    });
    const responseType = `agent.recovery.${operation}.response` as const;
    try {
      const raw = await this.send({
        requestId,
        message,
        responseType,
        timeout: options.timeout,
        signal: options.signal,
      });
      const response = RecoveryOutboundSchema.parse({ type: responseType, payload: raw });
      return this.normalize<T>(response, requestId, agentId, fields.actionId);
    } catch (error) {
      if (operation === "wait" && this.connected()) {
        try {
          await this.request(
            "wait.cancel",
            agentId,
            {
              actionId: fields.actionId,
              waitRequestId: requestId,
            },
            { timeout: 1000 },
          );
        } catch {
          /* Detach and the server's bounded timeout are the fallback cleanup. */
        }
      }
      throw error;
    }
  }
  private normalize<T extends Operation>(
    response: RecoveryResponseMessage,
    requestId: string,
    agentId: string,
    actionId: unknown,
  ): Payload<T> {
    const payload = response.payload;
    if (payload.requestId !== requestId || payload.agentId !== agentId)
      throw new Error("Recovery response correlation mismatch");
    if ("actions" in payload && payload.actions.some((action) => action.agentId !== agentId))
      throw new Error("Recovery action ownership mismatch");
    if ("action" in payload) {
      if (
        (payload.action &&
          (payload.action.agentId !== agentId || payload.action.actionId !== actionId)) ||
        (payload.operationId != null && payload.operationId !== actionId)
      )
        throw new Error("Recovery operation identity mismatch");
      return {
        ...payload,
        operationId: payload.operationId ?? actionId,
        restoration: payload.restoration ?? null,
      } as Payload<T>;
    }
    return payload as Payload<T>;
  }
  list(agentId: string, options?: RecoveryRequestOptions) {
    return this.request("list", agentId, {}, options);
  }
  get(agentId: string, actionId: string, options?: RecoveryRequestOptions) {
    return this.request("get", agentId, { actionId }, options);
  }
  models(agentId: string, options?: RecoveryRequestOptions) {
    return this.request("models", agentId, {}, options);
  }
  confirm(agentId: string, actionId: string, options?: RecoveryRequestOptions) {
    return this.request("confirm", agentId, { actionId }, options);
  }
  wait(agentId: string, actionId: string, options: RecoveryWaitOptions = {}) {
    const timeoutMs = options.timeoutMs ?? 30_000;
    return this.request(
      "wait",
      agentId,
      { actionId, timeoutMs },
      {
        ...options,
        timeout: options.timeout ?? timeoutMs + 5000,
      },
    );
  }
  reconcile(agentId: string, actionId: string, options?: RecoveryRequestOptions) {
    return this.request("reconcile", agentId, { actionId }, options);
  }
}
