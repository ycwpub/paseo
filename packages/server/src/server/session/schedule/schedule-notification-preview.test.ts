import pino from "pino";
import { expect, it, vi } from "vitest";
import { ScheduleResultNotificationSession as ScheduleSession } from "./schedule-result-notification-session.js";
import type { ScheduleService } from "../../schedule/service.js";

it("previews captures without invoking schedule execution or delivery", async () => {
  const emit = vi.fn();
  const scheduleService = { create: vi.fn() };
  const session = new ScheduleSession({
    host: { emit },
    scheduleService: scheduleService as unknown as ScheduleService,
    logger: pino({ level: "silent" }),
  });
  const request = {
    type: "schedule.notification.preview.request" as const,
    requestId: "preview",
    config: {
      destination: { channel: "wecom" as const, botId: "b", chatId: "c" },
      condition: "matches" as const,
      pattern: "error: (?<detail>.+)",
      content: "template" as const,
      template: "${taskName}: ${groups.detail}",
    },
    context: {
      taskName: "检查",
      result: "error: disk full",
      status: "succeeded" as const,
      error: "",
    },
  };
  await session.handleNotificationPreview(request);
  expect(emit).toHaveBeenCalledWith({
    type: "schedule.notification.preview.response",
    payload: {
      requestId: "preview",
      error: null,
      evaluation: expect.objectContaining({
        shouldNotify: true,
        text: "检查: disk full",
        groups: { detail: "disk full" },
      }),
    },
  });
  expect(scheduleService.create).not.toHaveBeenCalled();
  await session.handleNotificationPreview({
    ...request,
    config: { ...request.config, pattern: "(" },
  });
  expect(emit).toHaveBeenLastCalledWith({
    type: "schedule.notification.preview.response",
    payload: { requestId: "preview", evaluation: null, error: "正则表达式无效" },
  });
});
it("creates with notification configuration and preserves legacy self target mapping", async () => {
  const emit = vi.fn();
  const create = vi.fn(async () => ({ id: "s", runs: [] }));
  const session = new ScheduleSession({
    host: { emit },
    scheduleService: { create } as unknown as ScheduleService,
    logger: pino({ level: "silent" }),
  });
  const config = {
    destination: { channel: "wecom" as const, botId: "b", chatId: "c" },
    condition: "always" as const,
    content: "result" as const,
  };
  await session.handleScheduleCreateRequest({
    type: "schedule/create",
    requestId: "create",
    prompt: "task",
    cadence: { type: "every", everyMs: 60000 },
    target: { type: "self", agentId: "agent" },
    resultNotification: config,
  });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      target: { type: "agent", agentId: "agent" },
      resultNotification: config,
    }),
  );
  expect(emit).toHaveBeenCalledWith({
    type: "schedule/create/response",
    payload: { requestId: "create", schedule: { id: "s" }, error: null },
  });
});
