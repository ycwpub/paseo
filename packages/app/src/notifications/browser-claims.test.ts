// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { BrowserNotificationClaims } from "./browser-claims";

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("prunes expired claims during ongoing use without waiting for root unmount", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  vi.stubGlobal("BroadcastChannel", undefined);
  const prefix = "paseo:browser-notification-claim:";
  localStorage.setItem(`${prefix}old`, "1");
  localStorage.setItem(`${prefix}candidate:old:tab`, "1");
  localStorage.setItem(`${prefix}malformed`, "invalid");
  localStorage.setItem(`${prefix}live`, String(Date.now() + 1000));
  localStorage.setItem("unrelated", "preserve");
  const claims = new BrowserNotificationClaims(window);
  const first = claims.claim("first");
  await vi.runAllTimersAsync();
  expect(await first).toBe(true);
  expect(localStorage.getItem(`${prefix}old`)).toBeNull();
  expect(localStorage.getItem(`${prefix}candidate:old:tab`)).toBeNull();
  expect(localStorage.getItem(`${prefix}malformed`)).toBeNull();
  expect(localStorage.getItem(`${prefix}live`)).not.toBeNull();
  vi.advanceTimersByTime(6 * 60_000);
  const later = claims.claim("later");
  await vi.runAllTimersAsync();
  expect(await later).toBe(true);
  expect(localStorage.getItem(`${prefix}first`)).toBeNull();
  expect(localStorage.getItem(`${prefix}live`)).toBeNull();
  expect(localStorage.getItem("unrelated")).toBe("preserve");
  claims.stop();
});
