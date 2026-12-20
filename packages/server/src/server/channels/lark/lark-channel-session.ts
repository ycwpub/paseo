import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type pino from "pino";
import { LarkChannelService } from "./lark-channel-service.js";
import { LarkBotApplicationService } from "./lark-bot-application-service.js";
import {
  dispatchLarkSubstituteSessionRequest,
  emitLarkSubstituteSessionRequestError,
} from "./lark-substitute-session-router.js";
import {
  emitLarkGroupMessageProcessorSessionError,
  handleLarkGroupMessageProcessorSessionRequest,
  isLarkGroupMessageProcessorSessionRequest,
} from "./lark-group-message-processor-session-handler.js";

export type LarkChannelSessionRequest = Extract<
  SessionInboundMessage,
  { type: `channel.lark.${string}.request` }
>;

type LarkVoiceSummarySessionRequest = Extract<
  LarkChannelSessionRequest,
  { type: `channel.lark.voice_summary.${string}.request` }
>;

function isLarkVoiceSummaryRequest(
  message: LarkChannelSessionRequest,
): message is LarkVoiceSummarySessionRequest {
  return (
    message.type === "channel.lark.voice_summary.list.request" ||
    message.type === "channel.lark.voice_summary.get.request" ||
    message.type === "channel.lark.voice_summary.cancel.request"
  );
}

export function isLarkChannelSessionRequest(
  message: SessionInboundMessage,
): message is LarkChannelSessionRequest {
  return message.type.startsWith("channel.lark.") && message.type.endsWith(".request");
}

type LarkChannelResponse = Extract<
  SessionOutboundMessage,
  {
    type:
      | "channel.lark.get_status.response"
      | "channel.lark.queue.mutate.response"
      | "channel.lark.apply_bot.response"
      | "channel.lark.get_bot_application.response"
      | "channel.lark.configure.response"
      | "channel.lark.delete_bot.response"
      | "channel.lark.test_connection.response"
      | "channel.lark.set_enabled.response"
      | "channel.lark.approve_pairing.response"
      | "channel.lark.reject_pairing.response"
      | "channel.lark.revoke_user.response"
      | "channel.lark.directory.resolve_user.response"
      | "channel.lark.directory.resolve_users.response"
      | "channel.lark.directory.resolve_chats.response"
      | "channel.lark.directory.create_user.response"
      | "channel.lark.directory.delete_users.response"
      | "channel.lark.directory.update_user.response"
      | "channel.lark.directory.clear_first_messages.response"
      | "channel.lark.directory.scan_private_users.response"
      | "channel.lark.directory.add_private_user.response"
      | "channel.lark.directory.scan_group_users.response"
      | "channel.lark.user_oauth.get_status.response"
      | "channel.lark.user_oauth.verify.response"
      | "channel.lark.user_oauth.start.response"
      | "channel.lark.user_oauth.complete.response"
      | "channel.lark.user_oauth.disconnect.response"
      | "channel.lark.reminder.list.response"
      | "channel.lark.reminder.create.response"
      | "channel.lark.reminder.update.response"
      | "channel.lark.reminder.set_enabled.response"
      | "channel.lark.reminder.delete.response"
      | "channel.lark.evaluation.list.response"
      | "channel.lark.evaluation.get.response"
      | `channel.lark.voice_summary.${string}.response`
      | "channel.lark.handoff.list.response"
      | "channel.lark.handoff.get.response"
      | "channel.lark.lane.get_policy.response"
      | "channel.lark.lane.set_policy.response"
      | "channel.lark.lane.list_bindings.response"
      | "channel.lark.substitute.list.response"
      | "channel.lark.substitute.refresh.response"
      | "channel.lark.substitute.create.response"
      | "channel.lark.substitute.update.response"
      | "channel.lark.substitute.set_enabled.response"
      | "channel.lark.substitute.delete.response"
      | "channel.lark.substitute.reply.response"
      | "channel.lark.substitute_task.list.response"
      | "channel.lark.substitute_task.review.response"
      | "channel.lark.substitute_task.scan.response"
      | "channel.lark.substitute_task.pause.response"
      | "channel.lark.substitute_task.retry.response"
      | "channel.lark.substitute_task.delete.response"
      | `channel.lark.group_processor${string}.response`;
  }
>;

