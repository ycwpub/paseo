import { describe, expect, it } from "vitest";
import { meetsMinimumVersion } from "./installer.js";

describe("LiteLLM 最低版本判定", () => {
  it("未安装时判定为不满足", () => {
    expect(meetsMinimumVersion(undefined, "1.113.5")).toBe(false);
  });
  it("已装同版本时判定为满足", () => {
    expect(meetsMinimumVersion("1.113.5", "1.113.5")).toBe(true);
  });
  it("已装更高版本时判定为满足", () => {
    expect(meetsMinimumVersion("1.113.6", "1.113.5")).toBe(true);
    expect(meetsMinimumVersion("1.114.0", "1.113.5")).toBe(true);
    expect(meetsMinimumVersion("2.0.0", "1.113.5")).toBe(true);
  });
  it("已装更低版本时判定为不满足", () => {
    expect(meetsMinimumVersion("1.113.4", "1.113.5")).toBe(false);
    expect(meetsMinimumVersion("1.112.9", "1.113.5")).toBe(false);
    expect(meetsMinimumVersion("0.9.0", "1.113.5")).toBe(false);
  });
});
