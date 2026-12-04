import { describe, expect, it } from "vitest";
import { enrichBambooAlertRecord, fetchPublicBambooResult } from "./bamboo-result-metadata.js";
import type { BambooAlertRecordData } from "./bamboo-alert-record-contract.js";

function alert(): BambooAlertRecordData {
  return {
    resultId: "19562663",
    uniqueId: "19562663",
    taskId: "",
    taskName: "",
    taskTime: "",
    bambooUrl: "",
    taskResultNum: "0",
    extra: JSON.stringify({ message_id: "om_1", message_sent_at: "2026-12-04T12:00:00Z" }),
  };
}

describe("Bamboo result metadata", () => {
  it("accepts the observed HTTP success wrapper and Bamboo code 1 result envelope", () => {
    expect(
      enrichBambooAlertRecord(alert(), {
        ok: true,
        status: 200,
        requestId: "read-only-test",
        data: {
          code: 1,
          msg: "success",
          data: {
            id: 19562663,
            result_id: 2,
            rules_id: 888,
            uniq_rulesname: "Bill mismatch",
            check_time: "2026-12-03T12:00:00",
            alarm_detail_id: 12345,
            false_data_length: 19,
          },
        },
      }),
    ).toMatchObject({
      resultId: "19562663",
      taskId: "888",
      taskName: "Bill mismatch",
      taskTime: "2026-12-03T12:00:00",
    });
  });

  it("rejects conflicting rule aliases in authoritative metadata", () => {
    expect(() =>
      enrichBambooAlertRecord(alert(), {
        rules_id: "888",
        rule_id: "889",
        task_name: "Bill mismatch",
        task_time: "2026-12-03T12:00:00Z",
      }),
    ).toThrow("SINGLE_ALERT_SCOPE_INVALID");
  });

  it.each([
    null,
    [],
    {},
    { code: 403, data: {} },
    { ok: true, status: 403, data: {} },
    { ok: false, status: 200, data: {} },
    { code: 1, msg: "failed", data: {} },
    { ok: false, data: {} },
    { rules_id: "0", task_name: "Bill mismatch", task_time: "2026-12-03T12:00:00Z" },
    { rules_id: "888", task_time: "2026-12-03T12:00:00Z" },
    { rules_id: "888", task_name: "Bill mismatch" },
    { rules_id: "888", task_name: "Bill mismatch", task_time: "2026-02-30T12:00:00Z" },
  ])("rejects incomplete or invalid metadata %#", (payload) => {
    expect(() => enrichBambooAlertRecord(alert(), payload)).toThrow(
      "SINGLE_ALERT_METADATA_REQUIRED",
    );
  });

  it("uses detail id rather than the result status enum and retains original card title", () => {
    const record = enrichBambooAlertRecord(
      {
        ...alert(),
        taskId: "888",
        taskName: "Original rule title",
        taskTime: "2026-12-04T12:00:00Z",
      },
      {
        code: 0,
        data: {
          data: {
            id: 19562663,
            result_id: 2,
            rules_id: 888,
            task_name: "Result title",
            task_time: "2026-12-03T12:00:00Z",
            rule_type: "hive",
          },
        },
      },
    );
    expect(record).toMatchObject({
      resultId: "19562663",
      taskId: "888",
      taskName: "Original rule title",
      taskTime: "2026-12-03T12:00:00Z",
      bambooUrl: "https://bamboo.bytedance.net/result-manage/888?id=19562663&rule_type=hive",
    });
  });

  it.each([
    { id: "19562664", rules_id: "888" },
    { id: "19562663", rules_id: "889" },
    {
      id: "19562663",
      rules_id: "888",
      bamboo_url: "https://bamboo.bytedance.net/result-manage/888?id=19562664",
    },
  ])("rejects result, rule or URL conflicts %#", (payload) => {
    expect(() =>
      enrichBambooAlertRecord(
        {
          ...alert(),
          taskId: "888",
          taskName: "Bill mismatch",
          taskTime: "2026-12-03T12:00:00Z",
        },
        payload,
      ),
    ).toThrow("SINGLE_ALERT_SCOPE_INVALID");
  });

  it("rejects invalid result IDs before starting a subprocess", async () => {
    const calls: unknown[] = [];
    await expect(
      fetchPublicBambooResult("1e3", {
        executeCommand: async (input) => {
          calls.push(input);
          return "{}";
        },
      }),
    ).rejects.toThrow("SINGLE_ALERT_SCOPE_INVALID");
    expect(calls).toEqual([]);
  });

  it("runs the public Bamboo result command with argv and a bounded isolated environment", async () => {
    const calls: unknown[] = [];
    const result = await fetchPublicBambooResult("19562663", {
      cwd: "/tmp",
      env: {
        PASEO_NODE_ENV: "production",
        ELECTRON_RUN_AS_NODE: "1",
        BASH_ENV: "/private/startup",
        BAMBOO_TOKEN: "test-token",
      },
      executeCommand: async (input) => {
        calls.push(input);
        return '{"code":0,"data":{"id":19562663}}';
      },
    });
    expect(result).toEqual({ code: 0, data: { id: 19562663 } });
    expect(calls).toEqual([
      {
        args: ["rules", "result", "--id", "19562663", "--json"],
        cwd: "/tmp",
        env: expect.objectContaining({ BAMBOO_TOKEN: "test-token" }),
        timeoutMs: 30_000,
      },
    ]);
    expect(calls[0]).not.toHaveProperty("env.PASEO_NODE_ENV");
    expect(calls[0]).not.toHaveProperty("env.ELECTRON_RUN_AS_NODE");
    expect(calls[0]).not.toHaveProperty("env.BASH_ENV");
  });
});
