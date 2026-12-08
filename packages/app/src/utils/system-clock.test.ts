import { describe, expect, it } from "vitest";
import { createSystemClockFormatter, type SystemClockPreferences } from "./system-clock";

describe("system clock formatting", () => {
  const afternoon = new Date(2026, 11, 8, 16, 26, 18);

  it("uses 24-hour time even when the display locale defaults to AM/PM", () => {
    const clock = createSystemClockFormatter(() => ({
      locale: "en-US",
      uses24hourClock: true,
    }));
    expect(clock.formatTime(afternoon)).toBe("16:26");
    expect(clock.formatDateTime(afternoon)).toContain("16:26:18");
    expect(clock.formatDateTime(afternoon)).not.toMatch(/AM|PM/);
  });

  it("uses 12-hour time even when the system region defaults to 24 hours", () => {
    const clock = createSystemClockFormatter(() => ({
      locale: "zh-CN",
      uses24hourClock: false,
    }));
    expect(clock.formatTime(afternoon)).toContain("4:26");
    expect(clock.formatTime(afternoon)).not.toContain("16:26");
  });

  it("uses midnight as 00:00 in 24-hour mode", () => {
    const clock = createSystemClockFormatter(() => ({
      locale: "en-US",
      uses24hourClock: true,
    }));
    expect(clock.formatTime(new Date(2026, 11, 8))).toBe("00:00");
  });

  it("reads changed system preferences instead of keeping a stale formatter", () => {
    let preferences: SystemClockPreferences = {
      locale: "en-US",
      uses24hourClock: true,
    };
    const clock = createSystemClockFormatter(() => preferences);
    expect(clock.formatTime(afternoon)).toBe("16:26");
    preferences = { locale: "en-US", uses24hourClock: false };
    expect(clock.formatTime(afternoon)).toMatch(/4:26.*PM/);
  });

  it("keeps the clock preference when a caller supplies a date display locale", () => {
    const clock = createSystemClockFormatter(() => ({
      locale: "en-US",
      uses24hourClock: true,
    }));
    expect(clock.formatDateTime(afternoon, {}, "zh-CN")).toContain("16:26:18");
  });

  it("falls back to Intl when the platform has no clock preference", () => {
    const clock = createSystemClockFormatter(() => ({}));
    expect(clock.formatTime(afternoon)).toBe(
      new Intl.DateTimeFormat(undefined, {
        hour: "numeric",
        minute: "2-digit",
      }).format(afternoon),
    );
  });

  it("preserves invalid input without throwing", () => {
    const clock = createSystemClockFormatter(() => ({ uses24hourClock: true }));
    expect(clock.formatDateTime("invalid")).toBe("invalid");
    expect(clock.formatDateTime(Number.NaN)).toBe("NaN");
  });
});
