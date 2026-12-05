import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHistoryStartPagination,
  isHistoryStartLoadingOperation,
  type HistoryStartPaginationInput,
} from "./history-start-pagination";

const visibleHistoryStart: HistoryStartPaginationInput = {
  distanceFromHistoryStart: 0,
  isUnderfilled: false,
  hasOlderHistory: true,
  isLoadingOlderHistory: false,
  isReady: true,
  progressKey: "epoch-1:20",
};

afterEach(() => vi.useRealTimers());

describe("history start pagination completion regressions", () => {
  it("ends a fast last-page request without requiring a rendered loading flag", async () => {
    let geometry = visibleHistoryStart;
    const controller = createHistoryStartPagination({
      initiallyVisible: true,
      read: () => geometry,
      load: async () => {
        geometry = { ...geometry, hasOlderHistory: false };
        return true;
      },
      changed: vi.fn(),
      scheduleSettle: vi.fn(),
    });
    controller.rearm();
    await Promise.resolve();
    expect(controller.state.status).toBe("dormant");
    expect(isHistoryStartLoadingOperation(controller.state)).toBe(false);
    controller.dispose();
  });

  it("settles a fast page advance without requiring a rendered loading flag", async () => {
    let geometry = visibleHistoryStart;
    const scheduleSettle = vi.fn();
    const controller = createHistoryStartPagination({
      initiallyVisible: true,
      read: () => geometry,
      load: async () => {
        geometry = { ...geometry, progressKey: "epoch-1:10" };
        return true;
      },
      changed: vi.fn(),
      scheduleSettle,
    });
    controller.rearm();
    await Promise.resolve();
    expect(controller.state.status).toBe("settling");
    expect(scheduleSettle).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("does not remain loading forever when a completed page made no progress", async () => {
    vi.useFakeTimers();
    const controller = createHistoryStartPagination({
      initiallyVisible: true,
      read: () => visibleHistoryStart,
      load: async () => true,
      changed: vi.fn(),
      scheduleSettle: vi.fn(),
    });
    controller.rearm();
    await Promise.resolve();
    vi.advanceTimersByTime(15_000);
    expect(controller.state.status).toBe("failed");
    controller.dispose();
  });
});