type LarkDirectoryOrOAuthRequest = Extract<
  LarkChannelSessionRequest,
  {
    type:
      | "channel.lark.directory.resolve_user.request"
      | "channel.lark.directory.resolve_users.request"
      | "channel.lark.directory.resolve_chats.request"
      | "channel.lark.directory.create_user.request"
      | "channel.lark.directory.delete_users.request"
      | "channel.lark.directory.update_user.request"
      | "channel.lark.directory.clear_first_messages.request"
      | "channel.lark.directory.scan_private_users.request"
      | "channel.lark.directory.add_private_user.request"
      | "channel.lark.directory.scan_group_users.request"
      | "channel.lark.user_oauth.get_status.request"
      | "channel.lark.user_oauth.verify.request"
      | "channel.lark.user_oauth.start.request"
      | "channel.lark.user_oauth.complete.request"
      | "channel.lark.user_oauth.disconnect.request";
  }
>;

type LarkUserOAuthRequest = Extract<
  LarkDirectoryOrOAuthRequest,
  { type: `channel.lark.user_oauth.${string}` }
>;

type LarkDirectoryRequest = Extract<
  LarkDirectoryOrOAuthRequest,
  { type: `channel.lark.directory.${string}` }
>;

function isDirectoryOrOAuthRequest(
  message: LarkChannelSessionRequest,
): message is LarkDirectoryOrOAuthRequest {
  return (
    message.type === "channel.lark.directory.resolve_user.request" ||
    message.type === "channel.lark.directory.resolve_users.request" ||
    message.type === "channel.lark.directory.resolve_chats.request" ||
    message.type === "channel.lark.directory.create_user.request" ||
    message.type === "channel.lark.directory.delete_users.request" ||
    message.type === "channel.lark.directory.update_user.request" ||
    message.type === "channel.lark.directory.clear_first_messages.request" ||
    message.type === "channel.lark.directory.scan_private_users.request" ||
    message.type === "channel.lark.directory.add_private_user.request" ||
    message.type === "channel.lark.directory.scan_group_users.request" ||
    message.type.startsWith("channel.lark.user_oauth.")
  );
}

function isUserOAuthRequest(message: LarkChannelSessionRequest): message is LarkUserOAuthRequest {
  return message.type.startsWith("channel.lark.user_oauth.");
}

function isDirectoryRequest(message: LarkChannelSessionRequest): message is LarkDirectoryRequest {
  return message.type.startsWith("channel.lark.directory.");
}

type LarkEvaluationOrLaneRequest = Extract<
  LarkChannelSessionRequest,
  {
    type:
      | "channel.lark.evaluation.list.request"
      | "channel.lark.evaluation.get.request"
      | "channel.lark.lane.get_policy.request"
      | "channel.lark.lane.set_policy.request"
      | "channel.lark.lane.list_bindings.request";
  }
>;

function isLarkEvaluationOrLaneRequest(
  message: LarkChannelSessionRequest,
): message is LarkEvaluationOrLaneRequest {
  return (
    message.type === "channel.lark.evaluation.list.request" ||
    message.type === "channel.lark.evaluation.get.request" ||
    message.type === "channel.lark.lane.get_policy.request" ||
    message.type === "channel.lark.lane.set_policy.request" ||
    message.type === "channel.lark.lane.list_bindings.request"
  );
}

type LarkHandoffRequest = Extract<
  LarkChannelSessionRequest,
  {
    type: "channel.lark.handoff.list.request" | "channel.lark.handoff.get.request";
  }
>;

function isLarkHandoffRequest(message: LarkChannelSessionRequest): message is LarkHandoffRequest {
  return (
    message.type === "channel.lark.handoff.list.request" ||
    message.type === "channel.lark.handoff.get.request"
  );
}

type LarkReminderRequest = Extract<
  LarkChannelSessionRequest,
  { type: `channel.lark.reminder.${string}.request` }
>;

