// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  FEATURE_HOST_SECTION_SLUGS,
  HOST_SECTION_SLUGS,
  buildSettingsHostSectionRoute,
} from "@/utils/host-feature-routes";

(globalThis as typeof globalThis & { React: typeof React }).React = React;
vi.mock("@/screens/settings/host-feature-section-route", () => ({
  HostFeatureSectionRoute: ({ section }: { section: string }) => <div>{section}</div>,
}));
vi.mock("./usage-budget-route", () => ({
  UsageBudgetRoute: () => <div>预算与高级详情</div>,
}));
afterEach(cleanup);
test("usage has a direct Expo entry and a unique Settings host route without changing old sections", async () => {
  const { default: Route } = await import("@/app/settings/hosts/[serverId]/usage");
  render(<Route />);
  expect(screen.getByText("usage")).toBeTruthy();
  expect(FEATURE_HOST_SECTION_SLUGS).toContain("usage");
  expect(HOST_SECTION_SLUGS.filter((section) => section === "usage")).toHaveLength(1);
  expect(buildSettingsHostSectionRoute("host/a", "usage")).toBe("/settings/hosts/host%2Fa/usage");
  expect(HOST_SECTION_SLUGS).toEqual(
    expect.arrayContaining(["providers", "host", "workspaces", "channels"]),
  );
});
test("budget secondary page has its own registered Expo entry", async () => {
  const { default: Route } = await import("@/app/settings/hosts/[serverId]/usage-budget");
  render(<Route />);
  expect(screen.getByText("预算与高级详情")).toBeTruthy();
  const layout = readFileSync("src/app/_layout.tsx", "utf8");
  expect(layout).toContain('<Stack.Screen name="settings/hosts/[serverId]/usage-budget" />');
});
test("thin existing Host usage page keeps the provider quota section alongside analytics", () => {
  const source = readFileSync("src/screens/settings/host-page.tsx", "utf8");
  const body = source.slice(
    source.indexOf("export function HostUsagePage"),
    source.indexOf("export function HostSettingsPage"),
  );
  expect(body).toContain("<UsageDashboard serverId={serverId}");
  expect(body).toContain("<HostUsageSection serverId={serverId}");
});
