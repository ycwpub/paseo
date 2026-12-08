import { describe, expect, it } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../messages.js";
import { MonthlyBudgetSchema, MonthlyPeriodSchema, UsageEpochSchema } from "./usage-messages.js";

describe("usage wire contract", () => {
  it("live boundary flags are typed, bounded, and do not accept caller-controlled clocks or owners", () => {
    const request = { type: "usage.alerts.list.request", requestId: "live", live: true };
    expect(SessionInboundMessageSchema.safeParse(request).success).toBe(true);
    for (const extra of [
      { live: false },
      { live: "true" },
      { before: 0 },
      { after: 0 },
      { source: "fake" },
      { cursor: "fake" },
    ])
      expect(SessionInboundMessageSchema.safeParse({ ...request, ...extra }).success).toBe(false);
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "usage.alerts.claim.request",
        requestId: "claim",
        live: true,
        alertId: "123e4567-e89b-42d3-a456-426614174000",
      }).success,
    ).toBe(true);
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: "usage.alerts.list.response",
        payload: { requestId: "live", alerts: [], live: true },
      }).success,
    ).toBe(true);
    expect(
      SessionOutboundMessageSchema.parse({
        type: "status",
        payload: {
          status: "server_info",
          serverId: "host",
          features: { usageAnalytics: true, usageLiveAlerts: true },
        },
      }),
    ).toMatchObject({ payload: { features: { usageLiveAlerts: true } } });
  });
  it("registers a strict bounded query with a correlated dotted request", () => {
    const request = {
      type: "usage.analytics.query.request",
      requestId: "usage-one",
      query: { from: 0, to: 1, groupBy: ["model"], rankLimit: 100 },
    };
    expect(SessionInboundMessageSchema.safeParse(request).success).toBe(true);
    for (const query of [
      { from: 1, to: 1 },
      { from: 0, to: Infinity },
      { from: 0, to: 1, groupBy: ["model", "model"] },
      { from: 0, to: 1, rankLimit: 101 },
      { from: 0, to: 1, groupBy: ["bogus"] },
      { from: 0, to: 1, model: "" },
      { from: 0, to: 1, cursor: "internal" },
    ]) {
      expect(SessionInboundMessageSchema.safeParse({ ...request, query }).success).toBe(false);
    }
  });

  it("preserves old server_info and parses the optional new capability", () => {
    const old = { type: "status", payload: { status: "server_info", serverId: "host" } };
    expect(SessionOutboundMessageSchema.safeParse(old).success).toBe(true);
    const parsed = SessionOutboundMessageSchema.parse({
      ...old,
      payload: { ...old.payload, features: { usageAnalytics: true } },
    });
    expect(parsed).toMatchObject({ payload: { features: { usageAnalytics: true } } });
  });
  it("bounds monthly budgets, UTC periods, request ownership fields and supported dates", () => {
    expect(
      MonthlyBudgetSchema.safeParse({
        amountUsd: Number.MAX_VALUE,
        thresholds: Array.from({ length: 16 }, (_, i) => i + 1),
      }).success,
    ).toBe(true);
    for (const budget of [
      { amountUsd: Infinity, thresholds: [1] },
      { amountUsd: 0, thresholds: [1] },
      { amountUsd: 1, thresholds: [0] },
      { amountUsd: 1, thresholds: [1, 1] },
      { amountUsd: 1, thresholds: Array.from({ length: 17 }, (_, i) => i + 1) },
    ])
      expect(MonthlyBudgetSchema.safeParse(budget).success).toBe(false);
    for (const period of ["2026-00", "2026-13", "2026-1", "2026-12-01"])
      expect(MonthlyPeriodSchema.safeParse(period).success).toBe(false);
    expect(UsageEpochSchema.safeParse(8_640_000_000_000_000).success).toBe(true);
    expect(UsageEpochSchema.safeParse(8_640_000_000_000_001).success).toBe(false);
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "usage.alerts.complete.request",
        requestId: "req",
        alertId: "123e4567-e89b-42d3-a456-426614174000",
        outcome: "presented",
        source: "fabricated",
      }).success,
    ).toBe(false);
  });
});
