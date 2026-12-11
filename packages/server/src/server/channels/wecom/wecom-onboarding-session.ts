import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { WecomChannelService } from "./wecom-channel-service.js";
import type { SessionAuthorization } from "../../authorization/index.js";

type Request = Extract<SessionInboundMessage, { type: `channel.wecom.${string}.request` }>;
type ApplicationRequest = Extract<
  Request,
  {
    type:
      | "channel.wecom.apply_bot.request"
      | "channel.wecom.get_bot_application.request"
      | "channel.wecom.cancel_bot_application.request"
      | "channel.wecom.retry_bot_application.request";
  }
>;
interface Host {
  service: Pick<
    WecomChannelService,
    "apply" | "getApplication" | "cancelApplication" | "retryApplication" | "getStatus"
  >;
  emit: (message: SessionOutboundMessage) => void;
  actor: string;
  canManage: (type?: Request["type"]) => boolean;
}

export function wecomManagementAuthority(
  authorization: Pick<SessionAuthorization, "allowsPermission" | "allowsInbound">,
  isActive: () => boolean,
): Host["canManage"] {
  return (type = "channel.wecom.apply_bot.request") =>
    isActive() &&
    authorization.allowsPermission("daemon.manage") &&
    authorization.allowsInbound({ type });
}

/** 申请快照包含一次性身份挑战，仅主机管理员可访问。 */
export class WecomOnboardingSession {
  constructor(private readonly host: Host) {}

  async handle(message: Request): Promise<boolean> {
    if (message.type === "channel.wecom.get_status.request") {
      this.host.emit({
        type: "channel.wecom.get_status.response",
        payload: {
          requestId: message.requestId,
          status: this.host.service.getStatus(),
          error: null,
        },
      });
      return true;
    }
    if (
      message.type !== "channel.wecom.apply_bot.request" &&
      message.type !== "channel.wecom.get_bot_application.request" &&
      message.type !== "channel.wecom.cancel_bot_application.request" &&
      message.type !== "channel.wecom.retry_bot_application.request"
    )
      return false;
    const responseType = {
      "channel.wecom.apply_bot.request": "channel.wecom.apply_bot.response",
      "channel.wecom.get_bot_application.request": "channel.wecom.get_bot_application.response",
      "channel.wecom.cancel_bot_application.request":
        "channel.wecom.cancel_bot_application.response",
      "channel.wecom.retry_bot_application.request": "channel.wecom.retry_bot_application.response",
    } as const;
    try {
      if (!this.host.canManage(message.type)) throw new Error("需要主机管理权限");
      const application = await this.apply(message);
      if (!this.host.canManage(message.type)) throw new Error("需要主机管理权限");
      this.host.emit({
        type: responseType[message.type],
        payload: { requestId: message.requestId, application, error: null },
      });
    } catch (error) {
      // Never expose upstream responses or credentials through the management RPC.
      const reason =
        error instanceof Error && error.message === "需要主机管理权限"
          ? error.message
          : "企业微信申请操作失败，请检查当前步骤并重试";
      this.host.emit({
        type: responseType[message.type],
        payload: { requestId: message.requestId, application: null, error: reason },
      });
    }
    return true;
  }

  private apply(message: ApplicationRequest) {
    const { service, actor } = this.host;
    const canManage = () => this.host.canManage(message.type);
    switch (message.type) {
      case "channel.wecom.apply_bot.request": {
        const { type: _type, requestId: _requestId, ...options } = message;
        return service.apply(options, actor, canManage);
      }
      case "channel.wecom.get_bot_application.request":
        return service.getApplication(message.applicationId, actor);
      case "channel.wecom.cancel_bot_application.request":
        return service.cancelApplication(message.applicationId, actor);
      case "channel.wecom.retry_bot_application.request":
        return service.retryApplication(message.applicationId, actor, canManage);
    }
  }
}
