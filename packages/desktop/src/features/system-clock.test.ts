import { describe, expect, it } from "vitest";
import { readSystemClockPreferences, type SystemClockSource } from "./system-clock.js";

function source(locale: string, defaults: Record<string, boolean> = {}): SystemClockSource {
  return {
    platform: "darwin",
    getSystemLocale: () => locale,
    getUserDefault: (key) => defaults[key] ?? false,
  };
}

describe("desktop system clock preference", () => {
  it("uses the macOS region rather than Electron's runtime language", () => {
    expect(readSystemClockPreferences(source("zh-CN"))).toEqual({
      locale: "zh-CN",
      uses24hourClock: true,
    });
  });

  it("honors a macOS 24-hour override in an AM/PM region", () => {
    expect(readSystemClockPreferences(source("en-US", { AppleICUForce24HourTime: true }))).toEqual({
      locale: "en-US",
      uses24hourClock: true,
    });
  });

  it("honors a macOS 12-hour override in a 24-hour region", () => {
    expect(readSystemClockPreferences(source("zh-CN", { AppleICUForce12HourTime: true }))).toEqual({
      locale: "zh-CN",
      uses24hourClock: false,
    });
  });

  it("uses a fresh preference after settings change", () => {
    const defaults: Record<string, boolean> = {};
    const system = source("zh-CN", defaults);
    expect(readSystemClockPreferences(system).uses24hourClock).toBe(true);
    defaults.AppleICUForce12HourTime = true;
    expect(readSystemClockPreferences(system).uses24hourClock).toBe(false);
  });

  it("does not query macOS defaults on other operating systems", () => {
    const system = source("en-GB");
    system.platform = "win32";
    system.getUserDefault = () => {
      throw new Error("macOS-only API");
    };
    expect(readSystemClockPreferences(system)).toEqual({
      locale: "en-GB",
      uses24hourClock: true,
    });
  });
});
