import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UsageDashboard } from "./usage-dashboard";
import { UsageScreen } from "./usage-screen";
import { SettingsDetailNavigationHeader } from "@/screens/settings/settings-detail-navigation-header";
import { returnFromSettings } from "@/navigation/settings-feature-navigation";
import { Gauge } from "lucide-react-native";
import { budgetView, usageReport } from "./usage-fixtures";

const navigation = vi.hoisted(() => ({
  params: { serverId: "host/a" },
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  dismissTo: vi.fn(),
  canGoBack: true,
}));
const runtime = vi.hoisted(() => ({ snapshot: null as unknown }));
vi.mock("expo-router", () => ({
  router: { dismissTo: navigation.dismissTo },
  useLocalSearchParams: () => navigation.params,
  useRouter: () => ({
    push: navigation.push,
    replace: navigation.replace,
    back: navigation.back,
    canGoBack: () => navigation.canGoBack,
  }),
}));
vi.mock("@/navigation/settings-navigation", () => ({
  openHostOverview: vi.fn(),
  openProjectSettings: vi.fn(),
  returnFromSettings: vi.fn(),
}));
// Exercise the actual budget controls and standard detail header; the complete
// SettingsScreen sidebar and resizing are covered by settings-screen.resize.
vi.mock("@/screens/settings-screen", () => ({
  default: function BudgetSettingsBoundary({
    view,
  }: {
    view: { kind: "usage-budget"; serverId: string };
  }) {
    const back = React.useCallback(() => returnFromSettings(view), [view]);
    return (
      <div>
        <SettingsDetailNavigationHeader
          title="预算与高级详情"
          Icon={Gauge}
          iconColor="black"
          onBack={back}
        />
        <UsageScreen key={view.serverId} serverId={view.serverId} />
      </div>
    );
  },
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
vi.mock("@/keyboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/keyboard")>()),
  useOverlayRegistration: () => () => {},
  getTopOverlayLayer: () => 0,
}));
vi.mock("@/keyboard/shift", () => ({ useSettledKeyboardHeight: () => 0 }));
vi.mock("@/utils/os-notifications", () => ({ sendOsNotification: vi.fn(async () => true) }));
vi.mock("@/components/adaptive-modal-sheet", async () => {
  const { TextInput } = await import("react-native");
  return {
    AdaptiveTextInput: TextInput,
    FULL_SHEET_SNAP_POINTS: ["92%"],
    SHEET_HORIZONTAL_PADDING_SCALE: 6,
    AdaptiveModalSheet: () => null,
    SheetBackground: () => null,
    SheetHandle: () => null,
    SheetDragArea: () => null,
    SheetBottomInset: () => null,
    SheetHeaderIconButton: () => null,
    SheetHeaderMenuButton: () => null,
    SheetHeaderSubtitle: () => null,
    SheetHeaderView: () => null,
    InlineHeaderView: () => null,
    SheetFooter: () => null,
  };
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
  await page.getByRole("button", { name: "返回", exact: true }).click();
  expect(navigation.dismissTo).toHaveBeenCalledWith("/settings/hosts/host%2Fa/usage");
});

test("direct secondary link returns to usage for the same host", async () => {
  navigation.canGoBack = false;
  const { default: Route } = await import("@/app/settings/hosts/[serverId]/usage-budget");
  mount(<Route />);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  expect(navigation.dismissTo).toHaveBeenCalledWith("/settings/hosts/host%2Fa/usage");
  expect(navigation.back).not.toHaveBeenCalled();
});
