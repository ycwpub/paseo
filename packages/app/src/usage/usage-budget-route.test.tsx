// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { UsageBudgetRoute } from "./usage-budget-route";
import { returnFromSettings } from "@/navigation/settings-feature-navigation";
import {
  getHostSectionAfterHostSwitch,
  getSettingsViewServerId,
} from "@/screens/settings/settings-feature-route-model";

const navigation = vi.hoisted(() => ({
  params: {} as Record<string, string | string[]>,
  dismissTo: vi.fn(),
}));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => navigation.params,
  useRouter: () => ({ canGoBack: () => false, replace: vi.fn() }),
  router: { dismissTo: navigation.dismissTo },
}));
vi.mock("@/navigation/settings-navigation", () => ({
  openHostOverview: vi.fn(),
  openProjectSettings: vi.fn(),
  returnFromSettings: vi.fn(),
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="bootstrap">{children}</div>
  ),
}));
vi.mock("@/screens/settings-screen", () => ({
  default: ({ view }: { view: unknown }) => (
    <div data-testid="settings-view">{JSON.stringify(view)}</div>
  ),
}));
vi.mock("./usage-screen", () => ({ UsageScreen: () => <div>standalone budget</div> }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test.each(["host/a", ["host/a"]])("budget route uses the shared settings shell for %j", (id) => {
  vi.stubGlobal("React", React);
  navigation.params = { serverId: id };
  render(<UsageBudgetRoute />);
  expect(screen.getByTestId("bootstrap")).toBeTruthy();
  expect(screen.getByTestId("settings-view").textContent).toBe(
    JSON.stringify({ kind: "usage-budget", serverId: "host/a" }),
  );
  expect(screen.queryByText("standalone budget")).toBeNull();
});

test("budget detail remains under usage and returns to that host", () => {
  const view = { kind: "usage-budget" as const, serverId: "host/a" };
  expect(getSettingsViewServerId(view)).toBe("host/a");
  expect(getHostSectionAfterHostSwitch(view)).toBe("usage");
  returnFromSettings(view);
  expect(navigation.dismissTo).toHaveBeenCalledWith("/settings/hosts/host%2Fa/usage");
});
