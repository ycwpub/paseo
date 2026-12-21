import type { AggregatorRunnerHealthState } from "../model-aggregator/service.js";

export interface AggregatorRestartUpgradeResult {
  checked: boolean;
  upgraded: boolean;
  state?: AggregatorRunnerHealthState;
}

export interface AggregatorRestartWindow extends AggregatorRestartUpgradeResult {
  startedAt: number;
  endedAt: number;
}

export interface DaemonRestartFlowLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
}

export interface DaemonRestartFlowAggregator {
  refreshRuntime(): Promise<void>;
  checkVersionAndUpgradeOnRestart(): Promise<AggregatorRestartUpgradeResult>;
  startCodexCatalogSync(): void;
}

/**
 * Daemon restart step 2: check whether the model aggregator runner matches this
 * installation and upgrade/restart it before any interrupted task resumes.
 * Never rejects so a broken aggregator cannot block daemon startup.
 */
export async function checkAndUpgradeModelAggregatorOnRestart(input: {
  aggregator: DaemonRestartFlowAggregator;
  logger: DaemonRestartFlowLogger;
}): Promise<AggregatorRestartWindow> {
  const startedAt = Date.now();
  let checked = false;
  let upgraded = false;
  let state: AggregatorRunnerHealthState | undefined;
  try {
    await input.aggregator.refreshRuntime();
  } catch (error) {
    input.logger.warn({ err: error }, "Failed to initialize model aggregator runtime extras");
  }
  try {
    const result = await input.aggregator.checkVersionAndUpgradeOnRestart();
    checked = result.checked;
    upgraded = result.upgraded;
    state = result.state;
    if (upgraded) {
      input.logger.info({ state }, "Upgraded model aggregator runner after daemon restart");
    }
  } catch (error) {
    input.logger.warn({ err: error }, "Failed to reconcile model aggregator runner");
  } finally {
    input.aggregator.startCodexCatalogSync();
  }
  return {
    checked,
    upgraded,
    ...(state ? { state } : {}),
    startedAt,
    endedAt: Date.now(),
  };
}
