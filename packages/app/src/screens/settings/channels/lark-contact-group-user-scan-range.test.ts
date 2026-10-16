import { describe, expect, it } from "vitest";

import { parseLarkContactGroupUserScanRange } from "./lark-contact-group-user-scan-range";

describe("parseLarkContactGroupUserScanRange", () => {
  it("defaults to the configured seven-day lookback when explicit times are empty", () => {
    expect(
      parseLarkContactGroupUserScanRange({
        lookbackDays: "7",
        startTime: "",
        endTime: "",
      }),
    ).toEqual({ lookbackMinutes: 10_080 });
  });

  it("parses an explicit local start and end time", () => {
    const range = parseLarkContactGroupUserScanRange({
      lookbackDays: "7",
      startTime: "2026-10-15 09:30",
      endTime: "2026-10-15 10:30",
    });

    expect(range.endTime! - range.startTime!).toBe(3_600);
    expect(range.lookbackMinutes).toBe(10_080);
  });

  it("rejects invalid defaults and incomplete or reversed explicit ranges", () => {
    for (const value of ["", "0", "1.5", "8"]) {
      expect(() =>
        parseLarkContactGroupUserScanRange({
          lookbackDays: value,
          startTime: "",
          endTime: "",
        }),
      ).toThrow("扫描时间范围必须是 1 到 7 的整数天");
    }
    expect(() =>
      parseLarkContactGroupUserScanRange({
        lookbackDays: "7",
        startTime: "2026-10-15 09:30",
        endTime: "",
      }),
    ).toThrow("开始时间和结束时间必须同时填写");
    expect(() =>
      parseLarkContactGroupUserScanRange({
        lookbackDays: "7",
        startTime: "2026-10-15 10:30",
        endTime: "2026-10-15 09:30",
      }),
    ).toThrow("结束时间必须晚于开始时间");
  });
});
