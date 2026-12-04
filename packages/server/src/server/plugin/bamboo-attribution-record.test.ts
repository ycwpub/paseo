import { describe, expect, it } from "vitest";
import type { BambooAlertRecordData } from "./bamboo-alert-record-contract.js";
import { bambooMessageFields, bambooTaskTimeMs } from "./bamboo-attribution-record.js";

describe("Bamboo attribution time authority", () => {
  it("interprets timezone-free Bamboo task time as China local time", () => {
    expect(
      bambooTaskTimeMs({
        resultId: "123",
        uniqueId: "123",
        taskId: "888",
        taskName: "Bill mismatch",
        taskTime: "2026-12-03T23:58:00",
        bambooUrl: "",
        taskResultNum: "0",
        extra: "{}",
      }),
    ).toBe(Date.parse("2026-12-03T23:58:00+08:00"));
  });

  it("does not substitute message timestamps for missing task_time", () => {
    const record: BambooAlertRecordData = {
      resultId: "123",
      uniqueId: "123",
      taskId: "888",
      taskName: "Bill mismatch",
      taskTime: "",
      bambooUrl: "https://bamboo.bytedance.net/result-manage/888?id=123",
      taskResultNum: "19",
      extra: JSON.stringify({
        message_sent_at: "2026-12-04T12:00:00Z",
        message_sent_at_ms: Date.parse("2026-12-04T12:00:00Z"),
      }),
    };
    expect(bambooTaskTimeMs(record)).toBeNull();
    expect(
      bambooMessageFields(record, {
        projectId: "project",
        pluginId: "bamboo",
        trigger: "schedule",
        chatName: "Alerts",
      }),
    ).not.toHaveProperty("task_time");
  });
});
