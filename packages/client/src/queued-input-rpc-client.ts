import {
  QueuedInputInboundSchema,
  QueuedInputOutboundSchema,
  type QueuedInputRequestMessage,
  type QueuedInputResponseMessage,
  type QueuedInputResources,
} from "@getpaseo/protocol/queued-input-messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface QueuedInputRequestOptions {
  requestId?: string;
  timeout?: number;
  signal?: AbortSignal;
}

type Operation = "enqueue" | "list" | "get" | "reconcile" | "edit" | "reorder" | "delete" | "steer";
type Payload<T extends Operation> = Extract<
  QueuedInputResponseMessage,
  { type: `agent.queuedInput.${T}.response` }
>["payload"];

/**
 * Client for the daemon-owned queued-input RPC (R3 typed port). The daemon's
 * acceptance/receipt is the sole delivery truth: enqueue returns the persisted
 * projection, a lost reply is reconciled by the SAME input id, and no operation
 * ever fabricates a fresh id. Capability is checked once per call through the
 * injected `supported` predicate (bound to the owning host's server info).
 */
export class QueuedInputRpcClient {
  constructor(
    private readonly send: FeatureRpcRequest,
    private readonly supported: () => boolean,
  ) {}

  private async request<T extends Operation>(
    operation: T,
    agentId: string,
    fields: Record<string, unknown> = {},
    options: QueuedInputRequestOptions = {},
  ): Promise<Payload<T>> {
    if (!this.supported()) throw new Error("Daemon does not support daemonQueuedInput");
    options.signal?.throwIfAborted();
    const requestId = options.requestId ?? crypto.randomUUID();
    const message = QueuedInputInboundSchema.parse({
      type: `agent.queuedInput.${operation}.request`,
      requestId,
      agentId,
      ...fields,
    }) as QueuedInputRequestMessage;
    const responseType = `agent.queuedInput.${operation}.response` as const;
    const raw = await this.send({
      requestId,
      message,
      responseType,
      timeout: options.timeout,
      signal: options.signal,
    });
    const response = QueuedInputOutboundSchema.parse({ type: responseType, payload: raw });
    return this.normalize(response, requestId, agentId);
  }

  private normalize<T extends Operation>(
    response: QueuedInputResponseMessage,
    requestId: string,
    agentId: string,
  ): Payload<T> {
    const payload = response.payload;
    if (payload.requestId !== requestId || payload.agentId !== agentId)
      throw new Error("Queued input response correlation mismatch");
    if ("expectedTurnId" in payload && "status" in payload) {
      if (
        payload.status !== "accepted" &&
        payload.status !== "unavailable" &&
        payload.status !== "unknown"
      )
        throw new Error("Queued input steer status mismatch");
    }
    return payload as Payload<T>;
  }

  enqueue(
    agentId: string,
    input: { inputId: string; prompt: string | unknown[]; resources: QueuedInputResources },
    options?: QueuedInputRequestOptions,
  ) {
    return this.request("enqueue", agentId, input, options);
  }

  list(agentId: string, options?: QueuedInputRequestOptions) {
    return this.request("list", agentId, {}, options);
  }

  get(agentId: string, inputId: string, options?: QueuedInputRequestOptions) {
    return this.request("get", agentId, { inputId }, options);
  }

  reconcile(agentId: string, inputId: string, options?: QueuedInputRequestOptions) {
    return this.request("reconcile", agentId, { inputId }, options);
  }

  edit(
    agentId: string,
    inputId: string,
    revision: number,
    changes: { prompt?: string | unknown[]; resources?: QueuedInputResources },
    options?: QueuedInputRequestOptions,
  ) {
    return this.request("edit", agentId, { inputId, revision, changes }, options);
  }

  reorder(
    agentId: string,
    entries: Array<{ inputId: string; revision: number }>,
    options?: QueuedInputRequestOptions,
  ) {
    return this.request("reorder", agentId, { entries }, options);
  }

  remove(
    agentId: string,
    inputId: string,
    revision: number,
    reason?: string,
    options?: QueuedInputRequestOptions,
  ) {
    return this.request("delete", agentId, { inputId, revision, reason }, options);
  }

  steer(
    agentId: string,
    expectedTurnId: string,
    prompt: string | unknown[],
    options?: QueuedInputRequestOptions,
  ) {
    return this.request("steer", agentId, { expectedTurnId, prompt }, options);
  }
}
