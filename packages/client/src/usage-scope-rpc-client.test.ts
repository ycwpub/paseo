import { expect, it, vi } from "vitest";
import { UsageScopeRpcClient } from "./usage-scope-rpc-client.js";
import type { UsageScopeReport } from "@getpaseo/protocol/usage/usage-scope-messages";

it("gates unsupported hosts before sending and rejects ambiguous task IDs before transport", async () => {
  const send = vi.fn();
  const unsupported = new UsageScopeRpcClient(send, () => false);
  await expect(unsupported.queryUsageScopes({ from: 0, to: 10, scope: "project" })).rejects.toThrow(
    "升级",
  );
  const supported = new UsageScopeRpcClient(send, () => true);
  await expect(
    supported.queryUsageScopes({ from: 0, to: 10, scope: "task", taskId: "same-id" }),
  ).rejects.toThrow();
  await expect(
    supported.queryUsageScopes({ from: 0, to: 10, scope: "task" }, { timeout: -1 }),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
it("rejects a response for another request before accepting its report", async () => {
  const report: UsageScopeReport = {
    source: "invocation-ledger-attempts",
    from: 0,
    to: 10,
    scope: "project",
    groups: [],
    objects: { projects: [], bots: [], tasks: [], providers: [], models: [] },
    attribution: { projectUnknownRows: 0, botUnknownRows: 0, taskUnknownRows: 0 },
    retention: {
      rowLimit: 5000,
      retainedRows: 0,
      retainedFrom: null,
      evictedRows: 0,
      historicalCoverageComplete: false,
    },
    totals: {
      calls: 0,
      acceptedCalls: 0,
      statuses: { started: 0, completed: 0, failed: 0, canceled: 0, rejected: 0 },
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      cachedWriteTokens: 0,
      totalCostUsd: 0,
      billedCostUsd: 0,
      providerEstimatedCostUsd: 0,
      unknownPricingCostUsd: 0,
      unclassifiedCostUsd: 0,
      totalTokens: null,
      totalTokensRows: 0,
      coverage: {
        missingUsageRows: 0,
        unpricedRows: 0,
        missingModelRows: 0,
        missingSessionRows: 0,
        inputTokensRows: 0,
        outputTokensRows: 0,
        cachedInputTokensRows: 0,
        cachedWriteTokensRows: 0,
        pricedRows: 0,
        nativeRows: 0,
        partialKnownRows: 0,
        mainLoopRows: 0,
        unknownPrefixRows: 0,
        scopeUnknownRows: 0,
        auxiliaryRows: 0,
        unknownPricingRows: 0,
        unknownCurrencyRows: 0,
        billedRows: 0,
        providerEstimatedRows: 0,
        unclassifiedPriceRows: 0,
        contextWindowTokensIncluded: false,
        contextExcludedRows: 0,
        contextExclusionEvidence: "not-recorded",
        nativeSources: [],
        provenance: [],
      },
    },
  };
  const send = vi.fn(async () => ({ requestId: "different", report }));
  const client = new UsageScopeRpcClient(send, () => true);
  await expect(
    client.queryUsageScopes({ from: 0, to: 10, scope: "project" }, { requestId: "mine" }),
  ).rejects.toThrow("requestId 不匹配");
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: "mine", responseType: "usage.scopes.query.response" }),
  );
  send.mockResolvedValueOnce({ requestId: "mine", report });
  await expect(
    client.queryUsageScopes({ from: 0, to: 10, scope: "project" }, { requestId: "mine" }),
  ).resolves.toEqual({ requestId: "mine", report });
});
