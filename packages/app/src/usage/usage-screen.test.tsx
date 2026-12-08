// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UsageScreen } from "./usage-screen";
import { budgetAlert, budgetView, usageReport } from "./usage-fixtures";
import { sendOsNotification } from "@/utils/os-notifications";
import type { BudgetAlert } from "@getpaseo/protocol/usage/usage-messages";

(globalThis as typeof globalThis & { React: typeof React }).React = React;
const hosts = vi.hoisted(() => new Map<string, ReturnType<typeof host>>());
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: (id: string) => hosts.get(id)?.snapshot ?? null,
  getHostRuntimeStore: () => ({ getSnapshot: (id: string) => hosts.get(id)?.snapshot ?? null }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (id: string, feature: string) => {
    expect(feature).toBe("usageAnalytics");
    return hosts.get(id)?.supported ?? false;
  },
}));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: vi.fn(async () => true) }));
// The adaptive input's native sheet context is outside this settings screen.
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const { TextInput } = await import("react-native");
  return { AdaptiveTextInput: TextInput };
});

function host(id: string) {
  const state = { status: "connected" };
  const client = {
    supportsUsageLiveAlerts: vi.fn(() => true),
    getConnectionState: vi.fn(() => state),
    queryUsage: vi.fn(async (_query: unknown) => ({ report: usageReport(id) })),
    getUsageBudget: vi.fn(async () => ({ budget: budgetView() })),
    setUsageBudget: vi.fn(
      async (
        config: NonNullable<ReturnType<typeof budgetView>["config"]>,
      ): Promise<{ budget: ReturnType<typeof budgetView> }> => ({
        budget: { ...budgetView(), config },
      }),
    ),
    clearUsageBudget: vi.fn(async () => ({ budget: { ...budgetView(), config: null } })),
    listUsageBudgetAlerts: vi.fn(async () => ({
      alerts: [{ ...budgetAlert(), createdAt: Date.now() - 1 }],
    })),
    listUsageLiveBudgetAlerts: vi.fn(
      async (): Promise<{ alerts: BudgetAlert[]; live: true }> => ({
        alerts: [],
        live: true,
      }),
    ),
    claimUsageLiveBudgetAlert: vi.fn(
      async (_id: string): Promise<{ alert: BudgetAlert | null }> => ({ alert: null }),
    ),
    completeUsageBudgetAlert: vi.fn(async (_id: string, _outcome: "presented" | "unknown") => ({
      completed: true,
    })),
  };
  const value = {
    supported: true,
    client,
    snapshot: {
      client,
      clientGeneration: 1,
      connectionEpoch: 1,
      activeConnectionId: id,
      connectionStatus: "online",
      lastOnlineAt: "now",
    },
  };
  hosts.set(id, value);
  return value;
}

function getHost(id: string) {
  const value = hosts.get(id);
  if (!value) throw new Error(`Missing test host ${id}`);
  return value;
}
function mount(id = "a") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const element = (serverId: string) => (
    <QueryClientProvider client={queryClient}>
      <UsageScreen serverId={serverId} />
    </QueryClientProvider>
  );
  const view = render(element(id));
  return { ...view, switchHost: (next: string) => view.rerender(element(next)) };
}

