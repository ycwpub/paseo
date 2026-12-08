import type { MiniappContactInput, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { FeatureRpcRequest } from "./daemon-resource-rpc-client.js";

export interface MiniappContactRequestOptions {
  requestId?: string;
}
type MiniappContactPayload = Extract<
  SessionOutboundMessage,
  { type: "channel.miniapp.directory.list.response" }
>["payload"];

export class MiniappContactRpcClient {
  constructor(private readonly request: FeatureRpcRequest) {}

  list(options?: MiniappContactRequestOptions): Promise<MiniappContactPayload> {
    return this.request({
      requestId: options?.requestId,
      message: { type: "channel.miniapp.directory.list.request" },
      responseType: "channel.miniapp.directory.list.response",
    }) as Promise<MiniappContactPayload>;
  }

  create(input: MiniappContactInput): Promise<MiniappContactPayload> {
    return this.request({
      message: { type: "channel.miniapp.directory.create.request", input },
      responseType: "channel.miniapp.directory.create.response",
    }) as Promise<MiniappContactPayload>;
  }

  update(id: string, input: MiniappContactInput): Promise<MiniappContactPayload> {
    return this.request({
      message: { type: "channel.miniapp.directory.update.request", id, input },
      responseType: "channel.miniapp.directory.update.response",
    }) as Promise<MiniappContactPayload>;
  }

  deleteMany(ids: string[]): Promise<MiniappContactPayload> {
    return this.request({
      message: { type: "channel.miniapp.directory.delete.request", ids },
      responseType: "channel.miniapp.directory.delete.response",
    }) as Promise<MiniappContactPayload>;
  }
}
