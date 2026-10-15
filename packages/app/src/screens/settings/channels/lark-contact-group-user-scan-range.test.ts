import { describe, expect, it } from "vitest";

import { parseLarkContactGroupUserScanDays } from "./lark-contact-group-user-scan-range";

describe("parseLarkContactGroupUserScanDays", () => {
  it("converts one to seven whole days into minutes", () => {
    expect(parseLarkContactGroupUserScanDays("1")).toBe(1_440);
    expect(parseLarkContactGroupUserScanDays("7")).toBe(10_080);
  });

  it("rejects empty, fractional, zero, and over-seven-day ranges", () => {
    for (const value of ["", "0", "1.5", "8"]) {
      expect(() => parseLarkContactGroupUserScanDays(value)).toThrow(
        "扫描时间范围必须是 1 到 7 的整数天",
      );
    }
  });
});