function isLarkReminderRequest(message: LarkChannelSessionRequest): message is LarkReminderRequest {
  return message.type.startsWith("channel.lark.reminder.");
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getReminderDeleteError(ok: boolean): string | null {
  return ok ? null : "Lark reminder not found";
}

export interface LarkChannelSessionHost {
  emit(message: SessionOutboundMessage): void;
}

export class LarkChannelSession {
  private readonly host: LarkChannelSessionHost;
  private readonly service: LarkChannelService;
  private readonly logger: pino.Logger;
  private readonly applicationService: LarkBotApplicationService;

  constructor(options: {
    host: LarkChannelSessionHost;
    service: LarkChannelService;
    logger: pino.Logger;
  }) {
    this.host = options.host;
    this.service = options.service;
    this.applicationService = new LarkBotApplicationService({
      channelService: options.service,
      logger: options.logger,
    });
    this.logger = options.logger.child({ module: "lark-channel-session" });
  }

  async handleRequest(message: LarkChannelSessionRequest): Promise<void> {
    if (message.type === "channel.lark.workbench.manage.request") {
      this.host.emit({
        type: "channel.lark.workbench.manage.response",
        payload: await this.service.workbench.manage(message.requestId, message.action),
      });
      return;
    }
    if (message.type === "channel.lark.user_identity.manage.request") {
      this.host.emit({
        type: "channel.lark.user_identity.manage.response",
        payload: await this.service.manageTaskIdentity(message.requestId, message.action),
      });
      return;
    }
    if (isLarkVoiceSummaryRequest(message)) {
      this.handleVoiceSummaryRequest(message);
      return;
    }
    if (message.type === "channel.lark.queue.mutate.request") {
      this.emitResponse({
        type: "channel.lark.queue.mutate.response",
        payload: await this.service.mutateRelayQueue(message),
      });
      return;
    }
    await this.handleStandardRequest(message);
  }

  private async handleStandardRequest(message: LarkChannelSessionRequest): Promise<void> {
    try {
      if (isDirectoryOrOAuthRequest(message)) {
        await this.handleDirectoryOrOAuthRequest(message);
        return;
      }
      if (
        await dispatchLarkSubstituteSessionRequest(message, this.service, (response) =>
          this.emitResponse(response),
        )
      ) {
        return;
      }
      if (isLarkGroupMessageProcessorSessionRequest(message)) {
        await handleLarkGroupMessageProcessorSessionRequest(message, this.service, (response) =>
          this.emitResponse(response),
        );
        return;
      }
      if (isLarkEvaluationOrLaneRequest(message)) {
        this.handleLarkEvaluationOrLaneRequest(message);
        return;
      }
      if (isLarkHandoffRequest(message)) {
        this.handleLarkHandoffRequest(message);
        return;
      }
      if (isLarkReminderRequest(message)) {
        await this.handleReminderRequest(message);
        return;
      }
      switch (message.type) {
        case "channel.lark.get_status.request":
          this.emitResponse({
            type: "channel.lark.get_status.response",
            payload: {
              requestId: message.requestId,
              status: await this.service.getStatus(),
              error: null,
            },
          });
          return;
        case "channel.lark.apply_bot.request":
          this.emitResponse({
            type: "channel.lark.apply_bot.response",
            payload: {
              requestId: message.requestId,
              application: this.applicationService.start({
                name: message.name,
                appId: message.appId,
                botId: message.botId,
              }),
              error: null,
            },
          });
          return;
        case "channel.lark.get_bot_application.request":
          this.emitResponse({
            type: "channel.lark.get_bot_application.response",
            payload: {
              requestId: message.requestId,
              application: this.applicationService.get(message.applicationId),
              error: null,
            },
          });
          return;
        case "channel.lark.configure.request":
          this.emitResponse({
            type: "channel.lark.configure.response",
            payload: {
              requestId: message.requestId,
              status: await this.service.configure({
                appId: message.appId,
                botId: message.botId,
                name: message.name,
                createNew: message.createNew,
                appSecret: message.appSecret,
                encryptKey: message.encryptKey,
                verificationToken: message.verificationToken,
                clearEncryptKey: message.clearEncryptKey,
                clearVerificationToken: message.clearVerificationToken,
                replyMode: message.replyMode,
                answerEvaluationEnabled: message.answerEvaluationEnabled,
                answerCardActions: message.answerCardActions,
                voiceMessageEnabled: message.voiceMessageEnabled,
                replyMentionSender: message.replyMentionSender,
                autoArchiveAgent: message.autoArchiveAgent,
                autoDeleteAgent: message.autoDeleteAgent,
                autoArchiveDays: message.autoArchiveDays,
                agentDock: message.agentDock,
                domain: message.domain,
                target: message.target,
                substitute: message.substitute,
              }),
              error: null,
            },
          });
          return;
        case "channel.lark.delete_bot.request":
          this.emitResponse({
            type: "channel.lark.delete_bot.response",
            payload: {
              requestId: message.requestId,
              status: await this.service.deleteBot(message.botId),
              error: null,
            },
          });
          return;
        case "channel.lark.test_connection.request":
          this.emitResponse({
            type: "channel.lark.test_connection.response",
            payload: {
              requestId: message.requestId,
              status: await this.service.testConnection(message.botId),
              error: null,
            },
          });
          return;
        case "channel.lark.set_enabled.request":
          this.emitResponse({
            type: "channel.lark.set_enabled.response",
            payload: {
              requestId: message.requestId,
              status: await this.service.setEnabled(message.enabled, message.botId),
              error: null,
            },
          });
          return;
        case "channel.lark.approve_pairing.request":
          this.emitResponse({
            type: "channel.lark.approve_pairing.response",
            payload: {
              requestId: message.requestId,
              status: await this.service.approvePairing(message.code, message.botId),
              error: null,
            },
          });
          return;
        case "channel.lark.reject_pairing.request":
          this.emitResponse({
            type: "channel.lark.reject_pairing.response",
            payload: {
              requestId: message.requestId,
              status: await this.service.rejectPairing(message.code, message.botId),
              error: null,
            },
          });
          return;
        case "channel.lark.revoke_user.request":
          this.emitResponse({
            type: "channel.lark.revoke_user.response",
            payload: {
              requestId: message.requestId,
              status: await this.service.revokeUser(message.userId, message.botId),
              error: null,
            },
          });
          return;
      }
    } catch (error) {
      this.logger.warn({ err: error, requestType: message.type }, "Lark channel RPC failed");
      await this.emitErrorResponse(message, getErrorMessage(error));
    }
  }

  private async handleDirectoryOrOAuthRequest(message: LarkDirectoryOrOAuthRequest): Promise<void> {
    switch (message.type) {
      case "channel.lark.directory.resolve_user.request": {
        const user = await this.service.resolveDirectoryUser(message.appId, message.openId);
        this.emitResponse({
          type: "channel.lark.directory.resolve_user.response",
          payload: {
            requestId: message.requestId,
            user,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.resolve_users.request": {
        const users = await this.service.resolveDirectoryUsers(message.appId, message.emails);
        this.emitResponse({
          type: "channel.lark.directory.resolve_users.response",
          payload: {
            requestId: message.requestId,
            users,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.resolve_chats.request": {
        const chats = await this.service.resolveDirectoryChats(message.appId, message.query);
        this.emitResponse({
          type: "channel.lark.directory.resolve_chats.response",
          payload: {
            requestId: message.requestId,
            chats,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.update_user.request": {
        const user = await this.service.updateDirectoryUser(message.appId, message.openId, {
          displayName: message.displayName,
          email: message.email,
        });
        this.emitResponse({
          type: "channel.lark.directory.update_user.response",
          payload: {
            requestId: message.requestId,
            user,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.create_user.request": {
        const user = await this.service.createDirectoryUser(message.appId, message.openId, {
          displayName: message.displayName,
          email: message.email,
        });
        this.emitResponse({
          type: "channel.lark.directory.create_user.response",
          payload: {
            requestId: message.requestId,
            user,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.delete_users.request": {
        const deletedOpenIds = await this.service.deleteDirectoryUsers(
          message.appId,
          message.openIds,
        );
        this.emitResponse({
          type: "channel.lark.directory.delete_users.response",
          payload: {
            requestId: message.requestId,
            deletedOpenIds,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.clear_first_messages.request": {
        const clearedCount = await this.service.clearDirectoryFirstMessageContents(message.appId);
        this.emitResponse({
          type: "channel.lark.directory.clear_first_messages.response",
          payload: {
            requestId: message.requestId,
            clearedCount,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.scan_private_users.request": {
        const users = await this.service.scanRecentDirectoryPrivateUsers(message.appId, {
          lookbackMinutes: message.lookbackMinutes,
          ...(message.startTime == null ? {} : { startTime: message.startTime }),
          ...(message.endTime == null ? {} : { endTime: message.endTime }),
        });
        this.emitResponse({
          type: "channel.lark.directory.scan_private_users.response",
          payload: {
            requestId: message.requestId,
            users,
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.add_private_user.request": {
        const user = await this.service.addRecentDirectoryPrivateUser(message.appId, {
          openId: message.openId,
          displayName: message.displayName,
          firstMessageContent: message.firstMessageContent,
          firstMessageAt: message.firstMessageAt,
        });
        this.emitResponse({
          type: "channel.lark.directory.add_private_user.response",
          payload: {
            requestId: message.requestId,
            user,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.directory.scan_group_users.request": {
        const result = await this.service.scanDirectoryGroupUsers(message.appId, message.chatId, {
          lookbackMinutes: message.lookbackMinutes,
          ...(message.startTime == null ? {} : { startTime: message.startTime }),
          ...(message.endTime == null ? {} : { endTime: message.endTime }),
        });
        this.emitResponse({
          type: "channel.lark.directory.scan_group_users.response",
          payload: {
            requestId: message.requestId,
            users: result.users,
            candidates: result.candidates,
            scannedMessageCount: result.scannedMessageCount,
            status: await this.service.getStatus(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.user_oauth.get_status.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.get_status.response",
          payload: {
            requestId: message.requestId,
            status: await this.service.getUserOAuthStatus(message.appId),
            error: null,
          },
        });
        return;
      case "channel.lark.user_oauth.verify.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.verify.response",
          payload: {
            requestId: message.requestId,
            status: await this.service.verifyUserOAuth(message.appId),
            error: null,
          },
        });
        return;
      case "channel.lark.user_oauth.start.request": {
        const authorization = await this.service.startUserOAuth(message.appId, message.redirectUri);
        this.emitResponse({
          type: "channel.lark.user_oauth.start.response",
          payload: {
            requestId: message.requestId,
            authorizationUrl: authorization.authorizationUrl,
            state: authorization.state,
            error: null,
          },
        });
        return;
      }
      case "channel.lark.user_oauth.complete.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.complete.response",
          payload: {
            requestId: message.requestId,
            status: await this.service.completeUserOAuth(
              message.appId,
              message.codeOrCallbackUrl,
              message.state,
            ),
            error: null,
          },
        });
        return;
      case "channel.lark.user_oauth.disconnect.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.disconnect.response",
          payload: {
            requestId: message.requestId,
            status: await this.service.disconnectUserOAuth(message.appId),
            error: null,
          },
        });
        return;
    }
  }

  private handleLarkEvaluationOrLaneRequest(message: LarkEvaluationOrLaneRequest): void {
    switch (message.type) {
      case "channel.lark.evaluation.list.request":
        this.emitResponse({
          type: "channel.lark.evaluation.list.response",
          payload: {
            requestId: message.requestId,
            evaluations: this.service.listAnswerEvaluations(),
            error: null,
          },
        });
        return;
      case "channel.lark.evaluation.get.request":
        this.emitResponse({
          type: "channel.lark.evaluation.get.response",
          payload: {
            requestId: message.requestId,
            evaluation: this.service.getAnswerEvaluation(message.carrierId),
            error: null,
          },
        });
        return;
      case "channel.lark.lane.get_policy.request":
        this.emitResponse({
          type: "channel.lark.lane.get_policy.response",
          payload: {
            requestId: message.requestId,
            policy: this.service.getLanePolicy(message.botId, message.chatId),
            error: null,
          },
        });
        return;
      case "channel.lark.lane.set_policy.request":
        this.emitResponse({
          type: "channel.lark.lane.set_policy.response",
          payload: {
            requestId: message.requestId,
            policy: this.service.setLanePolicy(
              message.botId,
              message.chatId,
              message.policy,
              message.directoryPolicy,
            ),
            error: null,
          },
        });
        return;
      case "channel.lark.lane.list_bindings.request":
        this.emitResponse({
          type: "channel.lark.lane.list_bindings.response",
          payload: {
            requestId: message.requestId,
            bindings: this.service.listLaneBindings(message.botId, message.chatId),
            error: null,
          },
        });
        return;
    }
  }

  private handleLarkHandoffRequest(message: LarkHandoffRequest): void {
    switch (message.type) {
      case "channel.lark.handoff.list.request":
        this.emitResponse({
          type: "channel.lark.handoff.list.response",
          payload: {
            requestId: message.requestId,
            handoffs: this.service.listHandoffs(),
            error: null,
          },
        });
        return;
      case "channel.lark.handoff.get.request":
        this.emitResponse({
          type: "channel.lark.handoff.get.response",
          payload: {
            requestId: message.requestId,
            handoff: this.service.getHandoff(message.handoffId),
            error: null,
          },
        });
        return;
    }
  }

  private async handleReminderRequest(message: LarkReminderRequest): Promise<void> {
    switch (message.type) {
      case "channel.lark.reminder.list.request":
        this.emitResponse({
          type: "channel.lark.reminder.list.response",
          payload: {
            requestId: message.requestId,
            reminders: this.service.listReminders(),
            error: null,
          },
        });
        return;
      case "channel.lark.reminder.create.request": {
        const reminder = await this.service.createReminder({
          name: message.name,
          botId: message.botId,
          chatId: message.chatId,
          targetOpenIds: message.targetOpenIds,
          message: message.message,
          frequencySeconds: message.frequencySeconds,
          sender: message.sender,
          enabled: message.enabled,
        });
        this.emitResponse({
          type: "channel.lark.reminder.create.response",
          payload: {
            requestId: message.requestId,
            reminder,
            reminders: this.service.listReminders(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.reminder.update.request": {
        const reminder = await this.service.updateReminder(message.reminderId, {
          name: message.name,
          botId: message.botId,
          chatId: message.chatId,
          targetOpenIds: message.targetOpenIds,
          message: message.message,
          frequencySeconds: message.frequencySeconds,
          sender: message.sender,
        });
        this.emitResponse({
          type: "channel.lark.reminder.update.response",
          payload: {
            requestId: message.requestId,
            reminder,
            reminders: this.service.listReminders(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.reminder.set_enabled.request": {
        const reminder = await this.service.setReminderEnabled(message.reminderId, message.enabled);
        this.emitResponse({
          type: "channel.lark.reminder.set_enabled.response",
          payload: {
            requestId: message.requestId,
            reminder,
            reminders: this.service.listReminders(),
            error: null,
          },
        });
        return;
      }
      case "channel.lark.reminder.delete.request": {
        const ok = await this.service.deleteReminder(message.reminderId);
        this.emitResponse({
          type: "channel.lark.reminder.delete.response",
          payload: {
            requestId: message.requestId,
            reminderId: message.reminderId,
            ok,
            reminders: this.service.listReminders(),
            error: getReminderDeleteError(ok),
          },
        });
        return;
      }
    }
  }

  private emitLarkHandoffErrorResponse(message: LarkHandoffRequest, error: string): void {
    switch (message.type) {
      case "channel.lark.handoff.list.request":
        this.emitResponse({
          type: "channel.lark.handoff.list.response",
          payload: { requestId: message.requestId, handoffs: [], error },
        });
        return;
      case "channel.lark.handoff.get.request":
        this.emitResponse({
          type: "channel.lark.handoff.get.response",
          payload: { requestId: message.requestId, handoff: null, error },
        });
        return;
    }
  }

  private emitLarkEvaluationOrLaneErrorResponse(
    message: LarkEvaluationOrLaneRequest,
    error: string,
  ): void {
    switch (message.type) {
      case "channel.lark.evaluation.list.request":
        this.emitResponse({
          type: "channel.lark.evaluation.list.response",
          payload: { requestId: message.requestId, evaluations: [], error },
        });
        return;
      case "channel.lark.evaluation.get.request":
        this.emitResponse({
          type: "channel.lark.evaluation.get.response",
          payload: { requestId: message.requestId, evaluation: null, error },
        });
        return;
      case "channel.lark.lane.get_policy.request":
        this.emitResponse({
          type: "channel.lark.lane.get_policy.response",
          payload: { requestId: message.requestId, policy: null, error },
        });
        return;
      case "channel.lark.lane.set_policy.request":
        this.emitResponse({
          type: "channel.lark.lane.set_policy.response",
          payload: { requestId: message.requestId, policy: null, error },
        });
        return;
      case "channel.lark.lane.list_bindings.request":
        this.emitResponse({
          type: "channel.lark.lane.list_bindings.response",
          payload: { requestId: message.requestId, bindings: [], error },
        });
        return;
    }
  }

  private handleVoiceSummaryRequest(message: LarkVoiceSummarySessionRequest): void {
    const { requestId } = message;
    try {
      if (message.type === "channel.lark.voice_summary.list.request") {
        this.emitResponse({
          type: "channel.lark.voice_summary.list.response",
          payload: { requestId, jobs: this.service.listVoiceSummaries(message.limit), error: null },
        });
      } else {
        const job =
          message.type === "channel.lark.voice_summary.get.request"
            ? this.service.getVoiceSummary(message.actionId)
            : this.service.cancelVoiceSummary(message.actionId);
        this.emitResponse({
          type:
            message.type === "channel.lark.voice_summary.get.request"
              ? "channel.lark.voice_summary.get.response"
              : "channel.lark.voice_summary.cancel.response",
          payload: { requestId, job, error: null },
        });
      }
    } catch (cause) {
      const error =
        cause instanceof Error &&
        ["capability_unavailable", "not_found_or_forbidden"].includes(cause.message)
          ? cause.message
          : "processing_failed";
      if (message.type === "channel.lark.voice_summary.list.request") {
        this.emitResponse({
          type: "channel.lark.voice_summary.list.response",
          payload: { requestId, jobs: [], error },
        });
      } else {
        this.emitResponse({
          type:
            message.type === "channel.lark.voice_summary.get.request"
              ? "channel.lark.voice_summary.get.response"
              : "channel.lark.voice_summary.cancel.response",
          payload: { requestId, job: null, error },
        });
      }
    }
  }

  private emitResponse(message: LarkChannelResponse): void {
    this.host.emit(message);
  }

  private async emitErrorResponse(
    message: LarkChannelSessionRequest,
    error: string,
  ): Promise<void> {
    if (isLarkEvaluationOrLaneRequest(message)) {
      this.emitLarkEvaluationOrLaneErrorResponse(message, error);
      return;
    }
    if (isLarkHandoffRequest(message)) {
      this.emitLarkHandoffErrorResponse(message, error);
      return;
    }
    if (isUserOAuthRequest(message)) {
      this.emitUserOAuthErrorResponse(message, error);
      return;
    }
    if (isDirectoryRequest(message)) {
      await this.emitDirectoryErrorResponse(message, error);
      return;
    }
    if (
      await emitLarkSubstituteSessionRequestError(
        message,
        this.service,
        (response) => this.emitResponse(response),
        error,
      )
    ) {
      return;
    }
    if (isLarkGroupMessageProcessorSessionRequest(message)) {
      emitLarkGroupMessageProcessorSessionError(
        message,
        this.service,
        (response) => this.emitResponse(response),
        error,
      );
      return;
    }
    if (isLarkReminderRequest(message)) {
      this.emitReminderErrorResponse(message, error);
      return;
    }
    const payload = {
      requestId: message.requestId,
      status: await this.service.getStatus(),
      error,
    };
    switch (message.type) {
      case "channel.lark.get_status.request":
        this.emitResponse({ type: "channel.lark.get_status.response", payload });
        return;
      case "channel.lark.apply_bot.request":
        this.emitResponse({
          type: "channel.lark.apply_bot.response",
          payload: { requestId: message.requestId, application: null, error },
        });
        return;
      case "channel.lark.get_bot_application.request":
        this.emitResponse({
          type: "channel.lark.get_bot_application.response",
          payload: { requestId: message.requestId, application: null, error },
        });
        return;
      case "channel.lark.configure.request":
        this.emitResponse({ type: "channel.lark.configure.response", payload });
        return;
      case "channel.lark.delete_bot.request":
        this.emitResponse({ type: "channel.lark.delete_bot.response", payload });
        return;
      case "channel.lark.test_connection.request":
        this.emitResponse({ type: "channel.lark.test_connection.response", payload });
        return;
      case "channel.lark.set_enabled.request":
        this.emitResponse({ type: "channel.lark.set_enabled.response", payload });
        return;
      case "channel.lark.approve_pairing.request":
        this.emitResponse({ type: "channel.lark.approve_pairing.response", payload });
        return;
      case "channel.lark.reject_pairing.request":
        this.emitResponse({ type: "channel.lark.reject_pairing.response", payload });
        return;
      case "channel.lark.revoke_user.request":
        this.emitResponse({ type: "channel.lark.revoke_user.response", payload });
        return;
    }
  }

  private emitReminderErrorResponse(message: LarkReminderRequest, error: string): void {
    switch (message.type) {
      case "channel.lark.reminder.list.request":
        this.emitResponse({
          type: "channel.lark.reminder.list.response",
          payload: { requestId: message.requestId, reminders: this.service.listReminders(), error },
        });
        return;
      case "channel.lark.reminder.create.request":
        this.emitResponse({
          type: "channel.lark.reminder.create.response",
          payload: {
            requestId: message.requestId,
            reminder: null,
            reminders: this.service.listReminders(),
            error,
          },
        });
        return;
      case "channel.lark.reminder.update.request":
        this.emitResponse({
          type: "channel.lark.reminder.update.response",
          payload: {
            requestId: message.requestId,
            reminder: null,
            reminders: this.service.listReminders(),
            error,
          },
        });
        return;
      case "channel.lark.reminder.set_enabled.request":
        this.emitResponse({
          type: "channel.lark.reminder.set_enabled.response",
          payload: {
            requestId: message.requestId,
            reminder: null,
            reminders: this.service.listReminders(),
            error,
          },
        });
        return;
      case "channel.lark.reminder.delete.request":
        this.emitResponse({
          type: "channel.lark.reminder.delete.response",
          payload: {
            requestId: message.requestId,
            reminderId: message.reminderId,
            ok: false,
            reminders: this.service.listReminders(),
            error,
          },
        });
        return;
    }
  }

  private async emitDirectoryErrorResponse(
    message: LarkDirectoryRequest,
    error: string,
  ): Promise<void> {
    const status = await this.service.getStatus();
    switch (message.type) {
      case "channel.lark.directory.resolve_user.request":
        this.emitResponse({
          type: "channel.lark.directory.resolve_user.response",
          payload: { requestId: message.requestId, user: null, status, error },
        });
        return;
      case "channel.lark.directory.resolve_users.request":
        this.emitResponse({
          type: "channel.lark.directory.resolve_users.response",
          payload: { requestId: message.requestId, users: [], status, error },
        });
        return;
      case "channel.lark.directory.resolve_chats.request":
        this.emitResponse({
          type: "channel.lark.directory.resolve_chats.response",
          payload: { requestId: message.requestId, chats: [], status, error },
        });
        return;
      case "channel.lark.directory.update_user.request":
        this.emitResponse({
          type: "channel.lark.directory.update_user.response",
          payload: { requestId: message.requestId, user: null, status, error },
        });
        return;
      case "channel.lark.directory.create_user.request":
        this.emitResponse({
          type: "channel.lark.directory.create_user.response",
          payload: { requestId: message.requestId, user: null, status, error },
        });
        return;
      case "channel.lark.directory.delete_users.request":
        this.emitResponse({
          type: "channel.lark.directory.delete_users.response",
          payload: { requestId: message.requestId, deletedOpenIds: [], status, error },
        });
        return;
      case "channel.lark.directory.clear_first_messages.request":
        this.emitResponse({
          type: "channel.lark.directory.clear_first_messages.response",
          payload: { requestId: message.requestId, clearedCount: 0, status, error },
        });
        return;
      case "channel.lark.directory.scan_private_users.request":
        this.emitResponse({
          type: "channel.lark.directory.scan_private_users.response",
          payload: { requestId: message.requestId, users: [], error },
        });
        return;
      case "channel.lark.directory.add_private_user.request":
        this.emitResponse({
          type: "channel.lark.directory.add_private_user.response",
          payload: { requestId: message.requestId, user: null, status, error },
        });
        return;
      case "channel.lark.directory.scan_group_users.request":
        this.emitResponse({
          type: "channel.lark.directory.scan_group_users.response",
          payload: {
            requestId: message.requestId,
            users: [],
            scannedMessageCount: 0,
            status,
            error,
          },
        });
        return;
    }
  }

  private emitUserOAuthErrorResponse(message: LarkUserOAuthRequest, error: string): void {
    switch (message.type) {
      case "channel.lark.user_oauth.get_status.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.get_status.response",
          payload: { requestId: message.requestId, status: null, error },
        });
        return;
      case "channel.lark.user_oauth.verify.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.verify.response",
          payload: { requestId: message.requestId, status: null, error },
        });
        return;
      case "channel.lark.user_oauth.start.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.start.response",
          payload: {
            requestId: message.requestId,
            authorizationUrl: null,
            state: null,
            error,
          },
        });
        return;
      case "channel.lark.user_oauth.complete.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.complete.response",
          payload: { requestId: message.requestId, status: null, error },
        });
        return;
      case "channel.lark.user_oauth.disconnect.request":
        this.emitResponse({
          type: "channel.lark.user_oauth.disconnect.response",
          payload: { requestId: message.requestId, status: null, error },
        });
        return;
    }
  }
}
