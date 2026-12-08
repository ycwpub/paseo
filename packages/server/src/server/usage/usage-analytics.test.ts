import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  InvocationLedger,
  InvocationLimitError,
  type InvocationLedgerSnapshot,
} from "./invocation-ledger.js";
import { analyzeUsage, UsageQuerySchema } from "./usage-analytics.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("usage analytics", () => {
  it("labels ledger attempts and separates rejected admissions from accepted calls in every bucket", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-analytics-"));
    directories.push(directory);
    const now = Date.UTC(2026, 11, 2);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.setLimit({ scope: "agent", subject: "a", maxCalls: 0, windowMs: 1000 });
    await expect(
      ledger.begin({ invocationId: "rejected", agentId: "a", provider: "codex", sessionId: "s" }),
    ).rejects.toBeInstanceOf(InvocationLimitError);
    const query = { from: now, to: now + 1000, groupBy: ["provider"] as const };
    const rejected = await ledger.report({ ...query, groupBy: [...query.groupBy] });
    expect(rejected).toMatchObject({
      source: "invocation-ledger-attempts",
      totals: {
        calls: 1,
        acceptedCalls: 0,
        statuses: { started: 0, completed: 0, failed: 0, canceled: 0, rejected: 1 },
      },
    });
    await ledger.removeLimit("agent", "a");
    for (const status of ["started", "completed", "failed", "canceled"] as const) {
      await ledger.begin({ invocationId: status, agentId: "a", provider: "codex", sessionId: "s" });
      if (status !== "started") await ledger.finish(status, status);
    }
    const mixed = await new InvocationLedger(directory, () => now).report({
      ...query,
      groupBy: [...query.groupBy],
    });
    const counts = {
      calls: 5,
      acceptedCalls: 4,
      statuses: { started: 1, completed: 1, failed: 1, canceled: 1, rejected: 1 },
    };
    expect(mixed.totals).toMatchObject(counts);
    expect(mixed.days[0]?.totals).toMatchObject(counts);
    expect(mixed.groups.provider?.[0]?.totals).toMatchObject(counts);
    expect(mixed.sessions[0]?.totals).toMatchObject(counts);
  });
  it("reports retained actual usage across UTC days without estimating missing fields", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paseo-analytics-"));
    directories.push(directory);
    let now = Date.UTC(2026, 11, 1, 23, 59);
    const ledger = new InvocationLedger(directory, () => now);
    const attribution = {
      agentId: "a",
      provider: "codex",
      model: "m",
      botId: "b",
      userId: "u",
      workspaceId: "w",
      sessionId: "s",
    };
    await ledger.begin({ ...attribution, invocationId: "one" });
    await ledger.finish("one", "completed", {
      inputTokens: 10,
      outputTokens: 4,
      cachedInputTokens: 3,
      cachedWriteTokens: 2,
      totalCostUsd: 0.5,
    });
    now = Date.UTC(2026, 11, 2);
    await ledger.begin({ ...attribution, invocationId: "two" });
    await ledger.finish("two", "completed", { inputTokens: 7, totalCostUsd: 0 });
    await ledger.begin({ ...attribution, invocationId: "three", model: undefined, sessionId: "t" });
    await ledger.finish("three", "failed", { outputTokens: 2 });
    await ledger.begin({
      invocationId: "four",
      agentId: "other",
      provider: "claude",
      sessionId: "t",
    });
    await ledger.finish("four", "canceled");
    const report = await ledger.report({
      from: Date.UTC(2026, 11, 1),
      to: Date.UTC(2026, 11, 3),
      groupBy: ["provider", "model"],
      rankLimit: 1,
    });
    expect(report.totals).toMatchObject({
      calls: 4,
      acceptedCalls: 4,
      statuses: { started: 0, completed: 2, failed: 1, canceled: 1, rejected: 0 },
      inputTokens: 17,
      outputTokens: 6,
      cachedInputTokens: 3,
      cachedWriteTokens: 2,
      totalCostUsd: 0.5,
      coverage: {
        missingUsageRows: 1,
        unpricedRows: 2,
        missingModelRows: 2,
        missingSessionRows: 0,
        inputTokensRows: 2,
        outputTokensRows: 2,
        cachedInputTokensRows: 1,
        cachedWriteTokensRows: 1,
        pricedRows: 2,
      },
    });
    expect(report.days.map((day) => [day.day, day.totals.calls])).toEqual([
      ["2026-12-01", 1],
      ["2026-12-02", 3],
    ]);
    expect(report.groups.provider.map((group) => [group.value, group.totals.calls])).toEqual([
      ["claude", 1],
      ["codex", 3],
    ]);
    expect(report.groups.model.map((group) => [group.value, group.totals.calls])).toEqual([
      [null, 2],
      ["m", 2],
    ]);
    expect(report.sessions.map((session) => [session.value, session.totals.totalCostUsd])).toEqual([
      ["s", 0.5],
    ]);
    expect(report.retention).toEqual({
      rowLimit: 5000,
      retainedRows: 4,
      retainedFrom: Date.UTC(2026, 11, 1, 23, 59),
      evictedRows: 0,
      historicalCoverageComplete: false,
    });
    const filtered = await ledger.report({
      from: Date.UTC(2026, 11, 2),
      to: Date.UTC(2026, 11, 3),
      provider: "codex",
      model: "m",
      botId: "b",
      userId: "u",
      workspaceId: "w",
      agentId: "a",
      sessionId: "s",
    });
    expect(filtered.totals.calls).toBe(1);
    expect(filtered.totals.inputTokens).toBe(7);
    const exclusive = await ledger.report({
      from: Date.UTC(2026, 11, 1),
      to: Date.UTC(2026, 11, 2),
    });
    expect(exclusive.totals.calls).toBe(1);
  });
  it("returns deterministic bounded rankings and unknown attribution buckets", () => {
    const snapshot: InvocationLedgerSnapshot = {
      version: 1 as const,
      limits: [],
      counters: [],
      rows: Array.from({ length: 120 }, (_, index) => ({
        invocationId: `i-${index}`,
        agentId: "a",
        provider: "codex",
        status: "completed" as const,
        startedAt: Date.UTC(2026, 11, 1),
        sessionId: `s-${String(index).padStart(3, "0")}`,
        usage: { inputTokens: index, totalCostUsd: 0 },
      })),
    };
    snapshot.rows.push({ ...snapshot.rows[0]!, invocationId: "missing", sessionId: undefined });
    const report = analyzeUsage(snapshot, {
      from: Date.UTC(2026, 11, 1),
      to: Date.UTC(2026, 11, 2),
      groupBy: ["botId", "userId", "workspaceId", "agentId", "sessionId"],
      rankLimit: 100,
      rankBy: "inputTokens",
    });
    expect(report.sessions).toHaveLength(100);
    expect(report.sessions[0]?.value).toBe("s-119");
    expect(report.sessions[99]?.value).toBe("s-020");
    expect(report.groups.botId?.[0]?.value).toBeNull();
    expect(report.groups.userId?.[0]?.totals.calls).toBe(121);
    expect(report.groups.workspaceId?.[0]?.value).toBeNull();
    expect(report.groups.agentId?.[0]?.value).toBe("a");
    expect(report.totals.coverage.missingSessionRows).toBe(1);
    const tied = analyzeUsage(snapshot, { from: 0, to: Date.UTC(2027, 0, 1), rankLimit: 2 });
    expect(tied.sessions.map((entry) => entry.value)).toEqual(["s-000", "s-001"]);
  });
  it.each([
    { from: -1, to: 1 },
    { from: 0, to: Number.POSITIVE_INFINITY },
    { from: 0.5, to: 1 },
    { from: 2, to: 1 },
    { from: 1, to: 1 },
    { from: 0, to: 8_640_000_000_000_001 },
    { from: 0, to: 1, rankLimit: 101 },
    { from: 0, to: 1, rankLimit: 0 },
    { from: 0, to: 1, groupBy: ["model", "model"] },
    { from: 0, to: 1, model: "" },
    { from: 0, to: 1, unsupported: true },
  ])("rejects invalid UTC range, filter or bounds: %j", (query) => {
    expect(UsageQuerySchema.safeParse(query).success).toBe(false);
  });
  it("reports empty coverage and retention without inventing a start date", () => {
    const report = analyzeUsage(
      { version: 1, limits: [], counters: [], rows: [] },
      { from: 0, to: 1 },
    );
    expect(report.totals.calls).toBe(0);
    expect(report.totals.coverage.pricedRows).toBe(0);
    expect(report.retention.retainedFrom).toBeNull();
    expect(report.retention.evictedRows).toBeNull();
    expect(report.days).toEqual([]);
    expect(report.sessions).toEqual([]);
  });
});
