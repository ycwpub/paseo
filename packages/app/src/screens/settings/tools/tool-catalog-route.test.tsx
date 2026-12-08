/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import HostToolsRoute from "@/app/settings/hosts/[serverId]/tools/index";
import NewScriptToolRoute from "@/app/settings/hosts/[serverId]/tools/new";
import EditScriptToolRoute from "@/app/settings/hosts/[serverId]/tools/edit/[toolId]";
import {
  buildSettingsHostSectionRoute,
  buildScriptToolSettingsRoute,
  normalizeHostSectionSlug,
} from "@/utils/host-feature-routes";
import {
  getHostSectionAfterHostSwitch,
  getSettingsViewServerId,
} from "../settings-feature-route-model";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

let serverId = "host-a";
let toolId = "echo_input";

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ serverId, toolId }),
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
  toolId = "echo_input";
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

  it("mounts new and edit as distinct Host detail pages", () => {
    const page = render(<NewScriptToolRoute />);
    expect(screen.getByTestId("settings-screen").textContent).toBe(
      JSON.stringify({ kind: "script-tool", serverId: "host-a" }),
    );
    page.unmount();
    const editor = render(<EditScriptToolRoute />);
    expect(screen.getByTestId("settings-screen").textContent).toBe(
      JSON.stringify({ kind: "script-tool", serverId: "host-a", toolId: "echo_input" }),
    );
    serverId = "host-b";
    toolId = "new";
    editor.rerender(<EditScriptToolRoute />);
    expect(screen.getByTestId("settings-screen").textContent).toBe(
      JSON.stringify({ kind: "script-tool", serverId: "host-b", toolId: "new" }),
    );
  });

  it("encodes the Host and separates creation from a tool named new", () => {
    expect(buildScriptToolSettingsRoute("host a")).toBe("/settings/hosts/host%20a/tools/new");
    expect(buildScriptToolSettingsRoute("host a", "new")).toBe(
      "/settings/hosts/host%20a/tools/edit/new",
    );
    expect(() => buildScriptToolSettingsRoute(" ")).toThrow();
    const view = { kind: "script-tool" as const, serverId: "host-a", toolId: "echo_input" };
    expect(getSettingsViewServerId(view)).toBe("host-a");
    expect(getHostSectionAfterHostSwitch(view)).toBe("tools");
  });
});
