import type { SessionInboundMessage } from "../../messages.js";
import { evaluateScheduleNotification } from "../../schedule/result-notification-rules.js";
import { ScheduleSession, type ScheduleSessionOptions } from "./schedule-session.js";

export class ScheduleResultNotificationSession extends ScheduleSession {
  private readonly options: ScheduleSessionOptions;
  constructor(options: ScheduleSessionOptions) {
    super(options);
    this.options = options;
  }

  async handleNotificationPreview(
    request: Extract<SessionInboundMessage, { type: "schedule.notification.preview.request" }>,
  ): Promise<void> {
    try {
      const evaluation = await evaluateScheduleNotification(request.config, request.context);
      this.options.host.emit({
        type: "schedule.notification.preview.response",
        payload: { requestId: request.requestId, evaluation, error: null },
      });
    } catch (error) {
      this.options.host.emit({
        type: "schedule.notification.preview.response",
        payload: {
          requestId: request.requestId,
          evaluation: null,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  override async handleScheduleCreateRequest(
    request: Extract<SessionInboundMessage, { type: "schedule/create" }>,
  ): Promise<void> {
    try {
      const target =
        request.target.type === "self"
          ? { type: "agent" as const, agentId: request.target.agentId }
          : request.target;
      const schedule = await this.options.scheduleService.create({
        prompt: request.prompt,
        name: request.name,
        cadence: request.cadence,
        target,
        maxRuns: request.maxRuns,
        expiresAt: request.expiresAt,
        runOnCreate: request.runOnCreate,
        resultNotification: request.resultNotification,
        ...(request.taskLock !== undefined ? { taskLock: request.taskLock } : {}),
      });
      const { runs: _runs, ...summary } = schedule;
      this.options.host.emit({
        type: "schedule/create/response",
        payload: { requestId: request.requestId, schedule: summary, error: null },
      });
    } catch (error) {
      this.options.logger.error(
        { err: error, requestType: request.type },
        "Schedule request failed",
      );
      this.options.host.emit({
        type: "rpc_error",
        payload: {
          requestId: request.requestId,
          requestType: request.type,
          error: error instanceof Error ? error.message : String(error),
          code: "schedule_request_failed",
        },
      });
    }
  }
}
