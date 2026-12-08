import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type pino from "pino";
import { WecomChannelStore } from "./wecom-channel-store.js";

export type WecomChannelSessionRequest = Extract<
  SessionInboundMessage,
  { type: `channel.wecom.${string}.request` }
>;

export function isWecomChannelSessionRequest(
  message: SessionInboundMessage,
): message is WecomChannelSessionRequest {
  return message.type.startsWith("channel.wecom.") && message.type.endsWith(".request");
}

type WecomChannelResponse = Extract<
  SessionOutboundMessage,
  {
    type: "channel.wecom.get_config.response" | "channel.wecom.set_config.response";
  }
>;

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface WecomChannelSessionHost {
  emit(message: SessionOutboundMessage): void;
}

export class WecomChannelSession {
  private readonly host: WecomChannelSessionHost;
  private readonly store: WecomChannelStore;
  private readonly logger: pino.Logger;

  constructor(options: {
    host: WecomChannelSessionHost;
    store: WecomChannelStore;
    logger: pino.Logger;
  }) {
    this.host = options.host;
    this.store = options.store;
    this.logger = options.logger.child({ module: "wecom-channel-session" });
  }

  handleRequest(message: WecomChannelSessionRequest): void {
    try {
      switch (message.type) {
        case "channel.wecom.get_config.request":
          this.emitResponse({
            type: "channel.wecom.get_config.response",
            payload: {
              requestId: message.requestId,
              config: this.store.getConfig(),
              error: null,
            },
          });
          return;
        case "channel.wecom.set_config.request":
          this.emitResponse({
            type: "channel.wecom.set_config.response",
            payload: {
              requestId: message.requestId,
              config: this.store.configure({
                botId: message.botId,
                secret: message.secret,
                enabled: message.enabled,
              }),
              error: null,
            },
          });
          return;
      }
    } catch (error) {
      this.logger.warn({ err: error, requestType: message.type }, "WeCom channel RPC failed");
      this.emitErrorResponse(message, getErrorMessage(error));
    }
  }

  private emitResponse(message: WecomChannelResponse): void {
    this.host.emit(message);
  }

  private emitErrorResponse(message: WecomChannelSessionRequest, error: string): void {
    switch (message.type) {
      case "channel.wecom.get_config.request":
        this.emitResponse({
          type: "channel.wecom.get_config.response",
          payload: { requestId: message.requestId, config: null, error },
        });
        return;
      case "channel.wecom.set_config.request":
        this.emitResponse({
          type: "channel.wecom.set_config.response",
          payload: { requestId: message.requestId, config: null, error },
        });
        return;
    }
  }
}
