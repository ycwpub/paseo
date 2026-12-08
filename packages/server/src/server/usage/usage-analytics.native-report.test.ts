import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { InvocationLedger } from "./invocation-ledger.js";
import type { NativeUsageObservation } from "./native-usage-sample.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

it("projects exact known costs and persisted provenance without counting unknown ACP tokens", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-u2b-report-"));
  homes.push(home);
  const ledger = new InvocationLedger(home, () => 1000);
  const observation = (
    source: string,
    field: NativeUsageObservation["field"],
    value: number,
    extra: Partial<NativeUsageObservation> = {},
  ): NativeUsageObservation => ({
    source,
    field,
    value,
    basis: "delta",
    coverage: "complete",
    scopeId: source,
    generation: { id: "gen", ordinal: 0 },
    sequence: 1,
    ...extra,
  });
  for (const [id, amount, kind] of [
    ["a", 0.1, "billed"],
    ["b", 0.2, "provider-estimate"],
  ] as const) {
    await ledger.begin({ invocationId: id, agentId: "agent", provider: "p", sessionId: id });
    await ledger.update(id, { turnId: id });
    await ledger.recordSample(id, {
      turnId: id,
      observations: [
        observation(id, "inputTokens", 10, { coverage: "main-loop" }),
        observation(id, "totalCostUsd", amount, {
          pricing: { kind, currency: "USD", pricingSource: "list" },
        }),
      ],
    });
  }
  await ledger.begin({ invocationId: "unknown", agentId: "other", provider: "acp" });
  await ledger.update("unknown", { turnId: "unknown" });
  await ledger.recordSample("unknown", {
    turnId: "unknown",
    observations: [
      observation("acp.raw", "inputTokens", 999, { basis: "unknown", coverage: "unknown" }),
      observation("unknown-price", "totalCostUsd", 4, {
        pricing: { kind: "provider-estimate", currency: "USD", pricingSource: "unknown" },
      }),
    ],
    auxiliaryObservations: [
      {
        ...observation("acp.raw", "outputTokens", 888, { basis: "unknown", coverage: "unknown" }),
        field: "reasoningOutputTokens",
      },
    ],
  });
  const report = await new InvocationLedger(home, () => 1000).report({
    from: 1000,
    to: 1001,
    groupBy: ["provider"],
  });
  expect(report.totals.totalCostUsd).toBe(0.3);
  expect(report.totals).toMatchObject({
    inputTokens: 20,
    billedCostUsd: 0.1,
    providerEstimatedCostUsd: 0.2,
    unknownPricingCostUsd: 4,
    unclassifiedCostUsd: 0,
    coverage: {
      nativeRows: 3,
      partialKnownRows: 2,
      mainLoopRows: 2,
      unknownPrefixRows: 1,
      scopeUnknownRows: 1,
      auxiliaryRows: 1,
      unknownPricingRows: 1,
      missingModelRows: 3,
      missingSessionRows: 1,
      contextWindowTokensIncluded: false,
      contextExclusionEvidence: "not-recorded",
    },
  });
  expect(report.totals.coverage).toMatchObject({
    nativeSources: expect.arrayContaining([
      expect.objectContaining({ source: "acp.raw", observations: 2 }),
    ]),
    provenance: expect.arrayContaining([
      expect.objectContaining({ source: "acp.raw", field: "inputTokens", observed: 0 }),
      expect.objectContaining({
        source: "b",
        field: "totalCostUsd",
        pricingKind: "provider-estimate",
      }),
    ]),
  });
  expect((await ledger.getBudget()).actualCostUsd).toBe(0.3);
});

it("reports both retained pricing provenances when one source changes pricing", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-mixed-price-report-"));
  homes.push(home);
  const ledger = new InvocationLedger(home, () => 1000);
  await ledger.begin({ invocationId: "mixed", agentId: "a", provider: "p" });
  await ledger.update("mixed", { turnId: "t" });
  for (const [sequence, kind, value] of [
    [1, "provider-estimate", 0.1],
    [2, "billed", 0.2],
  ] as const) {
    await ledger.recordSample("mixed", {
      turnId: "t",
      observations: [
        {
          source: "same-source",
          field: "totalCostUsd",
          value,
          sequence,
          basis: "delta",
          coverage: "complete",
          scopeId: "t",
          generation: { id: "g", ordinal: 0 },
          pricing: { kind, pricingSource: "managed", currency: "USD" },
        },
      ],
    });
  }
  const report = await ledger.report({ from: 0, to: 1001 });
  expect(report.totals.totalCostUsd).toBe(0.3);
  expect(report.totals.coverage.provenance).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ pricingKind: "provider-estimate", pricingSource: "managed" }),
      expect.objectContaining({ pricingKind: "billed", pricingSource: "managed" }),
    ]),
  );
});

it("keeps date/filter/ranking UTC semantics and reports partial fields plus unknown currency", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-coverage-report-"));
  homes.push(home);
  let now = Date.UTC(2026, 11, 1, 23, 59, 59);
  const start = now;
  const ledger = new InvocationLedger(home, () => now);
  for (const [id, sessionId, input, currency] of [
    ["first", "s-a", 10, "EUR"],
    ["second", "s-b", 20, "USD"],
    ["excluded", "s-z", 99, "USD"],
  ] as const) {
    await ledger.begin({
      invocationId: id,
      agentId: "a",
      provider: "p",
      model: "m",
      workspaceId: "w",
      botId: "b",
      userId: "u",
      sessionId,
    });
    await ledger.update(id, { turnId: id });
    await ledger.recordSample(id, {
      turnId: id,
      observations: [
        {
          source: "native.input",
          field: "inputTokens",
          value: input,
          sequence: 1,
          basis: "delta",
          coverage: "complete",
          scopeId: id,
          generation: { id: "g", ordinal: 0 },
        },
        {
          source: "native.price",
          field: "totalCostUsd",
          value: 1,
          sequence: 1,
          basis: "delta",
          coverage: "complete",
          scopeId: id,
          generation: { id: "g", ordinal: 0 },
          pricing: { kind: "billed", pricingSource: "contract", currency },
        },
      ],
    });
    await ledger.finish(id, "completed");
    now += 1000;
  }
  const report = await ledger.report({
    from: start,
    to: start + 2000,
    provider: "p",
    model: "m",
    workspaceId: "w",
    botId: "b",
    userId: "u",
    agentId: "a",
    groupBy: ["provider", "model", "workspaceId", "botId", "userId", "agentId", "sessionId"],
    rankLimit: 1,
    rankBy: "inputTokens",
  });
  expect(report.days.map((day) => [day.day, day.totals.calls])).toEqual([
    ["2026-12-01", 1],
    ["2026-12-02", 1],
  ]);
  expect(report.sessions.map((session) => session.value)).toEqual(["s-b"]);
  expect(report.totals).toMatchObject({
    calls: 2,
    inputTokens: 30,
    totalCostUsd: 1,
    coverage: {
      partialKnownRows: 2,
      unknownCurrencyRows: 1,
      inputTokensRows: 2,
      outputTokensRows: 0,
    },
  });
  expect((await ledger.report({ from: start, to: now, sessionId: "s-a" })).totals.calls).toBe(1);
  expect((await ledger.getBudget()).actualCostUsd).toBe(2);
});
