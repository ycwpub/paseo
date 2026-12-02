import { describe, expect, it } from "vitest";
import type { AlertTroubleshooterRecord } from "./alert-troubleshooter-record-store.js";
import {
  applyBambooPreparedRecordMetadata,
  resolveBambooPreparedRecordMetadata,
} from "./bamboo-prepared-record-metadata.js";

const RECORD: AlertTroubleshooterRecord = {
  recordId: "recvuGHvu5oYNh",
  uniqueId: "19626626",
  resultId: "19626626",
  alarmRecordDetailId: "0",
  taskId: "",
  tableDate: "20260909",
  messageId: null,
  chatId: null,
  chatName: null,
  messageText: "",
  messageTime: null,
  trigger: "table",
  extra: { trigger: "table" },
};

describe("Bamboo prepared record metadata", () => {
  it("extracts the real alarm detail and rule IDs from prepared Bamboo data", () => {
    const metadata = resolveBambooPreparedRecordMetadata({
      resultId: "19626626",
      record: RECORD,
      prepared: {
        result_id: "19626626",
        rule_id: "4086",
        work_item: { result_id: "19626626", rule_id: "4086" },
        inspect_result: {
          resultId: "19626626",
          result: {
            id: 19626626,
            alarm_detail_id: 77762173,
            rules_id: 4086,
            result_id: 0,
          },
        },
      },
    });

    expect(metadata).toEqual({
      resultId: "19626626",
      alarmRecordDetailId: "77762173",
      ruleId: "4086",
    });
    expect(applyBambooPreparedRecordMetadata(RECORD, metadata)).toMatchObject({
      alarmRecordDetailId: "77762173",
      taskId: "",
      ruleId: "4086",
      extra: {
        trigger: "table",
        rule_id: "4086",
        rules_id: "4086",
      },
    });
  });

  it("preserves the Base task ID while validating the independent rule ID", () => {
    const record = { ...RECORD, resultId: "22635283", taskId: "206849" };
    const prepared = {
      result_id: "22635283",
      rule_id: "3193",
      work_item: { result_id: "22635283", rule_id: "3193" },
      inspect_result: {
        resultId: "22635283",
        result: { id: 22635283, alarm_detail_id: 97260392, rules_id: 3193 },
      },
    };
    const metadata = resolveBambooPreparedRecordMetadata({
      resultId: "22635283",
      record,
      prepared,
    });
    expect(applyBambooPreparedRecordMetadata(record, metadata)).toMatchObject({
      resultId: "22635283",
      taskId: "206849",
      ruleId: "3193",
      alarmRecordDetailId: "97260392",
    });
    expect(() =>
      resolveBambooPreparedRecordMetadata({
        resultId: "22635283",
        record: { ...record, ruleId: "1234" },
        prepared,
      }),
    ).toThrow("Bamboo 记录 rule_id 不一致");
  });

  it("rejects a prepared rule ID that conflicts with the Bamboo result", () => {
    expect(() =>
      resolveBambooPreparedRecordMetadata({
        resultId: "19626626",
        record: RECORD,
        prepared: {
          result_id: "19626626",
          rule_id: "9999",
          inspect_result: {
            resultId: "19626626",
            result: {
              id: 19626626,
              alarm_detail_id: 77762173,
              rules_id: 4086,
            },
          },
        },
      }),
    ).toThrow("Bamboo rules_id 不一致");
  });

  it("rejects prepared IDs that conflict with an existing Base record", () => {
    expect(() =>
      resolveBambooPreparedRecordMetadata({
        resultId: "19626626",
        record: {
          ...RECORD,
          alarmRecordDetailId: "77760000",
        },
        prepared: {
          result_id: "19626626",
          rule_id: "4086",
          inspect_result: {
            resultId: "19626626",
            result: {
              id: 19626626,
              alarm_detail_id: 77762173,
              rules_id: 4086,
            },
          },
        },
      }),
    ).toThrow("Bamboo 记录 alarm_record_detail_id 不一致");
  });
});
