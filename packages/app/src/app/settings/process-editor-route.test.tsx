/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ProcessEditorRoute from "./hosts/[serverId]/process-editor/[processId]";
import { buildProcessEditorSettingsRoute } from "@/utils/host-feature-routes";
import { returnFromSettings } from "@/navigation/settings-feature-navigation";
import {
  getHostSectionAfterHostSwitch,
  getSettingsViewServerId,
} from "@/screens/settings/settings-feature-route-model";

(globalThis as typeof globalThis & { React: typeof React }).React = React;
let params: Record<string, string | string[]> = {};
const navigation = vi.hoisted(() => ({ dismissTo: vi.fn() }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => params, router: navigation }));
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
afterEach(() => {
  cleanup();
  params = {};
  navigation.dismissTo.mockClear();
});
it.each(["new", "svc"])("restores the independent %s route through host bootstrap", (id) => {
  params = { serverId: ["host-a"], processId: id };
  render(<ProcessEditorRoute />);
  expect(screen.getByTestId("bootstrap")).toBeTruthy();
  expect(screen.getByTestId("settings-view").textContent).toBe(
    JSON.stringify({
      kind: "process-editor",
      serverId: "host-a",
      ...(id === "new" ? {} : { processId: id }),
    }),
  );
});
it("encodes host and process ids and rejects empty hosts", () => {
  expect(buildProcessEditorSettingsRoute(" host a ", " proc/1 ")).toBe(
    "/settings/hosts/host%20a/process-editor/proc%2F1",
  );
  expect(buildProcessEditorSettingsRoute("a")).toBe("/settings/hosts/a/process-editor/new");
  expect(() => buildProcessEditorSettingsRoute(" ")).toThrow();
});
it("returns to the current host management tab and drops process ids on host switch", () => {
  const view = { kind: "process-editor" as const, serverId: "host-a", processId: "svc" };
  expect(getSettingsViewServerId(view)).toBe("host-a");
  expect(getHostSectionAfterHostSwitch(view)).toBe("system-processes");
  returnFromSettings(view);
  expect(navigation.dismissTo).toHaveBeenCalledExactlyOnceWith("/settings/hosts/host-a/processes");
});