beforeEach(() => host("a"));
afterEach(() => {
  cleanup();
  hosts.clear();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test("mounts actual trends, distributions, provenance and bounded session ranking", async () => {
  mount();
  await screen.findByText("a");
  expect(screen.getByTestId("usage-trend").textContent).toContain("2026-12-02");
  expect(screen.getByTestId("usage-tokens").textContent).toContain("12");
  expect(screen.getByTestId("usage-coverage").textContent).toContain("native-test");
  expect(screen.getByText(/估算不是实际账单/)).toBeTruthy();
  expect(getHost("a").client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
});

test.each(["provider", "model", "botId", "userId", "workspaceId", "agentId", "sessionId"])(
  "editing %s changes the real query and displayed data",
  async (field) => {
    const { client } = getHost("a");
    mount();
    await screen.findByText("a");
    client.queryUsage.mockResolvedValue({ report: usageReport("filtered", 99) });
    fireEvent.change(screen.getByTestId(`usage-${field}`), { target: { value: "filter-value" } });
    fireEvent.click(screen.getByText("查询"));
    await screen.findByText("filtered");
    expect(client.queryUsage.mock.lastCall?.[0]).toMatchObject({ [field]: "filter-value" });
    expect(screen.getByTestId("usage-trend").textContent).toContain("99");
    expect(screen.getByTestId("usage-tokens").textContent).toContain("99");
  },
);

test("dates, grouping, rank metric and limit drive the request with strict validation", async () => {
  mount();
  await screen.findByText("a");
  for (const [key, value] of Object.entries({
    from: "2026-11-01T00:00:00Z",
    to: "2026-12-01T00:00:00Z",
    groupBy: "provider,model",
    rankLimit: "5",
    rankBy: "calls",
  }))
    fireEvent.change(screen.getByTestId(`usage-${key}`), { target: { value } });
  fireEvent.click(screen.getByText("查询"));
  await waitFor(() =>
    expect(getHost("a").client.queryUsage.mock.lastCall?.[0]).toMatchObject({
      from: Date.parse("2026-11-01T00:00:00Z"),
      to: Date.parse("2026-12-01T00:00:00Z"),
      groupBy: ["provider", "model"],
      rankLimit: 5,
      rankBy: "calls",
    }),
  );
  const before = getHost("a").client.queryUsage.mock.calls.length;
  fireEvent.change(screen.getByTestId("usage-rankLimit"), { target: { value: "101" } });
  fireEvent.click(screen.getByText("查询"));
  expect(screen.getByText(/查询参数无效/)).toBeTruthy();
  expect(getHost("a").client.queryUsage).toHaveBeenCalledTimes(before);
});

test("budget validates, saves, clears and refreshes associated history; failures are visible", async () => {
  const { client } = getHost("a");
  mount();
  await screen.findByDisplayValue("10");
  fireEvent.change(screen.getByTestId("usage-amountUsd"), { target: { value: "0" } });
  fireEvent.click(screen.getByText("保存预算"));
  expect(screen.getByText(/预算参数无效/)).toBeTruthy();
  expect(client.setUsageBudget).not.toHaveBeenCalled();
  fireEvent.change(screen.getByTestId("usage-amountUsd"), { target: { value: "20" } });
  fireEvent.change(screen.getByTestId("usage-thresholds"), { target: { value: "50,100" } });
  fireEvent.click(screen.getByText("保存预算"));
  await screen.findByText("预算已保存");
  expect(client.setUsageBudget).toHaveBeenCalledWith({ amountUsd: 20, thresholds: [50, 100] });
  expect(client.listUsageBudgetAlerts.mock.calls.length).toBeGreaterThan(1);
  client.clearUsageBudget.mockRejectedValueOnce(new Error("clear-failed"));
  fireEvent.click(screen.getByText("清除预算"));
  await screen.findByText("clear-failed");
  fireEvent.click(screen.getByText("清除预算"));
  await screen.findByText("预算已清除");
  expect(screen.getByTestId("usage-alert-history").textContent).toContain("2026-12");
  expect(screen.getByTestId("usage-alert-history").textContent).toContain("pending");
});

test("unsupported and offline hosts have no analytics RPC, mutation or polling", async () => {
  getHost("a").supported = false;
  const view = mount();
  expect(screen.getByText(/不支持用量统计/)).toBeTruthy();
  expect(getHost("a").client.queryUsage).not.toHaveBeenCalled();
  expect(getHost("a").client.listUsageBudgetAlerts).not.toHaveBeenCalled();
  getHost("a").supported = true;
  getHost("a").snapshot.connectionStatus = "offline";
  view.switchHost("a");
  expect(screen.getByText(/主机未连接/)).toBeTruthy();
  expect(getHost("a").client.getUsageBudget).not.toHaveBeenCalled();
});

test("empty rows and absent native fields are unknown, not invented numeric zero", async () => {
  const report = usageReport();
  report.totals.coverage.inputTokensRows = 0;
  report.totals.inputTokens = 0;
  report.days = [];
  report.sessions = [];
  report.groups = {};
  getHost("a").client.queryUsage.mockResolvedValue({ report });
  mount();
  await screen.findByText("暂无每日记录");
  expect(screen.getByTestId("usage-tokens").textContent).toContain("输入 tokens: 未知");
  expect(screen.getByText("暂无会话记录")).toBeTruthy();
});

test("request errors expose a functional retry", async () => {
  const { client } = getHost("a");
  client.queryUsage.mockRejectedValueOnce(new Error("read-failed"));
  mount();
  await screen.findByText("read-failed");
  fireEvent.click(screen.getByText("重试"));
  await screen.findByText("a");
});

test("host switch isolates pending report and budget success continuations", async () => {
  const a = getHost("a");
  host("b");
  let resolveReport!: (value: { report: ReturnType<typeof usageReport> }) => void;
  a.client.queryUsage.mockReturnValue(
    new Promise((resolve) => {
      resolveReport = resolve;
    }),
  );
  const view = mount();
  await screen.findByDisplayValue("10");
  let resolveSave!: (value: { budget: ReturnType<typeof budgetView> }) => void;
  a.client.setUsageBudget.mockReturnValue(
    new Promise((resolve) => {
      resolveSave = resolve;
    }),
  );
  fireEvent.click(screen.getByText("保存预算"));
  view.switchHost("b");
  await screen.findByText("b");
  const bCalls = getHost("b").client.getUsageBudget.mock.calls.length;
  await act(async () => {
    resolveReport({ report: usageReport("foreign") });
    resolveSave({ budget: budgetView() });
  });
  expect(screen.queryByText("foreign")).toBeNull();
  expect(screen.queryByText("预算已保存")).toBeNull();
  expect(getHost("b").client.getUsageBudget).toHaveBeenCalledTimes(bCalls);
});

test("same-host connection replacement does not reuse old cached data", async () => {
  const view = mount();
  await screen.findByText("a");
  const replacement = host("a");
  replacement.client.queryUsage.mockReturnValue(new Promise(() => {}));
  view.switchHost("a");
  expect(screen.queryByText("a")).toBeNull();
  await waitFor(() => expect(replacement.client.queryUsage).toHaveBeenCalledOnce());
});

test("a reconnect on the same physical client changes cache ownership and rejects stale success", async () => {
  const a = getHost("a");
  const view = mount();
  await screen.findByText("a");
  let resolve!: (value: { budget: ReturnType<typeof budgetView> }) => void;
  a.client.setUsageBudget.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  fireEvent.click(screen.getByText("保存预算"));
  a.client.getConnectionState.mockReturnValue({ status: "connected" });
  a.snapshot.connectionEpoch++;
  a.client.queryUsage.mockReturnValue(new Promise(() => {}));
  view.switchHost("a");
  expect(screen.queryByText("a")).toBeNull();
  await act(async () => {
    resolve({ budget: budgetView() });
  });
  expect(screen.queryByText("预算已保存")).toBeNull();
});

test("mounted duplicate screens use one live claimant and never resend on reconnect", async () => {
  vi.useFakeTimers();
  const a = getHost("a");
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [] });
  vi.mocked(sendOsNotification).mockResolvedValue(true);
  const view = mount();
  const second = mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(a.client.claimUsageLiveBudgetAlert).not.toHaveBeenCalled();
  const alert = budgetAlert();
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
  a.client.claimUsageLiveBudgetAlert.mockResolvedValue({ alert });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
  expect(sendOsNotification).toHaveBeenCalledOnce();
  expect(a.client.completeUsageBudgetAlert).toHaveBeenCalledWith(alert.id, "presented");
  view.unmount();
  second.unmount();
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({
    live: true as const,
    alerts: [{ ...alert, status: "unknown" }],
  });
  mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(sendOsNotification).toHaveBeenCalledOnce();
});

test("mounted host switch while a claim is in flight never presents or completes the old claim", async () => {
  vi.useFakeTimers();
  const a = getHost("a");
  const b = host("b");
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [] });
  b.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [] });
  const view = mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  const alert = budgetAlert();
  let resolve!: (value: { alert: BudgetAlert | null }) => void;
  a.client.claimUsageLiveBudgetAlert.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(a.client.claimUsageLiveBudgetAlert).toHaveBeenCalledOnce();
  view.switchHost("b");
  await act(async () => {
    resolve({ alert });
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(sendOsNotification).not.toHaveBeenCalled();
  expect(a.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
  expect(b.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
});

test("mounted unmount during OS presentation leaves unknown without completing on another host", async () => {
  vi.useFakeTimers();
  const a = getHost("a");
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [] });
  const view = mount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  const alert = budgetAlert();
  let resolve!: (value: boolean) => void;
  vi.mocked(sendOsNotification).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  a.client.claimUsageLiveBudgetAlert.mockResolvedValue({ alert });
  a.client.listUsageLiveBudgetAlerts.mockResolvedValue({ live: true as const, alerts: [alert] });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000);
  });
  expect(sendOsNotification).toHaveBeenCalledOnce();
  view.unmount();
  await act(async () => {
    resolve(true);
  });
  expect(a.client.completeUsageBudgetAlert).not.toHaveBeenCalled();
});
