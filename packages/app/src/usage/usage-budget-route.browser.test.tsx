import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UsageDashboard } from "./usage-dashboard";
import { budgetView, usageReport } from "./usage-fixtures";

const navigation = vi.hoisted(() => ({
  params: { serverId: "host/a" },
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  canGoBack: true,
}));
const runtime = vi.hoisted(() => ({ snapshot: null as unknown }));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => navigation.params,
  useRouter: () => ({
    push: navigation.push,
    replace: navigation.replace,
    back: navigation.back,
    canGoBack: () => navigation.canGoBack,
  }),
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("./usage-scope-screen", () => ({
  UsageScopeScreen: () => <div>Token 汇总</div>,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeSnapshot: () => runtime.snapshot,
  getHostRuntimeStore: () => ({ getSnapshot: () => runtime.snapshot }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
vi.mock("@/keyboard", () => ({
  useOverlayRegistration: () => () => {},
  getTopOverlayLayer: () => 0,
}));
vi.mock("@/keyboard/shift", () => ({ useSettledKeyboardHeight: () => 0 }));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: vi.fn(async () => true) }));
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const { TextInput } = await import("react-native");
  return { AdaptiveTextInput: TextInput };
});

beforeEach(() => {
  vi.stubGlobal("React", React);
  navigation.params = { serverId: "host/a" };
  navigation.canGoBack = true;
  vi.clearAllMocks();
  const connection = { status: "connected" };
  runtime.snapshot = {
    client: {
      getConnectionState: () => connection,
      queryUsage: vi.fn(async () => ({ report: usageReport("secondary-page") })),
      getUsageBudget: async () => ({ budget: budgetView() }),
      setUsageBudget: async () => ({ budget: budgetView() }),
      clearUsageBudget: async () => ({ budget: { ...budgetView(), config: null } }),
      listUsageBudgetAlerts: async () => ({ alerts: [] }),
    },
    activeConnectionId: "host/a",
    connectionEpoch: 1,
    clientGeneration: 1,
    connectionStatus: "online",
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function mount(element: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(<QueryClientProvider client={queryClient}>{element}</QueryClientProvider>);
}

test("budget entry navigates to a secondary page for the current host", async () => {
  mount(<UsageDashboard serverId="host/a" />);
  expect(screen.getByText("Token 汇总")).toBeTruthy();
  await page.getByRole("button", { name: "预算与高级详情", exact: true }).click();
  expect(navigation.push).toHaveBeenCalledWith({
    pathname: "/settings/hosts/[serverId]/usage-budget",
    params: { serverId: "host/a" },
  });
  expect(screen.queryByTestId("usage-screen")).toBeNull();
});

test.each([390, 1200])("secondary page retains budget controls at %i pixels", async (width) => {
  await page.viewport(width, 844);
  const { default: Route } = await import("@/app/settings/hosts/[serverId]/usage-budget");
  mount(<Route />);
  await screen.findByText("secondary-page");
  expect(screen.getByText("预算与高级详情")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^保存预算$/ })).toBeTruthy();
  expect(screen.queryByText("Token 汇总")).toBeNull();
  for (const field of ["amountUsd", "thresholds", "model", "groupBy"]) {
    const rect = screen.getByTestId(`usage-${field}`).getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(100);
    expect(rect.left).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(width);
  }
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
  await page.screenshot({
    path: `/Users/bytedance/.cache/paseo-usage-budget-page-20261216/budget-page-${width}.png`,
    fullPage: false,
  });
  await page.getByRole("textbox", { name: "月度预算 USD", exact: true }).fill("25");
  await page.getByRole("button", { name: "保存预算", exact: true }).click();
  await screen.findByText("预算已保存");
  await page.screenshot({
    path: `/Users/bytedance/.cache/paseo-usage-budget-page-20261216/budget-controls-${width}.png`,
    fullPage: false,
  });
  await page.getByRole("button", { name: "返回使用情况", exact: true }).click();
  expect(navigation.back).toHaveBeenCalledOnce();
  expect(navigation.replace).not.toHaveBeenCalled();
});

test("direct secondary link returns to usage for the same host", async () => {
  navigation.canGoBack = false;
  const { default: Route } = await import("@/app/settings/hosts/[serverId]/usage-budget");
  mount(<Route />);
  await page.getByRole("button", { name: "返回使用情况", exact: true }).click();
  expect(navigation.replace).toHaveBeenCalledWith({
    pathname: "/settings/hosts/[serverId]/usage",
    params: { serverId: "host/a" },
  });
  expect(navigation.back).not.toHaveBeenCalled();
});
