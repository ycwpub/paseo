import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { InvocationLedger, InvocationLimitError } from "./invocation-ledger.js";
import {
  BUDGET_ALERT_LIMIT,
  BUDGET_ALERT_TTL_MS,
  BUDGET_THRESHOLD_HISTORY_LIMIT,
} from "./monthly-budget.js";

const directories: string[] = [];
const execFileAsync = promisify(execFile);
async function home() {
  const directory = await mkdtemp(join(tmpdir(), "paseo-budget-"));
  directories.push(directory);
  // Legacy fixtures seed the file directly; ledger construction no longer creates the directory.
  await mkdir(join(directory, "usage"));
  return directory;
}
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("monthly actual cost", () => {
  it("keeps an overflowing numeric projection finite without losing exact costs or admission", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 2);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.setBudget({ amountUsd: Number.MAX_VALUE, thresholds: [101] });
    for (const invocationId of ["a", "b"]) {
      await ledger.begin({ invocationId, agentId: "agent", provider: "codex" });
      await ledger.finish(invocationId, "completed", { totalCostUsd: Number.MAX_VALUE });
    }
    expect((await ledger.getBudget()).actualCostUsd).toBe(Number.MAX_VALUE);
    expect((await ledger.getBudgetAlerts()).map((alert) => alert.threshold)).toEqual([101]);
    const restarted = new InvocationLedger(directory, () => now);
    await restarted.begin({ invocationId: "c", agentId: "agent", provider: "codex" });
    await restarted.update("a", { usage: { totalCostUsd: 0 } });
    expect((await restarted.getBudget()).actualCostUsd).toBe(Number.MAX_VALUE);
    await restarted.update("b", { usage: { totalCostUsd: 0 } });
    expect((await restarted.getBudget()).actualCostUsd).toBe(0);
    await restarted.finish("c", "completed", { totalCostUsd: Number.MIN_VALUE });
    expect((await restarted.getBudget()).actualCostUsd).toBe(Number.MIN_VALUE);
  });
  it("alerts at exact decimal equality across 100 native cost contributions", async () => {
    const ledger = new InvocationLedger(await home(), () => Date.UTC(2026, 11, 2));
    await ledger.setBudget({ amountUsd: 100, thresholds: [29, 100] });
    for (let index = 0; index < 100; index++) {
      const invocationId = `cost-${index}`;
      await ledger.begin({ invocationId, agentId: "agent", provider: "codex" });
      await ledger.finish(invocationId, "completed", { totalCostUsd: 0.29 });
    }
    expect((await ledger.getBudget()).actualCostUsd).toBe(29);
    expect((await ledger.getBudgetAlerts()).map((alert) => alert.threshold)).toEqual([29]);
    for (let index = 0; index < 100; index++)
      await ledger.update(`cost-${index}`, { usage: { totalCostUsd: 1 } });
    expect((await ledger.getBudget()).actualCostUsd).toBe(100);
    expect((await ledger.getBudgetAlerts()).map((alert) => alert.threshold)).toEqual([29, 100]);
  });
  it("corrects decimal contributions to exact zero without drift from snapshots or terminal finish", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 2);
    const ledger = new InvocationLedger(directory, () => now);
    for (const [invocationId, totalCostUsd] of [
      ["a", 0.1],
      ["b", 0.2],
    ] as const) {
      await ledger.begin({ invocationId, agentId: "agent", provider: "codex" });
      await ledger.update(invocationId, { usage: { totalCostUsd } });
      await ledger.finish(invocationId, "completed", { totalCostUsd });
    }
    const restarted = new InvocationLedger(directory, () => now);
    expect((await restarted.getBudget()).actualCostUsd).toBe(0.3);
    for (let repeat = 0; repeat < 10; repeat++) {
      await ledger.update("a", { usage: { totalCostUsd: 0.1 } });
      await restarted.update("b", { usage: { totalCostUsd: 0.2 } });
      await restarted.finish("a", "failed", { totalCostUsd: 99 });
      expect((await restarted.getBudget()).actualCostUsd).toBe(0.3);
    }
    await restarted.update("a", { usage: { totalCostUsd: 0 } });
    await ledger.update("b", { usage: { totalCostUsd: 0 } });
    await ledger.setBudget({ amountUsd: Number.MIN_VALUE, thresholds: [100] });
    expect((await restarted.getBudget()).actualCostUsd).toBe(0);
    expect(await restarted.getBudgetAlerts()).toEqual([]);
    expect((await restarted.snapshot()).monthlyAggregates?.[0]?.actualCostUsdExact).toEqual({
      coefficient: "0",
      exponent: -324,
    });
  });
  it("does not promote a just-below exact sum when its numeric projection equals the threshold", async () => {
    const ledger = new InvocationLedger(await home(), () => Date.UTC(2026, 11, 2));
    await ledger.setBudget({ amountUsd: 1, thresholds: [30] });
    for (const [invocationId, totalCostUsd] of [
      ["a", 0.1],
      ["b", 0.19999999999999998],
    ] as const) {
      await ledger.begin({ invocationId, agentId: "agent", provider: "codex" });
      await ledger.finish(invocationId, "completed", { totalCostUsd });
    }
    expect((await ledger.getBudget()).actualCostUsd).toBe(0.3);
    expect(await ledger.getBudgetAlerts()).toEqual([]);
    await ledger.update("b", { usage: { totalCostUsd: 0.2 } });
    expect((await ledger.getBudgetAlerts()).map((alert) => alert.threshold)).toEqual([30]);
  });
  it("recovers a subnormal contribution after JSON reload in a separate process and independent stores", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 2);
    const stores = [
      new InvocationLedger(directory, () => now),
      new InvocationLedger(directory, () => now),
    ];
    await Promise.all(
      stores.map(async (store, index) => {
        const invocationId = index === 0 ? "large" : "small";
        await store.begin({ invocationId, agentId: "agent", provider: "codex" });
        await store.finish(invocationId, "completed", {
          totalCostUsd: index === 0 ? 1e308 : Number.MIN_VALUE,
        });
      }),
    );
    expect((await stores[0]!.getBudget()).actualCostUsd).toBe(1e308);
    const file = join(directory, "usage", "invocations.json");
    const serialized = JSON.parse(await readFile(file, "utf8"));
    expect(serialized.version).toBe(1);
    expect(serialized.monthlyAggregates[0].actualCostUsdExact).toEqual({
      coefficient: `1${"0".repeat(631)}5`,
      exponent: -324,
    });
    await execFileAsync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        `import { InvocationLedger } from ${JSON.stringify(new URL("./invocation-ledger.ts", import.meta.url).href)};
       const ledger = new InvocationLedger(process.argv[1], () => Number(process.argv[2]));
       await ledger.update("large", { usage: { totalCostUsd: 0 } });`,
        directory,
        String(now),
      ],
      { timeout: 10_000 },
    );
    const restarted = new InvocationLedger(directory, () => now);
    expect((await restarted.getBudget()).actualCostUsd).toBe(Number.MIN_VALUE);
    expect((await restarted.snapshot()).monthlyAggregates?.[0]?.actualCostUsdExact).toEqual({
      coefficient: "5",
      exponent: -324,
    });
  });
  it("retains exact accrued decimals after bootstrapping and evicting from 5000 rows", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 1);
    const ledger = new InvocationLedger(directory, () => now);
    await writeFile(
      join(directory, "usage", "invocations.json"),
      JSON.stringify({
        version: 1,
        limits: [],
        counters: [],
        retention: { evictedRows: 0 },
        rows: Array.from({ length: 5000 }, (_, index) => ({
          invocationId: `old-${index}`,
          agentId: "agent",
          provider: "codex",
          startedAt: now,
          status: "completed",
          usage: { totalCostUsd: 0.29 },
        })),
      }),
    );
    expect((await ledger.getBudget()).actualCostUsd).toBe(1450);
    await ledger.begin({ invocationId: "new", agentId: "agent", provider: "codex" });
    await ledger.finish("new", "completed", { totalCostUsd: 0.29 });
    const restarted = new InvocationLedger(directory, () => now);
    expect((await restarted.getBudget()).actualCostUsd).toBe(1450.29);
    const snapshot = await restarted.snapshot();
    expect(snapshot.rows).toHaveLength(5000);
    expect(snapshot.retention?.evictedRows).toBe(1);
    expect(snapshot.rows.some((row) => row.invocationId === "old-0")).toBe(false);
    await restarted.update("old-0", { usage: { totalCostUsd: 99 } });
    await restarted.update("new", { usage: { totalCostUsd: 0 } });
    expect((await restarted.getBudget()).actualCostUsd).toBe(1450);
    expect((await restarted.snapshot()).monthlyAggregates?.[0]?.actualCostUsdExact).toEqual({
      coefficient: `1450${"0".repeat(324)}`,
      exponent: -324,
    });
  });
  it.each(["aggregate", "all"] as const)(
    "migrates legacy %s metadata from accrued totals without adding retained costs again",
    async (missing) => {
      const directory = await home();
      const now = Date.UTC(2026, 11, 1);
      const ledger = new InvocationLedger(directory, () => now);
      await writeFile(
        join(directory, "usage", "invocations.json"),
        JSON.stringify({
          version: 1,
          limits: [],
          counters: [],
          retention: { evictedRows: 1 },
          costTracking: {
            startedAt: now,
            retainedFrom: now,
            completeSince: now,
            latestPeriod: "2026-12",
          },
          monthlyAggregates: [
            {
              period: "2026-12",
              actualCostUsd: 12.3,
              historicalCoverageComplete: true,
              ...(missing === "aggregate"
                ? {
                    costCoverage: {
                      pricedRows: 3,
                      unpricedRows: 0,
                      unknownRows: 0,
                      complete: true,
                    },
                  }
                : {}),
            },
          ],
          rows: [
            ["a", 0.1],
            ["b", 0.2],
          ].map(([invocationId, totalCostUsd]) => ({
            invocationId,
            agentId: "agent",
            provider: "codex",
            startedAt: now,
            status: "completed",
            usage: { totalCostUsd },
            accountedContribution:
              missing === "aggregate"
                ? {
                    period: "2026-12",
                    totalCostUsd,
                    costCoverage: "priced",
                  }
                : undefined,
          })),
        }),
      );
      expect((await ledger.getBudget()).actualCostUsd).toBe(12.3);
      expect((await ledger.getBudget()).coverage.historicalCoverageComplete).toBe(false);
      await ledger.update("a", { usage: { totalCostUsd: 0.4 } });
      expect((await ledger.getBudget()).actualCostUsd).toBe(12.6);
      const restarted = new InvocationLedger(directory, () => now);
      await restarted.update("a", { usage: { totalCostUsd: 0 } });
      await restarted.update("b", { usage: { totalCostUsd: 0 } });
      expect((await restarted.getBudget()).actualCostUsd).toBe(12);
      expect((await restarted.getBudget()).coverage.historicalCoverageComplete).toBe(false);
      expect((await restarted.snapshot()).monthlyAggregates?.[0]?.actualCostUsdExact).toEqual({
        coefficient: `12${"0".repeat(324)}`,
        exponent: -324,
      });
    },
  );
  it("preserves legacy accrued binary drift rather than guessing historical exact costs", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 1);
    const ledger = new InvocationLedger(directory, () => now);
    for (const [invocationId, totalCostUsd] of [
      ["a", 0.1],
      ["b", 0.2],
    ] as const) {
      await ledger.begin({ invocationId, agentId: "agent", provider: "codex" });
      await ledger.finish(invocationId, "completed", { totalCostUsd });
    }
    const file = join(directory, "usage", "invocations.json");
    const legacy = JSON.parse(await readFile(file, "utf8"));
    delete legacy.monthlyAggregates[0].actualCostUsdExact;
    legacy.monthlyAggregates[0].actualCostUsd = 0.30000000000000004;
    await writeFile(file, JSON.stringify(legacy));
    const restarted = new InvocationLedger(directory, () => now);
    expect((await restarted.getBudget()).actualCostUsd).toBe(0.30000000000000004);
    await restarted.update("a", { usage: { totalCostUsd: 0 } });
    await restarted.update("b", { usage: { totalCostUsd: 0 } });
    expect((await restarted.getBudget()).actualCostUsd).toBe(4e-17);
    expect((await restarted.getBudget()).coverage.historicalCoverageComplete).toBe(false);
  });
  it("rejects bounded representation overflow atomically and still admits ordinary calls", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 1);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.getBudget();
    const file = join(directory, "usage", "invocations.json");
    const state = JSON.parse(await readFile(file, "utf8"));
    state.monthlyAggregates[0].actualCostUsd = Number.MAX_VALUE;
    state.monthlyAggregates[0].actualCostUsdExact = {
      coefficient: "9".repeat(1024),
      exponent: -324,
    };
    await writeFile(file, JSON.stringify(state));
    await ledger.begin({ invocationId: "a", agentId: "agent", provider: "codex" });
    const before = await readFile(file, "utf8");
    await expect(ledger.update("a", { usage: { totalCostUsd: 1 } })).rejects.toThrow();
    expect(await readFile(file, "utf8")).toBe(before);
    const restarted = new InvocationLedger(directory, () => now);
    await restarted.begin({ invocationId: "b", agentId: "agent", provider: "codex" });
    await restarted.finish("a", "completed", { totalCostUsd: 0 });
    expect((await restarted.getBudget()).actualCostUsd).toBe(Number.MAX_VALUE);
    expect((await restarted.snapshot()).rows.map((row) => [row.invocationId, row.status])).toEqual([
      ["a", "completed"],
      ["b", "started"],
    ]);
    expect(
      (await restarted.snapshot()).monthlyAggregates?.[0]?.actualCostUsdExact?.coefficient,
    ).toHaveLength(1024);
  });
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects nonfinite supplied costs without corrupting persistence: %s",
    async (totalCostUsd) => {
      const directory = await home();
      const now = Date.UTC(2026, 11, 1);
      const ledger = new InvocationLedger(directory, () => now);
      await ledger.begin({ invocationId: "a", agentId: "agent", provider: "codex" });
      const file = join(directory, "usage", "invocations.json");
      const before = await readFile(file, "utf8");
      await expect(ledger.update("a", { usage: { totalCostUsd } })).rejects.toThrow();
      expect(await readFile(file, "utf8")).toBe(before);
      await ledger.begin({ invocationId: "b", agentId: "agent", provider: "codex" });
      await ledger.finish("a", "completed", { totalCostUsd: 0.29 });
      expect((await ledger.getBudget()).actualCostUsd).toBe(0.29);
    },
  );
  it("alerts the retained start month after rollover and restart with an unchanged budget", async () => {
    const directory = await home();
    let now = Date.UTC(2026, 11, 31, 23, 59, 59);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.setBudget({ amountUsd: 100, thresholds: [100] });
    await ledger.begin({ invocationId: "dec", agentId: "agent", provider: "codex" });
    now = Date.UTC(2027, 0, 1);
    const restarted = new InvocationLedger(directory, () => now);
    await restarted.finish("dec", "completed", { totalCostUsd: 100 });
    const [alert] = await restarted.getBudgetAlerts();
    expect(alert).toMatchObject({
      period: "2026-12",
      threshold: 100,
      amountUsd: 100,
      actualCostUsd: 100,
      createdAt: now,
    });
    expect((await restarted.getBudget()).actualCostUsd).toBe(0);
    expect((await restarted.getBudget()).monthlyAggregates[0]?.actualCostUsd).toBe(100);
    expect(await restarted.claimBudgetAlert(alert!.id)).not.toBeNull();
    const again = new InvocationLedger(directory, () => now);
    expect(await again.claimBudgetAlert(alert!.id)).toBeNull();
    await again.finish("dec", "failed", { totalCostUsd: 200 });
    await again.update("dec", { usage: { totalCostUsd: 100 } });
    expect(await again.getBudgetAlerts()).toHaveLength(1);
    expect((await again.getBudgetAlerts())[0]?.status).toBe("unknown");
  });
  it.each(["replace", "clear"] as const)(
    "keeps the historical policy when the new month budget is %s",
    async (change) => {
      const directory = await home();
      let now = Date.UTC(2026, 11, 31);
      const ledger = new InvocationLedger(directory, () => now);
      await ledger.setBudget({ amountUsd: 100, thresholds: [100] });
      await ledger.begin({ invocationId: "dec", agentId: "agent", provider: "codex" });
      now = Date.UTC(2027, 0, 1);
      const restarted = new InvocationLedger(directory, () => now);
      if (change === "replace") await restarted.setBudget({ amountUsd: 1, thresholds: [50] });
      else await restarted.clearBudget();
      const again = new InvocationLedger(directory, () => now);
      await again.finish("dec", "completed", { totalCostUsd: 100 });
      expect(
        (await again.getBudgetAlerts()).map(({ period, threshold, amountUsd }) => ({
          period,
          threshold,
          amountUsd,
        })),
      ).toEqual([{ period: "2026-12", threshold: 100, amountUsd: 100 }]);
      await again.begin({ invocationId: "jan", agentId: "agent", provider: "codex" });
      await again.finish("jan", "completed", { totalCostUsd: 1 });
      expect(
        (await again.getBudgetAlerts()).map(({ period, threshold }) => [period, threshold]),
      ).toEqual(
        change === "replace"
          ? [
              ["2026-12", 100],
              ["2027-01", 50],
            ]
          : [["2026-12", 100]],
      );
      expect((await again.getBudget()).config).toEqual(
        change === "replace" ? { amountUsd: 1, thresholds: [50] } : null,
      );
    },
  );
  it("snapshots the last current-month configuration before rollover", async () => {
    const directory = await home();
    let now = Date.UTC(2026, 11, 31);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.setBudget({ amountUsd: 100, thresholds: [100] });
    await ledger.begin({ invocationId: "dec", agentId: "agent", provider: "codex" });
    await ledger.setBudget({ amountUsd: 200, thresholds: [50] });
    now = Date.UTC(2027, 0, 1);
    const restarted = new InvocationLedger(directory, () => now);
    await restarted.setBudget({ amountUsd: 1, thresholds: [25] });
    await restarted.finish("dec", "completed", { totalCostUsd: 100 });
    expect(
      (await restarted.getBudgetAlerts()).map(({ period, threshold, amountUsd }) => ({
        period,
        threshold,
        amountUsd,
      })),
    ).toEqual([{ period: "2026-12", threshold: 50, amountUsd: 200 }]);
  });
  it.each(["unset", "cleared"] as const)(
    "does not apply a new budget retroactively to a historically %s month",
    async (policy) => {
      const directory = await home();
      let now = Date.UTC(2026, 11, 31);
      const ledger = new InvocationLedger(directory, () => now);
      if (policy === "cleared") await ledger.setBudget({ amountUsd: 100, thresholds: [100] });
      await ledger.begin({ invocationId: "dec", agentId: "agent", provider: "codex" });
      if (policy === "cleared") await ledger.clearBudget();
      now = Date.UTC(2027, 0, 1);
      const restarted = new InvocationLedger(directory, () => now);
      await restarted.setBudget({ amountUsd: 1, thresholds: [100] });
      await restarted.finish("dec", "completed", { totalCostUsd: 100 });
      expect(await restarted.getBudgetAlerts()).toEqual([]);
      await restarted.begin({ invocationId: "jan", agentId: "agent", provider: "codex" });
      await restarted.finish("jan", "completed", { totalCostUsd: 1 });
      expect((await restarted.getBudgetAlerts()).map((alert) => alert.period)).toEqual(["2027-01"]);
    },
  );
  it.each(["current", "historical"] as const)(
    "loads legacy state with an unknown %s policy without inventing historical configuration",
    async (period) => {
      const directory = await home();
      let now = Date.UTC(2026, 11, 31);
      const ledger = new InvocationLedger(directory, () => now);
      await ledger.setBudget({ amountUsd: 100, thresholds: [100] });
      await ledger.begin({ invocationId: "dec", agentId: "agent", provider: "codex" });
      const file = join(directory, "usage", "invocations.json");
      const legacy = JSON.parse(await readFile(file, "utf8"));
      for (const month of legacy.monthlyAggregates) delete month.budgetPolicy;
      await writeFile(file, JSON.stringify(legacy));
      if (period === "historical") now = Date.UTC(2027, 0, 1);
      const restarted = new InvocationLedger(directory, () => now);
      await restarted.finish("dec", "completed", { totalCostUsd: 100 });
      expect((await restarted.getBudgetAlerts()).map((alert) => alert.period)).toEqual(
        period === "current" ? ["2026-12"] : [],
      );
      expect((await restarted.getBudget()).monthlyAggregates[0]?.actualCostUsd).toBe(100);
    },
  );
  it("bounds policy snapshots with the 24 retained periods and does not resurrect expired policies", async () => {
    const directory = await home();
    let now = Date.UTC(2024, 0, 1);
    const ledger = new InvocationLedger(directory, () => now);
    const policy = { amountUsd: 100, thresholds: [100] };
    await ledger.setBudget(policy);
    await ledger.begin({ invocationId: "expired", agentId: "agent", provider: "codex" });
    for (let month = 1; month < 26; month++) {
      now = Date.UTC(2024, month, 1);
      await ledger.getBudget();
    }
    const restarted = new InvocationLedger(directory, () => now);
    await restarted.finish("expired", "completed", { totalCostUsd: 100 });
    const disk = JSON.parse(await readFile(join(directory, "usage", "invocations.json"), "utf8"));
    expect(disk.monthlyAggregates).toHaveLength(24);
    expect(disk.monthlyAggregates[0].period).toBe("2024-03");
    expect(
      disk.monthlyAggregates.map((month: { budgetPolicy: unknown }) => month.budgetPolicy),
    ).toEqual(Array.from({ length: 24 }, () => policy));
    expect(await restarted.getBudgetAlerts()).toEqual([]);
  });
  it.each([
    { name: "integer equality", cost: 29, amount: 100, threshold: 29, crossed: true },
    {
      name: "one representable step below",
      cost: 28.999999999999996,
      amount: 100,
      threshold: 29,
      crossed: false,
    },
    { name: "just below", cost: 29 - 1e-10, amount: 100, threshold: 29, crossed: false },
    { name: "decimal equality", cost: 0.29, amount: 1, threshold: 29, crossed: true },
    { name: "decimal below", cost: 0.2899999999999999, amount: 1, threshold: 29, crossed: false },
    {
      name: "subnormal equality",
      cost: Number.MIN_VALUE,
      amount: 100,
      threshold: Number.MIN_VALUE,
      crossed: true,
    },
    {
      name: "subnormal below",
      cost: Number.MIN_VALUE,
      amount: 101,
      threshold: Number.MIN_VALUE,
      crossed: false,
    },
    {
      name: "zero below subnormal",
      cost: 0,
      amount: Number.MIN_VALUE,
      threshold: Number.MIN_VALUE,
      crossed: false,
    },
    {
      name: "large equality",
      cost: Number.MAX_VALUE,
      amount: Number.MAX_VALUE,
      threshold: 100,
      crossed: true,
    },
    {
      name: "overflowing cross-products below",
      cost: 1e308,
      amount: 1e308,
      threshold: 101,
      crossed: false,
    },
    {
      name: "overflowing ratio above",
      cost: 1e308,
      amount: 1e-308,
      threshold: Number.MAX_VALUE,
      crossed: true,
    },
  ])(
    "compares thresholds without epsilon or overflow: $name",
    async ({ cost, amount, threshold, crossed }) => {
      const directory = await home();
      const now = Date.UTC(2026, 11, 2);
      const ledger = new InvocationLedger(directory, () => now);
      await ledger.setBudget({ amountUsd: amount, thresholds: [threshold] });
      await ledger.begin({ invocationId: "cost", agentId: "agent", provider: "codex" });
      await ledger.finish("cost", "completed", { totalCostUsd: cost });
      expect((await ledger.getBudgetAlerts()).map((alert) => alert.threshold)).toEqual(
        crossed ? [threshold] : [],
      );
      await new InvocationLedger(directory, () => now).update("cost", {
        usage: { totalCostUsd: cost },
      });
      expect(await ledger.getBudgetAlerts()).toHaveLength(crossed ? 1 : 0);
    },
  );
  it("persists cost coverage by contribution delta through corrections, duplicates and restart", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 1);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.begin({ invocationId: "a", agentId: "agent", provider: "codex" });
    const unknown = { pricedRows: 0, unpricedRows: 0, unknownRows: 1, complete: true };
    expect((await ledger.getBudget()).monthlyAggregates[0]?.costCoverage).toEqual(unknown);
    await ledger.finish("a", "completed");
    await ledger.finish("a", "completed", { totalCostUsd: 99 });
    expect((await ledger.getBudget()).coverage).toMatchObject({
      pricedRows: 0,
      unpricedRows: 0,
      unknownRows: 1,
      costCoverageComplete: true,
    });
    const restarted = new InvocationLedger(directory, () => now);
    await restarted.update("a", { usage: { totalCostUsd: 0 } });
    await restarted.update("a", { usage: { totalCostUsd: 0 } });
    expect((await restarted.getBudget()).monthlyAggregates[0]?.costCoverage).toEqual({
      pricedRows: 1,
      unpricedRows: 0,
      unknownRows: 0,
      complete: true,
    });
    await restarted.update("a", { usage: { totalCostUsd: 3 } });
    await restarted.update("a", { usage: { inputTokens: 1 } });
    await restarted.update("a", { usage: { inputTokens: 1 } });
    expect((await restarted.getBudget()).actualCostUsd).toBe(0);
    expect((await restarted.getBudget()).monthlyAggregates[0]?.costCoverage).toEqual({
      pricedRows: 0,
      unpricedRows: 1,
      unknownRows: 0,
      complete: true,
    });
    await restarted.update("a", { usage: { totalCostUsd: 4 } });
    await restarted.begin({ invocationId: "b", agentId: "agent", provider: "codex" });
    await restarted.releaseAdmission("b");
    await restarted.setLimit({ scope: "agent", subject: "agent", maxCalls: 0, windowMs: 1000 });
    await expect(
      restarted.begin({ invocationId: "rejected", agentId: "agent", provider: "codex" }),
    ).rejects.toBeInstanceOf(InvocationLimitError);
    const disk = JSON.parse(await readFile(join(directory, "usage", "invocations.json"), "utf8"));
    expect(disk.monthlyAggregates[0]).toMatchObject({
      actualCostUsd: 4,
      costCoverage: { pricedRows: 1, unpricedRows: 0, unknownRows: 1, complete: true },
    });
    expect(
      disk.rows.map((row: { accountedContribution: unknown }) => row.accountedContribution),
    ).toEqual([
      { period: "2026-12", totalCostUsd: 4, costCoverage: "priced" },
      { period: "2026-12", totalCostUsd: 0, costCoverage: "unknown" },
      { period: "2026-12", totalCostUsd: 0, costCoverage: "excluded" },
    ]);
    expect(
      (await new InvocationLedger(directory, () => now).getBudget()).monthlyAggregates,
    ).toEqual(disk.monthlyAggregates);
  });
  it("keeps cost coverage in the UTC start month during late price corrections", async () => {
    const directory = await home();
    let now = Date.UTC(2026, 11, 31, 23, 59, 59);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.begin({ invocationId: "dec", agentId: "agent", provider: "codex" });
    expect((await ledger.getBudget()).coverage.unknownRows).toBe(1);
    now = Date.UTC(2027, 0, 1);
    await ledger.finish("dec", "completed", { totalCostUsd: 2 });
    await ledger.begin({ invocationId: "jan", agentId: "agent", provider: "codex" });
    await ledger.finish("jan", "failed", { outputTokens: 1 });
    const restarted = new InvocationLedger(directory, () => now);
    await restarted.update("dec", { usage: { outputTokens: 2 } });
    await restarted.update("dec", { usage: { outputTokens: 2 } });
    const view = await restarted.getBudget();
    expect(view.actualCostUsd).toBe(0);
    expect(view.monthlyAggregates.map((month) => [month.period, month.costCoverage])).toEqual([
      ["2026-12", { pricedRows: 0, unpricedRows: 1, unknownRows: 0, complete: false }],
      ["2027-01", { pricedRows: 0, unpricedRows: 1, unknownRows: 0, complete: true }],
    ]);
    await restarted.update("dec", { usage: { totalCostUsd: 5 } });
    expect((await restarted.getBudget()).monthlyAggregates[0]).toMatchObject({
      actualCostUsd: 5,
      costCoverage: { pricedRows: 1, unpricedRows: 0, unknownRows: 0, complete: false },
    });
  });
  it.each(["all", "aggregate", "row"] as const)(
    "marks missing legacy %s cost coverage metadata incomplete without recharging costs",
    async (missing) => {
      const directory = await home();
      const now = Date.UTC(2026, 11, 2);
      const ledger = new InvocationLedger(directory, () => now);
      const file = join(directory, "usage", "invocations.json");
      const coverage = { pricedRows: 2, unpricedRows: 0, unknownRows: 0, complete: true };
      await writeFile(
        file,
        JSON.stringify({
          version: 1,
          limits: [],
          counters: [],
          retention: { evictedRows: 1 },
          costTracking: {
            startedAt: Date.UTC(2026, 11, 1),
            retainedFrom: now - 1000,
            completeSince: Date.UTC(2026, 11, 1),
            latestPeriod: "2026-12",
          },
          monthlyAggregates: [
            {
              period: "2026-12",
              actualCostUsd: 12,
              historicalCoverageComplete: true,
              ...(missing === "row" ? { costCoverage: coverage } : {}),
            },
          ],
          rows: [
            {
              invocationId: "old",
              agentId: "agent",
              provider: "codex",
              startedAt: now - 1000,
              status: "completed",
              usage: { totalCostUsd: 2 },
              ...(missing === "all"
                ? {}
                : {
                    accountedContribution: {
                      period: "2026-12",
                      totalCostUsd: 2,
                      ...(missing === "aggregate" ? { costCoverage: "priced" } : {}),
                    },
                  }),
            },
          ],
        }),
      );
      expect((await ledger.getBudget()).coverage).toMatchObject({
        pricedRows: 1,
        unpricedRows: 0,
        unknownRows: 0,
        costCoverageComplete: false,
      });
      expect((await ledger.getBudget()).actualCostUsd).toBe(12);
      await ledger.update("old", { usage: { totalCostUsd: 3 } });
      await ledger.update("old", { usage: { totalCostUsd: 3 } });
      expect((await ledger.getBudget()).actualCostUsd).toBe(13);
      const restarted = new InvocationLedger(directory, () => now);
      await restarted.update("old", { usage: { outputTokens: 2 } });
      await restarted.update("old", { usage: { outputTokens: 2 } });
      expect((await restarted.getBudget()).actualCostUsd).toBe(10);
      expect((await restarted.getBudget()).coverage).toMatchObject({
        pricedRows: 0,
        unpricedRows: 1,
        unknownRows: 0,
        costCoverageComplete: false,
      });
    },
  );
  it("retains priced, unpriced and unknown monthly coverage after 5000-row eviction and restart", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 1);
    const ledger = new InvocationLedger(directory, () => now);
    const file = join(directory, "usage", "invocations.json");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        limits: [],
        counters: [],
        retention: { evictedRows: 0 },
        rows: Array.from({ length: 5000 }, (_, index) => ({
          invocationId: `old-${index}`,
          agentId: "agent",
          provider: "codex",
          startedAt: now,
          status: "completed",
          ...(index === 1 ? { usage: { inputTokens: 1 } } : {}),
          ...(index > 1 ? { usage: { totalCostUsd: 1 } } : {}),
        })),
      }),
    );
    const coverage = { pricedRows: 4998, unpricedRows: 1, unknownRows: 1, complete: true };
    expect((await ledger.getBudget()).monthlyAggregates[0]?.costCoverage).toEqual(coverage);
    for (let index = 0; index < 3; index++) {
      const id = `new-${index}`;
      await ledger.begin({ invocationId: id, agentId: "agent", provider: "codex" });
      await ledger.finish(id, "completed", { totalCostUsd: 2 });
    }
    const restarted = new InvocationLedger(directory, () => now);
    expect((await restarted.snapshot()).rows).toHaveLength(5000);
    expect((await restarted.snapshot()).rows.some((row) => row.invocationId === "old-0")).toBe(
      false,
    );
    expect((await restarted.getBudget()).monthlyAggregates[0]).toMatchObject({
      actualCostUsd: 5004,
      costCoverage: { ...coverage, pricedRows: 5001 },
    });
    await restarted.update("old-0", { usage: { totalCostUsd: 999 } });
    expect((await restarted.getBudget()).monthlyAggregates[0]?.costCoverage).toEqual({
      ...coverage,
      pricedRows: 5001,
    });
  });
  it("uses one clock sample per atomic operation, including the budget response", async () => {
    let reads = 0;
    const ledger = new InvocationLedger(
      await home(),
      () => Date.UTC(2026, 11, 31, 23, 59, 59, 999) + reads++,
    );
    const view = await ledger.getBudget();
    expect(view.period).toBe("2026-12");
    expect(reads).toBe(1);
    await ledger.setBudget({ amountUsd: 1, thresholds: [100] });
    expect(reads).toBe(2);
    await ledger.begin({ invocationId: "a", agentId: "agent", provider: "codex" });
    expect(reads).toBe(3);
    await ledger.finish("a", "completed", { totalCostUsd: 1 });
    expect(reads).toBe(4);
    expect((await ledger.getBudgetAlerts())[0]?.period).toBe("2027-01");
  });
  it("accounts snapshots by contribution delta and keeps repeated finish terminal", async () => {
    const directory = await home();
    const ledger = new InvocationLedger(directory, () => Date.UTC(2026, 11, 2));
    await ledger.begin({ invocationId: "a", agentId: "agent", provider: "codex" });
    await ledger.update("a", { usage: { totalCostUsd: 5 } });
    await ledger.update("a", { usage: { totalCostUsd: 5 } });
    expect((await ledger.getBudget()).actualCostUsd).toBe(5);
    await ledger.finish("a", "completed", { totalCostUsd: 7 });
    await ledger.finish("a", "failed", { totalCostUsd: 100 });
    expect((await ledger.getBudget()).actualCostUsd).toBe(7);
    await ledger.update("a", { usage: { totalCostUsd: 3 } });
    expect((await ledger.getBudget()).actualCostUsd).toBe(3);
    await ledger.update("a", { usage: { inputTokens: 5 } });
    expect((await ledger.getBudget()).actualCostUsd).toBe(0);
    await ledger.update("a", { usage: { totalCostUsd: 4 } });
    const restarted = new InvocationLedger(directory, () => Date.UTC(2026, 11, 2));
    await restarted.update("a", { usage: { totalCostUsd: 4 } });
    expect((await restarted.getBudget()).actualCostUsd).toBe(4);
    expect((await restarted.snapshot()).rows[0]?.status).toBe("completed");
    expect((await stat(join(directory, "usage", "invocations.json"))).mode & 0o777).toBe(0o600);
  });
  it("leaves fractional totals exactly unchanged on identical usage snapshots", async () => {
    const ledger = new InvocationLedger(await home(), () => Date.UTC(2026, 11, 2));
    for (const [invocationId, totalCostUsd] of [
      ["a", 0.1],
      ["b", 0.2],
    ] as const) {
      await ledger.begin({ invocationId, agentId: "agent", provider: "codex" });
      await ledger.update(invocationId, { usage: { totalCostUsd } });
    }
    const original = (await ledger.getBudget()).actualCostUsd;
    for (let repeat = 0; repeat < 10; repeat++)
      await ledger.update("b", { usage: { totalCostUsd: 0.2 } });
    expect((await ledger.getBudget()).actualCostUsd).toBe(original);
  });
  it("persists threshold intents once per UTC month across reconfiguration, claim and restart", async () => {
    const directory = await home();
    let now = Date.UTC(2026, 11, 31, 23, 59, 59);
    const ledger = new InvocationLedger(directory, () => now);
    expect((await ledger.getBudget()).config).toBeNull();
    await ledger.setBudget({ amountUsd: 10, thresholds: [100, 50] });
    expect((await ledger.getBudget()).config).toEqual({ amountUsd: 10, thresholds: [50, 100] });
    await ledger.begin({ invocationId: "dec", agentId: "agent", provider: "codex" });
    await ledger.update("dec", { usage: { totalCostUsd: 6 } });
    const [first] = await ledger.getBudgetAlerts();
    expect(first).toMatchObject({
      period: "2026-12",
      threshold: 50,
      amountUsd: 10,
      actualCostUsd: 6,
      status: "pending",
      createdAt: now,
    });
    expect(first?.id).toEqual(expect.any(String));
    const disk = JSON.parse(await readFile(join(directory, "usage", "invocations.json"), "utf8"));
    expect(disk.budgetAlerts[0]).toEqual(first);
    const restarted = new InvocationLedger(directory, () => now);
    const claims = await Promise.all(
      [ledger, restarted].map((store) => store.claimBudgetAlert(first!.id)),
    );
    expect(claims.filter((claim) => claim !== null)).toHaveLength(1);
    expect((await restarted.getBudgetAlerts())[0]?.status).toBe("unknown");
    expect(await restarted.claimBudgetAlert(first!.id)).toBeNull();
    await restarted.markBudgetAlertPresented(first!.id);
    expect((await ledger.getBudgetAlerts())[0]?.status).toBe("presented");
    await ledger.clearBudget();
    expect((await ledger.getBudget()).config).toBeNull();
    await restarted.setBudget({ amountUsd: 4, thresholds: [50, 100] });
    expect(
      (await restarted.getBudgetAlerts()).map((alert) => [alert.threshold, alert.status]),
    ).toEqual([
      [50, "presented"],
      [100, "pending"],
    ]);
    await restarted.markBudgetAlertUnknown((await restarted.getBudgetAlerts())[1]!.id);
    await restarted.update("dec", { usage: { totalCostUsd: 1 } });
    await restarted.update("dec", { usage: { totalCostUsd: 8 } });
    expect(await restarted.getBudgetAlerts()).toHaveLength(2);
    now = Date.UTC(2027, 0, 1);
    expect((await restarted.getBudget()).actualCostUsd).toBe(0);
    // An invocation crossing midnight retains its start-month contribution.
    await restarted.finish("dec", "completed", { totalCostUsd: 9 });
    expect((await restarted.getBudget()).actualCostUsd).toBe(0);
    expect(
      (await restarted.getBudget()).monthlyAggregates.find((month) => month.period === "2026-12")
        ?.actualCostUsd,
    ).toBe(9);
    await restarted.begin({ invocationId: "jan", agentId: "agent", provider: "codex" });
    await restarted.finish("jan", "failed", { totalCostUsd: 4 });
    expect(
      (await restarted.getBudgetAlerts()).map((alert) => [alert.period, alert.threshold]),
    ).toEqual([
      ["2026-12", 50],
      ["2026-12", 100],
      ["2027-01", 50],
      ["2027-01", 100],
    ]);
    const again = new InvocationLedger(directory, () => now);
    await again.setBudget({ amountUsd: 4, thresholds: [100, 50] });
    expect(await again.getBudgetAlerts()).toHaveLength(4);
    expect(await again.claimBudgetAlert("missing")).toBeNull();
    await expect(again.markBudgetAlertPresented("missing")).rejects.toThrow("Unknown budget alert");
  });
  it("expires pending intents before a direct claim and retains threshold tombstones", async () => {
    const directory = await home();
    let now = Date.UTC(2026, 11, 1);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.setBudget({ amountUsd: 1, thresholds: [100] });
    await ledger.begin({ invocationId: "a", agentId: "agent", provider: "codex" });
    await ledger.finish("a", "completed", { totalCostUsd: 1 });
    const alert = (await ledger.getBudgetAlerts())[0]!;
    now += BUDGET_ALERT_TTL_MS;
    expect(await ledger.claimBudgetAlert(alert.id)).toBeNull();
    expect(await ledger.getBudgetAlerts()).toEqual([]);
    now = Date.UTC(2026, 11, 1);
    await new InvocationLedger(directory, () => now).setBudget({ amountUsd: 1, thresholds: [100] });
    expect(await ledger.getBudgetAlerts()).toEqual([]);
  });
  it("bootstraps a full old ledger once, keeps evicted costs and serializes independent stores", async () => {
    const directory = await home();
    const now = Date.UTC(2026, 11, 2);
    const ledger = new InvocationLedger(directory, () => now);
    const file = join(directory, "usage", "invocations.json");
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        limits: [],
        counters: [],
        rows: Array.from({ length: 5000 }, (_, index) => ({
          invocationId: `old-${index}`,
          agentId: "agent",
          provider: "codex",
          startedAt: index === 0 ? Date.UTC(2026, 10, 30) : now - 1000,
          status: "completed",
          usage: { totalCostUsd: 1 },
        })),
      }),
    );
    expect((await ledger.snapshot()).version).toBe(1);
    const views = await Promise.all(
      Array.from({ length: 4 }, () => new InvocationLedger(directory, () => now).getBudget()),
    );
    expect(views.map((view) => view.actualCostUsd)).toEqual([4999, 4999, 4999, 4999]);
    expect(
      views[0]?.monthlyAggregates.map((month) => [
        month.period,
        month.actualCostUsd,
        month.historicalCoverageComplete,
      ]),
    ).toEqual([
      ["2026-11", 1, false],
      ["2026-12", 4999, false],
    ]);
    expect(views[0]?.coverage).toEqual({
      trackingStartedAt: now,
      retainedFrom: Date.UTC(2026, 10, 30),
      historicalCoverageComplete: false,
      pricedRows: 4999,
      unpricedRows: 0,
      unknownRows: 0,
      costCoverageComplete: false,
    });
    await ledger.setBudget({ amountUsd: 10_000, thresholds: [50] });
    const stores = Array.from({ length: 8 }, () => new InvocationLedger(directory, () => now));
    await Promise.all(
      stores.map(async (store, index) => {
        const id = `new-${index}`;
        await store.begin({ invocationId: id, agentId: "agent", provider: "claude" });
        await store.update(id, { usage: { totalCostUsd: 2 } });
        await store.finish(id, "completed", { totalCostUsd: 3 });
        await store.finish(id, "completed", { totalCostUsd: 3 });
      }),
    );
    const restarted = new InvocationLedger(directory, () => now);
    expect((await restarted.getBudget()).actualCostUsd).toBe(5023);
    expect((await restarted.getBudget()).coverage).toMatchObject({
      pricedRows: 5007,
      unpricedRows: 0,
      unknownRows: 0,
      costCoverageComplete: false,
    });
    expect((await restarted.getBudget()).monthlyAggregates[0]?.actualCostUsd).toBe(1);
    expect(await restarted.getBudgetAlerts()).toHaveLength(1);
    const snapshot = await restarted.snapshot();
    expect(snapshot.rows).toHaveLength(5000);
    expect(snapshot.rows.some((row) => row.invocationId === "old-0")).toBe(false);
    const report = await restarted.report({
      from: Date.UTC(2026, 10, 1),
      to: Date.UTC(2027, 0, 1),
    });
    expect(report.totals.totalCostUsd).toBe(5016);
    expect(report.retention).toEqual({
      rowLimit: 5000,
      retainedRows: 5000,
      retainedFrom: now - 1000,
      evictedRows: null,
      historicalCoverageComplete: false,
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
  it("keeps only 24 UTC aggregates and does not resurrect an expired period on late updates", async () => {
    const directory = await home();
    let now = Date.UTC(2024, 0, 1);
    const ledger = new InvocationLedger(directory, () => now);
    for (let month = 0; month < 26; month++) {
      now = Date.UTC(2024, month, 1);
      await ledger.begin({ invocationId: `m-${month}`, agentId: "agent", provider: "codex" });
      await ledger.finish(`m-${month}`, "completed", { totalCostUsd: month + 1 });
    }
    const view = await new InvocationLedger(directory, () => now).getBudget();
    expect(view.monthlyAggregates).toHaveLength(24);
    expect(view.monthlyAggregates[0]?.period).toBe("2024-03");
    expect(view.actualCostUsd).toBe(26);
    expect(view.coverage.historicalCoverageComplete).toBe(true);
    await ledger.update("m-0", { usage: { totalCostUsd: 100 } });
    expect((await ledger.getBudget()).monthlyAggregates).toEqual(view.monthlyAggregates);
  });
  it("bounds alert history while retaining deduplication for reconfigured thresholds", async () => {
    const directory = await home();
    const ledger = new InvocationLedger(directory, () => Date.UTC(2026, 11, 2));
    await ledger.begin({ invocationId: "a", agentId: "agent", provider: "codex" });
    await ledger.finish("a", "completed", { totalCostUsd: 10 });
    for (let batch = 0; batch < 25; batch++)
      await ledger.setBudget({
        amountUsd: 1,
        thresholds: Array.from({ length: 16 }, (_, i) => batch * 16 + i + 1),
      });
    expect(await ledger.getBudgetAlerts()).toHaveLength(BUDGET_ALERT_LIMIT);
    await new InvocationLedger(directory, () => Date.UTC(2026, 11, 2)).setBudget({
      amountUsd: 1,
      thresholds: [1],
    });
    const alerts = await ledger.getBudgetAlerts();
    expect(alerts).toHaveLength(BUDGET_ALERT_LIMIT);
    expect(alerts.some((alert) => alert.threshold === 1)).toBe(false);
  });
  it("rejects excess decimal threshold generations only at configuration and still accounts usage", async () => {
    const directory = await home();
    let now = Date.UTC(2026, 11, 2);
    const ledger = new InvocationLedger(directory, () => now);
    await ledger.begin({ invocationId: "a", agentId: "agent", provider: "codex" });
    await ledger.finish("a", "completed", { totalCostUsd: 10 });
    for (let batch = 0; batch < BUDGET_THRESHOLD_HISTORY_LIMIT / 16; batch++)
      await ledger.setBudget({
        amountUsd: 1,
        thresholds: Array.from({ length: 16 }, (_, i) => (batch * 16 + i + 1) / 1000),
      });
    const file = join(directory, "usage", "invocations.json");
    const before = await readFile(file, "utf8");
    const restarted = new InvocationLedger(directory, () => now);
    // Reserve space for incoming thresholds even when they have not crossed yet.
    await expect(
      restarted.setBudget({ amountUsd: 1, thresholds: [0.001, 100_000] }),
    ).rejects.toThrow("threshold history limit");
    expect(await readFile(file, "utf8")).toBe(before);
    await restarted.clearBudget();
    await restarted.setBudget({ amountUsd: 1, thresholds: [0.001] });
    expect(await restarted.getBudgetAlerts()).toHaveLength(BUDGET_ALERT_LIMIT);
    expect((await restarted.getBudgetAlerts()).some((alert) => alert.threshold === 0.001)).toBe(
      false,
    );
    await restarted.begin({ invocationId: "b", agentId: "agent", provider: "codex" });
    await restarted.update("b", { usage: { totalCostUsd: 2 } });
    await restarted.finish("b", "completed", { totalCostUsd: 3 });
    expect((await restarted.getBudget()).actualCostUsd).toBe(13);
    expect((await restarted.getBudget()).monthlyAggregates[0]?.crossedThresholds).toHaveLength(
      BUDGET_THRESHOLD_HISTORY_LIMIT,
    );
    now = Date.UTC(2027, 0, 1);
    await restarted.setBudget({ amountUsd: 1, thresholds: [100_000] });
    expect((await restarted.getBudget()).config?.thresholds).toEqual([100_000]);
  });
  it.each([
    { amountUsd: 0, thresholds: [50] },
    { amountUsd: -1, thresholds: [50] },
    { amountUsd: Number.POSITIVE_INFINITY, thresholds: [50] },
    { amountUsd: 1, thresholds: [0] },
    { amountUsd: 1, thresholds: [-50] },
    { amountUsd: 1, thresholds: [Number.NaN] },
    { amountUsd: 1, thresholds: [50, 50] },
    { amountUsd: 1, thresholds: Array.from({ length: 17 }, (_, i) => i + 1) },
  ])("rejects invalid positive USD budget/threshold configuration: %j", async (config) => {
    const ledger = new InvocationLedger(await home());
    expect(() => ledger.setBudget(config)).toThrow();
    expect((await ledger.getBudget()).config).toBeNull();
  });
});
