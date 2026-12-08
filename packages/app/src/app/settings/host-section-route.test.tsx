/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import HostSectionRoute from "./hosts/[serverId]/[hostSection]";

(globalThis as typeof globalThis & { React: typeof React }).React = React;
let routeParams: Record<string, string> = {};

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => routeParams,
  Redirect: ({ href }: { href: string }) => <div data-testid="redirect">{href}</div>,
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@/screens/settings-screen", () => ({
  default: ({ view }: { view: unknown }) => (
    <div data-testid="settings-view">{JSON.stringify(view)}</div>
  ),
}));

afterEach(() => {
  cleanup();
  routeParams = {};
});

describe("integrated host settings routes", () => {
  it.each([
    "connections",
    "agents",
    "host",
    "devices",
    "pair-device",
    "daemon",
    "agent-profiles",
    "voice",
    "memory",
  ])("renders the distinct %s section without redirecting it", (section) => {
    routeParams = { serverId: "host-1", hostSection: section };
    render(<HostSectionRoute />);
    expect(screen.getByTestId("settings-view").textContent).toBe(
      JSON.stringify({ kind: "host", serverId: "host-1", section }),
    );
    expect(screen.queryByTestId("redirect")).toBeNull();
  });

  it("redirects legacy orchestration links to the retained agents section", () => {
    routeParams = { serverId: "host-1", hostSection: "orchestration" };
    render(<HostSectionRoute />);
    expect(screen.getByTestId("redirect").textContent).toBe("/settings/hosts/host-1/agents");
  });
});
