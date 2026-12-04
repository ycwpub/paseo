import { describe, expect, it } from "vitest";
import type { NormalizedLarkMessageEvent } from "../channels/lark/lark-message-format.js";
import {
  bambooMessageSentAtMs,
  normalizeBambooUniqueId,
  parseBambooAlertRecord,
} from "./bamboo-alert-record-contract.js";

function message(text: string): NormalizedLarkMessageEvent {
  return {
    eventId: "evt_1",
    messageId: "om_1",
    chatId: "oc_1",
    chatType: "group",
    messageType: "interactive",
    threadId: "omt_1",
    rootMessageId: null,
    openId: null,
    unionId: null,
    displayName: "Bamboo",
    topicName: "Unrelated topic",
    text,
    createTime: Date.parse("2026-12-04T11:18:16.000Z"),
  };
}

describe("Bamboo alert record contract", () => {
  it("extracts the original normalized card title and query rule ID", () => {
    expect(
      parseBambooAlertRecord(
        message(
          [
            '<card title="【数据监控-bamboo-WARNING】Bill mismatch">',
            "https://bamboo.bytedance.net/result-manage/detail?id=19562663&task_id=888&rule_type=hive",
            "</card>",
          ].join("\n"),
        ),
      ),
    ).toMatchObject({ taskName: "Bill mismatch", taskId: "888" });
  });

  it("does not normalize an impossible calendar date into another task day", () => {
    expect(
      parseBambooAlertRecord(message("result_id=19562663\ntask_time=2026-02-30T12:00:00Z"))
        ?.taskTime,
    ).toBe("");
  });

  it.each(["0", "-1", "01", "1.5", "1e3", "abc", "123_suffix"])(
    "rejects invalid result_id %s",
    (id) => {
      expect(() => parseBambooAlertRecord(message(`result_id=${id}`))).toThrow(
        "SINGLE_ALERT_SCOPE_INVALID",
      );
    },
  );

  it("rejects a message result_id that disagrees with its Bamboo URL", () => {
    expect(() =>
      parseBambooAlertRecord(
        message("result_id=123\nhttps://bamboo.bytedance.net/result-manage/888?id=456"),
      ),
    ).toThrow("SINGLE_ALERT_SCOPE_INVALID");
  });

  it("extracts a result and rule from a Bamboo URL without treating other URLs as results", () => {
    expect(
      parseBambooAlertRecord(
        message("https://bamboo.bytedance.net/result-manage/888?id=19562663&amp;rule_type=hive"),
      ),
    ).toMatchObject({ resultId: "19562663", taskId: "888" });
    expect(parseBambooAlertRecord(message("https://example.com/?id=19562663"))).toBeNull();
  });

  it("leaves missing business metadata empty instead of using message time or topic", () => {
    const record = parseBambooAlertRecord(message("result_id=19562663"));

    expect(record).toMatchObject({
      resultId: "19562663",
      taskId: "",
      taskName: "",
      taskTime: "",
    });
    expect(JSON.parse(record?.extra ?? "{}")).toMatchObject({
      message_id: "om_1",
      topic_id: "omt_1",
      message_sent_at: "2026-12-04T11:18:16.000Z",
      bamboo_check_time: null,
    });
  });

  it("uses raw result_id as the canonical unique_id and preserves scan provenance", () => {
    const record = parseBambooAlertRecord({
      eventId: "evt_1",
      messageId: "om_1",
      chatId: "oc_1",
      chatType: "group",
      messageType: "interactive",
      threadId: "omt_1",
      rootMessageId: null,
      openId: null,
      unionId: null,
      displayName: "Bamboo",
      topicName: "对账报警",
      text: [
        "【已确认】【数据监控-bamboo-CRITICAL】【bamboo报警】账单金额不一致",
        "result_id=19562663",
        "task_id=888",
        "异常数据 19 条",
        "https://bamboo.bytedance.net/result-manage/detail?id=19562663&task_id=888",
      ].join("\n"),
      createTime: Date.parse("2026-09-08T11:18:16.000Z"),
    });

    expect(record).toMatchObject({
      resultId: "19562663",
      uniqueId: "19562663",
      taskId: "888",
      taskName: "账单金额不一致",
      taskResultNum: "19",
    });
    expect(bambooMessageSentAtMs(record?.extra)).toBe(Date.parse("2026-09-08T11:18:16.000Z"));
  });

  it("normalizes legacy prefixed unique ids", () => {
    expect(normalizeBambooUniqueId("result_id:123456")).toBe("123456");
  });

  it("removes Markdown decoration from the alert time before persisting it", () => {
    const record = parseBambooAlertRecord({
      eventId: "evt_19630485",
      messageId: "om_19630485",
      chatId: "oc_alerts",
      chatType: "group",
      messageType: "interactive",
      threadId: null,
      rootMessageId: null,
      openId: null,
      unionId: null,
      displayName: "Bamboo",
      topicName: "对账报警",
      text: [
        "【数据监控-bamboo-WARNING】触发单未按时生成父分账单",
        "result_id=19630485",
        "**告警时间:** ** 2026-09-09T14:41:59.230",
      ].join("\n"),
      createTime: Date.parse("2026-09-09T07:25:27.965Z"),
    });

    expect(record?.taskTime).toBe("2026-09-09T14:41:59.230");
    expect(JSON.parse(record?.extra ?? "{}")).toMatchObject({
      bamboo_check_time: "2026-09-09T14:41:59.230",
    });
  });
});
