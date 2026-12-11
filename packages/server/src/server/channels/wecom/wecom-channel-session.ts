import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type pino from "pino";
import { WecomChannelStore } from "./wecom-channel-store.js";
import type { WecomChannelService } from "./wecom-channel-service.js";
import { WecomOnboardingSession } from "./wecom-onboarding-session.js";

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
  private readonly service: WecomChannelService | null;
  private readonly onboarding: WecomOnboardingSession | null;
  private readonly canManage: (type?: WecomChannelSessionRequest["type"]) => boolean;

  constructor(options: {
    host: WecomChannelSessionHost;
    store: WecomChannelStore;
    logger: pino.Logger;
    service?: WecomChannelService | null;
    actor?: string;
    canManage?: (type?: WecomChannelSessionRequest["type"]) => boolean;
  }) {
    this.host = options.host;
    this.store = options.store;
    this.logger = options.logger.child({ module: "wecom-channel-session" });
    this.service = options.service ?? null;
    this.canManage = options.canManage ?? (() => false);
    this.onboarding = this.service
      ? new WecomOnboardingSession({
          service: this.service,
          emit: (message) => this.host.emit(message),
          actor: options.actor ?? "",
          canManage: this.canManage,
        })
      : null;
  }

  handleRequest(message: WecomChannelSessionRequest): undefined | Promise<void> {
    if (
      message.type !== "channel.wecom.get_config.request" &&
      message.type !== "channel.wecom.set_config.request"
    ) {
      return this.onboarding?.handle(message).then(() => undefined);
    }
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
          if (this.service) {
            const canManage = () => this.canManage(message.type);
            if (!canManage()) {
              this.emitErrorResponse(message, "需要主机管理权限");
              return;
            }
            const { type: _type, requestId: _requestId, ...input } = message;
            return this.service
              .configure(input, canManage)
              .then((config) => {
                if (!canManage()) throw new Error("wecom_management_required");
                return this.emitResponse({
                  type: "channel.wecom.set_config.response",
                  payload: { requestId: message.requestId, config, error: null },
                });
              })
              .catch(() => {
                this.emitErrorResponse(message, "企业微信配置未保存，请检查身份绑定和执行配置");
              });
          }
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
