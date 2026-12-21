import { describe, expect, it, vi } from "vitest";
import {
  checkAndUpgradeModelAggregatorOnRestart,
  type DaemonRestartFlowAggregator,
} from "./daemon-restart-flow.js";

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn() };
}

function makeAggregator(
  overrides: Partial<DaemonRestartFlowAggregator> = {},
): DaemonRestartFlowAggregator {
  return {
    refreshRuntime: vi.fn(async () => undefined),
    checkVersionAndUpgradeOnRestart: vi.fn(async () => ({
      checked: true,
      upgraded: false,
      state: "current" as const,
    })),
    startCodexCatalogSync: vi.fn(),
    ...overrides,
  };
}

describe("checkAndUpgradeModelAggregatorOnRestart", () => {
  it("refreshes runtime before checking the version and starts catalog sync afterwards", async () => {
    const calls: string[] = [];
    const aggregator = makeAggregator({
      refreshRuntime: vi.fn(async () => {
        calls.push("refresh");
      }),
      checkVersionAndUpgradeOnRestart: vi.fn(async () => {
        calls.push("check");
        return { checked: true, upgraded: true, state: "stale-runner" as const };
      }),
      startCodexCatalogSync: vi.fn(() => {
        calls.push("catalog");
      }),
    });
    const logger = makeLogger();

    const result = await checkAndUpgradeModelAggregatorOnRestart({ aggregator, logger });

    expect(calls).toEqual(["refresh", "check", "catalog"]);
    expect(result).toMatchObject({
      checked: true,
      upgraded: true,
      state: "stale-runner",
    });
    expect(result.startedAt).toBeLessThanOrEqual(result.endedAt);
    expect(logger.info).toHaveBeenCalledWith(
      { state: "stale-runner" },
      "Upgraded model aggregator runner after daemon restart",
    );
  });

  it("logs and continues when the version check fails", async () => {
    const error = new Error("health check failed");
    const aggregator = makeAggregator({
      checkVersionAndUpgradeOnRestart: vi.fn(async () => {
        throw error;
      }),
    });
    const logger = makeLogger();

    const result = await checkAndUpgradeModelAggregatorOnRestart({ aggregator, logger });

    expect(result).toMatchObject({ checked: false, upgraded: false });
    expect(result.state).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      { err: error },
      "Failed to reconcile model aggregator runner",
    );
    expect(aggregator.startCodexCatalogSync).toHaveBeenCalledOnce();
  });

  it("keeps running the version check when refreshing runtime fails", async () => {
    const runtimeError = new Error("runtime write failed");
    const aggregator = makeAggregator({
      refreshRuntime: vi.fn(async () => {
        throw runtimeError;
      }),
      checkVersionAndUpgradeOnRestart: vi.fn(async () => ({
        checked: true,
        upgraded: false,
        state: "current" as const,
      })),
    });
    const logger = makeLogger();

    const result = await checkAndUpgradeModelAggregatorOnRestart({ aggregator, logger });

    expect(result).toMatchObject({ checked: true, upgraded: false, state: "current" });
    expect(logger.warn).toHaveBeenCalledWith(
      { err: runtimeError },
      "Failed to initialize model aggregator runtime extras",
    );
    expect(aggregator.checkVersionAndUpgradeOnRestart).toHaveBeenCalledOnce();
  });
});
