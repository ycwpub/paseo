import { describe, expect, it } from "vitest";

import { formatMessageTimestamp } from "./message-timestamp";

describe("formatMessageTimestamp", () => {
  it("includes month and day for same-day timestamps", () => {
    const now = new Date(2026, 4, 14, 17, 30);
    const date = new Date(2026, 4, 14, 12, 23);
    const formatted = formatMessageTimestamp(date, now);
    expect(formatted).toMatch(/^5月14日 /);
    expect(formatted).toMatch(/12:23/);
    expect(formatted).not.toContain("2026");
  });

  it("includes month and day for timestamps within the last 6 days", () => {
    const now = new Date(2026, 4, 14, 17, 30);
    const date = new Date(2026, 4, 11, 22, 12);
    const formatted = formatMessageTimestamp(date, now);
    expect(formatted).toMatch(/^5月11日 /);
    expect(formatted).toMatch(/10:12 PM|22:12/);
  });

  it("includes month and day for older timestamps in the same year", () => {
    const now = new Date(2026, 4, 14, 17, 30);
    const date = new Date(2026, 3, 1, 9, 5);
    const formatted = formatMessageTimestamp(date, now);
    expect(formatted).toMatch(/^4月1日 /);
    expect(formatted).toMatch(/9:05/);
    expect(formatted).not.toContain("2026");
  });

  it("includes the year for timestamps across a year boundary", () => {
    const now = new Date(2026, 0, 1, 0, 10);
    const date = new Date(2025, 11, 31, 23, 55);
    const formatted = formatMessageTimestamp(date, now);
    expect(formatted).toMatch(/^2025年12月31日 /);
    expect(formatted).toMatch(/11:55 PM|23:55/);
  });
});
