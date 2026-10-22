/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import HostToolsRoute from "@/app/settings/hosts/[serverId]/tools";
import {
  buildSettingsHostSectionRoute,
  normalizeHostSectionSlug,
} from "@/utils/host-feature-routes";
import { getHostSectionAfterHostSwitch } from "../settings-feature-route-model";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

let serverId = "host-a";

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ serverId }),
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="host-boundary">{children}</div>
  ),
}));
vi.mock("@/screens/settings-screen", () => ({
  default: ({ view }: { view: unknown }) => (
    <div data-testid="settings-screen">{JSON.stringify(view)}</div>
  ),
}));

afterEach(() => {
  cleanup();
  serverId = "host-a";
});

describe("Host tools route", () => {
  it("renders tools inside the Host settings shell instead of MCP", () => {
    render(<HostToolsRoute />);
    expect(screen.getByTestId("host-boundary")).toBeTruthy();
    expect(screen.getByTestId("settings-screen").textContent).toBe(
      JSON.stringify({ kind: "host", serverId: "host-a", section: "tools" }),
    );
  });

  it("updates the Host identity when the route changes", () => {
    const view = render(<HostToolsRoute />);
    serverId = " host-b ";
    view.rerender(<HostToolsRoute />);
    expect(screen.getByTestId("settings-screen").textContent).toBe(
      JSON.stringify({ kind: "host", serverId: "host-b", section: "tools" }),
    );
  });

  it("recognizes tools as a real Host slug while retaining MCP", () => {
    expect(normalizeHostSectionSlug("tools")).toBe("tools");
    expect(normalizeHostSectionSlug("mcp")).toBe("mcp");
    expect(buildSettingsHostSectionRoute("host a", "tools")).toBe("/settings/hosts/host%20a/tools");
  });

  it("preserves the tools section when switching Hosts", () => {
    expect(
      getHostSectionAfterHostSwitch({ kind: "host", serverId: "host-a", section: "tools" }),
    ).toBe("tools");
  });
});
