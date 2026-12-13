import { describe, expect, it } from "vitest";
import {
  LarkSubstituteTaskDeleteRequestSchema,
  LarkSubstituteTaskListRequestSchema,
  LarkSubstituteTaskListResponseSchema,
  LarkSubstituteTaskPauseRequestSchema,
  LarkSubstituteTaskRetryRequestSchema,
  LarkSubstituteTaskScanRequestSchema,
  LarkSubstituteTaskScanResponseSchema,
} from "./substitute-task-rpc-schemas.js";

const task = {
  id: "task_1",
  modeId: "mode_1",
  modeName: "测试替身",
  botId: "bot_1",
  source: "group_listener",
  chatId: "oc_chat",
  chatName: "研发群",
  messageId: "om_message",
  senderOpenId: "ou_user",
  senderName: "张三",
  content: "帮我看一下",
  status: "pending",
  scheduledAt: "2026-09-07T06:00:00.000Z",
  startedAt: null,
  completedAt: null,
  agentId: null,
  error: null,
  createdAt: "2026-09-07T05:50:00.000Z",
  updatedAt: "2026-09-07T05:50:00.000Z",
};

describe("Lark substitute task RPC schemas", () => {
  it("retains original JSON in task responses and accepts missing or null JSON", () => {
    const rawMessage = {
      message_id: "om_message",
      content: '{"text":"  original  "}',
      mentions: [],
    };
    const response = LarkSubstituteTaskListResponseSchema.parse({
      type: "channel.lark.substitute_task.list.response",
      payload: {
        requestId: "req_raw",
        tasks: [{ ...task, rawMessage }, task, { ...task, rawMessage: null }],
        error: null,
      },
    });
    expect(response.payload.tasks[0]?.rawMessage).toEqual(rawMessage);
    expect(response.payload.tasks[1]?.rawMessage).toBeUndefined();
    expect(response.payload.tasks[2]?.rawMessage).toBeNull();
  });
  it("parses task lists with source and lifecycle state", () => {
    const response = LarkSubstituteTaskListResponseSchema.parse({
      type: "channel.lark.substitute_task.list.response",
      payload: { requestId: "req_1", tasks: [task], error: null },
    });

    expect(response.payload.tasks[0]).toMatchObject({
      source: "group_listener",
      status: "pending",
      failureStage: null,
    });
  });

  it("accepts bounded batch pause, retry and delete requests", () => {
    expect(
      LarkSubstituteTaskPauseRequestSchema.parse({
        type: "channel.lark.substitute_task.pause.request",
        requestId: "req_pause",
        modeId: "mode_1",
        taskIds: ["task_1", "task_2"],
      }),
    ).toMatchObject({ modeId: "mode_1", taskIds: ["task_1", "task_2"] });
    expect(
      LarkSubstituteTaskRetryRequestSchema.parse({
        type: "channel.lark.substitute_task.retry.request",
        requestId: "req_retry",
        modeId: "mode_1",
        taskIds: ["task_1"],
      }),
    ).toMatchObject({ modeId: "mode_1", taskIds: ["task_1"] });
    expect(
      LarkSubstituteTaskDeleteRequestSchema.parse({
        type: "channel.lark.substitute_task.delete.request",
        requestId: "req_delete",
        modeId: "mode_1",
        taskIds: ["task_1"],
      }),
    ).toMatchObject({ modeId: "mode_1", taskIds: ["task_1"] });
  });

  it("accepts per-substitute list and scan requests", () => {
    expect(
      LarkSubstituteTaskListRequestSchema.parse({
        type: "channel.lark.substitute_task.list.request",
        requestId: "req_list",
        modeId: "mode_1",
      }).modeId,
    ).toBe("mode_1");
    expect(
      LarkSubstituteTaskScanRequestSchema.parse({
        type: "channel.lark.substitute_task.scan.request",
        requestId: "req_scan",
        modeId: "mode_1",
        scanRange: {
          lookbackMinutes: 120,
          excludeRecentMinutes: 1,
        },
      }),
    ).toMatchObject({
      modeId: "mode_1",
      scanRange: {
        lookbackMinutes: 120,
        excludeRecentMinutes: 1,
      },
    });
  });

  it("rejects an immediate scan range whose exclusion consumes the whole window", () => {
    expect(() =>
      LarkSubstituteTaskScanRequestSchema.parse({
        type: "channel.lark.substitute_task.scan.request",
        requestId: "req_scan",
        modeId: "mode_1",
        scanRange: {
          lookbackMinutes: 120,
          excludeRecentMinutes: 120,
        },
      }),
    ).toThrow("excludeRecentMinutes must be less than lookbackMinutes");
  });

  it("parses immediate scan summaries with the refreshed task list", () => {
    const response = LarkSubstituteTaskScanResponseSchema.parse({
      type: "channel.lark.substitute_task.scan.response",
      payload: {
        requestId: "req_scan",
        enabledModeCount: 2,
        groupScanCount: 1,
        privateScanCount: 2,
        tasks: [task],
        error: null,
      },
    });

    expect(response.payload).toMatchObject({
      enabledModeCount: 2,
      groupScanCount: 1,
      privateScanCount: 2,
    });
  });
});

it("keeps legacy scan messages valid and preserves optional background job fields", () => {
  const request = { type: "channel.lark.substitute_task.scan.request", requestId: "scan" };
  expect(LarkSubstituteTaskScanRequestSchema.parse(request)).toEqual(request);
  const poll = { ...request, modeId: "mode", jobId: "job", cancel: true };
  expect(LarkSubstituteTaskScanRequestSchema.parse(poll)).toEqual(poll);
  const payload = {
    requestId: "scan",
    tasks: [],
    enabledModeCount: 1,
    privateScanCount: 1,
    groupScanCount: 0,
    error: null,
  };
  expect(
    LarkSubstituteTaskScanResponseSchema.parse({
      type: "channel.lark.substitute_task.scan.response",
      payload,
    }).payload,
  ).toEqual(payload);
  const job = {
    id: "job",
    status: "running",
    stage: "messages",
    processed: 1,
    total: 2,
    elapsedMs: 61000,
    startedAt: "2026-12-13T00:00:00Z",
  };
  expect(
    LarkSubstituteTaskScanResponseSchema.parse({
      type: "channel.lark.substitute_task.scan.response",
      payload: { ...payload, job },
    }).payload.job,
  ).toEqual(job);
  expect(
    LarkSubstituteTaskScanRequestSchema.safeParse({
      ...request,
      scanRange: { lookbackMinutes: 10, excludeRecentMinutes: 10 },
    }).success,
  ).toBe(false);
});
