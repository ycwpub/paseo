// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { activeRelativeTimeTickerCount } from "@/utils/relative-time-ticker";
import { ScheduleRow } from "./schedule-row";

const rowProbes = vi.hoisted(() => ({
  provider: vi.fn(),
  badge: vi.fn(),
}));

vi.mock("@/components/provider-icons", () => ({
  useProviderIcon: () => {
    rowProbes.provider();
    return () => null;
  },
}));

vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label }: { label: string }) => {
    rowProbes.badge();
    return <span>{label}</span>;
  },
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: () => null,
  DropdownMenuContent: () => null,
  DropdownMenuItem: () => null,
  DropdownMenuSeparator: () => null,
  DropdownMenuTrigger: () => null,
}));

function schedule(patch: Partial<ScheduleSummary> = {}): ScheduleSummary {
  return {
    id: "schedule-one",
    name: "Scheduled check",
    prompt: "Check the repository",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "bash", config: { cwd: "/repo" } },
    status: "active",
    createdAt: "2026-12-06T12:00:00.000Z",
    updatedAt: "2026-12-06T12:00:00.000Z",
    nextRunAt: "2026-12-06T12:08:00.000Z",
    lastRunAt: "2026-12-06T12:03:00.000Z",
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    ...patch,
  };
}

function row(value: ScheduleSummary, state: "active" | "paused" = "active", singleHost = false) {
  return (
    <ScheduleRow
      serverId="host-one"
      schedule={value}
      targetLabel="/repo"
      provider={null}
      state={state}
      serverName="Host One"
      singleHost={singleHost}
      isFirst
      onEdit={vi.fn()}
      onPause={vi.fn()}
      onResume={vi.fn()}
      onRunNow={vi.fn()}
      onDelete={vi.fn()}
      onViewHistory={vi.fn()}
    />
  );
}

describe("schedule relative-time metadata", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T12:05:00.000Z"));
    rowProbes.provider.mockClear();
    rowProbes.badge.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("updates elapsed labels without rerendering the row or badge", () => {
    render(row(schedule()));
    expect(
      screen.getByText(
        "Host One · Every 1 minute · 创建于 5m ago · 上次运行 2m ago · 下次运行 in 3m",
      ),
    ).toBeTruthy();
    const providerRenders = rowProbes.provider.mock.calls.length;
    const badgeRenders = rowProbes.badge.mock.calls.length;

    act(() => vi.advanceTimersByTime(60_000));

    expect(
      screen.getByText(
        "Host One · Every 1 minute · 创建于 6m ago · 上次运行 3m ago · 下次运行 in 2m",
      ),
    ).toBeTruthy();
    expect(rowProbes.provider).toHaveBeenCalledTimes(providerRenders);
    expect(rowProbes.badge).toHaveBeenCalledTimes(badgeRenders);
  });

  it("shares one tier across rows and releases subscriptions when unmounted", () => {
    const view = render(
      <>
        {row(schedule())}
        {row(schedule({ id: "schedule-two" }))}
      </>,
    );
    expect(activeRelativeTimeTickerCount()).toBe(1);
    view.unmount();
    expect(activeRelativeTimeTickerCount()).toBe(0);
  });

  it("preserves never-run, inactive and single-host copy when timestamps change", () => {
    const value = schedule({ lastRunAt: null });
    const view = render(row(value, "paused", true));
    expect(screen.getByText("Every 1 minute · 创建于 5m ago · 从未运行")).toBeTruthy();

    view.rerender(
      row(
        {
          ...value,
          createdAt: "2026-12-06T12:04:00.000Z",
          lastRunAt: "2026-12-06T12:04:00.000Z",
        },
        "paused",
        true,
      ),
    );
    expect(screen.getByText("Every 1 minute · 创建于 1m ago · 上次运行 1m ago")).toBeTruthy();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("Every 1 minute · 创建于 2m ago · 上次运行 2m ago")).toBeTruthy();
  });

  it("does not start a ticker for static timestamps", () => {
    render(
      row(
        schedule({
          createdAt: "2026-11-01T12:00:00.000Z",
          lastRunAt: "2026-11-02T12:00:00.000Z",
        }),
        "paused",
      ),
    );
    expect(activeRelativeTimeTickerCount()).toBe(0);
  });
});
